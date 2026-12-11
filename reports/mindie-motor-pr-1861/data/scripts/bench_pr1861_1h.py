#!/usr/bin/env python3
"""High-load streaming benchmark driver for MindIE-Motor PR #1861 24-NPU (16P+8D) evaluation.

Features:
  - Sustained closed-loop streaming concurrency (C workers) with configurable duration_s
  - Exact client-observed TTFT (first content token AND first SSE chunk), TPOT, E2E,
    prompt_tokens, completion_tokens, cached_tokens, HTTP status, error message
  - Unique high-entropy long prompts (3K-6K tokens) or mixed short/long prompts to saturate
    both Prefill AICore and Decode KV HBM + AICore across 24x Ascend 910B3 NPUs
  - Optional dynamic wave profile (--wave "180:48,240:320,180:48")
  - Optional early client-disconnect injection (--cancel-rate 0.10 --cancel-after-s 0.4)
  - Optional background direct-engine stressor (--bg-targets URL1,URL2 --bg-concurrency 48)
    for Asymmetric Slow-Node / Top-K=3 starvation testing
  - Optional live config hot-reload schedule (--hot-reload-spec JSON_PATH)
  - Writes 100% raw per-request JSONL + 10s rolling time-series + summary JSON
"""

import argparse
import asyncio
import json
import os
import random
import time
import uuid
from pathlib import Path

import httpx

VOCAB = [
    "Ascend", "NPU", "MindIE", "Motor", "Coordinator", "Scheduler", "Admission",
    "Prefill", "Decode", "Mooncake", "RoCE", "HBM", "KVBlock", "Throughput",
    "Latency", "TPOT", "TTFT", "Concurrency", "Backpressure", "BinarySearch",
    "Deadzone", "Regression", "Predictor", "Telemetry", "Lease", "Receipt",
    "Pipeline", "Worker", "Replica", "Cluster", "Memory", "Compute", "Matrix",
    "Attention", "Transformer", "Streaming", "Quantization", "Workload", "Router",
]


def build_prompt(seed: int, approx_tokens: int) -> str:
    rng = random.Random(seed)
    n_words = max(32, int(approx_tokens / 1.45))
    parts = [f"[REQ_SEED={seed:08d}] Analyze the following distributed systems specification in thorough technical detail:\n"]
    for i in range(n_words):
        if i % 28 == 0:
            parts.append(f"\nSec {i//28:03d} ({rng.randint(1000, 9999)}):")
        parts.append(VOCAB[rng.randrange(len(VOCAB))])
        if i % 9 == 0:
            parts.append(str(rng.randint(10, 99999)))
    parts.append("\nProvide a comprehensive step-by-step architectural analysis covering bottlenecks, failure modes, and mitigations.")
    return " ".join(parts)


def pct(sorted_vals: list[float], p: float) -> float:
    if not sorted_vals:
        return 0.0
    idx = min(len(sorted_vals) - 1, max(0, int(len(sorted_vals) * p / 100.0)))
    return round(sorted_vals[idx], 2)


def summarize(records: list[dict], wall_s: float) -> dict:
    ok = [r for r in records if r.get("ok")]
    cancelled = [r for r in records if r.get("cancelled_by_client")]
    errs = [r for r in records if not r.get("ok") and not r.get("cancelled_by_client")]
    status_counts: dict[str, int] = {}
    for r in records:
        k = "client_cancel" if r.get("cancelled_by_client") else str(r.get("status", 0))
        status_counts[k] = status_counts.get(k, 0) + 1

    ttfts = sorted(r["ttft_ms"] for r in ok if r.get("ttft_ms") is not None)
    tpots = sorted(r["tpot_ms"] for r in ok if r.get("tpot_ms") is not None and r["tpot_ms"] > 0)
    e2es = sorted(r["e2e_ms"] for r in ok if r.get("e2e_ms") is not None)
    in_tok = sum(r.get("prompt_tokens", 0) for r in ok)
    out_tok = sum(r.get("completion_tokens", 0) for r in ok)
    return {
        "total": len(records),
        "ok": len(ok),
        "errors": len(errs),
        "client_cancelled": len(cancelled),
        "status_counts": status_counts,
        "wall_s": round(wall_s, 2),
        "qps": round(len(ok) / max(0.001, wall_s), 3),
        "input_tok_s": round(in_tok / max(0.001, wall_s), 1),
        "output_tok_s": round(out_tok / max(0.001, wall_s), 1),
        "prompt_tokens_total": in_tok,
        "completion_tokens_total": out_tok,
        "ttft_ms": {
            "mean": round(sum(ttfts) / len(ttfts), 2) if ttfts else 0.0,
            "p50": pct(ttfts, 50), "p90": pct(ttfts, 90), "p95": pct(ttfts, 95), "p99": pct(ttfts, 99),
            "max": round(ttfts[-1], 2) if ttfts else 0.0,
        },
        "tpot_ms": {
            "mean": round(sum(tpots) / len(tpots), 2) if tpots else 0.0,
            "p50": pct(tpots, 50), "p90": pct(tpots, 90), "p95": pct(tpots, 95), "p99": pct(tpots, 99),
            "max": round(tpots[-1], 2) if tpots else 0.0,
        },
        "e2e_ms": {
            "mean": round(sum(e2es) / len(e2es), 2) if e2es else 0.0,
            "p50": pct(e2es, 50), "p95": pct(e2es, 95), "p99": pct(e2es, 99),
        },
    }


async def send_one(
    client: httpx.AsyncClient,
    url: str,
    model: str,
    phase: str,
    prompt: str,
    max_tokens: int,
    cancel_after_s: float | None = None,
) -> dict:
    t0 = time.perf_counter()
    wall_start = time.time()
    t_first_sse = None
    t_first_tok = None
    t_last_tok = None
    content_chunks = 0
    prompt_tokens = 0
    completion_tokens = 0
    cached_tokens = 0
    status = 0
    err = None
    cancelled_by_client = False

    payload = {
        "model": model,
        "messages": [
            {"role": "system", "content": "You are a thorough AI infrastructure systems architect."},
            {"role": "user", "content": prompt},
        ],
        "max_tokens": max_tokens,
        "temperature": 0.0,
        "stream": True,
        "stream_options": {"include_usage": True},
    }
    req_id = f"{phase}-{uuid.uuid4().hex[:10]}"

    try:
        async with client.stream("POST", url, json=payload, headers={"X-Request-Id": req_id}) as resp:
            status = resp.status_code
            if status != 200:
                body = (await resp.aread()).decode("utf-8", errors="replace")[:240]
                err = f"HTTP {status}: {body}"
            else:
                async for line in resp.aiter_lines():
                    if cancel_after_s is not None and (time.perf_counter() - t0) >= cancel_after_s:
                        cancelled_by_client = True
                        break
                    if not line or not line.startswith("data:"):
                        continue
                    data_str = line[5:].strip()
                    if data_str == "[DONE]":
                        continue
                    if t_first_sse is None:
                        t_first_sse = time.perf_counter()
                    try:
                        obj = json.loads(data_str)
                    except Exception:
                        continue
                    usage = obj.get("usage")
                    if isinstance(usage, dict):
                        prompt_tokens = int(usage.get("prompt_tokens") or prompt_tokens)
                        completion_tokens = int(usage.get("completion_tokens") or completion_tokens)
                        ptd = usage.get("prompt_tokens_details") or {}
                        if isinstance(ptd, dict) and ptd.get("cached_tokens"):
                            cached_tokens = int(ptd["cached_tokens"])
                    choices = obj.get("choices") or []
                    if choices and isinstance(choices[0], dict):
                        delta = choices[0].get("delta") or {}
                        if delta.get("content") or delta.get("reasoning_content") or delta.get("reasoning"):
                            now_p = time.perf_counter()
                            if t_first_tok is None:
                                t_first_tok = now_p
                            t_last_tok = now_p
                            content_chunks += 1
    except asyncio.CancelledError:
        cancelled_by_client = True
    except Exception as e:
        err = f"{type(e).__name__}: {str(e)[:200]}"

    t_end = time.perf_counter()
    e2e_ms = round((t_end - t0) * 1000.0, 2)
    t_first = t_first_tok if t_first_tok is not None else t_first_sse
    ttft_ms = round((t_first - t0) * 1000.0, 2) if t_first is not None else None
    ttft_sse_ms = round((t_first_sse - t0) * 1000.0, 2) if t_first_sse is not None else None
    denom = max(0, (completion_tokens - 1) if completion_tokens > 1 else (content_chunks - 1))
    tpot_ms = None
    if t_first is not None and denom > 0:
        t_stop = t_last_tok if t_last_tok is not None else t_end
        tpot_ms = round(((t_stop - t_first) * 1000.0) / denom, 3)

    return {
        "req_id": req_id,
        "phase": phase,
        "ts_start": round(wall_start, 3),
        "ts_end": round(time.time(), 3),
        "ok": (status == 200 and err is None and not cancelled_by_client and (completion_tokens > 0 or content_chunks > 0)),
        "cancelled_by_client": cancelled_by_client,
        "status": status,
        "error": err,
        "ttft_ms": ttft_ms,
        "ttft_sse_ms": ttft_sse_ms,
        "tpot_ms": tpot_ms,
        "e2e_ms": e2e_ms,
        "prompt_tokens": prompt_tokens,
        "completion_tokens": completion_tokens if completion_tokens else content_chunks,
        "cached_tokens": cached_tokens,
    }


async def bg_stressor(targets: list[str], model: str, concurrency: int, stop_ev: asyncio.Event):
    """Direct background load on selected decode engines to simulate asymmetric degraded nodes."""
    limits = httpx.Limits(max_connections=concurrency * 2 + 32, max_keepalive_connections=concurrency + 16)
    timeout = httpx.Timeout(connect=10.0, read=180.0, write=30.0, pool=30.0)
    prompt = build_prompt(999999, 4096)
    async with httpx.AsyncClient(limits=limits, timeout=timeout) as client:
        async def _worker(wid: int):
            url = f"{targets[wid % len(targets)]}/v1/chat/completions"
            while not stop_ev.is_set():
                try:
                    payload = {
                        "model": model,
                        "messages": [{"role": "user", "content": prompt + f" [bg-{wid}-{random.randint(1,999999)}]"}],
                        "max_tokens": 512,
                        "temperature": 0.0,
                        "stream": True,
                    }
                    async with client.stream("POST", url, json=payload) as resp:
                        async for _ in resp.aiter_lines():
                            if stop_ev.is_set():
                                break
                except Exception:
                    await asyncio.sleep(0.2)
        tasks = [asyncio.create_task(_worker(i)) for i in range(concurrency)]
        await stop_ev.wait()
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


async def run_benchmark(args):
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    raw_path = out_dir / f"{args.phase}_raw.jsonl"
    ts_path = out_dir / f"{args.phase}_timeseries.jsonl"
    summary_path = out_dir / f"{args.phase}_summary.json"
    Path("/lab/results/current_phase.txt").write_text(args.phase)

    # Parse wave schedule: e.g. "180:48,240:320,180:48" or single duration:concurrency
    if args.wave:
        segments = [(int(seg.split(":")[0]), int(seg.split(":")[1])) for seg in args.wave.split(",")]
        total_dur = sum(d for d, _ in segments)
        max_c = max(c for _, c in segments)
    else:
        segments = [(args.duration, args.concurrency)]
        total_dur = args.duration
        max_c = args.concurrency

    # Pre-generate prompt pool (diverse unique suffixes appended per request so Prefill is uncached unless desired)
    base_prompts = [build_prompt(1000 + i, args.prompt_tokens) for i in range(64)]

    # Optional hot-reload actions: list of {"at_s": int, "config_path": str, "patch": dict, "note": str}
    hot_reload_actions = []
    if args.hot_reload_spec:
        hot_reload_actions = json.loads(Path(args.hot_reload_spec).read_text())

    stop_ev = asyncio.Event()
    active_limit = {"c": segments[0][1]}
    records: list[dict] = []
    raw_f = open(raw_path, "w")
    ts_f = open(ts_path, "w")

    bg_task = None
    if args.bg_targets:
        targets = [t.strip() for t in args.bg_targets.split(",") if t.strip()]
        bg_task = asyncio.create_task(bg_stressor(targets, args.model, args.bg_concurrency, stop_ev))

    t_bench_start = time.perf_counter()

    # Wave & hot-reload controller task
    async def controller():
        elapsed = 0
        for dur, c in segments:
            active_limit["c"] = c
            print(f"[{args.phase}] wave segment: concurrency={c} for {dur}s (t={elapsed}s)", flush=True)
            t_seg = time.perf_counter()
            while time.perf_counter() - t_seg < dur:
                now_rel = time.perf_counter() - t_bench_start
                for act in hot_reload_actions:
                    if not act.get("_done") and now_rel >= act["at_s"]:
                        act["_done"] = True
                        cfg_p = Path(act["config_path"])
                        cfg_obj = json.loads(cfg_p.read_text())
                        for dot_k, val in act["patch"].items():
                            parts = dot_k.split(".")
                            cur = cfg_obj
                            for p in parts[:-1]:
                                cur = cur.setdefault(p, {})
                            cur[parts[-1]] = val
                        tmp_p = cfg_p.with_suffix(".tmp")
                        tmp_p.write_text(json.dumps(cfg_obj, indent=2))
                        os.replace(tmp_p, cfg_p)
                        print(f"[{args.phase}] HOT RELOAD at t={now_rel:.1f}s: {act['note']} -> {act['patch']}", flush=True)
                await asyncio.sleep(0.5)
            elapsed += dur
        stop_ev.set()

    # Rolling 10s reporter task
    async def reporter():
        last_idx = 0
        last_t = time.perf_counter()
        while not stop_ev.is_set():
            await asyncio.sleep(10.0)
            now = time.perf_counter()
            slice_recs = records[last_idx:]
            last_idx = len(records)
            dt = now - last_t
            last_t = now
            s = summarize(slice_recs, dt)
            s["t_rel_s"] = round(now - t_bench_start, 1)
            s["target_concurrency"] = active_limit["c"]
            ts_f.write(json.dumps(s) + "\n")
            ts_f.flush()
            print(
                f"[{args.phase} t={s['t_rel_s']:5.0f}s C={active_limit['c']:3d}] "
                f"ok={s['ok']:4d} err={s['errors']:3d} qps={s['qps']:5.2f} "
                f"in_tok/s={s['input_tok_s']:7.0f} out_tok/s={s['output_tok_s']:6.0f} "
                f"TTFT p50={s['ttft_ms']['p50']:6.0f} p95={s['ttft_ms']['p95']:6.0f}ms | "
                f"TPOT p50={s['tpot_ms']['p50']:5.1f} p95={s['tpot_ms']['p95']:5.1f}ms",
                flush=True,
            )

    limits = httpx.Limits(max_connections=max_c + 64, max_keepalive_connections=max_c + 32)
    timeout = httpx.Timeout(connect=15.0, read=args.read_timeout, write=30.0, pool=30.0)
    req_seq = 0

    async with httpx.AsyncClient(limits=limits, timeout=timeout) as client:
        async def worker(wid: int):
            nonlocal req_seq
            # Stagger initial launch slightly over 2s to avoid artificial simultaneous socket spike
            await asyncio.sleep((wid / max(1, max_c)) * 2.0)
            rng = random.Random(wid + 1337)
            while not stop_ev.is_set():
                if wid >= active_limit["c"]:
                    await asyncio.sleep(0.25)
                    continue
                req_seq += 1
                seq = req_seq
                base = base_prompts[seq % len(base_prompts)]
                # Unique prefix salt prevents 100% prefix cache hit unless --reuse-prefix is set
                if args.reuse_prefix:
                    prompt = base + f"\n[Followup #{seq}]"
                else:
                    prompt = f"[UNIQ-{seq}-{uuid.uuid4().hex[:6]}] " + base
                cancel_after = None
                if args.cancel_rate > 0 and rng.random() < args.cancel_rate:
                    cancel_after = args.cancel_after_s
                rec = await send_one(
                    client, args.url, args.model, args.phase, prompt, args.max_tokens, cancel_after
                )
                records.append(rec)
                raw_f.write(json.dumps(rec) + "\n")
                raw_f.flush()

        ctrl_task = asyncio.create_task(controller())
        rep_task = asyncio.create_task(reporter())
        workers = [asyncio.create_task(worker(i)) for i in range(max_c)]
        await ctrl_task
        # Give in-flight requests up to drain_timeout to complete cleanly
        done, pending = await asyncio.wait(workers, timeout=args.drain_timeout)
        for p in pending:
            p.cancel()
        await asyncio.gather(*pending, return_exceptions=True)
        rep_task.cancel()
        await asyncio.gather(rep_task, return_exceptions=True)

    if bg_task is not None:
        await bg_task

    raw_f.close()
    ts_f.close()
    wall_s = time.perf_counter() - t_bench_start
    summary = summarize(records, wall_s)
    summary["phase"] = args.phase
    summary["duration_target_s"] = total_dur
    summary["concurrency_max"] = max_c
    summary["prompt_tokens_target"] = args.prompt_tokens
    summary["max_tokens"] = args.max_tokens
    summary["wave"] = args.wave
    summary_path.write_text(json.dumps(summary, indent=2))
    print(f"\n=== SUMMARY [{args.phase}] ===", flush=True)
    print(json.dumps(summary, indent=2), flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--phase", required=True)
    ap.add_argument("--url", default="http://127.0.0.1:1025/v1/chat/completions")
    ap.add_argument("--model", default="qwen3-8b")
    ap.add_argument("--duration", type=int, default=300)
    ap.add_argument("--concurrency", type=int, default=128)
    ap.add_argument("--wave", default="")
    ap.add_argument("--prompt-tokens", type=int, default=3500)
    ap.add_argument("--max-tokens", type=int, default=256)
    ap.add_argument("--reuse-prefix", action="store_true")
    ap.add_argument("--cancel-rate", type=float, default=0.0)
    ap.add_argument("--cancel-after-s", type=float, default=0.5)
    ap.add_argument("--bg-targets", default="")
    ap.add_argument("--bg-concurrency", type=int, default=48)
    ap.add_argument("--hot-reload-spec", default="")
    ap.add_argument("--read-timeout", type=float, default=240.0)
    ap.add_argument("--drain-timeout", type=float, default=45.0)
    ap.add_argument("--out-dir", default="/lab/results")
    args = ap.parse_args()
    asyncio.run(run_benchmark(args))


if __name__ == "__main__":
    main()

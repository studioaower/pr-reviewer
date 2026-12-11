#!/usr/bin/env python3
"""3-second Coordinator SLO Prometheus + CPU/RSS + /dev/shm receipt + Engine KV telemetry poller."""
import glob
import json
import os
import re
import subprocess
import sys
import time
import urllib.request
from datetime import datetime, timezone, timedelta

CST = timezone(timedelta(hours=8))

DECODE_ENDPOINTS = [(f"d{i}", f"http://179.183.4.2:{18200+i}/metrics") for i in range(8)]
PREFILL_ENDPOINTS = (
    [(f"p{i}", f"http://179.170.2.3:{18100+i}/metrics") for i in range(8)]
    + [(f"p{8+i}", f"http://179.180.4.3:{18108+i}/metrics") for i in range(8)]
)

RE_SLO_LABELED = re.compile(
    r'^(motor:slo_admission_(?:limit|inflight|rejected_total))\{instance_id="(\d+)",endpoint_id="(\d+)"\}\s+([-\deE.+]+)'
)
RE_SLO_SCALAR = re.compile(
    r'^(motor:slo_(?:admission_limit|admission_inflight|admission_rejected_total|prefill_scheduled_total|decode_scheduled_total|queue_wait_seconds))\s+([-\deE.+]+)'
)


def fetch_text(url: str, timeout: float = 2.0) -> str:
    try:
        with urllib.request.urlopen(url, timeout=timeout) as r:
            return r.read().decode("utf-8", errors="replace")
    except Exception:
        return ""


def parse_vllm_quick(text: str) -> dict:
    out = {}
    for line in text.splitlines():
        if line.startswith("#") or not line:
            continue
        if line.startswith("vllm:kv_cache_usage_perc{"):
            out["kv_perc"] = round(float(line.rsplit(" ", 1)[-1]) * 100.0, 2)
        elif line.startswith("vllm:num_requests_running{"):
            out["running"] = int(float(line.rsplit(" ", 1)[-1]))
        elif line.startswith("vllm:num_requests_waiting{"):
            out["waiting"] = int(float(line.rsplit(" ", 1)[-1]))
    return out


def sample_coord_procs() -> dict:
    try:
        res = subprocess.run(
            ["ps", "-eo", "pid,pcpu,rss,args", "--no-headers"],
            capture_output=True, text=True, timeout=3,
        )
        total_cpu = 0.0
        total_rss_mb = 0.0
        n_procs = 0
        for line in res.stdout.splitlines():
            if not any(k in line for k in ("motor.coordinator", "MgmtServer", "ObsServer", "InferenceWorker")):
                continue
            if "coord_poller" in line:
                continue
            parts = line.split(None, 3)
            if len(parts) >= 3:
                total_cpu += float(parts[1])
                total_rss_mb += float(parts[2]) / 1024.0
                n_procs += 1
        return {"n_procs": n_procs, "cpu_pct_sum": round(total_cpu, 1), "rss_mb_sum": round(total_rss_mb, 1)}
    except Exception:
        return {}


def sample_receipt_shm() -> dict:
    dirs = glob.glob("/dev/shm/motor-alloc-*")
    markers = 0
    for d in dirs:
        try:
            markers += len(os.listdir(d))
        except Exception:
            pass
    return {"receipt_dirs": len(dirs), "receipt_markers": markers}


def main():
    out_path = sys.argv[1]
    interval = float(sys.argv[2]) if len(sys.argv) > 2 else 3.0
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    phase_file = "/lab/results/current_phase.txt"
    tick = 0

    while True:
        t0 = time.time()
        tick += 1
        phase = ""
        if os.path.exists(phase_file):
            try:
                phase = open(phase_file).read().strip()
            except Exception:
                pass

        # 1. Coordinator /metrics?type=full
        txt = fetch_text("http://127.0.0.1:1027/metrics?type=full", timeout=3.0)
        slo_ep = {}
        slo_scalar = {}
        for line in txt.splitlines():
            m = RE_SLO_LABELED.match(line)
            if m:
                metric, iid, eid, val = m.group(1), m.group(2), m.group(3), float(m.group(4))
                key = f"{iid}:{eid}"
                slo_ep.setdefault(key, {})[metric.replace("motor:slo_admission_", "")] = val
                continue
            m2 = RE_SLO_SCALAR.match(line)
            if m2:
                slo_scalar[m2.group(1).replace("motor:slo_", "")] = float(m2.group(2))

        rec = {
            "ts": round(t0, 2),
            "ts_cst": datetime.now(CST).strftime("%Y-%m-%d %H:%M:%S"),
            "phase": phase,
            "slo_endpoints": slo_ep,
            "slo_scalar": slo_scalar,
            "coord_procs": sample_coord_procs(),
            "shm_receipts": sample_receipt_shm(),
        }

        # Every 3rd tick (~9s), scrape all 8 Decode + 16 Prefill engines for KV usage & running/waiting
        if tick % 3 == 1:
            d_stats = {}
            for name, url in DECODE_ENDPOINTS:
                st = parse_vllm_quick(fetch_text(url, timeout=1.5))
                if st:
                    d_stats[name] = st
            p_stats = {}
            for name, url in PREFILL_ENDPOINTS:
                st = parse_vllm_quick(fetch_text(url, timeout=1.5))
                if st:
                    p_stats[name] = st
            rec["decode_engines"] = d_stats
            rec["prefill_engines"] = p_stats

        with open(out_path, "a") as f:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
            f.flush()

        dt = time.time() - t0
        if dt < interval:
            time.sleep(interval - dt)


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Generate all Coordinator configs for the 1-hour+ 24-NPU PR #1861 benchmark suite."""
import json
from pathlib import Path

OUT = Path("/lab/configs")
OUT.mkdir(parents=True, exist_ok=True)


def make_cfg(
    *,
    prefill_type: str = "load_balance",
    decode_type: str = "load_balance",
    slo_admission_enable: bool = False,
    slo_tpot_ms: int = 55,
    slo_ttft_ms: int = 2000,
    slo_deadzone_ms: int = 5,
    slo_max_conc: int = 256,
    slo_queue_timeout_ms: int = 120000,
    slo_weight_load: float = 1.0,
    slo_weight_measured: float = 1.0,
    slo_weight_predicted: float = 1.0,
    include_slo_fields: bool = True,
    decode_first_token_timeout: int = 480,
) -> dict:
    sched_cfg = {
        "prefill_scheduler_type": prefill_type,
        "decode_scheduler_type": decode_type,
    }
    if include_slo_fields:
        sched_cfg.update({
            "slo_admission_enable": slo_admission_enable,
            "slo_admission_max_concurrency": slo_max_conc,
            "slo_deadzone_ms": slo_deadzone_ms,
            "slo_queue_timeout_ms": slo_queue_timeout_ms,
            "slo_weight_load": slo_weight_load,
            "slo_weight_measured": slo_weight_measured,
            "slo_weight_predicted": slo_weight_predicted,
        })
    cfg = {
        "version": "v2.0",
        "aigw": {
            "slo_ttft": slo_ttft_ms,
            "slo_tpot": slo_tpot_ms,
        },
        "motor_coordinator_config": {
            "api_config": {
                "coordinator_api_host": "0.0.0.0",
                "coordinator_api_infer_port": 1025,
                "coordinator_api_mgmt_port": 1026,
                "coordinator_obs_port": 1027,
            },
            "inference_workers_config": {
                "num_workers": 8,
            },
            "prometheus_metrics_config": {
                "reuse_time": 2,
            },
            "exception_config": {
                "max_retry": 3,
                "decode_first_token_timeout": decode_first_token_timeout,
            },
            "scheduler_config": sched_cfg,
            "render_config": {
                "enable": False,
            },
        },
        "motor_engine_prefill_config": {
            "engine_type": "vllm",
            "engine_config": {
                "model": "/mnt/weight/Qwen3-8B",
                "served_model_name": "qwen3-8b",
                "block-size": 128,
                "max_model_len": 32768,
            },
        },
        "motor_engine_decode_config": {
            "engine_type": "vllm",
            "engine_config": {
                "model": "/mnt/weight/Qwen3-8B",
                "served_model_name": "qwen3-8b",
                "block-size": 128,
                "max_model_len": 32768,
            },
        },
    }
    return cfg


def write_all(slo_tpot_ms: int = 55):
    configs = {
        # Phase 1: upstream/master baseline (no PR 1861 fields)
        "p1_upstream.json": make_cfg(include_slo_fields=False, slo_tpot_ms=slo_tpot_ms),
        # Phase 2: PR #1861 with SLO completely OFF (default parity check)
        "p2_pr1861_off.json": make_cfg(slo_admission_enable=False, slo_tpot_ms=slo_tpot_ms),
        # Phase 3: PR #1861 dynamic SLO admission under sustained heavy overload
        "p3_admission_overload.json": make_cfg(
            slo_admission_enable=True,
            slo_tpot_ms=slo_tpot_ms,
            slo_deadzone_ms=5,
            slo_max_conc=256,
            slo_queue_timeout_ms=120000,
        ),
        # Phase 4: Dynamic wave + queue timeout (25s) + early client disconnect + recovery
        "p4_wave_recovery.json": make_cfg(
            slo_admission_enable=True,
            slo_tpot_ms=slo_tpot_ms,
            slo_deadzone_ms=5,
            slo_max_conc=256,
            slo_queue_timeout_ms=25000,
        ),
        # Phase 5: slo_aware (default weights 1/1/1, admission OFF) - homogeneous & asymmetric slow nodes
        "p5_slo_aware_default.json": make_cfg(
            prefill_type="load_balance",
            decode_type="slo_aware",
            slo_admission_enable=False,
            slo_tpot_ms=slo_tpot_ms,
            slo_weight_load=1.0,
            slo_weight_measured=1.0,
            slo_weight_predicted=1.0,
        ),
        # Phase 6a: slo_aware + admission ON under asymmetric slow nodes (d0..d2 stressed -> Top-K=3 test)
        "p6a_slo_aware_adm.json": make_cfg(
            prefill_type="load_balance",
            decode_type="slo_aware",
            slo_admission_enable=True,
            slo_tpot_ms=slo_tpot_ms,
            slo_max_conc=256,
            slo_queue_timeout_ms=20000,
            slo_weight_load=1.0,
            slo_weight_measured=1.0,
            slo_weight_predicted=1.0,
        ),
        # Phase 6b: slo_aware tuned weights (w_slo=5000, w_pred=0) to isolate measured TPOT signal
        "p6b_slo_aware_tuned.json": make_cfg(
            prefill_type="load_balance",
            decode_type="slo_aware",
            slo_admission_enable=False,
            slo_tpot_ms=slo_tpot_ms,
            slo_weight_load=1.0,
            slo_weight_measured=5000.0,
            slo_weight_predicted=0.0,
        ),
        # Phase 7a: Live hot-reload stress (starts admission ON; hot-reload spec mutates file live)
        "p7a_hot_reload.json": make_cfg(
            slo_admission_enable=True,
            slo_tpot_ms=slo_tpot_ms,
            slo_max_conc=64,
            slo_queue_timeout_ms=30000,
        ),
        # Phase 7b: Control-plane high-QPS RPC overhead test (admission ON, generous cap so no queueing)
        "p7b_rpc_overhead.json": make_cfg(
            slo_admission_enable=True,
            slo_tpot_ms=500,
            slo_max_conc=256,
            slo_queue_timeout_ms=30000,
        ),
    }
    for name, obj in configs.items():
        (OUT / name).write_text(json.dumps(obj, indent=2))

    # Hot-reload schedule for Phase 7a (total 240s active + 30s drain)
    hr_spec = [
        {
            "at_s": 50,
            "config_path": "/lab/configs/p7a_hot_reload.json",
            "patch": {"aigw.slo_tpot": max(25, slo_tpot_ms - 15)},
            "note": "Lower slo_tpot target live",
        },
        {
            "at_s": 100,
            "config_path": "/lab/configs/p7a_hot_reload.json",
            "patch": {"motor_coordinator_config.scheduler_config.slo_admission_max_concurrency": 12},
            "note": "Lower slo_admission_max_concurrency 64 -> 12 live (tests Bug #3)",
        },
        {
            "at_s": 150,
            "config_path": "/lab/configs/p7a_hot_reload.json",
            "patch": {"motor_coordinator_config.scheduler_config.slo_admission_enable": False},
            "note": "Toggle slo_admission_enable True -> False under live C=128 traffic (tests Bug #7 inflight leak!)",
        },
        {
            "at_s": 200,
            "config_path": "/lab/configs/p7a_hot_reload.json",
            "patch": {"motor_coordinator_config.scheduler_config.slo_admission_enable": True},
            "note": "Toggle slo_admission_enable False -> True back on to observe ghost inflight!",
        },
    ]
    (OUT / "p7a_hot_reload_spec.json").write_text(json.dumps(hr_spec, indent=2))
    print(f"Wrote {len(configs)} coordinator configs + hot-reload spec with slo_tpot_ms={slo_tpot_ms}")


if __name__ == "__main__":
    import sys
    tpot = int(sys.argv[1]) if len(sys.argv) > 1 else 55
    write_all(tpot)

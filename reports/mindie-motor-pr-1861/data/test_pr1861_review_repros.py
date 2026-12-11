"""Targeted reproduction tests for code-review findings in MindIE-Motor PR #1861."""

import asyncio
from unittest.mock import MagicMock

import pytest

from motor.common.resources.endpoint import Endpoint, EndpointStatus, Workload, WorkloadAction
from motor.common.resources.instance import Instance, InsStatus, PDRole, ParallelConfig
from motor.config.coordinator import CoordinatorConfig, SchedulerConfig, SchedulerType
from motor.coordinator.domain.instance_manager import InstanceManager
from motor.coordinator.domain.scheduling import UpdateWorkloadParams
from motor.coordinator.metrics.metrics_collector import MetricsCollector
from motor.coordinator.models.request import RequestInfo
from motor.coordinator.scheduler.policy.slo_aware import SLOAwarePolicy
from motor.coordinator.scheduler.runtime.kv_usage import _decode_scrape_samples
from motor.coordinator.scheduler.runtime.scheduler_client import AsyncSchedulerClient, SchedulerClientConfig
from motor.coordinator.scheduler.runtime.scheduler_server import _SchedulerRequestDispatcher
from motor.coordinator.scheduler.runtime.zmq_protocol import (
    CANDIDATE_POLICY_ROUND_ROBIN,
    CANDIDATE_POLICY_SLO_AWARE,
    KEY_REJECT_REASON,
    REJECT_REASON_SLO_ADMISSION,
    SchedulerRequest,
    SchedulerRequestType,
)
from motor.coordinator.scheduler.scheduler import Scheduler
from motor.coordinator.scheduler.slo.admission import SLOAdmissionController
from motor.coordinator.scheduler.slo.predictor import ROLE_DECODE, ROLE_PREFILL, SLOPredictor
from motor.common.resources.http_msg_spec import EventType


def _make_instance(iid: int, role: PDRole, ep_id: int, active_tokens: float = 0.0) -> Instance:
    ep = Endpoint(id=ep_id, ip=f"10.0.0.{iid}", business_port=str(18000 + ep_id), status=EndpointStatus.NORMAL)
    ep.workload = Workload(active_tokens=active_tokens)
    ins = Instance(
        job_name=f"job-{iid}",
        model_name="qwen3-8b",
        id=iid,
        role=role.value,
        status=InsStatus.ACTIVE,
        parallel_config=ParallelConfig(dp_size=1, tp_size=1),
        engine_type="vllm",
    )
    ins.add_endpoints(f"10.0.0.{iid}", {ep_id: ep})
    ins.gathered_workload = Workload(active_tokens=active_tokens)
    return ins


def test_repro_bug1_admission_shrink_clamped_by_inflight_under_overload():
    """Bug 1: When inflight == limit (e.g. REPORT_LATENCY arrives before release or queue refills),
    max(new_limit, inflight) blocks shrinking completely (0 reduction) AND wipes the TPOT window."""
    pred = SLOPredictor()
    adm = SLOAdmissionController(pred, slo_tpot_ms=50.0, deadzone_ms=5.0, recent_window=20, default_max_concurrency=64)
    key = (1, 1)
    adm.register_endpoint(key, 64)
    for _ in range(64):
        adm.note_allocation(key)
    assert adm.get_inflight(key) == 64
    # Feed 20 overloaded TPOT samples (150ms >> 55ms target+deadzone)
    for _ in range(20):
        pred.update_sample(key, ROLE_DECODE, 0.0, 150.0, 1000, 64, 100)
    # Call adjust() while inflight is still 64 (exact race when REPORT_LATENCY fires before release)
    adm.adjust(key)
    # Limit stayed stuck at 64 instead of shrinking to 32, AND the TPOT window was wiped!
    assert adm.get_limit(key) == 64, f"Expected stuck at 64, got {adm.get_limit(key)}"
    assert pred.get_recent_tpot(key, 20) == 0.0, "TPOT window was cleared even though limit did not shrink"


def test_repro_bug2_admission_undershoot_single_wave_limit_explosion():
    """Bug 2: Undershoot branch does NOT clear TPOT window, so consecutive completions from ONE
    healthy wave (C=16, TPOT=48ms < 50ms) exponentially explode limit from 16 -> 256 in 12 reports."""
    pred = SLOPredictor()
    adm = SLOAdmissionController(pred, slo_tpot_ms=50.0, deadzone_ms=5.0, recent_window=20, default_max_concurrency=256)
    key = (1, 1)
    adm.register_endpoint(key, 256)
    # Simulate state converged at limit=16, bounds=[0, 32]
    state = adm._states[key]
    state.limit = 16
    state.lower = 0
    state.upper = 32
    # Seed 2 healthy samples (minimum 20*0.1=2)
    pred.update_sample(key, ROLE_DECODE, 0.0, 48.0, 1000, 16, 50)
    pred.update_sample(key, ROLE_DECODE, 0.0, 48.0, 1000, 16, 50)
    limits = [adm.get_limit(key)]
    for _ in range(16):
        pred.update_sample(key, ROLE_DECODE, 0.0, 48.0, 1000, 16, 50)
        adm.adjust(key)
        limits.append(adm.get_limit(key))
    # Limit exploded from 16 to >= 120 within a single 16-request wave!
    assert limits[-1] >= 120, f"Expected runaway explosion >= 120, got trajectory {limits}"


def test_repro_bug3_hot_reload_lower_cap_leaves_stale_lower_bound():
    """Bug 3: Hot-reloading default_max_concurrency down clamps limit & upper, NOT state.lower."""
    pred = SLOPredictor()
    adm = SLOAdmissionController(pred, slo_tpot_ms=50.0, deadzone_ms=5.0, recent_window=20, default_max_concurrency=256)
    key = (1, 1)
    adm.register_endpoint(key, 256)
    state = adm._states[key]
    state.limit = 200
    state.lower = 200
    state.upper = 256
    # Hot reload cap down to 32
    adm.update_config(default_max_concurrency=32)
    assert state.limit == 32
    assert state.upper == 32
    assert state.lower == 200, f"Bug confirmed: state.lower={state.lower} > max_concurrency=32!"
    # Now even on severe overshoot (200ms), first adjust fails to shrink below 32!
    for _ in range(5):
        pred.update_sample(key, ROLE_DECODE, 0.0, 200.0, 1000, 10, 10)
    adm.adjust(key, current_inflight=0)
    assert adm.get_limit(key) == 32, f"Expected failed shrink stuck at 32 due to lower=200, got {adm.get_limit(key)}"


def test_repro_bug4_slo_aware_scale_drowning_and_idle_endpoint_inversion():
    """Bug 4: (a) Raw active_tokens load_score drowns out 10x SLO violation with default weights;
    (b) Idle endpoint (batch=0) uses cold-start a*prompt_tokens -> 28x WORSE predicted penalty than busy endpoint!"""
    pred = SLOPredictor()
    # (a) Scale drowning: ep1 has 500ms TPOT (10x target!) and 1000 tokens; ep2 has 25ms TPOT (0.5x target) and 1020 tokens
    ep_slow = _make_instance(1, PDRole.ROLE_D, 1, active_tokens=1000.0)
    ep_fast = _make_instance(2, PDRole.ROLE_D, 2, active_tokens=1020.0)
    for _ in range(10):
        pred.update_sample((1, 1), ROLE_DECODE, 0.0, 500.0, 1000, 10, 100)
        pred.update_sample((2, 2), ROLE_DECODE, 0.0, 25.0, 1000, 10, 100)
    s_slow = SLOAwarePolicy.calculate_score_breakdown(
        ep_slow, ep_slow.get_all_endpoints()[0], role=PDRole.ROLE_D, predictor=pred, tokens=1000
    )
    s_fast = SLOAwarePolicy.calculate_score_breakdown(
        ep_fast, ep_fast.get_all_endpoints()[0], role=PDRole.ROLE_D, predictor=pred, tokens=1000
    )
    # Slow endpoint (500ms TPOT, 10x violation!) STILL BEATS fast endpoint (25ms TPOT) because 1000 vs 1020 tokens!
    assert s_slow[0] < s_fast[0], f"Expected slow ({s_slow}) < fast ({s_fast}) due to token scale drowning"

    # (b) Idle endpoint inversion: batch=0 predicts 0.2181*4096 + 29.961 = 923.3ms vs batch=10 predicts 32.14ms!
    pred_idle_ms = pred.predict((3, 3), role=ROLE_DECODE, tokens=4096, batch=0, kv_blocks=0)
    pred_busy_ms = pred.predict((4, 4), role=ROLE_DECODE, tokens=4096, batch=10, kv_blocks=100)
    assert pred_idle_ms > 25 * pred_busy_ms, f"Idle predicted {pred_idle_ms:.1f}ms vs busy {pred_busy_ms:.1f}ms"


@pytest.mark.asyncio
async def test_repro_bug5_slo_aware_topk3_deadlock_with_4_decode_endpoints():
    """Bug 5: With 4 decode endpoints and slo_aware + slo_admission_enable=True,
    if top-3 lowest-token endpoints are at their shrunk admission limits while d4 has huge free capacity,
    Scheduler rejects with REJECT_REASON_SLO_ADMISSION instead of picking d4!"""
    cfg = CoordinatorConfig()
    cfg.scheduler_config.prefill_scheduler_type = SchedulerType.SLO_AWARE
    cfg.scheduler_config.decode_scheduler_type = SchedulerType.SLO_AWARE
    cfg.scheduler_config.slo_admission_enable = True
    cfg.scheduler_config.slo_admission_max_concurrency = 64

    im = InstanceManager(cfg)
    d1 = _make_instance(1, PDRole.ROLE_D, 1, active_tokens=1000.0)
    d2 = _make_instance(2, PDRole.ROLE_D, 2, active_tokens=1000.0)
    d3 = _make_instance(3, PDRole.ROLE_D, 3, active_tokens=1000.0)
    d4 = _make_instance(4, PDRole.ROLE_D, 4, active_tokens=5000.0)
    await im.refresh_instances(EventType.SET, [d1, d2, d3, d4])

    sched = Scheduler(im, cfg)
    pred = SLOPredictor()
    adm = SLOAdmissionController(pred, default_max_concurrency=64, enabled=True)
    for iid in (1, 2, 3):
        adm.register_endpoint((iid, iid), 2)
        adm.note_allocation((iid, iid))
        adm.note_allocation((iid, iid))  # inflight == limit == 2 (FULL)
    adm.register_endpoint((4, 4), 64)
    adm.note_allocation((4, 4))  # d4 has 63 free slots!

    disp = _SchedulerRequestDispatcher(im, sched, cfg, slo_predictor=pred, slo_admission=adm)

    # Worker ranks by load only with top_k=3 -> proposes [d1, d2, d3], dropping d4!
    ranked = SLOAwarePolicy.select_endpoint_candidates_from_list(
        [d1, d2, d3, d4], role=PDRole.ROLE_D, top_k=3
    )
    assert [(c.instance.id, c.endpoint.id) for c in ranked] == [(1, 1), (2, 2), (3, 3)]

    req = SchedulerRequest(
        request_type=SchedulerRequestType.ALLOCATE_ONLY.value,
        request_id="req-1",
        data={
            "instance_id": ranked[0].instance.id,
            "endpoint_id": ranked[0].endpoint.id,
            "candidates": [{"instance_id": c.instance.id, "endpoint_id": c.endpoint.id} for c in ranked],
            "role": PDRole.ROLE_D.value,
            "req_id": "r1",
            "workload_active_tokens": 500.0,
            "candidate_policy": CANDIDATE_POLICY_SLO_AWARE,
        },
    )
    resp = await disp._handle_allocate_only(req)
    # BUG: Returns None + REJECT_REASON_SLO_ADMISSION even though d4 has 63 free slots!
    assert resp.data["instance"] is None
    assert resp.data.get(KEY_REJECT_REASON) == REJECT_REASON_SLO_ADMISSION


@pytest.mark.asyncio
async def test_repro_bug6_round_robin_no_failover_when_one_endpoint_at_limit():
    """Bug 6: With round_robin + slo_admission_enable=True, if candidate d1 is at limit
    while d2 is completely idle (inflight=0), Scheduler rejects instead of picking d2."""
    cfg = CoordinatorConfig()
    cfg.scheduler_config.decode_scheduler_type = SchedulerType.ROUND_ROBIN
    cfg.scheduler_config.slo_admission_enable = True

    im = InstanceManager(cfg)
    d1 = _make_instance(1, PDRole.ROLE_D, 1)
    d2 = _make_instance(2, PDRole.ROLE_D, 2)
    await im.refresh_instances(EventType.SET, [d1, d2])

    sched = Scheduler(im, cfg)
    pred = SLOPredictor()
    adm = SLOAdmissionController(pred, default_max_concurrency=64, enabled=True)
    adm.register_endpoint((1, 1), 1)
    adm.note_allocation((1, 1))  # d1 FULL
    adm.register_endpoint((2, 2), 64)  # d2 EMPTY (64 free slots!)

    disp = _SchedulerRequestDispatcher(im, sched, cfg, slo_predictor=pred, slo_admission=adm)
    req = SchedulerRequest(
        request_type=SchedulerRequestType.ALLOCATE_ONLY.value,
        request_id="req-rr",
        data={
            "instance_id": 1,
            "endpoint_id": 1,
            "candidates": [{"instance_id": 1, "endpoint_id": 1}],
            "role": PDRole.ROLE_D.value,
            "req_id": "r-rr",
            "workload_active_tokens": 0.0,
            "candidate_policy": CANDIDATE_POLICY_ROUND_ROBIN,
        },
    )
    resp = await disp._handle_allocate_only(req)
    assert resp.data["instance"] is None
    assert resp.data.get(KEY_REJECT_REASON) == REJECT_REASON_SLO_ADMISSION


def test_repro_bug7_hot_reload_disable_switches_release_to_cas_leaking_inflight():
    """Bug 7: Hot-reloading slo_admission_enable True -> False makes client._use_rpc_allocate(ROLE_D)
    immediately return False, so in-flight RPC-allocated requests release via SHM CAS instead of
    UPDATE_WORKLOAD RPC, permanently leaking SchedulerServer slo_admission.inflight."""
    client_cfg = SchedulerClientConfig(
        decode_scheduler_type="load_balance",
        slo_admission_enable=True,
    )
    client = AsyncSchedulerClient(client_cfg)
    assert client._use_rpc_allocate(PDRole.ROLE_D) is True
    # Hot reload disables slo_admission_enable while requests are in-flight
    new_sched_cfg = SchedulerConfig(slo_admission_enable=False)
    client.update_scheduler_config(new_sched_cfg)
    # Release path checks _use_rpc_allocate(params.role) -> NOW FALSE!
    assert client._use_rpc_allocate(PDRole.ROLE_D) is False


def test_repro_bug8_queue_wait_metric_stuck_forever_and_snapshot_wiped_on_none():
    """Bug 8: (a) motor:slo_queue_wait_seconds stays stuck at historical overload value forever
    because 0ms queue_wait samples are never recorded;
    (b) MetricsCollector._refresh_slo_metrics_snapshot overwrites snapshot with None on failure."""
    cfg = CoordinatorConfig()
    im = InstanceManager(cfg)
    sched = Scheduler(im, cfg)
    disp = _SchedulerRequestDispatcher(im, sched, cfg)

    # 12 overloaded requests with 5000ms queue wait
    for i in range(12):
        disp._handle_report_latency(
            SchedulerRequest(
                SchedulerRequestType.REPORT_LATENCY.value,
                f"lat-{i}",
                {"instance_id": 1, "endpoint_id": 1, "role": "decode", "ttft_ms": 5100.0, "tpot_ms": 50.0, "queue_wait_ms": 5000.0},
            )
        )
    snap1 = disp._handle_query_slo_metrics(SchedulerRequest(SchedulerRequestType.QUERY_SLO_METRICS.value, "m1", {})).data
    assert snap1["queue_wait_avg_ms"] == pytest.approx(5000.0)

    # Now 500 completely healthy requests arrive with 0ms queue wait!
    for i in range(500):
        disp._handle_report_latency(
            SchedulerRequest(
                SchedulerRequestType.REPORT_LATENCY.value,
                f"ok-{i}",
                {"instance_id": 1, "endpoint_id": 1, "role": "decode", "ttft_ms": 50.0, "tpot_ms": 20.0, "queue_wait_ms": 0.0},
            )
        )
    snap2 = disp._handle_query_slo_metrics(SchedulerRequest(SchedulerRequestType.QUERY_SLO_METRICS.value, "m2", {})).data
    # BUG: STILL 5000.0ms after 500 zero-wait requests!
    assert snap2["queue_wait_avg_ms"] == pytest.approx(5000.0)

    # (b) MetricsCollector._refresh_slo_metrics_snapshot wipes snapshot on None return
    mc = MetricsCollector()
    mc._slo_metrics_snapshot = snap2
    mc.set_slo_metrics_provider(lambda: None)
    mc._refresh_slo_metrics_snapshot()
    assert mc._slo_metrics_snapshot is None, "Snapshot was wiped instead of keeping previous value!"


@pytest.mark.asyncio
async def test_repro_bug9_predictor_leaks_models_on_scale_in():
    """Bug 9: EventType.DEL cleans up SLOAdmissionController but NEVER cleans up SLOPredictor._models."""
    cfg = CoordinatorConfig()
    im = InstanceManager(cfg)
    d1 = _make_instance(101, PDRole.ROLE_D, 1)
    await im.refresh_instances(EventType.SET, [d1])
    sched = Scheduler(im, cfg)
    pred = SLOPredictor()
    adm = SLOAdmissionController(pred, enabled=True)
    adm.register_endpoint((101, 1), 64)
    pred.update_sample((101, 1), ROLE_DECODE, 0.0, 45.0, 1000, 4, 20)
    assert (101, 1) in pred._models
    assert adm.get_limit((101, 1)) == 64

    disp = _SchedulerRequestDispatcher(im, sched, cfg, slo_predictor=pred, slo_admission=adm)
    await disp.apply_refresh(EventType.DEL, [d1])
    assert adm.get_limit((101, 1)) is None  # cleaned up
    assert (101, 1) in pred._models, "SLOPredictor._models leaked deleted endpoint!"

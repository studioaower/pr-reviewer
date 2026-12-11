#!/usr/bin/env bash
set -eo pipefail

LOG="/lab/logs/master_1h_suite.log"
exec > >(tee -a "$LOG") 2>&1

echo "============================================================"
echo "PR #1861 24-NPU (16P+8D) 71-MINUTE STRESS BENCHMARK STARTED"
echo "Start time (UTC): $(date -u '+%Y-%m-%d %H:%M:%S')"
echo "============================================================"

# Clean old calibration files from /lab/results while preserving pollers
rm -f /lab/results/p*_raw.jsonl /lab/results/p*_timeseries.jsonl /lab/results/p*_summary.json /lab/results/p*_metrics.txt
mkdir -p /lab/results

# Regenerate all coordinator configs with calibrated slo_tpot_ms=38
python3 /lab/gen_configs.py 38

# Ensure coord_poller is running on fresh telemetry file for the 1h suite
pkill -f "[c]oord_poller.py" 2>/dev/null || true
sleep 1
rm -f /lab/results/coord_1h_telemetry.jsonl
nohup python3 /lab/coord_poller.py /lab/results/coord_1h_telemetry.jsonl 3 </dev/null >/lab/logs/coord_poller_1h.log 2>&1 &
sleep 2

snapshot_slo_metrics() {
  local tag="$1"
  echo "--- [snapshot] motor:slo_* metrics ($tag) ---"
  curl -s "http://127.0.0.1:1027/metrics?type=full" | grep -E "^motor:slo_" | tee "/lab/results/${tag}_metrics.txt" || true
  echo "--- [snapshot] /dev/shm/motor-alloc-* ($tag) ---"
  ls -la /dev/shm/motor-alloc-* 2>/dev/null | head -20 || echo "none"
}

check_all_24_health() {
  local ok=0
  for p in $(seq 18100 18107); do
    [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 http://179.170.2.3:$p/health || echo 000)" = "200" ] && ok=$((ok+1))
  done
  for p in $(seq 18108 18115); do
    [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 http://179.180.4.3:$p/health || echo 000)" = "200" ] && ok=$((ok+1))
  done
  for p in $(seq 18200 18207); do
    [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 http://179.183.4.2:$p/health || echo 000)" = "200" ] && ok=$((ok+1))
  done
  echo "[health] 24-NPU engines healthy: ${ok}/24"
}

check_all_24_health

# ============================================================
# PHASE 1 (10 min = 600s): upstream/master baseline (load_balance, 8 workers)
# ============================================================
echo ""; echo ">>> PHASE 1/9: p1_upstream_baseline (600s, C=448, ~4.7K prompt, 256 out)"
bash /lab/start_coordinator.sh /lab/src_upstream /lab/configs/p1_upstream.json p1_upstream
python3 /lab/bench_pr1861_1h.py \
  --phase p1_upstream_baseline \
  --duration 600 --concurrency 448 --prompt-tokens 2600 --max-tokens 256 --drain-timeout 60
check_all_24_health

# ============================================================
# PHASE 2 (8 min = 480s): PR #1861 SLO OFF parity (load_balance, slo_admission_enable=false)
# ============================================================
echo ""; echo ">>> PHASE 2/9: p2_pr1861_disabled (480s, C=448, ~4.7K prompt, 256 out)"
bash /lab/start_coordinator.sh /lab/src_pr1861 /lab/configs/p2_pr1861_off.json p2_pr1861_off
python3 /lab/bench_pr1861_1h.py \
  --phase p2_pr1861_disabled \
  --duration 480 --concurrency 448 --prompt-tokens 2600 --max-tokens 256 --drain-timeout 60
snapshot_slo_metrics p2_pr1861_disabled
check_all_24_health

# ============================================================
# PHASE 3 (12 min = 720s): PR #1861 SLO Admission ON sustained overload (slo_tpot=38ms)
# ============================================================
echo ""; echo ">>> PHASE 3/9: p3_pr1861_admission (720s, C=448, slo_tpot=38ms, deadzone=5ms)"
bash /lab/start_coordinator.sh /lab/src_pr1861 /lab/configs/p3_admission_overload.json p3_admission
python3 /lab/bench_pr1861_1h.py \
  --phase p3_pr1861_admission \
  --duration 720 --concurrency 448 --prompt-tokens 2600 --max-tokens 256 --drain-timeout 60
sleep 5
snapshot_slo_metrics p3_pr1861_admission_post_drain
check_all_24_health

# ============================================================
# PHASE 4 (10 min = 600s): Dynamic wave + 25s queue timeout + 10% early client cancel + recovery
# ============================================================
echo ""; echo ">>> PHASE 4/9: p4_wave_disconnect_recovery (600s wave: 180@C64 -> 240@C480 -> 180@C64, 10% cancel)"
bash /lab/start_coordinator.sh /lab/src_pr1861 /lab/configs/p4_wave_recovery.json p4_wave
python3 /lab/bench_pr1861_1h.py \
  --phase p4_wave_disconnect_recovery \
  --wave "180:64,240:480,180:64" --prompt-tokens 2600 --max-tokens 256 \
  --cancel-rate 0.08 --cancel-after-s 0.8 --drain-timeout 60
sleep 8
snapshot_slo_metrics p4_wave_post_drain
check_all_24_health

# ============================================================
# PHASE 5a (5 min = 300s): slo_aware (default weights 1/1/1, admission OFF) - Homogeneous
# ============================================================
echo ""; echo ">>> PHASE 5a/9: p5a_slo_aware_homo (300s, C=320, decode=slo_aware w=1/1/1)"
bash /lab/start_coordinator.sh /lab/src_pr1861 /lab/configs/p5_slo_aware_default.json p5_slo_aware
python3 /lab/bench_pr1861_1h.py \
  --phase p5a_slo_aware_homo \
  --duration 300 --concurrency 320 --prompt-tokens 2400 --max-tokens 256 --drain-timeout 50

# ============================================================
# PHASE 5b (5 min = 300s): slo_aware (default weights 1/1/1) - Asymmetric degraded d0,d1,d2
# ============================================================
echo ""; echo ">>> PHASE 5b/9: p5b_slo_aware_asym (300s, C=256 + direct bg C=96 on d0..d2)"
python3 /lab/bench_pr1861_1h.py \
  --phase p5b_slo_aware_asym \
  --duration 300 --concurrency 256 --prompt-tokens 2400 --max-tokens 256 \
  --bg-targets "http://179.183.4.2:18200,http://179.183.4.2:18201,http://179.183.4.2:18202" \
  --bg-concurrency 96 --drain-timeout 50
check_all_24_health

# ============================================================
# PHASE 6a (6 min = 360s): slo_aware + admission ON under asymmetric degraded d0,d1,d2 (Top-K=3 test!)
# ============================================================
echo ""; echo ">>> PHASE 6a/9: p6a_slo_aware_adm_asym (360s, C=288 + bg C=96 on d0..d2, Top-K=3 test)"
bash /lab/start_coordinator.sh /lab/src_pr1861 /lab/configs/p6a_slo_aware_adm.json p6a_slo_adm
python3 /lab/bench_pr1861_1h.py \
  --phase p6a_slo_aware_adm_asym \
  --duration 360 --concurrency 288 --prompt-tokens 2400 --max-tokens 256 \
  --bg-targets "http://179.183.4.2:18200,http://179.183.4.2:18201,http://179.183.4.2:18202" \
  --bg-concurrency 96 --drain-timeout 50
sleep 8
snapshot_slo_metrics p6a_post_drain

# ============================================================
# PHASE 6b (5 min = 300s): slo_aware tuned weights (w_slo=5000, w_pred=0) - Asymmetric d0,d1,d2
# ============================================================
echo ""; echo ">>> PHASE 6b/9: p6b_slo_aware_tuned_asym (300s, C=256, w_slo=5000 w_pred=0 + bg C=96 on d0..d2)"
bash /lab/start_coordinator.sh /lab/src_pr1861 /lab/configs/p6b_slo_aware_tuned.json p6b_slo_tuned
python3 /lab/bench_pr1861_1h.py \
  --phase p6b_slo_aware_tuned_asym \
  --duration 300 --concurrency 256 --prompt-tokens 2400 --max-tokens 256 \
  --bg-targets "http://179.183.4.2:18200,http://179.183.4.2:18201,http://179.183.4.2:18202" \
  --bg-concurrency 96 --drain-timeout 50
check_all_24_health

# ============================================================
# PHASE 7a (5 min = 300s): Live Hot-Reload Stress (slo_tpot, max_concurrency, enable True->False->True)
# ============================================================
echo ""; echo ">>> PHASE 7a/9: p7a_hot_reload_live (240s active + drain, 4 live hot-reloads)"
python3 /lab/gen_configs.py 38
bash /lab/start_coordinator.sh /lab/src_pr1861 /lab/configs/p7a_hot_reload.json p7a_hot_reload
python3 /lab/bench_pr1861_1h.py \
  --phase p7a_hot_reload_live \
  --duration 240 --concurrency 192 --prompt-tokens 2200 --max-tokens 256 \
  --hot-reload-spec /lab/configs/p7a_hot_reload_spec.json --drain-timeout 60
echo "[p7a] Waiting 20s after full drain to inspect ghost inflight leak (Bug #7)..."
sleep 20
snapshot_slo_metrics p7a_post_drain_ghost_check

# ============================================================
# PHASE 7b (5 min = 300s): Control-Plane Max-QPS Stress (SHM CAS vs ALLOCATE_WITH_LEASE RPC)
# ============================================================
echo ""; echo ">>> PHASE 7b-1/9: p7b_cp_cas (150s, C=256, short prompt=256 out=32, SHM CAS)"
bash /lab/start_coordinator.sh /lab/src_pr1861 /lab/configs/p2_pr1861_off.json p7b_cp_cas
python3 /lab/bench_pr1861_1h.py \
  --phase p7b_cp_cas \
  --duration 150 --concurrency 256 --prompt-tokens 256 --max-tokens 32 --reuse-prefix --drain-timeout 30

echo ""; echo ">>> PHASE 7b-2/9: p7b_cp_rpc_lease (150s, C=256, short prompt=256 out=32, ALLOCATE_WITH_LEASE RPC)"
bash /lab/start_coordinator.sh /lab/src_pr1861 /lab/configs/p7b_rpc_overhead.json p7b_cp_rpc
python3 /lab/bench_pr1861_1h.py \
  --phase p7b_cp_rpc_lease \
  --duration 150 --concurrency 256 --prompt-tokens 256 --max-tokens 32 --reuse-prefix --drain-timeout 30
sleep 5
snapshot_slo_metrics p7b_cp_rpc_post_drain

# Final marker
echo "DONE" > /lab/results/current_phase.txt
check_all_24_health
echo "============================================================"
echo "PR #1861 71-MINUTE STRESS BENCHMARK COMPLETED SUCCESSFULLY!"
echo "End time (UTC): $(date -u '+%Y-%m-%d %H:%M:%S')"
echo "============================================================"

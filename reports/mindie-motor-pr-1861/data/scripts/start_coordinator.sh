#!/usr/bin/env bash
set -eo pipefail

SRC_DIR="$1"     # /lab/src_upstream or /lab/src_pr1861
CFG_PATH="$2"    # path to coordinator json config
TAG="$3"         # log tag

mkdir -p /lab/logs/motor /lab/results

pkill -f "motor.coordinator" 2>/dev/null || true
sleep 3
pkill -9 -f "motor.coordinator" 2>/dev/null || true
sleep 1

# Log any leftover receipt dirs before cleaning
leftover=$(ls -d /dev/shm/motor-alloc-* 2>/dev/null | wc -l || echo 0)
echo "[coord] leftover /dev/shm/motor-alloc-* before start: ${leftover}"
rm -rf /dev/shm/mindie_workload_* /dev/shm/mindie_kv_usage_* /dev/shm/mindie_sched_metrics_* /dev/shm/motor-alloc-* 2>/dev/null || true

export PYTHONPATH="${SRC_DIR}"
export USER_CONFIG_PATH="${CFG_PATH}"
export MOTOR_LOG_PATH="/lab/logs/motor_${TAG}"
export PYTHONHASHSEED=0
mkdir -p "${MOTOR_LOG_PATH}"

echo "[coord] starting Coordinator (${TAG}) src=${SRC_DIR} cfg=${CFG_PATH}"
nohup python3 -m motor.coordinator.main </dev/null > "/lab/logs/coord_${TAG}.log" 2>&1 &

for i in $(seq 1 45); do
  if curl -fsS http://127.0.0.1:1026/liveness >/dev/null 2>&1; then
    echo "[coord] liveness OK after ${i}s"
    break
  fi
  sleep 1
done

# Register 16 Prefill (8 on 179.170.2.3, 8 on 179.180.4.3) + 8 Decode (8 on 179.183.4.2)
python3 -m motor.coordinator.register set \
  --coordinator http://127.0.0.1 \
  --mgmt-port 1026 \
  --model-name qwen3-8b \
  --prefill 179.170.2.3:18100 \
  --prefill 179.170.2.3:18101 \
  --prefill 179.170.2.3:18102 \
  --prefill 179.170.2.3:18103 \
  --prefill 179.170.2.3:18104 \
  --prefill 179.170.2.3:18105 \
  --prefill 179.170.2.3:18106 \
  --prefill 179.170.2.3:18107 \
  --prefill 179.180.4.3:18108 \
  --prefill 179.180.4.3:18109 \
  --prefill 179.180.4.3:18110 \
  --prefill 179.180.4.3:18111 \
  --prefill 179.180.4.3:18112 \
  --prefill 179.180.4.3:18113 \
  --prefill 179.180.4.3:18114 \
  --prefill 179.180.4.3:18115 \
  --decode 179.183.4.2:18200 \
  --decode 179.183.4.2:18201 \
  --decode 179.183.4.2:18202 \
  --decode 179.183.4.2:18203 \
  --decode 179.183.4.2:18204 \
  --decode 179.183.4.2:18205 \
  --decode 179.183.4.2:18206 \
  --decode 179.183.4.2:18207

sleep 3
echo "[coord] readiness:"
curl -s http://127.0.0.1:1026/readiness && echo ""
echo "[coord] worker process count:"
pgrep -f "motor.coordinator" | wc -l

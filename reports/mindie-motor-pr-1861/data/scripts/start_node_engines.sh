#!/usr/bin/env bash
set -eo pipefail

ROLE="$1"       # prefill | decode
NODE_IP="$2"    # e.g. 179.170.2.3
START_IDX="$3"  # e.g. 0 (p0..p7), 8 (p8..p15), 0 (d0..d7)
BASE_PORT="$4"  # e.g. 18100, 18108, 18200
BASE_KV="$5"    # e.g. 30000, 30800, 31600

set +e
source /usr/local/Ascend/cann/set_env.sh 2>/dev/null || true
source /usr/local/Ascend/nnal/atb/set_env.sh 2>/dev/null || true
set -e

export LD_LIBRARY_PATH="/usr/local/python3.12.16/lib/python3.12/site-packages/mooncake:${LD_LIBRARY_PATH:-}"
export PYTHONHASHSEED=0
export HCCL_IF_IP="${NODE_IP}"
export GLOO_SOCKET_IFNAME=enp189s0f0
export TP_SOCKET_IFNAME=enp189s0f0
export HCCL_INTRA_ROCE_ENABLE=1
export ASCEND_LOCAL_COMM_RES='{"version":"1.3"}'
export VLLM_MOONCAKE_ABORT_REQUEST_TIMEOUT=600

MODEL_PATH="/mnt/weight/Qwen3-8B"
MODEL_NAME="qwen3-8b"

mkdir -p /lab/logs /lab/cache

pkill -f "vllm serve" 2>/dev/null || true
sleep 2

for local_npu in 0 1 2 3 4 5 6 7; do
  idx=$((START_IDX + local_npu))
  port=$((BASE_PORT + local_npu))
  kv_port=$((BASE_KV + local_npu * 100))
  if [[ "$ROLE" == "prefill" ]]; then
    name="p${idx}"
    kv_role="kv_producer"
  else
    name="d${idx}"
    kv_role="kv_consumer"
  fi
  mkdir -p "/lab/cache/${name}"
  kv_transfer="{\"kv_connector\":\"MooncakeConnectorV1\",\"kv_buffer_device\":\"npu\",\"kv_role\":\"${kv_role}\",\"kv_port\":\"${kv_port}\",\"engine_id\":\"${name}\",\"kv_connector_extra_config\":{\"prefill\":{\"dp_size\":1,\"tp_size\":1},\"decode\":{\"dp_size\":1,\"tp_size\":1}}}"

  echo "[launch] ${name} on ${NODE_IP} NPU=${local_npu} port=${port} kv_port=${kv_port} role=${kv_role}"
  ASCEND_RT_VISIBLE_DEVICES="${local_npu}" \
  VLLM_CACHE_ROOT="/lab/cache/${name}" \
  nohup vllm serve "${MODEL_PATH}" \
    --host 0.0.0.0 \
    --port "${port}" \
    --served-model-name "${MODEL_NAME}" \
    --tensor-parallel-size 1 \
    --block-size 128 \
    --enable-prefix-caching \
    --enforce-eager \
    --max-model-len 32768 \
    --max-num-batched-tokens 32768 \
    --gpu-memory-utilization 0.90 \
    --seed 1024 \
    --trust-remote-code \
    --kv-transfer-config "${kv_transfer}" \
    </dev/null > "/lab/logs/${name}.log" 2>&1 &
  sleep 2
done

echo "[launch] all 8 ${ROLE} engines spawned on ${NODE_IP}"

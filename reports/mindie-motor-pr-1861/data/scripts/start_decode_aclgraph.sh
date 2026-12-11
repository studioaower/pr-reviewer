#!/usr/bin/env bash
set -eo pipefail

NODE_IP="179.183.4.2"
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
sleep 3
pkill -9 -f "vllm serve" 2>/dev/null || true
sleep 2

for local_npu in 0 1 2 3 4 5 6 7; do
  name="d${local_npu}"
  port=$((18200 + local_npu))
  kv_port=$((31600 + local_npu * 100))
  mkdir -p "/lab/cache/${name}"
  kv_transfer="{\"kv_connector\":\"MooncakeConnectorV1\",\"kv_buffer_device\":\"npu\",\"kv_role\":\"kv_consumer\",\"kv_port\":\"${kv_port}\",\"engine_id\":\"${name}\",\"kv_connector_extra_config\":{\"prefill\":{\"dp_size\":1,\"tp_size\":1},\"decode\":{\"dp_size\":1,\"tp_size\":1}}}"

  echo "[launch-aclgraph] ${name} on ${NODE_IP} NPU=${local_npu} port=${port} kv_port=${kv_port}"
  ASCEND_RT_VISIBLE_DEVICES="${local_npu}" \
  VLLM_CACHE_ROOT="/lab/cache/${name}" \
  nohup vllm serve "${MODEL_PATH}" \
    --host 0.0.0.0 \
    --port "${port}" \
    --served-model-name "${MODEL_NAME}" \
    --tensor-parallel-size 1 \
    --block-size 128 \
    --enable-prefix-caching \
    --max-model-len 32768 \
    --max-num-batched-tokens 32768 \
    --gpu-memory-utilization 0.90 \
    --seed 1024 \
    --trust-remote-code \
    --kv-transfer-config "${kv_transfer}" \
    </dev/null > "/lab/logs/${name}.log" 2>&1 &
  sleep 2
done
echo "[launch-aclgraph] all 8 decode engines spawned"

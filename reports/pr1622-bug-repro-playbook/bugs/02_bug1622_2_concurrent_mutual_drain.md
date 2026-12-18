# Bug #02 (!1622 #2): 并发缩容缺乏排空互斥租约（Pod A 与 Pod B 互相把对方选成迁出目标）

## 1. Metadata

| Field | Value |
| --- | --- |
| **Bug ID** | `Bug #02` / `!1622 #2` (`02_bug1622_2_concurrent_mutual_drain`) |
| **Severity** | `P0` (PR !1622) |
| **Target Repo & Base Commit** | `Ascend/MindIE-Motor` @ `163d57c5` (includes upstream PR `#1847` @ `d9183c8f`) |
| **Exact Source Locations (`163d57c5`)** | `motor/controller/fault_tolerance/kv_migration_service.py:245-294` |
| **Target Environments** | **A3, A5** (primary: `A3`) |
| **Minimum Hardware** | **Track A (Live Cluster)**: Single A3 host with **4 free NPUs** (`1P3D`, `p_pod_npu_num=1`, `d_pod_npu_num=1`, `Qwen3-8B` TP=1; 4-field tweak adapts to 8-card `Qwen3-32B` TP=2) and vanilla K8s (zero extra CRDs via `deploy_mode: multi_deployment`).<br/>**Track B (Deterministic Local/CPU)**: Any Linux/macOS CPU host with Python 3.10+ (0 NPUs). |
| **Estimated Time** | **Track A**: ~15 min (deploy + warm-up + 6A/6B trigger); **Track B**: ~1 sec |
| **Repro PR Fork Branch** | `aower/MindIE-Motor!11` — branch `docs/repro-playbook-pr1622-pr1847-a3-a5` @ `8ec8743a` (https://gitcode.com/aower/MindIE-Motor/pull/11) |
| **Fix PRs (Scheme 2++)** | `aower/MindIE-Motor!3` (`feat/s2-storage-decommission-base` @ `1ba7ff05`) + `aower/memcache!1` (`99d326d3`) |
| **Web Playbook Reference** | https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/#bug-02 |

### Root Cause & Why Standard QA Missed It

- **QA Blind Spot**: QA 常规功能用例每次只把副本数 `-1`（单 Pod 串行缩容），极少模拟 HPA 潮汐或运维一次性把副本数 `3 -> 1`（或 `64 -> 32`）的并发缩容窗口；在双 Pod 同时收到 `preStop` 请求 `plan_provider_exit` 时，两者在 `InstanceManager` 中都还是 `ACTIVE`，缺乏全局排空租约表就会互选对方为目的地。

**`motor/controller/fault_tolerance/kv_migration_service.py:245-294`** (`163d57c5`):
```python
candidates = cross_instance_targets(manager, instance, {node.pod_ip for node in members})
# 无 DrainingLeaseRegistry 互斥登记：Pod A 规划完未标记 draining，Pod B 紧接着把 Pod A 选入 targets
```

---

## 2. Agent Execution Contract

### Non-Interactive Pre-Flight Checks

Execute this non-interactive pre-flight check before running Track A or Track B. Abort immediately with `ENV_SETUP_ERROR` if a hard requirement fails:

```bash
set -euo pipefail

# 1. Verify MindIE-Motor repo & exact commit (163d57c5 for baseline repro, or 1ba7ff05/496ad41d for Scheme 2 verification)
MOTOR_REPO="${MOTOR_REPO:-$PWD}"
git -C "${MOTOR_REPO}" rev-parse --is-inside-work-tree >/dev/null
REPO_SHA="$(git -C "${MOTOR_REPO}" rev-parse --short HEAD)"
echo "MOTOR_REPO=${MOTOR_REPO} HEAD=${REPO_SHA}"

# 2. Verify Python 3 & core runtime imports (required for both Track A and Track B)
python3 --version
PYTHONPATH="${MOTOR_REPO}:${MOTOR_REPO}/examples/deployer" \
  python3 -c "import yaml, requests; print('PY_DEPS_OK')" \
  || { echo "ENV_SETUP_ERROR: missing Python deps (pyyaml/requests)"; exit 2; }

# 3. Track A only (set RUN_TRACK_A=1 on A3/A5 cluster): verify NPU, K8s labels, and local images
if [[ "${RUN_TRACK_A:-0}" == "1" ]]; then
  command -v kubectl >/dev/null || { echo "ENV_SETUP_ERROR: kubectl not found"; exit 2; }
  command -v npu-smi >/dev/null && npu-smi info | head -n 30 || echo "WARN: npu-smi not available on controller/client node"
  kubectl get nodes --show-labels | grep -E 'NAME|accelerator' || { echo "ENV_SETUP_ERROR: kubectl cannot reach cluster"; exit 2; }
  (docker images 2>/dev/null || crictl images 2>/dev/null || true) | grep -iE 'motor|vllm|mindie' | head -n 10 || true
fi
```

### Strict Safety Guardrails

1. **NEVER** `git push` to upstream `Ascend/MindIE-Motor` or modify upstream branches (`origin/master`).
2. **NEVER** leave stray K8s Pods, Deployments, orphan `LocalService` processes, or occupied NPU HBM after exiting — always run Section 7 teardown (`delete.sh` + `npu-smi info`).
3. **NEVER** touch host VPN/proxy/network routes or unrelated K8s namespaces (isolate all Track A resources inside `motor-ab-repro`).
4. **NEVER** misclassify `ENV_SETUP_ERROR` (wrong commit SHA, missing Python deps, `dram.size = 0GB`, `ImagePullBackOff`) as `BUG_REPRODUCED`.
5. **NEVER** print or embed GitCode/API tokens, kubeconfig secrets, unredacted internal/jump IPs, or personal identifiers.

---

## 3. Complete Pure Config Files

> **Critical A3 `163d57c5` Catch**: Upstream `examples/deployer/startup/roles/kv_store_backends/memcache/mmc-local-standalone.conf` defaults to `ock.mmc.local_service.dram.size = 0GB`. Always overwrite it with the `16GB` (or `64GB`) standalone config below while keeping `mmc-local-inprocess.conf` at `0GB` + `device_sdma`.

All JSON blocks (`user_config.json`, `env.json`) below are **100% pure, machine-parseable, schema-valid JSON** (zero inline comments; verified via `lib.config_validator` and `deploy.py --dry-run --skip-check` on `163d57c5`).

```bash
WORKDIR="$(mktemp -d /tmp/motor_bug02_repro.XXXXXX)"
mkdir -p "${WORKDIR}/cfg" "${WORKDIR}/conf"

cat <<'EOF' > "${WORKDIR}/cfg/user_config.json"
{
  "version": "v2.0",
  "motor_deploy_config": {
    "deploy_mode": "multi_deployment",
    "p_instances_num": 1,
    "d_instances_num": 3,
    "single_p_instance_pod_num": 1,
    "single_d_instance_pod_num": 1,
    "p_pod_npu_num": 1,
    "d_pod_npu_num": 1,
    "image_name": "<替换为 Step 0 查到的 MindIE-Motor A3 镜像名>",
    "job_id": "motor-ab-repro",
    "hardware_type": "800I_A3",
    "weight_mount_path": "/mnt/weights/Qwen3-8B"
  },
  "motor_controller_config": {
    "fault_tolerance_config": {
      "enable_fault_tolerance": true,
      "enable_kv_migration": true,
      "kv_migration_timeout_sec": 30
    }
  },
  "motor_coordinator_config": {},
  "kv_cache_store_config": {
    "enable": true,
    "backend": "memcache",
    "local_service_mode": "standalone",
    "enable_kv_drain_on_scale_in": true,
    "kv_cache_store_port": 50088,
    "mmc_config_store_port": 50089,
    "mmc_metrics_port": 50090
  },
  "motor_engine_prefill_config": {
    "engine_type": "vllm",
    "motor_nodemanger_config": {},
    "engine_config": {
      "served_model_name": "qwen3-8b",
      "model": "/mnt/weights/Qwen3-8B",
      "data_parallel_size": 1,
      "tensor_parallel_size": 1,
      "pipeline_parallel_size": 1,
      "data_parallel_rpc_port": 9000,
      "max_model_len": 16384,
      "gpu_memory_utilization": 0.85,
      "enforce-eager": true,
      "enable-prefix-caching": true,
      "kv_transfer_config": {
        "kv_connector": "MultiConnector",
        "kv_role": "kv_producer",
        "engine_id": "0",
        "kv_connector_extra_config": {
          "connectors": [
            {
              "kv_connector": "MooncakeConnectorV1",
              "kv_role": "kv_producer",
              "kv_port": "30001",
              "kv_buffer_device": "npu",
              "kv_connector_extra_config": {}
            },
            {
              "kv_connector": "AscendStoreConnector",
              "kv_role": "kv_producer",
              "kv_connector_extra_config": {
                "backend": "memcache",
                "lookup_rpc_port": "0",
                "use_layerwise": false
              }
            }
          ]
        }
      }
    }
  },
  "motor_engine_decode_config": {
    "engine_type": "vllm",
    "motor_nodemanger_config": {},
    "engine_config": {
      "served_model_name": "qwen3-8b",
      "model": "/mnt/weights/Qwen3-8B",
      "data_parallel_size": 1,
      "tensor_parallel_size": 1,
      "pipeline_parallel_size": 1,
      "data_parallel_rpc_port": 9000,
      "max_model_len": 16384,
      "gpu_memory_utilization": 0.85,
      "enforce-eager": true,
      "enable-prefix-caching": true,
      "kv_transfer_config": {
        "kv_connector": "MultiConnector",
        "kv_role": "kv_consumer",
        "engine_id": "1",
        "kv_connector_extra_config": {
          "connectors": [
            {
              "kv_connector": "MooncakeConnectorV1",
              "kv_role": "kv_consumer",
              "kv_port": "30101",
              "kv_buffer_device": "npu",
              "kv_connector_extra_config": {}
            },
            {
              "kv_connector": "AscendStoreConnector",
              "kv_role": "kv_consumer",
              "kv_connector_extra_config": {
                "backend": "memcache",
                "lookup_rpc_port": "1",
                "use_layerwise": false
              }
            }
          ]
        }
      }
    }
  }
}
EOF

cat <<'EOF' > "${WORKDIR}/cfg/env.json"
{
  "version": "2.0.0",
  "motor_common_env": {
    "CANN_INSTALL_PATH": "/usr/local/Ascend",
    "MOTOR_LOG_ROOT_PATH": "/root/ascend/log"
  },
  "motor_controller_env": {},
  "motor_coordinator_env": {},
  "motor_engine_prefill_env": {
    "HCCL_BUFFSIZE": 200,
    "PYTORCH_NPU_ALLOC_CONF": "expandable_segments:True",
    "HCCL_OP_EXPANSION_MODE": "AIV",
    "OMP_PROC_BIND": "false",
    "OMP_NUM_THREADS": 16,
    "ASCEND_BUFFER_POOL": "0:0"
  },
  "motor_engine_decode_env": {
    "HCCL_BUFFSIZE": 200,
    "PYTORCH_NPU_ALLOC_CONF": "expandable_segments:True",
    "HCCL_OP_EXPANSION_MODE": "AIV",
    "OMP_PROC_BIND": "false",
    "OMP_NUM_THREADS": 16,
    "ASCEND_BUFFER_POOL": "0:0"
  },
  "motor_kv_cache_store_env": {},
  "motor_kv_conductor_env": {}
}
EOF

cat <<'EOF' > "${WORKDIR}/conf/mmc-local-inprocess.conf"
## Worker client config in standalone mode (dram.size MUST stay 0GB on A3)
ock.mmc.meta_service_url = tcp://mindie-motor-kvs-master:50088
ock.mmc.local_service.config_store_url = tcp://mindie-motor-kvs-master:50089
ock.mmc.local_service.backend_id = <POD_IP>
ock.mmc.log_level = info
ock.mmc.local_service.world_size = 256
ock.mmc.local_service.protocol = device_sdma
ock.mmc.local_service.dram.size = 0GB
ock.mmc.local_service.max.dram.size = 1024GB
ock.mmc.local_service.dram.best_effort.enabled = true
ock.mmc.local_service.storage.enabled = false
EOF

cat <<'EOF' > "${WORKDIR}/conf/mmc-local-standalone.conf"
## Standalone provider config (A3: MUST raise 163d57c5 default 0GB -> 16GB)
ock.mmc.meta_service_url = tcp://mindie-motor-kvs-master:50088
ock.mmc.local_service.config_store_url = tcp://mindie-motor-kvs-master:50089
ock.mmc.local_service.backend_id = <POD_IP>
ock.mmc.log_level = info
ock.mmc.local_service.world_size = 256
ock.mmc.local_service.protocol = device_sdma
ock.mmc.local_service.dram.size = 16GB
ock.mmc.local_service.max.dram.size = 1024GB
ock.mmc.local_service.dram.best_effort.enabled = true
ock.mmc.local_service.storage.enabled = false
EOF

# Validate pure JSON syntax immediately
python3 -m json.tool "${WORKDIR}/cfg/user_config.json" >/dev/null
python3 -m json.tool "${WORKDIR}/cfg/env.json" >/dev/null
echo "CONFIGS_READY=${WORKDIR}"
```

---

## 4. Track A — Real Cluster (A3, A5) Reproduction

### Track A — Real Cluster (A3 1-Host 4-Card `1P3D`, Dry-Run Verified on `163d57c5`)

> **Verified Facts (`Ascend/MindIE-Motor@163d57c5`)**:
> - `deploy_mode: "multi_deployment"` needs **0 extra CRDs** and generates 7 YAMLs (`mindie_motor_{controller,coordinator,kv_store}.yaml`, `vllm_{p0,d0,d1,d2}.yaml`).
> - NodePorts: `infer=31015` (`/v1/chat/completions`, `/v1/models`), `coordinator_obs=31017` (`/health`, `/instances`), `controller_obs=31027`.
> - Pod labels: `-l app=mindie-motor-controller` (`:1026`), `-l app=mindie-motor-coordinator`, `-l app=mindie-motor-kv-store` (`:50090`), `-l app=vllm-p0` / `vllm-d0` / `vllm-d1` / `vllm-d2`.
> - **Critical A3 `163d57c5` catch**: `examples/deployer/startup/roles/kv_store_backends/memcache/mmc-local-standalone.conf` ships with `dram.size = 0GB` — Step 1 MUST set it to `16GB` (keeping `mmc-local-inprocess.conf` at `0GB` + `device_sdma`).
> - **8-card `Qwen3-32B` (TP=2) adaptation**: change 4 fields in `user_config.json`: `p_pod_npu_num: 2`, `d_pod_npu_num: 2`, both `tensor_parallel_size: 2`, and both `served_model_name: "qwen3-32b"` (plus `weight_mount_path` / `model`).

```bash
set -euo pipefail
MOTOR_REPO="${MOTOR_REPO:-$PWD}"
NS="motor-ab-repro"

# Step 1: Confirm baseline 163d57c5 and raise A3 standalone DRAM from 0GB -> 16GB
git -C "${MOTOR_REPO}" rev-parse --short HEAD
sed -i.bak 's/^ock\.mmc\.local_service\.dram\.size = .*/ock.mmc.local_service.dram.size = 16GB/' \
  "${MOTOR_REPO}/examples/deployer/startup/roles/kv_store_backends/memcache/mmc-local-standalone.conf"
grep -E '^ock\.mmc\.local_service\.(protocol|dram\.size)' \
  "${MOTOR_REPO}/examples/deployer/startup/roles/kv_store_backends/memcache/mmc-local-"*.conf

# Step 2: Patch local image & weight path in ${WORKDIR}/cfg/user_config.json (replace placeholders!)
export IMG="${IMG:?Set IMG to local MindIE-Motor A3 image from docker/crictl images}"
export WEIGHTS="${WEIGHTS:-/mnt/weights/Qwen3-8B}"
python3 - "${WORKDIR}/cfg/user_config.json" "${IMG}" "${WEIGHTS}" <<'PY'
import json, sys
p, img, w = sys.argv[1], sys.argv[2], sys.argv[3]
d = json.loads(open(p).read())
d["motor_deploy_config"]["image_name"] = img
d["motor_deploy_config"]["weight_mount_path"] = w
d["motor_engine_prefill_config"]["engine_config"]["model"] = w
d["motor_engine_decode_config"]["engine_config"]["model"] = w
open(p, "w").write(json.dumps(d, indent=2) + "\n")
PY
python3 -m json.tool "${WORKDIR}/cfg/user_config.json" >/dev/null
python3 -m json.tool "${WORKDIR}/cfg/env.json" >/dev/null

# Step 3: Dry-run check (must emit 7 YAMLs + standalone/preStop injection), then deploy
cd "${MOTOR_REPO}/examples/deployer"
python3 deploy.py --config_dir "${WORKDIR}/cfg" --dry-run --skip-check
ls -1 output_yamls/
grep -E 'MMC_LOCAL_SERVICE_MODE|MMC_ENABLE_KV_DRAIN_ON_SCALE_IN|MMC_DRAIN_API_URL|prestop.sh' output_yamls/vllm_d1.yaml
python3 deploy.py --config_dir "${WORKDIR}/cfg" --skip-check --nostep

# Step 4: Wait for 7 Running Pods, 1P+3D registered on Coordinator :31017, and 4x16GiB DRAM segments on MetaService :50090
kubectl -n "${NS}" get pods -o wide
curl -fsS --max-time 10 http://127.0.0.1:31017/health && echo ""
curl -fsS --max-time 10 http://127.0.0.1:31017/instances | python3 -m json.tool | grep -E 'job_name|role|pod_ip|status'
KVS_POD=$(kubectl -n "${NS}" get pod -l app=mindie-motor-kv-store -o jsonpath='{.items[0].metadata.name}')
kubectl -n "${NS}" exec "${KVS_POD}" -- curl -fsS --max-time 10 \
  http://127.0.0.1:50090/api/v1/capacity/segment_remaining | python3 -m json.tool

# Step 5: Send 12 long-prefix warm-up requests to :31015/v1/chat/completions so all 3 Decode Pods hold real KV
curl -fsS --max-time 10 http://127.0.0.1:31015/v1/models | python3 -m json.tool
python3 - <<'PY'
import json, urllib.request
base = "Ascend MindIE Motor MemCache KV cache scale-in verification benchmark context. " * 120
for i in range(12):
    body = json.dumps({
        "model": "qwen3-8b",
        "messages": [{"role": "user", "content": f"[session-{i % 3}] {base} Summarize item #{i} in one sentence."}],
        "max_tokens": 32, "temperature": 0,
    }).encode()
    req = urllib.request.Request(
        "http://127.0.0.1:31015/v1/chat/completions", data=body,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=60) as r:
        resp = json.loads(r.read())
        print(f"req #{i:02d} HTTP {r.status} tokens={resp.get('usage', {})}")
PY
kubectl -n "${NS}" exec "${KVS_POD}" -- curl -fsS --max-time 10 \
  http://127.0.0.1:50090/api/v1/capacity/segment_remaining | python3 -m json.tool

# Step 6: Deterministic Dual-Path Trigger (6A = instant API JSON proof; 6B = live E2E concurrent prestop.py)
# NOTE: Why NOT sequential `deploy.py --update_instance_num` (3->1)?
# Sequential deletion can stamp deletionTimestamp on both Deployments early, masking the race in _survivors().
# Real HPA staggered scale-in / pre-drain hooks hit the race before the second deletionTimestamp lands; 6A+6B is 100% deterministic.
CTRL_POD=$(kubectl -n "${NS}" get pod -l app=mindie-motor-controller -o jsonpath='{.items[0].metadata.name}')
POD_D0=$(kubectl -n "${NS}" get pod -l app=vllm-d0 -o jsonpath='{.items[0].metadata.name}')
POD_D1=$(kubectl -n "${NS}" get pod -l app=vllm-d1 -o jsonpath='{.items[0].metadata.name}')
POD_D2=$(kubectl -n "${NS}" get pod -l app=vllm-d2 -o jsonpath='{.items[0].metadata.name}')
IP_D0=$(kubectl -n "${NS}" get pod "${POD_D0}" -o jsonpath='{.status.podIP}')
IP_D1=$(kubectl -n "${NS}" get pod "${POD_D1}" -o jsonpath='{.status.podIP}')
IP_D2=$(kubectl -n "${NS}" get pod "${POD_D2}" -o jsonpath='{.status.podIP}')
UID_D1=$(kubectl -n "${NS}" get pod "${POD_D1}" -o jsonpath='{.metadata.uid}')
UID_D2=$(kubectl -n "${NS}" get pod "${POD_D2}" -o jsonpath='{.metadata.uid}')
echo "D0(survivor)=${IP_D0} | D1(retiring A)=${IP_D1} (${UID_D1}) | D2(retiring B)=${IP_D2} (${UID_D2})"

# Path 6A: Back-to-back POST /controller/migration/exit-targets (read-only JSON proof in <1s)
kubectl -n "${NS}" exec "${CTRL_POD}" -- curl -fsS --max-time 15 -X POST \
  http://127.0.0.1:1026/controller/migration/exit-targets \
  -H 'Content-Type: application/json' \
  -d "{\"source_ip\":\"${IP_D1}\",\"source_uid\":\"${UID_D1}\",\"timeout_sec\":10}" | tee /tmp/bug02_plan_d1.json
kubectl -n "${NS}" exec "${CTRL_POD}" -- curl -fsS --max-time 15 -X POST \
  http://127.0.0.1:1026/controller/migration/exit-targets \
  -H 'Content-Type: application/json' \
  -d "{\"source_ip\":\"${IP_D2}\",\"source_uid\":\"${UID_D2}\",\"timeout_sec\":10}" | tee /tmp/bug02_plan_d2.json

# Path 6B: Simultaneous real prestop.py execution inside vllm-d1 & vllm-d2
kubectl -n "${NS}" exec "${POD_D1}" -- bash -c 'python3 $CONFIGMAP_PATH/prestop.py --max-wait 5 --poll-interval 1' > /tmp/prestop_d1.log 2>&1 &
kubectl -n "${NS}" exec "${POD_D2}" -- bash -c 'python3 $CONFIGMAP_PATH/prestop.py --max-wait 5 --poll-interval 1' > /tmp/prestop_d2.log 2>&1 &
wait

# Step 7: Capture verbatim 163d57c5 logs & MetaService drain_jobs snapshots
kubectl -n "${NS}" logs "${POD_D1}" | grep -E 'Submitting Memcache drain|Submitted memcache drain job|Polling accepted Memcache drain|KV drain finished' || \
  kubectl -n "${NS}" exec "${POD_D1}" -- grep -rn 'Submitting Memcache drain' /root/ascend/log/ || true
kubectl -n "${NS}" logs "${POD_D2}" | grep -E 'Submitting Memcache drain|Submitted memcache drain job|Polling accepted Memcache drain|KV drain finished' || \
  kubectl -n "${NS}" exec "${POD_D2}" -- grep -rn 'Submitting Memcache drain' /root/ascend/log/ || true
DRAIN_ID_1=$(kubectl -n "${NS}" logs "${POD_D1}" | grep -oE 'drain_id=[^ ]+' | tail -n1 | cut -d= -f2 || true)
DRAIN_ID_2=$(kubectl -n "${NS}" logs "${POD_D2}" | grep -oE 'drain_id=[^ ]+' | tail -n1 | cut -d= -f2 || true)
[[ -n "${DRAIN_ID_1}" ]] && kubectl -n "${NS}" exec "${KVS_POD}" -- curl -fsS --max-time 10 "http://127.0.0.1:50090/api/v1/drain_jobs/query?drain_id=${DRAIN_ID_1}" | python3 -m json.tool
[[ -n "${DRAIN_ID_2}" ]] && kubectl -n "${NS}" exec "${KVS_POD}" -- curl -fsS --max-time 10 "http://127.0.0.1:50090/api/v1/drain_jobs/query?drain_id=${DRAIN_ID_2}" | python3 -m json.tool
```

**Expected Live Evidence on `163d57c5`**:
- `vllm-d1` (`migration.py:160-166`): `Submitting Memcache drain: source_uid=<UID_D1> operation_id=exit-<UID_D1> targets=['<IP_D0>', '<IP_D2>'] ...`
- `vllm-d2` (`migration.py:160-166`): `Submitting Memcache drain: source_uid=<UID_D2> operation_id=exit-<UID_D2> targets=['<IP_D0>', '<IP_D1>'] ...`
- Both retiring Pods mutually target each other during the concurrent exit window.

---

## 5. Track B — 1-Second Deterministic Local/CPU Reproduction

### 5A. Primary Command (with Fork Repro Branch `aower/MindIE-Motor!11` Checked Out)

```bash
set -euo pipefail
MOTOR_REPO="${MOTOR_REPO:-$PWD}"
cd "${MOTOR_REPO}"

# Fetch the repro runner & validated packs from aower/MindIE-Motor!11 (based directly on 163d57c5)
git fetch https://gitcode.com/aower/MindIE-Motor.git docs/repro-playbook-pr1622-pr1847-a3-a5
git checkout FETCH_HEAD -- examples/repro_pr1622_pr1847

# Run deterministic reproducer (returns exit code 1 on baseline 163d57c5, 0 on Scheme 2)
PYTHONPATH=.:examples/deployer python3 examples/repro_pr1622_pr1847/run_motor_repro.py --bug 02

# Optional machine-parseable JSON output:
PYTHONPATH=.:examples/deployer python3 examples/repro_pr1622_pr1847/run_motor_repro.py --bug 02 --json
```

### 5B. Standalone Fallback Snippet (Works Directly on Raw `Ascend/MindIE-Motor@163d57c5` Without Checking Out `!11`)

```bash
set -euo pipefail
MOTOR_REPO="${MOTOR_REPO:-$PWD}"
cd "${MOTOR_REPO}"

PYTHONPATH=".:examples/deployer" python3 - <<'PY'
import os, sys
from types import SimpleNamespace
from unittest.mock import patch

from motor.common.resources.instance import InsStatus
from motor.controller.fault_tolerance import kv_migration_service as kms

def make_inst(idx, ip, uid):
    nm = SimpleNamespace(pod_ip=ip, port="1026", pod_uid=uid)
    return SimpleNamespace(
        id=idx, job_name=f"job-decode-{idx}", model_name="qwen3-8b",
        engine_type="vllm", parallel_config="tp1_dp1", role="decode",
        status=InsStatus.ACTIVE, gathered_workload=SimpleNamespace(active_tokens=idx * 10),
        get_node_managers=lambda n=nm: [n],
    )

insts = [
    make_inst(1, "10.0.20.1", "uid-pod-a"),
    make_inst(2, "10.0.20.2", "uid-pod-b"),
    make_inst(3, "10.0.20.3", "uid-pod-c"),
]
by_ip = {i.get_node_managers()[0].pod_ip: i for i in insts}
mgr = SimpleNamespace(
    get_instance_by_podip=lambda ip: by_ip[ip],
    get_instances=lambda _: insts,
    is_instance_separated=lambda _iid: False,
)
inv = {
    "10.0.20.1": {"uid": "uid-pod-a", "pool": "http://mindie-motor-kvs-master:50090", "label": "lbl-pod-a", "ranks": [1]},
    "10.0.20.2": {"uid": "uid-pod-b", "pool": "http://mindie-motor-kvs-master:50090", "label": "lbl-pod-b", "ranks": [2]},
    "10.0.20.3": {"uid": "uid-pod-c", "pool": "http://mindie-motor-kvs-master:50090", "label": "lbl-pod-c", "ranks": [3]},
}
with (
    patch.dict(os.environ, {}, clear=False),
    patch.object(kms.NodeManagerApiClient, "migration_request", side_effect=lambda n, _a, **_k: inv[n.pod_ip]),
):
    os.environ.pop("KUBERNETES_SERVICE_HOST", None)
    plan_a = kms.plan_provider_exit(mgr, "10.0.20.1", "uid-pod-a")
    plan_b = kms.plan_provider_exit(mgr, "10.0.20.2", "uid-pod-b")

print(f"[result] Pod A targets={plan_a['targets']}")
print(f"[result] Pod B targets={plan_b['targets']}")
if "lbl-pod-a" in plan_b["targets"]:
    print("[BUG REPRODUCED] Mutual A<->B drain collision: Pod B still targets draining Pod A ('lbl-pod-a')!")
    sys.exit(1)
print("[FIXED] DrainingLeaseRegistry blocked Pod A from Pod B's target set.")
sys.exit(0)
PY
```

---

## 6. Programmatic PASS/FAIL Oracle

| Verdict | Track B Exit Code | Track B Regex Signature | Track A Cluster / Log Signature |
| --- | :---: | --- | --- |
| **`BUG_REPRODUCED`** (Expected on `163d57c5`) | `1` | `BUG_REPRODUCED|\[BUG REPRODUCED\].*Mutual A<->B` | `Plan A` targets include `IP_D2` AND `Plan B` targets include `IP_D1` (and NodeManager `Submitting Memcache drain` logs mutually cite each other's IP). |
| **`FIXED_ON_SCHEME2`** (Expected on `aower/MindIE-Motor!3`) | `0` | `FIXED_ON_SCHEME2|\[FIXED\].*DrainingLeaseRegistry` | Controller `DrainingLeaseRegistry` blocks `D1` from `D2`'s targets (`targets=['<IP_D0>']`), and Scheme 2++ `decommission` delegates atomic rank exclusion (`drainingRanks_`) to MetaService. |
| **`ENV_SETUP_ERROR`** (Do NOT count as repro!) | `>= 2` (or `Traceback` before `[result]`) | `ENV_SETUP_ERROR\|ModuleNotFoundError\|No matching repro packs` | `dram.size = 0GB` (MetaService `segments` empty), `ImagePullBackOff`, Coordinator `/instances` < 1P+3D, or `git HEAD != 163d57c5`. |

### Verbatim Expected Outputs (`run_motor_repro.py --bug 02`)

```text
# Baseline Ascend/MindIE-Motor@163d57c5 (Exit Code = 1 -> BUG_REPRODUCED)
[config] 02_bug1622_2_concurrent_mutual_drain/user_config.json schema_valid=True d_instances_num=3
[setup] Pod A (uid-pod-a) and Pod B (uid-pod-b) scale in concurrently; Pod C (uid-pod-c) survives.
[result] Pod A targets=['lbl-pod-b', 'lbl-pod-c']
[result] Pod B targets=['lbl-pod-a', 'lbl-pod-c']
[BUG REPRODUCED] Mutual A<->B drain collision: Pod B still targets draining Pod A ('lbl-pod-a')!

# Scheme 2++ (`aower/MindIE-Motor!3` (`feat/s2-storage-decommission-base` @ `1ba7ff05`) + `aower/memcache!1` (`99d326d3`)) (Exit Code = 0 -> FIXED_ON_SCHEME2)
[config] 02_bug1622_2_concurrent_mutual_drain/user_config.json schema_valid=True d_instances_num=3
[setup] Pod A (uid-pod-a) and Pod B (uid-pod-b) scale in concurrently; Pod C (uid-pod-c) survives.
[result] Pod A targets=['lbl-pod-b', 'lbl-pod-c']
[result] Pod B targets=['lbl-pod-c']
[FIXED] DrainingLeaseRegistry blocked Pod A from Pod B's target set: Pod B targets=['lbl-pod-c'].
```

---

## 7. Evidence Collection & Clean Teardown

### Collect Redacted Evidence Archive

```bash
COLLECTOR="../collect_repro_evidence.sh"
if [[ ! -x "${COLLECTOR}" ]]; then
  curl -fsSL "https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/collect_repro_evidence.sh" \
    -o /tmp/collect_repro_evidence.sh && chmod +x /tmp/collect_repro_evidence.sh
  COLLECTOR="/tmp/collect_repro_evidence.sh"
fi

"${COLLECTOR}" \
  -n "${NAMESPACE:-motor-ab-repro}" \
  -e "${ENV_TYPE:-a3}" \
  -b "02_bug1622_2" \
  ${WORKDIR:+--local-config-dir "${WORKDIR}/cfg"} \
  -o /tmp/repro_evidence
```

### Clean Teardown & NPU Idle Verification

```bash
# 1. Track A K8s teardown (if deployed)
if [[ -n "${MOTOR_REPO:-}" && -f "${MOTOR_REPO}/examples/deployer/delete.sh" ]]; then
  (cd "${MOTOR_REPO}/examples/deployer" && bash delete.sh "${NAMESPACE:-motor-ab-repro}") || true
fi
kubectl delete namespace "${NAMESPACE:-motor-ab-repro}" --ignore-not-found --wait=true 2>/dev/null || true

# 2. Restore any temporary local edit to mmc-local-standalone.conf and remove temp dirs
if [[ -n "${MOTOR_REPO:-}" && -f "${MOTOR_REPO}/examples/deployer/startup/roles/kv_store_backends/memcache/mmc-local-standalone.conf.bak" ]]; then
  mv "${MOTOR_REPO}/examples/deployer/startup/roles/kv_store_backends/memcache/mmc-local-standalone.conf.bak" \
     "${MOTOR_REPO}/examples/deployer/startup/roles/kv_store_backends/memcache/mmc-local-standalone.conf"
fi
rm -rf "${WORKDIR:-/tmp/motor_bug02_none}" /tmp/prestop_d1.log /tmp/prestop_d2.log /tmp/bug02_*.json

# 3. Verify zero residual Pods and idle NPUs
kubectl get pods -n "${NAMESPACE:-motor-ab-repro}" 2>&1 || true
command -v npu-smi >/dev/null && npu-smi info || true
```

---

## 8. If Blocked — Escalation Handoff

If pre-flight fails, a live cluster behaves unexpectedly, or you hit an unresolved error after **at most 2 targeted attempts**, STOP immediately (do not loop or alter business source code). Follow **[`AGENT_HANDOFF.md`](./AGENT_HANDOFF.md)** (`https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/AGENT_HANDOFF.md`) and run this standardized 6-field blocker dump:

```bash
export ESC_BUG="02_bug1622_2"
export ESC_ENV="${ENV_TYPE:-a3}"
export ESC_TRACK="${ESC_TRACK:-A}"
export ESC_NS="${NAMESPACE:-motor-ab-repro}"
export ESC_OUT_DIR="/tmp/repro_escalation"
mkdir -p "${ESC_OUT_DIR}"

TS_UTC="$(date -u +%Y%m%d_%H%M%S)"
TS_ISO="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
TS_PST="$(TZ="America/Los_Angeles" date +"%Y-%m-%d %H:%M:%S %Z" 2>/dev/null || echo "${TS_ISO}")"
ESC_MD="${ESC_OUT_DIR}/escalation_${ESC_BUG}_${TS_UTC}.md"
ESC_ENV_UPPER="$(printf '%s' "${ESC_ENV}" | tr '[:lower:]' '[:upper:]')"

if [[ -x "../collect_repro_evidence.sh" ]]; then
  ../collect_repro_evidence.sh -n "${ESC_NS}" -e "${ESC_ENV}" -b "${ESC_BUG}" -o "${ESC_OUT_DIR}" || true
fi
TAR_FILE="$(ls -t "${ESC_OUT_DIR}"/repro_evidence_"${ESC_ENV}"_"${ESC_BUG}"_*.tar.gz 2>/dev/null | head -n 1 || true)"
TAR_SHA="$([[ -n "${TAR_FILE}" ]] && (sha256sum "${TAR_FILE}" 2>/dev/null || shasum -a 256 "${TAR_FILE}" 2>/dev/null) | awk '{print $1}' || echo 'N/A')"

cat <<EOF > "${ESC_MD}"
# [AGENT-ESCALATION][BUG-${ESC_BUG}][${ESC_ENV_UPPER}] 复现阻塞交接单

## Field 1: Metadata & Identity
- **Bug ID / Track**: \`${ESC_BUG}\` (!1622 #2) / Track ${ESC_TRACK}
- **Target Env / OS**: \`${ESC_ENV}\` / \`$(uname -srm)\`
- **Timestamp**: \`${TS_ISO}\` (\`${TS_PST}\`)
- **Repo / Commit**: \`$(git -C "${MOTOR_REPO:-$PWD}" rev-parse --abbrev-ref HEAD 2>/dev/null || echo N/A)\` @ \`$(git -C "${MOTOR_REPO:-$PWD}" rev-parse --short HEAD 2>/dev/null || echo N/A)\`

## Field 2: Exact Command Run & Exit Code
- **Working Dir**: \`$(pwd)\`
- **Command**: \`${FAILED_CMD:-<FILL_EXACT_COMMAND>}\`
- **Exit Code**: \`${FAILED_RC:-<FILL_RC>}\`

## Field 3: Expected Oracle vs Observed Output (Redacted)
- **Expected Oracle**: \`BUG_REPRODUCED|\[BUG REPRODUCED\].*Mutual A<->B\`
- **Result Class**: \`ENV_SETUP_ERROR\` or \`BLOCKED\`
- **Observed Tail (IP/Secret redacted)**:
\`\`\`text
${FAILED_OUTPUT:-<PASTE_REDACTED_LAST_60_LINES>}
\`\`\`

## Field 4: Cluster & Runtime Snapshot
- **Python**: \`$(python3 --version 2>&1 || echo N/A)\`
- **K8s Pods (${ESC_NS}, IP redacted)**:
\`\`\`text
$(kubectl -n "${ESC_NS}" get pods -o wide 2>/dev/null | sed -E 's/([0-9]{1,3}\.){3}[0-9]{1,3}/<REDACTED_IP>/g' || echo 'kubectl unavailable or namespace absent')
\`\`\`

## Field 5: Troubleshooting Attempted (Max 2 Attempts)
1. Attempt 1: <FILL_WHAT_WAS_TRIED>
2. Attempt 2: <FILL_WHAT_WAS_TRIED>

## Field 6: Cleanliness & Escalation Channel
- **Cleanup State**: \`CLEANED\` | \`PRESERVED_FOR_INSPECTION (ns=${ESC_NS})\`
- **Evidence Tarball**: \`${TAR_FILE:-NONE}\` (SHA-256: \`${TAR_SHA}\`)
- **Delivery Channels** (see \`AGENT_HANDOFF.md\`):
  - **Path 1 (Remote A3/A5)**: Return this report block to user / \`scp\` tarball back.
  - **Path 2 (GitCode PR Relay)**: Post sanitized comment prefixed \`[AGENT-ESCALATION][BUG-${ESC_BUG}][${ESC_ENV_UPPER}]\` on \`aower/MindIE-Motor!11\` (https://gitcode.com/aower/MindIE-Motor/pull/11).
  - **Path 3 (Local Antigravity Peer)**: Copy to \`/Users/aower/Desktop/aiInfra/kv_product/pr1622-kv-migration-review/repro-playbook-2026-12-17/escalations/\` and reference main conversation \`a4f2b99d-22cd-4a97-b7ad-dd083a35c9af\`.
EOF
echo "ESCALATION_REPORT_WRITTEN=${ESC_MD}"
```

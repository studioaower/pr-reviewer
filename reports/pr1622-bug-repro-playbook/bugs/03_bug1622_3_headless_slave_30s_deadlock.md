# Bug #03 (!1622 #3): Headless 多机实例单删从 Pod 死等健康主 Pod 退出（硬卡 30s 被 SIGKILL）

## 1. Metadata

| Field | Value |
| --- | --- |
| **Bug ID** | `Bug #03` / `!1622 #3` (`03_bug1622_3_headless_slave_30s_deadlock`) |
| **Severity** | `P0` (PR !1622) |
| **Target Repo & Base Commit** | `Ascend/MindIE-Motor` @ `163d57c5` (includes upstream PR `#1847` @ `d9183c8f`) |
| **Exact Source Locations (`163d57c5`)** | `motor/controller/fault_tolerance/scale_in_migration.py:90-107`; `motor/controller/fault_tolerance/kv_migration_service.py:257-259` |
| **Target Environments** | **A3, A5** (primary: `A3`) |
| **Minimum Hardware** | **Track A (Live Cluster)**: A3/A5 K8s cluster running a 2-Pod multi-node Decode instance (`single_d_instance_pod_num: 2`, Deployment/StatefulSet `replicas: 2`).<br/>**Track B (Deterministic Local/CPU)**: Any Linux/macOS CPU host with Python 3.10+ (0 NPUs). |
| **Estimated Time** | **Track A**: ~12 min; **Track B**: ~1 sec |
| **Repro PR Fork Branch** | `aower/MindIE-Motor!11` — branch `docs/repro-playbook-pr1622-pr1847-a3-a5` @ `8ec8743a` (https://gitcode.com/aower/MindIE-Motor/pull/11) |
| **Fix PRs (Scheme 2++)** | `aower/MindIE-Motor!3` (`feat/s2-storage-decommission-base` @ `1ba7ff05`) |
| **Web Playbook Reference** | https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/#bug-03 |

### Root Cause & Why Standard QA Missed It

- **QA Blind Spot**: QA 测试多集中在单机实例（`single_d_instance_pod_num=1`）或整组实例整体缩容；当多机实例（`single_d_instance_pod_num=2`）因节点维护/驱逐仅删除 1 个无入口流量的从 Pod（Pod-1）而主 Pod（Pod-0）仍然健康存活时，就会触发 `ScaleInIngress.resolve` 死等主 Pod 确认的死锁。

**`motor/controller/fault_tolerance/scale_in_migration.py:90-107`** (`163d57c5`):
```python
if share_ack:
    group.drained.add(uid)
return group, group.drained == group.ingress  # 未判断工作负载是否在缩容，主 Pod-0 永不退出
```

**`motor/controller/fault_tolerance/kv_migration_service.py:257-259`** (`163d57c5`):
```python
group, ready = ingress.resolve(instance, source_ip, uid, headless, deadline)
if headless and not ready:
    return {"source_uid": uid, "wait_for_ingress": True}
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
3. **NEVER** touch host VPN/proxy/network routes or unrelated K8s namespaces (isolate all Track A resources inside `mindie-motor-a3-repro`).
4. **NEVER** misclassify `ENV_SETUP_ERROR` (wrong commit SHA, missing Python deps, `dram.size = 0GB`, `ImagePullBackOff`) as `BUG_REPRODUCED`.
5. **NEVER** print or embed GitCode/API tokens, kubeconfig secrets, unredacted internal/jump IPs, or personal identifiers.

---

## 3. Complete Pure Config Files

> **Critical A3 `163d57c5` Catch**: Upstream `examples/deployer/startup/roles/kv_store_backends/memcache/mmc-local-standalone.conf` defaults to `ock.mmc.local_service.dram.size = 0GB`. Always overwrite it with the `16GB` (or `64GB`) standalone config below while keeping `mmc-local-inprocess.conf` at `0GB` + `device_sdma`.

All JSON blocks (`user_config.json`, `env.json`) below are **100% pure, machine-parseable, schema-valid JSON** (zero inline comments; verified via `lib.config_validator` and `deploy.py --dry-run --skip-check` on `163d57c5`).

```bash
WORKDIR="$(mktemp -d /tmp/motor_bug03_repro.XXXXXX)"
mkdir -p "${WORKDIR}/cfg" "${WORKDIR}/conf"

cat <<'EOF' > "${WORKDIR}/cfg/user_config.json"
{
  "version": "v2.0",
  "motor_deploy_config": {
    "p_instances_num": 1,
    "d_instances_num": 2,
    "single_p_instance_pod_num": 1,
    "single_d_instance_pod_num": 2,
    "p_pod_npu_num": 16,
    "d_pod_npu_num": 16,
    "image_name": "mindie-motor-vllm:26.1.0-800I-A3-aarch64",
    "job_id": "mindie-motor-a3-repro",
    "hardware_type": "800I_A3",
    "weight_mount_path": "/mnt/weights/DeepSeek-V4.1-Flash",
    "deploy_mode": "multi_deployment"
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
    "kv_cache_store_port": 50088,
    "mmc_config_store_port": 50089,
    "mmc_metrics_port": 50090,
    "enable_kv_drain_on_scale_in": true
  },
  "motor_engine_prefill_config": {
    "engine_type": "vllm",
    "engine_config": {
      "data_parallel_size": 4,
      "tensor_parallel_size": 4,
      "pipeline_parallel_size": 1,
      "data_parallel_rpc_port": 9000,
      "served_model_name": "dsv41",
      "model": "/mnt/weights/DeepSeek-V4.1-Flash",
      "enable_expert_parallel": true,
      "max-model-len": 131072,
      "block-size": 128,
      "gpu_memory_utilization": 0.9,
      "enable-prefix-caching": true,
      "kv_transfer_config": {
        "kv_connector": "MultiConnector",
        "kv_role": "kv_producer",
        "engine_id": "0",
        "kv_connector_extra_config": {
          "connectors": [
            {
              "kv_connector": "MooncakeHybridConnector",
              "kv_role": "kv_producer",
              "kv_port": "30000",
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
    "engine_config": {
      "data_parallel_size": 4,
      "tensor_parallel_size": 4,
      "pipeline_parallel_size": 1,
      "data_parallel_rpc_port": 9000,
      "served_model_name": "dsv41",
      "model": "/mnt/weights/DeepSeek-V4.1-Flash",
      "enable_expert_parallel": true,
      "max-model-len": 131072,
      "block-size": 128,
      "gpu_memory_utilization": 0.92,
      "enable-prefix-caching": true,
      "kv_transfer_config": {
        "kv_connector": "MultiConnector",
        "kv_role": "kv_consumer",
        "engine_id": "1",
        "kv_connector_extra_config": {
          "connectors": [
            {
              "kv_connector": "MooncakeHybridConnector",
              "kv_role": "kv_consumer",
              "kv_port": "30100",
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

### Track A — Real Cluster (A3/A5) Step-by-Step Shell Commands

> **Workload note**: `deploy_mode: "multi_deployment"` with `single_d_instance_pod_num: 2` creates `Deployment vllm-d0` with `replicas: 2` (1 ingress leader + 1 headless slave). The exact same bug also triggers on `infer_service_set` / `rbg` StatefulSets (`replicas: 2`).

```bash
set -euo pipefail
MOTOR_REPO="${MOTOR_REPO:-$PWD}"
NS="mindie-motor-a3-repro"

# 1. Confirm baseline 163d57c5 and set A3 standalone dram.size = 16GB
git -C "${MOTOR_REPO}" rev-parse --short HEAD
sed -i.bak 's/^ock\.mmc\.local_service\.dram\.size = .*/ock.mmc.local_service.dram.size = 16GB/' \
  "${MOTOR_REPO}/examples/deployer/startup/roles/kv_store_backends/memcache/mmc-local-standalone.conf"

# 2. Dry-run and deploy multi-pod Decode (single_d_instance_pod_num=2 -> vllm-d0 replicas=2)
cd "${MOTOR_REPO}/examples/deployer"
python3 deploy.py --config_dir "${WORKDIR}/cfg" --dry-run --skip-check
grep -n 'replicas:' output_yamls/vllm_d0.yaml
python3 deploy.py --config_dir "${WORKDIR}/cfg" --skip-check --nostep
kubectl -n "${NS}" get pods -l app=vllm-d0 -o wide

# 3. Identify the headless slave Pod (not holding ingress) while keeping Deployment/StatefulSet replicas=2 UNCHANGED
CTRL_POD=$(kubectl -n "${NS}" get pod -l app=mindie-motor-controller -o jsonpath='{.items[0].metadata.name}')
POD_SLAVE=$(kubectl -n "${NS}" get pods -l app=vllm-d0 -o jsonpath='{.items[1].metadata.name}')
IP_SLAVE=$(kubectl -n "${NS}" get pod "${POD_SLAVE}" -o jsonpath='{.status.podIP}')
UID_SLAVE=$(kubectl -n "${NS}" get pod "${POD_SLAVE}" -o jsonpath='{.metadata.uid}')

# 4. Evict ONLY the single headless slave Pod (do NOT scale replicas down; leader Pod-0 stays healthy)
kubectl -n "${NS}" delete pod "${POD_SLAVE}" --wait=false

# 5. Immediately query Controller exit-targets & stream slave Pod preStop / Events
kubectl -n "${NS}" exec "${CTRL_POD}" -- curl -fsS --max-time 15 -X POST \
  http://127.0.0.1:1026/controller/migration/exit-targets \
  -H 'Content-Type: application/json' \
  -d "{\"source_ip\":\"${IP_SLAVE}\",\"source_uid\":\"${UID_SLAVE}\",\"timeout_sec\":10}" | tee /tmp/bug03_slave_plan.json
kubectl -n "${NS}" describe pod "${POD_SLAVE}" | grep -E 'FailedPreStopHook|Killing|PreStop' || true
kubectl -n "${NS}" logs "${POD_SLAVE}" --tail=80 | grep -E 'wait_for_ingress|No terminal KV drain|KV drain finished' || true
```

**Expected Live Evidence on `163d57c5`**:
- Controller returns `{"source_uid": "<UID_SLAVE>", "wait_for_ingress": true}` repeatedly because `ScaleInIngress.resolve()` (`scale_in_migration.py:90-107`) never checks whether the owning workload is scaling down; it waits forever for healthy leader Pod-0 to report drained, pinning the slave Pod for the full 30s drain timeout until SIGKILL / `FailedPreStopHook`.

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
PYTHONPATH=.:examples/deployer python3 examples/repro_pr1622_pr1847/run_motor_repro.py --bug 03

# Optional machine-parseable JSON output:
PYTHONPATH=.:examples/deployer python3 examples/repro_pr1622_pr1847/run_motor_repro.py --bug 03 --json
```

### 5B. Standalone Fallback Snippet (Works Directly on Raw `Ascend/MindIE-Motor@163d57c5` Without Checking Out `!11`)

```bash
set -euo pipefail
MOTOR_REPO="${MOTOR_REPO:-$PWD}"
cd "${MOTOR_REPO}"

PYTHONPATH=".:examples/deployer" python3 - <<'PY'
import os, sys, time
from contextlib import contextmanager
from types import SimpleNamespace
from unittest.mock import patch

from motor.controller.fault_tolerance import scale_in_migration as sim

nm0 = SimpleNamespace(pod_ip="10.0.30.1", port="1026", pod_uid="uid-leader-0")
nm1 = SimpleNamespace(pod_ip="10.0.30.2", port="1026", pod_uid="uid-slave-1")
ep_map = {"10.0.30.1": {0: SimpleNamespace(headless=False)}, "10.0.30.2": {1: SimpleNamespace(headless=True)}}
inst = SimpleNamespace(
    id=7, job_name="decode-dp2", model_name="dsv41", engine_type="vllm", parallel_config="tp4_dp2",
    get_node_managers=lambda: [nm0, nm1], get_endpoints=lambda ip: ep_map[ip],
)
owner = [{"controller": True, "kind": "StatefulSet", "uid": "sts-1"}]
p0 = {"metadata": {"name": "decode-dp2-0", "uid": "uid-leader-0", "ownerReferences": owner}, "status": {"podIP": "10.0.30.1"}}
p1 = {"metadata": {"name": "decode-dp2-1", "uid": "uid-slave-1", "deletionTimestamp": "2026-12-17T08:00:00Z", "ownerReferences": owner}, "status": {"podIP": "10.0.30.2"}}
sts = {"metadata": {"name": "decode-dp2", "uid": "sts-1"}, "spec": {"replicas": 2}}
objs = {
    "/api/v1/namespaces/mindie/pods": {"items": [p0, p1]},
    "/apis/apps/v1/namespaces/mindie/deployments": {"items": []},
    "/apis/apps/v1/namespaces/mindie/replicasets": {"items": []},
    "/apis/apps/v1/namespaces/mindie/statefulsets": {"items": [sts]},
}
def fake_read(path, query=None):
    if path.endswith("/pods") and query:
        ip = dict(query).get("fieldSelector", "").removeprefix("status.podIP=")
        return {"items": [p for p in objs[path]["items"] if p["status"]["podIP"] == ip]}
    return objs[path]

@contextmanager
def fake_reader(_dl):
    yield fake_read, "mindie"

with (
    patch.dict(os.environ, {"KUBERNETES_SERVICE_HOST": "10.96.0.1", "POD_NAMESPACE": "mindie"}),
    patch.object(sim, "_cluster_reader", fake_reader),
):
    group, ready = sim.ScaleInIngress().resolve(inst, "10.0.30.2", "uid-slave-1", headless=True, deadline=time.monotonic() + 5.0)

print(f"[result] ScaleInIngress.resolve(headless=True) -> ready={ready}, drained={sorted(group.drained)}, ingress={sorted(group.ingress)}")
if not ready:
    print("[BUG REPRODUCED] ready=False -> plan_provider_exit returns {'wait_for_ingress': True} and deadlocks 30s until SIGKILL!")
    sys.exit(1)
print("[FIXED] Single-Pod eviction recognized (not scale-down); ready=True immediately without waiting for leader Pod-0.")
sys.exit(0)
PY
```

---

## 6. Programmatic PASS/FAIL Oracle

| Verdict | Track B Exit Code | Track B Regex Signature | Track A Cluster / Log Signature |
| --- | :---: | --- | --- |
| **`BUG_REPRODUCED`** (Expected on `163d57c5`) | `1` | `BUG_REPRODUCED|\[BUG REPRODUCED\].*ready=False` | Controller returns `"wait_for_ingress": true` for evicted slave Pod while leader Pod-0 is healthy, and slave preStop hangs ~30s -> `FailedPreStopHook`. |
| **`FIXED_ON_SCHEME2`** (Expected on `aower/MindIE-Motor!3`) | `0` | `FIXED_ON_SCHEME2|\[FIXED\].*ready=True` | `ScaleInIngress.resolve()` detects single-Pod eviction (`replicas` unchanged), returns `ready=True` immediately, and slave Pod drains cleanly. |
| **`ENV_SETUP_ERROR`** (Do NOT count as repro!) | `>= 2` (or `Traceback` before `[result]`) | `ENV_SETUP_ERROR\|ModuleNotFoundError\|No matching repro packs` | Single-pod instance (`single_d_instance_pod_num=1`), leader Pod also deleted simultaneously, or `git HEAD != 163d57c5`. |

### Verbatim Expected Outputs (`run_motor_repro.py --bug 03`)

```text
# Baseline Ascend/MindIE-Motor@163d57c5 (Exit Code = 1 -> BUG_REPRODUCED)
[config] 03_bug1622_3_headless_slave_30s_deadlock/user_config.json schema_valid=True single_d_instance_pod_num=2
[setup] StatefulSet replicas=2 (no scale-down): leader Pod-0 healthy, headless slave Pod-1 evicted.
[result] ScaleInIngress.resolve(headless=True) -> ready=False, drained=[], ingress=['uid-leader-0']
[BUG REPRODUCED] ready=False -> plan_provider_exit returns {'wait_for_ingress': True} and deadlocks 30s until SIGKILL!

# Scheme 2++ (`aower/MindIE-Motor!3` (`feat/s2-storage-decommission-base` @ `1ba7ff05`)) (Exit Code = 0 -> FIXED_ON_SCHEME2)
[config] 03_bug1622_3_headless_slave_30s_deadlock/user_config.json schema_valid=True single_d_instance_pod_num=2
[setup] StatefulSet replicas=2 (no scale-down): leader Pod-0 healthy, headless slave Pod-1 evicted.
[result] ScaleInIngress.resolve(headless=True) -> ready=True, drained=[], ingress=['uid-leader-0']
[FIXED] Single-Pod eviction recognized (not scale-down); ready=True immediately without waiting for leader Pod-0.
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
  -n "${NAMESPACE:-mindie-motor-a3-repro}" \
  -e "${ENV_TYPE:-a3}" \
  -b "03_bug1622_3" \
  ${WORKDIR:+--local-config-dir "${WORKDIR}/cfg"} \
  -o /tmp/repro_evidence
```

### Clean Teardown & NPU Idle Verification

```bash
# 1. Track A K8s teardown (if deployed)
if [[ -n "${MOTOR_REPO:-}" && -f "${MOTOR_REPO}/examples/deployer/delete.sh" ]]; then
  (cd "${MOTOR_REPO}/examples/deployer" && bash delete.sh "${NAMESPACE:-mindie-motor-a3-repro}") || true
fi
kubectl delete namespace "${NAMESPACE:-mindie-motor-a3-repro}" --ignore-not-found --wait=true 2>/dev/null || true

# 2. Restore any temporary local edit to mmc-local-standalone.conf and remove temp dirs
if [[ -n "${MOTOR_REPO:-}" && -f "${MOTOR_REPO}/examples/deployer/startup/roles/kv_store_backends/memcache/mmc-local-standalone.conf.bak" ]]; then
  mv "${MOTOR_REPO}/examples/deployer/startup/roles/kv_store_backends/memcache/mmc-local-standalone.conf.bak" \
     "${MOTOR_REPO}/examples/deployer/startup/roles/kv_store_backends/memcache/mmc-local-standalone.conf"
fi
rm -rf "${WORKDIR:-/tmp/motor_bug03_none}" /tmp/prestop_d1.log /tmp/prestop_d2.log /tmp/bug03_*.json

# 3. Verify zero residual Pods and idle NPUs
kubectl get pods -n "${NAMESPACE:-mindie-motor-a3-repro}" 2>&1 || true
command -v npu-smi >/dev/null && npu-smi info || true
```

---

## 8. If Blocked — Escalation Handoff

If pre-flight fails, a live cluster behaves unexpectedly, or you hit an unresolved error after **at most 2 targeted attempts**, STOP immediately (do not loop or alter business source code). Follow **[`AGENT_HANDOFF.md`](./AGENT_HANDOFF.md)** (`https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/AGENT_HANDOFF.md`) and run this standardized 6-field blocker dump:

```bash
export ESC_BUG="03_bug1622_3"
export ESC_ENV="${ENV_TYPE:-a3}"
export ESC_TRACK="${ESC_TRACK:-A}"
export ESC_NS="${NAMESPACE:-mindie-motor-a3-repro}"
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
- **Bug ID / Track**: \`${ESC_BUG}\` (!1622 #3) / Track ${ESC_TRACK}
- **Target Env / OS**: \`${ESC_ENV}\` / \`$(uname -srm)\`
- **Timestamp**: \`${TS_ISO}\` (\`${TS_PST}\`)
- **Repo / Commit**: \`$(git -C "${MOTOR_REPO:-$PWD}" rev-parse --abbrev-ref HEAD 2>/dev/null || echo N/A)\` @ \`$(git -C "${MOTOR_REPO:-$PWD}" rev-parse --short HEAD 2>/dev/null || echo N/A)\`

## Field 2: Exact Command Run & Exit Code
- **Working Dir**: \`$(pwd)\`
- **Command**: \`${FAILED_CMD:-<FILL_EXACT_COMMAND>}\`
- **Exit Code**: \`${FAILED_RC:-<FILL_RC>}\`

## Field 3: Expected Oracle vs Observed Output (Redacted)
- **Expected Oracle**: \`BUG_REPRODUCED|\[BUG REPRODUCED\].*ready=False\`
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

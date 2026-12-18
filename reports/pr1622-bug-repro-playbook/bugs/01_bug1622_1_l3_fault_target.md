# Bug #01 (!1622 #1): 选宿漏查 FaultManager L3 坏卡与已隔离节点（把热 KV 搬向故障机）

## 1. Metadata

| Field | Value |
| --- | --- |
| **Bug ID** | `Bug #01` / `!1622 #1` (`01_bug1622_1_l3_fault_target`) |
| **Severity** | `P0` (PR !1622) |
| **Target Repo & Base Commit** | `Ascend/MindIE-Motor` @ `163d57c5` (includes upstream PR `#1847` @ `d9183c8f`) |
| **Exact Source Locations (`163d57c5`)** | `motor/controller/fault_tolerance/kv_migration_service.py:225-242` |
| **Target Environments** | **A3, A5** (primary: `A3`) |
| **Minimum Hardware** | **Track A (Live Cluster)**: A3/A5 K8s cluster with 1P3D (min 4 free NPUs with `p_pod_npu_num=1, d_pod_npu_num=1`, or 16-card/pod for full model).<br/>**Track B (Deterministic Local/CPU)**: Any Linux/macOS CPU host with Python 3.10+ (0 NPUs). |
| **Estimated Time** | **Track A**: ~10 min; **Track B**: ~1 sec |
| **Repro PR Fork Branch** | `aower/MindIE-Motor!11` — branch `docs/repro-playbook-pr1622-pr1847-a3-a5` @ `8ec8743a` (https://gitcode.com/aower/MindIE-Motor/pull/11) |
| **Fix PRs (Scheme 2++)** | `aower/MindIE-Motor!3` (`feat/s2-storage-decommission-base` @ `1ba7ff05`) |
| **Web Playbook Reference** | https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/#bug-01 |

### Root Cause & Why Standard QA Missed It

- **QA Blind Spot**: 常规 QA 缩容验收默认在所有节点 100% 健康的静态集群中执行，从未在触发 scale-in 的同时叠加一台存在 L3 硬件故障（尚未完全摘出 InstanceManager）或已被 FaultManager 隔离的同行实例，因此永远踩不到 `_compatible_peer_members` 只查 `InsStatus.ACTIVE` 的逻辑盲区。

**`motor/controller/fault_tolerance/kv_migration_service.py:225-242`** (`163d57c5`):
```python
for peer in sorted(manager.get_instances({InsStatus.ACTIVE}), ...):
    # 未查询 FaultManager.get_instance_fault_level(peer.id) 与 is_instance_separated(peer.id)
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
WORKDIR="$(mktemp -d /tmp/motor_bug01_repro.XXXXXX)"
mkdir -p "${WORKDIR}/cfg" "${WORKDIR}/conf"

cat <<'EOF' > "${WORKDIR}/cfg/user_config.json"
{
  "version": "v2.0",
  "motor_deploy_config": {
    "p_instances_num": 1,
    "d_instances_num": 3,
    "single_p_instance_pod_num": 1,
    "single_d_instance_pod_num": 1,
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

```bash
set -euo pipefail
MOTOR_REPO="${MOTOR_REPO:-$PWD}"
NS="mindie-motor-a3-repro"

# 1. Verify upstream baseline commit 163d57c5 and fix A3 standalone dram.size (0GB -> 16GB)
git -C "${MOTOR_REPO}" rev-parse --short HEAD
sed -i.bak 's/^ock\.mmc\.local_service\.dram\.size = .*/ock.mmc.local_service.dram.size = 16GB/' \
  "${MOTOR_REPO}/examples/deployer/startup/roles/kv_store_backends/memcache/mmc-local-standalone.conf"

# 2. Dry-run first (0 side effects; verify 7 YAMLs + standalone drain env injection)
cd "${MOTOR_REPO}/examples/deployer"
python3 deploy.py --config_dir "${WORKDIR}/cfg" --dry-run --skip-check
ls -1 output_yamls/
grep -E 'MMC_LOCAL_SERVICE_MODE|MMC_ENABLE_KV_DRAIN_ON_SCALE_IN|prestop.sh' output_yamls/vllm_d0.yaml

# 3. Deploy 1P3D to namespace ${NS}
python3 deploy.py --config_dir "${WORKDIR}/cfg" --skip-check --nostep
kubectl -n "${NS}" get pods -o wide

# 4. Wait until Coordinator reports 1 Prefill + 3 Decode ACTIVE instances
curl -fsS --max-time 10 http://127.0.0.1:31017/instances | python3 -m json.tool | grep -E 'job_name|role|pod_ip|status'

# 5. Capture Controller & Decode Pod identities
CTRL_POD=$(kubectl -n "${NS}" get pod -l app=mindie-motor-controller -o jsonpath='{.items[0].metadata.name}')
POD_D0=$(kubectl -n "${NS}" get pod -l app=vllm-d0 -o jsonpath='{.items[0].metadata.name}')
POD_D1=$(kubectl -n "${NS}" get pod -l app=vllm-d1 -o jsonpath='{.items[0].metadata.name}')
IP_D0=$(kubectl -n "${NS}" get pod "${POD_D0}" -o jsonpath='{.status.podIP}')
IP_D1=$(kubectl -n "${NS}" get pod "${POD_D1}" -o jsonpath='{.status.podIP}')
UID_D0=$(kubectl -n "${NS}" get pod "${POD_D0}" -o jsonpath='{.metadata.uid}')

# 6. Inject a fault / separation state on Decode-1 (or wait for real L3 fault while peer stays ACTIVE in InstanceManager)
# Verify FaultManager status via Controller API:
kubectl -n "${NS}" exec "${CTRL_POD}" -- curl -fsS --max-time 10 \
  http://127.0.0.1:1026/controller/fault_tolerance/status | python3 -m json.tool

# 7. Request exit target planning for retiring Decode-0 against Controller :1026
kubectl -n "${NS}" exec "${CTRL_POD}" -- curl -fsS --max-time 15 -X POST \
  http://127.0.0.1:1026/controller/migration/exit-targets \
  -H 'Content-Type: application/json' \
  -d "{\"source_ip\":\"${IP_D0}\",\"source_uid\":\"${UID_D0}\",\"timeout_sec\":10}" | tee /tmp/bug01_exit_plan.json

# 8. Trigger preStop on Decode-0 and capture verbatim NodeManager submission log
kubectl -n "${NS}" exec "${POD_D0}" -- bash -c 'python3 $CONFIGMAP_PATH/prestop.py --max-wait 5 --poll-interval 1' || true
kubectl -n "${NS}" logs "${POD_D0}" | grep -E 'Submitting Memcache drain|Submitted memcache drain job|KV drain finished' || true
```

**Expected Live Evidence on `163d57c5`**:
- `/tmp/bug01_exit_plan.json` (and NodeManager log `Submitting Memcache drain: source_uid=... targets=[...]`) STILL includes `IP_D1` (the L3-faulted / separated Decode peer) in `targets` because `_compatible_peer_members()` (`kv_migration_service.py:225-242`) only checks `InsStatus.ACTIVE` and never queries `FaultManager.get_instance_fault_level(peer.id)` or `is_instance_separated(peer.id)`.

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
PYTHONPATH=.:examples/deployer python3 examples/repro_pr1622_pr1847/run_motor_repro.py --bug 01

# Optional machine-parseable JSON output:
PYTHONPATH=.:examples/deployer python3 examples/repro_pr1622_pr1847/run_motor_repro.py --bug 01 --json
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
from motor.controller.fault_tolerance import fault_manager as fm_mod
from motor.controller.fault_tolerance import kv_migration_service as kms
from motor.controller.fault_tolerance.fault_types import FaultLevel

def make_inst(idx, ip, uid):
    nm = SimpleNamespace(pod_ip=ip, port="1026", pod_uid=uid)
    return SimpleNamespace(
        id=idx, job_name=f"job-decode-{idx}", model_name="dsv41",
        engine_type="vllm", parallel_config="tp4_dp4", role="decode",
        status=InsStatus.ACTIVE, gathered_workload=SimpleNamespace(active_tokens=idx * 10),
        get_node_managers=lambda n=nm: [n],
    )

insts = [
    make_inst(1, "10.0.10.1", "uid-src"),
    make_inst(2, "10.0.10.2", "uid-l3"),
    make_inst(3, "10.0.10.3", "uid-sep"),
    make_inst(4, "10.0.10.4", "uid-ok"),
]
by_ip = {i.get_node_managers()[0].pod_ip: i for i in insts}
mgr = SimpleNamespace(
    get_instance_by_podip=lambda ip: by_ip[ip],
    get_instances=lambda _: insts,
    is_instance_separated=lambda iid: iid == 3,
)
inv = {
    "10.0.10.1": {"uid": "uid-src", "pool": "http://mindie-motor-kvs-master:50090", "label": "lbl-src", "ranks": [1]},
    "10.0.10.2": {"uid": "uid-l3", "pool": "http://mindie-motor-kvs-master:50090", "label": "lbl-l3-fault", "ranks": [2]},
    "10.0.10.3": {"uid": "uid-sep", "pool": "http://mindie-motor-kvs-master:50090", "label": "lbl-separated", "ranks": [3]},
    "10.0.10.4": {"uid": "uid-ok", "pool": "http://mindie-motor-kvs-master:50090", "label": "lbl-healthy", "ranks": [4]},
}
fake_fm = SimpleNamespace(
    get_instance_fault_level=lambda iid: FaultLevel.L3 if iid == 2 else FaultLevel.HEALTHY
)
with (
    patch.dict(os.environ, {}, clear=False),
    patch.object(fm_mod, "FaultManager", return_value=fake_fm),
    patch.object(kms.NodeManagerApiClient, "migration_request", side_effect=lambda n, _a, **_k: inv[n.pod_ip]),
):
    os.environ.pop("KUBERNETES_SERVICE_HOST", None)
    plan = kms.plan_provider_exit(mgr, "10.0.10.1", "uid-src")

targets = plan["targets"]
leaked = [t for t in targets if t in ("lbl-l3-fault", "lbl-separated")]
print(f"[result] plan_provider_exit(10.0.10.1, uid-src) -> targets={targets}")
if leaked:
    print(f"[BUG REPRODUCED] Faulted/separated peers selected as drain destinations: {leaked}")
    sys.exit(1)
print("[FIXED] Only healthy peer ['lbl-healthy'] selected; L3 faulted & separated peers filtered out.")
sys.exit(0)
PY
```

---

## 6. Programmatic PASS/FAIL Oracle

| Verdict | Track B Exit Code | Track B Regex Signature | Track A Cluster / Log Signature |
| --- | :---: | --- | --- |
| **`BUG_REPRODUCED`** (Expected on `163d57c5`) | `1` | `BUG_REPRODUCED|\[BUG REPRODUCED\].*lbl-l3-fault.*lbl-separated` | Controller `/controller/migration/exit-targets` JSON `targets` (and NodeManager `Submitting Memcache drain` log) contains the L3-faulted or separated peer label/IP. |
| **`FIXED_ON_SCHEME2`** (Expected on `aower/MindIE-Motor!3`) | `0` | `FIXED_ON_SCHEME2|\[FIXED\].*Only healthy peer` | Controller `targets` contains ONLY healthy non-separated peers; faulted/separated peers are excluded. |
| **`ENV_SETUP_ERROR`** (Do NOT count as repro!) | `>= 2` (or `Traceback` before `[result]`) | `ENV_SETUP_ERROR\|ModuleNotFoundError\|No matching repro packs` | Python `ModuleNotFoundError`, `git HEAD != 163d57c5`, K8s `ImagePullBackOff` / `Pending`, or Coordinator `/instances` < 3 Decode Pods. |

### Verbatim Expected Outputs (`run_motor_repro.py --bug 01`)

```text
# Baseline Ascend/MindIE-Motor@163d57c5 (Exit Code = 1 -> BUG_REPRODUCED)
[config] 01_bug1622_1_l3_fault_target/user_config.json schema_valid=True hw=800I_A3
[setup] peers: id=2 (L3 fault, lbl-l3-fault), id=3 (separated, lbl-separated), id=4 (healthy, lbl-healthy)
[result] plan_provider_exit(10.0.10.1, uid-src) -> targets=['lbl-healthy', 'lbl-l3-fault', 'lbl-separated']
[BUG REPRODUCED] Faulted/separated peers selected as drain destinations: ['lbl-l3-fault', 'lbl-separated']

# Scheme 2++ (`aower/MindIE-Motor!3` (`feat/s2-storage-decommission-base` @ `1ba7ff05`)) (Exit Code = 0 -> FIXED_ON_SCHEME2)
[config] 01_bug1622_1_l3_fault_target/user_config.json schema_valid=True hw=800I_A3
[setup] peers: id=2 (L3 fault, lbl-l3-fault), id=3 (separated, lbl-separated), id=4 (healthy, lbl-healthy)
[result] plan_provider_exit(10.0.10.1, uid-src) -> targets=['lbl-healthy']
[FIXED] Only healthy peer ['lbl-healthy'] selected; L3 faulted & separated peers filtered out.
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
  -b "01_bug1622_1" \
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
rm -rf "${WORKDIR:-/tmp/motor_bug01_none}" /tmp/prestop_d1.log /tmp/prestop_d2.log /tmp/bug01_*.json

# 3. Verify zero residual Pods and idle NPUs
kubectl get pods -n "${NAMESPACE:-mindie-motor-a3-repro}" 2>&1 || true
command -v npu-smi >/dev/null && npu-smi info || true
```

---

## 8. If Blocked — Escalation Handoff

If pre-flight fails, a live cluster behaves unexpectedly, or you hit an unresolved error after **at most 2 targeted attempts**, STOP immediately (do not loop or alter business source code). Follow **[`AGENT_HANDOFF.md`](./AGENT_HANDOFF.md)** (`https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/AGENT_HANDOFF.md`) and run this standardized 6-field blocker dump:

```bash
export ESC_BUG="01_bug1622_1"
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
- **Bug ID / Track**: \`${ESC_BUG}\` (!1622 #1) / Track ${ESC_TRACK}
- **Target Env / OS**: \`${ESC_ENV}\` / \`$(uname -srm)\`
- **Timestamp**: \`${TS_ISO}\` (\`${TS_PST}\`)
- **Repo / Commit**: \`$(git -C "${MOTOR_REPO:-$PWD}" rev-parse --abbrev-ref HEAD 2>/dev/null || echo N/A)\` @ \`$(git -C "${MOTOR_REPO:-$PWD}" rev-parse --short HEAD 2>/dev/null || echo N/A)\`

## Field 2: Exact Command Run & Exit Code
- **Working Dir**: \`$(pwd)\`
- **Command**: \`${FAILED_CMD:-<FILL_EXACT_COMMAND>}\`
- **Exit Code**: \`${FAILED_RC:-<FILL_RC>}\`

## Field 3: Expected Oracle vs Observed Output (Redacted)
- **Expected Oracle**: \`BUG_REPRODUCED|\[BUG REPRODUCED\].*lbl-l3-fault.*lbl-separated\`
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

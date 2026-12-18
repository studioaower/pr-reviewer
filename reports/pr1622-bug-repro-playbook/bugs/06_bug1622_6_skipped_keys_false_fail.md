# Bug #06 (!1622 #6): 正常去重/过期的 skipped_keys > 0 被误判为 migration_failed（假失败）

## 1. Metadata

| Field | Value |
| --- | --- |
| **Bug ID** | `Bug #06` / `!1622 #6` (`06_bug1622_6_skipped_keys_false_fail`) |
| **Severity** | `P0` (PR !1622) |
| **Target Repo & Base Commit** | `Ascend/MindIE-Motor` @ `163d57c5` (includes upstream PR `#1847` @ `d9183c8f`) |
| **Exact Source Locations (`163d57c5`)** | `motor/node_manager/core/services/memcache/migration.py:326-335` |
| **Target Environments** | **A3, A5** (primary: `A3`) |
| **Minimum Hardware** | **Track A (Live Cluster)**: A3/A5 `1P2D` with `enable-prefix-caching: true` + MemCache standalone (`dram.size >= 16GB`, 3+ free NPUs if 1 card/pod).<br/>**Track B (Deterministic Local/CPU)**: Any Linux/macOS CPU host with Python 3.10+ (0 NPUs). |
| **Estimated Time** | **Track A**: ~10 min (or ~3 min on existing cluster); **Track B**: ~1 sec |
| **Repro PR Fork Branch** | `aower/MindIE-Motor!11` — branch `docs/repro-playbook-pr1622-pr1847-a3-a5` @ `8ec8743a` (https://gitcode.com/aower/MindIE-Motor/pull/11) |
| **Fix PRs (Scheme 2++)** | `aower/MindIE-Motor!3` (`feat/s2-storage-decommission-base` @ `1ba7ff05`) |
| **Web Playbook Reference** | https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/#bug-06 |

### Root Cause & Why Standard QA Missed It

- **QA Blind Spot**: QA 在空载或单请求单副本场景做缩容测试时，每个 KV block 只写过一次且未跨节点复用，MetaService 返回的 `skipped_keys` 恰好为 0；一旦生产开启 prefix caching（多请求共享系统提示词导致目标节点已存在同 key，或有 TTL 过期块），MetaService 正常返回 `status=done, failed_keys=0, skipped_keys>0`，就会 100% 触发假失败告警并导致 preStop 以非零退出。

**`motor/node_manager/core/services/memcache/migration.py:326-335`** (`163d57c5`):
```python
incomplete = any(
    int(body.get(counter, 0) or 0)
    for counter in ("failed_keys", "oom_keys", "skipped_keys", "cancelled_keys")
)
if incomplete:
    canonical_state = "migration_failed"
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
WORKDIR="$(mktemp -d /tmp/motor_bug06_repro.XXXXXX)"
mkdir -p "${WORKDIR}/cfg" "${WORKDIR}/conf"

cat <<'EOF' > "${WORKDIR}/cfg/user_config.json"
{
  "version": "v2.0",
  "motor_deploy_config": {
    "p_instances_num": 1,
    "d_instances_num": 2,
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

cat <<'EOF' > "${WORKDIR}/conf/mmc-local-standalone.conf"
## MetaService address (replaced by common.sh from $KVS_MASTER_SERVICE)
ock.mmc.meta_service_url = tcp://mindie-motor-kvs-master:50088
ock.mmc.local_service.config_store_url = tcp://mindie-motor-kvs-master:50089
ock.mmc.local_service.backend_id = <POD_IP>
ock.mmc.log_level = info
ock.mmc.local_service.world_size = 256
ock.mmc.local_service.protocol = device_sdma
ock.mmc.local_service.dram.size = 64GB
ock.mmc.local_service.max.dram.size = 1024GB
ock.mmc.local_service.dram.best_effort.enabled = true
ock.mmc.local_service.storage.enabled = false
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

# 1. Confirm baseline 163d57c5 and set A3 standalone dram.size = 16GB (or 64GB on large-RAM hosts)
git -C "${MOTOR_REPO}" rev-parse --short HEAD
sed -i.bak 's/^ock\.mmc\.local_service\.dram\.size = .*/ock.mmc.local_service.dram.size = 16GB/' \
  "${MOTOR_REPO}/examples/deployer/startup/roles/kv_store_backends/memcache/mmc-local-standalone.conf"

# 2. Dry-run and deploy 1P2D (both Decode Pods have enable-prefix-caching: true)
cd "${MOTOR_REPO}/examples/deployer"
python3 deploy.py --config_dir "${WORKDIR}/cfg" --dry-run --skip-check
python3 deploy.py --config_dir "${WORKDIR}/cfg" --skip-check --nostep
kubectl -n "${NS}" get pods -o wide

# 3. Send identical long System Prompt requests across BOTH Decode Pods so both cache the same prefix KV keys
# (duplicate/already-present keys on the target rank are counted as benign skipped_keys > 0 during drain!)
python3 - <<'PY'
import json, urllib.request
sys_prompt = "Shared system prompt for deduplicated prefix KV cache validation. " * 150
for i in range(10):
    body = json.dumps({
        "model": "dsv41-flash",
        "messages": [
            {"role": "system", "content": sys_prompt},
            {"role": "user", "content": f"Question #{i}: summarize the rules briefly."},
        ],
        "max_tokens": 16, "temperature": 0,
    }).encode()
    req = urllib.request.Request(
        "http://127.0.0.1:31015/v1/chat/completions", data=body,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=60) as r:
        print(f"req #{i} HTTP {r.status}")
PY

# 4. Trigger scale-in drain on vllm-d1 and inspect BOTH MetaService raw status AND NodeManager/preStop translated state
POD_D1=$(kubectl -n "${NS}" get pod -l app=vllm-d1 -o jsonpath='{.items[0].metadata.name}')
KVS_POD=$(kubectl -n "${NS}" get pod -l app=mindie-motor-kv-store -o jsonpath='{.items[0].metadata.name}')
kubectl -n "${NS}" exec "${POD_D1}" -- bash -c 'python3 $CONFIGMAP_PATH/prestop.py --max-wait 15 --poll-interval 1' || echo "PRESTOP_RC=$?"

# 5. Compare MetaService raw JSON (status="done", failed_keys=0, oom_keys=0, skipped_keys>0) vs preStop state="migration_failed"
DRAIN_ID=$(kubectl -n "${NS}" logs "${POD_D1}" | grep -oE 'drain_id=[^ ]+' | tail -n1 | cut -d= -f2 || true)
[[ -n "${DRAIN_ID}" ]] && kubectl -n "${NS}" exec "${KVS_POD}" -- \
  curl -fsS --max-time 10 "http://127.0.0.1:50090/api/v1/drain_jobs/query?drain_id=${DRAIN_ID}" | python3 -m json.tool
kubectl -n "${NS}" logs "${POD_D1}" | grep -E 'Submitted memcache drain job|KV drain finished|migration_failed' || true
```

**Expected Live Evidence on `163d57c5`**:
- MetaService returns `"status": "done", "failed_keys": 0, "oom_keys": 0, "cancelled_keys": 0, "skipped_keys": >0`, YET `MemcacheMigration.query_drain()` (`migration.py:326-335`) treats `skipped_keys > 0` as failure -> emits `state='migration_failed'` and causes `prestop.py` to exit `1` (`FailedPreStopHook`).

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
PYTHONPATH=.:examples/deployer python3 examples/repro_pr1622_pr1847/run_motor_repro.py --bug 06

# Optional machine-parseable JSON output:
PYTHONPATH=.:examples/deployer python3 examples/repro_pr1622_pr1847/run_motor_repro.py --bug 06 --json
```

### 5B. Standalone Fallback Snippet (Works Directly on Raw `Ascend/MindIE-Motor@163d57c5` Without Checking Out `!11`)

```bash
set -euo pipefail
MOTOR_REPO="${MOTOR_REPO:-$PWD}"
cd "${MOTOR_REPO}"

PYTHONPATH=".:examples/deployer" python3 - <<'PY'
import json, sys
from unittest.mock import MagicMock, patch
from motor.node_manager.core.services.memcache.migration import MemcacheMigration

mig = MemcacheMigration("http://127.0.0.1:50090", lambda: (MagicMock(), 0), lambda: None, lambda: None)
payload = {
    "success": True, "drain_id": "drain-uuid-2", "status": "done",
    "successful_keys": 120, "failed_keys": 0, "oom_keys": 0, "cancelled_keys": 0, "skipped_keys": 3,
}
fake_resp = MagicMock()
fake_resp.json.return_value = payload
with patch("requests.get", return_value=fake_resp):
    res = mig.query_drain("drain-uuid-2")

print(f"[setup] MetaService GET /api/v1/drain_jobs/query -> {json.dumps(payload)}")
print(f"[result] MemcacheMigration.query_drain() -> state={res['state']!r}")
if res["state"] != "migration_completed":
    print("[BUG REPRODUCED] Benign deduplicated/expired skipped_keys=3 flipped status='done' into 'migration_failed'!")
    sys.exit(1)
print("[FIXED] Benign skipped_keys=3 decoupled from failure counters -> state='migration_completed'.")
sys.exit(0)
PY
```

---

## 6. Programmatic PASS/FAIL Oracle

| Verdict | Track B Exit Code | Track B Regex Signature | Track A Cluster / Log Signature |
| --- | :---: | --- | --- |
| **`BUG_REPRODUCED`** (Expected on `163d57c5`) | `1` | `BUG_REPRODUCED|\[BUG REPRODUCED\].*skipped_keys=3.*migration_failed` | MetaService returns `status="done", failed_keys=0, oom_keys=0, skipped_keys>0`, while NodeManager/prestop logs `state=migration_failed` and exits `1`. |
| **`FIXED_ON_SCHEME2`** (Expected on `aower/MindIE-Motor!3`) | `0` | `FIXED_ON_SCHEME2|\[FIXED\].*migration_completed` | NodeManager returns `state='migration_completed'` even when benign `skipped_keys > 0`, and `prestop.py` exits `0`. |
| **`ENV_SETUP_ERROR`** (Do NOT count as repro!) | `>= 2` (or `Traceback` before `[result]`) | `ENV_SETUP_ERROR\|ModuleNotFoundError\|No matching repro packs` | `failed_keys > 0` or `oom_keys > 0` (real transfer error instead of benign `skipped_keys`), or `git HEAD != 163d57c5`. |

### Verbatim Expected Outputs (`run_motor_repro.py --bug 06`)

```text
# Baseline Ascend/MindIE-Motor@163d57c5 (Exit Code = 1 -> BUG_REPRODUCED)
[config] 06_bug1622_6_skipped_keys_false_fail/user_config.json schema_valid=True backend=memcache
[setup] MetaService GET /api/v1/drain_jobs/query -> {"success": true, "drain_id": "drain-uuid-2", "status": "done", "successful_keys": 120, "failed_keys": 0, "oom_keys": 0, "cancelled_keys": 0, "skipped_keys": 3}
[result] MemcacheMigration.query_drain() -> state='migration_failed'
[BUG REPRODUCED] Benign deduplicated/expired skipped_keys=3 flipped status='done' into 'migration_failed'!

# Scheme 2++ (`aower/MindIE-Motor!3` (`feat/s2-storage-decommission-base` @ `1ba7ff05`)) (Exit Code = 0 -> FIXED_ON_SCHEME2)
[config] 06_bug1622_6_skipped_keys_false_fail/user_config.json schema_valid=True backend=memcache
[setup] MetaService GET /api/v1/drain_jobs/query -> {"success": true, "drain_id": "drain-uuid-2", "status": "done", "successful_keys": 120, "failed_keys": 0, "oom_keys": 0, "cancelled_keys": 0, "skipped_keys": 3}
[result] MemcacheMigration.query_drain() -> state='migration_completed'
[FIXED] Benign skipped_keys=3 decoupled from failure counters -> state='migration_completed'.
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
  -b "06_bug1622_6" \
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
rm -rf "${WORKDIR:-/tmp/motor_bug06_none}" /tmp/prestop_d1.log /tmp/prestop_d2.log /tmp/bug06_*.json

# 3. Verify zero residual Pods and idle NPUs
kubectl get pods -n "${NAMESPACE:-mindie-motor-a3-repro}" 2>&1 || true
command -v npu-smi >/dev/null && npu-smi info || true
```

---

## 8. If Blocked — Escalation Handoff

If pre-flight fails, a live cluster behaves unexpectedly, or you hit an unresolved error after **at most 2 targeted attempts**, STOP immediately (do not loop or alter business source code). Follow **[`AGENT_HANDOFF.md`](./AGENT_HANDOFF.md)** (`https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/AGENT_HANDOFF.md`) and run this standardized 6-field blocker dump:

```bash
export ESC_BUG="06_bug1622_6"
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
- **Bug ID / Track**: \`${ESC_BUG}\` (!1622 #6) / Track ${ESC_TRACK}
- **Target Env / OS**: \`${ESC_ENV}\` / \`$(uname -srm)\`
- **Timestamp**: \`${TS_ISO}\` (\`${TS_PST}\`)
- **Repo / Commit**: \`$(git -C "${MOTOR_REPO:-$PWD}" rev-parse --abbrev-ref HEAD 2>/dev/null || echo N/A)\` @ \`$(git -C "${MOTOR_REPO:-$PWD}" rev-parse --short HEAD 2>/dev/null || echo N/A)\`

## Field 2: Exact Command Run & Exit Code
- **Working Dir**: \`$(pwd)\`
- **Command**: \`${FAILED_CMD:-<FILL_EXACT_COMMAND>}\`
- **Exit Code**: \`${FAILED_RC:-<FILL_RC>}\`

## Field 3: Expected Oracle vs Observed Output (Redacted)
- **Expected Oracle**: \`BUG_REPRODUCED|\[BUG REPRODUCED\].*skipped_keys=3.*migration_failed\`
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

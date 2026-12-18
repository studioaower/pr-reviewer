# Bug #07 (!1622 #7): 非 standalone 模式收到 HTTP 503 仍死睡耗尽 30s 宽限期并 exit(1)

## 1. Metadata

| Field | Value |
| --- | --- |
| **Bug ID** | `Bug #07` / `!1622 #7` (`07_bug1622_7_http503_sleep_30s`) |
| **Severity** | `P1` (PR !1622) |
| **Target Repo & Base Commit** | `Ascend/MindIE-Motor` @ `163d57c5` (includes upstream PR `#1847` @ `d9183c8f`) |
| **Exact Source Locations (`163d57c5`)** | `examples/deployer/prestop/prestop.py:402-428` |
| **Target Environments** | **A2, A3, A5** (primary: `A5`) |
| **Minimum Hardware** | **Track A (Live Cluster)**: Any single A2, A3, or A5 non-standalone (`local_service_mode: inprocess`) Engine Pod.<br/>**Track B (Deterministic Local/CPU)**: Any Linux/macOS CPU host with Python 3.10+ (0 NPUs). |
| **Estimated Time** | **Track A**: ~2 min (on running Pod); **Track B**: ~1 sec |
| **Repro PR Fork Branch** | `aower/MindIE-Motor!11` — branch `docs/repro-playbook-pr1622-pr1847-a3-a5` @ `8ec8743a` (https://gitcode.com/aower/MindIE-Motor/pull/11) |
| **Fix PRs (Scheme 2++)** | `aower/MindIE-Motor!3` (`feat/s2-storage-decommission-base` @ `1ba7ff05`) |
| **Web Playbook Reference** | https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/#bug-07 |

### Root Cause & Why Standard QA Missed It

- **QA Blind Spot**: QA 测试缩容排空时始终在 `local_service_mode=standalone` 集群上跑；但在 A2 默认 `inprocess`、A5 默认 `inprocess` 或混部/灰度集群中，当 Pod 未运行 standalone LocalService 却开启了迁移开关时，NodeManager 返回 HTTP 503，而 `prestop.py` 没有针对“不适用”的 503 速退路径，导致每个 Pod 滚动升级/缩容都要白白卡死满 30s 并抛出 FailedPreStopHook 事件。

**`examples/deployer/prestop/prestop.py:402-428`** (`163d57c5`):
```python
# 仅处理 status in (400, 409) 且 code=='drain_not_started' 或 status == 200
# 收到 HTTP 503 后直接落入第 425-428 行：
remaining = deadline - time.monotonic()
if remaining > 0:
    time.sleep(remaining)
return False  # main() 执行 sys.exit(1)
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
3. **NEVER** touch host VPN/proxy/network routes or unrelated K8s namespaces (isolate all Track A resources inside `mindie-motor-a5-repro`).
4. **NEVER** misclassify `ENV_SETUP_ERROR` (wrong commit SHA, missing Python deps, `dram.size = 0GB`, `ImagePullBackOff`) as `BUG_REPRODUCED`.
5. **NEVER** print or embed GitCode/API tokens, kubeconfig secrets, unredacted internal/jump IPs, or personal identifiers.

---

## 3. Complete Pure Config Files

All JSON blocks (`user_config.json`, `env.json`) below are **100% pure, machine-parseable, schema-valid JSON** (zero inline comments; verified via `lib.config_validator` and `deploy.py --dry-run --skip-check` on `163d57c5`).

```bash
WORKDIR="$(mktemp -d /tmp/motor_bug07_repro.XXXXXX)"
mkdir -p "${WORKDIR}/cfg" "${WORKDIR}/conf"

cat <<'EOF' > "${WORKDIR}/cfg/user_config.json"
{
  "version": "v2.0",
  "motor_deploy_config": {
    "p_instances_num": 1,
    "d_instances_num": 2,
    "single_p_instance_pod_num": 1,
    "single_d_instance_pod_num": 1,
    "p_pod_npu_num": 8,
    "d_pod_npu_num": 8,
    "image_name": "mindie-motor-vllm:26.1.0-Ascend950-aarch64",
    "job_id": "mindie-motor-a5-repro",
    "hardware_type": "Ascend950",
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
    "local_service_mode": "inprocess",
    "kv_cache_store_port": 50088,
    "mmc_config_store_port": 50089,
    "mmc_metrics_port": 50090
  },
  "motor_engine_prefill_config": {
    "engine_type": "vllm",
    "engine_config": {
      "data_parallel_size": 8,
      "tensor_parallel_size": 1,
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
        },
        "kv_load_failure_policy": "fail"
      }
    }
  },
  "motor_engine_decode_config": {
    "engine_type": "vllm",
    "engine_config": {
      "data_parallel_size": 8,
      "tensor_parallel_size": 1,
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
        },
        "kv_load_failure_policy": "fail"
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
    "VLLM_RPC_TIMEOUT": 3600000,
    "VLLM_EXECUTE_MODEL_TIMEOUT_SECONDS": 30000,
    "HCCL_EXEC_TIMEOUT": 204,
    "HCCL_CONNECT_TIMEOUT": 120,
    "OMP_PROC_BIND": "false",
    "OMP_NUM_THREADS": 10,
    "PYTORCH_NPU_ALLOC_CONF": "expandable_segments:True",
    "HCCL_BUFFSIZE": 1024,
    "TASK_QUEUE_ENABLE": 1,
    "VLLM_ASCEND_ENABLE_MLAPO": 1,
    "ASCEND_AUTO_CONNECT": 1
  },
  "motor_engine_decode_env": {
    "TASK_QUEUE_ENABLE": 1,
    "VLLM_RPC_TIMEOUT": 3600000,
    "VLLM_EXECUTE_MODEL_TIMEOUT_SECONDS": 30000,
    "HCCL_EXEC_TIMEOUT": 2040,
    "HCCL_CONNECT_TIMEOUT": 1200,
    "OMP_PROC_BIND": "false",
    "OMP_NUM_THREADS": 10,
    "PYTORCH_NPU_ALLOC_CONF": "expandable_segments:True",
    "HCCL_BUFFSIZE": 1024,
    "VLLM_ASCEND_ENABLE_MLAPO": 1,
    "ASCEND_AUTO_CONNECT": 1
  },
  "motor_kv_cache_store_env": {}
}
EOF

cat <<'EOF' > "${WORKDIR}/conf/mmc-local-inprocess.conf"
## Non-standalone (inprocess) LocalService config
ock.mmc.meta_service_url = tcp://mindie-motor-kvs-master:50088
ock.mmc.local_service.config_store_url = tcp://mindie-motor-kvs-master:50089
ock.mmc.local_service.backend_id = <POD_IP>
ock.mmc.log_level = info
ock.mmc.local_service.world_size = 256
ock.mmc.local_service.protocol = device_urma
ock.mmc.local_service.dram.size = 16GB
ock.mmc.local_service.storage.enabled = false
EOF

# Validate pure JSON syntax immediately
python3 -m json.tool "${WORKDIR}/cfg/user_config.json" >/dev/null
python3 -m json.tool "${WORKDIR}/cfg/env.json" >/dev/null
echo "CONFIGS_READY=${WORKDIR}"
```

---

## 4. Track A — Real Cluster (A2, A3, A5) Reproduction

### Track A — Real Cluster (A2 / A3 / A5) Step-by-Step Shell Commands

```bash
set -euo pipefail
MOTOR_REPO="${MOTOR_REPO:-$PWD}"
NS="mindie-motor-a5-repro"

# 1. Confirm baseline 163d57c5
git -C "${MOTOR_REPO}" rev-parse --short HEAD

# 2. Dry-run and deploy with local_service_mode: "inprocess" (no standalone LocalService process inside Pod)
cd "${MOTOR_REPO}/examples/deployer"
python3 deploy.py --config_dir "${WORKDIR}/cfg" --dry-run --skip-check
python3 deploy.py --config_dir "${WORKDIR}/cfg" --skip-check --nostep
kubectl -n "${NS}" get pods -o wide

# 3. Inside the inprocess Decode Pod, verify NodeManager /prepare-exit returns HTTP 503 and time prestop.py
POD_D0=$(kubectl -n "${NS}" get pod -l app=vllm-d0 -o jsonpath='{.items[0].metadata.name}')
kubectl -n "${NS}" exec "${POD_D0}" -- bash -c '
  set -u
  START=$(date +%s)
  MMC_ENABLE_KV_DRAIN_ON_SCALE_IN=true python3 "$CONFIGMAP_PATH/prestop.py" --max-wait 5 --poll-interval 1
  RC=$?
  END=$(date +%s)
  echo "PRESTOP_RC=${RC} ELAPSED_SEC=$((END - START))"
'
```

**Expected Live Evidence on `163d57c5`**:
- Local NodeManager responds `HTTP 503 {"detail": "Standalone Memcache KV migration is not enabled"}`.
- `prestop.py:421-428` logs `No terminal KV drain result for Pod <UID>: status=503 body=...`, sleeps the ENTIRE remaining drain timeout budget (30s default in production, ~5–30s here), and exits with `PRESTOP_RC=1` (causing K8s `FailedPreStopHook` on every non-standalone Pod shutdown!).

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
PYTHONPATH=.:examples/deployer python3 examples/repro_pr1622_pr1847/run_motor_repro.py --bug 07

# Optional machine-parseable JSON output:
PYTHONPATH=.:examples/deployer python3 examples/repro_pr1622_pr1847/run_motor_repro.py --bug 07 --json
```

### 5B. Standalone Fallback Snippet (Works Directly on Raw `Ascend/MindIE-Motor@163d57c5` Without Checking Out `!11`)

```bash
set -euo pipefail
MOTOR_REPO="${MOTOR_REPO:-$PWD}"
cd "${MOTOR_REPO}"

PYTHONPATH=".:examples/deployer" python3 - <<'PY'
import os, sys, time
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path("examples/deployer/prestop").resolve()))
import prestop

scaled_timeout = 0.6
t0 = time.monotonic()
with (
    patch.dict(os.environ, {"POD_UID": "uid-non-standalone"}, clear=False),
    patch.object(prestop, "_http_post_json", return_value=(503, '{"detail": "Standalone Memcache KV migration is not enabled"}')),
):
    os.environ.pop("MMC_LOCAL_SERVICE_MODE", None)
    ok = prestop.wait_for_scale_in_drain("http://127.0.0.1:1026", drained=True, timeout=scaled_timeout)
elapsed_ms = round((time.monotonic() - t0) * 1000, 2)

print(f"[result] wait_for_scale_in_drain() -> ok={ok}, elapsed_ms={elapsed_ms}")
if (not ok) or elapsed_ms >= 250.0:
    print(f"[BUG REPRODUCED] Slept entire timeout budget ({elapsed_ms}ms) and returned False (prestop exits 1)!")
    sys.exit(1)
print(f"[FIXED] Fast-exited with ok=True in {elapsed_ms}ms without sleeping.")
sys.exit(0)
PY
```

---

## 6. Programmatic PASS/FAIL Oracle

| Verdict | Track B Exit Code | Track B Regex Signature | Track A Cluster / Log Signature |
| --- | :---: | --- | --- |
| **`BUG_REPRODUCED`** (Expected on `163d57c5`) | `1` | `BUG_REPRODUCED|\[BUG REPRODUCED\].*Slept entire timeout budget` | Log prints `No terminal KV drain result for Pod ...: status=503`, sleeps full drain budget (`ELAPSED_SEC >= 30` with default budget), and exits `1`. |
| **`FIXED_ON_SCHEME2`** (Expected on `aower/MindIE-Motor!3`) | `0` | `FIXED_ON_SCHEME2|\[FIXED\].*Fast-exited with ok=True` | Strict HTTP 503 non-standalone whitelist fast-exits in `<100ms` with `ok=True` (`PRESTOP_RC=0`) without sleeping. |
| **`ENV_SETUP_ERROR`** (Do NOT count as repro!) | `>= 2` (or `Traceback` before `[result]`) | `ENV_SETUP_ERROR\|ModuleNotFoundError\|No matching repro packs` | `local_service_mode` accidentally set to `standalone` (returns 200 instead of 503), missing `POD_UID`, or `git HEAD != 163d57c5`. |

### Verbatim Expected Outputs (`run_motor_repro.py --bug 07`)

```text
# Baseline Ascend/MindIE-Motor@163d57c5 (Exit Code = 1 -> BUG_REPRODUCED)
[config] 07_bug1622_7_http503_sleep_30s/user_config.json schema_valid=True mode=inprocess (scaled timeout=0.6s vs prod 30s)
[setup] Local NodeManager returns HTTP 503 {"detail": "Standalone Memcache KV migration is not enabled"}.
[result] wait_for_scale_in_drain() -> ok=False, elapsed_ms=601.3
[BUG REPRODUCED] Slept entire timeout budget (601.3ms) and returned False (prestop exits 1)!

# Scheme 2++ (`aower/MindIE-Motor!3` (`feat/s2-storage-decommission-base` @ `1ba7ff05`)) (Exit Code = 0 -> FIXED_ON_SCHEME2)
[config] 07_bug1622_7_http503_sleep_30s/user_config.json schema_valid=True mode=inprocess (scaled timeout=0.6s vs prod 30s)
[setup] Local NodeManager returns HTTP 503 {"detail": "Standalone Memcache KV migration is not enabled"}.
[result] wait_for_scale_in_drain() -> ok=True, elapsed_ms=0.49
[FIXED] Fast-exited with ok=True in 0.49ms without sleeping.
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
  -n "${NAMESPACE:-mindie-motor-a5-repro}" \
  -e "${ENV_TYPE:-a5}" \
  -b "07_bug1622_7" \
  ${WORKDIR:+--local-config-dir "${WORKDIR}/cfg"} \
  -o /tmp/repro_evidence
```

### Clean Teardown & NPU Idle Verification

```bash
# 1. Track A K8s teardown (if deployed)
if [[ -n "${MOTOR_REPO:-}" && -f "${MOTOR_REPO}/examples/deployer/delete.sh" ]]; then
  (cd "${MOTOR_REPO}/examples/deployer" && bash delete.sh "${NAMESPACE:-mindie-motor-a5-repro}") || true
fi
kubectl delete namespace "${NAMESPACE:-mindie-motor-a5-repro}" --ignore-not-found --wait=true 2>/dev/null || true

# 2. Restore any temporary local edit to mmc-local-standalone.conf and remove temp dirs
if [[ -n "${MOTOR_REPO:-}" && -f "${MOTOR_REPO}/examples/deployer/startup/roles/kv_store_backends/memcache/mmc-local-standalone.conf.bak" ]]; then
  mv "${MOTOR_REPO}/examples/deployer/startup/roles/kv_store_backends/memcache/mmc-local-standalone.conf.bak" \
     "${MOTOR_REPO}/examples/deployer/startup/roles/kv_store_backends/memcache/mmc-local-standalone.conf"
fi
rm -rf "${WORKDIR:-/tmp/motor_bug07_none}" /tmp/prestop_d1.log /tmp/prestop_d2.log /tmp/bug07_*.json

# 3. Verify zero residual Pods and idle NPUs
kubectl get pods -n "${NAMESPACE:-mindie-motor-a5-repro}" 2>&1 || true
command -v npu-smi >/dev/null && npu-smi info || true
```

---

## 8. If Blocked — Escalation Handoff

If pre-flight fails, a live cluster behaves unexpectedly, or you hit an unresolved error after **at most 2 targeted attempts**, STOP immediately (do not loop or alter business source code). Follow **[`AGENT_HANDOFF.md`](./AGENT_HANDOFF.md)** (`https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/AGENT_HANDOFF.md`) and run this standardized 6-field blocker dump:

```bash
export ESC_BUG="07_bug1622_7"
export ESC_ENV="${ENV_TYPE:-a5}"
export ESC_TRACK="${ESC_TRACK:-A}"
export ESC_NS="${NAMESPACE:-mindie-motor-a5-repro}"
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
- **Bug ID / Track**: \`${ESC_BUG}\` (!1622 #7) / Track ${ESC_TRACK}
- **Target Env / OS**: \`${ESC_ENV}\` / \`$(uname -srm)\`
- **Timestamp**: \`${TS_ISO}\` (\`${TS_PST}\`)
- **Repo / Commit**: \`$(git -C "${MOTOR_REPO:-$PWD}" rev-parse --abbrev-ref HEAD 2>/dev/null || echo N/A)\` @ \`$(git -C "${MOTOR_REPO:-$PWD}" rev-parse --short HEAD 2>/dev/null || echo N/A)\`

## Field 2: Exact Command Run & Exit Code
- **Working Dir**: \`$(pwd)\`
- **Command**: \`${FAILED_CMD:-<FILL_EXACT_COMMAND>}\`
- **Exit Code**: \`${FAILED_RC:-<FILL_RC>}\`

## Field 3: Expected Oracle vs Observed Output (Redacted)
- **Expected Oracle**: \`BUG_REPRODUCED|\[BUG REPRODUCED\].*Slept entire timeout budget\`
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

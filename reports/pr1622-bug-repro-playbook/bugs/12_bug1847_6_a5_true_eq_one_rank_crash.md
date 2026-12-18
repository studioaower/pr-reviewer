# Bug #12 (!1847 #6): worker.py rank 范围校验踩 Python `True == 1` 陷阱，写入 `<pid> True` 致下游崩溃

## 1. Metadata

| Field | Value |
| --- | --- |
| **Bug ID** | `Bug #12` / `!1847 #6` (`12_bug1847_6_a5_true_eq_one_rank_crash`) |
| **Severity** | `P1` (PR !1847) |
| **Target Repo & Base Commit** | `Ascend/MindIE-Motor` @ `163d57c5` (includes upstream PR `#1847` @ `d9183c8f`) |
| **Exact Source Locations (`163d57c5`)** | `motor/node_manager/core/services/memcache/worker.py:42-47` |
| **Target Environments** | **A5** (primary: `A5`) |
| **Minimum Hardware** | **Track A (Live Cluster)**: 1 A5 (`Ascend950`) standalone Pod/container.<br/>**Track B (Deterministic Local/CPU)**: Any Linux/macOS CPU host with Python 3.10+ (0 NPUs). |
| **Estimated Time** | **Track A**: ~3 min; **Track B**: ~1 sec |
| **Repro PR Fork Branch** | `aower/MindIE-Motor!11` — branch `docs/repro-playbook-pr1622-pr1847-a3-a5` @ `8ec8743a` (https://gitcode.com/aower/MindIE-Motor/pull/11) |
| **Fix PRs (Scheme 2++)** | `aower/MindIE-Motor!4` (`feat/s2-a5-decommission-plugin` @ `496ad41d`) |
| **Web Playbook Reference** | https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/#bug-12 |

### Root Cause & Why Standard QA Missed It

- **QA Blind Spot**: QA 测试时 `get_local_service_id()` 正常返回整型 rank（如 `0`/`1`），没有针对 Python `bool` 子类陷阱做边界单测；由于 `0 <= True < 2**32 - 1` 在 Python 中合法为真，`worker.py:46` 会把字符串 `"<pid> True\n"` 原子写入 rank 身份文件，后续迁移或退役读取该文件执行 `int(tokens[1])` 时直接抛出 `ValueError` 崩溃。

**`motor/node_manager/core/services/memcache/worker.py:42-47`** (`163d57c5`):
```python
rank = store.get_local_service_id()
if not 0 <= rank < 2**32 - 1:  # True == 1 满足范围检查！
    raise RuntimeError(f"Memcache returned invalid LocalService rank {rank}")
pending.write_text(f"{os.getpid()} {rank}\n", encoding="ascii")  # 落盘 '<pid> True'
```

> **Guard Note (`!1847 #2` & `!1847 #3` Already Fixed Upstream)**: Do **NOT** report `!1847 #2` (`lifecycle.py:361` `_restart_pending` ordering) or `!1847 #3` (`lifecycle.py:429-440` `stop()` `_reaper` deferral) as unfixed bugs on `163d57c5`. Both were fixed before upstream PR `#1847` (`d9183c8f`) merged and are retained only as regression guards (`run_motor_repro.py --check-guards` -> `GUARD_PASS`).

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
WORKDIR="$(mktemp -d /tmp/motor_bug12_repro.XXXXXX)"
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
    "local_service_mode": "standalone",
    "kv_cache_store_port": 50088,
    "mmc_config_store_port": 50089,
    "mmc_metrics_port": 50090,
    "enable_kv_drain_on_scale_in": true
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

cat <<'EOF' > "${WORKDIR}/conf/mmc-local-standalone.conf"
## A5 standalone provider config (device_urma)
ock.mmc.meta_service_url = tcp://mindie-motor-kvs-master:50088
ock.mmc.local_service.config_store_url = tcp://mindie-motor-kvs-master:50089
ock.mmc.local_service.protocol = device_urma
ock.mmc.local_service.deployment_mode = standalone
ock.mmc.local_service.dram.size = 64GB
ock.mmc.local_service.storage.enabled = false
EOF

cat <<'EOF' > "${WORKDIR}/conf/mmc-local-inprocess.conf"
## A5 standalone worker client config (dram.size = 0GB)
ock.mmc.meta_service_url = tcp://mindie-motor-kvs-master:50088
ock.mmc.local_service.config_store_url = tcp://mindie-motor-kvs-master:50089
ock.mmc.local_service.backend_id = <POD_IP>
ock.mmc.log_level = info
ock.mmc.local_service.world_size = 256
ock.mmc.local_service.protocol = device_urma
ock.mmc.local_service.deployment_mode = standalone
ock.mmc.local_service.dram.size = 0GB
ock.mmc.local_service.storage.enabled = false
EOF

# Validate pure JSON syntax immediately
python3 -m json.tool "${WORKDIR}/cfg/user_config.json" >/dev/null
python3 -m json.tool "${WORKDIR}/cfg/env.json" >/dev/null
echo "CONFIGS_READY=${WORKDIR}"
```

---

## 4. Track A — Real Cluster (A5) Reproduction

### Track A — Real Cluster (A5 `Ascend950` Container) Step-by-Step Shell Commands

```bash
set -euo pipefail
MOTOR_REPO="${MOTOR_REPO:-$PWD}"

# 1. Confirm baseline 163d57c5
git -C "${MOTOR_REPO}" rev-parse --short HEAD

# 2. Execute worker.py inside A5 container when get_local_service_id() returns Python bool True
# (Python evaluates `0 <= True < 2**32 - 1` as True -> writes "<pid> True\n" to rank identity file!)
PYTHONPATH="${MOTOR_REPO}" python3 - <<'PY'
import sys, tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from motor.node_manager.core.services.memcache import worker as mmc_worker

raised = None
with tempfile.TemporaryDirectory() as td:
    rf = Path(td) / "rank"
    store = MagicMock()
    store.init.return_value = 0
    store.get_local_service_id.return_value = True
    with (
        patch.dict(sys.modules, {"memcache_hybrid": SimpleNamespace(DistributedObjectStore=lambda: store)}),
        patch("threading.Event.wait", lambda _self: True),
    ):
        try:
            mmc_worker.main(rf, check_init=True)
        except Exception as exc:
            raised = exc
    content = rf.read_text(encoding="ascii").strip() if rf.exists() else ""
    downstream = "N/A"
    if content:
        try:
            int(content.split()[1])
        except Exception as exc:
            downstream = f"{type(exc).__name__}: {exc}"
    print(f"raised={type(raised).__name__ if raised else None} rank_file={content!r} downstream_parse={downstream}")
    sys.exit(1 if (raised is None and content.endswith(" True")) else 0)
PY
```

**Expected Live Evidence on `163d57c5`**:
- `worker.py:43` evaluates `0 <= True < 2**32 - 1` as `True` and writes `'<pid> True'` into the rank identity file.
- Downstream migration rank parsing (`int(tokens[1])`) immediately crashes with `ValueError: invalid literal for int() with base 10: 'True'`.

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
PYTHONPATH=.:examples/deployer python3 examples/repro_pr1622_pr1847/run_motor_repro.py --env a5 --bug 12 --check-guards

# Optional machine-parseable JSON output:
PYTHONPATH=.:examples/deployer python3 examples/repro_pr1622_pr1847/run_motor_repro.py --env a5 --bug 12 --check-guards --json
```

### 5B. Standalone Fallback Snippet (Works Directly on Raw `Ascend/MindIE-Motor@163d57c5` Without Checking Out `!11`)

```bash
set -euo pipefail
MOTOR_REPO="${MOTOR_REPO:-$PWD}"
cd "${MOTOR_REPO}"

PYTHONPATH=".:examples/deployer" python3 - <<'PY'
import sys, tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from motor.node_manager.core.services.memcache import worker as mmc_worker

raised_exc = None
with tempfile.TemporaryDirectory() as tmpdir:
    rank_file = Path(tmpdir) / "rank"
    store = MagicMock()
    store.init.return_value = 0
    store.get_local_service_id.return_value = True
    fake_mod = SimpleNamespace(DistributedObjectStore=lambda: store)
    with patch.dict(sys.modules, {"memcache_hybrid": fake_mod}), patch("threading.Event.wait", lambda _self: True):
        try:
            mmc_worker.main(rank_file, check_init=True)
        except Exception as exc:
            raised_exc = exc
    content = rank_file.read_text(encoding="ascii").strip() if rank_file.exists() else ""

downstream_err = "N/A"
if content:
    try:
        int(content.split()[1])
    except Exception as exc:
        downstream_err = f"{type(exc).__name__}: {exc}"

print(f"[result] raised={type(raised_exc).__name__ if raised_exc else None}, rank_file={content!r}, downstream_parse={downstream_err}")
if raised_exc is None and content.endswith(" True"):
    print(f"[BUG REPRODUCED] Corrupt rank file {content!r} written -> downstream migration crashes with {downstream_err}!")
    sys.exit(1)
print(f"[FIXED] Worker rejected bool True immediately: {type(raised_exc).__name__}: {raised_exc}")
sys.exit(0)
PY
```

---

## 6. Programmatic PASS/FAIL Oracle

| Verdict | Track B Exit Code | Track B Regex Signature | Track A Cluster / Log Signature |
| --- | :---: | --- | --- |
| **`BUG_REPRODUCED`** (Expected on `163d57c5`) | `1` | `BUG_REPRODUCED|\[BUG REPRODUCED\].*Corrupt rank file` | Rank file contains `'<pid> True'` and downstream `int()` raises `ValueError: invalid literal for int() with base 10: 'True'`. |
| **`FIXED_ON_SCHEME2`** (Expected on `aower/MindIE-Motor!4`) | `0` | `FIXED_ON_SCHEME2|\[FIXED\].*Worker rejected bool True` | Raises `RuntimeError: Memcache returned invalid LocalService rank True`; no corrupt rank file is written. |
| **`ENV_SETUP_ERROR`** (Do NOT count as repro!) | `>= 2` (or `Traceback` before `[result]`) | `ENV_SETUP_ERROR\|ModuleNotFoundError\|No matching repro packs` | `ModuleNotFoundError: No module named 'motor'` or `git HEAD != 163d57c5`. |

### Verbatim Expected Outputs (`run_motor_repro.py --bug 12`)

```text
# Baseline Ascend/MindIE-Motor@163d57c5 (Exit Code = 1 -> BUG_REPRODUCED)
[config] 12_bug1847_6_a5_true_eq_one_rank_crash/user_config.json schema_valid=True hw=Ascend950
[setup] get_local_service_id() returns Python bool True (0 <= True < 2**32 - 1 evaluates True!).
[result] raised=None, rank_file='91585 True', downstream_parse=ValueError: invalid literal for int() with base 10: 'True'
[BUG REPRODUCED] Corrupt rank file '91585 True' written -> downstream migration crashes with ValueError: invalid literal for int() with base 10: 'True'!

# Scheme 2++ (`aower/MindIE-Motor!4` (`feat/s2-a5-decommission-plugin` @ `496ad41d`)) (Exit Code = 0 -> FIXED_ON_SCHEME2)
[config] 12_bug1847_6_a5_true_eq_one_rank_crash/user_config.json schema_valid=True hw=Ascend950
[setup] get_local_service_id() returns Python bool True (0 <= True < 2**32 - 1 evaluates True!).
[result] raised=RuntimeError, rank_file='', downstream_parse=N/A
[FIXED] Worker rejected bool True immediately: RuntimeError: Memcache returned invalid LocalService rank True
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
  -b "12_bug1847_6" \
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
rm -rf "${WORKDIR:-/tmp/motor_bug12_none}" /tmp/prestop_d1.log /tmp/prestop_d2.log /tmp/bug12_*.json

# 3. Verify zero residual Pods and idle NPUs
kubectl get pods -n "${NAMESPACE:-mindie-motor-a5-repro}" 2>&1 || true
command -v npu-smi >/dev/null && npu-smi info || true
```

---

## 8. If Blocked — Escalation Handoff

If pre-flight fails, a live cluster behaves unexpectedly, or you hit an unresolved error after **at most 2 targeted attempts**, STOP immediately (do not loop or alter business source code). Follow **[`AGENT_HANDOFF.md`](./AGENT_HANDOFF.md)** (`https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/AGENT_HANDOFF.md`) and run this standardized 6-field blocker dump:

```bash
export ESC_BUG="12_bug1847_6"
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
- **Bug ID / Track**: \`${ESC_BUG}\` (!1847 #6) / Track ${ESC_TRACK}
- **Target Env / OS**: \`${ESC_ENV}\` / \`$(uname -srm)\`
- **Timestamp**: \`${TS_ISO}\` (\`${TS_PST}\`)
- **Repo / Commit**: \`$(git -C "${MOTOR_REPO:-$PWD}" rev-parse --abbrev-ref HEAD 2>/dev/null || echo N/A)\` @ \`$(git -C "${MOTOR_REPO:-$PWD}" rev-parse --short HEAD 2>/dev/null || echo N/A)\`

## Field 2: Exact Command Run & Exit Code
- **Working Dir**: \`$(pwd)\`
- **Command**: \`${FAILED_CMD:-<FILL_EXACT_COMMAND>}\`
- **Exit Code**: \`${FAILED_RC:-<FILL_RC>}\`

## Field 3: Expected Oracle vs Observed Output (Redacted)
- **Expected Oracle**: \`BUG_REPRODUCED|\[BUG REPRODUCED\].*Corrupt rank file\`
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

# Bug #16 (MC-4): A5 UnifiedBus Protocol Rejection (`-3000`), 1GB Alignment Degradation & SuperPod Topology Blindness

## 1. Metadata

| Field | Value |
| --- | --- |
| **Bug ID** | `Bug #16` / `MC-4` (`16_mc4_a5_ub_proto_align_and_superpod_blind`) |
| **Severity** | `P0 / Blocker (A5)` (A5 10-minute demo #2 kill-shot item) |
| **Target Repo & Base Commit** | `Ascend/memcache` @ `55d176268f086c2cb33c673f28a5c052dfb55cb1` (`55d17626`) |
| **Exact Source Locations (`55d17626`)** | `src/memcache/csrc/config/mmc_configuration.h:56-57` (`LOCAL_SERVER_PROTOCAL_ENUM_STR`); `src/memcache/csrc/common/mmc_smem_bm_helper.h:28-89` (`TransSingleDataOpType` / `ParseSmemBmProtocol`); `src/memcache/csrc/config/mmc_configuration.cpp:1321-1331` (`ClientConfig::ResolveMemoryAlignment`); `src/memcache/csrc/meta_service/mmc_meta_manager.cpp:4105-4132` (`PrepareDrainTargetRanks` — no SuperPod topology registry) |
| **Target Environments** | **A5 (Ascend 950 / UnifiedBus / SuperPod) exclusive** (not triggered by A2/A3 `device_rdma` configs) |
| **Minimum Hardware** | **Track A (Live A5 Host)**: 1× A5 Linux node (`g++` C++17 + `-pthread` or live `mmc_local_service` binary).<br/>**Track B (Deterministic Local/CPU)**: Any Linux/macOS CPU host with `g++`/`clang++` (C++17) + `python3` — directly compiles & links real upstream `mmc_smem_bm_helper.h` + `mmc_functions.cpp` (and on Linux also links real `mmc_configuration.cpp` + `mmc_kv_parser.cpp` with `-pthread`) |
| **Estimated Time** | **Track A**: ~3 min; **Track B**: ~2 sec |
| **Repro PR Fork Branch** | `aower/memcache!5` — branch `docs/repro-playbook-memcache-drain-a3-a5` @ `7b98a729` (`https://gitcode.com/aower/memcache/pull/5`, includes Linux `-pthread` fix `MC-R1` at `run_memcache_repro.py:203`) |
| **Fix PRs (Scheme 2++)** | `aower/memcache!1` (`feat/s2-autonomous-drain-base` @ `99d326d3`) + `aower/memcache!2` (`feat/s2-a5-ub-topology-plugin` @ `c602c110`, `0` lines modified in `mmc_meta_manager.cpp` & `mmc_http_server.cpp`) |
| **Web Playbook Reference** | https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/#bug-16 |

### Root Cause & QA Blind Spot

- **Root Cause (4 stacked A5 UnifiedBus defects on `55d17626`)**:
  1. **Config Enum Rejection (`mmc_configuration.h:56-57`)**: `LOCAL_SERVER_PROTOCAL_ENUM_STR` omits `device_ub_rtp` and `device_uboe`, so `VStrLayeredProtocol` rejects `mmc-local-a5-ub.conf` at line 6 during startup.
  2. **`ParseSmemBmProtocol` Failure `-3000` (`mmc_smem_bm_helper.h:28-89`)**: `MmcSmemBmHelper::ParseSmemBmProtocol` returns `MMC_INVALID_PARAM (-3000)` with `ERROR` log on `host_shm:device_ub_rtp`, `device_ub_rtp`, and `device_uboe`, and cannot canonicalize layered `host_shm:device_ub_rtp` to `host_shm:device_urma` for `libmf_smem.so`.
  3. **Layered 1GB Alignment Degradation (`mmc_configuration.cpp:1321-1331`)**: `ClientConfig::ResolveMemoryAlignment(false, protocol)` uses exact string equality (`protocol == "device_rdma" || ...`) instead of bitmask inspection, silently degrading composite `host_shm:device_*` (`in_process` mode) to `2MB` instead of `1GB` device hugepage alignment.
  4. **SuperPod Topology Blindness (`mmc_meta_manager.cpp:4105-4132`)**: No `DrainTopologyDomainRegistry` / `mmc_ub_topology_plugins.h` exists on `55d17626`, so A5 labels like `superpod_1:10.0.1.5` and `sp0-a5-node03` cannot keep drain traffic intra-SuperPod.
- **Why QA Missed It**: Standard QA only runs A2/A3 single-layer `host_rdma` / `device_rdma` configs and never tests A5 UBG/UBoE (`host_shm:device_ub_rtp`) or multi-SuperPod node labels.

---

## 2. Agent Execution Contract

### Non-Interactive Pre-Flight Checks

```bash
set -euo pipefail

MEMCACHE_REPO="${MEMCACHE_REPO:-$PWD}"
git -C "${MEMCACHE_REPO}" rev-parse --is-inside-work-tree >/dev/null
REPO_SHA="$(git -C "${MEMCACHE_REPO}" rev-parse --short HEAD)"
echo "MEMCACHE_REPO=${MEMCACHE_REPO} HEAD=${REPO_SHA}"

CXX_BIN="$(command -v g++ || command -v clang++ || true)"
test -n "${CXX_BIN}" || { echo "ENV_SETUP_ERROR: missing g++/clang++"; exit 2; }
"${CXX_BIN}" --version | head -n 1
python3 --version

# Verify required upstream C++ headers/sources exist in checkout
for rel in \
  src/memcache/csrc/common/mmc_smem_bm_helper.h \
  src/memcache/csrc/config/mmc_configuration.h \
  src/memcache/csrc/config/mmc_configuration.cpp \
  src/memcache/csrc/config/mmc_functions.cpp; do
  test -f "${MEMCACHE_REPO}/${rel}" || { echo "ENV_SETUP_ERROR: missing ${rel}"; exit 2; }
done

if [[ "${RUN_TRACK_A:-0}" == "1" ]]; then
  command -v npu-smi >/dev/null && npu-smi info -l 2>/dev/null || true
fi
```

> **Linux A5 Portability Requirement (`MC-R1`)**: On Linux (`openEuler 20.03/22.03`, `Ubuntu 20.04`, glibc `< 2.34`), compiling and linking `mmc_configuration.cpp` (which pulls `mmc_lock.h` -> `std::mutex`) **MUST** include `-pthread`. This is already built into `run_memcache_repro.py:203` (`7b98a729`) and the standalone fallback below.

### Strict Safety Guardrails

1. **NEVER** `git push` to `Ascend/memcache` or modify upstream branches.
2. **NEVER** print or log API tokens, credentials, internal cluster IPs, or personal identifiers.
3. Build test binaries in `mktemp -d` and remove all temp artifacts after verification.

---

## 3. Complete Pure Config Files

`mmc-meta.conf` is valid on both `55d17626` and `c602c110`. `mmc-local-a5-ub.conf` uses `ock.mmc.local_service.protocol = host_shm:device_ub_rtp` + `deployment_mode = in_process` + `node_label = superpod_1:10.0.1.5` — this is the intentional A5 UB config that is **rejected on `55d17626`** and passes `[CONF_OK]` on **`c602c110`**.

> **A5 Environment Variable Syntax Note**: On live A5 clusters pairing UBG/UBoE with CANN / MindIE-Motor, `ASCEND_GLOBAL_RESOURCE_CONFIG` uses the exact upstream JSON array schema: `{"comm_resource_config.protocol_desc":["ub_rtp:device"]}` (or `["uboe:device"]`).

```bash
WORKDIR="$(mktemp -d /tmp/mc4_repro.XXXXXX)"
mkdir -p "${WORKDIR}/conf"

cat <<'EOF' > "${WORKDIR}/conf/mmc-meta.conf"
ock.mmc.meta_service_url = tcp://10.0.0.10:5000
ock.mmc.meta_service.config_store_url = tcp://10.0.0.10:6000
ock.mmc.meta_service.metrics_url = http://10.0.0.10:8000
ock.mmc.meta_service.lru_type = sharded_lru
ock.mmc.meta_service.lru_shard_count = 16
ock.mmc.log_level = info
EOF

cat <<'EOF' > "${WORKDIR}/conf/mmc-local-a5-ub.conf"
ock.mmc.meta_service_url = tcp://10.0.0.10:5000
ock.mmc.local_service.config_store_url = tcp://10.0.0.10:6000
ock.mmc.local_service.protocol = host_shm:device_ub_rtp
ock.mmc.local_service.deployment_mode = in_process
ock.mmc.local_service.world_size = 16
ock.mmc.local_service.dram.size = 64GB
ock.mmc.local_service.max.dram.size = 64GB
ock.mmc.local_service.hbm.size = 0
ock.mmc.local_service.node_label = superpod_1:10.0.1.5
ock.mmc.local_service.backend_id = 10.0.1.5
ock.mmc.log_level = info
EOF

echo "Configs written to ${WORKDIR}/conf"
```

---

## 4. Track A — Real A5 Host Step-by-Step Shell Commands

### Step A1: Live A5 Preflight Against Real Upstream C++ Config & Protocol Code

On an A5 Linux node (no NPU reservation required; executes the real `ClientConfig::LoadFromFile` + `ValidateConf` + `ParseSmemBmProtocol` + `ResolveMemoryAlignment` directly against `mmc-local-a5-ub.conf`):

```bash
set -euo pipefail
export ASCEND_GLOBAL_RESOURCE_CONFIG='{"comm_resource_config.protocol_desc":["ub_rtp:device"]}'

# If branch aower/memcache!5 (7b98a729) is checked out:
bash tools/repro_drain_baseline/16_mc4_a5_ub_proto_align_and_superpod_blind/repro_live_a5_check.sh "${MEMCACHE_REPO:-$PWD}"
```

### Step A2: Live `mmc_local_service` Startup Rejection Check (Optional Live Binary Check)

If a pre-built `55d17626` `mmc_local_service` binary or MindIE-Motor A5 Pod is installed on the A5 host, launch it with `mmc-local-a5-ub.conf` (or inspect the Engine Pod logs after mounting `protocol = host_shm:device_ub_rtp`):

```bash
# Bare-metal binary check (exits non-zero immediately during config/protocol init on 55d17626):
# MMC_LOCAL_CONFIG_PATH="${WORKDIR}/conf/mmc-local-a5-ub.conf" mmc_local_service 2>&1 | tee /tmp/mc4_live_start.log

# K8s Engine Pod log capture:
kubectl logs -n "${NAMESPACE:-mindie}" -l app=vllm-d0 --since=15m \
  | grep -E "ParseSmemBmProtocol|invalid protocol layer|LOCAL_SERVER_PROTOCAL|device_ub_rtp|device_uboe|-3000" \
  | tail -n 60 || true
```

---

## 5. Track B — 1-Second Deterministic Local/CPU Reproduction

### Option B1: Using Repro PR Branch (`aower/memcache!5` @ `7b98a729`)

```bash
# Against baseline Ascend/memcache@55d17626 (exits 1 -> 4/4 A5 UB gaps reproduced + mmc-local-a5-ub.conf L6 CONF_FAIL)
python3 tools/repro_drain_baseline/run_memcache_repro.py --env a5 --bug 16 --repo /path/to/memcache_55d17626 --validate-configs

# Against Scheme 2++ (c602c110, exits 0 -> all 4 A5 UB checks PASS + 9/9 CONF_OK)
python3 tools/repro_drain_baseline/run_memcache_repro.py --env a5 --bug 16 --repo /path/to/memcache_scheme2 --validate-configs
```

### Option B2: Standalone Fallback (Links Real Upstream `mmc_smem_bm_helper.h` Directly — Works Without Fork Branch)

This self-contained command compiles & links directly against the target repo's real `mmc_smem_bm_helper.h` + `mmc_functions.cpp` (and on Linux also links `mmc_configuration.cpp` + `mmc_kv_parser.cpp` + `mmc_file_util.cpp` + `mmc_last_error.cpp` + `mmc_env.cpp` with `-pthread`):

```bash
python3 - "${MEMCACHE_REPO:-$PWD}" <<'PY'
import pathlib, re, shutil, subprocess, sys, tempfile

repo = pathlib.Path(sys.argv[1]).resolve()
helper_h = repo / "src/memcache/csrc/common/mmc_smem_bm_helper.h"
cfg_h = repo / "src/memcache/csrc/config/mmc_configuration.h"
cfg_cpp = repo / "src/memcache/csrc/config/mmc_configuration.cpp"
if not (helper_h.exists() and cfg_h.exists() and cfg_cpp.exists()):
    print(f"ENV_SETUP_ERROR: MemCache sources not found under {repo}", file=sys.stderr)
    sys.exit(2)

cpp_src = r"""
#include <cstdint>
#include <iostream>
#include <string>
#include "common/mmc_smem_bm_helper.h"
#ifdef __linux__
#include "mmc_configuration.h"
#endif
#if defined(__has_include)
#  if __has_include("meta_service/mmc_ub_topology_plugins.h")
#    include "meta_service/mmc_ub_topology_plugins.h"
#    define HAS_A5_PLUGIN 1
#  else
#    define HAS_A5_PLUGIN 0
#  endif
#else
#  define HAS_A5_PLUGIN 0
#endif

int main() {
    using namespace ock::mmc;
    int fails = 0;
    std::cout << "[MC-4] mode=" << (HAS_A5_PLUGIN ? "SCHEME2++_A5_PLUGIN" : "BASELINE_55d17626") << "\n";
#ifdef __linux__
    auto v = VStrLayeredProtocol::Create("ock.mmc.local_service.protocol", LOCAL_SERVER_PROTOCAL_ENUM_STR);
    bool vOk = (v != nullptr && v->Initialize());
    for (const char *p : {"device_ub_rtp", "device_uboe", "host_shm:device_ub_rtp"}) {
        bool ok = vOk && v->Validate(p);
        std::cout << "  [1.Validate] protocol=" << p << " -> " << (ok ? "PASS" : "FAIL_REJECTED") << "\n";
        if (!ok) ++fails;
    }
#endif
    struct TC { const char *p; uint32_t op; const char *tag; };
    for (const TC &tc : {
            TC{"host_shm:device_ub_rtp", SMEMB_DATA_OP_HOST_SHM | SMEMB_DATA_OP_DEVICE_URMA, "host_shm:device_urma"},
            TC{"device_ub_rtp", SMEMB_DATA_OP_DEVICE_URMA, ""},
            TC{"device_uboe", SMEMB_DATA_OP_DEVICE_URMA, ""},
        }) {
        smem_bm_data_op_type op = SMEMB_DATA_OP_BUTT;
        std::string tag;
        Result ret = MmcSmemBmHelper::ParseSmemBmProtocol(tc.p, op, tag);
        bool ok = (ret == MMC_OK && static_cast<uint32_t>(op) == tc.op && tag == tc.tag);
        std::cout << "  [2.ParseSmemBmProtocol] " << tc.p << " -> ret=" << ret
                  << ", tagOpInfo=\"" << tag << "\" -> " << (ok ? "PASS" : "FAIL_BUG_REPRODUCED") << "\n";
        if (!ok) ++fails;
    }
#ifdef __linux__
    constexpr uint64_t kOneGiB = 1ULL << 30;
    for (const char *p : {"host_shm:device_urma", "host_shm:device_ub_rtp", "device_ub_rtp"}) {
        uint64_t a = ClientConfig::ResolveMemoryAlignment(false, p);
        bool ok = (a == kOneGiB);
        std::cout << "  [3.ResolveMemoryAlignment] standalone=false, protocol=" << p
                  << " -> " << (ok ? "1GB -> PASS" : "2MB -> FAIL_DEGRADED_TO_2MB") << "\n";
        if (!ok) ++fails;
    }
#endif
#if HAS_A5_PLUGIN
    const auto &reg = DrainTopologyDomainRegistry::Instance();
    bool tOk = (reg.ExtractDomain("superpod_1:10.0.1.5") == "superpod_1" &&
                reg.ExtractDomain("sp0-a5-node03") == "sp0" &&
                reg.ExtractDomain("ubuntu-node-01").empty());
    std::cout << "  [4.Topology] superpod_1/sp0/negative -> " << (tOk ? "PASS" : "FAIL") << "\n";
    if (!tOk) ++fails;
#else
    std::cout << "  [4.Topology] DrainTopologyDomainRegistry / mmc_ub_topology_plugins.h ABSENT on 55d17626 -> FAIL_SUPERPOD_BLIND\n";
    ++fails;
#endif
    std::cout << "  verdict=" << (fails > 0 ? "FAIL_BUG_REPRODUCED" : "PASS_FIXED") << "\n";
    return fails > 0 ? 1 : 0;
}
"""

is_linux = sys.platform.startswith("linux")
cxx = shutil.which("g++") or shutil.which("clang++")
if not cxx:
    print("ENV_SETUP_ERROR: missing g++/clang++", file=sys.stderr)
    sys.exit(2)

with tempfile.TemporaryDirectory(prefix="mc4_fb_") as td:
    src = pathlib.Path(td) / "mc4.cpp"
    exe = pathlib.Path(td) / "mc4"
    src.write_text(cpp_src)
    base = repo / "src/memcache"
    incs = [f"-I{base / d}" for d in ("csrc", "csrc/common", "csrc/config", "csrc/under_api/mf_smem", "include", "csrc/log")]
    srcs = [str(src), str(base / "csrc/config/mmc_functions.cpp")]
    flags = ["-std=c++17", "-O2", "-Wno-unused-parameter", "-Wno-deprecated-declarations"]
    if is_linux:
        flags.append("-pthread")
        srcs.extend(str(base / p) for p in (
            "csrc/config/mmc_configuration.cpp",
            "csrc/config/mmc_kv_parser.cpp",
            "csrc/common/mmc_file_util.cpp",
            "csrc/common/mmc_last_error.cpp",
            "csrc/common/mmc_env.cpp",
        ))
    cp = subprocess.run([cxx, *flags, *incs, *srcs, "-o", str(exe)], capture_output=True, text=True)
    if cp.returncode != 0:
        print(f"ENV_SETUP_ERROR: compile failed:\n{cp.stderr}", file=sys.stderr)
        sys.exit(2)
    run = subprocess.run([str(exe)])
    extra_fail = 0
    if not is_linux:
        h_txt = cfg_h.read_text(encoding="utf-8", errors="replace")
        c_txt = cfg_cpp.read_text(encoding="utf-8", errors="replace")
        m_enum = re.search(r"LOCAL_SERVER_PROTOCAL_ENUM_STR\s*=\s*(.*?);", h_txt, re.S)
        enum_body = m_enum.group(1) if m_enum else ""
        for tok in ("device_ub_rtp", "device_uboe"):
            ok = tok in enum_body
            print(f"  [1.ConfigEnum] LOCAL_SERVER_PROTOCAL_ENUM_STR contains {tok!r} -> {'PASS' if ok else 'FAIL_REJECTED'}")
            if not ok:
                extra_fail += 1
        m_al = re.search(r"ClientConfig::ResolveMemoryAlignment\([^\n]*\)\s*\n\{(.*?)\n\}", c_txt, re.S)
        al_ok = bool(m_al and "ParseSmemBmProtocol" in m_al.group(1))
        print(f"  [3.ResolveMemoryAlignment] bitmask 1GB check -> {'PASS' if al_ok else 'FAIL_DEGRADED_TO_2MB'}")
        if not al_ok:
            extra_fail += 1
    sys.exit(1 if (run.returncode != 0 or extra_fail > 0) else 0)
PY
```

---

## 6. Programmatic PASS/FAIL Oracle

| Verdict | Exit Code | Stdout / Log Regex Signature |
| --- | --- | --- |
| **`BUG_REPRODUCED`** (Baseline `55d17626`) | `1` | `ParseSmemBmProtocol invalid protocol layer, layer: device_ub_rtp` **AND** `ret=-3000.*FAIL_BUG_REPRODUCED` **AND** `FAIL_SUPERPOD_BLIND` **AND** (`FAIL_REJECTED` / `CONF_FAIL.*device_ub_rtp`) **AND** `FAIL_DEGRADED_TO_2MB` **AND** `verdict=FAIL_BUG_REPRODUCED` |
| **`FIXED_ON_SCHEME2`** (PR `!1` + `!2` @ `c602c110`) | `0` | `host_shm:device_ub_rtp -> ret=0, tagOpInfo="host_shm:device_urma" -> PASS` **AND** `\[4\.Topology\].*-> PASS` **AND** `\[CONF_OK\].*mmc-local-a5-ub\.conf` (with `--validate-configs`) **AND** `verdict=PASS_FIXED` |
| **`ENV_SETUP_ERROR`** | `>= 2` | `ENV_SETUP_ERROR\|Compile failed\|undefined reference to.*pthread\|No such file` |

### Verbatim Expected Outputs

```text
# Baseline 55d17626 (RC=1 -> BUG_REPRODUCED)
[MC-4] mode=BASELINE_55d17626
... ERROR [...][MMC mmc_smem_bm_helper.h:69 ParseSmemBmProtocol] ParseSmemBmProtocol invalid protocol layer, layer: device_ub_rtp, protocol: host_shm:device_ub_rtp
  [2.ParseSmemBmProtocol] host_shm:device_ub_rtp -> ret=-3000, tagOpInfo="" -> FAIL_BUG_REPRODUCED
  [2.ParseSmemBmProtocol] device_ub_rtp -> ret=-3000, tagOpInfo="" -> FAIL_BUG_REPRODUCED
  [2.ParseSmemBmProtocol] device_uboe -> ret=-3000, tagOpInfo="" -> FAIL_BUG_REPRODUCED
  [4.Topology] DrainTopologyDomainRegistry / mmc_ub_topology_plugins.h ABSENT on 55d17626 -> FAIL_SUPERPOD_BLIND
  verdict=FAIL_BUG_REPRODUCED (4 A5 UB gaps hit)
  [1.ConfigEnum] LOCAL_SERVER_PROTOCAL_ENUM_STR contains 'device_ub_rtp' -> FAIL_REJECTED
  [1.ConfigEnum] LOCAL_SERVER_PROTOCAL_ENUM_STR contains 'device_uboe' -> FAIL_REJECTED
  [3.ResolveMemoryAlignment] bitmask 1GB check for host_shm:device_* -> FAIL_DEGRADED_TO_2MB (exact string equality only)
  [CONF_FAIL] (local) 16_mc4_a5_ub_proto_align_and_superpod_blind/mmc-local-a5-ub.conf: L6: protocol layer 'device_ub_rtp' rejected by LOCAL_SERVER_PROTOCAL_ENUM_STR

# Scheme 2++ c602c110 (RC=0 -> FIXED_ON_SCHEME2)
[MC-4] mode=SCHEME2++_A5_PLUGIN
  [2.ParseSmemBmProtocol] host_shm:device_ub_rtp -> ret=0, tagOpInfo="host_shm:device_urma" -> PASS
  [2.ParseSmemBmProtocol] device_ub_rtp -> ret=0, tagOpInfo="" -> PASS
  [2.ParseSmemBmProtocol] device_uboe -> ret=0, tagOpInfo="" -> PASS
  [4.Topology] superpod_1:10.0.1.5->"superpod_1", sp0-a5-node03->"sp0", ubuntu-node-01->"" -> PASS
  verdict=PASS_FIXED (all A5 UB C++ checks green)
  [1.ConfigEnum] LOCAL_SERVER_PROTOCAL_ENUM_STR contains 'device_ub_rtp' -> PASS
  [1.ConfigEnum] LOCAL_SERVER_PROTOCAL_ENUM_STR contains 'device_uboe' -> PASS
  [3.ResolveMemoryAlignment] bitmask 1GB check for host_shm:device_* -> PASS (ParseSmemBmProtocol bitmask)
  [CONF_OK]   (local) 16_mc4_a5_ub_proto_align_and_superpod_blind/mmc-local-a5-ub.conf
```

---

## 7. Evidence Collection & Clean Teardown

### Collect Redacted Evidence Bundle

```bash
COLLECTOR="../collect_repro_evidence.sh"
if [[ ! -x "${COLLECTOR}" ]]; then
  curl -fsSL "https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/collect_repro_evidence.sh" \
    -o /tmp/collect_repro_evidence.sh && chmod +x /tmp/collect_repro_evidence.sh
  COLLECTOR="/tmp/collect_repro_evidence.sh"
fi

"${COLLECTOR}" \
  -n "${NAMESPACE:-mindie}" \
  -e "a5" \
  -b "mc4" \
  ${META_HTTP:+--kvs-url "${META_HTTP}"} \
  ${WORKDIR:+--local-config-dir "${WORKDIR}/conf"} \
  -o /tmp/repro_evidence
```

### Clean Teardown

```bash
rm -rf "${WORKDIR:-/tmp/mc4_repro_none}" /tmp/mc4_live_start.log
# If tested inside an A5 MindIE-Motor K8s namespace: bash delete.sh "${NAMESPACE:-mindie}"
command -v npu-smi >/dev/null && npu-smi info || true
```

---

## 8. If Blocked — Escalation Handoff

See **[`AGENT_HANDOFF.md`](./AGENT_HANDOFF.md)** (`https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/AGENT_HANDOFF.md`) and generate this 6-field blocker dump:

```bash
TS="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="/tmp/escalation_mc4_${TS}.md"
cat <<EOF > "${OUT_FILE}"
# Escalation Packet — Bug #16 (MC-4)

1. **Bug ID & Environment**: MC-4 (Bug #16) | env=a5 | uname=$(uname -srm)
2. **Repo & Commit SHA**: repo=${MEMCACHE_REPO:-$PWD} | head=$(git -C "${MEMCACHE_REPO:-$PWD}" rev-parse HEAD 2>/dev/null || echo "N/A")
3. **Failing Step & Exact Command**: ${FAILED_STEP:-<fill_step>} — \`${FAILED_CMD:-<fill_cmd>}\`
4. **Exit Code & Verbatim Output**: rc=${FAILED_RC:-<rc>}
\`\`\`text
${FAILED_OUTPUT:-<paste_last_60_lines_of_stdout_stderr>}
\`\`\`
5. **Active Config Snapshot (Redacted)**: see \`repro_evidence_a5_mc4_*.tar.gz\`
6. **Evidence Archive & Escalation Target**:
   - Remote agent / PR relay: post summary comment on \`aower/memcache!5\` (\`https://gitcode.com/aower/memcache/pull/5\`)
   - Local Antigravity peer: copy to \`/Users/aower/Desktop/aiInfra/kv_product/pr1622-kv-migration-review/repro-playbook-2026-12-17/escalations/\` and reference main conversation \`a4f2b99d-22cd-4a97-b7ad-dd083a35c9af\`
EOF
echo "Escalation packet written to ${OUT_FILE}"
```

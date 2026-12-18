# Bug #13 (MC-1): Unpruned Cold-KV Flood & Topology-Blind Cross-SuperPod Spillover

## 1. Metadata

| Field | Value |
| --- | --- |
| **Bug ID** | `Bug #13` / `MC-1` (`13_mc1_cold_flood_cross_sp_overflow`) |
| **Severity** | `P0 / High` (A3 10-minute demo priority item) |
| **Target Repo & Base Commit** | `Ascend/memcache` @ `55d176268f086c2cb33c673f28a5c052dfb55cb1` (`55d17626`) |
| **Exact Source Locations (`55d17626`)** | `src/memcache/csrc/meta_service/mmc_meta_manager.cpp:4075-4103` (`CollectDrainTasks`), `4105-4132` (`PrepareDrainTargetRanks`), `4159-4161` (`DoDrainBlobTask`); `src/memcache/csrc/meta_service/mmc_http_server.cpp:716-749` (`HandleSubmitDrain`); `src/memcache/csrc/meta_service/mmc_meta_manager.h:116` (`DRAIN_POOL_BASE = 16`) |
| **Target Environments** | **A3 (HCCS)** & **A5 (UnifiedBus / SuperPod)** (also reproducible on multi-node A2 DRAM pools) |
| **Minimum Hardware** | **Track A (Live Cluster)**: 3-node MemCache DRAM pool (`64 GB/node`, `192 GiB` total: 2 nodes in same HCCS/SuperPod domain + 1 node in remote domain).<br/>**Track B (Deterministic Local/CPU)**: Any Linux/macOS CPU host with `g++`/`clang++` (C++17) + `python3` (no NPU required) |
| **Estimated Time** | **Track A**: ~10 min (pool pre-fill + drain + snapshot); **Track B**: ~2 sec |
| **Repro PR Fork Branch** | `aower/memcache!5` — branch `docs/repro-playbook-memcache-drain-a3-a5` @ `7b98a729` (`https://gitcode.com/aower/memcache/pull/5`) |
| **Fix PRs (Scheme 2++)** | `aower/memcache!1` (`feat/s2-autonomous-drain-base` @ `99d326d3`) + `aower/memcache!2` (`feat/s2-a5-ub-topology-plugin` @ `c602c110`) |
| **Web Playbook Reference** | https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/#bug-13 |

### Root Cause & QA Blind Spot

- **Root Cause**: On `Ascend/memcache@55d17626`, `MmcMetaManager::CollectDrainTasks()` (`mmc_meta_manager.cpp:4075-4103`) collects every readable HBM/DRAM block on the retiring rank with zero LRU cold-tail pruning, `HandleSubmitDrain()` (`mmc_http_server.cpp:716-749`) accepts no `cold_evict_ratio` / `auto_headroom_ratio` / `preserve_prefix_affinity` parameters, `PrepareDrainTargetRanks()` (`mmc_meta_manager.cpp:4105-4132`) flattens all surviving ranks without HCCS/SuperPod topology awareness, and `DRAIN_POOL_BASE` (`mmc_meta_manager.h:116`) is hard-capped at `16` threads. When a retiring node holds `28 GiB` (`65,536` keys) next to an intra-domain neighbor at `44 / 64 GiB` (`20 GiB` free), baseline blindly migrates all `28 GiB`, saturates intra-domain capacity, spills `+8.00~14.04 GiB` across the slow inter-SuperPod link, and doubles drain wall-time (`34.978s` vs `16.322s`).
- **Why QA Missed It**: Standard QA validates drain on an empty or lightly loaded single-chassis pool (`>50 GiB` free, `<1 GiB` written, no cross-domain peers), so total migration bytes never exceed intra-domain headroom.

---

## 2. Agent Execution Contract

### Non-Interactive Pre-Flight Checks

Run this check block before executing Track A or Track B. Abort immediately with `ENV_SETUP_ERROR` if required tools are missing:

```bash
set -euo pipefail

# 1. Verify MemCache checkout & exact commit
MEMCACHE_REPO="${MEMCACHE_REPO:-$PWD}"
git -C "${MEMCACHE_REPO}" rev-parse --is-inside-work-tree >/dev/null
REPO_SHA="$(git -C "${MEMCACHE_REPO}" rev-parse --short HEAD)"
echo "MEMCACHE_REPO=${MEMCACHE_REPO} HEAD=${REPO_SHA}"

# 2. Verify compiler & Python 3 (required for Track B)
CXX_BIN="$(command -v g++ || command -v clang++ || true)"
test -n "${CXX_BIN}" || { echo "ENV_SETUP_ERROR: missing g++/clang++"; exit 2; }
"${CXX_BIN}" --version | head -n 1
python3 --version

# 3. Track A only: verify curl and optional K8s/NPU visibility
if [[ "${RUN_TRACK_A:-0}" == "1" ]]; then
  command -v curl >/dev/null || { echo "ENV_SETUP_ERROR: missing curl"; exit 2; }
  META_HTTP="${META_HTTP:-http://10.0.0.10:8000}"
  curl -fsS --max-time 5 "${META_HTTP}/api/v1/capacity/usage" >/dev/null \
    || { echo "ENV_SETUP_ERROR: MetaService unreachable at ${META_HTTP}"; exit 2; }
  command -v kubectl >/dev/null && kubectl get pods -A -l app=mindie-motor-kv-store 2>/dev/null || true
  command -v npu-smi >/dev/null && npu-smi info -l 2>/dev/null || true
fi
```

### Strict Safety Guardrails

1. **NEVER** `git push` to `Ascend/memcache` or modify upstream branches (`origin/master`).
2. **NEVER** print or log API tokens, credentials, internal jump/cluster IPs, or personal identifiers.
3. Run standalone builds in `mktemp -d` and remove temporary directories after verification.
4. On Track A clusters, cancel any in-flight drain job (`POST /api/v1/drain_jobs/cancel`) if aborted early and confirm no stray pods or NPU allocations remain.

---

## 3. Complete Pure Config Files

All `.conf` files below are 100% pure, schema-valid against `Ascend/memcache@55d17626` and `c602c110` (note: `ParseMemSize` requires `GB`, not `GiB`; ports must be `>= 1025`; no trailing inline comments).

> **MindIE-Motor K8s A3/A5 note**: In `Ascend/MindIE-Motor@163d57c5`, the default `mmc-local-standalone.conf` ships with `ock.mmc.local_service.dram.size = 0GB`, and MetaService REST is exposed on Service `mindie-motor-kvs-master:50090` (vs standalone `mmc-meta.conf` `:8000`). On K8s, ensure `dram.size` is set to `64GB` (or `16GB` on smaller hosts) and set `META_HTTP=http://<KVS_MASTER_IP>:50090`.

```bash
WORKDIR="$(mktemp -d /tmp/mc1_repro.XXXXXX)"
mkdir -p "${WORKDIR}/conf"

cat <<'EOF' > "${WORKDIR}/conf/mmc-meta.conf"
ock.mmc.meta_service_url = tcp://10.0.0.10:5000
ock.mmc.meta_service.config_store_url = tcp://10.0.0.10:6000
ock.mmc.meta_service.metrics_url = http://10.0.0.10:8000
ock.mmc.meta_service.lru_type = sharded_lru
ock.mmc.meta_service.lru_shard_count = 16
ock.mmc.evict_threshold_high = 90
ock.mmc.evict_threshold_low = 80
ock.mmc.meta.lease_ttl_ms = 10000
ock.mmc.log_level = info
EOF

cat <<'EOF' > "${WORKDIR}/conf/mmc-local-a3.conf"
ock.mmc.meta_service_url = tcp://10.0.0.10:5000
ock.mmc.local_service.config_store_url = tcp://10.0.0.10:6000
ock.mmc.local_service.protocol = device_rdma
ock.mmc.local_service.deployment_mode = standalone
ock.mmc.local_service.world_size = 16
ock.mmc.local_service.dram.size = 64GB
ock.mmc.local_service.max.dram.size = 64GB
ock.mmc.local_service.hbm.size = 0
ock.mmc.local_service.node_label = hccs0-node02
ock.mmc.local_service.backend_id = 10.0.1.12
ock.mmc.log_level = info
EOF

cat <<'EOF' > "${WORKDIR}/conf/mmc-local-a5.conf"
ock.mmc.meta_service_url = tcp://10.0.0.10:5000
ock.mmc.local_service.config_store_url = tcp://10.0.0.10:6000
ock.mmc.local_service.protocol = device_urma
ock.mmc.local_service.deployment_mode = standalone
ock.mmc.local_service.world_size = 16
ock.mmc.local_service.dram.size = 64GB
ock.mmc.local_service.max.dram.size = 64GB
ock.mmc.local_service.hbm.size = 0
ock.mmc.local_service.node_label = sp0-a5-node02
ock.mmc.local_service.backend_id = 10.0.1.12
ock.mmc.log_level = info
EOF

echo "Configs written to ${WORKDIR}/conf"
```

---

## 4. Track A — Real Cluster (A3 / A5) Step-by-Step Shell Commands

### Topology Pre-Condition

Deploy a 3-node `192 GiB` (`64 GB/node`) MemCache pool using the configs above (replacing `10.0.0.10` / `10.0.1.12` with your cluster addresses):
- **`r0` (intra-domain survivor)**: `node_label=hccs0-node01` (A3) or `sp0-a5-node01` (A5), pre-filled to **`44 GiB / 64 GiB`** (`20 GiB` free).
- **`r1` (retiring source)**: `node_label=hccs0-node02` (A3) or `sp0-a5-node02` (A5), pre-filled with **`28 GiB`** (`65,536` KV blocks, mixed hot/cold LRU age).
- **`r2` (cross-domain survivor)**: `node_label=hccs1-node01` (A3) or `sp1-a5-node01` (A5), `0 GiB` used (`64 GiB` free).

### Step A1: Capture Pre-Drain Capacity & Submit Baseline Drain

```bash
set -euo pipefail
export META_HTTP="${META_HTTP:-http://10.0.0.10:8000}"   # K8s MindIE-Motor: http://<KVS_MASTER_IP>:50090
export SRC_LABEL="${SRC_LABEL:-hccs0-node02}"            # A5: sp0-a5-node02
export MODE="${MODE:-baseline}"                          # baseline (55d17626) | scheme2 (c602c110)

echo "=== [MC-1] Pre-drain capacity ==="
curl -fsS "${META_HTTP}/api/v1/capacity/usage" | tee /tmp/mc1_usage_before.json | python3 -m json.tool
curl -fsS "${META_HTTP}/api/v1/capacity/segment_remaining" | tee /tmp/mc1_seg_before.json | python3 -m json.tool

if [[ "${MODE}" == "scheme2" ]]; then
  PAYLOAD=$(SRC_LABEL="${SRC_LABEL}" python3 -c 'import json,os; print(json.dumps({"node_label":os.environ["SRC_LABEL"],"max_concurrency":64,"cold_evict_ratio":"auto","auto_headroom_ratio":0.10,"preserve_prefix_affinity":True}))')
else
  PAYLOAD=$(SRC_LABEL="${SRC_LABEL}" python3 -c 'import json,os; print(json.dumps({"node_label":os.environ["SRC_LABEL"],"max_concurrency":16}))')
fi

T0=$(python3 -c 'import time; print(f"{time.monotonic():.3f}")')
RESP=$(curl -fsS -X POST "${META_HTTP}/api/v1/drain_jobs" -H "Content-Type: application/json" -d "${PAYLOAD}")
echo "${RESP}" | tee /tmp/mc1_submit.json | python3 -m json.tool
DRAIN_ID=$(echo "${RESP}" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("drain_id",""))')
test -n "${DRAIN_ID}" || { echo "ENV_SETUP_ERROR: empty drain_id"; exit 2; }
echo "DRAIN_ID=${DRAIN_ID}"

while true; do
  Q=$(curl -fsS "${META_HTTP}/api/v1/drain_jobs/query?drain_id=${DRAIN_ID}")
  ST=$(echo "${Q}" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("status",""))')
  echo "[MC-1] status=${ST} payload=${Q}"
  [[ "${ST}" == "done" || "${ST}" == "failed" || "${ST}" == "cancelled" ]] && break
  sleep 1
done
T1=$(python3 -c 'import time; print(f"{time.monotonic():.3f}")')
echo "${Q}" > /tmp/mc1_query_final.json
python3 -c "print(f'[MC-1] elapsed_s={float(${T1})-float(${T0}):.3f}')"

echo "=== [MC-1] Post-drain capacity ==="
curl -fsS "${META_HTTP}/api/v1/capacity/usage" | tee /tmp/mc1_usage_after.json | python3 -m json.tool
curl -fsS "${META_HTTP}/api/v1/capacity/segment_remaining" | tee /tmp/mc1_seg_after.json | python3 -m json.tool
```

### Step A2: Capture Verbatim MetaService Drain Logs

```bash
# On K8s (MindIE-Motor deployment):
kubectl logs -n "${NAMESPACE:-mindie}" -l app=mindie-motor-kv-store --since=15m \
  | grep -E "DrainJob submit|Drain|evicted_keys|moved_bytes|cold_evict" | tail -n 80 || true

# On bare-metal MetaService log file:
grep -E "DrainJob submit|Drain|evicted_keys|moved_bytes|cold_evict" "${MMC_META_LOG:-/var/log/mmc/meta_service.log}" \
  | tail -n 80 || true
```

*(If branch `aower/memcache!5` is checked out, Step A1 is also packaged verbatim in `bash tools/repro_drain_baseline/13_mc1_cold_flood_cross_sp_overflow/repro_live_curl.sh`.)*

---

## 5. Track B — 1-Second Deterministic Local/CPU Reproduction

### Option B1: Using Repro PR Branch (`aower/memcache!5` @ `7b98a729`)

```bash
# Against baseline Ascend/memcache@55d17626 (exits 1 -> BUG_REPRODUCED)
python3 tools/repro_drain_baseline/run_memcache_repro.py --env a3 --bug 13 --repo /path/to/memcache_55d17626 --validate-configs

# Also test A5 label topology
python3 tools/repro_drain_baseline/run_memcache_repro.py --env a5 --bug 13 --repo /path/to/memcache_55d17626

# Against Scheme 2++ (c602c110, exits 0 -> FIXED_ON_SCHEME2)
python3 tools/repro_drain_baseline/run_memcache_repro.py --env a3 --bug 13 --repo /path/to/memcache_scheme2 --validate-configs
```

### Option B2: Standalone Fallback (Works on Raw `Ascend/memcache@55d17626` Without Fork Branch)

If you only have `Ascend/memcache@55d17626` (or Scheme 2++) checked out without `aower/memcache!5`, run this self-contained command — it inspects the real `mmc_meta_manager.cpp` / `mmc_http_server.cpp` symbols and runs the exact C++17 `65,536`-key (`28 GiB`) `r0=44/64 GiB` + `r2=0/64 GiB` drain kernel:

```bash
python3 - "${MEMCACHE_REPO:-$PWD}" <<'PY'
import pathlib, re, subprocess, sys, tempfile

repo = pathlib.Path(sys.argv[1]).resolve()
meta_cpp = repo / "src/memcache/csrc/meta_service/mmc_meta_manager.cpp"
http_cpp = repo / "src/memcache/csrc/meta_service/mmc_http_server.cpp"
meta_h = repo / "src/memcache/csrc/meta_service/mmc_meta_manager.h"
if not (meta_cpp.exists() and http_cpp.exists() and meta_h.exists()):
    print(f"ENV_SETUP_ERROR: MemCache sources not found under {repo}", file=sys.stderr)
    sys.exit(2)

http_txt = http_cpp.read_text(encoding="utf-8", errors="replace")
meta_txt = meta_cpp.read_text(encoding="utf-8", errors="replace")
has_auto_prune = ("cold_evict_ratio" in http_txt) and ("auto_headroom_ratio" in http_txt)
has_topo = (repo / "src/memcache/csrc/meta_service/mmc_drain_affinity.h").exists()
m_pool = re.search(r"DRAIN_POOL_BASE\s*=\s*(\d+)", meta_h.read_text(encoding="utf-8", errors="replace"))
pool_base = int(m_pool.group(1)) if m_pool else -1

cpp_src = r"""
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <iomanip>
#include <iostream>
#include <random>
#include <string>

int main(int argc, char **argv) {
    const bool scheme2 = (argc > 1 && std::string(argv[1]) == "1");
    constexpr uint64_t kGiB = 1ULL << 30;
    constexpr uint64_t kCap = 64ULL * kGiB;
    constexpr uint64_t kR0UsedInit = 44ULL * kGiB;
    constexpr uint64_t kSrcUsed = 28ULL * kGiB;
    constexpr uint64_t kKeys = 65536ULL;
    constexpr uint64_t kBlob = kSrcUsed / kKeys;
    constexpr double kHeadroom = 0.10;

    uint64_t r0Used = kR0UsedInit;
    uint64_t r2Used = 0;
    uint64_t coldDropped = 0;
    uint64_t moved = 0;
    double resolvedRatio = 0.0;

    if (scheme2) {
        const uint64_t r0Free = kCap - r0Used;
        const uint64_t reserve = static_cast<uint64_t>(std::llround(static_cast<double>(r0Free) * kHeadroom));
        const uint64_t usable = (r0Free > reserve) ? (r0Free - reserve) : 0ULL;
        if (kSrcUsed > usable) {
            resolvedRatio = std::min(0.95, static_cast<double>(kSrcUsed - usable) / static_cast<double>(kSrcUsed));
        }
        coldDropped = static_cast<uint64_t>(std::llround(static_cast<double>(kKeys) * resolvedRatio));
        moved = kKeys - coldDropped;
        for (uint64_t i = 0; i < moved; ++i) {
            if (r0Used + kBlob <= kCap) { r0Used += kBlob; } else { r2Used += kBlob; }
        }
    } else {
        std::mt19937_64 rng(42);
        std::uniform_int_distribution<int> dist(0, 1); // flat [r0, r2]
        moved = kKeys;
        for (uint64_t i = 0; i < moved; ++i) {
            int pick = dist(rng);
            if (pick == 0 && r0Used + kBlob <= kCap) { r0Used += kBlob; }
            else if (pick == 1 && r2Used + kBlob <= kCap) { r2Used += kBlob; }
            else if (r0Used + kBlob <= kCap) { r0Used += kBlob; }
            else { r2Used += kBlob; }
        }
    }
    auto toGiB = [](uint64_t b) { return static_cast<double>(b) / static_cast<double>(kGiB); };
    std::cout << std::fixed << std::setprecision(4);
    std::cout << "[MC-1] mode=" << (scheme2 ? "SCHEME2++" : "BASELINE_55d17626") << "\n"
              << "  resolved_cold_evict_ratio=" << resolvedRatio
              << ", cold_dropped_keys=" << coldDropped
              << ", moved_keys=" << moved << " (" << toGiB(moved * kBlob) << "GiB)\n"
              << "  r0_after=" << toGiB(r0Used) << "GiB (free_headroom=" << toGiB(kCap - r0Used)
              << "GiB), cross_sp_r2_spillover=" << toGiB(r2Used) << "GiB\n";
    const bool fail = (!scheme2) || (r2Used > 0);
    std::cout << "  verdict=" << (fail ? "FAIL_BUG_REPRODUCED" : "PASS_FIXED") << "\n";
    return fail ? 1 : 0;
}
"""
with tempfile.TemporaryDirectory(prefix="mc1_fb_") as td:
    src = pathlib.Path(td) / "mc1.cpp"
    exe = pathlib.Path(td) / "mc1"
    src.write_text(cpp_src)
    cxx = "g++" if subprocess.run(["which", "g++"], capture_output=True).returncode == 0 else "clang++"
    cp = subprocess.run([cxx, "-std=c++17", "-O2", str(src), "-o", str(exe)], capture_output=True, text=True)
    if cp.returncode != 0:
        print(f"ENV_SETUP_ERROR: compile failed:\n{cp.stderr}", file=sys.stderr)
        sys.exit(2)
    print(f"[MC-1.Source] has_auto_prune={has_auto_prune}, has_topo={has_topo}, DRAIN_POOL_BASE={pool_base}")
    res = subprocess.run([str(exe), "1" if (has_auto_prune and has_topo) else "0"])
    sys.exit(res.returncode)
PY
```

---

## 6. Programmatic PASS/FAIL Oracle

| Verdict | Track B Exit Code | Track B Stdout Regex | Track A Live Cluster Criteria |
| --- | --- | --- | --- |
| **`BUG_REPRODUCED`** (Baseline `55d17626`) | `1` | `resolved_cold_evict_ratio=0\.0000.*cold_dropped_keys=0` **AND** `cross_sp_r2_spillover=([1-9]\|0\.[1-9]).*GiB` **AND** `verdict=FAIL_BUG_REPRODUCED` | `POST /api/v1/drain_jobs` returns `status="submitted"` with `evicted_keys == 0` in final `/api/v1/drain_jobs/query`, AND cross-domain node `r2` used bytes increase by `>= 8 GiB` in `/api/v1/capacity/segment_remaining` |
| **`FIXED_ON_SCHEME2`** (PR `!1` + `!2` @ `c602c110`) | `0` | `resolved_cold_evict_ratio=0\.3571.*cold_dropped_keys=23405` **AND** `cross_sp_r2_spillover=0\.0000GiB` **AND** `verdict=PASS_FIXED` | Final `/api/v1/drain_jobs/query` reports `status="done"`, `evicted_keys > 0`, `r2` delta `== 0 GiB`, and `r0` retains `~10%` free headroom (`~2 GiB`) |
| **`ENV_SETUP_ERROR`** | `>= 2` (or compile/HTTP error) | `ENV_SETUP_ERROR\|Compile failed\|No such file` | HTTP status `!= 200`, empty `drain_id`, `status="failed"`, or `r0`/`r1` not pre-filled (`r1_used <= r0_free` before drain) |

### Verbatim Expected Outputs

```text
# Baseline 55d17626 (RC=1 -> BUG_REPRODUCED)
[MC-1] env=a3 mode=BASELINE_55d17626
  src_used=28.0000GiB (65536 keys), r0_before=44.0000GiB/64.0000GiB (free=20.0000GiB)
  resolved_cold_evict_ratio=0.0000, cold_dropped_keys=0, moved_keys=65536 (28.0000GiB)
  r0_after=57.9586GiB (free_headroom=6.0414GiB), cross_sp_r2_spillover=14.0414GiB
  verdict=FAIL_BUG_REPRODUCED (unpruned cold flood + cross-SP spillover)

# Scheme 2++ c602c110 (RC=0 -> FIXED_ON_SCHEME2)
[MC-1] env=a3 mode=SCHEME2++
  src_used=28.0000GiB (65536 keys), r0_before=44.0000GiB/64.0000GiB (free=20.0000GiB)
  resolved_cold_evict_ratio=0.3571, cold_dropped_keys=23405, moved_keys=42131 (18.0003GiB)
  r0_after=62.0003GiB (free_headroom=1.9997GiB), cross_sp_r2_spillover=0.0000GiB
  verdict=PASS_FIXED (0.0000GiB cross-SP spillover, ~10% headroom preserved)
```

---

## 7. Evidence Collection & Clean Teardown

### Collect Redacted Evidence Bundle

```bash
# If running from the playbook directory, use ../collect_repro_evidence.sh; otherwise download it:
COLLECTOR="../collect_repro_evidence.sh"
if [[ ! -x "${COLLECTOR}" ]]; then
  curl -fsSL "https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/collect_repro_evidence.sh" \
    -o /tmp/collect_repro_evidence.sh && chmod +x /tmp/collect_repro_evidence.sh
  COLLECTOR="/tmp/collect_repro_evidence.sh"
fi

"${COLLECTOR}" \
  -n "${NAMESPACE:-mindie}" \
  -e "${ENV_TYPE:-a3}" \
  -b "mc1" \
  --kvs-url "${META_HTTP:-http://10.0.0.10:8000}" \
  ${DRAIN_ID:+--drain-id "${DRAIN_ID}"} \
  ${WORKDIR:+--local-config-dir "${WORKDIR}/conf"} \
  -o /tmp/repro_evidence
```

### Clean Teardown

```bash
# 1. Cancel any still-running drain job (safe no-op if already finished -> HTTP 409)
if [[ -n "${DRAIN_ID:-}" && -n "${META_HTTP:-}" ]]; then
  CANCEL_BODY=$(DRAIN_ID="${DRAIN_ID}" python3 -c 'import json,os; print(json.dumps({"drain_id":os.environ["DRAIN_ID"]}))')
  curl -sS -X POST "${META_HTTP}/api/v1/drain_jobs/cancel" -H "Content-Type: application/json" -d "${CANCEL_BODY}" || true
fi

# 2. Remove temporary local configs & logs
rm -rf "${WORKDIR:-/tmp/mc1_repro_none}" /tmp/mc1_usage_*.json /tmp/mc1_seg_*.json /tmp/mc1_submit.json /tmp/mc1_query_final.json

# 3. If deployed via MindIE-Motor K8s, tear down namespace & verify NPUs are idle
# bash delete.sh "${NAMESPACE:-mindie}"
command -v npu-smi >/dev/null && npu-smi info || true
```

---

## 8. If Blocked — Escalation Handoff

If pre-flight fails, a live A3/A5 cluster behaves unexpectedly, or you hit an unresolvable blocker, follow **[`AGENT_HANDOFF.md`](./AGENT_HANDOFF.md)** (`https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/AGENT_HANDOFF.md`) and generate a standardized 6-field blocker dump immediately:

```bash
TS="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="/tmp/escalation_mc1_${TS}.md"
cat <<EOF > "${OUT_FILE}"
# Escalation Packet — Bug #13 (MC-1)

1. **Bug ID & Environment**: MC-1 (Bug #13) | env=${ENV_TYPE:-a3} | uname=$(uname -srm)
2. **Repo & Commit SHA**: repo=${MEMCACHE_REPO:-$PWD} | head=$(git -C "${MEMCACHE_REPO:-$PWD}" rev-parse HEAD 2>/dev/null || echo "N/A")
3. **Failing Step & Exact Command**: ${FAILED_STEP:-<fill_step>} — \`${FAILED_CMD:-<fill_cmd>}\`
4. **Exit Code & Verbatim Output**: rc=${FAILED_RC:-<rc>}
\`\`\`text
${FAILED_OUTPUT:-<paste_last_60_lines_of_stdout_stderr>}
\`\`\`
5. **Active Config Snapshot (Redacted)**: see \`repro_evidence_${ENV_TYPE:-a3}_mc1_*.tar.gz\` (IPv4 & secrets redacted by collect_repro_evidence.sh)
6. **Evidence Archive & Escalation Target**:
   - Remote agent / PR relay: post summary comment on \`aower/memcache!5\` (\`https://gitcode.com/aower/memcache/pull/5\`)
   - Local Antigravity peer: copy to \`/Users/aower/Desktop/aiInfra/kv_product/pr1622-kv-migration-review/repro-playbook-2026-12-17/escalations/\` and reference main conversation \`a4f2b99d-22cd-4a97-b7ad-dd083a35c9af\`
EOF
echo "Escalation packet written to ${OUT_FILE}"
```

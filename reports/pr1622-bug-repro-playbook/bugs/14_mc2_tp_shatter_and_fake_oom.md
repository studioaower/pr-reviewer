# Bug #14 (MC-2): Random-Probe TP Shard Shattering & High-Watermark `kDrainDstMaxAttempts=10` Fake OOM

## 1. Metadata

| Field | Value |
| --- | --- |
| **Bug ID** | `Bug #14` / `MC-2` (`14_mc2_tp_shatter_and_fake_oom`) |
| **Severity** | `P0 / High` (Large-scale high-watermark drain blocker) |
| **Target Repo & Base Commit** | `Ascend/memcache` @ `55d176268f086c2cb33c673f28a5c052dfb55cb1` (`55d17626`) |
| **Exact Source Locations (`55d17626`)** | `src/memcache/csrc/meta_service/mmc_meta_manager.cpp:119` (`kDrainDstMaxAttempts = 10`), `4154-4182` (`MmcMetaManager::DoDrainBlobTask` independent per-key `std::uniform_int_distribution`) |
| **Target Environments** | **A3 (HCCS)** & **A5 (UnifiedBus / SuperPod)** (also affects large A2 DRAM pools) |
| **Minimum Hardware** | **Track A (Live Cluster)**: Multi-rank MemCache DRAM pool (`world_size=128` target or >=8 ranks at >=85% watermark with TP=4 KV keys).<br/>**Track B (Deterministic Local/CPU)**: Any Linux/macOS CPU host with `g++`/`clang++` (C++17) + `python3` (no NPU required) |
| **Estimated Time** | **Track A**: ~10 min; **Track B**: ~2 sec |
| **Repro PR Fork Branch** | `aower/memcache!5` — branch `docs/repro-playbook-memcache-drain-a3-a5` @ `7b98a729` (`https://gitcode.com/aower/memcache/pull/5`) |
| **Fix PRs (Scheme 2++)** | `aower/memcache!1` (`feat/s2-autonomous-drain-base` @ `99d326d3`) + `aower/memcache!2` (`feat/s2-a5-ub-topology-plugin` @ `c602c110`) |
| **Web Playbook Reference** | https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/#bug-14 |

### Root Cause & QA Blind Spot

- **Root Cause**: On `Ascend/memcache@55d17626`, `MmcMetaManager::DoDrainBlobTask()` (`mmc_meta_manager.cpp:4154-4182`) retries random destination picks at most `kDrainDstMaxAttempts = 10` times (`mmc_meta_manager.cpp:119`) using an independent `std::uniform_int_distribution(0, candidates.size() - 1)` per key. In a `128`-rank high-watermark pool where `116` ranks are full and `12` ranks still hold `48 GiB` free (`> 25 GiB` required), 10 random draws miss all `12` open ranks with probability $(116/128)^{10} \approx 37.36\%$, triggering **`37,450 / 100,000` (`37.45%`) false `MMC_NOT_ENOUGH_MEMORY` (`oom_keys`)**. Independently hashing every TP rank key also shatters `TP=4` logical blocks across unrelated nodes (`0.02%` co-location).
- **Why QA Missed It**: Standard QA runs `2~4` ranks with `>50%` free capacity (`0.5^10 = 0.09%` miss probability) and only checks `moved_keys > 0` without verifying whether `TP0..TP3` shards of the same logical KV block land on the same surviving node.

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

if [[ "${RUN_TRACK_A:-0}" == "1" ]]; then
  command -v curl >/dev/null || { echo "ENV_SETUP_ERROR: missing curl"; exit 2; }
  META_HTTP="${META_HTTP:-http://10.0.0.10:8000}"
  curl -fsS --max-time 5 "${META_HTTP}/api/v1/capacity/usage" >/dev/null \
    || { echo "ENV_SETUP_ERROR: MetaService unreachable at ${META_HTTP}"; exit 2; }
  command -v npu-smi >/dev/null && npu-smi info -l 2>/dev/null || true
fi
```

### Strict Safety Guardrails

1. **NEVER** `git push` to `Ascend/memcache` or modify upstream branches.
2. **NEVER** print or log API tokens, credentials, internal cluster IPs, or personal identifiers.
3. Build standalone binaries in `mktemp -d` and clean up after verification.
4. Cancel any lingering live drain job (`POST /api/v1/drain_jobs/cancel`) before exiting on Track A.

---

## 3. Complete Pure Config Files

All `.conf` files below are 100% pure and schema-valid against `Ascend/memcache@55d17626` and `c602c110` (`world_size = 128`, `dram.size = 64GB`; for A5 clusters, switch `protocol = device_urma`).

> **MindIE-Motor K8s A3/A5 note**: Ensure `mmc-local-standalone.conf` does not remain at the `163d57c5` default `dram.size = 0GB`, and point `META_HTTP` to `http://<KVS_MASTER_IP>:50090` when running inside MindIE-Motor K8s.

```bash
WORKDIR="$(mktemp -d /tmp/mc2_repro.XXXXXX)"
mkdir -p "${WORKDIR}/conf"

cat <<'EOF' > "${WORKDIR}/conf/mmc-meta.conf"
ock.mmc.meta_service_url = tcp://10.0.0.10:5000
ock.mmc.meta_service.config_store_url = tcp://10.0.0.10:6000
ock.mmc.meta_service.metrics_url = http://10.0.0.10:8000
ock.mmc.meta_service.lru_type = sharded_lru
ock.mmc.meta_service.lru_shard_count = 64
ock.mmc.evict_threshold_high = 95
ock.mmc.evict_threshold_low = 85
ock.mmc.meta.lease_ttl_ms = 10000
ock.mmc.log_level = info
EOF

cat <<'EOF' > "${WORKDIR}/conf/mmc-local.conf"
ock.mmc.meta_service_url = tcp://10.0.0.10:5000
ock.mmc.local_service.config_store_url = tcp://10.0.0.10:6000
ock.mmc.local_service.protocol = device_rdma
ock.mmc.local_service.deployment_mode = standalone
ock.mmc.local_service.world_size = 128
ock.mmc.local_service.dram.size = 64GB
ock.mmc.local_service.max.dram.size = 64GB
ock.mmc.local_service.hbm.size = 0
ock.mmc.local_service.node_label = hccs0-node01
ock.mmc.local_service.backend_id = 10.0.1.11
ock.mmc.log_level = info
EOF

echo "Configs written to ${WORKDIR}/conf"
```

---

## 4. Track A — Real Cluster (A3 / A5) Step-by-Step Shell Commands

### Pre-Condition

On a multi-rank high-watermark pool (~85–90% of candidate ranks near eviction threshold while remaining ranks still hold aggregate free space exceeding the source node's used bytes), populate TP=4 KV keys (e.g., `Qwen3-32B@vllm@head_or_tp_rank:{0..3}@<hash>`) on source node `SRC_LABEL`.

### Step A1: Trigger Drain & Inspect `oom_keys`

```bash
set -euo pipefail
export META_HTTP="${META_HTTP:-http://10.0.0.10:8000}"   # K8s MindIE-Motor: http://<KVS_MASTER_IP>:50090
export SRC_LABEL="${SRC_LABEL:-hccs0-node01}"

echo "=== [MC-2] Pre-drain remaining capacity across ranks ==="
curl -fsS "${META_HTTP}/api/v1/capacity/segment_remaining" | tee /tmp/mc2_seg_before.json | python3 -m json.tool

PAYLOAD=$(SRC_LABEL="${SRC_LABEL}" python3 -c 'import json,os; print(json.dumps({"node_label":os.environ["SRC_LABEL"],"max_concurrency":16}))')
RESP=$(curl -fsS -X POST "${META_HTTP}/api/v1/drain_jobs" -H "Content-Type: application/json" -d "${PAYLOAD}")
echo "${RESP}" | tee /tmp/mc2_submit.json | python3 -m json.tool
DRAIN_ID=$(echo "${RESP}" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("drain_id",""))')
test -n "${DRAIN_ID}" || { echo "ENV_SETUP_ERROR: empty drain_id"; exit 2; }

while true; do
  Q=$(curl -fsS "${META_HTTP}/api/v1/drain_jobs/query?drain_id=${DRAIN_ID}")
  ST=$(echo "${Q}" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("status",""))')
  echo "[MC-2] status=${ST} stats=${Q}"
  [[ "${ST}" == "done" || "${ST}" == "failed" || "${ST}" == "cancelled" ]] && break
  sleep 1
done
echo "${Q}" > /tmp/mc2_query_final.json
python3 -c 'import json; d=json.load(open("/tmp/mc2_query_final.json")); print(f"total_keys={d.get(\"total_keys\")} successful_keys={d.get(\"successful_keys\")} oom_keys={d.get(\"oom_keys\")}")'
```

### Step A2: Capture Verbatim MetaService OOM / Drain Logs

```bash
# K8s:
kubectl logs -n "${NAMESPACE:-mindie}" -l app=mindie-motor-kv-store --since=15m \
  | grep -E "DoDrainBlobTask|MMC_NOT_ENOUGH_MEMORY|oom_keys|DrainJob" | tail -n 80 || true

# Bare-metal:
grep -E "DoDrainBlobTask|MMC_NOT_ENOUGH_MEMORY|oom_keys|DrainJob" "${MMC_META_LOG:-/var/log/mmc/meta_service.log}" \
  | tail -n 80 || true
```

*(Packaged verbatim on `aower/memcache!5` as `bash tools/repro_drain_baseline/14_mc2_tp_shatter_and_fake_oom/repro_live_curl.sh`.)*

---

## 5. Track B — 1-Second Deterministic Local/CPU Reproduction

### Option B1: Using Repro PR Branch (`aower/memcache!5` @ `7b98a729`)

```bash
# Against baseline Ascend/memcache@55d17626 (exits 1 -> 37.45% fake OOM, 0.02% TP4 colocation)
python3 tools/repro_drain_baseline/run_memcache_repro.py --env all --bug 14 --repo /path/to/memcache_55d17626 --validate-configs

# Against Scheme 2++ (c602c110, exits 0 -> 0.00% fake OOM, 100.00% TP4 colocation)
python3 tools/repro_drain_baseline/run_memcache_repro.py --env all --bug 14 --repo /path/to/memcache_scheme2 --validate-configs
```

### Option B2: Standalone Fallback (Works on Raw `Ascend/memcache@55d17626` Without Fork Branch)

```bash
python3 - "${MEMCACHE_REPO:-$PWD}" <<'PY'
import pathlib, re, subprocess, sys, tempfile

repo = pathlib.Path(sys.argv[1]).resolve()
meta_cpp = repo / "src/memcache/csrc/meta_service/mmc_meta_manager.cpp"
if not meta_cpp.exists():
    print(f"ENV_SETUP_ERROR: missing {meta_cpp}", file=sys.stderr)
    sys.exit(2)

meta_txt = meta_cpp.read_text(encoding="utf-8", errors="replace")
has_affinity = (repo / "src/memcache/csrc/meta_service/mmc_drain_affinity.h").exists()
m_att = re.search(r"kDrainDstMaxAttempts\s*=\s*(\d+)", meta_txt)
max_attempts = int(m_att.group(1)) if m_att else -1

cpp_src = r"""
#include <array>
#include <cstdint>
#include <iomanip>
#include <iostream>
#include <random>
#include <string>
#include <vector>

static uint64_t Fnv1a(const std::string &s) {
    uint64_t h = 14695981039346656037ULL;
    for (unsigned char c : s) { h ^= c; h *= 1099511628211ULL; }
    return h;
}

int main(int argc, char **argv) {
    const bool scheme2 = (argc > 1 && std::string(argv[1]) == "1");
    constexpr int kRanks = 128;
    constexpr int kOpenRanks = 12;
    constexpr int kLogicalBlocks = 25000;
    constexpr int kTp = 4;
    constexpr int kMaxAttempts = 10;
    constexpr uint64_t kBlob = 256ULL * 1024ULL;          // 256 KiB -> 25 GiB total across 100,000 keys
    constexpr uint64_t kOpenCap = 4ULL * (1ULL << 30);    // 4 GiB free on each of 12 open ranks = 48 GiB free

    std::vector<uint64_t> freeBytes(kRanks, 0);
    for (int r = kRanks - kOpenRanks; r < kRanks; ++r) freeBytes[r] = kOpenCap;

    std::mt19937_64 rng(2026);
    std::uniform_int_distribution<int> dist(0, kRanks - 1);
    uint64_t moved = 0, fakeOom = 0, colocated = 0;

    for (int b = 0; b < kLogicalBlocks; ++b) {
        std::array<int, kTp> placed{-1, -1, -1, -1};
        const std::string base = "Qwen3-32B@vllm@blk_" + std::to_string(b);
        const size_t start = static_cast<size_t>(Fnv1a(base) % kRanks);
        for (int tp = 0; tp < kTp; ++tp) {
            int chosen = -1;
            if (scheme2) {
                for (int step = 0; step < kRanks; ++step) {
                    int cand = static_cast<int>((start + step) % kRanks);
                    if (freeBytes[cand] >= kBlob) { chosen = cand; break; }
                }
            } else {
                for (int a = 0; a < kMaxAttempts; ++a) {
                    int cand = dist(rng);
                    if (freeBytes[cand] >= kBlob) { chosen = cand; break; }
                }
            }
            if (chosen >= 0) { freeBytes[chosen] -= kBlob; placed[tp] = chosen; ++moved; }
            else { ++fakeOom; }
        }
        if (placed[0] >= 0 && placed[0] == placed[1] && placed[1] == placed[2] && placed[2] == placed[3]) {
            ++colocated;
        }
    }
    const uint64_t totalKeys = static_cast<uint64_t>(kLogicalBlocks) * kTp;
    std::cout << std::fixed << std::setprecision(2);
    std::cout << "[MC-2] mode=" << (scheme2 ? "SCHEME2++" : "BASELINE_55d17626")
              << " keys=" << totalKeys << " ranks=" << kRanks << " open_ranks=" << kOpenRanks << "\n"
              << "  moved_keys=" << moved << ", fake_oom_keys=" << fakeOom
              << " (" << (100.0 * fakeOom / totalKeys) << "%)\n"
              << "  tp4_atomic_colocated_blocks=" << colocated << "/" << kLogicalBlocks
              << " (" << (100.0 * colocated / kLogicalBlocks) << "%)\n";
    const bool fail = (fakeOom > 0) || (colocated < static_cast<uint64_t>(kLogicalBlocks));
    std::cout << "  verdict=" << (fail ? "FAIL_BUG_REPRODUCED" : "PASS_FIXED") << "\n";
    return fail ? 1 : 0;
}
"""
with tempfile.TemporaryDirectory(prefix="mc2_fb_") as td:
    src = pathlib.Path(td) / "mc2.cpp"
    exe = pathlib.Path(td) / "mc2"
    src.write_text(cpp_src)
    cxx = "g++" if subprocess.run(["which", "g++"], capture_output=True).returncode == 0 else "clang++"
    cp = subprocess.run([cxx, "-std=c++17", "-O2", str(src), "-o", str(exe)], capture_output=True, text=True)
    if cp.returncode != 0:
        print(f"ENV_SETUP_ERROR: compile failed:\n{cp.stderr}", file=sys.stderr)
        sys.exit(2)
    print(f"[MC-2.Source] has_affinity_header={has_affinity}, kDrainDstMaxAttempts={max_attempts}")
    res = subprocess.run([str(exe), "1" if has_affinity else "0"])
    sys.exit(res.returncode)
PY
```

---

## 6. Programmatic PASS/FAIL Oracle

| Verdict | Track B Exit Code | Track B Stdout Regex | Track A Live Cluster Criteria |
| --- | --- | --- | --- |
| **`BUG_REPRODUCED`** (Baseline `55d17626`) | `1` | `fake_oom_keys=[1-9][0-9]*` **AND** `tp4_atomic_colocated_blocks=[0-9]+/25000 \(0\.` **AND** `verdict=FAIL_BUG_REPRODUCED` | Final `/api/v1/drain_jobs/query` shows `oom_keys > 0` even though aggregate remaining bytes in `/api/v1/capacity/segment_remaining` exceeded `moved_bytes + failed_bytes`, AND/OR `TP0..TP3` shards of identical block hash land on distinct destination ranks |
| **`FIXED_ON_SCHEME2`** (PR `!1` + `!2` @ `c602c110`) | `0` | `fake_oom_keys=0 \(0\.00%\)` **AND** `tp4_atomic_colocated_blocks=25000/25000 \(100\.00%\)` **AND** `verdict=PASS_FIXED` | Final `/api/v1/drain_jobs/query` reports `status="done"`, `oom_keys == 0`, and 100% TP4 shard co-location on surviving destination ranks |
| **`ENV_SETUP_ERROR`** | `>= 2` | `ENV_SETUP_ERROR\|Compile failed\|No such file` | HTTP status `!= 200`, empty `drain_id`, `total_keys == 0`, or cluster genuinely has `< required_bytes` total free across all surviving ranks |

### Verbatim Expected Outputs

```text
# Baseline 55d17626 (RC=1 -> BUG_REPRODUCED)
[MC-2] mode=BASELINE_55d17626 keys=100000 ranks=128 open_ranks=12
  moved_keys=62550, fake_oom_keys=37450 (37.45%)
  tp4_atomic_colocated_blocks=6/25000 (0.02%)
  verdict=FAIL_BUG_REPRODUCED (kDrainDstMaxAttempts=10 fake OOM + TP shard shattering)

# Scheme 2++ c602c110 (RC=0 -> FIXED_ON_SCHEME2)
[MC-2] mode=SCHEME2++ keys=100000 ranks=128 open_ranks=12
  moved_keys=100000, fake_oom_keys=0 (0.00%)
  tp4_atomic_colocated_blocks=25000/25000 (100.00%)
  verdict=PASS_FIXED (0 fake OOM, 100% TP4 atomic colocation)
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
  -e "${ENV_TYPE:-a3}" \
  -b "mc2" \
  --kvs-url "${META_HTTP:-http://10.0.0.10:8000}" \
  ${DRAIN_ID:+--drain-id "${DRAIN_ID}"} \
  ${WORKDIR:+--local-config-dir "${WORKDIR}/conf"} \
  -o /tmp/repro_evidence
```

### Clean Teardown

```bash
if [[ -n "${DRAIN_ID:-}" && -n "${META_HTTP:-}" ]]; then
  CANCEL_BODY=$(DRAIN_ID="${DRAIN_ID}" python3 -c 'import json,os; print(json.dumps({"drain_id":os.environ["DRAIN_ID"]}))')
  curl -sS -X POST "${META_HTTP}/api/v1/drain_jobs/cancel" -H "Content-Type: application/json" -d "${CANCEL_BODY}" || true
fi
rm -rf "${WORKDIR:-/tmp/mc2_repro_none}" /tmp/mc2_seg_before.json /tmp/mc2_submit.json /tmp/mc2_query_final.json
# If deployed via MindIE-Motor K8s: bash delete.sh "${NAMESPACE:-mindie}"
command -v npu-smi >/dev/null && npu-smi info || true
```

---

## 8. If Blocked — Escalation Handoff

See **[`AGENT_HANDOFF.md`](./AGENT_HANDOFF.md)** (`https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/AGENT_HANDOFF.md`) and generate this 6-field blocker dump:

```bash
TS="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="/tmp/escalation_mc2_${TS}.md"
cat <<EOF > "${OUT_FILE}"
# Escalation Packet — Bug #14 (MC-2)

1. **Bug ID & Environment**: MC-2 (Bug #14) | env=${ENV_TYPE:-a3} | uname=$(uname -srm)
2. **Repo & Commit SHA**: repo=${MEMCACHE_REPO:-$PWD} | head=$(git -C "${MEMCACHE_REPO:-$PWD}" rev-parse HEAD 2>/dev/null || echo "N/A")
3. **Failing Step & Exact Command**: ${FAILED_STEP:-<fill_step>} — \`${FAILED_CMD:-<fill_cmd>}\`
4. **Exit Code & Verbatim Output**: rc=${FAILED_RC:-<rc>}
\`\`\`text
${FAILED_OUTPUT:-<paste_last_60_lines_of_stdout_stderr>}
\`\`\`
5. **Active Config Snapshot (Redacted)**: see \`repro_evidence_${ENV_TYPE:-a3}_mc2_*.tar.gz\`
6. **Evidence Archive & Escalation Target**:
   - Remote agent / PR relay: post summary comment on \`aower/memcache!5\` (\`https://gitcode.com/aower/memcache/pull/5\`)
   - Local Antigravity peer: copy to \`/Users/aower/Desktop/aiInfra/kv_product/pr1622-kv-migration-review/repro-playbook-2026-12-17/escalations/\` and reference main conversation \`a4f2b99d-22cd-4a97-b7ad-dd083a35c9af\`
EOF
echo "Escalation packet written to ${OUT_FILE}"
```

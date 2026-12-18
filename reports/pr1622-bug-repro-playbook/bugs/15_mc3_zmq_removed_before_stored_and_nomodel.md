# Bug #15 (MC-3): `MoveBlob` ZMQ `REMOVED`-Before-`STORED` Routing Blackout & Empty Multi-Model `model_name`

## 1. Metadata

| Field | Value |
| --- | --- |
| **Bug ID** | `Bug #15` / `MC-3` (`15_mc3_zmq_removed_before_stored_and_nomodel`) |
| **Severity** | `P1 / High` (KV-event-aware routing blackout during live drain) |
| **Target Repo & Base Commit** | `Ascend/memcache` @ `55d176268f086c2cb33c673f28a5c052dfb55cb1` (`55d17626`) |
| **Exact Source Locations (`55d17626`)** | `src/memcache/csrc/meta_service/mmc_meta_manager.cpp:3792-3797` (`MmcMetaManager::MoveBlob` — `KvEventRemoved` @ `L3794` before `KvEventStored` @ `L3797`); `src/memcache/csrc/kv_event/mmc_kv_event_publisher.cpp:208-224` (`KvEventPublisher::BuildEvent` — static `event.modelName = config_.modelName;` @ `L213`) |
| **Target Environments** | **A3 (HCCS)** & **A5 (UnifiedBus / SuperPod)** (also affects A2 clusters with `ock.mmc.kv_events.enable = true`) |
| **Minimum Hardware** | **Track A (Live Cluster)**: 2+ node MemCache DRAM pool with `ock.mmc.kv_events.enable = true` (ZMQ PUB `:5557`) + `python3` with `pyzmq` & `msgpack`.<br/>**Track B (Deterministic Local/CPU)**: Any Linux/macOS host with `python3` (no NPU, no compiler required) |
| **Estimated Time** | **Track A**: ~5 min; **Track B**: <1 sec |
| **Repro PR Fork Branch** | `aower/memcache!5` — branch `docs/repro-playbook-memcache-drain-a3-a5` @ `7b98a729` (`https://gitcode.com/aower/memcache/pull/5`) |
| **Fix PRs (Scheme 2++)** | `aower/memcache!1` (`feat/s2-autonomous-drain-base` @ `99d326d3`) + `aower/memcache!2` (`feat/s2-a5-ub-topology-plugin` @ `c602c110`) |
| **Web Playbook Reference** | https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/#bug-15 |

### Root Cause & QA Blind Spot

- **Root Cause (2 coupled defects)**:
  1. **Break-Before-Make ZMQ Event Ordering (`mmc_meta_manager.cpp:3792-3797`)**: Inside `MmcMetaManager::MoveBlob()`, baseline `55d17626` broadcasts `KvEventRemoved(src)` (`L3794`) strictly *before* `KvEventStored(dst)` (`L3797`). Between those two events, downstream prefix-aware routers (`kv-conductor` / Coordinator) see the hot prefix disappear completely (`100%` dark-cache routing window) and misroute incoming requests to cold Prefill/Decode instances.
  2. **Missing Multi-Model `model_name` (`mmc_kv_event_publisher.cpp:208-224`)**: `KvEventPublisher::BuildEvent()` hard-assigns `event.modelName = config_.modelName;` (`L213`). On a shared multi-model MemCache pool where `ock.mmc.kv_events.model_name =` is left empty, every published KV event emits `model_name = nil/""`, breaking multi-model prefix indexing.
- **Why QA Missed It**: Standard drain QA either disables `ock.mmc.kv_events.enable`, inspects only post-drain metadata steadystate without subscribing to ZMQ `:5557` during active drain, or pins a single `model_name` in single-model tests.

---

## 2. Agent Execution Contract

### Non-Interactive Pre-Flight Checks

```bash
set -euo pipefail

MEMCACHE_REPO="${MEMCACHE_REPO:-$PWD}"
git -C "${MEMCACHE_REPO}" rev-parse --is-inside-work-tree >/dev/null
REPO_SHA="$(git -C "${MEMCACHE_REPO}" rev-parse --short HEAD)"
echo "MEMCACHE_REPO=${MEMCACHE_REPO} HEAD=${REPO_SHA}"
python3 --version

if [[ "${RUN_TRACK_A:-0}" == "1" ]]; then
  command -v curl >/dev/null || { echo "ENV_SETUP_ERROR: missing curl"; exit 2; }
  python3 -c "import zmq, msgpack" 2>/dev/null \
    || { echo "ENV_SETUP_ERROR: Track A live capture requires pyzmq + msgpack (pip install pyzmq msgpack)"; exit 2; }
  META_HTTP="${META_HTTP:-http://10.0.0.10:8000}"
  curl -fsS --max-time 5 "${META_HTTP}/api/v1/capacity/usage" >/dev/null \
    || { echo "ENV_SETUP_ERROR: MetaService unreachable at ${META_HTTP}"; exit 2; }
fi
```

### Strict Safety Guardrails

1. **NEVER** `git push` to `Ascend/memcache` or modify upstream branches.
2. **NEVER** print or log API tokens, credentials, internal cluster IPs, or personal identifiers.
3. On Track A, always terminate background ZMQ capture processes and cancel unfinished drain jobs on exit.

---

## 3. Complete Pure Config Files

All `.conf` files below are 100% pure and schema-valid against `Ascend/memcache@55d17626` and `c602c110` (note: `ock.mmc.kv_events.transport = 0` is `KV_EVENT_TRANSPORT::ZMQ`, the only valid transport value on `55d17626`; `ock.mmc.kv_events.model_name =` is intentionally empty to reproduce the multi-model pool defect).

```bash
WORKDIR="$(mktemp -d /tmp/mc3_repro.XXXXXX)"
mkdir -p "${WORKDIR}/conf"

cat <<'EOF' > "${WORKDIR}/conf/mmc-meta.conf"
ock.mmc.meta_service_url = tcp://10.0.0.10:5000
ock.mmc.meta_service.config_store_url = tcp://10.0.0.10:6000
ock.mmc.meta_service.metrics_url = http://10.0.0.10:8000
ock.mmc.kv_events.enable = true
ock.mmc.kv_events.transport = 0
ock.mmc.kv_events.endpoint = tcp://10.0.0.10:5557
ock.mmc.kv_events.model_name =
ock.mmc.kv_events.block_size = 128
ock.mmc.kv_events.hash_as_int = true
ock.mmc.log_level = info
EOF

cat <<'EOF' > "${WORKDIR}/conf/mmc-local.conf"
ock.mmc.meta_service_url = tcp://10.0.0.10:5000
ock.mmc.local_service.config_store_url = tcp://10.0.0.10:6000
ock.mmc.local_service.protocol = device_rdma
ock.mmc.local_service.deployment_mode = standalone
ock.mmc.local_service.world_size = 16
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

1. Start MetaService with `mmc-meta.conf` (`ock.mmc.kv_events.enable = true`, `endpoint = tcp://<META_IP>:5557`, `model_name =` empty) and at least 2 LocalService providers (on A5, switch `protocol = device_urma`).
2. Populate at least `16+` KV blocks on retiring node `SRC_LABEL` (e.g., keys prefixed `DeepSeek-V4.1-Flash@vllm@...`).

### Step A1: Start Live ZMQ Event Subscriber & Trigger Drain Concurrently

If `aower/memcache!5` is checked out, use `tools/repro_drain_baseline/15_mc3_zmq_removed_before_stored_and_nomodel/capture_zmq_events.py`; otherwise the standalone subscriber below decodes the exact `mmc_kv_event.h` (`EmitEventMapFields`) msgpack wire format:

```bash
set -euo pipefail
export META_HTTP="${META_HTTP:-http://10.0.0.10:8000}"        # K8s MindIE-Motor: http://<KVS_MASTER_IP>:50090
export ZMQ_ENDPOINT="${ZMQ_ENDPOINT:-tcp://10.0.0.10:5557}"
export SRC_LABEL="${SRC_LABEL:-hccs0-node01}"
export CAPTURE_SEC="${CAPTURE_SEC:-25}"

# 1. Start live ZMQ subscriber in background (writes capture log to /tmp/mc3_zmq.log)
python3 - "${ZMQ_ENDPOINT}" "${CAPTURE_SEC}" > /tmp/mc3_zmq.log 2>&1 <<'PY' &
import sys, time, msgpack, zmq
endpoint, duration = sys.argv[1], float(sys.argv[2])
ctx = zmq.Context()
sock = ctx.socket(zmq.SUB)
sock.connect(endpoint)
sock.setsockopt(zmq.SUBSCRIBE, b"")
poller = zmq.Poller()
poller.register(sock, zmq.POLLIN)
seen, empty_model, total = {}, 0, 0
deadline = time.monotonic() + duration
try:
    while time.monotonic() < deadline:
        if sock not in dict(poller.poll(250)):
            continue
        batch = msgpack.unpackb(sock.recv_multipart()[-1], raw=False)
        for ev in batch.get("events", []):
            total += 1
            et = str(ev.get("event_type", "")).lower()
            bk = str(ev.get("backend_id", ""))
            mn = ev.get("model_name")
            if et != "cleared" and not mn:
                empty_model += 1
            for k in ev.get("object_keys") or []:
                seen.setdefault(str(k), []).append((et, bk, mn))
finally:
    sock.close(); ctx.term()
inv = mbb = 0
for k, seq in seen.items():
    ts = [s[0] for s in seq]
    if "removed" in ts and "stored" in ts:
        if ts.index("removed") < ts.index("stored"):
            inv += 1
            if inv <= 5:
                print(f"  [INVERSION] key={k} order={seq}")
        else:
            mbb += 1
print(f"[MC-3] Captured total_events={total}, relocated_keys={inv + mbb}, "
      f"removed_before_stored={inv}, stored_before_removed={mbb}, empty_model_name={empty_model}")
if total == 0 or (inv + mbb) == 0:
    print("  verdict=ENV_SETUP_ERROR (no relocated KV events captured during window)")
    sys.exit(2)
if inv > 0 or empty_model > 0:
    print("  verdict=FAIL_BUG_REPRODUCED")
    sys.exit(1)
print("  verdict=PASS_FIXED")
sys.exit(0)
PY
ZMQ_PID=$!
sleep 2

# 2. Submit drain while subscriber is listening
PAYLOAD=$(SRC_LABEL="${SRC_LABEL}" python3 -c 'import json,os; print(json.dumps({"node_label":os.environ["SRC_LABEL"],"max_concurrency":8}))')
RESP=$(curl -fsS -X POST "${META_HTTP}/api/v1/drain_jobs" -H "Content-Type: application/json" -d "${PAYLOAD}")
echo "${RESP}" | python3 -m json.tool
DRAIN_ID=$(echo "${RESP}" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("drain_id",""))')
test -n "${DRAIN_ID}" || { kill "${ZMQ_PID}" 2>/dev/null || true; echo "ENV_SETUP_ERROR: empty drain_id"; exit 2; }

# 3. Wait for subscriber completion and inspect verdict
set +e
wait "${ZMQ_PID}"
ZMQ_RC=$?
set -e
cat /tmp/mc3_zmq.log
echo "ZMQ_CAPTURE_RC=${ZMQ_RC}"
```

---

## 5. Track B — 1-Second Deterministic Local/CPU Reproduction

### Option B1: Using Repro PR Branch (`aower/memcache!5` @ `7b98a729`)

```bash
# Against baseline Ascend/memcache@55d17626 (exits 1 -> BUG_REPRODUCED)
python3 tools/repro_drain_baseline/run_memcache_repro.py --env all --bug 15 --repo /path/to/memcache_55d17626 --validate-configs

# Direct script call (identical check)
python3 tools/repro_drain_baseline/15_mc3_zmq_removed_before_stored_and_nomodel/capture_zmq_events.py --audit-repo /path/to/memcache_55d17626

# Against Scheme 2++ (c602c110, exits 0 -> FIXED_ON_SCHEME2)
python3 tools/repro_drain_baseline/run_memcache_repro.py --env all --bug 15 --repo /path/to/memcache_scheme2 --validate-configs
```

### Option B2: Standalone Fallback (Works on Raw `Ascend/memcache@55d17626` Without Fork Branch)

```bash
python3 - "${MEMCACHE_REPO:-$PWD}" <<'PY'
import pathlib, sys

repo = pathlib.Path(sys.argv[1]).resolve()
meta_cpp = repo / "src/memcache/csrc/meta_service/mmc_meta_manager.cpp"
pub_cpp = repo / "src/memcache/csrc/kv_event/mmc_kv_event_publisher.cpp"
if not (meta_cpp.exists() and pub_cpp.exists()):
    print(f"ENV_SETUP_ERROR: missing source files under {repo}", file=sys.stderr)
    sys.exit(2)

meta_lines = meta_cpp.read_text(encoding="utf-8", errors="replace").splitlines()
start = next((i for i, ln in enumerate(meta_lines) if "MmcMetaManager::MoveBlob(" in ln and not ln.strip().endswith(";")), -1)
if start < 0:
    print("ENV_SETUP_ERROR: MoveBlob definition not found", file=sys.stderr)
    sys.exit(2)
stored_line = removed_line = -1
for i in range(start, min(len(meta_lines), start + 80)):
    if "KvEventStored(" in meta_lines[i] and stored_line == -1:
        stored_line = i + 1
    if "KvEventRemoved(" in meta_lines[i] and removed_line == -1:
        removed_line = i + 1
    if i > start + 5 and meta_lines[i].startswith("}"):
        break
inverted = (removed_line > 0 and stored_line > 0 and removed_line < stored_line)

pub_lines = pub_cpp.read_text(encoding="utf-8", errors="replace").splitlines()
build_idx = next((i for i, ln in enumerate(pub_lines) if "KvEventPublisher::BuildEvent(" in ln), -1)
if build_idx < 0:
    print("ENV_SETUP_ERROR: BuildEvent definition not found", file=sys.stderr)
    sys.exit(2)
snippet = "\n".join(pub_lines[build_idx : build_idx + 25])
has_dynamic = "ResolveDynamicEventModelName(" in snippet
assign_line = next((build_idx + 1 + o for o, ln in enumerate(pub_lines[build_idx : build_idx + 25]) if "event.modelName =" in ln), build_idx + 1)

print(f"[MC-3] repo={repo}")
print(f"  [1.MoveBlob Event Order] mmc_meta_manager.cpp: KvEventRemoved@L{removed_line}, KvEventStored@L{stored_line} -> "
      + ("FAIL_REMOVED_BEFORE_STORED (100% dark-cache routing window)" if inverted else "PASS_MAKE_BEFORE_BREAK (STORED strictly before REMOVED)"))
print(f"  [2.Multi-Model Event model_name] mmc_kv_event_publisher.cpp:L{assign_line} -> "
      + ("PASS_DYNAMIC_EXTRACTION (ResolveDynamicEventModelName enabled)" if has_dynamic else "FAIL_EMPTY_MODEL_NAME (static config_.modelName only -> nil on shared multi-model pool)"))
fail = inverted or (not has_dynamic)
print("  verdict=" + ("FAIL_BUG_REPRODUCED (MC-3 break-before-make + empty multi-model event)" if fail else "PASS_FIXED (C-N01 Make-Before-Break + dynamic model_name)"))
sys.exit(1 if fail else 0)
PY
```

---

## 6. Programmatic PASS/FAIL Oracle

| Verdict | Exit Code | Track B Stdout Regex | Track A Live ZMQ Regex |
| --- | --- | --- | --- |
| **`BUG_REPRODUCED`** (Baseline `55d17626`) | `1` | `KvEventRemoved@L3794, KvEventStored@L3797 -> FAIL_REMOVED_BEFORE_STORED` **AND** `FAIL_EMPTY_MODEL_NAME` **AND** `verdict=FAIL_BUG_REPRODUCED` | `removed_before_stored=[1-9][0-9]*` **OR** `empty_model_name=[1-9][0-9]*` (with `relocated_keys=[1-9][0-9]*`) **AND** `verdict=FAIL_BUG_REPRODUCED` |
| **`FIXED_ON_SCHEME2`** (PR `!1` + `!2` @ `c602c110`) | `0` | `KvEventRemoved@L3797, KvEventStored@L3794 -> PASS_MAKE_BEFORE_BREAK` **AND** `PASS_DYNAMIC_EXTRACTION` **AND** `verdict=PASS_FIXED` | `relocated_keys=[1-9][0-9]*` **AND** `removed_before_stored=0` **AND** `empty_model_name=0` **AND** `verdict=PASS_FIXED` |
| **`ENV_SETUP_ERROR`** | `>= 2` | `ENV_SETUP_ERROR\|missing source files` | `total_events=0` **OR** `relocated_keys=0` **OR** `requires pyzmq` (do **NOT** treat `total_events=0` as `FIXED_ON_SCHEME2`!) |

### Verbatim Expected Outputs

```text
# Baseline 55d17626 (RC=1 -> BUG_REPRODUCED)
[MC-3] repo=.../memcache
  [1.MoveBlob Event Order] mmc_meta_manager.cpp: KvEventRemoved@L3794, KvEventStored@L3797 -> FAIL_REMOVED_BEFORE_STORED (100% dark-cache routing window)
  [2.Multi-Model Event model_name] mmc_kv_event_publisher.cpp:L213 -> FAIL_EMPTY_MODEL_NAME (static config_.modelName only -> nil on shared multi-model pool)
  verdict=FAIL_BUG_REPRODUCED (MC-3 break-before-make + empty multi-model event)

# Scheme 2++ c602c110 (RC=0 -> FIXED_ON_SCHEME2)
[MC-3] repo=.../memcache
  [1.MoveBlob Event Order] mmc_meta_manager.cpp: KvEventRemoved@L3797, KvEventStored@L3794 -> PASS_MAKE_BEFORE_BREAK (STORED strictly before REMOVED)
  [2.Multi-Model Event model_name] mmc_kv_event_publisher.cpp:L214 -> PASS_DYNAMIC_EXTRACTION (ResolveDynamicEventModelName enabled)
  verdict=PASS_FIXED (C-N01 Make-Before-Break + dynamic model_name)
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
  -b "mc3" \
  --kvs-url "${META_HTTP:-http://10.0.0.10:8000}" \
  ${DRAIN_ID:+--drain-id "${DRAIN_ID}"} \
  ${WORKDIR:+--local-config-dir "${WORKDIR}/conf"} \
  -o /tmp/repro_evidence
```

### Clean Teardown

```bash
[[ -n "${ZMQ_PID:-}" ]] && kill "${ZMQ_PID}" 2>/dev/null || true
if [[ -n "${DRAIN_ID:-}" && -n "${META_HTTP:-}" ]]; then
  CANCEL_BODY=$(DRAIN_ID="${DRAIN_ID}" python3 -c 'import json,os; print(json.dumps({"drain_id":os.environ["DRAIN_ID"]}))')
  curl -sS -X POST "${META_HTTP}/api/v1/drain_jobs/cancel" -H "Content-Type: application/json" -d "${CANCEL_BODY}" || true
fi
rm -rf "${WORKDIR:-/tmp/mc3_repro_none}" /tmp/mc3_zmq.log
command -v npu-smi >/dev/null && npu-smi info || true
```

---

## 8. If Blocked — Escalation Handoff

See **[`AGENT_HANDOFF.md`](./AGENT_HANDOFF.md)** (`https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/AGENT_HANDOFF.md`) and generate this 6-field blocker dump:

```bash
TS="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="/tmp/escalation_mc3_${TS}.md"
cat <<EOF > "${OUT_FILE}"
# Escalation Packet — Bug #15 (MC-3)

1. **Bug ID & Environment**: MC-3 (Bug #15) | env=${ENV_TYPE:-a3} | uname=$(uname -srm)
2. **Repo & Commit SHA**: repo=${MEMCACHE_REPO:-$PWD} | head=$(git -C "${MEMCACHE_REPO:-$PWD}" rev-parse HEAD 2>/dev/null || echo "N/A")
3. **Failing Step & Exact Command**: ${FAILED_STEP:-<fill_step>} — \`${FAILED_CMD:-<fill_cmd>}\`
4. **Exit Code & Verbatim Output**: rc=${FAILED_RC:-<rc>}
\`\`\`text
${FAILED_OUTPUT:-<paste_last_60_lines_of_stdout_stderr>}
\`\`\`
5. **Active Config Snapshot (Redacted)**: see \`repro_evidence_${ENV_TYPE:-a3}_mc3_*.tar.gz\` and \`/tmp/mc3_zmq.log\`
6. **Evidence Archive & Escalation Target**:
   - Remote agent / PR relay: post summary comment on \`aower/memcache!5\` (\`https://gitcode.com/aower/memcache/pull/5\`)
   - Local Antigravity peer: copy to \`/Users/aower/Desktop/aiInfra/kv_product/pr1622-kv-migration-review/repro-playbook-2026-12-17/escalations/\` and reference main conversation \`a4f2b99d-22cd-4a97-b7ad-dd083a35c9af\`
EOF
echo "Escalation packet written to ${OUT_FILE}"
```

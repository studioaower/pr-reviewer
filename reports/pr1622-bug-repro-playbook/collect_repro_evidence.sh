#!/usr/bin/env bash
# Copyright (c) 2026 MindIE-Motor / MemCache Repro Evidence Collector
# Collects Pod Events, preStop logs, NodeManager/Controller logs, MetaService REST
# drain/capacity JSON snapshots, and sanitized user_config.json / mmc-local-*.conf
# into a shareable repro_evidence_<env>_<bug>_<ts>.tar.gz archive.

set -uo pipefail

NAMESPACE="mindie"
ENV_TYPE="a3"
BUG_ID="all"
TARGET_POD=""
CONTROLLER_POD=""
KVS_POD=""
KVS_URL=""
DRAIN_ID=""
SINCE="30m"
OUTPUT_DIR="."
KEEP_RAW_IP="false"
LOCAL_CONFIG_DIR=""

usage() {
    cat <<'EOF'
Usage: collect_repro_evidence.sh [OPTIONS]

Collect K8s events, preStop/NodeManager/Controller logs, MetaService REST JSONs
(/api/v1/drain_jobs/query, /api/v1/capacity/segment_remaining, etc.), and sanitized
user_config.json / mmc-local-*.conf into repro_evidence_<env>_<bug>_<ts>.tar.gz.

Options:
  -n, --namespace <ns>          Kubernetes namespace (default: mindie)
  -e, --env <a3|a5>             Target hardware profile: a3 or a5 (default: a3)
  -b, --bug <bug_id>            Bug tag for archive naming (default: all)
  -p, --pod <pod_name>          Specific retiring Engine Pod name (auto-discovered if omitted)
      --controller-pod <pod>    Controller Pod name (auto-discovered via app=mindie-motor-controller)
      --kvs-pod <pod>           MemCache MetaService Pod name (auto-discovered via app=mindie-motor-kv-store)
      --kvs-url <url>           Direct MetaService HTTP URL, e.g. http://<host>:50090
      --drain-id <uuid>         Specific drain_id to query via /api/v1/drain_jobs/query
      --since <duration>        kubectl logs --since window (default: 30m)
      --local-config-dir <dir>  Optional local directory with user_config.json / mmc-local*.conf
  -o, --output-dir <dir>        Output directory for tarball (default: .)
      --keep-raw-ip             Do not redact IPv4 addresses (secrets/tokens are ALWAYS redacted)
  -h, --help                    Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        -n|--namespace)      NAMESPACE="${2:-}"; shift 2 ;;
        -e|--env)            ENV_TYPE="${2:-}"; shift 2 ;;
        -b|--bug)            BUG_ID="${2:-}"; shift 2 ;;
        -p|--pod)            TARGET_POD="${2:-}"; shift 2 ;;
        --controller-pod)    CONTROLLER_POD="${2:-}"; shift 2 ;;
        --kvs-pod)           KVS_POD="${2:-}"; shift 2 ;;
        --kvs-url)           KVS_URL="${2:-}"; shift 2 ;;
        --drain-id)          DRAIN_ID="${2:-}"; shift 2 ;;
        --since)             SINCE="${2:-}"; shift 2 ;;
        --local-config-dir)  LOCAL_CONFIG_DIR="${2:-}"; shift 2 ;;
        -o|--output-dir)     OUTPUT_DIR="${2:-}"; shift 2 ;;
        --keep-raw-ip)       KEEP_RAW_IP="true"; shift ;;
        -h|--help)           usage; exit 0 ;;
        *)
            echo "ERROR: Unknown argument: $1" >&2
            usage >&2
            exit 2
            ;;
    esac
done

case "$ENV_TYPE" in
    a3|a5|A3|A5) ENV_TYPE=$(printf '%s' "$ENV_TYPE" | tr '[:upper:]' '[:lower:]') ;;
    *)
        echo "ERROR: --env must be 'a3' or 'a5' (got '${ENV_TYPE}')" >&2
        exit 2
        ;;
esac

if [[ -n "$DRAIN_ID" ]] && [[ ! "$DRAIN_ID" =~ ^[A-Za-z0-9._-]+$ ]]; then
    echo "ERROR: --drain-id must match ^[A-Za-z0-9._-]+$ (got '${DRAIN_ID}')" >&2
    exit 2
fi

SAFE_BUG_ID=$(printf '%s' "$BUG_ID" | tr -cs 'A-Za-z0-9._-' '_' | sed 's/^_//; s/_$//')
[[ -z "$SAFE_BUG_ID" ]] && SAFE_BUG_ID="all"

TS_UTC=$(date -u +"%Y%m%d_%H%M%S")
TS_ISO_UTC=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
TS_PST=$(TZ="America/Los_Angeles" date +"%Y-%m-%d %H:%M:%S %Z" 2>/dev/null || echo "$TS_ISO_UTC")

mkdir -p "$OUTPUT_DIR"
BUNDLE_NAME="repro_evidence_${ENV_TYPE}_${SAFE_BUG_ID}_${TS_UTC}"
STAGE_DIR=$(mktemp -d "${TMPDIR:-/tmp}/${BUNDLE_NAME}.XXXXXX")
WORK_DIR="${STAGE_DIR}/${BUNDLE_NAME}"
TAR_PATH="${OUTPUT_DIR%/}/${BUNDLE_NAME}.tar.gz"

cleanup() {
    rm -rf "$STAGE_DIR"
}
trap cleanup EXIT

mkdir -p \
    "${WORK_DIR}/01_cluster_env" \
    "${WORK_DIR}/02_pod_describe_and_prestop" \
    "${WORK_DIR}/03_nodemanager_and_controller_logs" \
    "${WORK_DIR}/04_metaservice_rest_and_logs" \
    "${WORK_DIR}/05_sanitized_configs"

log_info() {
    printf '[collect] %s\n' "$*"
}

# Sanitize secrets/tokens ALWAYS; redact non-loopback IPv4 addresses unless --keep-raw-ip is set.
sanitize_file() {
    local file_path="$1"
    [[ ! -f "$file_path" ]] && return 0
    if command -v python3 >/dev/null 2>&1; then
        python3 - "$file_path" "$KEEP_RAW_IP" <<'PYEOF'
import re
import sys
from pathlib import Path

path = Path(sys.argv[1])
keep_ip = sys.argv[2].lower() == "true"
try:
    text = path.read_text(encoding="utf-8", errors="replace")
except OSError:
    sys.exit(0)

# Always redact credentials, bearer tokens, passwords, and API keys
secret_patterns = [
    (re.compile(r'(?i)(authorization\s*[:=]\s*(?:bearer|basic)\s+)[^\s"\'<>]+'), r'\1<REDACTED_SECRET>'),
    (re.compile(r'(?i)((?:auth_token|access_token|api_key|api_token|secret_key|password|passwd|private_key)\s*[:=]\s*["\']?)[^\s"\',;]+'), r'\1<REDACTED_SECRET>'),
    (re.compile(r'(?i)("?(?:token|secret|password|passwd|api_key|access_key)"?\s*:\s*")[^"]+(")'), r'\1<REDACTED_SECRET>\2'),
]
for pat, repl in secret_patterns:
    text = pat.sub(repl, text)

if not keep_ip:
    ipv4_pat = re.compile(r'\b(?!127\.0\.0\.1\b)(?!0\.0\.0\.0\b)(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b')
    # Preserve semantic version numbers like 1.5.0 or 26.1.0 (only 3-dot IPv4 matched above)
    text = ipv4_pat.sub('<REDACTED_IP>', text)

path.write_text(text, encoding="utf-8")
PYEOF
    else
        # POSIX sed fallback when python3 is unavailable
        sed -E -i.bak \
            -e 's/([Tt][Oo][Kk][Ee][Nn]|[Ss][Ee][Cc][Rr][Ee][Tt]|[Pp][Aa][Ss][Ss][Ww][Oo][Rr][Dd])([[:space:]]*[:=][[:space:]]*["'\'']?)[^[:space:]"'\'',;]+/\1\2<REDACTED_SECRET>/g' \
            "$file_path" 2>/dev/null || true
        rm -f "${file_path}.bak"
    fi
}

fetch_kvs_endpoint() {
    local endpoint="$1"
    local out_file="$2"
    if [[ -n "$KVS_URL" ]] && command -v curl >/dev/null 2>&1; then
        curl --noproxy "*" -fsS --connect-timeout 5 --max-time 10 "${KVS_URL%/}${endpoint}" \
            > "$out_file" 2>"${out_file}.err" || true
        if [[ -s "$out_file" ]]; then
            rm -f "${out_file}.err"
            return 0
        fi
    fi
    if [[ -n "$KVS_POD" ]] && command -v kubectl >/dev/null 2>&1; then
        kubectl -n "$NAMESPACE" exec "$KVS_POD" -- bash -c \
            'curl --noproxy "*" -fsS --connect-timeout 5 --max-time 10 "http://${POD_IP:-127.0.0.1}:50090$1"' \
            _ "$endpoint" \
            > "$out_file" 2>"${out_file}.err" || true
        if [[ -s "$out_file" ]]; then
            rm -f "${out_file}.err"
            return 0
        fi
    fi
    if [[ ! -s "$out_file" ]]; then
        printf '{"collected": false, "endpoint": "%s", "note": "MetaService HTTP unreachable or --kvs-url/--kvs-pod unavailable"}\n' "$endpoint" > "$out_file"
    fi
    rm -f "${out_file}.err"
}

HAS_KUBECTL="false"
if command -v kubectl >/dev/null 2>&1; then
    HAS_KUBECTL="true"
fi

log_info "Starting evidence collection | env=${ENV_TYPE} ns=${NAMESPACE} bug=${SAFE_BUG_ID}"

# ---------------------------------------------------------------------------
# 1. Auto-discover Pods (when kubectl is available)
# ---------------------------------------------------------------------------
if [[ "$HAS_KUBECTL" == "true" ]]; then
    if [[ -z "$CONTROLLER_POD" ]]; then
        CONTROLLER_POD=$(kubectl -n "$NAMESPACE" get pod -l app=mindie-motor-controller -o jsonpath='{.items[0].metadata.name}' 2>/dev/null || true)
    fi
    if [[ -z "$KVS_POD" ]]; then
        KVS_POD=$(kubectl -n "$NAMESPACE" get pod -l app=mindie-motor-kv-store -o jsonpath='{.items[0].metadata.name}' 2>/dev/null || true)
    fi
    if [[ -z "$TARGET_POD" ]]; then
        TARGET_POD=$(kubectl -n "$NAMESPACE" get pod -l app=mindie-server -o jsonpath='{.items[0].metadata.name}' 2>/dev/null || true)
    fi
    if [[ -z "$TARGET_POD" ]]; then
        TARGET_POD=$(kubectl -n "$NAMESPACE" get pods --no-headers 2>/dev/null | awk '/prefill|decode|engine|vllm/ {print $1; exit}' || true)
    fi
    log_info "Discovered pods | engine=${TARGET_POD:-<none>} controller=${CONTROLLER_POD:-<none>} kvs=${KVS_POD:-<none>}"
else
    log_info "kubectl not found in PATH; skipping live K8s queries (local config/curl collection still active)"
fi

# ---------------------------------------------------------------------------
# 2. Cluster Environment, Events, and NPU State
# ---------------------------------------------------------------------------
if [[ "$HAS_KUBECTL" == "true" ]]; then
    kubectl get nodes -o wide --show-labels \
        > "${WORK_DIR}/01_cluster_env/nodes_wide.txt" 2>&1 || true
    kubectl -n "$NAMESPACE" get pods,svc,deploy -o wide \
        > "${WORK_DIR}/01_cluster_env/pods_svc_deploy.txt" 2>&1 || true
    kubectl -n "$NAMESPACE" get events --sort-by=.lastTimestamp \
        > "${WORK_DIR}/01_cluster_env/k8s_events.txt" 2>&1 || true
fi

if command -v npu-smi >/dev/null 2>&1; then
    npu-smi info > "${WORK_DIR}/01_cluster_env/npu_smi_info.txt" 2>&1 || true
elif [[ "$HAS_KUBECTL" == "true" && -n "$TARGET_POD" ]]; then
    kubectl -n "$NAMESPACE" exec "$TARGET_POD" -- npu-smi info \
        > "${WORK_DIR}/01_cluster_env/npu_smi_info.txt" 2>&1 || true
else
    echo "npu-smi not available in current collection host" > "${WORK_DIR}/01_cluster_env/npu_smi_info.txt"
fi

if [[ "$ENV_TYPE" == "a5" && "$HAS_KUBECTL" == "true" && -n "$TARGET_POD" ]]; then
    kubectl -n "$NAMESPACE" exec "$TARGET_POD" -- bash -c \
        'ls -la /run/mindie-motor/memcache 2>&1 || echo "/run/mindie-motor/memcache absent"' \
        > "${WORK_DIR}/01_cluster_env/a5_provider_locks.txt" 2>&1 || true
fi

# ---------------------------------------------------------------------------
# 3. Target Engine Pod Describe, PreStop Logs, and Highlights
# ---------------------------------------------------------------------------
HIGHLIGHT_REGEX='\[prestop\]|prepare-exit|decommission|KV drain|migration_failed|migration_completed|skipped_keys|different drain UUID|503|Timeout|-3106|kv_load_failure|HCOM|ValueError|RuntimeError|MMC_NOT_ENOUGH_MEMORY|ASCEND_GLOBAL_RESOURCE_CONFIG|FailedPreStopHook|Standalone'

if [[ "$HAS_KUBECTL" == "true" && -n "$TARGET_POD" ]]; then
    kubectl -n "$NAMESPACE" describe pod "$TARGET_POD" \
        > "${WORK_DIR}/02_pod_describe_and_prestop/target_pod_describe.txt" 2>&1 || true
    kubectl -n "$NAMESPACE" logs "$TARGET_POD" --since="$SINCE" \
        > "${WORK_DIR}/02_pod_describe_and_prestop/target_pod_logs.log" 2>&1 || true
    kubectl -n "$NAMESPACE" logs "$TARGET_POD" --previous --tail=500 \
        > "${WORK_DIR}/02_pod_describe_and_prestop/target_pod_logs_previous.log" 2>&1 || true

    grep -nE -- "$HIGHLIGHT_REGEX" \
        "${WORK_DIR}/02_pod_describe_and_prestop/target_pod_logs.log" \
        "${WORK_DIR}/02_pod_describe_and_prestop/target_pod_logs_previous.log" \
        > "${WORK_DIR}/02_pod_describe_and_prestop/prestop_highlights.log" 2>/dev/null || true

    # Try collecting in-container NodeManager file logs if MOTOR_LOG_PATH is populated
    kubectl -n "$NAMESPACE" exec "$TARGET_POD" -- bash -c '
        if [ -n "${MOTOR_LOG_PATH:-}" ] && [ -d "${MOTOR_LOG_PATH}" ]; then
            find "${MOTOR_LOG_PATH}" -maxdepth 3 -type f -name "*.log" 2>/dev/null | sort | while read -r f; do
                echo "====== ${f} (tail -n 200) ======"
                tail -n 200 "$f" 2>/dev/null || true
            done
        else
            echo "MOTOR_LOG_PATH unset or directory not found in container"
        fi
    ' > "${WORK_DIR}/03_nodemanager_and_controller_logs/nodemanager_file_logs.log" 2>&1 || true
fi

# ---------------------------------------------------------------------------
# 4. Controller Logs & Migration Highlights
# ---------------------------------------------------------------------------
if [[ "$HAS_KUBECTL" == "true" && -n "$CONTROLLER_POD" ]]; then
    kubectl -n "$NAMESPACE" logs "$CONTROLLER_POD" --since="$SINCE" \
        > "${WORK_DIR}/03_nodemanager_and_controller_logs/controller_logs.log" 2>&1 || true
    grep -nE 'kv_migration|scale_in|FaultManager|drain|migration_failed|prepare-exit|prefill|decode|target|503|timeout|ERROR|WARNING' \
        "${WORK_DIR}/03_nodemanager_and_controller_logs/controller_logs.log" \
        > "${WORK_DIR}/03_nodemanager_and_controller_logs/controller_migration_highlights.log" 2>/dev/null || true
fi

# ---------------------------------------------------------------------------
# 5. MetaService REST Snapshots (/api/v1/drain_jobs/query, capacity, etc.) & Logs
# ---------------------------------------------------------------------------
if [[ "$HAS_KUBECTL" == "true" && -n "$KVS_POD" ]]; then
    kubectl -n "$NAMESPACE" logs "$KVS_POD" --since="$SINCE" \
        > "${WORK_DIR}/04_metaservice_rest_and_logs/metaservice_logs.log" 2>&1 || true
fi

fetch_kvs_endpoint "/health" "${WORK_DIR}/04_metaservice_rest_and_logs/health.json"
fetch_kvs_endpoint "/kv_events/status" "${WORK_DIR}/04_metaservice_rest_and_logs/kv_events_status.json"
fetch_kvs_endpoint "/api/v1/capacity/usage" "${WORK_DIR}/04_metaservice_rest_and_logs/capacity_usage.json"
fetch_kvs_endpoint "/api/v1/capacity/segment_remaining" "${WORK_DIR}/04_metaservice_rest_and_logs/segment_remaining.json"
fetch_kvs_endpoint "/api/v1/segments/status" "${WORK_DIR}/04_metaservice_rest_and_logs/segments_status.json"
fetch_kvs_endpoint "/api/v1/drain_jobs/query" "${WORK_DIR}/04_metaservice_rest_and_logs/drain_jobs_query.json"
fetch_kvs_endpoint "/metrics/summary" "${WORK_DIR}/04_metaservice_rest_and_logs/metrics_summary.txt"

if [[ -n "$DRAIN_ID" ]]; then
    SAFE_DID=$(printf '%s' "$DRAIN_ID" | tr -cs 'A-Za-z0-9._-' '_')
    fetch_kvs_endpoint "/api/v1/drain_jobs/query?drain_id=${DRAIN_ID}" \
        "${WORK_DIR}/04_metaservice_rest_and_logs/drain_job_${SAFE_DID}.json"
fi

# ---------------------------------------------------------------------------
# 6. Collect & Sanitize user_config.json / mmc-local-*.conf / Allowlisted Env
# ---------------------------------------------------------------------------
if [[ -n "$LOCAL_CONFIG_DIR" && -d "$LOCAL_CONFIG_DIR" ]]; then
    for f in user_config.json mmc-local-inprocess.conf mmc-local-standalone.conf mmc-local.conf mmc-meta.conf; do
        if [[ -f "${LOCAL_CONFIG_DIR}/${f}" ]]; then
            cp "${LOCAL_CONFIG_DIR}/${f}" "${WORK_DIR}/05_sanitized_configs/${f}"
        fi
    done
fi

save_pod_config() {
    local fname="$1"
    local tmp_file="${WORK_DIR}/05_sanitized_configs/.${fname}.pod.tmp"
    local dst_file="${WORK_DIR}/05_sanitized_configs/${fname}"
    if [[ -s "$tmp_file" ]]; then
        if [[ -s "$dst_file" ]]; then
            mv "$tmp_file" "${WORK_DIR}/05_sanitized_configs/pod_${fname}"
        else
            mv "$tmp_file" "$dst_file"
        fi
    else
        rm -f "$tmp_file"
    fi
}

if [[ "$HAS_KUBECTL" == "true" && -n "$TARGET_POD" ]]; then
    kubectl -n "$NAMESPACE" exec "$TARGET_POD" -- bash -c '
        for p in /usr/local/Ascend/Motor/conf/user_config.json /mnt/configmap/user_config.json; do
            if [ -f "$p" ]; then cat "$p"; exit 0; fi
        done
    ' > "${WORK_DIR}/05_sanitized_configs/.user_config.json.pod.tmp" 2>/dev/null || true
    save_pod_config "user_config.json"

    for conf in mmc-local-inprocess.conf mmc-local-standalone.conf; do
        kubectl -n "$NAMESPACE" exec "$TARGET_POD" -- bash -c '
            for p in "/usr/local/Ascend/Motor/conf/$1" "/mnt/configmap/kv_store_backends.memcache.$1"; do
                if [ -f "$p" ]; then cat "$p"; exit 0; fi
            done
        ' _ "$conf" > "${WORK_DIR}/05_sanitized_configs/.${conf}.pod.tmp" 2>/dev/null || true
        save_pod_config "$conf"
    done

    # Strict allowlist of non-secret runtime environment variables
    kubectl -n "$NAMESPACE" exec "$TARGET_POD" -- bash -c '
        env | grep -E "^(ASCEND_|MMC_|KV_|KVS_|MOTOR_|CONFIGMAP_PATH=|CONFIG_PATH=|POD_NAME=|POD_NAMESPACE=|ROLE=|ENGINE_TYPE=|VLLM_)" \
            | grep -viE "(TOKEN|SECRET|PASSWORD|PASSWD|PRIVATE_KEY|ACCESS_KEY)" \
            | sort
    ' > "${WORK_DIR}/05_sanitized_configs/.env_allowlist.txt.pod.tmp" 2>/dev/null || true
    save_pod_config "env_allowlist.txt"
fi

# Drop 0-byte placeholder config files that were not present
find "${WORK_DIR}/05_sanitized_configs" -type f -size 0 -delete 2>/dev/null || true

# ---------------------------------------------------------------------------
# 7. Sanitize ALL collected text files before packaging
# ---------------------------------------------------------------------------
log_info "Sanitizing collected files (keep_raw_ip=${KEEP_RAW_IP}, secrets always redacted)..."
while IFS= read -r -d '' f; do
    sanitize_file "$f"
done < <(find "$WORK_DIR" -type f -print0)

# ---------------------------------------------------------------------------
# 8. Build Human-Readable SUMMARY.txt & 00_manifest.json
# ---------------------------------------------------------------------------
count_sig() {
    local pat="$1"
    grep -rE --exclude='*_highlights.log' -- "$pat" \
        "${WORK_DIR}/02_pod_describe_and_prestop" \
        "${WORK_DIR}/03_nodemanager_and_controller_logs" \
        "${WORK_DIR}/04_metaservice_rest_and_logs" \
        "${WORK_DIR}/01_cluster_env/k8s_events.txt" 2>/dev/null | wc -l | tr -d ' '
}

cat <<EOF > "${WORK_DIR}/SUMMARY.txt"
======================================================================
MindIE-Motor / MemCache Repro Evidence Summary
======================================================================
Timestamp (UTC) : ${TS_ISO_UTC}
Timestamp (PST) : ${TS_PST}
Environment     : ${ENV_TYPE}
Namespace       : ${NAMESPACE}
Bug Tag         : ${SAFE_BUG_ID}
Target Pod      : ${TARGET_POD:-<none>}
Controller Pod  : ${CONTROLLER_POD:-<none>}
MetaService Pod : ${KVS_POD:-<none>}
Drain ID        : ${DRAIN_ID:-<none>}
IP Redacted     : $( [[ "$KEEP_RAW_IP" == "true" ]] && echo "NO (--keep-raw-ip)" || echo "YES (default safe sharing)" )

Key Failure Signature Hit Counts:
  - migration_failed            : $(count_sig 'migration_failed')
  - skipped_keys                : $(count_sig 'skipped_keys')
  - different drain UUID        : $(count_sig 'different drain UUID')
  - HTTP 503 / FailedPreStop    : $(count_sig 'status=503|HTTP 503|FailedPreStopHook')
  - -3106 / kv_load_failure     : $(count_sig '-3106|kv_load_failure')
  - ValueError / Standalone err : $(count_sig 'ValueError|A5 standalone')
  - MMC_NOT_ENOUGH_MEMORY / oom : $(count_sig 'MMC_NOT_ENOUGH_MEMORY|oom_keys')
  - Lease wait timeout          : $(count_sig 'Lease wait timeout')
======================================================================
EOF

if command -v python3 >/dev/null 2>&1; then
    python3 - "$WORK_DIR" "$TS_ISO_UTC" "$TS_PST" "$ENV_TYPE" "$NAMESPACE" "$SAFE_BUG_ID" \
        "$TARGET_POD" "$CONTROLLER_POD" "$KVS_POD" "$DRAIN_ID" "$KEEP_RAW_IP" <<'PYEOF'
import hashlib
import json
import sys
from pathlib import Path

work = Path(sys.argv[1])
files = []
for p in sorted(work.rglob("*")):
    if p.is_file() and p.name != "00_manifest.json":
        rel = str(p.relative_to(work))
        h = hashlib.sha256(p.read_bytes()).hexdigest()
        files.append({"path": rel, "bytes": p.stat().st_size, "sha256": h})

manifest = {
    "timestamp_utc": sys.argv[2],
    "timestamp_pst": sys.argv[3],
    "env": sys.argv[4],
    "namespace": sys.argv[5],
    "bug_id": sys.argv[6],
    "pods": {
        "engine": sys.argv[7] or None,
        "controller": sys.argv[8] or None,
        "kv_store": sys.argv[9] or None,
    },
    "drain_id": sys.argv[10] or None,
    "ip_redacted": sys.argv[11].lower() != "true",
    "secrets_redacted": True,
    "file_count": len(files),
    "files": files,
}
(work / "00_manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
PYEOF
fi

tar -C "$STAGE_DIR" -czf "$TAR_PATH" "$BUNDLE_NAME"
log_info "Evidence archive created successfully: ${TAR_PATH}"
cat "${WORK_DIR}/SUMMARY.txt"

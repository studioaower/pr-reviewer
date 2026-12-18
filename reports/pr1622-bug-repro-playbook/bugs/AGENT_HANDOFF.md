# Autonomous Agent Execution Contract & Escalation Handoff Protocol

本文档面向正在执行 PR `#1622` / `#1847`（`Ascend/MindIE-Motor@163d57c5` 与 `Ascend/memcache@55d17626`）缺陷复现的**外部或协同自动化编程 Agent**（如 Claude Code、Codex、Antigravity 或终端 Agent），明确以下两件事：
1. **自动化复现时的强制安全红线、3 态结果判定与止损规则**；
2. **遇到解决不了的阻塞/未知故障时，如何通过 3 条真实可行的通道联系主 Antigravity Agent 并移交零信息损失的诊断包**。

> **先说清楚架构现实（不虚构不存在的通道）**：
> 运行在不同机器或独立会话中的两个 Agent 之间**默认不存在跨主机内存共享、直连 Socket 或自动 Webhook**，且远程 A3/A5 实验机**无法向外 `git push` 提交代码**。因此，当你需要向主 Antigravity Agent 求助时，**切勿假装“已自动通知主 Agent”，也严禁尝试 `git push` 外推**，而必须严格按本文 **§四** 中的 3 条真实物理通道之一完成结构化交接——**首选通道 1（方式 B：纯 HTTPS 调用 GitCode 个人 Fork PR 评论双向接力，零 `git push`、零外部依赖）**，断网或同机场景则分别降级至通道 2（用户回传块 + `scp`）或通道 3（本地共享目录直投）。

---

## 一、Agent 执行契约与安全红线（执行前必读）

### 1.1 不可违反的 5 条安全红线

1. **严禁污染上游主仓、目标机禁 `git push` 外推**：绝对禁止向 `Ascend/MindIE-Motor` 或 `Ascend/memcache` 推送任何分支、创建上游 Issue/PR 或修改主干；**远程 A3/A5 实验机无法且禁止尝试 `git push` 外推**，所有阻塞交接与排查沟通一律走纯 HTTPS PR 评论双向接力（仅限个人 Fork `aower/MindIE-Motor!11` 与 `aower/memcache!5`）。
2. **严禁破坏集群既有业务**：所有 K8s 复现必须隔离在独立的临时命名空间内（如 `motor-ab-repro` 或 `repro-bug-<id>`），绝不修改、重启或删除其他已有命名空间、宿主机代理/路由或非本任务容器。
3. **非交互与有界超时**：禁止调用会挂死等待人工按键的交互式命令；所有 `kubectl`、`curl`、远程探测均须设置显式 `--timeout` / `--connect-timeout` / `--max-time`。
4. **退出必清理（Clean Teardown）**：复现成功或放弃后，务必执行清理命令（`bash delete.sh <ns>` 或 `kubectl delete ns <ns> --wait=true`）并核验 `npu-smi info` 无残留进程（仅当用户明确要求保留现场供 SSH 接管排查时，才保留临时命名空间并在升级报告 Field 6 中写明名称）。
5. **严禁泄露敏感信息**：在任何对外文档、升级报告、PR 评论或打包日志中，**严禁出现**未脱敏的私有/跳板机 IP、内部 SSH 别名、集群代号、Token/Password/Secret 以及个人称谓。务必优先使用 `collect_repro_evidence.sh` 默认脱敏模式（自动将非回环 IPv4 替换为 `<REDACTED_IP>`、将凭据替换为 `<REDACTED_SECRET>`）。

### 1.2 三态结果判定与「最多重试 2 次」止损规则

每执行完一个 Bug 复现手册，Agent 必须将结论严格归类为以下 3 态之一（**严禁把环境配置失败误判为 `BUG_REPRODUCED`**）：

| 状态枚举 | 判定条件 | Agent 后续动作 |
| :--- | :--- | :--- |
| **`BUG_REPRODUCED`** | 严格命中该 Bug `.md` 第 6 节的 **Baseline FAIL Oracle**（Track B 返回预期非零退出码 + 精确关键字；或 Track A 捕获目标源码触发的精确红字日志/HTTP/REST 响应）。 | 执行 `collect_repro_evidence.sh` 留证 → 清理临时资源 → 输出结构化成功汇总。 |
| **`FIXED_ON_SCHEME2`** | 在方案二++ 分支（`aower/MindIE-Motor!3/!4`、`aower/memcache!1/!2`）上严格命中 **Scheme 2 PASS Oracle**（退出码 `0` + 目标指标达标）。 | 保存对比日志 → 清理临时资源 → 输出基线 vs 方案二++ 对照结论。 |
| **`ENV_SETUP_ERROR` / `BLOCKED`** | 镜像拉取失败、驱动/CANN/PyTorch ABI 报错、K8s 权限/Volcano 调度挂起、代码版本与预期基线不符，或出现两套 Oracle 均未覆盖的未知报错。 | **先执行 §二 5 项自查**；针对同一根因**最多尝试 2 次**定向修复。若 2 次后仍未解决，**立即止损**——禁止循环重试或魔改业务源码伪造结果，马上执行 **§三 取证转储** + **§四 升级交接**！ |

---

## 二、升级前 30 秒高频伪阻塞自查表（避免误报）

在触发升级前，请先核对以下 5 个最高频的已知环境陷阱：

| 现象 | 真实原因 | 30 秒自救方案 |
| :--- | :--- | :--- |
| A3 standalone 模式下 `LocalService` 启动失败或容量为 0 | 上游 `163d57c5` 的 `examples/deployer/startup/roles/kv_store_backends/memcache/mmc-local-standalone.conf` 默认 `ock.mmc.local_service.dram.size = 0GB` | 将 `mmc-local-standalone.conf` 中 `dram.size` 改为 `16GB`（`mmc-local-inprocess.conf` 仍保持 `0GB` + `device_sdma`）。 |
| A5 复现 Bug `#09` 时被质疑 `ASCEND_GLOBAL_RESOURCE_CONFIG` 格式不规范 | 上游 `163d57c5` 官方文档使用 JSON 数组格式而非裸字符串 | 统一使用 `{"comm_resource_config.protocol_desc":["ub_rtp:device"]}`（UBOE 为 `["uboe:device"]`）。 |
| Linux（openEuler / Ubuntu 20.04，glibc < 2.34）编译 MemCache C++ 复现器报 `std::system_error` 或 pthread 链接错 | `mmc_configuration.cpp` 依赖 `std::mutex` 需显式链接 `-pthread` | 确认已检出 `aower/memcache!5` 最新提交 `7b98a729`（已内置 `-pthread`），或在手动 `g++` 命令中追加 `-pthread`。 |
| 跑完测试发现 12/12 或 4/4 全绿、无法复现 Bug | 当前仓库检出的是方案二++ 修复分支（`!1/!2/!3/!4`）而非上游基线 | 执行 `git rev-parse --short HEAD` 核验：基线必须是 `MindIE-Motor@163d57c5` 与 `memcache@55d17626`。 |
| `!1847 #2` 或 `!1847 #3` 复现不出失败 | 这两项已被原作者在 `d9183c8f` 合入前修复 | 正常现象！参见 `README.md` §三，此两项仅作 `--check-guards` 防回归守护，不要当作未修 Bug 升级。 |

---

## 三、受阻时一键执行：6 字段标准升级包生成命令

一旦确认满足止损条件（重试 ≤ 2 次仍阻塞），**立刻执行下方单段命令**。它会自动完成两件事：
1. 调用 `collect_repro_evidence.sh` 采集并自动脱敏 K8s / PreStop / Controller / MetaService / 配置文件，生成 `repro_evidence_<env>_<bug>_<ts>.tar.gz`；
2. 生成标准化的 **6 字段升级诊断报告** `escalation_<bug>_<ts>.md`，可直接用于以下任意一条交接通道。

```bash
# 按当前阻塞场景填写这 5 个变量后整体执行
export ESC_BUG="02_bug1622_2"          # 替换为当前 Bug 编号（如 09_bug1847_1 / 13_mc1）
export ESC_ENV="a3"                    # a3 或 a5
export ESC_TRACK="A"                   # A (实机集群) 或 B (本地确定性)
export ESC_NS="motor-ab-repro"         # 当前测试命名空间（Track B 可留空）
export ESC_OUT_DIR="/tmp/repro_escalation"

mkdir -p "${ESC_OUT_DIR}"
TS_UTC=$(date -u +"%Y%m%d_%H%M%S")
TS_ISO_UTC=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
TS_PST=$(TZ="America/Los_Angeles" date +"%Y-%m-%d %H:%M:%S %Z" 2>/dev/null || echo "${TS_ISO_UTC}")
ESC_MD="${ESC_OUT_DIR}/escalation_${ESC_BUG}_${TS_UTC}.md"

# 1. 运行脱敏取证脚本（若当前目录没有，可先从 GitHub Pages curl 拉取）
if [ -x "./collect_repro_evidence.sh" ]; then
    ./collect_repro_evidence.sh \
        --namespace "${ESC_NS}" \
        --env "${ESC_ENV}" \
        --bug "${ESC_BUG}" \
        --output-dir "${ESC_OUT_DIR}" || true
fi
TAR_FILE=$(ls -t "${ESC_OUT_DIR}"/repro_evidence_"${ESC_ENV}"_"${ESC_BUG}"_*.tar.gz 2>/dev/null | head -n 1 || true)
TAR_SHA=$([ -n "${TAR_FILE}" ] && (sha256sum "${TAR_FILE}" 2>/dev/null || shasum -a 256 "${TAR_FILE}" 2>/dev/null) | awk '{print $1}' || echo "N/A")
ESC_ENV_UPPER=$(printf '%s' "${ESC_ENV}" | tr '[:lower:]' '[:upper:]')

# 2. 采集脱敏环境快照
GIT_HEAD=$(git rev-parse --short HEAD 2>/dev/null || echo "not-a-git-repo")
GIT_BRANCH=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "N/A")
PY_VER=$(python3 --version 2>&1 || echo "N/A")
GCC_VER=$(g++ --version 2>&1 | head -n 1 || echo "N/A")
UNAME_INFO=$(uname -srm 2>/dev/null || echo "N/A")
NPU_SUMMARY=$(npu-smi info 2>/dev/null | head -n 25 || echo "npu-smi unavailable on this host")
K8S_PODS=$(kubectl -n "${ESC_NS}" get pods -o wide 2>/dev/null | sed -E 's/([0-9]{1,3}\.){3}[0-9]{1,3}/<REDACTED_IP>/g' || echo "kubectl unavailable or namespace absent")

# 3. 输出标准化 6 字段升级报告（将 <FILL_...> 替换为真实命令与报错后即可交接）
cat <<EOF > "${ESC_MD}"
# [AGENT-ESCALATION][BUG-${ESC_BUG}][${ESC_ENV_UPPER}] 复现阻塞交接单

## Field 1: Metadata & Identity
- **Bug ID / Track**: \`${ESC_BUG}\` / Track ${ESC_TRACK}
- **Target Env / OS**: \`${ESC_ENV}\` / \`${UNAME_INFO}\`
- **Timestamp**: \`${TS_ISO_UTC}\` (\`${TS_PST}\`)
- **Repo Branch / Commit**: \`${GIT_BRANCH}\` @ \`${GIT_HEAD}\`
- **Toolchains**: \`${PY_VER}\` | \`${GCC_VER}\`

## Field 2: Exact Command Run & Exit Code
- **Working Dir**: \`$(pwd)\`
- **Command**: \`<FILL_EXACT_COMMAND_LINE>\`
- **Exit Code / Elapsed**: \`<FILL_RC>\` / \`<FILL_SECONDS>s\`

## Field 3: Expected Oracle vs Observed Output (Redacted)
- **Expected Oracle**: \`<FILL_EXPECTED_SIGNATURE_FROM_BUG_MD>\`
- **Observed Result Class**: \`ENV_SETUP_ERROR\` or \`BLOCKED\`
- **Observed Tail (last 80 lines, IP/Secret redacted)**:
\`\`\`text
<FILL_REDACTED_STDOUT_STDERR_TAIL>
\`\`\`

## Field 4: Cluster & Runtime Snapshot
- **NPU Summary**:
\`\`\`text
${NPU_SUMMARY}
\`\`\`
- **K8s Pods (${ESC_NS}, IP redacted)**:
\`\`\`text
${K8S_PODS}
\`\`\`

## Field 5: Troubleshooting Already Attempted (Max 2 Attempts)
1. **Attempt 1**: <FILL_WHAT_WAS_TRIED_AND_OBSERVED>
2. **Attempt 2**: <FILL_WHAT_WAS_TRIED_AND_OBSERVED>
- **Current Hypothesis**: <FILL_ROOT_CAUSE_HYPOTHESIS>

## Field 6: Cleanliness Status & Exact Ask
- **Cleanup State**: \`CLEANED\` (namespace deleted & npu-smi clean) | \`PRESERVED_FOR_INSPECTION (ns=${ESC_NS})\`
- **Evidence Archive**: \`${TAR_FILE:-NONE}\` (SHA-256: \`${TAR_SHA}\`)
- **Exact Decision / Help Needed from Primary Agent**: <FILL_ONE_CONCRETE_QUESTION>
EOF

echo "ESCALATION_REPORT_WRITTEN=${ESC_MD}"
echo "EVIDENCE_ARCHIVE=${TAR_FILE:-NONE}"
```

### 附：结构化 JSON 升级包格式（供支持 JSON 输出的 Agent 选配，100% 纯合法 JSON）

```json
{
  "schema_version": "1.0",
  "status": "BLOCKED",
  "bug_id": "02_bug1622_2",
  "env": "a3",
  "track": "A",
  "timestamp_utc": "2026-12-18T00:00:00Z",
  "repo_head": "163d57c5",
  "command": "bash deploy.sh ...",
  "exit_code": 1,
  "expected_oracle": "Submitting Memcache drain: source_uid=... targets=[...]",
  "observed_summary": "vllm-d1 pod stuck in ContainerCreating due to image pull backoff",
  "attempts": [
    "Verified local image tag via crictl images",
    "Checked kubectl describe pod events"
  ],
  "cleanup_state": "CLEANED",
  "evidence_tarball": "/tmp/repro_escalation/repro_evidence_a3_02_bug1622_2_20261218_000000.tar.gz",
  "evidence_sha256": "<sha256>",
  "exact_ask": "Confirm the required vllm-ascend image tag for A3 standalone deployment"
}
```

---

## 四、3 条真实可行的受阻升级通道（★ 首选通道 1 · 方式 B）

请根据你当前所处的执行环境，优先走 **★ 通道 1（首选默认 · 方式 B：GitCode PR 评论双向接力）**；仅当实验机完全无外网或与主 Agent 位于同一工作站时，分别降级使用通道 2 或通道 3：

---

### ★ 通道 1（首选默认 · 方式 B）：GitCode 个人 Fork PR 评论双向接力（目标机禁 `git push` · 纯 HTTPS API）

- **适用场景（推荐默认）**：远程 A3/A5 服务器**无法向外 `git push` 提交代码**，但可发起出站 HTTPS 请求访问 `https://api.gitcode.com`；希望在不依赖 `git push`、不依赖 `gitcode_cli.py`、无需人工频繁复制大段日志的前提下，与主 Antigravity Agent 完成**双向异步排查接力**。
- **硬性规则**：**禁止尝试 `git push` 外推**；阻塞上报与回复拉取一律走纯 HTTPS PR 评论 API，且严格按仓库分流至个人 Fork PR（**绝对禁止发往 `Ascend/*` 上游仓**）：
  - **MindIE-Motor 缺陷（Bugs `01`–`12`）**：`aower/MindIE-Motor!11`（<https://gitcode.com/aower/MindIE-Motor/pull/11>）
  - **MemCache 缺陷（Bugs `13`–`16`）**：`aower/memcache!5`（<https://gitcode.com/aower/memcache/pull/5>）
- **双向消息标签约定**：
  - 受阻 Agent 发起阻塞单：首行 **`[AGENT-ESCALATION][BUG-<XX>][<A3|A5>]`**
  - 主 Antigravity Agent 回复诊断与指令：首行 **`[PRIMARY-AGENT-REPLY][BUG-<XX>]`**
- **发布前强制脱敏自检**：确保报告正文 ≤ 80 行精简日志，**0 私有 IP、0 凭据值、0 内部主机别名、0 个人称谓**，且**严禁在终端或日志中打印 Token 值**。

#### Step 1A：零依赖独立 `python3` 发评脚本（POST 阻塞报告，无需 `git push` / 无需 `gitcode_cli.py`）

自动从 `$GITCODE_TOKEN` 或 `~/.config/gitcode/token.env` 读取凭据（绝不打印 Token），直接通过标准库 `urllib.request` 调用 `POST https://api.gitcode.com/api/v5/repos/aower/<repo>/pulls/<num>/comments`（带 `PRIVATE-TOKEN` 请求头）：

```bash
# 按仓库设置目标（MindIE-Motor Bugs 01-12 用 MindIE-Motor / 11；MemCache Bugs 13-16 用 memcache / 5）
export RELAY_REPO="MindIE-Motor"
export RELAY_PR="11"
export RELAY_FILE="/tmp/repro_escalation/escalation_02_bug1622_2_latest.md"

python3 - "${RELAY_REPO}" "${RELAY_PR}" "${RELAY_FILE}" <<'PYEOF'
import json
import os
import pathlib
import re
import sys
import urllib.error
import urllib.request


def load_token() -> str:
    tok = os.environ.get("GITCODE_TOKEN", "").strip()
    if tok:
        return tok
    env_file = pathlib.Path.home() / ".config" / "gitcode" / "token.env"
    if env_file.exists():
        for line in env_file.read_text(encoding="utf-8").splitlines():
            m = re.match(r'^\s*(?:export\s+)?GITCODE_TOKEN\s*=\s*["\']?([^"\'\s]+)["\']?', line)
            if m:
                return m.group(1)
    return ""


def main() -> None:
    repo, pr_num, body_file = sys.argv[1], sys.argv[2], sys.argv[3]
    if repo not in ("MindIE-Motor", "memcache"):
        raise SystemExit(f"ERROR: Refusing unsupported fork repo: {repo!r}")
    token = load_token()
    if not token:
        raise SystemExit("ERROR: Token not found in env or ~/.config/gitcode/token.env")
    body = pathlib.Path(body_file).read_text(encoding="utf-8")
    url = f"https://api.gitcode.com/api/v5/repos/aower/{repo}/pulls/{pr_num}/comments"
    payload = json.dumps({"body": body}, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=payload,
        method="POST",
        headers={
            "Accept": "application/json",
            "Content-Type": "application/json",
            "PRIVATE-TOKEN": token,
            "User-Agent": "repro-agent-relay/1.0",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            res = json.loads(resp.read().decode("utf-8") or "{}")
        print(f"RELAY_POST_OK repo=aower/{repo} pr={pr_num} comment_id={res.get('id')}")
    except urllib.error.HTTPError as exc:
        err_body = exc.read().decode("utf-8", "replace")[:300]
        raise SystemExit(f"HTTP {exc.code} posting to aower/{repo}!{pr_num}: {err_body}") from exc


if __name__ == "__main__":
    main()
PYEOF
```

#### Step 1B：零依赖独立 `python3` 拉取回复脚本（GET 主 Agent 诊断回复，支持双向接力）

当主 Antigravity Agent 在 PR 评论区回复诊断指令（以 `[PRIMARY-AGENT-REPLY]` 开头）后，远程 Agent 执行下方 1 段命令即可拉取最新评论继续排障：

```bash
python3 - "${RELAY_REPO:-MindIE-Motor}" "${RELAY_PR:-11}" <<'PYEOF'
import json
import os
import pathlib
import re
import sys
import urllib.error
import urllib.request


def load_token() -> str:
    tok = os.environ.get("GITCODE_TOKEN", "").strip()
    if tok:
        return tok
    env_file = pathlib.Path.home() / ".config" / "gitcode" / "token.env"
    if env_file.exists():
        for line in env_file.read_text(encoding="utf-8").splitlines():
            m = re.match(r'^\s*(?:export\s+)?GITCODE_TOKEN\s*=\s*["\']?([^"\'\s]+)["\']?', line)
            if m:
                return m.group(1)
    return ""


repo, pr_num = sys.argv[1], sys.argv[2]
if repo not in ("MindIE-Motor", "memcache"):
    raise SystemExit(f"ERROR: Refusing unsupported fork repo: {repo!r}")
url = f"https://api.gitcode.com/api/v5/repos/aower/{repo}/pulls/{pr_num}/comments?per_page=20"
headers = {"Accept": "application/json", "User-Agent": "repro-agent-relay/1.0"}
tok = load_token()
if tok:
    headers["PRIVATE-TOKEN"] = tok
req = urllib.request.Request(url, headers=headers, method="GET")
try:
    with urllib.request.urlopen(req, timeout=20) as resp:
        comments = json.loads(resp.read().decode("utf-8") or "[]")
except urllib.error.HTTPError as exc:
    if exc.code == 403 and "PRIVATE-TOKEN" in headers:
        headers.pop("PRIVATE-TOKEN")
        with urllib.request.urlopen(urllib.request.Request(url, headers=headers, method="GET"), timeout=20) as resp:
            comments = json.loads(resp.read().decode("utf-8") or "[]")
    else:
        raise SystemExit(f"HTTP {exc.code} reading aower/{repo}!{pr_num} comments") from exc
for c in comments[-5:]:
    who = (c.get("user") or {}).get("login", "?")
    ts = c.get("created_at", "")
    body = (c.get("body") or "").strip()
    print(f"=== id={c.get('id')} [{who}] {ts} ===\n{body}\n")
PYEOF
```

#### Step 1C：快捷命令（若所在主机已有 `gitcode_cli.py`，可直接替代上方独立脚本）

```bash
# 发评（MindIE-Motor Bugs 01-12；MemCache Bugs 13-16 改为 aower/memcache 5）
python3 /Users/aower/Desktop/aiInfra/scripts/gitcode_cli.py pr-comment \
  aower/MindIE-Motor 11 --body-file /tmp/repro_escalation/escalation_<bug>_<ts>.md

# 主 Antigravity Agent 或远程 Agent 拉取最新评论
python3 /Users/aower/Desktop/aiInfra/scripts/gitcode_cli.py pr-get --comments \
  aower/MindIE-Motor 11
python3 /Users/aower/Desktop/aiInfra/scripts/gitcode_cli.py pr-get --comments \
  aower/memcache 5
```

- 评论发出后，告知用户一句：*“阻塞报告已通过纯 HTTPS 脱敏提交至 `aower/MindIE-Motor!11`（或 `aower/memcache!5`）评论区，标签 `[AGENT-ESCALATION][BUG-<XX>]`（未执行 `git push`），通知主 Antigravity Agent 拉取评论即可接手回复。”*

---

### 通道 2（备选 · 无外网或未配 Token 时）：远程 A3/A5 服务器 → 用户回传块 + `scp`

- **适用场景**：远程 A3/A5 实验机完全断网（无法访问 `api.gitcode.com`）或未配置个人 Fork Token。
- **操作步骤**：
  1. 执行 §三 命令，确保 `escalation_<bug>_<ts>.md` 与 `repro_evidence_*.tar.gz` 均已完成脱敏（可用 `grep -E '([0-9]{1,3}\.){3}[0-9]{1,3}'` 复查无非回环裸 IP）。
  2. 在最终回复中**直接打印完整的 6 字段 `escalation_<bug>_<ts>.md` 内容**，并在末尾附上一条给用户的脱敏拉取模板：
     ```text
     如需主 Antigravity Agent 深度查看全量日志，请在本机执行：
     scp <your-a3-or-a5-ssh-alias>:/tmp/repro_escalation/repro_evidence_<env>_<bug>_<ts>.tar.gz /Users/aower/Desktop/aiInfra/kv_product/pr1622-kv-migration-review/repro-playbook-2026-12-17/escalations/
     然后将上方 [AGENT-ESCALATION] 文本块与压缩包路径发回主 Antigravity 会话（ID: a4f2b99d-22cd-4a97-b7ad-dd083a35c9af）。
     ```
  3. **主 Agent 接管方式**：用户把文本块贴入主 Antigravity 会话后，主 Agent 依据 Field 1–6 与证据包中的 `SUMMARY.txt`、`prestop_highlights.log`、`drain_jobs_query.json` 即可直接给出根因与修复指令，无需反复来回追问日志。

---

### 通道 3（备选 · 同机本地协同 / 经授权 SSH 接管）：本地共享目录直投

- **适用场景**：你与主 Antigravity Agent 运行在**同一台本地工作站**上（例如另一个本地终端 Agent 或另一条 Antigravity 会话），或者遇到必须登录实机实时抓包/调测的疑难内核/时序问题。
- **操作步骤（本地共享目录直投）**：
  1. 直接将 §三 生成的升级单与脱敏证据包写入约定的共享交接目录：
     ```bash
     mkdir -p /Users/aower/Desktop/aiInfra/kv_product/pr1622-kv-migration-review/repro-playbook-2026-12-17/escalations
     cp /tmp/repro_escalation/escalation_*.md /Users/aower/Desktop/aiInfra/kv_product/pr1622-kv-migration-review/repro-playbook-2026-12-17/escalations/
     cp /tmp/repro_escalation/repro_evidence_*.tar.gz /Users/aower/Desktop/aiInfra/kv_product/pr1622-kv-migration-review/repro-playbook-2026-12-17/escalations/ 2>/dev/null || true
     ```
  2. 向用户给出明确交接提示，关联主 Antigravity 对话 ID **`a4f2b99d-22cd-4a97-b7ad-dd083a35c9af`**：
     ```text
     已将阻塞报告与脱敏证据包落盘至：
     /Users/aower/Desktop/aiInfra/kv_product/pr1622-kv-migration-review/repro-playbook-2026-12-17/escalations/escalation_<bug>_<ts>.md
     请切换到主 Antigravity 会话（a4f2b99d-22cd-4a97-b7ad-dd083a35c9af）并告知：“读取上述 escalation 文件并协助定位”。
     ```
- **可选：经用户授权的实时 SSH 接管（仅用于复杂实机时序/驱动问题）**：
  - 若静态日志仍不足以定界，请在升级单 **Field 6** 中说明需要保留的临时命名空间名称（切勿保留占满 NPU 的僵尸推理进程，除非用户明确允许），并请用户**显式批准**主 Antigravity Agent 使用对应的 SSH 配置别名登录排查；严禁将裸 IP 或 SSH 配置文件写入公开文档或仓库。

---

## 五、通道选择速查表

| 你的环境条件 | 推荐通道 | 延迟 / 复杂度 | 关键产物 |
| :--- | :---: | :---: | :--- |
| **远程 A3/A5 服务器禁 `git push`（有 HTTPS 出网）** | **★ 通道 1（首选默认 · 方式 B：GitCode PR 评论双向接力）** | **异步 / 零复制粘贴** | `aower/MindIE-Motor!11` 或 `aower/memcache!5` 纯 HTTPS 评论 |
| 远程服务器完全断网或无 Token | 通道 2（备选：用户回传块 + `scp`） | 即时 / 最低 | 终端 6 字段块 + `repro_evidence_*.tar.gz` |
| 同机本地多会话协同 / 需主 Agent 深入代码与实机接管 | 通道 3（备选：本地 `escalations/` 直投 + 可选 SSH 接管） | 实时 / 零损耗 | `repro-playbook-2026-12-17/escalations/escalation_*.md` + 会话 `a4f2b99d-...` |

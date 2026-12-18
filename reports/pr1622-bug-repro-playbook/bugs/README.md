# PR #1622 / #1847 存量缺陷逐项复现手册（Agent 自包含执行目录）

本目录收录 **16 份完全自包含（Self-Contained）的缺陷复现手册**，覆盖当前上游主干 **`Ascend/MindIE-Motor@163d57c5`**（12 项）与 **`Ascend/memcache@55d17626`**（4 项）上所有可稳定复现的存量高危缺陷。任何独立的自动化编程 Agent（Claude Code / Codex / Antigravity / 终端 Agent）或一线测试工程师，仅凭单份 `.md` 即可完成 **Track A（A3/A5 实机集群复现）** 与 **Track B（1 秒确定性本地/CPU 复现）**、自动化 PASS/FAIL 判定、脱敏取证与干净清理。

- **交互式操作手册（HTML）**：<https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/>
- **方案二++ 全景评审与实测总结**：<https://studioaower.github.io/pr-reviewer/reports/pr1622-scheme2-summary/>
- **Agent 协同规范与受阻升级通道（开测前必读）**：[AGENT_HANDOFF.md](./AGENT_HANDOFF.md)（Raw URL: <https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/AGENT_HANDOFF.md>）
- **一键脱敏取证脚本**：[../collect_repro_evidence.sh](../collect_repro_evidence.sh)（Raw URL: <https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/collect_repro_evidence.sh>）
- **个人 Fork 复现代码 PR（含一键脚本与纯配置包）**：
  - MindIE-Motor（Bugs `#01`–`#12`）：`aower/MindIE-Motor!11`（分支 `docs/repro-playbook-pr1622-pr1847-a3-a5` @ `8ec8743a`，基线 `163d57c5`）
  - MemCache（Bugs `#13`–`#16`）：`aower/memcache!5`（分支 `docs/repro-playbook-memcache-drain-a3-a5` @ `7b98a729`，基线 `55d17626`）
- **方案二++ 对照验证分支（用于验证修复后 `FIXED_ON_SCHEME2`）**：
  - MindIE-Motor：`aower/MindIE-Motor!3`（`1ba7ff05`）、`aower/MindIE-Motor!4`（`496ad41d`）
  - MemCache：`aower/memcache!1`（`99d326d3`）、`aower/memcache!2`（`c602c110`）

---

## 一、面向自动化 Agent 的快速接入指令

若你是刚接入本任务的自动化 Agent，直接按以下 3 步开始：

```bash
# 1. 拉取 Agent 执行规范与受阻升级通道（先读安全红线与 3 态判定规则）
curl -fsSL https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/AGENT_HANDOFF.md -o AGENT_HANDOFF.md

# 2. 拉取脱敏取证脚本（默认自动脱敏内网 IP 与敏感凭据）
curl -fsSL https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/collect_repro_evidence.sh -o collect_repro_evidence.sh
chmod +x collect_repro_evidence.sh

# 3. 按需拉取目标缺陷的单文件自包含手册（以 Bug #02 A↔B 并发互搬为例）
curl -fsSL https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/02_bug1622_2_concurrent_mutual_drain.md -o bug02.md
```

---

## 二、16 项活跃缺陷总索引表（全量链接 + Raw GitHub Pages URL）

> **说明**：所有内嵌 `user_config.json` / `env.json` / `mmc-local-*.conf` 均为 100% 纯净可机读合法配置（JSON 块内零注释）。Track A 为真实集群（A2/A3/A5）端到端复现耗时；Track B 为单机/CPU 1 秒级确定性复现耗时。

| # | Bug ID | 严重级 | 仓库与基线 | 适用环境 | 最低硬件（Track A / Track B） | 预估耗时（Track A / Track B） | 上游源码定位（`file:line`） | 单文件手册（相对链接 & Raw GitHub Pages URL） |
| :-: | :--- | :-: | :--- | :-: | :--- | :-: | :--- | :--- |
| **01** | `!1622 #1` | `P0` | `MindIE-Motor@163d57c5` | `A3`, `A5` | 2 节点或 2 Pod / CPU | ~10m / ~1s | `motor/controller/fault_tolerance/kv_migration_service.py:225-242` | [01_bug1622_1_l3_fault_target.md](./01_bug1622_1_l3_fault_target.md)<br>`https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/01_bug1622_1_l3_fault_target.md` |
| **02** | `!1622 #2` | `P0` | `MindIE-Motor@163d57c5` | `A3`, `A5` | 1 机 4 卡 `1P3D` / CPU | ~15m / ~1s | `motor/controller/fault_tolerance/kv_migration_service.py:245-294` | [02_bug1622_2_concurrent_mutual_drain.md](./02_bug1622_2_concurrent_mutual_drain.md)<br>`https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/02_bug1622_2_concurrent_mutual_drain.md` |
| **03** | `!1622 #3` | `P0` | `MindIE-Motor@163d57c5` | `A3`, `A5` | 2 Pod Headless 多机实例 / CPU | ~12m / ~1s | `motor/controller/fault_tolerance/scale_in_migration.py:90-107`; `kv_migration_service.py:257-259` | [03_bug1622_3_headless_slave_30s_deadlock.md](./03_bug1622_3_headless_slave_30s_deadlock.md)<br>`https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/03_bug1622_3_headless_slave_30s_deadlock.md` |
| **04** | `!1622 #4` | `P1` | `MindIE-Motor@163d57c5` | `A3`, `A5` | 1P2D（3 卡）/ CPU | ~12m / ~1s | `motor/controller/fault_tolerance/scale_in_migration.py:261-271` | [04_bug1622_4_pd_role_hijack.md](./04_bug1622_4_pd_role_hijack.md)<br>`https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/04_bug1622_4_pd_role_hijack.md` |
| **05** | `!1622 #5` | `P1` | `MindIE-Motor@163d57c5` | `A3`, `A5` | 1 Engine Pod + Mock/MetaService / CPU | ~5m / ~1s | `motor/common/utils/kv_migration.py:46-63` | [05_bug1622_5_uuid_exception_swallow.md](./05_bug1622_5_uuid_exception_swallow.md)<br>`https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/05_bug1622_5_uuid_exception_swallow.md` |
| **06** | `!1622 #6` | `P0` | `MindIE-Motor@163d57c5` | `A3`, `A5` | 2 Pod + MetaService / CPU | ~3m / ~1s | `motor/node_manager/core/services/memcache/migration.py:326-335` | [06_bug1622_6_skipped_keys_false_fail.md](./06_bug1622_6_skipped_keys_false_fail.md)<br>`https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/06_bug1622_6_skipped_keys_false_fail.md` |
| **07** | `!1622 #7` | `P1` | `MindIE-Motor@163d57c5` | `A2`, `A3`, `A5` | 1 非 standalone Engine Pod / CPU | ~2m / ~1s | `examples/deployer/prestop/prestop.py:402-428` | [07_bug1622_7_http503_sleep_30s.md](./07_bug1622_7_http503_sleep_30s.md)<br>`https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/07_bug1622_7_http503_sleep_30s.md` |
| **08** | `Bug C5` | `P0` | `MindIE-Motor@163d57c5` | `A3`, `A5` | 1P2D + 长前缀并发流 / CPU | ~10m / ~1s | `examples/deployer/lib/generator/kv_cache_store.py:215-226`; `model_configs/vllm/models/deepseek_v4.1_flash/A5/user_config.json:58-62` | [08_bug_c5_3106_no_recompute_guard.md](./08_bug_c5_3106_no_recompute_guard.md)<br>`https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/08_bug_c5_3106_no_recompute_guard.md` |
| **09** | `!1847 #1` | `P0` | `MindIE-Motor@163d57c5` | **`A5`** | 1 A5 Pod（启动即崩）/ CPU | **~1m** / ~1s | `motor/node_manager/core/services/memcache/standalone.py:96-125` | [09_bug1847_1_a5_k8s_env_comment_gib.md](./09_bug1847_1_a5_k8s_env_comment_gib.md)<br>`https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/09_bug1847_1_a5_k8s_env_comment_gib.md` |
| **10** | `!1847 #4` | `P1` | `MindIE-Motor@163d57c5` | `A5`, `A3` | 1 MultiConnector 多 DP Pod / CPU | ~3m / ~1s | `motor/node_manager/core/services/native_engine/backends/vllm/config.py:108-113,152-155` | [10_bug1847_4_a5_multiconnector_inplace_pop.md](./10_bug1847_4_a5_multiconnector_inplace_pop.md)<br>`https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/10_bug1847_4_a5_multiconnector_inplace_pop.md` |
| **11** | `!1847 #5` | `P0` | `MindIE-Motor@163d57c5` | **`A5`** | 1 A5 standalone Pod / CPU | ~3m / ~1s | `motor/node_manager/core/services/memcache/worker.py:37-40` | [11_bug1847_5_a5_false_eq_zero_zombie.md](./11_bug1847_5_a5_false_eq_zero_zombie.md)<br>`https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/11_bug1847_5_a5_false_eq_zero_zombie.md` |
| **12** | `!1847 #6` | `P1` | `MindIE-Motor@163d57c5` | **`A5`** | 1 A5 standalone Pod / CPU | ~3m / ~1s | `motor/node_manager/core/services/memcache/worker.py:42-47` | [12_bug1847_6_a5_true_eq_one_rank_crash.md](./12_bug1847_6_a5_true_eq_one_rank_crash.md)<br>`https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/12_bug1847_6_a5_true_eq_one_rank_crash.md` |
| **13** | `MC-1` | `P0` | `memcache@55d17626` | `A3`, `A5` | 3 节点 192 GiB 池 / Linux C++ | ~5m / ~2s | `src/memcache/csrc/meta_service/mmc_meta_manager.cpp:4075-4132,4159-4161`; `mmc_http_server.cpp:716-749` | [13_mc1_cold_flood_cross_sp_overflow.md](./13_mc1_cold_flood_cross_sp_overflow.md)<br>`https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/13_mc1_cold_flood_cross_sp_overflow.md` |
| **14** | `MC-2` | `P0` | `memcache@55d17626` | `A3`, `A5` | 3 节点高水位池 / Linux C++ | ~5m / ~2s | `src/memcache/csrc/meta_service/mmc_meta_manager.cpp:119,4154-4182` | [14_mc2_tp_shatter_and_fake_oom.md](./14_mc2_tp_shatter_and_fake_oom.md)<br>`https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/14_mc2_tp_shatter_and_fake_oom.md` |
| **15** | `MC-3` | `P1` | `memcache@55d17626` | `A3`, `A5` | 2 节点池 + ZMQ `:5557` / Python 静态+ZMQ | ~4m / ~1s | `src/memcache/csrc/meta_service/mmc_meta_manager.cpp:3792-3797`; `mmc_kv_event_publisher.cpp:208-224` | [15_mc3_zmq_removed_before_stored_and_nomodel.md](./15_mc3_zmq_removed_before_stored_and_nomodel.md)<br>`https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/15_mc3_zmq_removed_before_stored_and_nomodel.md` |
| **16** | `MC-4` | `P0` | `memcache@55d17626` | **`A5`** | 1 A5 节点配置校验 / Linux C++ | **~2m** / ~2s | `src/memcache/csrc/config/mmc_configuration.h:56-57`; `mmc_smem_bm_helper.h:28-89`; `mmc_configuration.cpp:1321-1331` | [16_mc4_a5_ub_proto_align_and_superpod_blind.md](./16_mc4_a5_ub_proto_align_and_superpod_blind.md)<br>`https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/bugs/16_mc4_a5_ub_proto_align_and_superpod_blind.md` |

---

## 三、重要免误报提醒：已于上游 `d9183c8f` 修复的 2 项历史守护用例

> **给自动化 Agent 与评审工程师的强约束**：以下两项曾出现在早期草稿评审记录中，但原作者已在正式合入 `Ascend/MindIE-Motor@d9183c8f`（PR `!1847`）前自行修复。**请勿将其当作未修复缺陷提报或现场举证**；在 `run_motor_repro.py --check-guards` 中两项均作为零回归守护用例返回 `GUARD_PASS`：

| 历史编号 | 上游 `163d57c5` 状态 | 源码位置 | 说明 |
| :--- | :---: | :--- | :--- |
| **`!1847 #2`** | **已在 `d9183c8f` 修复** | `motor/node_manager/core/services/memcache/lifecycle.py:361` | 正式合入版已将 `self._restart_pending = self.restart_local_service` 前移至 `_launch_worker()` 之前，初始 `pull()` 失败后可正常通过健康检查异步自愈。 |
| **`!1847 #3`** | **已在 `d9183c8f` 修复** | `motor/node_manager/core/services/memcache/lifecycle.py:429-440` | 正式合入版已引入 `_stop_a5_process()` 与后台 `_reaper` 延迟收割线程，`stop()` 遇 `subprocess.TimeoutExpired` 时不会抛异常或泄漏锁目录。 |

---

## 四、按硬件环境速查矩阵（A2 / A3 / A5 选弹指南）

| 你的实机环境 | 适用缺陷全集 | 10 分钟高把握优先击杀顺序（建议先跑） | 开测前必须确认的环境要点 |
| :--- | :--- | :--- | :--- |
| **A5（Ascend 950 / Device UB）** | **全部 16 项**（`#01`–`#16`）<br>其中 `#09`、`#11`、`#12`、`#16` 为 **A5 专属阻断缺陷** | **`#09` (`!1847 #1`) → `#16` (`MC-4`) → `#06` (`!1622 #6`) → `#08` (`Bug C5`) → 取证打包** | ① `hardware_type`: `"Ascend950"` / `"Ascend950-Pod16"`；<br>② K8s UBG 环境变量必须为上游数组形态 `ASCEND_GLOBAL_RESOURCE_CONFIG='{"comm_resource_config.protocol_desc":["ub_rtp:device"]}'`（`ASCEND_LOCAL_COMM_RES='{"version":"1.3"}'`）；<br>③ 节点锁目录 `/run/mindie-motor/memcache` 需正确挂载；<br>④ Worker `mmc-local-inprocess.conf` `dram.size=0GB`，Provider `mmc-local-standalone.conf` `dram.size > 0`。 |
| **A3（Atlas 800I A3 / HCCS）** | **12 项**（`#01`–`#08`, `#10`, `#13`–`#15`） | **`#06` (`!1622 #6`, 可顺测 `#07`) → `#02` (`!1622 #2`) → `#08` (`Bug C5`) → `#13` (`MC-1`) → 取证打包** | ① `hardware_type`: `"800I_A3"`，加速卡标签 `accelerator: huawei-Ascend910`；<br>② **关键避坑**：上游 `163d57c5` 中 `mmc-local-standalone.conf` 默认 `dram.size = 0GB`，部署 A3 standalone 缩容前务必先改为 `16GB`（`mmc-local-inprocess.conf` 保持 `0GB` + `device_sdma`）；<br>③ Bug `#02` 最小 1 机 4 卡 `1P3D` 已验证 `deploy_mode: "multi_deployment"` + 6A/6B 双轨 100% 必现。 |
| **A2（Atlas 800I A2 / RoCE）** | **`#07`**（`!1622 #7` 非 standalone `503` 空睡 30s）；存储侧 `#13`–`#15` 亦可在 3 节点 192 GiB 池实测 | **`#07` (`!1622 #7`) → `#13` (`MC-1`) → `#15` (`MC-3`)** | ① `hardware_type`: `"800I_A2"`，`ock.mmc.local_service.protocol = device_rdma`（或 TCP 压测用 `host_tcp`）；<br>② 非 standalone 模式下 `NodeManager` 返回 `HTTP 503` 即稳定触发 `#07`。 |
| **仅 CPU / 无卡机器（Track B）** | **全部 16 项**（`#01`–`#12` Python 确定性复现 + `#13`–`#16` C++17/Python 复现） | `run_motor_repro.py --env all --bug all --check-guards` + `run_memcache_repro.py --env all --bug all --validate-configs` | ① Linux 主机 glibc < 2.34 编译 MemCache C++ 复现器需 `-pthread`（已在 `aower/memcache!5` @ `7b98a729` 内置）；<br>② Track B 全部用例均可在 10 秒内验证 `16/16 FAIL`（基线）vs `16/16 PASS`（方案二++）。 |

---

## 五、遇到解决不了的问题时怎么办？

如果你（或你的自动化 Agent）在复现过程中遇到环境异常、驱动/镜像冲突、K8s 权限报错、结果与预期 Oracle 不符且重试 **不超过 2 次** 仍无法解决，**切勿死循环重试、严禁在目标 A3/A5 机尝试 `git push` 外推、也勿擅自修改业务源码强行绕过**，请立即查阅 **[AGENT_HANDOFF.md](./AGENT_HANDOFF.md)** 并按其中的 **3 条标准升级通道** 打包证据交接给主 Antigravity Agent 接管诊断：

1. **★ 通道 1（首选默认 · 方式 B：GitCode Fork PR 评论双向接力，目标机禁 `git push`）**：脱敏后使用 `AGENT_HANDOFF.md` 内置的**零依赖纯 HTTPS `python3` 脚本**（无需 `git push`，无需 `gitcode_cli.py`，绝不打印 Token）将 6 字段 `[AGENT-ESCALATION][BUG-<XX>][<A3|A5>]` 报告发至 `aower/MindIE-Motor!11`（Bugs `01`–`12`）或 `aower/memcache!5`（Bugs `13`–`16`），并用拉取脚本读取主 Agent 的 `[PRIMARY-AGENT-REPLY]` 回复。
2. **通道 2（备选 · 断网或无 Token 时）**：运行 `collect_repro_evidence.sh` + 生成标准 6 字段 `escalation_<bug>_<ts>.md`，打印回传块供用户复制回主会话或 `scp` 拉取 `.tar.gz`。
3. **通道 3（备选 · 同机本地协同或经用户授权的 SSH 接管）**：直接落盘到共享升级目录并关联主会话 ID `a4f2b99d-22cd-4a97-b7ad-dd083a35c9af`。

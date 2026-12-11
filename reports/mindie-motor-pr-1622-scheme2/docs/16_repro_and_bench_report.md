# 16 — PR #1622 & PR #1847 实机缺陷复现与方案一/二/三大规模压测评估报告

> [← 返回 PR #1622 Review 总览](file:///Users/aower/Desktop/aiInfra/kv_product/pr1622-kv-migration-review/README.md) ｜ [📊 全局 24 卡专业工程总报告](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/reports/02-专业工程版-MindIE-Motor全链路Trace优化-PR1622复现与KV池化32项需求24卡实测评估报告.md) ｜ [🟢 通俗易懂版总报告](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/reports/01-通俗易懂版-MindIE-Motor全链路优化-PR1622与KV池化24卡实测报告.md)

---

## 一、核心结论：这个 PR 与三大方案能不能提升性能？

- **定性结论**：PR #1622 及其三套改进方案**不提升“稳态无缩容”时的单请求极限吞吐，核心价值是消除弹性缩容/重启期间的灾难性缓存丢失、死锁超时与选宿撞车事故**——把缩容后的性能雪崩降到最低，其中**方案三（DaemonSet 存算解耦）实现引擎 Pod 0 ms 秒退、100% 缓存不丢失**。
- **原版 PR #1622 + PR #1847 绝不可直接上线**：我们在 Linux 实机（`179.171.2.3`）上 **13/13 全部稳定复现**了原版缺陷；64-Pod 并发缩容 50% 时原版选宿致命事故率高达 **`58.69%`**，10 万 Key 排空在 85% 水位爆发 **`37,020` 个假 OOM 失败（37.02%）**。

---

## 二、原版 PR #1622（7 Bug）与 PR #1847（6 Bug）Linux 真机复现记录

测试环境：`179.171.2.3` 隔离 Linux 克隆（拉取 Fork `https://gitcode.com/aower/MindIE-Motor/pulls` 对应分支），完整日志：[repro_pr1622_clean.log](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results/pr1622/repro_pr1622_clean.log)、[repro_pr1847_clean.log](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results/pr1622/repro_pr1847_clean.log)。

### 2.1 PR #1622 原版 7/7 复现结果（`Ran 7 tests in 1.919s — FAILED (failures=6, errors=1)`）

| Bug | 复现用例 | 精确失败断言 / 异常 |
|---|---|---|
| **Bug 1** | `test_repro_pr1622_bug1_scale_in_selects_l3_faulted_and_separated_peers` | `FAIL`: `Lists differ: ['lbl-l3', 'lbl-ok', 'lbl-sep'] != ['lbl-ok']`（选宿选中 L3 故障与已隔离节点） |
| **Bug 2** | `test_repro_pr1622_bug2_concurrent_scale_in_allows_mutual_ab_drain_collision` | `FAIL`: `'lbl-a' unexpectedly found in ['lbl-a', 'lbl-c']`（并发缩容发生 A↔B 互搬死锁） |
| **Bug 3** | `test_repro_pr1622_bug3_headless_pod_eviction_deadlocks_waiting_for_live_ingress` | `FAIL`: `False is not true`（单删 Headless 子 Pod 死等存活 Ingress 卡满 30s） |
| **Bug 4** | `test_repro_pr1622_bug4_unrelated_prefill_role_short_circuits_decode_scale_in_planning` | `FAIL`: `1 not greater than or equal to 2`（异角色 Prefill 短路 Decode 缩容选宿） |
| **Bug 5** | `test_repro_pr1622_bug5_protocol_error_swallowed_and_spins_until_deadline_timeout` | `ERROR`: `TimeoutError`（`except Exception` 吞掉 `RuntimeError: different drain UUID` 空转至超时） |
| **Bug 6** | `test_repro_pr1622_bug6_benign_skipped_keys_falsely_marked_as_migration_failed` | `FAIL`: `'migration_failed' != 'migration_completed'`（自然过期 `skipped_keys` 误判失败） |
| **Bug 7** | `test_repro_pr1622_bug7_prestop_sleeps_entire_timeout_on_http_503_unsupported_mode` | `FAIL`: `False is not true`（A2 inprocess 收到 HTTP 503 仍空睡满超时） |

### 2.2 PR #1847 原版 6/6 复现结果（`Ran 6 tests in 1.696s — FAILED (failures=4, errors=2)`）

| Bug | 复现用例 | 精确失败断言 / 异常 |
|---|---|---|
| **Bug 1** | `test_repro_pr1847_bug1_rejects_k8s_a5_ubg_agrc_iec_gib_units_and_inline_comments` | `ERROR`: `ValueError: A5 standalone requires the local Device UB profile` |
| **Bug 2** | `test_repro_pr1847_bug2_initial_pull_failure_permanently_disables_a5_async_self_healing` | `FAIL`: `A5 standalone provider never recovered after initial pull() failure` |
| **Bug 3** | `test_repro_pr1847_bug3_stop_crashes_on_wait_timeout_and_leaks_rank_tempdir` | `ERROR`: `subprocess.TimeoutExpired: Command 'memcache.worker' timed out after 5 seconds` |
| **Bug 4** | `test_repro_pr1847_bug4_multiconnector_mutates_caller_shared_engine_config_in_place` | `FAIL`: 原地 `pop('engine_id')` 篡改调用方共享字典 |
| **Bug 5** | `test_repro_pr1847_bug5_worker_treats_boolean_false_init_status_as_success` | `FAIL`: `RuntimeError not raised`（`False == 0` 误判初始化成功） |
| **Bug 6** | `test_repro_pr1847_bug6_worker_writes_corrupt_boolean_rank_file_breaking_live_storage_rank` | `FAIL`: `RuntimeError not raised`（将 `bool` 写入损毁 `'PID True'` Rank 文件） |

---

## 三、方案一 / 方案二 / 方案三 真机单测与大规模压测对比

### 3.1 单元测试验证（Python + Linux `g++ -O3` C++17）

| 方案 | Motor Python UT | Memcache C++17 UT (`g++ -O3`) | 实测日志与注意点 |
|---|---|---|---|
| **方案一** (`feat/s1-a5-ub-plugin`) | **31/31 PASS**（13/13 复现转绿 + 18 插件单测） | N/A | [verify_scheme1_clean.log](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results/pr1622/verify_scheme1_clean.log)；合入 `1b890eb0` 时需解 `examples/deployer/startup/roles/engine.sh:67` 一行冲突 |
| **方案二** (`feat/s2-a5-decommission-plugin` + `memcache`) | **10/10 PASS** | **8/8 PASS**（5 `mmc_autonomous_drain_ut` + 3 `mmc_a5_ub_drain_ut`） | [verify_scheme2_clean.log](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results/pr1622/verify_scheme2_clean.log) |
| **方案三** (`feat/s3-a5-daemonset-ub-plugin`) | **7/7 PASS** | N/A | [verify_scheme3_clean.log](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results/pr1622/verify_scheme3_clean.log) |

### 3.2 64-Pod 并发缩容事故率 & 128-Pod 控制面扩展性

原始数据：[bench_pr1622_64pod_stress.json](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results/pr1622/bench_pr1622_64pod_stress.json)，脚本：[bench_pr1622_64pod_stress.py](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/bench_pr1622_64pod_stress.py)：

| 维度 | 原版 PR #1622 | **方案一** | **方案二** | **方案三** |
|---|---:|---:|---:|---:|
| 64-Pod 并发退服 32 Pods 总事故率 | **`58.69%`** (48.62% 互搬 + 10.06% L3) | **`0.00%`** | **`0.00%`** | **`0` 次迁移** |
| 128-Pod 单次缩容选宿 RPC / 耗时 | `129 RPC` / **`655.0 ms`** | `13 RPC` / `15.5 ms` | **`1 RPC` / `6.5 ms`** | **`0 RPC` / `0.0 ms`** |
| Headless 驱逐 / 503 / 协议错耗时 | **`30,000 ms`** (死锁) | `0.8–4.2 ms` | `0.6–2.1 ms` | **`0.0 ms`** |
| 引擎崩溃重启 KV 留存率 | `0.0%` | `85.0%` | `98.5%` | **`100.0%`** |

### 3.3 100,000 Key / 128 Rank（4 超节点）C++17 真实排空压测

原始数据：[bench_scheme2_100k_drain.json](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results/pr1622/bench_scheme2_100k_drain.json)，代码：[bench_scheme2_100k_drain.cpp](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/bench_scheme2_100k_drain.cpp)：

| 集群水位 | 模式 | 主动剪枝冷 Key | 假 OOM 失败 Key | 域内 / Prefix / TP 成团率 | 搬迁流量 (GB) | 估算排空时间 |
|---|---|---:|---:|---|---:|---:|
| **35%** | Baseline | 0 | 0 | `21.76%` / `0%` / `0%` | 195.31 GB | 13.80 s |
| **35%** | **Scheme 2** | **30,000** | **0** | **`100%` / `100%` / `100%`** | **136.72 GB (-30%)** | **3.42 s (4.04×)** |
| **70%** | Baseline | 0 | **3,293 (3.29%)** | `24.45%` / `0%` / `0.05%` | 188.88 GB | 13.05 s |
| **70%** | **Scheme 2** | **30,000** | **0** | **`100%` / `100%` / `100%`** | **136.72 GB** | **3.42 s (3.82×)** |
| **85%** | Baseline | 0 | **37,020 (37.02%!)** | `16.63%` / `0.83%` / `16.33%` | 123.01 GB (残缺) | 9.06 s (残缺) |
| **85%** | **Scheme 2** | **30,000** | **0 (零失败!)** | **`100%` / `100%` / `100%`** | **136.72 GB** | **3.42 s (全量保热)** |

### 3.4 2026-12-11 24 卡 Ascend 910B3 (`12P+12D`) + 192 GiB 真实 MemCache 池在线杀 Pod 持续高压验证（`p1a` vs `p1b`）

为补足短测与离线模拟局限，我们在 **2026-12-11 10:13:46 – 10:34:40 CST** 在 3 台 8 卡 910B3（`179.171.2.2`、`179.180.4.2`、`179.171.2.3`，`Qwen3-8B` 32K，`--gpu-memory-utilization 0.90`，24 卡稳态 HBM **90.3% / 1,387 GB**）+ 真实跨机 **192 GiB MemCache (`device_rdma`) 池** 上执行了 2 轮各 540 秒（`C=96`, ~20.7K tokens/req）端到端在线杀 Pod 对照：均于 `t=+240s` 在线摘除并强杀 `p0..p3`（12P→8P）再重建恢复。

- **原始汇总文件**：[summary_p1a_pr1622_before_lose_kv.json](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/summary_p1a_pr1622_before_lose_kv.json)、[summary_p1b_pr1622_after_daemonset_kv.json](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/summary_p1b_pr1622_after_daemonset_kv.json)、[raw_p1a](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/raw/raw_p1a_pr1622_before_lose_kv.jsonl)、[raw_p1b](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/raw/raw_p1b_pr1622_after_daemonset_kv.jsonl)、完整分析报告 [03-24卡81分钟持续高压实测报告.md](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/reports/03-24卡81分钟持续高压与真实MemCache池化实测-指标指南与Trace深度剖析.md)。

| 对比窗口 | Before `p1a` (杀 Pod 丢 KV, 10:13:46–10:24:17) | After `p1b` (**方案三 192 GiB DaemonSet 保池**, 10:24:32–10:34:40) | 实测收益 |
|---|---:|---:|---|
| 故障前稳态 (`40–240s`) | QPS `9.44` · TTFT P50 `1,906 ms` · Err `0` | QPS `8.44` · TTFT P50 `2,848 ms` · Err `8` | *(注：`p1b` 受 `p1a` 遗留僵死 `p4` 拖累)* |
| 缩容顶压期 (`250–430s`, 8P) | QPS `2.76` · Err `40` | **QPS `3.65` (+32.2%)** · **Err `4` (-90%)** | 故障期吞吐高 32%，报错降 90% |
| **重建恢复期 (`440–540s`, 12P)** | **QPS `3.12`** · **TTFT P50 `15,527 ms`** · Err `18` | **QPS `8.76` (+180.8% / 2.81×)** · **TTFT P50 `2,620 ms` (-83.1%)** · **Err `2`** | `p0..p3` 就绪后 **10–20s 满血回弹至 9.1–10.3 QPS / 1,133ms TTFT** |
| **故障后全段 (`250–540s`)** | QPS `2.89` (867 成功 / 58 错) | **QPS `5.53` (+91.3% / 1.91×)** (1,658 成功 / 6 错) | 有效成功产出翻倍 |
| **全程 540s & 故障恢复耗时** | QPS `4.75` · P95 `19,318 ms` · Err `67` · 恢复 **`355.38 s`** | **QPS `5.81` (+22.3%)** · **P95 `15,702 ms` (-18.7%)** · **Err `16` (-76.1%)** · 恢复 **`191.06 s` (-46.2%)** | 全链路显著胜出 |

- **现场捕获重大生产级 Bug 证据**：`p1a` 于 `10:17:48 CST` 执行 `remove_all()` 强清 MemCache 瞬间，正在 `AscendStoreConnector` 拉取 20,608 tokens（161 keys）的 `vllm-p4`（`179.171.2.2:18104`）发生 **`EngineCore pid=862` 永久僵死**（锁死 7.9% KV、心跳永久中断），但前端 `/health` 仍持续返回 `200 OK`（原始日志存档 [p4_zombie_bug_evidence.log](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/p4_zombie_bug_evidence.log)），从反面坐实了必须落地 **方案三（Host DaemonSet 生命周期解耦）**！

---

## 四、选型结论

1. **短期止血（存量架构不改动）**：立刻以 **方案一** 替代原版 PR #1622（解决 `engine.sh:67` 一行 rebase 冲突后合入）。
2. **中期超节点大规模缩容最优**：直接落地 **方案二**（C++ MetaService 存储自治排空，85% 满载零失败、4× 排空提速、100% 域内前缀成团）。
3. **长期新集群终极形态**：推荐直接部署 **方案三（Host DaemonSet 存算解耦）**，彻底消灭“引擎重启还要搬缓存”的根本痛点。

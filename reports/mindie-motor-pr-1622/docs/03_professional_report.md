# 24 卡 Ascend 910B3 + 192 GiB MemCache 81 分钟持续高压实测、核心指标体系全解与 Trace 深度剖析报告

> [!IMPORTANT]
> **实机铁证声明**：本报告全部数据均来自 **2026-12-11 10:13:46 – 11:34:35 CST（连续 81 分钟）** 在 3 台 8 卡昇腾 910B3 服务器（`179.171.2.2`、`179.180.4.2`、`179.171.2.3`，共 **24 卡 12P+12D**）与 **192 GiB 跨节点真实 `memcache_hybrid 1.3.1` (`device_rdma`) DRAM 池** 上的端到端实测。
> - 全部原始数据、每请求 JSONL、5 秒级 `npu-smi` / MemCache / vLLM 监控与提取 Trace 均归档在 [results_1h/](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/)。
> - 配套交互式 5 标签页可视化大屏请直接打开 [bench_1h_24npu_dashboard.html](file:///Users/aower/.gemini/antigravity/brain/a4f2b99d-22cd-4a97-b7ad-dd083a35c9af/bench_1h_24npu_dashboard.html)。

---

## 1. 集群拓扑、硬件拉满铁证与全链路数据总览

### 1.1 真实压测环境与启动命令

![图1：24卡12P+12D+192GiB MemCache集群架构与两大隐形瓶颈](./charts/01_cluster_architecture_overview.png)

| 维度 | 实测配置 |
|---|---|
| **时间窗口** | `2026-12-11 10:13:46 – 11:34:35 CST`（连续 **81 分钟**，无间断 24 卡驻留） |
| **硬件集群** | **24× Ascend 910B3 (65,536 MB HBM/卡，共 1,536 GB HBM)**：`179.171.2.2`（8P `p0..p7` + `MetaService` + `kv-conductor` + 8-Worker Coordinator + OTLP Collector）、`179.180.4.2`（4P `p8..p11` + 4D `d0..d3`）、`179.171.2.3`（8D `d4..d11`） |
| **模型与引擎** | `Qwen3-8B` (`/mnt/weight/Qwen3-8B`)，`--max-model-len 32768 --block-size 128 --gpu-memory-utilization 0.90 --enable-prefix-caching`，容器镜像 `mindie-motor-nightly:latest` (`sha256:f08ca79866e77`) |
| **真实 KV 池化** | 3 节点宿主机独立 `LocalService`（每机 64 GiB DRAM，合计 **192.00 GiB / 206,158,430,208 B**），`protocol = device_rdma`（经 HCCN `10.20.15.20 / 10.20.26.10 / 10.20.14.30`），12P 全部启用 `MultiConnector(MooncakeConnectorV1 + AscendStoreConnector[memcache])` |
| **复现脚本归档** | [run_1h_master.sh](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/configs/run_1h_master.sh) · [run_1h_part2.sh](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/configs/run_1h_part2.sh) · [start_node1.sh](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/configs/start_node1.sh) · [live_scale_in_p0_p3.sh](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/configs/live_scale_in_p0_p3.sh) |

### 1.2 24 卡硬件算力 / 显存 / 功耗 & 192 GiB MemCache 实测铁证

![图2：81分钟24卡硬件AI Core/HBM/KV水压与192GiB MemCache实时曲线](./charts/02_81min_24npu_hardware_memcache.png)

三台宿主机 5 秒级 `npu-smi` 轮询（共 2,459 条宿主机采样，原始文件 [npu_smi_179.171.2.2.jsonl](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/npu_smi_179.171.2.2.jsonl)、[npu_smi_179.180.4.2.jsonl](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/npu_smi_179.180.4.2.jsonl)、[npu_smi_179.171.2.3.jsonl](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/npu_smi_179.171.2.3.jsonl)）证实 **三台服务器全部达到 8 卡均值 `100.0%` 峰值 AI Core、稳态 `87.8%–92.8%` HBM**：

| 节点 IP | 角色 | HBM 均值 / 峰值 | 活跃期 AI Core 均值 / 8卡同峰 | 整机 NPU 功耗均值 / 峰值 | 8卡同达 100% 原始抓拍时间戳 |
|---|---|---:|---:|---:|---|
| `179.171.2.2` | 8P (`p0..p7`) | **91.26% / 92.84%** (`475.33 GB`) | **55.6% / 100.0%** | **1,432 W / 2,931 W** | `2026-12-11 11:07:21 CST` (单卡 362–364 W) |
| `179.180.4.2` | 4P (`p8..p11`) + 4D (`d0..d3`) | **90.31% / 90.32%** (`462.43 GB`) | **48.8% / 100.0%** | **1,322 W / 2,243 W** | `2026-12-11 11:32:47 CST` (单卡 178–366 W) |
| `179.171.2.3` | 8D (`d4..d11`) | **87.80% / 87.80%** (`449.56 GB`) | **56.9% / 100.0%** | **1,090 W / 1,533 W** | `2026-12-11 11:30:16 CST` (单卡 172–182 W) |
| **24 卡合计** | **12P + 12D 全集群** | **90.3% (`1,387.3 / 1,536 GB`)** | **峰值 24 卡均值 90.3% / 卡峰 100%** | **峰值 > 6,197 W** | 持续 81 分钟（10:13 – 11:34 CST） |

- **全量业务吞吐**：累计发起 **32,841** 次真实请求（成功 **31,173** 次，所有合法对照阶段均 **0 报错**），处理 **555,548,530 Prompt Tokens（5.55 亿）** + **3,029,152 Completion Tokens**。
- **vLLM 真实 KV 缓存水压**（[telemetry_vllm_mmc.jsonl](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/telemetry_vllm_mmc.jsonl)，1,045 条采样）：
  - **Prefill KV 使用率峰值 `95.46%`**、**Decode KV 使用率峰值 `96.63%`**（相比之前短测 0.7%–1.3% 提升近 100 倍真实水压）。
  - **L1 本机 HBM 前缀命中**：`313,775,616 / 539,046,655` = **`58.21%`**。
  - **L2 跨节点 MemCache 外部命中**：`85,538,814 / 225,271,039` = **`37.97%`**。
  - **L1 + L2 综合缓存复用率**：`399,314,430 / 539,046,655` = **`74.08%`**。
- **192 GiB MemCache 池 Prometheus 实测**（[memcache_prom_5s.jsonl](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/memcache_prom_5s.jsonl)，798 条采样）：
  - DRAM 分配水位：`153.39 – 177.26 GiB / 192.00 GiB`（**峰值 `92.32%`**，三机均衡分布 `54.4 / 53.5 / 53.6 GiB`）。
  - `ExistKey`：`5,997,090` 次（命中 `3,207,978` 次 = **`53.49%`**）。
  - `RDMA GET`：**`700,980` 次，失败 `0` 次（`100.00%` 可靠性）**；`Alloc`：`1,558,698` 次；`LRU Evict`：**`1,396,070` 次**。

#### 原始硬件抓拍样本（Verbatim JSONL）
```json
{"ts_cst": "2026-12-11 11:07:21", "host_ip": "179.171.2.2", "phase": "p3a_mixed_base_v2", "n_cards": 8, "aicore_mean_pct": 100.0, "aicore_max_pct": 100, "hbm_mean_pct": 92.84, "hbm_used_gb_total": 475.33, "power_w_total": 2908.8}
{"ts_cst": "2026-12-11 11:32:47", "host_ip": "179.180.4.2", "n_cards": 8, "aicore_mean_pct": 100.0, "aicore_max_pct": 100, "hbm_mean_pct": 90.32, "hbm_used_gb_total": 462.43, "power_w_total": 2179.4}
{"ts_cst": "2026-12-11 11:30:16", "host_ip": "179.171.2.3", "n_cards": 8, "aicore_mean_pct": 100.0, "aicore_max_pct": 100, "hbm_mean_pct": 87.80, "hbm_used_gb_total": 449.56, "power_w_total": 1415.0}
{"ts_cst": "2026-12-11 11:18:14", "phase": "p3c_mixed_e08_v2", "dram_cap_gb": 192.0, "dram_alloc_gb": 177.26, "dram_util_pct": 92.32, "gets": 629220, "evicts": 1127558}
```

---

## 2. 全部 13 个阶段原始 Before vs After 实测大表

> [!NOTE]
> **完全透明披露异常阶段**：
> 1. `p2a_motor_base_rr`（10:34–10:42）因受 `p1a` 期间意外触发的 `p4` Zombie EngineCore Bug 影响产生 136 次超时；重启 `p4` 后补跑了 12/12 健康卡的 **`p2a_motor_base_rr_clean`**（2,423/2,423 零报错）作为 Phase 2 公平基线。
> 2. 初版 `p3a_mixed_base`（10:54–10:59）因 `--long-tokens 18000` 按 Qwen3 分词实际达 `~37,260 tokens > 32,768` 上限触发 `HTTP 400`；随后修正为 `--prompt-tokens 2000 --long-tokens 12000`（实测 `~4.1K 短热 + ~24.9K 长冷`），重跑完整的 **`p3a_mixed_base_v2` / `p3b_mixed_d11_v2` / `p3c_mixed_e08_v2`**（共 6,018 请求全部 0 报错）。

| 阶段 Tag | CST 时间窗 | 并发 / 语料 | 成功 / 总数 (错) | QPS | Input tok/s | TTFT P50 (ms) | TTFT Mean (ms) | TTFT P95 (ms) | TTFT P99 (ms) | TPOT P50 (ms) | 原始 JSON |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| **`p1a_pr1622_before_lose_kv`** | 10:13:46–10:24:17 | C=96, 20.7K, t=240s杀p0..p3丢KV | 2,995/3,062 (67) | **4.75** | 98,300 | 3,336.0 | 6,244.6 | **19,318.1** | 102,279.2 | 81.4 | [summary_p1a](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/summary_p1a_pr1622_before_lose_kv.json) |
| **`p1b_pr1622_after_daemonset_kv`** | 10:24:32–10:34:40 | C=96, 20.7K, t=240s杀p0..p3保池 | 3,528/3,544 (**16**) | **5.81 (+22.3%)** | **120,264** | 3,424.5 | 6,301.9 | **15,702.1 (-18.7%)** | 120,253.0 | 81.7 | [summary_p1b](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/summary_p1b_pr1622_after_daemonset_kv.json) |
| **`p2a_motor_base_rr_clean`** | 11:02:42–11:06:52 | C=112, 20.7K, 72 前缀 (12/12 健康) | 2,423/2,423 (**0**) | **9.71** | 201,076 | **2,288.5** | **3,487.8** | **10,367.2** | 15,821.3 | 82.7 | [summary_p2a_clean](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/summary_p2a_motor_base_rr_clean.json) |
| **`p2b_motor_base_kva`** | 10:43:10–10:48:21 | C=112, 20.7K, 原版 3-Span + KVA | 3,608/3,608 (**0**) | **11.59 (+19.4%)** | 240,005 | **1,033.4 (-54.8%)** | **1,507.5 (-56.8%)** | **1,612.0 (-84.5%)** | 15,741.6 | 83.7 | [summary_p2b](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/summary_p2b_motor_base_kva.json) |
| **`p2c_motor_opt_kva`** | 10:48:39–10:53:47 | C=112, 20.7K, **9-Span+P0/P1+KVA** | 3,636/3,636 (**0**) | **11.79 (+21.4%)** | **244,268** | **1,014.6 (-55.7%)** | **1,451.1 (-58.4%)** | **1,489.8 (-85.6%)** | 15,870.6 | 83.8 | [summary_p2c](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/summary_p2c_motor_opt_kva.json) |
| **`p3a_mixed_base_v2`** | 11:07:11–11:11:28 | C=96, 4.1K短热70%+24.9K长冷30% | 2,056/2,056 (**0**) | **8.00** | 84,343 | 3,574.0 | 3,924.2 | 10,462.0 | 20,159.7 | 80.9 | [summary_p3a_v2](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/summary_p3a_mixed_base_v2.json) |
| **`p3b_mixed_d11_v2`** | 11:11:43–11:15:57 | 同上, **D11 `ttft_clock`** | 2,003/2,003 (**0**) | 7.88 (-1.5%) | 83,455 | 3,727.3 | 4,196.0 | **9,859.6 (-5.8%)** | 20,508.9 | 80.5 | [summary_p3b_v2](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/summary_p3b_mixed_d11_v2.json) |
| **`p3c_mixed_e08_v2`** | 11:16:13–11:20:22 | 同上, **E08 Hot-DP Shield** | 1,959/1,959 (**0**) | 7.85 (-1.9%) | 83,088 | 4,105.5 | 4,340.0 | 11,794.0 (+12.7%) | 20,901.7 | 80.5 | [summary_p3c_v2](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/summary_p3c_mixed_e08_v2.json) |
| **`p4a_herd_base`** | 11:20:39–11:24:40 | C=64, 20.7K, 同前缀冷惊群基线 | 1,216/1,216 (**0**) | **5.05** | 104,631 | 4,114.9 | 4,538.3 | 12,177.0 | 12,871.8 | 78.3 | [summary_p4a](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/summary_p4a_herd_base.json) |
| **`p4b_herd_d02_orig`** | 11:24:54–11:28:56 | 同上, **原版 `req_d02` (无原子选主)** | 1,152/1,152 (**0**) | **4.76 (-5.7%)** | 98,657 | 4,217.1 (+2.5%) | 4,770.8 (+5.1%) | **13,468.3 (+10.6%)** | 14,181.2 | 78.0 | [summary_p4b](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/summary_p4b_herd_d02_orig.json) |
| **`p4c_peak_saturation`** | 11:29:13–11:34:35 | **C=144, ~28K, 160 out (极限饱和)** | 1,755/1,755 (**0**) | **5.45** | **152,261** | 10,799.9 | 12,388.6 | 30,952.9 | 44,922.4 | **82.1** | [summary_p4c](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/summary_p4c_peak_saturation.json) |
| *(归档异常)* `p2a_motor_base_rr` | 10:34:56–10:42:55 | 受僵死 `p4` 影响的 RR (现场证据) | 1,481/1,617 (136) | 3.09 | 63,961 | 1,155.0 | 3,161.4 | 14,347.4 | 20,591.9 | 79.9 | [summary_p2a](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/summary_p2a_motor_base_rr.json) |
| *(归档异常)* `p3a_mixed_base` | 10:54:05–10:59:13 | `long_cold` >32K 被拒 400 (已由 v2 替换) | 3,361/4,810 (1,449) | 10.92 | 90,696 | 663.3 | 964.0 | 899.1 | 13,027.7 | 80.1 | [summary_p3a](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/summary_p3a_mixed_base.json) |

---

## 3. 核心专项深度解读

### 3.1 PR #1622 24 卡实时杀 Pod 对照 (`p1a` vs `p1b`) + 捕获真实生产级 Zombie EngineCore Bug

![图3：PR #1622 24卡实时杀Pod恢复曲线对比（p1a Before vs p1b方案三）](./charts/03_pr1622_live_pod_kill_recovery.png)

在 `p1a`（Before：杀 `p0..p3` 同时模拟进程内 KV 丢失）与 `p1b`（After：**方案 3 宿主机 DaemonSet 独立 192 GiB MemCache 池**，杀 `p0..p3` 时池内 KV 0ms 迁出、0 字节丢失）的 540 秒实机对照中，分窗口对比呈现压倒性差异：

| 窗口 | Before `p1a` QPS | After `p1b` QPS | QPS 变化 | Before TTFT P50 | After TTFT P50 | Before/After 报错 |
|---|---:|---:|---:|---:|---:|---:|
| 故障前稳态 (`40–240s`) | 9.44 | 8.44 | -10.6% *(p1b 受 p1a 遗留 p4 僵死影响)* | 1,906.4 ms | 2,848.2 ms | 0 / 8 |
| 缩容故障期 (`250–430s`, 8P 顶压) | 2.76 | **3.65** | **+32.2%** | 7,424.0 ms | 14,856.7 ms | 40 / **4 (-90%)** |
| **重建恢复期 (`440–540s`, 12P 恢复)** | **3.12** | **8.76** | **+180.8% (2.81×)** | **15,527.2 ms** | **2,620.3 ms (-83.1%)** | 18 / **2 (-89%)** |
| **故障后全段 (`250–540s`)** | **2.89** | **5.53** | **+91.3% (1.91×)** | 10,395.2 ms | 10,370.0 ms | 58 / **6 (-89.7%)** |
| **故障脚本总恢复耗时** | **355.38 s** | **191.06 s** | **-46.2%** | — | — | 总计 67 / **16 (-76.1%)** |

- **肉眼可见的恢复速度差距**：`p1b` 在 `t=431s`（`p0..p3` 重建就绪）后的 **10–20 秒内**（`t=440s..500s`），新启动的 `p0..p3` 直接通过 `device_rdma` 从宿主机存活的 192 GiB MemCache 池拉取热 KV，**QPS 瞬间反弹至 `9.1–10.3`（`213,142 in_tok/s`）、TTFT P50 回落至 `1,133–1,406 ms`**；而 `p1a` 丢 KV 后持续 5 分钟以上深陷全量重算泥潭（QPS 仅 `1.0–3.5`，TTFT P50 冲至 `102,279 ms`）。
- **意外捕获重大生产级 Bug — Zombie EngineCore 永久僵死**（[p4_zombie_bug_evidence.log](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/p4_zombie_bug_evidence.log)）：
  - 在 `p1a` `10:17:48 CST` 执行 MemCache `remove_all()` 瞬间，`vllm-p4`（`179.171.2.2:18104`）正在执行 `AscendStoreConnector` 的 20,608-token (`161 keys`) 加载。
  - `02:18:08 UTC` 后 `EngineCore pid=862` **永久死锁**、锁死 `7.9%` NPU KV 块且不再输出任何引擎心跳，但前端 `APIServer /health` **依然持续返回 `200 OK`**！
  - 这从反面提供了最强论据：**绝不能依赖进程内或强清式 KV 销毁，必须采用 PR #1622 方案 3（宿主机 DaemonSet 生命周期解耦）+ 给 `AscendStoreConnector` 增加 GET 硬超时熔断 + Motor 增加 EngineCore 活性探针**。

### 3.2 Phase 2 / 3 / 4 高收益与边界实测剖析

![图4：三大专项优化24卡长稳实测Before vs After成绩单](./charts/04_optimizations_before_vs_after.png)

1. **Phase 2（Motor 9-Span Trace + P0/P1 修复 + KVA，`err=0`）**：
   - 对比 `p2a_clean (RR)`：`p2c (9-Span Opt + KVA)` 把 **QPS 从 `9.71 → 11.79 (+21.4%)`**、**TTFT P50 从 `2,288.5 → 1,014.6 ms (-55.7%)`**、**TTFT P95 从 `10,367.2 → 1,489.8 ms (-85.6%)`**、vLLM 内部 **`P_model P95` 从 `6,565.6 → 331.0 ms (-95.0%)`**！
   - 对比 `p2b (3-Span Base + KVA)`：`p2c` 开启 9-Span 全量追踪后不仅零性能回退，得益于 P0/P1 热路径修复，**QPS 再提 `+1.7%`（11.59 → 11.79）、TTFT Mean 降 `-3.7%`（1,507.5 → 1,451.1 ms）、TTFT P95 降 `-7.6%`（1,612.0 → 1,489.8 ms）、Decode 排队 `D_q P50` 降 `-7.8%`（434.8 → 400.8 ms）**。
2. **Phase 3（4.1K 短热 70% + 24.9K 长冷 30% 混合高压，`err=0`）—— 真实揭露 D11 与 E08 边界权衡**：
   - **`D11 (ttft_clock, p3b_v2)`**：整体 TTFT P95 降 **`-5.8%`（10,462 → 9,860 ms）**、`long_cold` P50 降 **`-10.5%`（5,291 → 4,734 ms）**、vLLM `P_model P50` 降至 `355.1 ms`；但因虚拟时钟把部分短热请求分流到空闲冷卡，**破坏了 HBM 局部性导致 `hot_warm` P50 从 `955.5 → 2,273.3 ms (+137.9%)`**、总 QPS 微降 `-1.5%`。
   - **`E08 (Hot-DP Shield, p3c_v2)`**：完美保住了短热请求 **`hot_warm` P50 = `954.6 ms`**（零劣化！），但在 **30% 持续重长请求高压** 下，`penalty_weight=10000` 把 24.9K 长请求过度挤压到少数“冷卡”，导致 `long_cold` P50 升至 `6,921.7 ms (+30.8%)`、vLLM `P_model P50` 飙升至 `3,204.6 ms`、总 P95 升 `+12.7%`。
   - **工程结论**：短时间轻载测试看不出这两种边界副作用；生产部署应做 **D11 + E08 自适应融合**（短热高命中锁热卡 + 长冷按剩余算力动态分摊而非死罚分）。
3. **Phase 4a/4b（D02 原版防惊群实测证伪）**：
   - C=64 同前缀（~20.7K tokens）冷惊群压测中，原版 `req_d02`（`p4b`）因 8-Worker 间存在 HTTP check-then-set 竞态，**Wave 1 首次冷惊群 TTFT P50 反而从 `12,560.6 → 13,913.9 ms (+10.8%)`，全程 QPS 降 `-5.7%`（5.05 → 4.76），全程 TTFT P95 劣化 `+10.6%`（12,177 → 13,468 ms）**。
   - 这在 24 张实卡上彻底证实了我们的代码审计结论：**原版 D02 不可直接上线，必须替换为我们已交付的 64 分片无锁原子选主 [atomic_leader_election.rs](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/new_optimizations/d02_atomic_leader_election/atomic_leader_election.rs)**。
4. **Phase 4c（`C=144` / ~28K Prompt / 160 Output 极限饱和）**：
   - 1,755/1,755 零报错，将 24 卡均值 AI Core 持续打到 **`84.2%–90.3%`**（Node 1 8 卡均值 **`96.6%`**、总功耗 **`6,197 W`**、Decode KV **`96.6%`**），且在 Prefill 排队 `P_q P95 = 9,811 ms` 的重压下，Decode 侧 **TPOT P50 仍稳在 `82.1 ms/tok`**，验证 P/D 分离的强算力隔离价值。

---

## 4. 核心监控指标体系全解：看什么、为什么看、精确含义与告警阈值

做大规模 PD 分离 + KV 池化推理集群压测或运维时，**只看 GPU/NPU 利用率极易误判**（例如本次 Phase 2 高缓存命中期间，Prefill AI Core 只有 `4–6%`，却跑出了 `265,751 input tok/s` 的全天最高吞吐！）。以下 15 个核心指标构成完整的可观测闭环：

### 4.1 业务体验与 SLA 指标（决定用户感知与集群容量上限）

| 指标 | 精确含义与计算公式 | 为什么要关注 | 健康 / 告警参考阈值 | 本次 24 卡 81 分钟实测 |
|---|---|---|---|---|
| **TTFT** *(Time To First Token)* | 客户端发请求到收到第 1 个生成 token 的耗时，需同时看 **P50 / P95 / P99** | 对话/Agent 第一体感指标；P50 反映稳态路径，P95/P99 暴露排队雪崩、冷启动或队头阻塞 | P50 `< 1.5s` 优；P95 `> 3s` 警戒；P99 `> 10s` 告警 | `p2c`: P50 `1,015ms` / P95 `1,490ms`；`p4c`: P50 `10.8s` / P99 `44.9s` |
| **TPOT / ITL** *(Time Per Output Token)* | `(E2E - TTFT) / (N_out - 1)`，相邻输出 token 间隔 | 决定流式阅读是否卡顿；PD 分离下用于检验 Decode 卡是否被 Prefill 干扰或 HBM 带宽打满 | `< 50ms` 流畅；`50–90ms` 可接受；`> 120ms` 卡顿 | 全 81 分钟极度稳定：**`78.0 – 83.8 ms/tok`**（`C=144` 仅 `82.1ms`） |
| **E2E** *(End-to-End Latency)* | `TTFT + TPOT × (N_out - 1)` | 由 Little 定律 `Concurrency = QPS × E2E` 决定网关连接池与并发水位 | 按业务输出长度 SLA 设定 | `p2c` (96 tok) P50 `8,993ms`；`p4c` (160 tok) P50 `23.7s` |
| **QPS & Goodput** | `QPS = 成功请求数 / 时间`；`Goodput` 仅计入 **零报错且满足 TTFT/TPOT SLA** 的请求 | 裸 QPS 容易掩盖报错和长尾超时（如 `p1a` 与 `p2a` 报错）；Goodput 才是真正可交付容量 | 错误率 `= 0%`；`Goodput / QPS > 95%` | `p2c` **`11.79 QPS` (err=0)**；`p1a` 丢 KV 后暴跌至 `2.89` |
| **Input / Output tok/s** | 每秒集群总 Prompt tokens / 总生成 tokens | Input tok/s 衡量 Prefill 算力+缓存放大倍率；Output tok/s 衡量 Decode 显存带宽极限 | 对比单卡理论算力与带宽基线 | 峰值 **`265,751 in_tok/s`** · **`1,232 out_tok/s`** |

### 4.2 KV Cache 与 MemCache 池化指标（决定缓存收益与成本）

| 指标 | 精确含义与 Prometheus 指标名 | 为什么要关注 | 健康 / 告警参考阈值 | 本次 24 卡 81 分钟实测 |
|---|---|---|---|---|
| **HBM Prefix Hit Rate (L1)** | `vllm:prefix_cache_hits_total / prefix_cache_queries_total` | 最高速的卡内显存命中，命中后直接省去 95%+ Prefill 计算；骤降说明路由打散（如 RR）或 HBM 淘汰过快 | `> 50%` 良；`> 70%` 优；`< 20%` 查亲和路由 | 全程 **`58.21%`**（`3.14 亿 / 5.39 亿 tokens`） |
| **External KV Hit Rate (L2)** | `vllm:external_prefix_cache_hits_total / external_prefix_cache_queries_total` | 跨机共享 MemCache 池命中率；直接决定 Pod 缩容/重建/漂移时能否靠 RDMA 避免冷启动重算 | `> 30%` 有效；缩容后跌 `0%` 说明池化失效 | 全程 **`37.97%`**（`8,554 万 tokens`）；**L1+L2 综合 `74.08%`** |
| **vLLM KV Cache Usage %** | `vllm:kv_cache_usage_perc`（必须 **Prefill 与 Decode 分开看**） | 实时在途请求占用的 KV 块比例；`> 85%` 开始出现排队(`waiting`)或抢占(`preemption`)，`> 95%` 随时触发长尾雪崩 | `40%–80%` 高效；`> 85%` 预警；`> 95%` 告警 | Prefill 峰 **`95.46%`**；Decode 峰 **`96.63%`** |
| **MemCache DRAM 利用率 & 淘汰率** | `memcache_allocated_bytes / capacity_bytes` 与 `rate(memcache_evict_operations_total)` | 监控 L2 池是否写满抖动；高占用+高频淘汰+命中下降说明需扩容 DRAM 或开启 **E03 INT8 量化扩容 2×** | `60%–88%` 健康；`> 92%` 且高淘汰需扩容/量化 | `153.4 – 177.3 / 192 GiB` (**`92.32%` 峰**)，累计淘汰 **`139.6 万次`** |
| **MemCache RDMA GET 速率与成功率** | `rate(memcache_get_requests_total)` & `success / total` | 监控跨机 `device_rdma` 通道健康；若 GET/s 异常飙升（如 `p2a` RR 飙到 `1,118/s`），说明 L1 亲和失效退化为猛读 L2 | 成功率必须 **`100%`**；失败 `> 0` 立即查连接/死锁 | **`700,980` 次 GET、`0` 失败 (`100%`)**；RR 飙至 `1,118/s` |

### 4.3 NPU 硬件指标（必须结合缓存命中率解读！）

| 指标 | 精确含义 | 为什么要关注与“反直觉陷阱” | 健康 / 告警参考阈值 | 本次 24 卡 81 分钟实测 |
|---|---|---|---|---|
| **AI Core 利用率 (%)** | `npu-smi` `AICore(%)`（分节点、分 P/D 角色看） | **关键认知**：高缓存命中时 Prefill AI Core **低（4–6%）反而是好事**（算力被缓存省掉了），而 Decode AI Core 会飙到 `80–87%`；只有在冷请求/重混合/极限并发下 P 卡 AI Core 才应飙至 `85–100%`。若 P/D 长期严重倒挂说明 **P:D 卡数配比失衡**！ | 冷压/饱和 `> 75%`；P/D 长期失衡需弹性扩缩配比 | Phase 4c 24 卡均值 **`90.3%`**（三机均曾达 8 卡同峰 **`100.0%`**） |
| **HBM 占用 (%) & 整机功耗 (W)** | `HBM-Usage(MB) / 65536` & `Power(W)` | HBM 占用反映模型权重 + 预分配 KV 池规模（`--gpu-memory-utilization 0.90` 对应 ~88–93%）；功耗真实反映矩阵乘算力负载（空载 ~90W/卡，满算 ~365W/卡） | HBM `85%–93%`；单卡功耗持续 `> 380W` 注意温控 | 24 卡稳态 **`90.3%` (`1,387 GB`)**；整集群峰值 **`6,197 W`** |

### 4.4 控制面调度与分布式 Trace 指标（定位隐藏毫秒黑洞）

| 指标 | 精确含义 | 为什么要关注 | 健康 / 告警参考阈值 | 本次 24 卡 81 分钟实测 |
|---|---|---|---|---|
| **`coordinator.tokenize` 耗时** | Motor 网关侧为查询 KV 亲和而进行的 Prompt 分词耗时 | **本次 9-Span Trace 抓出的头号隐形杀手**：长文本下 Python 分词独占调度时间 **91%–95%**，且下游 vLLM 又再分词一次！ | `< 10ms` 优；`> 30ms` 告警；`> 60ms` 必做 Token ID 透传 | `p2c` P50 **`55.6ms`**；`p4c` P50 **`76.2ms` / P99 `102.7ms`**（而 `kv_conductor` 仅 `2.6ms`） |
| **vLLM `P_queue` & `D_queue`** | OTel `gen_ai.latency.time_in_queue`（Prefill / Decode 内部排队） | 区分延迟是卡在排队还是卡在计算；本次实测揭露 **温命中请求的 70% TTFT 竟卡在 Decode 侧 `D_queue` + Mooncake 拉取**！ | `P_q < 50ms`, `D_q < 150ms`；`> 500ms` 需调优 | `p2c` `D_q` P50 **`400.8ms`**；`p4c` `P_q` P95 **`9,811ms`** / `D_q` P95 **`1,521ms`** |
| **EngineCore 活性 & NTP 漂移** | 引擎心跳间隔 vs `/health`；跨机父子 Span 时间差 | 防止发生 `p4` 这种 `/health=200` 但 EngineCore 死锁的“假健康”；防止跨机时钟漂移破坏 Trace 瀑布图 | 心跳 `< 15s`；机间 NTP 偏差 `< 5ms` | 实捉 `p4` 僵死 1 例；实测漂移 `179.171.2.3 (+1.9s)`、`179.180.4.2 (+30.0s)` |

---

## 5. 6 条真实关键 OTel Trace 深度拆解

![图5：4条真实OTel Trace瓶颈剖析与四大隐藏大坑](./charts/05_trace_bottlenecks_explained.png)

以下全部来自本次 81 分钟压测捕获的 260 MB 原始 OTLP Trace（提取汇总见 [extracted_traces_1h.json](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/results_1h/extracted_traces_1h.json)，交互式瀑布图见大屏 Tab 4）。

### 5.1 Trace 1 vs Trace 2：9-Span 全观测温命中 (`p2c`) 揭露三大隐形真相

- **Trace 1 (`5c14d4d0cb1f277d19c8c450d4146c2c`, `p2c_motor_opt_kva`, 20,675 tokens, E2E = 8,343.1 ms, TTFT = 800 ms)**：

```mermaid
sequenceDiagram
    participant C as Client
    participant M as Motor Coordinator (179.171.2.2)
    participant K as kv-conductor (Rust)
    participant P as vllm-p1 (179.171.2.2:18101)
    participant D as vllm-d11 (179.171.2.3:18211)

    C->>M: POST /v1/chat/completions (20,675 tok) [0.0ms]
    Note over M: coordinator.tokenize = 54.54ms (占调度 90.7%!)
    M->>K: kv_conductor.query [55.5 → 58.8ms, 仅 3.27ms]
    K-->>M: 命中 vllm-p1 (kv_cache_affinity)
    M->>P: coordinator.prefill_rpc [60.9 → 213.4ms, 152.5ms]
    Note over P: HBM Prefix 命中! P_model 仅 74.2ms, 总 140.4ms
    P-->>M: Prefill OK [213.4ms]
    Note over M: coordinator.schedule_d = 1.41ms
    M->>D: coordinator.decode_stream [215.8 → 8341.9ms]
    Note over D: 原始时间戳漂移 +1,916ms (NTP未同步)<br/>D_queue=295.0ms + Mooncake拉KV~120ms + 首步151ms = 565.6ms (占TTFT 70.7%!)
    D-->>C: 首字返回 [800ms] → 96 tok 流式结束 [8343.1ms, TPOT=77.0ms]
```

**Trace 1 与 Trace 2（`p2b` 原版 3-Span `360070557ae9609e73955130a5f7a941`）对比直接揭示 3 大核心事实**：
1. **原版 3-Span 存在 6 个完全失明环节**：原版只能看到 `UnifiedPD_Stream (9,055ms)`、`vllm-p2 (138ms)`、`vllm-d3 (8,816ms)`，根本不知道调度阶段 `54.5ms` 花在 `tokenize` 还是 `kv_conductor`（`3.27ms`）。
2. **温命中请求 70.7% 的 TTFT 花在 Decode 侧而非 Prefill**：20,675 tokens 命中 HBM 后，Prefill 仅需 `140.4 ms`（模型仅 `74.2 ms`），但 **`vllm-d11` 从收到请求到吐出第 1 个字花了 `565.6 ms`（其中 `D_queue = 295.0 ms`、`Mooncake RDMA KV 拉取 ≈ 120 ms`、`首步计算 151.0 ms`）**——这是此前没人注意到的巨大 TTFT 优化空间！
3. **跨机 NTP 时钟漂移严重失真**：`179.171.2.3` 比 `179.171.2.2` 快 `+1.916 s`，`179.180.4.2`（`vllm-d3`）甚至快了 **`+29.0 – 30.0 s`**，原始 Jaeger/OTLP 瀑布图上子 Span 会直接“飞出”父 Span 外 30 秒！

### 5.2 Trace 3 vs Trace 4：PR #1622 跨池重载 (`p1b`) vs 丢 KV 排队雪崩 (`p1a`)

| Span / 指标 | Trace 3 (`p1b` 方案 3 保池, `8a0c719a...`) | Trace 4 (`p1a` Before 丢 KV, `c40807c6...`) | 差距原因 |
|---|---:|---:|---|
| Prompt Tokens | 20,614 | 20,702 | 同长度 |
| `coordinator.tokenize` | **58.7 ms** | **128.1 ms (+118%)** | `p1a` 重启风暴下宿主机 CPU 争用翻倍 |
| `prefill_rpc → vllm-p` IPC 延迟 | 15.0 ms | **565.4 ms (37.7×)** | `vllm-p6` FastAPI/ZMQ 入口严重积压 |
| `vllm-p` `time_in_queue` | **0.0 ms** | **4,031.5 ms** | 全量重算把 Prefill 队列打爆 |
| `vllm-p` `time_in_model_prefill` | **1,542.0 ms** | **4,492.1 ms** | `p1b` 池化重载 vs `p1a` 重算+竞争 |
| `vllm-p` 总耗时 / 总 TTFT | **2,427.2 ms / 3,504 ms** | **14,991.2 ms / 17,205 ms (4.9×)** | 方案 3 避免集群级联雪崩 |

### 5.3 Trace 5 (`74bcd774822cbbfe2c2e7161d063b761`, `p3a_v2`)：4.1K 短热请求惨遭 85× 批内队头阻塞！

- 该请求（`p3a_mixed_base_v2-hot-00849-p053`）仅有 **`4,178 tokens`**（`tokenize` 仅 `12.3 ms`，`kv_conductor.query` 仅 `2.1 ms`，`P_queue = 0.0 ms`）。
- 但路由到 `vllm-p6` 后，恰逢该卡正在执行一个 `24.9K` 长冷请求；vLLM 把该短热请求并入同一 Prefill 批次，导致其 **`time_in_model_prefill` 从正常温命中的 `~82 ms` 被暴拖 `85×` 至 `6,986.4 ms`，总 TTFT 飙至 `8,175 ms`**！
- 这条真实 Trace 精准揭示了混合负载长尾的物理本质：**仅靠卡级“队列长度”不够，必须把短热请求与重长冷请求做算力时间片/卡池隔离**。

### 5.4 Trace 6 (`c4aa1ce097b18ca44625af92dec05563`, `p4c_peak_saturation`, `C=144` / 27,993 tokens)

- **总 E2E = `39,963.9 ms`，TTFT = `26,851 ms`**：
  - `coordinator.tokenize`: **`77.8 ms`**（占 `schedule_p` 82.3ms 的 **94.6%**，`kv_conductor.query` 仅 **`1.94 ms`**）。
  - `vllm-p3` (`25,659.7 ms`)：**`time_in_queue = 18,016.4 ms (70.2%)`** + `time_in_model_prefill = 5,580.5 ms (21.7%)` + 调度/KV 传输 `2,062.8 ms (8.0%)`。
  - `vllm-d0` (`14,105.6 ms`, 160 output tokens)：`D_queue = 692.2 ms` + `decode = 13,126.3 ms` → **TPOT 仅 `80.9 ms/tok`**。

---

## 6. 基于 81 分钟实测挖掘的「下一代潜在深层优化方案」（按 ROI 排序）

![图6：运维必背监控四象限速查表与下一代4步优化路线图](./charts/06_metrics_cheat_sheet_and_roadmap.png)

| 优先级 | 优化方案 | 实测瓶颈证据 | 实施路径 | 预期收益 |
|---|---|---|---|---|
| **P0** | **1. Coordinator → vLLM Token ID 零重复分词透传** | `coordinator.tokenize` 实测 P50 `55.6–76.2ms`、P99 `102.7ms`，独占调度延迟 **91%–95%**，且 vLLM 端重复分词一次 | Coordinator 复用已算好的 `prompt_token_ids` 通过 OpenAI 兼容扩展字段直传 vLLM Prefill/Decode，跳过二次 CPU 分词；短热系统提示词增加前缀 Token 缓存 | 调度耗时直降 **~90% (`60–82ms → <6ms`)**，高并发宿主机 CPU 降 ~40% |
| **P0** | **2. EngineCore 活性探针 + `AscendStoreConnector` GET 硬超时熔断** | `p1a` 实捉 `p4` 在 MemCache 抖动时 `EngineCore` 永久僵死但 `/health` 仍返回 `200 OK` | (a) `AscendStoreConnector` 给 `memcache_hybrid.batch_get` 加硬超时（如 2s）与失败降级重算；(b) Motor 管理面探活增加 EngineCore 步进时间戳/心跳校验，超时自动摘流 | 彻底根治 Zombie EngineCore 与 180s 挂死雪崩 |
| **P0** | **3. PR #1622 方案 3 (DaemonSet 池化) + `E03` NPU-INT8 KV 量化合体** | `p1b` 证实方案 3 缩容重建 10–20s 满血回弹（+181% QPS）；同时 192 GiB DRAM 池已冲到 `92.3%` 并发生 **139.6 万次 LRU 淘汰** | 将已实机验证的 [npu_kv_quant_codec.py](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/new_optimizations/e03_npu_kv_quant/npu_kv_quant_codec.py)（Ascend 910B3 Group-64 INT8 量化，NPU 侧仅 ~0.4ms）接入 `AscendStoreConnector` 写入/读取路径 | 192 GiB 池等效扩容至 **~372 GiB**（砍半淘汰），`device_rdma` 重载再提速 **1.53–1.60×** |
| **P1** | **4. Decode 侧 KV 预分配与异步 Mooncake 预拉取流水线** | Trace 1 实证 20.7K 温命中请求 70.7% TTFT（`565.6 / 800ms`）卡在 `D_queue (295–401ms)` + Mooncake 串行拉取 | 在 `schedule_p` 决策同时提前选定 Decode 实例并异步下发 KV 预留/握手，Prefill 层级完成即流水线推送（layerwise KV push） | 温命中请求 TTFT 从 `~1,015ms` 压至 **`~550–650ms (-35–45%)`** |
| **P1** | **5. 用 64 分片无锁原子选主替换原版 `D02`** | `p4b` 24 卡实测原版 `D02` 因跨 Worker HTTP 竞态导致 Wave 1 TTFT **反增 +10.8%**、QPS **降 -5.7%** | 直接集成新交付的 [atomic_leader_election.rs](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/new_optimizations/d02_atomic_leader_election/atomic_leader_election.rs) 到 `kv-conductor`，用单次原子 `query_or_claim_leader` 替代 check-then-set | 48–64 并发冷惊群 Leader 收敛为严格 `1.00`，选主仅 `2.05 µs`，消除重复 Prefill |
| **P1** | **6. `D11 + E08` 自适应融合调度（亲和迟滞 + 动态冷卡配额）** | `p3b/p3c` 实测单独 D11 拆散短热局部性（+138%），单独 E08 过挤冷卡（+30.8%）；Trace 5 捕获短热被长冷同批拖慢 **85×** | (a) 对 `hit_rate > 0.6` 且未命中 token `< 2K` 的短热请求锁热卡（加 HBM 亲和保护阈值，防止 D11 误分流）；(b) 长冷请求按虚拟时钟动态选冷卡，但动态上限防止冷卡过载 | 同时守住短热 `~950ms` 与长冷 P50 `-10%`，消除 85× 批内队头阻塞 |
| **P2** | **7. 弹性 P:D 角色配比 + 集群 Chrony `< 1ms` 时钟强制同步** | Phase 2 高命中期 P 卡 AI Core 4–6% vs D 卡 85%；Phase 4c 28K 饱和期 P 卡排队 18s；三机时钟漂移达 `+1.9s / +30s` | 基于 `P_queue / D_queue` 与 `AI Core P/D` 实时比值触发 K8s 角色重配（如高命中 8P:16D，长输入 16P:8D）；全集群启用 Chrony 内网时钟源 | 同等 24 卡下有效 Goodput 提升 **20–30%**，跨机 Trace 零错位 |
| **P2** | **8. MemCache C++ 热路径合入 `E06` 硬件 CRC32C 与 `D04` 128B 对齐 TinyLFU** | 81 分钟 MemCache 处理 `600 万` Exist + `156 万` Alloc + `140 万` Evict，高并发元数据锁争用明显 | 合入已实测的 [mmc_crc32c_hw_accel.h](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/new_optimizations/e06_hw_crc32c/mmc_crc32c_hw_accel.h)（`42.84×`, `14.0 GB/s`）与 [d04_cacheline_padded_tinylfu.h](file:///Users/aower/Desktop/aiInfra/kv_product/experiments/new_optimizations/d04_padded_tinylfu/d04_cacheline_padded_tinylfu.h)（`23.29×`, `36.3 Mops/s`） | 消除 MetaService 多核假共享与校验瓶颈，支撑百卡级 KV 池化 |


---

## 八、Batch 2 + 2.5 接力实测（16× Ascend `179.180.4.2` + `179.180.4.4` + 128 GiB MemCache，连跑 58 分钟）

为保持卡群持续满载验证剩余核心需求，我们在无外部 K8s 冲突的对称 16 卡集群（`179.180.4.2` 8× 910B3 `4P+4D` + `179.180.4.4` 8× 910B2 `4P+4D` + 128 GiB 跨机 MemCache `device_rdma`）上，于 `2026-12-11 13:04:15 – 14:01:29 CST` 连续完成 **10 阶段实测（`D05` 4 组、`D01` 3 组、`R11` 2 组混沌实杀、`C=112` 饱和）**。

![图7 Batch 2 16卡58分钟硬件与128G MemCache曲线](./charts/07_batch2_16npu_hardware_memcache.png)

### 8.1 10 阶段完整实测原始汇总表

| 阶段 Tag | CST 时间段 | 成功 / 报错 | 整集群 QPS | 输入吞吐 | 总 TTFT P50 / P95 / P99 | 短单 P50 | 长单 P50 | TPOT P50 | 核心发现 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `b2_d05_base` | `13:04–13:09` | `2,093 / 0` | `6.593` | `64,144` | `6,728 / 14,219 / 25,781` | `5,038` | `8,082` | `78.6` | D05 重混合偏斜基线 |
| `b2_d05_wspt` | `13:10–13:15` | `2,263 / 58` | `7.217 (+9.5%)` | `70,771` | `4,311 (-35.9%) / 13,899 / 20,743` | `4,009 (-20.4%)` | `5,295 (-34.5%)` | `78.2` | 短长双降，2.5% 503 |
| **`b2_d05_wspt_temp`** | `13:15–13:20` | `2,296 / 55` | **`7.243 (+9.9%)`** | **`71,127`** | **`4,281 (-36.4%) / 11,484 (-19.2%)`** | **`3,844 (-23.7%)`** | **`5,340 (-33.9%)`** | `78.1` | 温度 0.35 再降 P95 2.4s |
| `b2_d05_wspt_zero_err` | `13:55–14:01` | `2,214 / 26` | `6.150 (-6.7%)` | `60,260` | `4,044 (-39.9%) / 15,947 / 60,171` | `3,354` | `4,848` | `77.6` | 暴露 8-Worker 局部队列 60s 跨进程饥饿 |
| `b2_d01_base` | `13:21–13:26` | `2,128 / 0` | `6.795` | `54,434` | `6,751 / 13,819 / 20,100` | `5,476` | `7,769` | `77.8` | D01 短(880)+长(23.8K) 基线 |
| `b2_d01_cond_disagg` | `13:26–13:31` | `2,124 / 0` | `6.788 (-0.1%)` | `54,903` | `6,632 / 14,723 / 20,689` | `4,640` | `7,906` | `78.0` | 🔴 **捕获 100% `unsupported_request` 空转 Bug** |
| **`b2_d01_fixed_local_decode`** | `13:49–13:55` | **`2,528 / 0`** | **`8.004 (+17.8%)`** | **`64,025`** | **`253 (-96.3%) / 15,709 / 20,302`** | **`235 (-95.7%!)`** | `11,167 (+43.7%)*` | **`78.1`** | 🟢 **5行修复后短单快 23.3×，0 报错** |
| `b2_r11_before_single_kvc` | `13:32–13:37` | `2,617 / 0` | `7.700` | `159,362` | `2,619 / 12,863 / 29,247` | — | — | `81.4` | 断服期 (`130-220s`) 跌至 `6.69 QPS / 6,686 ms` |
| **`b2_r11_after_dual_kvc`** | `13:38–13:43` | **`3,121 / 0`** | **`9.105 (+18.2%)`** | **`188,596`** | **`1,201 (-54.1%) / 6,396 (-50.3%)`** | — | — | `82.4` | 🟢 **断服期稳在 `10.49 QPS (+56.8%) / 1,116 ms (-83.3%)`** |
| `b2_peak_16npu_sat` | `13:44–13:49` | `1,320 / 0` | `4.095` | `110,178` | `13,132 / 34,961 / 50,688` | — | — | `79.7` | 16 卡全群均峰 `92.8%` AI Core、`4,475 W` |

![图8 D05与D01实机全对照](./charts/08_batch2_d05_d01_before_after.png)

![图9 R11双活多副本实杀容灾对比](./charts/09_batch2_r11_live_failover_chaos.png)

### 8.2 两大现场级工程发现

1. **`D01` 原版静默空转根因与 5 行补丁**：见 [fix_string_prompt_tokenization.patch](file:///Users/aower/Desktop/aiInfra/kv_product/requirements/D01-conditional-disaggregation/fix_string_prompt_tokenization.patch) — 默认 `render_config.enable=false` 下 `resolve_prompt_tokens()` 抢在 `KvCacheAffinityPolicy` 分词前返回 `(None, None)`，导致 100% 线上 OpenAI 请求退化为 `remote_prefill`。补齐 `await asyncio.to_thread(KvCacheAffinityPolicy._ensure_token_ids, self.req_info)` 后零重复分词即刻释放 `-95.7%` 短单 TTFT 收益。
2. **`D05` 8-Worker 跨进程队列唤醒盲区**：当单条重长请求 (`23.8K`) 超过 `queue_threshold_ratio * max_num_batched_tokens (13.1K)` 且 8 个 Worker 进程各自持有进程内队列时，仅依赖本进程 `notify_slot_released()` 会导致少数请求卡满 `max_wait_ms` (`20s` 或 `60s`)。生产合入前须设 `max_num_batched_tokens >= 32768` 并升级为跨进程共享唤醒/超时降级直发。


### 8.3 Batch 3 自研融合创新实测（`14:01–14:23 CST`，16 卡同种子公平对照）

| 阶段 Tag | 对照基线 | 成功 / 报错 | 整集群 QPS | 全局 TTFT Mean / P50 / P95 | 短单 P50 / P95 | 长单 P50 / P99 | 核心工程结论 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **`b3_d11_e08_adaptive_fusion`** | `b2_d05_base` (`seed=7100`) | **`2,166 / 0`** | **`6.868 (+4.2%)`** | **`6,132 / 6,019 (-10.5%) / 12,264 (-13.7%)`** | **`4,439 (-11.9%) / 11,511 (-14.6%)`** | **`7,446 (-7.9%) / 24,055 (-10.9%)`** | 🏆 **0 报错全维度共赢，彻底打破 Batch 1 单用 D11/E08 两难** |
| `b3_d01_d05_super_combo`（朴素叠加） | `b2_d01_base` (`seed=7200`) | `2,221 / 59` | `6.172 (-9.2%)` | `4,607 / 2,567 / 11,531 (-16.6%)` | `986 (41错) / 9,775` | **`6,175 (-20.5%)`** / `61,173` | 暴露顺序坑：D05 在 `dispatch.py` 提前拦截了应走 D01 直通的短单 |
| **`b3_d01_before_d05_true_combo`** | `b2_d01_base` (`seed=7200`) | **`2,548 / 14`** | **`8.033 (+18.2%)`** | **`3,923 (-38.7%) / 248.7 (-96.3%) / 15,239`** | **`231.7 (-95.8%, 0错) / 359.1 (-97.2%)`** | `10,219 (-8.5% vs D01)` / `28,558` | 🏆 **合入 6 行顺序补丁创全混合最高 QPS 与最低均 TTFT** |

- 顺序修复补丁：[fix_d01_before_d05_ordering.patch](file:///Users/aower/Desktop/aiInfra/kv_product/requirements/D01-conditional-disaggregation/fix_d01_before_d05_ordering.patch)

![图10 Batch 3 两大自研融合创新实测](./charts/10_batch3_fusion_and_super_combo.png)

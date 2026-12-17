# AI Infra KV 池化与调度 · 专题研报、交互演示与真机压测档案库

在线专题总览大厅（GitHub Pages）：**https://studioaower.github.io/pr-reviewer/**

> 本仓库采用 **「一专题绑定多页面」** 的清晰架构：每一个核心问题 / PR / 需求都可以同时挂载 **🎬 交互式动画演示页**、**📖 PDF 风格深度白皮书**、**📄 A4 矢量 PDF**、**🛠️ 部署与源码手册**，避免把无关问题揉杂在同一张页面里。所有数据 100% 源自真实昇腾 910B3 集群压测与抓包。

---

## 一、核心专题索引（一专题绑定多页面）

### 🎯 TOPIC-01 · D11 双虚拟时钟物理 TTFT 预测路由（含 ★ 生产级完全体 Arm C 三架构实测）
> **核心问题**：传统经验加权路由看不清“热卡排队”与“跨卡拉 L2/冷重算”的真实毫秒代价；真机覆盖三大架构 `DeepSeek-V2-Lite (8×910B3 MLA)`、`Qwen3-30B-A3B (16×910B3 稀疏MoE)` 与 `Qwen3-32B BF16 (16×910B3 64L大稠密)`——**★ 生产级完全体 Arm C（D11 v2 连续批处理时钟 + 启动探针 + C-N02 跨进程快收敛 RLS + D-N05 门控 + Layerwise）**将 Qwen3-30B 突发 P95 从裸版 `2,689ms` 压至 **`902.5ms (-66.4%)`**（总 P95 `-14.4%`）、Qwen3-32B 从 `2,141ms` 压至 **`1,266ms (-40.8%)`**、DeepSeek 预测 MAE 从 ~380ms 压至 **`48.6ms`（误差缩小 8×）**。

| 页面类型 | 标题 | 在线访问 |
| :---: | :--- | :---: |
| 🎬 **交互演示** | **一页到底 6 段零点击精讲演示**（§1 老算法 → §2 裸版 D11 → §3 双图独立分表 → §4 4大异常排雷 → §5 模型基因 → **★ §6 生产级完全体三模型真机验收** · 含 6 段视频旁白提词） | [打开交互演示](https://studioaower.github.io/pr-reviewer/reports/motor-dual-clock-live-replay/) |
| 📖 **深度白皮书 v2** | **D11 总-分-总重构版 v2**：零门槛 Context → 老算法 4 卡饿死 & 裸版盲飞复现 → ★ Arm C 五大闭环与默认折叠零注释配置 | [在线阅读 v2](https://studioaower.github.io/pr-reviewer/reports/req-d11-v2/) |
| 📖 **深度白皮书 v1** | D11 需求独立深度白皮书 v1（原版保留） | [在线阅读 v1](https://studioaower.github.io/pr-reviewer/reports/req-d11/) |
| 📄 **A4 PDF** | D11 需求完整矢量 PDF（v2 精装 / v1 原版） | [下载 v2 PDF](https://studioaower.github.io/pr-reviewer/reports/req-d11-v2/req_d11_v2_complete_report.pdf) · [v1 PDF](https://studioaower.github.io/pr-reviewer/reports/req-d11/req_d11_complete_report.pdf) |
| 🚀 **延伸修复 v2** | **下一代 5 大深水盲区实证与 14 项需求白皮书 v2**（总-分-总 · `C-N02/03/06` & `D-N02/03/05` + 折叠配置） | [在线阅读 v2](https://studioaower.github.io/pr-reviewer/reports/kv-pool-nextgen-optimizations-and-requirements-v2/) · [v1 保留](https://studioaower.github.io/pr-reviewer/reports/kv-pool-nextgen-optimizations-and-requirements/) |

---

### 🎯 TOPIC-02 · PR #1622 + #1847：KV 缓存池在线缩容自治排空（原版 vs 方案二++ 纵深根治 · 三套独立视觉版）
> **核心问题**：在 5 台物理昇腾 910B3（最高 29 卡并发、256 GiB 真 C++17 池 + 5 大 16 卡在线模型）上系统复现原 PR #1622+#1847 全部 18 项缺陷，并在 52 GiB 高压与 `Qwen3-32B-W8A8` 上首次抓获跨栈级联雪崩 **Bug C5**（跨 SP 溢流叠加热退服 31s HCOM 死链重试，撞穿 10s 租约引爆 `-3106` 与 `failure_policy=fail`，造成原 PR `28/28` & `14/14` 全盘瘫痪、连固定 40% 也报错 `24/28`）。以 **「方案二++」（D-N03 `cold="auto"` + `recompute` 护盾 + `use_layerwise=true`）** 根治后，5 大模型全系 `0.00 GiB` 溢出、报错清零、排空提速 `52%~62%`，RoCE RDMA 实测 **`10.35 GiB/s (=11.11 GB/s，物理线速 88.9%)`**。以下提供 **三套完全不同视觉风格** 供不同读者横向评测与打分：

| 页面类型 | 标题 | 在线访问 |
| :---: | :--- | :---: |
| 📋 **执行总结与合入总览（首读入口）** | **L1 → L4 全栈总结 & 合入审查图谱**：3,000 字真实组件全景导读 · 11 幅矢量图 · **DeepSeek-V4.1-Flash (552B MoE) 8×910B3 在线 & 65K 键 2.14× 实测** · **「生产级代码多了什么 · 为什么多」专项拆解** · **双仓 4 PR 全部 42 文件 (`+3,854/-585`) 与精简 UT (`-37.0%`) 逐项详解** · 24 缺陷零遗留门禁 | [打开总结图谱](https://studioaower.github.io/pr-reviewer/reports/pr1622-scheme2-summary/) · [📄 Word 测试报告 (13页)](https://studioaower.github.io/pr-reviewer/reports/pr1622-scheme2-summary/MindIE-Motor_PR1622_Scheme2_Merge_Test_Report.docx) · [📑 27 页 A4 PDF](https://studioaower.github.io/pr-reviewer/reports/pr1622-scheme2-summary/pr1622_scheme2_executive_summary.pdf) |
| 🧪 **A3 / A5 缺陷实战复现手册** | **16 项存活缺陷端到端复现操作手册**（Motor@`163d57c5` 12 项 + MemCache@`55d17626` 4 项，剔除 `d9183c8f` 已修 `#1847 #2/#3`）：10 分钟 A5/A3 一击必杀路线 · QA 6 大盲区矢量图 · 默认折叠零注释真配置 · 真机+1秒双轨命令 · `collect_repro_evidence.sh` 一键取证 | [打开复现手册](https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/) · [📑 33 页 A4 PDF](https://studioaower.github.io/pr-reviewer/reports/pr1622-bug-repro-playbook/pr1622_bug_repro_playbook.pdf) |
| 📖 **风格 A · 白皮书 v4（推荐）** | **ACM/O'Reilly 浅色工程白皮书 v4**：严格「总-分-总」· **18 个单 Bug 独立线性闭环 + 逐行源码 Diff** · Exp-M1~M6 全套真机（5 模型 + 6 点双轴 Pareto + 3 机极压 + Roofline 上界与五阶瀑布图）· 3 份默认折叠零注释配置 · 下一代 Opt-A/B/C/D 蓝图 | [在线阅读 v4](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1622-scheme2-v4/) · [📄 48 页 A4 PDF](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1622-scheme2-v4/pr1622_scheme2_v4_complete_report.pdf) |
| 🎬 **风格 B · 演播台 v2（推荐）** | **暗夜指挥舱双轨交互演示台 v2**：`0.5×~10×` 6 组真机场景物理 DRAM 水箱回放（§1 先单讲旧 → §2 再单讲新 → §3 双轨回放 → §4 故障黑匣子 → **★ §5 实时 D-N03 & Roofline 交互探索沙箱**） | [打开演播台 v2](https://studioaower.github.io/pr-reviewer/reports/pr1622-migration-demo-v2/) |
| 📰 **风格 C · 架构志 v4（推荐）** | **暖白瑞士网格 & Tufte 边注架构志 v4**：Stripe Press 杂志风 · 右栏 Tufte 现用到现讲边注 · 3 幅全幅矢量架构海报（Bug C5 解剖 / 6 点 Pareto 崖 / 357× 演进瀑布图）+ Opt-A/B/C/D 蓝图 | [在线阅读架构志](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1622-scheme2-editorial-v4/) · [📄 6 页杂志 PDF](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1622-scheme2-editorial-v4/pr1622_scheme2_editorial_a4.pdf) |
| 🎬 **演播台 v1** | 物理 3 池内存罐排空动画 v1（历史保留） | [打开演示 v1](https://studioaower.github.io/pr-reviewer/reports/pr1622-migration-demo/) |
| 📖 **历史版本保留** | 方案二白皮书 v3 / v2 / v1（均完整保留不覆盖） | [v3](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1622-scheme2-v3/) · [v2](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1622-scheme2-v2/) · [v1](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1622-scheme2/) · [v1 PDF](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1622-scheme2/pr1622_scheme2_complete_report.pdf) |
| 📖 **方案三 v2** | **PR #1622 方案三 DaemonSet + Motor 9-Span 追踪白皮书 v2**（24卡 81分钟满载 + p4 Zombie 假死复现） | [在线阅读 v2](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1622-v2/) · [📄 v2 A4 PDF](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1622-v2/pr1622_v2_complete_report.pdf) · [v1 保留](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1622/) |

---

### 🎯 TOPIC-03 · KV Conductor 多级缓存路由与 12–40 卡大集群压测（三部曲 + 实测墙）
> **核心问题**：系统掌握 KV Conductor 广播订阅、Radix Tree、多卡 K8s 部署与三大高频模型（`Qwen3-30B-A3B` / `Qwen2.5-72B` / `DeepSeek-V4.1 Mooncake`）40 卡实测（最高提速 **26.3×**），并附 2U 昇腾 910B3 物理机柜实时流监控。

| 页面类型 | 标题 | 在线访问 |
| :---: | :--- | :---: |
| 🎬 **交互演示** | **12–40 卡多模型实测全景墙 & 2U 物理刀片机柜监控台**（哑铃飞跃图 + 实测流驱动 + 本地 SSE 录制） | [打开交互演示](https://studioaower.github.io/pr-reviewer/reports/kv-fleet-benchmarks-demo/) |
| 🛠️ **部署指南 v2** | **Page 1 · K8s 多卡多模型（12→40 卡）部署实战手册 v2**（总-分-总 · 五大静默排坑 · 10 步时序 · 三合一折叠纯配置） | [在线阅读 v2](https://studioaower.github.io/pr-reviewer/reports/kv-conductor-k8s-deploy-v2/) · [v1 保留](https://studioaower.github.io/pr-reviewer/reports/kv-conductor-k8s-deploy/) · [PDF](https://studioaower.github.io/pr-reviewer/reports/kv-conductor-k8s-deploy/kv_conductor_k8s_deploy_guide.pdf) |
| 🧬 **源码剖析 v2** | **Page 2 · KV Conductor 源码、ZMQ 双源广播与 Radix Tree 全景 v2**（总-分-总 · CPU 1,699%→0.67% · Opt-1/2/3 + 折叠配置） | [在线阅读 v2](https://studioaower.github.io/pr-reviewer/reports/kv-conductor-architecture-deep-dive-v2/) · [v1 保留](https://studioaower.github.io/pr-reviewer/reports/kv-conductor-architecture-deep-dive/) · [PDF](https://studioaower.github.io/pr-reviewer/reports/kv-conductor-architecture-deep-dive/kv_conductor_architecture_deep_dive.pdf) |
| 📊 **压测战报 v2** | **Page 3 · 三大模型（30B / 72B / DeepSeek-V4.1）真机战报、开源池横评与四大优化 v2**（总-分-总 · MemCache/Mooncake 双池配置） | [在线阅读 v2](https://studioaower.github.io/pr-reviewer/reports/kv-conductor-painpoints-optimizations-v2/) · [v1 保留](https://studioaower.github.io/pr-reviewer/reports/kv-conductor-painpoints-optimizations/) · [PDF](https://studioaower.github.io/pr-reviewer/reports/kv-conductor-painpoints-optimizations/kv_conductor_painpoints_optimizations.pdf) |

---

### 🎯 TOPIC-04 · 5 大真实生产事故黑匣子、L2 DRAM 亲和断链与 14 项源码审计
> **核心问题**：把线上最棘手的真机故障抓包复现并彻底解剖——`-3106` 缩容雪崩、128 帧 ZMQ 乱序幽灵缓存、256× 羊群效应、`host_tcp` 带宽倒挂 (`η=-0.64`)、CapacityPlanner 545% 误膨胀、L2 DRAM 统一 P/D/U 10-Bug 根治以及 Rust ZMQ 空转 1,272% CPU 死循环。

| 页面类型 | 标题 | 在线访问 |
| :---: | :--- | :---: |
| 🎬 **交互演示** | **5 大真实生产事故黑匣子（零点击 5 案一页全览 · 每案一张专属证据图）** | [打开交互演示](https://studioaower.github.io/pr-reviewer/reports/kv-incidents-forensics-demo/) |
| 📖 **深度白皮书** | L2 DRAM 共享池统一 P/D/U × **PR #2133/#2139 真实本地块守恒（413+387=800）与 3 文件清单** | [在线阅读](https://studioaower.github.io/pr-reviewer/reports/l2-dram-pdu-kv-affinity/) · [🎬 交互演播](https://studioaower.github.io/pr-reviewer/reports/l2-dram-pdu-kv-affinity-demo/) · [📄 A4 PDF](https://studioaower.github.io/pr-reviewer/reports/l2-dram-pdu-kv-affinity/l2_dram_pdu_kv_affinity_whitepaper.pdf) |
| 📖 **深度白皮书 v2** | **MindIE-Motor & MemCache 全仓 14 项实锤 Bug（F01~F14）审计白皮书 v2**（总-分-总 · Py/Rust/C++17 5×P0 + 加固折叠配置） | [在线阅读 v2](https://studioaower.github.io/pr-reviewer/reports/repo-bug-optimization-audit-v2/) · [v1 保留](https://studioaower.github.io/pr-reviewer/reports/repo-bug-optimization-audit/) · [PDF](https://studioaower.github.io/pr-reviewer/reports/repo-bug-optimization-audit/repo_bug_optimization_audit.pdf) |
| 🚀 **前沿规划 v2** | **下一代 5 大深水盲区实证与 14 项核心需求白皮书 v2**（总-分-总 · 控制面+数据面全套折叠配置） | [在线阅读 v2](https://studioaower.github.io/pr-reviewer/reports/kv-pool-nextgen-optimizations-and-requirements-v2/) · [v1 保留](https://studioaower.github.io/pr-reviewer/reports/kv-pool-nextgen-optimizations-and-requirements/) · [PDF](https://studioaower.github.io/pr-reviewer/reports/kv-pool-nextgen-optimizations-and-requirements/kv_pool_nextgen_exploration_report.pdf) |

---

### 🎯 TOPIC-05 & TOPIC-06 · PR #1861 评审 & 32 项需求全景总览

| 专题 | 结论与规模 | 在线白皮书 | PDF 下载 |
| :--- | :--- | :---: | :---: |
| **PR #1861 · Coordinator SLO 感知调度与动态流控** | 🔴 Request Changes (6×P0) · 24卡 78.6分钟 67,355 请求 | [在线阅读 v2](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1861-v2/) · [v1 保留](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1861/) | [下载 PDF](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1861/pr1861_complete_report.pdf) |
| **KV-Product 32 项需求全景审计总览** | 🟢 Verified (32/32 补丁全检 · 16卡 80分钟 29,851 请求) | [在线阅读 v2](https://studioaower.github.io/pr-reviewer/reports/kv-pooling-requirements-eval-v2/) · [v1 保留](https://studioaower.github.io/pr-reviewer/reports/kv-pooling-requirements-eval/) | [下载 PDF](https://studioaower.github.io/pr-reviewer/reports/kv-pooling-requirements-eval/kv_requirements_complete_report.pdf) |

---

## 二、32 项需求独立真机报告索引（D01–D12 · E01–E08 · R01–R12）

| 需求 | 主题 | 实测结论 | 在线白皮书 | PDF | 关联交互演示 |
| :---: | :--- | :--- | :---: | :---: | :---: |
| **D01** | 条件 PD 分离（高命中直通 Decode） | 🟢 Approved (附 5 行补丁) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-d01/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-d01/req_d01_complete_report.pdf) | — |
| **D02** | 在途前缀防惊群占位 + 并发合并 | 🟢 Approved (P95 -46.3% · QPS +41.8%) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-d02/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-d02/req_d02_complete_report.pdf) | [🎬 羊群取证](https://studioaower.github.io/pr-reviewer/reports/kv-incidents-forensics-demo/#case-03) |
| **D03** | 节点级统一 KV Event Consolidator | 🟢 Approved (三仓全绿) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-d03/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-d03/req_d03_complete_report.pdf) | — |
| **D04** | DRAM→SSD 写盘频次与价值准入过滤器 | 🟢 Approved (写放大 -97.5% · 40×) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-d04/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-d04/req_d04_complete_report.pdf) | — |
| **D05** | Router 侧全局延迟绑定排队池 (WSPT) | 🟢 Approved (P50 -36.4% · P95 -19.2%) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-d05/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-d05/req_d05_complete_report.pdf) | — |
| **D06** | 分支分片索引 + 统一 MemFabric 连接器 | 🟡 Request Changes (vLLM 4 单测) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-d06/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-d06/req_d06_complete_report.pdf) | — |
| **D07** | 上下文即服务（离线预计算 + G4 对象存储） | 🟡 Request Changes (需修 G4) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-d07/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-d07/req_d07_complete_report.pdf) | — |
| **D08** | 前缀连续性保持 & 热度优先智能 Drain | 🟢 Approved (排空 -39.2% · 0 溢出) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-d08/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-d08/req_d08_complete_report.pdf) | [🎬 迁移演示](https://studioaower.github.io/pr-reviewer/reports/pr1622-migration-demo/) |
| **D09** | 超节点 UB 异构并行度 KV 复用 + QoS | 🟡 Conditional (重排 0.145ms) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-d09/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-d09/req_d09_complete_report.pdf) | — |
| **D10** | 命中率与 MRC 感知 TCO 联合规划器 | 🟢 Approved (零在线损耗) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-d10/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-d10/req_d10_complete_report.pdf) | [🎬 震荡取证](https://studioaower.github.io/pr-reviewer/reports/kv-incidents-forensics-demo/#case-05) |
| **D11** | 双虚拟时钟物理 TTFT 预测路由 | 🟢 Approved (突发 P95 -31.9%) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-d11/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-d11/req_d11_complete_report.pdf) | [🎬 双时钟演示](https://studioaower.github.io/pr-reviewer/reports/motor-dual-clock-live-replay/) |
| **D12** | 跨 Prefill 实例 HBM 显存直传 (P→P) | 🟡 Conditional (8K 快 4.28×) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-d12/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-d12/req_d12_complete_report.pdf) | — |
| **E01** | 统一单入口 KV 迁移与五扇关机门 | 🟢 Approved (空源 5.98ms · 11.55 GiB/s) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-e01/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-e01/req_e01_complete_report.pdf) | [🎬 迁移演示](https://studioaower.github.io/pr-reviewer/reports/pr1622-migration-demo/) |
| **E02** | 多租户 KV 池配额隔离与防串话 | 🟡 Conditional (P50 -10.2% · 需 VIP 预留) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-e02/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-e02/req_e02_complete_report.pdf) | — |
| **E03** | DRAM/SSD 分层 KV 量化压缩 (INT8/INT4) | 🟡 Request Changes (须改 C++ 算子) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-e03/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-e03/req_e03_complete_report.pdf) | — |
| **E04** | DRAM 碎片自愈整理与零停机热重载 | 🟢 Approved (连续块 43.3× · 1.24ms) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-e04/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-e04/req_e04_complete_report.pdf) | — |
| **E05** | 抢占卸载 (Preempt Offload) + HiSparse | 🟡 Request Changes (vLLM 漏导入) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-e05/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-e05/req_e05_complete_report.pdf) | — |
| **E06** | KV 静默损坏 CRC32C 校验自愈 | 🟡 Request Changes (100% 检出 · 须 C 扩展) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-e06/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-e06/req_e06_complete_report.pdf) | — |
| **E07** | KV Event 高速低延迟广播优化 | 🟢 Approved (随 C++ 发布端合入) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-e07/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-e07/req_e07_complete_report.pdf) | [🎬 ZMQ取证](https://studioaower.github.io/pr-reviewer/reports/kv-incidents-forensics-demo/#case-02) |
| **E08** | KV 亲和 × 长短隔离防爆盾 | 🟢 Approved (软版与 D11 融合全胜) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-e08/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-e08/req_e08_complete_report.pdf) | — |
| **R01** | Agent Hint 语义下沉 MemCache | 🟢 Approved | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-r01/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-r01/req_r01_complete_report.pdf) | — |
| **R02** | 超节点拓扑感知远端池化评分 | 🟢 Approved (16卡全场最佳 · P95 -56.0%) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-r02/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-r02/req_r02_complete_report.pdf) | — |
| **R03** | 基于 Conductor 热度的热点动态扩散 | 🟢 Approved | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-r03/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-r03/req_r03_complete_report.pdf) | — |
| **R04** | Decode 侧池化联动与断点恢复 | 🟡 Request Changes (vLLM 4 单测) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-r04/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-r04/req_r04_complete_report.pdf) | — |
| **R05** | MetaService Snapshot / Replay | 🟢 Approved (三仓全绿 · 实杀 0 错) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-r05/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-r05/req_r05_complete_report.pdf) | — |
| **R06** | 多模型共享 `kv_store` 动态事件路由 | 🟢 Approved (键冲突 10,000 → 0) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-r06/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-r06/req_r06_complete_report.pdf) | — |
| **R07** | 全机型 Standalone + 容量感知 Drain | 🟢 Approved (排空 -37.3%) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-r07/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-r07/req_r07_complete_report.pdf) | — |
| **R08** | 通算节点 (CPU-Only) 独立存储池 | 🟡 Conditional (4.43 GiB/s · 0 争抢) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-r08/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-r08/req_r08_complete_report.pdf) | — |
| **R09** | EPD 多模态分离 Skip-Encode 路由 | 🟡 Conditional (提速 4.79×) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-r09/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-r09/req_r09_complete_report.pdf) | — |
| **R10** | SGLang 引擎 MemCache 池化对齐 | 🟡 Conditional (键识别 0%→100%) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-r10/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-r10/req_r10_complete_report.pdf) | — |
| **R11** | MetaService 多活 HA + Conductor 双活 | 🟢 Approved (实杀断服 QPS +56.8% · 0 错) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-r11/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-r11/req_r11_complete_report.pdf) | — |
| **R12** | 三合一配置收口与幽灵命中闭环 | 🟢 Approved (双仓全绿) | [阅读](https://studioaower.github.io/pr-reviewer/reports/req-r12/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-r12/req_r12_complete_report.pdf) | — |

---

## 三、仓库结构 & 如何给任意专题/需求绑定新页面

```text
pr-reviewer/
├── index.html                                    # 专题驱动主页（自动读取 topics.json + reports.json）
├── topics.json                                   # 专题 → 多页面绑定注册表（新增页面只需加 1 行！）
├── reports.json                                  # 完整报告元数据索引
├── README.md                                     # 与主页严格同步的专题目录
└── reports/
    ├── motor-dual-clock-live-replay/             # 🎬 TOPIC-01 · D11 双虚拟时钟零点击交互演示页
    ├── pr1622-migration-demo/                    # 🎬 TOPIC-02 · PR #1622 物理内存罐排空 & 断流演示页
    ├── kv-fleet-benchmarks-demo/                 # 🎬 TOPIC-03 · 12–40卡实测墙 & 2U物理机柜监控台
    ├── kv-incidents-forensics-demo/              # 🎬 TOPIC-04 · 5 大真实生产事故黑匣子全案取证页
    ├── *-v2/                                     # 📖 全部 10 篇「总-分-总」v2 重构白皮书（完整保留 v1 原版）
    ├── mindie-motor-pr-1622-scheme2/             # 📖 TOPIC-02 · 方案二完整白皮书 v1 + A4 PDF
    ├── kv-conductor-{k8s-deploy,architecture-deep-dive,painpoints-optimizations}/  # 🛠️🧬📊 TOPIC-03 三部曲
    ├── l2-dram-pdu-kv-affinity/                  # 📖 TOPIC-04 · L2 DRAM 10-Bug 根治白皮书
    ├── kv-pool-nextgen-optimizations-and-requirements/ # 🚀 TOPIC-04 · 前沿优化与 14 项下一代需求
    ├── repo-bug-optimization-audit/              # 📖 TOPIC-04 · 14 项源码审计白皮书 + PDF
    └── req-{d01..d12,e01..e08,r01..r12}/         # 📚 32 项需求独立白皮书 + A4 PDF
```

**后续给任意已有专题或需求挂载新页面（如视频讲解页、新模型压测页、源码导读页）只需 2 步：**
1. 在 `reports/<new-page-slug>/` 放入新的独立静态页；
2. 在 `topics.json` 对应专题的 `pages[]` 数组（或 `req_demo_links`）中加一行 `{ "kind": "demo|monograph|pdf|guide|source", "label": "...", "href": "./reports/<new-page-slug>/" }`，`git push` 即可自动在主页归入对应专题！

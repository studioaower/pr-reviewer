# PR Reviewer · 代码深度评审与真机压测档案库

在线访问首页（GitHub Pages）：**https://studioaower.github.io/pr-reviewer/**

## 已归档报告

| 仓库 & PR / 专题 | 结论 | 压测规模 | 在线报告 | PDF 下载 |
| :--- | :---: | :--- | :---: | :---: |
| [Ascend/MindIE-Motor#1622+1847 方案二](https://gitcode.com/aower/memcache/pull/1) · 24 卡 + 192 GiB RoCE RDMA 实机自治排空（一期主推） | 🟢 Approved（24卡+RDMA 0 溢出 · 111/111 UT） | 24×昇腾 + 192 GiB RDMA · 18.3 分钟 · 16,949 请求 (0 错) + 5 项 RDMA 实测 | [在线阅读](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1622-scheme2/) | [下载 PDF](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1622-scheme2/pr1622_scheme2_complete_report.pdf) |
| [MindIE-Motor + MemCache 深度代码审计](https://gitcode.com/aower/MindIE-Motor/pulls) · 14 项实锤 Bug、32 需求真机全检与 16 卡实测 | 🔴 Action Required（5×P0 / 6×P1 · 1,272% CPU 抓证） | 16×昇腾 910B3 + 128 GiB · 11.1 分钟 · 6,946 请求 (0 错) + 32 需求全检 | [在线阅读](https://studioaower.github.io/pr-reviewer/reports/repo-bug-optimization-audit/) | [下载 PDF](https://studioaower.github.io/pr-reviewer/reports/repo-bug-optimization-audit/repo_bug_optimization_audit.pdf) |
| [Ascend/MindIE-Motor#1622](https://gitcode.com/aower/MindIE-Motor/pulls) · DaemonSet KV 池化方案三与 9-Span 追踪 | 🟢 Approved（推荐方案三） | 24× 昇腾 910B3 + 192 GiB MemCache · 81.0 分钟 · 32,841 请求 | [在线阅读](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1622/) | [下载 PDF](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1622/pr1622_complete_report.pdf) |
| KV-Product · 32 项需求全景审计与 16 卡核心调度/容灾实测（R11 / D01 / D05 / D11+E08 / D02） | 🟢 Verified（7 端到端 + 3 内核 / 32） | 16× 昇腾（8×910B3+8×910B2）+ 128 GiB MemCache · 80.0 分钟 · 29,851 请求 | [在线阅读](https://studioaower.github.io/pr-reviewer/reports/kv-pooling-requirements-eval/) | [下载 PDF](https://studioaower.github.io/pr-reviewer/reports/kv-pooling-requirements-eval/kv_requirements_complete_report.pdf) |
| [Ascend/MindIE-Motor#1861](https://gitcode.com/Ascend/MindIE-Motor/pull/1861) · Coordinator SLO 感知调度与动态流控 | 🔴 Request Changes（6×P0） | 24× 昇腾 910B3 · 78.6 分钟 · 67,355 请求 | [在线阅读](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1861/) | [下载 PDF](https://studioaower.github.io/pr-reviewer/reports/mindie-motor-pr-1861/pr1861_complete_report.pdf) |

## 目录结构（单 GitHub Pages 托管无限份 PR 报告）

```text
pr-reviewer/
├── index.html                           # 首页 PR 评审大厅（自动读取 reports.json）
├── reports.json                         # 所有 PR 报告注册表
├── .nojekyll                            # 禁用 Jekyll，原样发布静态文件
└── reports/
    ├── mindie-motor-pr-1622/
    │   ├── index.html                   # 交互式 PDF 风格完整报告（24卡 81分钟实测）
    │   ├── pr1622_complete_report.pdf   # 12 页 A4 矢量 PDF 报告
    │   ├── charts/                      # 6 张 2K Retina PNG 实测图表
    │   ├── docs/                        # 专业版 + 通俗易懂版 Markdown 报告
    │   └── data/                        # 81 分钟全量聚合遥测 + OTel Trace 原数据
    ├── kv-pooling-requirements-eval/
    │   ├── index.html                   # 交互式 PDF 风格完整报告（32 项需求 + 16卡 80分钟）
    │   ├── kv_requirements_complete_report.pdf # 10 页 A4 矢量 PDF 报告
    │   ├── charts/                      # 4 张 Batch 2/3 2K Retina PNG 图表
    │   ├── patches/                     # D01 5行修复补丁 & D01→D05 6行顺序补丁
    │   └── data/                        # 32 项 Linux 审计 JSON + 13 阶段实测原数据
    └── mindie-motor-pr-1861/
        ├── index.html                   # 交互式 PDF 风格完整报告（含整改方案与详细数据）
        ├── pr1861_complete_report.pdf   # 18 页 A4 矢量 PDF 报告
        ├── charts/                      # 7 张 Retina PNG 实测图表
        ├── docs/                        # 完整 Markdown 评审与压测文档
        └── data/                        # analytics_master.json + CSV + 复现单测脚本
```

### 如何添加下一份 PR 评审报告？（无需新开 Pages）

1. 新建目录 `reports/<repo>-pr-<number>/`，放入该 PR 的 `index.html`、`*.pdf`、`data/`、`docs/` 等文件；
2. 在根目录 `reports.json` 数组顶部追加一条该 PR 的元数据；
3. `git push origin main` 后约 30 秒自动发布至 `https://studioaower.github.io/pr-reviewer/reports/<repo>-pr-<number>/`。

## 32 项需求独立真机实测报告（一需求一网页 · 一需求一 PDF）

| 需求 | 实测结论 | 核心实测收益 | 在线报告 | PDF |
| :--- | :--- | :--- | :---: | :---: |
| **D01** · 条件 PD 分离（Conditional Disaggregation /  | 🟢 Approved (附 5 行修复补丁) | TTFT P95 变化 **+13.7%** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-d01/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-d01/req_d01_complete_report.pdf) |
| **D02** · 在途前缀防惊群占位（In-Flight Reservation）+ 并发同前 | 🟢 Approved (16卡惊群 QPS +41.8% · P95 -46.3% · 建议合入无锁选主) | TTFT P95 变化 **-46.3%** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-d02/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-d02/req_d02_complete_report.pdf) |
| **D03** · 节点级统一 KV Event Consolidator + `WorkerK | 🟢 Approved (三仓全绿 + 16卡实测通过) | TTFT P95 变化 **+271.4%** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-d03/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-d03/req_d03_complete_report.pdf) |
| **D04** · DRAM→SSD 写盘频次与价值准入过滤器（Frequency & Valu | 🟢 Approved (写放大直降 97.5% · NVMe 提速 40×) | SSD 写放大削减 **-97.5%** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-d04/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-d04/req_d04_complete_report.pdf) |
| **D05** · Router 侧全局延迟绑定排队池（Late-Binding KV Queu | 🟢 Approved (推荐与 D01 修复版联用) | TTFT P95 变化 **-19.2%** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-d05/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-d05/req_d05_complete_report.pdf) |
| **D06** · 分支分片索引（Branch-Sharded Indexer）+ 统一 `Me | 🟡 Request Changes (需修复 vLLM 端 4 项 fail-open 单测) | TTFT P95 变化 **+218.9%** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-d06/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-d06/req_d06_complete_report.pdf) |
| **D07** · 上下文即服务（Context-as-a-Service）：离线预计算 + G | 🟡 Request Changes (16卡实测 P95 +108.9% · 需修 G4) | TTFT P95 变化 **+108.9%** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-d07/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-d07/req_d07_complete_report.pdf) |
| **D08** · 前缀连续性保持 & 热度优先的智能 Drain（超越 Dynamo 请求级迁 | 🟢 Approved (排空提速 39.2% · 0 跨超节点溢出) | 24卡在线排空耗时 **-39.2%** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-d08/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-d08/req_d08_complete_report.pdf) |
| **D09** · 超节点 UB 异构并行度 KV 复用 + 硬件级 QoS 通道隔离 | 🟡 Conditional (910B3 重排极快 0.145ms · 需修 3 项 vLLM 单测) | 256 MiB TP4→TP2×PCP2 重排 **0.145 ms** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-d09/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-d09/req_d09_complete_report.pdf) |
| **D10** · 命中率与 MRC 感知的 TCO 联合规划器（Hit-Aware & Poo | 🟢 Approved (零在线损耗 · 容量规划利器) | TTFT P95 变化 **+214.1%** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-d10/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-d10/req_d10_complete_report.pdf) |
| **D11** · 双虚拟时钟物理 TTFT 预测路由（在线自校准 + Load-vs-Reco | 🟢 Approved (双仓全绿 + 16卡全维度正收益) | TTFT P95 变化 **-11.3%** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-d11/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-d11/req_d11_complete_report.pdf) |
| **D12** · 跨 Prefill 实例 HBM 显存直传（`P→P` HBM-to-HBM | 🟡 Conditional (HBM P2P 实测快 3.3–4.3× · 需修 1 项 vLLM 单测) | 8K 对比 Prefill 重算 **4.28×** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-d12/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-d12/req_d12_complete_report.pdf) |
| **E01** · 统一单入口 KV 迁移、退出黑名单、五扇关机门收口与 Pod 级迁移 | 🟢 Approved (空源 5.98ms · 并发 11.55 GiB/s 零冲突) | 空源快返实测耗时 **5.98 ms** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-e01/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-e01/req_e01_complete_report.pdf) |
| **E02** · 多租户 KV 池配额隔离、防噪音邻居与密码学盐值防串话 | 🟡 Conditional (P50 降 10.2% 但满载 P95 反涨 · 需加 VIP 硬预留) | TTFT P95 变化 **+90.9%** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-e02/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-e02/req_e02_complete_report.pdf) |
| **E03** · DRAM/SSD 分层 KV 卸载轻量量化压缩（BF16/FP16 → IN | 🟡 Request Changes (RDMA 省 48–73% 但纯 Python 编码慢 60ms 必须改写算子!) | INT8 / INT4 压缩比 **1.939× / 3.764×** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-e03/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-e03/req_e03_complete_report.pdf) |
| **E04** · DRAM 碎片自愈整理、零停机配置热重载与实时带宽遥测闭环 | 🟢 Approved (连续分配暴涨 43.3× · 热重载 1.24ms 零停机) | 8 MiB 连续块可分配量 **43.3×** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-e04/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-e04/req_e04_complete_report.pdf) |
| **E05** · 抢占卸载（Preempt Offload）与 HiSparse 协同 Mem | 🟡 Request Changes (vLLM 端漏导 Sequence 致 NameError) | TTFT P95 变化 **+147.6%** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-e05/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-e05/req_e05_complete_report.pdf) |
| **E06** · KV 静默损坏校验自愈（CRC32C 隔离）与蓝绿发版热点预热器 | 🟡 Request Changes (100% 抓错 · 但纯 Python CRC32C 慢 277ms/MiB 须换 C 扩展!) | 静默损坏 (SDC) 检出率 **100.0% (8/8)** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-e06/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-e06/req_e06_complete_report.pdf) |
| **E07** · KV Event 高速低延迟广播（高优驱逐插队 / 批量数组聚合 / O(1 | 🟢 Approved (推荐随 MemCache C++ 发布端联动合入) | TTFT P95 变化 **+249.2%** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-e07/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-e07/req_e07_complete_report.pdf) |
| **E08** · KV 亲和 × 长短隔离防爆盾（防单个超长请求打爆热 DP 的 HBM 缓存 | 🟢 Approved (推荐软版 E08 与 D11 融合合入) | TTFT P95 变化 **-11.3%** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-e08/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-e08/req_e08_complete_report.pdf) |
| **R01** · Agent Hint 语义下沉 MemCache（保活 / 降级 / 预取  | 🟢 Approved (推荐配合 MemCache REST Facade 合入) | TTFT P95 变化 **+19.3%** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-r01/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-r01/req_r01_complete_report.pdf) |
| **R02** · 超节点拓扑感知的远端池化评分 | 🟢 Approved (16卡全场最佳 · P95 直降 56.0%!) | TTFT P95 变化 **-56.0%** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-r02/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-r02/req_r02_complete_report.pdf) |
| **R03** · 基于 Conductor 热度的热点前缀动态多副本扩散 | 🟢 Approved (推荐与 R02 拓扑扩散协同部署) | TTFT P95 变化 **+1089.2%** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-r03/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-r03/req_r03_complete_report.pdf) |
| **R04** · Decode 侧池化联动（重调度断点恢复 & P→Pool→D 异步缓冲） | 🟡 Request Changes (需修复 vLLM 端 4 项恢复单测) | TTFT P95 变化 **+752.5%** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-r04/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-r04/req_r04_complete_report.pdf) |
| **R05** · MetaService Snapshot / Replay 与消除两阶段匹配 | 🟢 Approved (三仓全绿 + 在线实杀 0 错扛过) | TTFT P95 变化 **+1332.5%** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-r05/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-r05/req_r05_complete_report.pdf) |
| **R06** · 多模型共享 `kv_store` 动态事件路由 & 混合模型 `identi | 🟢 Approved (跨模型键冲突 10,000 → 0 · 真机双模型跑通) | 跨模型 KV 键冲突数 **10,000 → 0** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-r06/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-r06/req_r06_complete_report.pdf) |
| **R07** · 全机型 Standalone + 容量感知 Drain + 扩容冷启动预热 | 🟢 Approved (混机型全通 · 排空快 37.3% · 挽救 23.6 GiB 热缓存) | 31.25 GiB 容量感知排空 **-37.3%** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-r07/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-r07/req_r07_complete_report.pdf) |
| **R08** · 通算节点（CPU-Only）独立存储池编排 & 池水位联合 HPA | 🟡 Conditional (CPU 池实测 4.43 GiB/s · 0 MB 显存 · 需修 1 项 Deployer 单测) | 溢出对 NPU 卡争抢率 **100% → 0%** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-r08/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-r08/req_r08_complete_report.pdf) |
| **R09** · EPD 多模态分离接入 `ECMemcacheConnector` + Sk | 🟡 Conditional (Skip-Encode 真机快 4.79× · 需修 1 项 vLLM 懒注册单测) | 视觉特征 Skip-Encode 提速 **4.79×** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-r09/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-r09/req_r09_complete_report.pdf) |
| **R10** · SGLang 引擎 MemCache 池化与迁移对齐 | 🟡 Conditional (键解析 0%→100% · ZMQ 45.6K/s · 需修 1 项 Motor 单测) | SGLang HiCache 键识别率 **0/10 → 10/10** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-r10/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-r10/req_r10_complete_report.pdf) |
| **R11** · MetaService 多活 HA + KV Conductor 多副本双活 | 🟢 Approved (16卡实杀断服 QPS +56.8% · TTFT -83.3% · 0 报错) | TTFT P95 变化 **-50.3%** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-r11/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-r11/req_r11_complete_report.pdf) |
| **R12** · 三合一配置收口、`block_size` 自动握手与“幽灵命中”可观测闭环 | 🟢 Approved (双仓全绿 + 16卡零损耗验证通过) | TTFT P95 变化 **+1096.5%** | [在线](https://studioaower.github.io/pr-reviewer/reports/req-r12/) | [PDF](https://studioaower.github.io/pr-reviewer/reports/req-r12/req_r12_complete_report.pdf) |

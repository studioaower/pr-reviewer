# MindIE-Motor 分布式 KV 缓存池化节点退役架构评审技术报告（正式专业版）

> **版本定位**：本文档为 [`13-会议汇报超级大白话全攻略(旧方案痛点+三大新方案数据对比+汇报讲稿+高频追问应答).md`](./13-会议汇报超级大白话全攻略(旧方案痛点+三大新方案数据对比+汇报讲稿+高频追问应答).md)（通俗口播大白话版）的 **1:1 正式书面技术评审报告版**，适用于架构委员会立项评审、跨团队（`MindIE-Motor` / `Ascend/memcache` / `vllm-ascend`）技术对齐与正式邮件归档。

---

## 1. 执行摘要（Executive Summary）

在大规模 PD 分离与多轮长上下文推理场景下，节点弹性缩容（Scale-in）与亚健康故障隔离（Fault Quarantine）若直接销毁本地独立 DRAM 缓存池（`Memcache LocalService`），将导致数十 GB 高价值历史前缀 KV 缓存瞬时失效，引发下游 Prefill 重算尖峰与首字延迟（TTFT）劣化。

针对现有基线方案（`MindIE-Motor PR !1622` 与 `PR !1847`）的代码审查与独立故障复现测试表明：**基线将存储排空选宿逻辑上移至计算编排层（Controller），跨 K8s API Server、Controller、NodeManager 与 Memcache MetaService 形成 6 跳异步耦合链路，在并发缩容、单 Worker Pod 重建、PD 异构角色部署及 K8s A5 UnifiedBus 环境下存在 13 项可 100% 稳定复现的功能、并发与可扩展性缺陷**。

本报告系统评估了三代演进架构，**正式推荐一期落地【方案二：基于 Memcache 存储层闭环自治退役架构】**：
- **职责归位与去 K8s 耦合**：计算编排层彻底剥离 K8s 选宿职责，仅下发单节点退役意图（省略 `target_node_labels`），控制链路从 **6 跳收敛至 2 跳**；
- **存储层四大核心能力闭环**：依托 `MmcMetaManager` 全局权威视图，在单进程内存锁内实现 **原子封禁防互选（Atomic Cordon）**、**LRU 冷尾原地预裁剪（减少 40%~70% 跨网流量）**、**A5 超节点 UnifiedBus / A3 HCCS 双层拓扑与 TP/前缀一致性聚簇选宿（提速 5~8 倍）** 以及 **多模型 ZMQ 路由事件实时广播**；
- **跨代际零侵入扩展**：基于插件化策略注册表实现 `A2 / A3 / A5` 及未来 `A6 / A7 / A8` 核心主干代码 **0 行 `if/else` 侵入**。

---

## 2. 现网基线架构（`PR !1622 + PR !1847`）问题诊断

### 2.1 架构拓扑错位分析
1. **状态权威源分裂（Split Source of Truth）**：KV 块分布、LRU 冷热度、存储段剩余容量及 `drainingRanks_` 封禁集均由存储层 `Memcache MetaService` 实时权威维护；基线却由无存储视图的 `Motor Controller` 通过轮询 K8s `ReplicaSet / Pod deletionTimestamp` 与静态 `ConfigMap` 间接推测候选目标节点，不可避免产生状态传播窗口竞态（TOCTOU）。
2. **数据面无效带宽放大**：计算控制面无法感知 KV 块访问热度，被迫对退役节点上 100% 的 DRAM 缓存（含大量长期未命中的 LRU 尾部冷块）执行跨网 RDMA/SDMA 拷贝。
3. **硬件代际硬编码耦合**：A5 适配代码在 4 个核心模块散落硬件字符串分支，且与 K8s 超节点部署器注入的 `ASCEND_GLOBAL_RESOURCE_CONFIG` 环境变量发生互斥冲突。

### 2.2 独立回归测试套件量化验证结果
在不修改生产业务代码的前提下，构建 2 个独立复现测试 PR（`MindIE-Motor !7` 与 `!8`），实测对比如下：

| 验证维度 | 独立测试套件 | 基线分支实测结果 | 典型线上故障表现 |
| :--- | :--- | :---: | :--- |
| **控制面选宿与生命周期 (`PR !1622`)** | `test_repro_pr1622_baseline_bugs.py` (7 UTs) | ❌ **`7 / 7 Failed`** | 迁入 L3 故障节点、并发缩容双向互迁丢数、单删 Worker Pod 死锁 30s 强杀、PD 异角色短路漏选、协议错误吞没空转 30s、`skipped_keys` 误报失败、`503` 阻塞 30s |
| **A5 独立池与自愈适配 (`PR !1847`)** | `test_repro_pr1847_baseline_bugs.py` (6 UTs) | ❌ **`6 / 6 Failed`** | K8s A5 集群启动 100% 崩溃、首启失败后自愈永久失活、停机超时异常穿透并泄漏 `/tmp`、多 Worker 环境变量原地污染、`bool/int` 类型混淆损坏设备标识、违反开闭原则 |

---

## 3. 三代演进架构方案技术对比与选型评估

```mermaid
flowchart TB
    subgraph S1["方案一：计算控制面收敛加固（MindIE-Motor 单仓止血版）"]
        direction LR
        S1A["NodeManager"] -->|"跨网请求选宿"| S1B["Controller KVMigrationCoordinator\n(补齐故障过滤 + 退服互斥锁 + Pod 级三级回退)"]
        S1B -->|"查询 K8s API + 并行探容"| S1C["返回显式 target_node_labels"]
        S1C --> S1D["Memcache MetaService (被动全量搬运)"]
    end

    subgraph S2["方案二（推荐一期落地）：存储控制面闭环自治退役（Motor + memcache 双仓协同）"]
        direction LR
        S2A["NodeManager\n(StorageDecommissionClient)\n空池 0ms 短路秒退"] -->|"直连存储层 (0 K8s 依赖)\nPOST /api/v1/drain_jobs\n(省略 target_node_labels)"| S2B["Memcache MmcMetaManager (C++17 自治闭环)\n1. drainingRanks_ 原子封禁防互选\n2. PruneColdSourceKeysBeforeDrain 原地裁冷块\n3. 双层拓扑(同 A5 超节点优先) + TP/前缀聚簇选宿\n4. ZMQ 动态模型名事件实时刷新 kv-conductor"]
    end

    subgraph S3["方案三（推荐二期终局演进）：宿主机 DaemonSet 存算彻底解耦（Motor + memcache + vllm-ascend 三仓）"]
        direction LR
        S3A["推理实例 Pod 1..N\n(无状态弹性扩缩/重启)"] <-->|"hostIPC /dev/shm\n同机零拷贝共享"| S3B["每物理机单常驻 Memcache DaemonSet\n(推理 Pod 缩容/升级 0 字节跨网搬运)"]
    end
```

### 3.1 核心工程指标量化对比矩阵

| 评估维度 | 原基线 (`!1622 + !1847`) | 方案一（计算面加固） | 🏆 方案二（存储层自治·一期主推） | 方案三（DaemonSet 存算解耦·二期终局） |
| :--- | :---: | :---: | :---: | :---: |
| **变更仓库范围** | `MindIE-Motor` (1 仓) | `MindIE-Motor` (1 仓) | **`MindIE-Motor` + `memcache` (2 仓)** | `Motor` + `memcache` + `vllm-ascend` (3 仓) |
| **控制面协调链路跳数** | 6 跳 + 串行 $O(N)$ RPC | 5 跳 + 并行探测 | **2 跳点对点直达（缩减 67%）** | **日常扩缩容 0 跳**（物理机下线 2 跳） |
| **K8s API / RBAC 耦合度** | 强耦合 | 强耦合 | **零耦合（K8s / 裸金属 / 容器通用）** | 控制面零耦合（部署期 DaemonSet） |
| **并发缩容一致性模型** | 无互斥（存在双向互迁） | Controller 进程内互斥锁 | **存储分配器 `drainingRanks_` 全局原子互斥** | 无需迁移（物理机退服复用方案二） |
| **64GB 池跨网迁移流量** *(50%冷块)* | 64 GB（无冷热区分） | 64 GB（计算面无热度视图） | **32 GB（LRU 冷尾原地释放，降幅 50%）** | **日常 Pod 级缩容 0 GB（降幅 100%）** |
| **选宿拓扑与前缀局部性** | 纯随机打散前缀与 TP 分片 | 节点级筛选，内部仍随机打散 | **A5 同超节点 UB / A3 同框优先 + TP/前缀聚簇** | 本地宿主机直读，跨机按拓扑池化 |
| **A5 64GB 节点排空耗时估算** | `6.5s ~ 30s`（异常卡满 30s） | `~5.2s` | **`~0.7s ~ 1.2s`（带宽减半 + 同超节点 UB 直传）** | **Pod 退出 `< 10ms`** |
| **空池 / 未启用节点退出耗时** | 异常场景阻塞 `30,000 ms` | `< 10 ms` | **`< 10 ms`（`segment_remaining` 短路）** | `< 10 ms` |
| **跨代际硬件 (`A5/A6`) 核心代码侵入** | 4 个核心文件硬编码分支 | **0 行**（Python 插件注册表） | **0 行**（Python + C++ 双仓插件注册表） | **0 行**（三仓插件注册表） |
| **全量回归与 13 项缺陷复现 UT** | `13 / 13` 失败 | `111 / 111` 通过 | **`103 / 103` Python + `8 / 8` C++ 全部通过** | 原型与单测已就绪，待三仓排期联调 |

---

## 4. 主推方案（方案二）工程落地与平滑演进策略

### 4.1 协议前向与后向兼容性设计（Zero-Downtime Rolling Upgrade）
1. **`Ascend/memcache` 接口 100% 向后兼容**：
   - `POST /api/v1/drain_jobs` 保留 `target_node_labels` 可选参数；未传或为空数组时启用存储层双层拓扑自治选宿（响应回填 `"autonomous_target_selection": true`）；
   - 新增 `"cold_evict_ratio"` 默认值为 `0.0`（不开启冷裁剪时与既有全量保留语义完全一致），`"preserve_prefix_affinity"` 默认值为 `true`。
2. **`MindIE-Motor` 渐进式回退保护**：
   - `StorageDecommissionClient` 优先通过自治排空协议提交；若对接旧版本 `memcache` 返回未知字段 `400`，可自动降级为不带扩展参数的兼容排空请求，支持双仓独立灰度滚动升级。

### 4.2 关键安全不变量保障
1. **无目标不误删不变量（No-Target No-Drop Invariant）**：`MmcMetaManager::Drain` 必须在 `PrepareDrainTargetRanks` 确认每种非空介质存在至少 1 个健康非封禁目标 Rank **之后**，方可执行 `PruneColdSourceKeysBeforeDrain`，杜绝单节点孤岛场景误删缓存；
2. **淘汰单飞互斥不变量（Single-Flight Eviction Coordination）**：前置冷块裁剪通过 `evictCheck_` 原子 CAS（上限等待 `500ms` + RAII 自动释放）与后台周期淘汰线程 `CheckAndEvict` 严格串行化，超时未获锁则平滑跳过冷裁剪直接进入常规排空，绝不阻塞退服主流程；
3. **两阶段分层溢出不变量（Two-Tier Locality Spillover）**：候选队列按 `[0, intraDomainCount)`（同 A5 UB 超节点 / 同 A3 HCCS 框 / 同 `/24` 子网）与 `[intraDomainCount, N)`（跨域兜底）严格分区，并在中途动态剔除新封禁目标时通过 `RemoveDrainingCandidatePreservingLocality` 保持分区边界不变。

---

## 5. 分阶段实施路线图建议

| 阶段 | 目标范围 | 交付代码仓与对应 PR | 准出标准 |
| :---: | :--- | :--- | :--- |
| **第一阶段（当前立即合入）** | 合入独立缺陷回归测试集 + 落地方案二（存储底座与 A5 超节点插件） | `Ascend/memcache`: `!1` (底座) $\rightarrow$ `!2` (A5 插件)<br>`Ascend/MindIE-Motor`: `!7/!8` (回归 UT) + `!3` (底座) $\rightarrow$ `!4` (A5 插件) | 13 项历史故障回归测试 100% 清零；A3/A5 缩容排空零 K8s 耦合、冷块裁剪与同超节点就近搬运生效 |
| **第二阶段（中长期演进）** | 联动 `vllm-ascend` 演进至方案三宿主机常驻 DaemonSet 存算彻底解耦 | 三仓合入 DaemonSet `host_shm` 共享内存与表驱动传输注册表分支 | 实例扩缩容、滚动升级实现 0 字节跨网 KV 搬运，整物理机维修下线平滑复用第一阶段方案二自治退役底座 |

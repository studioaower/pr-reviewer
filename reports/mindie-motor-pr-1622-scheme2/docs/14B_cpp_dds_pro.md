# 方案二 `Ascend/memcache` 存储层自治排空 C++ 详细设计说明书（正式专业版）

> **版本定位**：本文档为 [`14-方案二memcache新加C++代码全链路大白话流程图解.md`](./14-方案二memcache新加C++代码全链路大白话流程图解.md)（通俗大白话版）的 **1:1 正式专业 C++ 详细设计说明书（DDS）**，精确定义新增头文件、数据结构、并发同步协议、复杂度边界、底层 `libmf_smem.so` 协议归一化规则及 REST 接口契约。
> - **对应分支与提交**：
>   - 基础排空引擎 PR [`aower/memcache !1`](https://gitcode.com/aower/memcache/pull/1)：`feat/s2-autonomous-drain-base` (`a37553e7`)
>   - A5 UB 拓扑与协议插件 PR [`aower/memcache !2`](https://gitcode.com/aower/memcache/pull/2)：`feat/s2-a5-ub-topology-plugin` (`3d23082a`)

---

## 1. 模块职责与问题边界

### 1.1 原版 `MmcMetaManager::Drain` 架构瓶颈（Baseline Analysis）
在 `Ascend/memcache` 基线实现（`src/memcache/csrc/meta_service/mmc_meta_manager.cpp`）中，异步排空流水线 `SubmitDrain -> Drain` 存在以下四项核心工程缺陷：
1. **缺乏前置冷数据淘汰机制**：`CollectDrainTasks` 对源 `Rank` 集合上的全量 `MEDIA_HBM` / `MEDIA_DRAM` 副本无差别构建 `DrainBlobTask`，仅在目标端发生 `-3016` (`MMC_NOT_ENOUGH_MEMORY`) 后被动触发 `EvictForDrainRetry`，导致高比例低价值 LRU 冷尾数据占用跨机 RDMA/SDMA/URMA 带宽；
2. **候选目标集合无拓扑分层**：`PrepareDrainTargetRanks` 输出扁平无序 `std::vector<uint32_t>`，未能区分超节点内高速总线（A5 UnifiedBus / A3 HCCS）与跨超节点/跨机架慢速链路（UBoE / RoCE）；
3. **均匀随机选宿破坏局部性且存在大集群重试饥饿**：`DoDrainBlobTask` 使用 `std::uniform_int_distribution<size_t>(0, candidates.size() - 1)` 随机选择目标，导致同一请求连续前缀块及同一逻辑块的多个 TP 分片（`<key>@<tp_rank>`）离散分布于不同节点；同时固定重试上限 `kDrainDstMaxAttempts = 10` 在 $N \gg 10$ 的大集群部分节点满载时产生假性 OOM 失败；
4. **多模型共享池 ZMQ 事件元数据缺失**：`KvEventPublisher::BuildEvent` 恒定赋值 `event.modelName = config_.modelName`，当共享缓存池未配置静态 `modelName`（模型标识编码于对象键 `<model>@...` 前缀）时，发布的 `STORED / REMOVED` 事件缺失模型名，导致上游 `kv-conductor` 无法增量更新前缀路由树。

---

## 2. C++ 核心执行链路架构图（Before vs After）

### 2.1 原版与重构后 `MmcMetaManager::Drain` 控制流对比

```mermaid
flowchart TD
    subgraph Baseline["Baseline C++ Execution Flow (master)"]
        B1["MmcHttpServer::RegisterDrainJobEndpoints\nParse node_label / target_node_labels / max_concurrency"] --> B2["MmcRestApiFacade::DrainJob -> MmcMetaManager::SubmitDrain"]
        B2 --> B3["MmcMetaManager::Drain:\n1. PrepareDrainSourceRanks (TryStartDraining -> drainingRanks_)\n2. CollectDrainTasks (100% cold + hot blobs)\n3. PrepareDrainTargetRanks (flat unsorted vector<uint32_t>)\n4. DoDrainBlobTask (uniform_int_distribution, max 10 attempts)\n5. KvEventPublisher::BuildEvent (static config_.modelName)"]
    end

    subgraph Refactored["Refactored Autonomous C++ Execution Flow (!1 Base + !2 A5 Plugin)"]
        R1["MmcHttpServer::RegisterDrainJobEndpoints\nValidate cold_evict_ratio in [0.0, 0.95] & preserve_prefix_affinity\nConstruct MmcDrainOptions"] --> R2["MmcRestApiFacade::DrainJob -> SubmitDrain(..., options)"]
        R2 --> R3["Step 1: PrepareDrainSourceRanks & Initial CollectDrainTasks\nAtomically insert srcRanks into drainingRanks_\nCompute distinct per-media key counts srcKeyCounts[MEDIA_NONE]"]
        R3 --> R4["Step 2: Topology-Partitioned PrepareDrainTargetRanks\nQuery DrainTopologyDomainRegistry (A5 UB[100] -> A3 HCCS[50] -> IPv4 /24[10])\nPartition dstByMedia[m] into [0..intraCount-1 (Local) | intraCount..N-1 (Remote)]"]
        R4 --> R5{"Pre-Prune Invariant:\nFor all m with srcKeyCounts[m] > 0,\ndstByMedia[m].size() >= 1 ?"}
        R5 -- "No" --> RFail["Abort with status=FAILED ( MMC_ERROR )\nZero source keys dropped!"]
        R5 -- "Yes" --> R6["Step 3: PruneColdSourceKeysBeforeDrain (if coldEvictRatio > 0)\nAcquire bounded 500ms CAS on evictCheck_ (DrainEvictionGuard RAII)\nScan metaContainer_->GetEvictCandidateKeys & call ReleaseKeyForDrain(srcRanks)\nIncrement stats->coldDroppedKeys & re-snapshot hot blobTasks"]
        R6 --> R7["Step 4: RunDrainRounds -> DrainWorker -> DoDrainBlobTask\nSelectLocalizedDrainCandidateIndex (TP-colocated & 8-hex-bucket FNV-1a):\n- Attempts [0, intraCount): deterministic ring probe within Local Tier\n- Attempts [intraCount, max(10, N)): deterministic spillover to Remote Tier\n- On MMC_TARGET_DRAINING: RemoveDrainingCandidatePreservingLocality"]
        R7 --> R8["Step 5: KvEventPublisher::BuildEvent & Telemetry\nResolveDynamicEventModelName preserves pinned model or extracts <model>@...\nExpose cold_dropped_keys & autonomous_target_selection via REST JSON"]
    end
```

---

## 3. 核心数据结构与算法详细设计

### 3.1 排空策略参数与双层候选计划（`mmc_drain_affinity.h`）

```cpp
struct MmcDrainOptions {
    double coldEvictRatio{0.0};        // Clamped to [0.0, 0.95]; 0.0 disables pre-drain pruning
    bool preservePrefixAffinity{true}; // Enables TP-shard & coarse-prefix deterministic hashing
};

struct LocalizedCandidatePlan {
    std::vector<uint32_t> ranks; // Partitioned: [0, intraDomainCount) local, [intraDomainCount, size()) remote
    size_t intraDomainCount{0};
};
```

### 3.2 亲和组键提取与防单节点踩踏哈希分桶（`ExtractDrainAffinityGroup`）
针对 Memcache 复合对象键格式 `<model>@<layer_or_ns>@<64_hex_block_hash>@<tp_rank>`，若直接提取 `<model>` 作为亲和组键，在单模型集群中会导致 100% 的块哈希至同一个常数槽位，造成单目标节点瞬间打满（Single-Rank Stampede）。本设计采用两级归一化：
1. **TP 分片对齐**：若尾部 `@<tail>` 为 $1 \sim 4$ 位纯数字（`IsAsciiDigits`），剥离该 `@<tp_rank>` 后缀，确保同一逻辑块的 `TP0..TPN` 分片具有完全一致的亲和键，迁移后严格共址于同一目标 `Rank`；
2. **粗粒度前缀哈希桶**：对剥离 TP 后缀后的块哈希段截取前 **8 位十六进制字符**（对应 $16^8 = 2^{32}$ 个哈希桶），使用 64 位 `FNV-1a`（`Fnv1a64`）散列。既维持相邻前缀块聚簇，又确保不同会话请求均匀分布于全体存活节点（单测验证 128 个独立请求在 16 节点集群中均匀覆盖 $\ge 12$ 个目标节点）。

### 3.3 双层拓扑确定性探测与分区边界保持剔除算法

#### （1）两级探测函数 `SelectLocalizedDrainCandidateIndex`
给定亲和哈希基数 $B = \text{Fnv1a64}(\text{group})$、候选总数 $N$、同拓扑域候选数 $L = \min(\text{intraDomainCount}, N)$ 及当前尝试轮次 $a \in [0, \max(10, N))$：

$$
\text{dstIndex}(a) =
\begin{cases}
(B + a) \bmod L, & \text{if } 0 < L < N \text{ and } a < L \quad \text{（第一阶段：严格遍历同拓扑域高速节点）} \\
L + \bigl((B + (a - L)) \bmod (N - L)\bigr), & \text{if } 0 < L < N \text{ and } a \ge L \quad \text{（第二阶段：同域全部 OOM 后平滑溢出至跨域节点）} \\
(B + a) \bmod N, & \text{if } L = 0 \text{ or } L = N
\end{cases}
$$

- **无饥饿完备性证明**：由于步长为 $1$，当 $a$ 从 $0$ 递增至 $N-1$ 时，$\text{dstIndex}(a)$ 先后构成 $[0, L)$ 与 $[L, N)$ 上的完全置换（Bijection），**100% 无遗漏访问所有 $N$ 个候选节点**，彻底消除原版随机重试 10 次的假性 OOM。

#### （2）分区边界保持动态剔除 `RemoveDrainingCandidatePreservingLocality`
当并发工作线程检测到某候选目标 `candidates[idx]` 新进入 `draining` 状态时：
- 若 `idx < intraDomainCount`（位于左半段同域池）：
  1. `candidates[idx] = candidates[intraDomainCount - 1]`（用同域池末尾元素填补被删槽位）；
  2. `candidates[intraDomainCount - 1] = candidates.back()`（用全局末尾跨域元素填补原同域末尾槽位）；
  3. `candidates.pop_back(); --intraDomainCount;`
- 若 `idx >= intraDomainCount`（位于右半段跨域池）：直接与 `candidates.back()` 交换并 `pop_back()`。
- **时间复杂度**：$O(1)$，且严格维持左半段 `[0, intraDomainCount)` 纯净同域属性不退化。

---

## 4. 并发同步与内存安全不变量

| 共享状态 / 锁原语 | 所属组件 | 同步协议与死锁/竞态防护机制 |
| :--- | :--- | :--- |
| **`drainingRanks_`** | `MmcGlobalAllocator` | `TryStartDraining(srcRanks)` 内部互斥锁保证单个源 `Rank` 全局仅被唯一 `Drain` 任务认领（幂等防重）；同时 `PrepareDrainTargetRanks` 与 `DoDrainBlobTask` 双重校验 `IsDraining(dstRank)`，严格阻止并发退服节点互选。 |
| **`evictCheck_` (`std::atomic<bool>`)** | `MmcMetaManager` | `PruneColdSourceKeysBeforeDrain` 通过 `compare_exchange_strong(false, true)` 与后台周期淘汰任务 `CheckAndEvict` 共享单飞互斥锁，设 `500ms` 有界等待上限并由 `DrainEvictionGuard` RAII 析构归还；超时未获取锁则自动跳过预裁剪直接进入排空，绝不造成线程死锁或无限阻塞。 |
| **`rankRegistryMutex_` (`std::shared_mutex`)** | `MmcMetaManager` | `PrepareDrainTargetRanks` 仅持读锁（`std::shared_lock`）快速提取 `(rank -> nodeLabel, backendId)` 拓扑域映射快照，不在锁内执行内存分配或 RPC。 |
| **`DrainTopologyDomainRegistry::mutex_`** | `DrainTopologyDomainRegistry` | `ExtractDomain` 先在短临界区内拷贝 `entries_` 向量快照，随后在锁外执行各拓扑提取器闭包，消除锁重入风险。 |

---

## 5. A5 增量插件层设计规范（`PR !2`）

### 5.1 A5 UnifiedBus 超节点拓扑插件（`mmc_ub_topology_plugins.h`）
- **静态自注册优先级**：`priority = 100`（高于内置 `a3_hccs_chassis = 50` 与 `a2_roce_ipv4_subnet = 10`）。
- **带编号词法边界识别（`ExtractNumberedPrefixToken`）**：
  仅当标识符匹配 `^(superpod|sp|ub)[-_]?[0-9]+($|[-_:])` 时提取超节点域标签（例如 `"sp0-a5-node03" -> "sp0"`、`"sp-1-node02" -> "sp-1"`、`"superpod_2:10.0.0.9" -> "superpod_2"`），确定性拒绝 `"ubuntu-node-01"`、`"uboe-node-01"`、`"spot-node-01"` 等非编号字符串。

### 5.2 底层 `libmf_smem.so` 协议归一化与 `1GB` Device 大页对齐修复

```mermaid
flowchart LR
    P["配置输入 protocol:\n'host_shm:device_ub_rtp' 或 'device_uboe'"] --> V["mmc_configuration.h::ValidateLocalServiceConfig\n调用 ParseSmemBmProtocol 获取位掩码 parsedOpType\n校验 (parsedOpType & (SDMA | DEVICE_RDMA | DEVICE_URMA)) != 0\n-> 强制 alignment = 1GB (1073741824)"]
    V --> H["mmc_smem_bm_helper.h::ParseSmemBmProtocol\n1. opType = SMEMB_DATA_OP_HOST_SHM | SMEMB_DATA_OP_DEVICE_URMA\n2. CanonicalSmemLayerToken 将 tagOpInfo 归一化为 'host_shm:device_urma'"]
    H --> S["libmf_smem.so (SmemBmCreate2)\n接收标准 tagOpInfo + ASCEND_GLOBAL_RESOURCE_CONFIG"]
```

1. **修复复合协议 `1GB` 大页对齐退化缺陷（`mmc_configuration.h`）**：将原有的单字符串全等判断 `protocol == "device_urma" || ...` 升级为位掩码交集判定 `(parsedOpType & kDeviceGbAlignMask) != 0U`，确保复合分层协议（`host_shm:device_urma`、`host_shm:device_ub_rtp`）与单层 UB 协议统一满足 NPU 侧 `1GB` 内存段对齐约束。
2. **底层协议名标准归并（`mmc_smem_bm_helper.h`）**：新增 `CanonicalSmemLayerToken()`，在保留上层显式配置语义（区分超节点内 `device_ub_rtp` 与跨超节点 `device_uboe`）的同时，向闭源库 `libmf_smem.so` 传递标准化的 `"device_urma"` 令牌，避免 `SmemBmCreate2` 拒绝扩展协议名。

---

## 6. REST API 扩展契约（Wire Contract）

### 6.1 提交排空任务：`POST /api/v1/drain_jobs`
- **请求 JSON（新增字段均为可选，100% 向后兼容）**：
```json
{
  "node_label": "sp0-a5-node03",
  "max_concurrency": 8,
  "cold_evict_ratio": 0.30,
  "preserve_prefix_affinity": true
}
```
  *(注：省略 `target_node_labels` 或传 `[]` 即启用存储层双层拓扑自治选宿；若 `cold_evict_ratio` 非数值、`NaN` 或超出 `[0.0, 0.95]`，返回 HTTP `400 Bad Request`。)*

- **提交响应 JSON**：
```json
{
  "success": true,
  "status": "submitted",
  "drain_id": "c7a8e1f0-...",
  "src_ranks": [14],
  "dst_ranks": [],
  "autonomous_target_selection": true,
  "cold_evict_ratio": 0.3,
  "preserve_prefix_affinity": true
}
```

### 6.2 查询排空进度：`GET /api/v1/drain_jobs/query?drain_id=<uuid>`
- **`DrainStatsToJson` 新增遥测字段**：
  - `"cold_dropped_keys"` (`uint64`)：排空前通过 LRU 冷尾原地释放的源节点 Key 数量；
  - `"cold_evict_ratio"` (`double`)：本次任务生效的冷裁剪比例；
  - `"preserve_prefix_affinity"` (`bool`)：本次任务是否启用前缀/TP 亲和选宿。

---

## 7. C++17 单元测试验证矩阵（`g++ -std=c++17 -Wall -Wextra -Werror`）

| 测试文件 | 测试用例名称 | 验证目标与断言不变量 | 结果 |
| :--- | :--- | :--- | :---: |
| `mmc_autonomous_drain_ut.cpp` | `PrefixBlocksAndTpShardsColocateWithoutSingleRankStampede` | 同块 `TP0/TP7` 严格共址；128 个不同请求在 16 节点中均匀分布 $\ge 12$ 节点；120 节点大集群线性探测 100% 无遗漏覆盖 | ✅ PASS |
| `mmc_autonomous_drain_ut.cpp` | `TwoTierLocalizedSelectionProbesIntraDomainStrictlyBeforeCrossDomain` | 前 `intra` 次探测 100% 落在 `[0, intra)`，第 `intra` 次平滑溢出至 `[intra, total)`；动态剔除保持 `intraCount` 分界 | ✅ PASS |
| `mmc_autonomous_drain_ut.cpp` | `ColdEvictWindowClampsSafelyAndDropsTailRatio` | 负数/`0.0`/`0.6`/超上限 `1.5` 精确钳制于 `[0, 95%]` | ✅ PASS |
| `mmc_autonomous_drain_ut.cpp` | `EventModelResolutionPreservesConfiguredModelAndSkipsProtocolTags` | 已配置 `model_name` 绝不被覆写；空配置多模型池精准提取 `<Model>@...` 并跳过 `dspark-prefix-v1` / `ucm-v1` | ✅ PASS |
| `mmc_autonomous_drain_ut.cpp` | `BaseTopologyRegistryResolvesK8sHostnameFallbackAndHyphenatedHccs` | `hccs0` / `hccs-1` 精确区分；普通 K8s 主机名自动回退提取 `backendId` 的 IPv4 `/24` 网段 | ✅ PASS |
| `mmc_a5_ub_drain_ut.cpp` | `IntraSuperPodUbPeersPrioritizedAndFalsePrefixesRejected` | 同超节点 `sp0` 严格排入第一梯队；`ubuntu-node-01` / `uboe-node-01` / `spot-node-01` 零假阳性误匹配 | ✅ PASS |
| `mmc_a5_ub_drain_ut.cpp` | `DeviceUbRtpAndUboeCanonicalizeToDeviceUrmaForLibMfSmem` | `host_shm:device_ub_rtp` 位掩码解析为 `HOST_SHM \| DEVICE_URMA` 且 `tagOpInfo` 归一化为 `"host_shm:device_urma"` | ✅ PASS |
| `mmc_a5_ub_drain_ut.cpp` | `FutureA6A7A8FabricsRegisterAndUnregisterCleanlyWithZeroGlobalLeak` | 动态注册与 RAII 卸载 `a6_ub2_ring` / `a7_photonic_pod` / `a8_cxl_mesh` 核心代码零修改、全局状态零泄漏 | ✅ PASS |

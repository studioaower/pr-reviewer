# 方案二 `Ascend/memcache` 新加 C++ 代码全链路大白话流程图解（`PR !1` 存储底座 + `PR !2` A5 超节点插件）

- **对应 GitCode PR**：
  - **存储底座 PR (`!1`)**：[`https://gitcode.com/aower/memcache/pull/1`](https://gitcode.com/aower/memcache/pull/1)（分支 `feat/s2-autonomous-drain-base -> master`，提交 `a37553e7`）
  - **A5 拓扑与协议插件 PR (`!2`)**：[`https://gitcode.com/aower/memcache/pull/2`](https://gitcode.com/aower/memcache/pull/2)（分支 `feat/s2-a5-ub-topology-plugin -> feat/s2-autonomous-drain-base`，提交 `3d23082a`）
  - **配套上层 `MindIE-Motor` PR**：[`MindIE-Motor !3`](https://gitcode.com/aower/MindIE-Motor/pull/3) + [`MindIE-Motor !4`](https://gitcode.com/aower/MindIE-Motor/pull/4)

---

## 一、先用大白话翻译 5 个 `memcache` C++ 源码里的核心词

很多同学看 `Ascend/memcache` C++ 源码容易晕，是因为里面有一堆内部专有名词。只要记住下面这 5 个“人话翻译”，整套 C++ 流程图一眼就能看穿：

| `memcache` C++ 里的名字 | 大白话翻译 | 它在系统里具体干什么？ |
| :--- | :--- | :--- |
| **`MetaService`（核心类 `MmcMetaManager`）** | **全集群缓存“总账房先生”** | 它自己不存大块 KV 数据，但它脑子里记着**全集群每一块 KV 缓存（`Key / Blob`）存在哪台机器上**、存在显存 `HBM` 还是主机内存 `DRAM` 里、以及**谁刚被访问过、谁几小时没人碰（全局 LRU 冷热排队表）**。 |
| **`Rank`** | **单台机器上的“冰柜编号”** | 每台推理节点上的 Memcache 本地存储进程启动后，都会去总账房领一个整数编号 `Rank`（比如 `10, 11, 12`），并汇报自己的机器名 `nodeLabel` 和网卡 IP `backendId`。 |
| **`Blob` 与 `Key`** | **单块 KV 缓存包裹** | 一段对话前缀切分成很多个固定大小的 KV 块，每块有一个全局名字 `Key`（形如 `Qwen3-235B@0@a1b2c3d4...@0`，末尾 `@0 ~ @7` 代表 TP 张量并行的第几号分片），真正落在某台 `Rank` 内存里的实体叫 `Blob`。 |
| **`drainingRanks_`** | **“拆迁封禁黑名单”** | 归内存分配器 `globalAllocator_` 管的一把原子黑名单。哪台机器一进黑名单：**① 严禁任何新 KV 再往它里面写；② 其它正在拆迁的机器也绝不会把数据搬到它头上**（从根上消灭 A 和 B 同时缩容互相往对方搬数据的死锁）。 |
| **`Drain`（排空）** | **退服前“挑有价值的热菜搬家”** | 某台机器要缩容或故障隔离退服前，总账房把这台机器上的热 KV 缓存搬到其它健康机器的 `DRAM / HBM` 里，搬完销毁机器也不掉前缀命中率。 |

---

## 二、上层 `MindIE-Motor` 和底层 `memcache` 是怎么配合的？（跨仓一眼看懂）

在旧方案（`PR !1622`）里，上层 `Motor` 既要查 K8s 猜哪台机器活着、又要跨网打电话盘点库存，拼出一串 `target_node_labels` 喂给 `memcache`，链路绕了 5 跳还经常猜错。

在**方案二**里，控制权彻底下沉给握有实时总账本的 `memcache` C++ 引擎：

```mermaid
sequenceDiagram
    autonumber
    participant K8s as "K8s PreStop / Motor 退服钩子"
    participant NM as "本机 NodeManager\n(StorageDecommissionClient)"
    participant Meta as "Memcache MetaService (C++)\n(MmcHttpServer -> MmcMetaManager)"
    participant Dst as "同超节点/同机架健康目标 Rank"
    participant Cond as "kv-conductor 路由中心"

    K8s->>NM: 触发本节点退服排空
    NM->>Meta: 1. GET /api/v1/capacity/segment_remaining\n(若本机存储池 0 字节占用 -> 0ms 短路直接秒退!)
    NM->>Meta: 2. POST /api/v1/drain_jobs\n{"node_label": "sp0-a5-node03", "cold_evict_ratio": 0.3, "preserve_prefix_affinity": true}\n(注意: 完全不传 target_node_labels! 不查 K8s!)
    Note over Meta: 3. 原子封禁源 Rank 进 drainingRanks_\n4. 校验存活目标机 & 按拓扑切成 [同域高速池 | 跨域兜底池]\n5. 原地释放最冷 30% LRU 僵尸块 (0 网络流量!)\n6. 仅将剩余 70% 热块按前缀+TP聚簇优先搬往同超节点邻居
    Meta->>Dst: MoveBlob (走超节点内 Device UB / HCCS / RDMA 高速直传)
    Meta-->>Cond: ZMQ 广播 STORED / REMOVED 事件 (动态解析模型名, 秒级刷新前缀路由)
    NM->>Meta: 7. GET /api/v1/drain_jobs/query?drain_id=...\n拿到 status=done 及 cold_dropped_keys / moved_bytes 完整账单
```

---

## 三、`aower/memcache !1`（存储底座 PR）：原版 C++ 流程 vs 新加 C++ 代码全流程图

### 3.1 修改前：原版 `Ascend/memcache` C++ 内部 `Drain` 流程的 4 个致命短板

打开原版 `src/memcache/csrc/meta_service/mmc_meta_manager.cpp`，原本的 `MmcMetaManager::Drain` 流程如下，存在 **4 处明显短板**：

```mermaid
flowchart TD
    A["POST /api/v1/drain_jobs"] --> B["MmcHttpServer::RegisterDrainJobEndpoints\n-> MmcRestApiFacade::DrainJob\n-> MmcMetaManager::SubmitDrain"]
    B --> C["1. PrepareDrainSourceRanks:\nTryStartDraining(srcRanks) 冻结源节点进 drainingRanks_"]
    C --> D["2. CollectDrainTasks:\n把源节点上 100% 的 HBM/DRAM Blob 全部扫进待搬队列"]
    D --> E["【短板 1: 冷热不分】\n哪怕 60% 是几小时没人碰的僵尸冷缓存,\n也 100% 排队走网络跨机硬搬, 白白打满带宽!"]
    E --> F["3. PrepareDrainTargetRanks:\n把非退服存活 Rank 塞进一维无序 vector<uint32_t>"]
    F --> G["【短板 2: 无拓扑距离感知】\n跨机柜慢速网络机器与同超节点/同框高速邻居混为一谈!"]
    G --> H["4. RunDrainRounds -> DrainWorker -> DoDrainBlobTask:\n用 std::uniform_int_distribution 纯随机抽签选目标机器!"]
    H --> I["【短板 3: 纯随机撒胡椒面打碎前缀与 TP 分片】\n同一段对话的连续块、甚至同一个块的 TP0~TP7 分片被随机拆散到不同机器!\n且最多只试 kDrainDstMaxAttempts=10 次, 百节点集群极易假性 OOM!"]
    I --> J["5. KvEventPublisher::BuildEvent:\nevent.modelName = config_.modelName"]
    J --> K["【短板 4: 多模型共享池路由失明】\n共享池 config_.modelName 为空时, ZMQ 事件丢模型名, kv-conductor 不更新路由!"]
```

---

### 3.2 修改后：`PR !1` 新加 C++ 代码全链路流程图（精确到每个新文件与新函数）

我们在 `PR !1` 中新增了核心算法头文件 **`mmc_drain_affinity.h`（354 行）**，并在 **`MmcMetaManager::Drain`** 中构建了全新的 **5 步安全自治排空流水线**：

```mermaid
flowchart TD
    Req["POST /api/v1/drain_jobs\n{node_label, cold_evict_ratio: 0.3, preserve_prefix_affinity: true}"] --> Http["[改动1] mmc_http_server.cpp + mmc_rest_api_facade.cpp\n校验 cold_evict_ratio 属于 [0.0, 0.95] (防 NaN/越界回 HTTP 400)\n封装新结构体 MmcDrainOptions -> 透传进 SubmitDrain"]
    Http --> Step1["[第1步] PrepareDrainSourceRanks + CollectDrainTasks\n原子冻结源 Rank 进 drainingRanks_\n首次快照统计源节点 HBM / DRAM 去重 Key 总数 srcKeyCounts"]
    Step1 --> Step2["[第2步] PrepareDrainTargetRanks + [新文件] mmc_drain_affinity.h\n1. DrainTopologyDomainRegistry::ExtractRankDomain(nodeLabel, backendId)\n   按责任链提取拓扑域 (K8s 主机名自动回退解析 backendId IPv4 /24 网段!)\n2. PlanCandidatesByLocality 原地重排候选 vector 为双层内存分区:\n   [ 同拓扑域高速邻居 (0 .. intraCount-1) | 跨域兜底节点 (intraCount .. N-1) ]"]
    Step2 --> SafeCheck{"【安全防线】每种非空介质\n是否至少有 >=1 台存活目标机?"}
    SafeCheck -- "否 (全集群只剩自己, 无处可搬)" --> AbortSafe["立刻标 FAILED 安全退出!\n绝不在无处可迁时提前误删源节点任何缓存!"]
    SafeCheck -- "是 (目标机已就绪)" --> RatioCheck{"cold_evict_ratio > 0 ?"}
    RatioCheck -- "否 (0.0 默认全搬)" --> Step4
    RatioCheck -- "是 (例如 0.3 裁掉最冷 30%)" --> Step3["[第3步 新增核心函数] MmcMetaManager::PruneColdSourceKeysBeforeDrain\n1. evictCheck_ CAS 单飞锁 + DrainEvictionGuard (最多等 500ms) 与后台淘汰互斥\n2. ComputeColdPruneWindow(srcKeyCounts, ratio) 算出各介质裁剪配额\n3. metaContainer_->GetEvictCandidateKeys 从全局 LRU 最冷尾部开始扫\n4. ReleaseKeyForDrain(key, media, srcRanks) 仅原地释放退服源节点上的冷块 (0 网络流量!)\n5. 累加 stats->coldDroppedKeys, 重新调用 CollectDrainTasks 快照剩余热块"]
    Step3 --> EmptyAfterPrune{"裁完冷块后还有剩余热块吗?"}
    EmptyAfterPrune -- "没有了 (全是冷块已原地释放)" --> DoneFast["秒级标记 DONE 直接收工!"]
    EmptyAfterPrune -- "有活跃热块" --> Step4["[第4步 重构选宿] RunDrainRounds -> DrainWorker -> DoDrainBlobTask\n1. ExtractDrainAffinityGroup(key): 剥离末尾 @tp_rank + 截取 8 位前缀桶\n2. SelectLocalizedDrainCandidateIndex(key, N, intraCount, attempt):\n   - 前 intraCount 次尝试: 100% 锁定左半段【同域高速邻居】做确定性哈希环探测\n   - 同域全满 (OOM) 后: 第 >= intraCount 次尝试自动溢出右半段【跨域兜底池】\n3. 中途遇目标机新退服: RemoveDrainingCandidatePreservingLocality 保边界 O(1) 剔除\n4. 最大尝试次数扩展至 max(10, candidates.size()), 消除百节点假性 OOM"]
    Step4 --> Step5["[第5步 事件与观测] mmc_kv_event_publisher.cpp + DrainStatsToJson\n1. ResolveDynamicEventModelName 动态解析 <Model>@... 补齐 ZMQ 事件模型名\n2. /api/v1/drain_jobs/query 返回 cold_dropped_keys 与 autonomous_target_selection"]
```

---

### 3.3 重点新加算法拆解：为什么 `mmc_drain_affinity.h` 既能聚拢前缀、又不会把单台目标机打爆？

这是写得最讲究的 3 个细节，看图秒懂：

```mermaid
flowchart LR
    subgraph StepA["细节 1: Key 怎么分组? (ExtractDrainAffinityGroup)"]
        Raw["Key 1: Qwen3@0@a1b2c3d41111...@0 (TP0)\nKey 2: Qwen3@0@a1b2c3d41111...@7 (TP7)\nKey 3: Qwen3@0@f9e8d7c62222...@0 (另一请求)"] --> Parse["① 剥离末尾 @0..@7 分片号\n② 截取 @ 后前 8 位十六进制哈希桶\n(共 2^32 = 42 亿个桶)"]
        Parse --> ResA["Key 1 与 Key 2 桶名完全相同: 'Qwen3@0@a1b2c3d4'\n-> 必然搬到同一台目标机器! TP 分片绝不断裂!\nKey 3 桶名不同: 'Qwen3@0@f9e8d7c6'\n-> 128 个不同请求均匀分散到全集群, 绝不单机踩踏!"]
    end

    subgraph StepB["细节 2: 同域某台目标机中途也退服了怎么删? (RemoveDrainingCandidatePreservingLocality)"]
        ArrBefore["剔除前: [ 同域11, 同域13 | 跨域10, 跨域12 ]\nintraCount = 2, 此时下标 0 (同域11) 突然也退服了!"] --> SwapWay["错误做法 (旧代码): 直接拿末尾 跨域12 覆盖下标 0\n-> [ 跨域12, 同域13 | 跨域10 ] 跨域混进同域区!\n正确做法 (新函数): 先拿 同域13 填下标 0, 再拿末尾填下标 1, intraCount 减为 1\n-> [ 同域13 | 跨域10, 跨域12 ] 分界线严丝合缝!"]
    end
```

---

## 四、`aower/memcache !2`（A5 超节点拓扑与协议插件 PR）：0 行核心修改是怎么做到的？

在昇腾 **A5（Ascend 950 / Pod16）** 集群里：
- **同一个超节点（`SuperPod`）内部**走 **UnifiedBus（Device UB / URMA）** 高速直连总线（百 GB/s 级）；
- **跨超节点之间**走机柜间网络（`UBoE` / `RoCE`，慢一个数量级）。

`PR !2` **一行都没改 `mmc_meta_manager.cpp` 核心排空代码**，只加了 1 个 51 行的插件头文件，外加修复了 2 个底层协议对接卡点：

### 4.1 链路 A：`mmc_ub_topology_plugins.h` 编译期静态自注册责任链流程图

```mermaid
flowchart TD
    Header["底座 mmc_drain_affinity.h 底部预留钩子:\n#if __has_include('mmc_ub_topology_plugins.h')\n#include 'mmc_ub_topology_plugins.h'\n#endif"] --> Init["进程启动静态初始化全局常量对象:\ng_a5UbSuperPodTopologyPlugin('a5_ub_superpod', 100, ExtractA5UbSuperPodDomain)"]
    Init --> Table["DrainTopologyDomainRegistry 责任链自动按优先级降序排列:"]
    Table --> P1["第 1 顺位 [优先级 100 - PR !2 插件]: a5_ub_superpod\n匹配带数字编号前缀 superpod / sp / ub\n例: 'sp0-a5-node03' -> 'sp0', 'superpod_2:10.0.0.9' -> 'superpod_2'\n防误判保护: 'ubuntu-node-01' / 'uboe-node-01' / 'spot-node-01' 无数字编号 -> 返回空串不误判!"]
    P1 -- "未命中则继续往下走" --> P2["第 2 顺位 [优先级 50 - PR !1 内置]: a3_hccs_chassis\n匹配带数字编号前缀 hccs (例: 'hccs0-node07' -> 'hccs0')"]
    P2 -- "未命中则继续往下走" --> P3["第 3 顺位 [优先级 10 - PR !1 内置]: a2_roce_ipv4_subnet\n提取 nodeLabel 或回退 backendId 的 IPv4 /24 同机架子网 (例: '10.95.4.18' -> '10.95.4')"]
```

### 4.2 链路 B：`device_ub_rtp / device_uboe` 协议向 `libmf_smem.so` 归一化与 `1GB` 大页对齐修复流程图

为什么 `PR !2` 还要改 `mmc_smem_bm_helper.h`（13 行）和 `mmc_configuration.h`（10 行）？看这张图就全明白了：

```mermaid
flowchart TD
    In["A5 节点启动本地存储配置:\ndataOpType = 'host_shm:device_ub_rtp' (超节点内 UBG)\n或 'device_uboe' (跨超节点 UBoE)"] --> Fix1["修复点 1: mmc_configuration.h (1GB 大页内存对齐)\n【原版 Bug】写死字符串全等: protocol == 'device_urma' || ...\n遇到复合协议 'host_shm:device_ub_rtp' 或 'host_shm:device_urma' 全判 false!\n导致 alignment 静默掉回 2MB, NPU 注册 1GB Device 大页直接失败!\n【新代码】改调 ParseSmemBmProtocol 取硬件位掩码:\n只要含 SDMA | DEVICE_RDMA | DEVICE_URMA 任一位 -> 100% 强制 1GB 对齐!"]
    Fix1 --> Fix2["修复点 2: mmc_smem_bm_helper.h (CanonicalSmemLayerToken 标准名翻译)\n【原版卡点】底层闭源库 libmf_smem.so (SmemBmCreate2) 只认识标准名 'device_urma',\n直接把 'host_shm:device_ub_rtp' 传进去会报未知协议名错误!\n【新代码】TransSingleDataOpType 映射为 SMEMB_DATA_OP_DEVICE_URMA,\n同时 CanonicalSmemLayerToken 把 tagOpInfo 自动翻译成 'host_shm:device_urma',\n底层再结合环境变量 ASCEND_GLOBAL_RESOURCE_CONFIG 自动开启 UBG 或 UBoE!"]
```

---

## 五、方案二 `memcache` 双 PR 新加/修改文件总表（代码走读速查）

### 5.1 存储底座 `PR !1`（9 个文件，`+725 / -72` 行）
1. **`src/memcache/csrc/meta_service/mmc_drain_affinity.h`**（新增 354 行）：`MmcDrainOptions`、`DrainTopologyDomainRegistry`、`ExtractDrainAffinityGroup`、`SelectLocalizedDrainCandidateIndex`、`RemoveDrainingCandidatePreservingLocality`、`ResolveDynamicEventModelName`。
2. **`src/memcache/csrc/meta_service/mmc_meta_manager.h` & `.cpp`**（`+221 / -50` 行）：`MmcDrainStats::coldDroppedKeys`、`PruneColdSourceKeysBeforeDrain`、双层拓扑版 `PrepareDrainTargetRanks`、同域前缀亲和版 `DoDrainBlobTask`、“先验存活目标机再裁冷块”安全主流程。
3. **`src/memcache/csrc/meta_service/mmc_http_server.cpp`、`mmc_rest_api_facade.h/.cpp`、`mmc_meta_mgr_proxy.h`**：REST JSON 参数校验与 `autonomous_target_selection` / `cold_dropped_keys` 字段透出。
4. **`src/memcache/csrc/kv_event/mmc_kv_event_publisher.cpp`**：多模型共享池 ZMQ 事件动态模型名解析。
5. **`test/ut/testcase/memcache/csrc/meta_service/mmc_autonomous_drain_ut.cpp`**（新增 160 行，5 项 C++17 单测）。

### 5.2 A5 超节点增量插件 `PR !2`（4 个文件，`+209 / -5` 行，`mmc_meta_manager.cpp` 0 行修改！）
1. **`src/memcache/csrc/meta_service/mmc_ub_topology_plugins.h`**（新增 51 行）：`ExtractA5UbSuperPodDomain` 与优先级 `100` 的 `g_a5UbSuperPodTopologyPlugin` 静态自注册对象。
2. **`src/memcache/csrc/common/mmc_smem_bm_helper.h`**（`+11 / -2` 行）：`device_ub_rtp` / `device_uboe` 映射与 `CanonicalSmemLayerToken` 标准名归并。
3. **`src/memcache/csrc/config/mmc_configuration.h`**（`+8 / -3` 行）：协议白名单扩展与基于位掩码的 `1GB` 大页对齐修复。
4. **`test/ut/testcase/memcache/csrc/meta_service/mmc_a5_ub_drain_ut.cpp`**（新增 140 行，3 项 C++17 单测，含未来 A6/A7/A8 动态插拔验证）。

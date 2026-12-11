# 方案二正式 PR 提交描述（双仓共 4 笔 PR，严格遵循各仓官方模板）

> 💡 **双版本快速跳转提示**：
> - 如果您需要**给领导/跨模块同事看的大白话图解版 PR 描述**，以及**带最新 C++ 全链路 Mermaid 流程图的上游官方模板版对照**，请同时参考根目录新增汇总文档：[`../15-全套GitCode提交PR描述双版本大全(通俗易懂图解版+正式上游模板图解版).md`](../15-全套GitCode提交PR描述双版本大全(通俗易懂图解版+正式上游模板图解版).md)
> - 如果您需要**`Ascend/memcache` 新加 C++ 代码的逐文件流程图解**，请参考：
>   - 通俗大白话版：[`../14-方案二memcache新加C++代码全链路大白话流程图解.md`](../14-方案二memcache新加C++代码全链路大白话流程图解.md)
>   - 正式专业工程版：[`../14B-方案二memcache自治排空C++详细设计说明书(正式专业版).md`](../14B-方案二memcache自治排空C++详细设计说明书(正式专业版).md)

> **跨仓提交顺序建议**：
> 1. 先分别向 **`Ascend/memcache`** 与 **`Ascend/MindIE-Motor`** 提交 **【A3/通用基础 PR】（PR-1A、PR-1B）**；
> 2. 再分别在两仓各自的基础分支之上应用纯增量补丁，提交 **【A5 增量适配 PR】（PR-2A、PR-2B）**。
> - 注意：`Ascend/memcache` 官方模板（`.gitcode/PULL_REQUEST_TEMPLATE.md`）要求 `# 改动内容 / # 改动原因 / # 验证方式 / # 检查清单 / # AI辅助披露` 五节结构；`MindIE-Motor` 官方模板要求 `## **1. 合入背景** ~ ## **6. CheckList**` 六节结构，下方已为您严格按各仓专属模板分别编写。

---

## 一、`Ascend/memcache` 仓 —— 【PR-1A】基础 PR（`memcache.patch`）

**建议 PR 标题**：
`[Feature] 支持存储层自治退役冷块预裁剪、双层拓扑分层与前缀一致性亲和选宿`

**直接复制以下 Markdown 正文至 `memcache` 仓 GitCode PR 描述框**：

````markdown
# 改动内容
- 扩展 `POST /api/v1/drain_jobs` 可选策略参数（`MmcDrainOptions`）：新增 `cold_evict_ratio`（区间 `[0.0, 0.95]`，默认 `0.0` 保持兼容）与 `preserve_prefix_affinity`（默认 `true`），并在响应与 `/api/v1/drain_jobs/query` 统计快照中新增 `autonomous_target_selection` 与 `cold_dropped_keys` 维测字段。
- 在 `MmcMetaManager::Drain` 校验每种非空介质至少存在 1 个存活目标 Rank 后新增 `PruneColdSourceKeysBeforeDrain()`：通过 `evictCheck_` 有界单飞 CAS 与后台淘汰协调，基于全局 `metaContainer_->GetEvictCandidateKeys` 按比例原地释放退役源节点上的 LRU 尾部冷副本，仅跨网迁移高价值热块。
- 新增 `src/memcache/csrc/meta_service/mmc_drain_affinity.h`（354 行）：
  - 引入线程安全的策略+责任链拓扑域注册表 `DrainTopologyDomainRegistry`（内置 A3 HCCS 机框与 IPv4 `/24` 机架网段提取器，支持 K8s 主机名 `nodeLabel` 回退解析 `backendId` IPv4 网段，并支持头文件插件扩展），通过 `PlanCandidatesByLocality` 将候选队列切分为 `[0, intraDomainCount)` 同拓扑域优先池与 `[intraDomainCount, N)` 跨域兜底池；
  - 使用双层确定性 FNV-1a 亲和选宿 `SelectLocalizedDrainCandidateIndex`（剥离末尾 `@<tp_rank>` 保证 TP 分片共址 + 8 位前缀桶散列防单节点踩踏 + 同域满载自动溢出跨域）替代 `DoDrainBlobTask` 原有的 `std::uniform_int_distribution` 随机选宿，并新增 `RemoveDrainingCandidatePreservingLocality` 在动态剔除新封禁目标时维持同域分区边界。
- 修复 `KvEventPublisher::BuildEvent`（`ResolveDynamicEventModelName`）：保留显式配置的 `config_.modelName`，并在未绑定模型名的多模型共享池中从 `<model>@...` 动态提取模型名（跳过 `dspark-prefix-v1` / `ucm-v1` 内部协议头）。

```mermaid
flowchart LR
    A["POST /api/v1/drain_jobs\n(MmcDrainOptions)"] --> B["PrepareDrainSourceRanks\n& PrepareDrainTargetRanks\n[Intra-Domain | Cross-Domain]"]
    B --> C["Verify dstByMedia Non-Empty\n-> PruneColdSourceKeysBeforeDrain\n(evictCheck_ Single-Flight CAS)"]
    C --> D["DoDrainBlobTask\nSelectLocalizedDrainCandidateIndex\n(TP-Colocated Local Ring -> Spillover)"]
    D --> E["KvEventPublisher::BuildEvent\nResolveDynamicEventModelName"]
```

# 改动原因
- 上层编排系统在节点缩容或故障回收时若由外部计算 `target_node_labels`，需强耦合 K8s 控制面且在并发缩容下易发生竞态；而 `MmcMetaManager` 已具备 `TryStartDraining` 原子隔离与无目标列表自治选宿基础，补齐“退役前冷数据裁剪 + TP/前缀聚拢 + 双层拓扑局部性优先 + 多模型动态事件”后，可由存储层闭环完成高吞吐零二次迁移的节点自治退役。
- 引入 `DrainTopologyDomainRegistry` 消除硬件拓扑域判断的 `if/else` 硬编码，便于后续新硬件网络拓扑（如 UnifiedBus 超节点等）以独立插件形式扩展。

# 验证方式
- 新增并编译运行 C++17 单元测试 `test/ut/testcase/memcache/csrc/meta_service/mmc_autonomous_drain_ut.cpp`（`g++ -std=c++17 -Wall -Wextra -Werror` 5 项用例全部通过）：
  - 验证同一逻辑块多 TP 分片严格共址、128 个独立请求均匀分散防单节点踩踏及 120 节点大集群全覆盖无饥饿探测；
  - 验证双层同域严格优先、OOM 跨域溢出及动态剔除封禁目标的分区边界保持；
  - 验证 `ComputeColdPruneWindow` 边界裁剪保护、ZMQ 动态模型名提取及 K8s 主机名回退 IPv4 `/24` 网段解析。

# 检查清单
- [x] 聚焦单一改动，避免无关格式化或顺手重构
- [x] 本地测试通过
- [x] 公共 API、配置或行为变更已更新文档（不适用可不勾）
- [ ] 性能变更已附基准测试数据（不适用可不勾）
- [ ] 已关联对应 Issue（如无可不勾）

# AI辅助披露
本 PR 的设计模式重构与单元测试编写使用了 AI 编程助手辅助生成，并经人工完整审查与本地编译测试验证。
````

---

## 二、`Ascend/memcache` 仓 —— 【PR-2A】A5 增量 PR（`memcache-a5-incremental.patch`）

**建议 PR 标题**：
`[Feature] 基于 DrainTopologyDomainRegistry 插件化适配 A5 UnifiedBus 超节点就近退役亲和与 SMEM 协议归一化`

**直接复制以下 Markdown 正文至 `memcache` 仓 GitCode PR 描述框**：

````markdown
# 改动内容
- 新增 A5 UnifiedBus 拓扑域插件头文件 `src/memcache/csrc/meta_service/mmc_ub_topology_plugins.h`：通过 `DrainTopologyPluginRegistrar` 静态自动注册优先级 `100` 的 `a5_ub_superpod` 拓扑提取器（识别带数字编号边界的 `superpod` / `sp` / `ub` 超节点标识，严格拒识 `ubuntu-*`、`uboe-*`、`spot-*` 等非编号主机名），**`mmc_meta_manager.cpp` 与 `mmc_drain_affinity.h` 零代码修改**。
- 扩展 `src/memcache/csrc/common/mmc_smem_bm_helper.h` 与 `src/memcache/csrc/config/mmc_configuration.h`：
  - `LOCAL_SERVER_PROTOCAL_ENUM_STR` 纳入 `device_ub_rtp` 与 `device_uboe`；
  - 新增 `CanonicalSmemLayerToken` 将下发至 `libmf_smem.so` (`SmemBmCreate2`) 的 `tagOpInfo` 归一化为标准 `"device_urma"`；
  - `ValidateLocalServiceConfig` 改由 `ParseSmemBmProtocol` 硬件位掩码（`SDMA | DEVICE_RDMA | DEVICE_URMA`）判定 `1GB` 内存段对齐，修复复合分层协议 `host_shm:device_*` 退化为 `2MB` 对齐的问题。
- 新增 C++17 单元测试 `test/ut/testcase/memcache/csrc/meta_service/mmc_a5_ub_drain_ut.cpp`（140 行）。

```mermaid
flowchart LR
    Plug["mmc_ub_topology_plugins.h\ng_a5UbSuperPodTopologyPlugin (prio=100)"] -. "Static Auto-Register" .-> Reg["DrainTopologyDomainRegistry\nIntra-SuperPod UB Tier First"]
    Proto["host_shm:device_ub_rtp / device_uboe"] --> Align["mmc_configuration.h\nBitmask 1GB Alignment"] --> Canon["mmc_smem_bm_helper.h\nCanonicalSmemLayerToken -> device_urma"]
```

# 改动原因
- 在 A5（`Ascend950`）集群中，同一 UnifiedBus 超节点（SuperPod）内部采用原生 `device_urma` 高带宽互联，跨超节点则回退至 UBoE / RoCE 链路。节点自治退役时需优先将热 KV 块排空至同一 UB 超节点内的存活 Rank，仅在同超节点容量不足时平滑溢出至跨超节点候选 Rank。
- 上层区分 `device_ub_rtp`（UBG）与 `device_uboe`（UBoE）时，底层 `libmf_smem.so` 仅接受标准 `"device_urma"` 层标识，且复合 `host_shm:device_*` 协议需维持 `1GB` Device 大页对齐。

# 验证方式
- 编译并执行 `mmc_a5_ub_drain_ut.cpp`（3 项）及回归 `mmc_autonomous_drain_ut.cpp`（5 项），共 8 项 C++17 单测全部通过：
  - 验证退役节点位于 `sp0` 超节点时，同超节点候选 Rank 严格优先探测、满载溢出 `sp1`，且 `ubuntu` / `uboe` / `spot` 零假阳性误判；
  - 验证 `"host_shm:device_ub_rtp"` 位掩码解析与 `"host_shm:device_urma"` 归一化；
  - 验证运行期动态注册与 RAII 卸载新一代拓扑插件（模拟 `a6_ub2_ring`、`a7_photonic_pod`、`a8_cxl_mesh`）核心代码零修改、全局状态零泄漏。

# 检查清单
- [x] 聚焦单一改动，避免无关格式化或顺手重构
- [x] 本地测试通过
- [x] 公共 API、配置或行为变更已更新文档（不适用可不勾）
- [ ] 性能变更已附基准测试数据（不适用可不勾）
- [ ] 已关联对应 Issue（如无可不勾）

# AI辅助披露
本 PR 使用了 AI 编程助手辅助生成插件化拓扑扩展代码与单元测试，并经人工完整审查与本地编译验证。
````

---

## 三、`MindIE-Motor` 仓 —— 【PR-1B】基础 PR（`MindIE-Motor.patch`）

**建议 PR 标题**：
`【Feature】支持基于 Memcache 存储层自治选宿与冷块裁剪的节点退役机制及插件化硬件策略注册表`

**直接复制以下 Markdown 正文至 `MindIE-Motor` 仓 GitCode PR 描述框**：

````markdown
## **1. 合入背景**

现有 Memcache KV 迁移流程依赖 Motor Controller 跨查询 K8s API / ConfigMap 计算目标节点列表（`target_node_labels`），控制链路复杂且在多节点并发缩容时存在竞态与全量冷数据无效搬运开销。结合 `Ascend/memcache` 存储层原生的 `TryStartDraining` 原子封门与新增的自治选宿、LRU 冷块预裁剪及 ZMQ KV 事件广播能力，Motor 侧可大幅收敛为无 K8s API 依赖的节点自治退役模式，并同步引入满足开闭原则（OCP）的多代际硬件策略注册表。

## **2. 修改内容**

1. **新增存储自治退役客户端与统一 API 端点**（`memcache/decommission.py`、`api_server/migration_api.py`、`prestop.py`、`pod_lifecycle.py`、`recovery_service.py`）：
   - 新增 `StorageDecommissionClient` 与 `POST /node-manager/migration/decommission`：先校验 `/api/v1/capacity/segment_remaining`（0 字节空存储段 0ms 短路跳过），随后以省略 `target_node_labels` 的自治模式调用 `POST /api/v1/drain_jobs`（支持配置 `cold_evict_ratio` 与 `preserve_prefix_affinity`）。
   - `prestop.py`、`PodLifecycle.stop_recyclable_pods` 与 `terminate_instance_for_recovery`（保留 `precision` 精度异常拦截）统一对接自治退役端点，非 `standalone` 模式遇 `503` 立即 0ms 快退。
2. **打通 MetaService KV Events ZMQ 路由同步配置**（`memcache_meta_service.py`）：
   - 支持通过 `MMC_KV_EVENTS_ENABLE` 等环境变量注入 ZMQ 事件发布端点，联动 `kv-conductor` 实时刷新迁移后的前缀路由表。
3. **引入 `HardwareKvProfile` 与 `HardwareProfileRegistry` 插件化硬件注册表**（`memcache/hardware_profile.py`、`memcache/profiles/`、`memcache/lifecycle.py`、`deployer/lib/hardware_kv_registry.py`）：
   - 采用 Strategy + Template Method + Plugin Registry 设计模式统一管理 `A2`、`A3` 及后续代际硬件能力，消除 `lifecycle.py` 与 `kv_cache_store.py` 中的硬件 `if/else` 分支。

```mermaid
sequenceDiagram
    autonumber
    participant Caller as "Kubelet preStop / Controller Recovery"
    participant NM as "NodeManager (StorageDecommissionClient)"
    participant Meta as "Memcache MetaService (:50090)"
    participant Cond as "Motor Router (kv-conductor)"

    Caller->>NM: POST /node-manager/migration/decommission {source_uid}
    NM->>Meta: GET /api/v1/capacity/segment_remaining (0 字节空池 0ms 短路退出)
    NM->>Meta: POST /api/v1/drain_jobs {node_label, cold_evict_ratio, preserve_prefix_affinity: true}
    Note right of NM: 不传 target_node_labels，存储层原子 Cordon + 裁剪冷块 + 亲和选宿
    Meta--)Cond: ZMQ :5557 异步广播 REMOVED / STORED 刷新前缀路由
    loop 周期轮询直至 done
        NM->>Meta: GET /api/v1/drain_jobs/query?drain_id=<uuid>
        Meta-->>NM: {status: "done", successful_keys, cold_dropped_keys}
    end
    NM-->>Caller: 200 OK {state: "decommission_completed"}
```

## **3. 资料变更**

支持可选环境变量 `MMC_COLD_EVICT_RATIO`、`MMC_KV_EVENTS_ENABLE` 及动态硬件策略扩展变量 `MOTOR_EXTRA_HW_PROFILES_JSON`。

## **4. 接口变更**

NodeManager 内部管理接口新增 `POST /node-manager/migration/decommission`。

## **5. 测试结果**

新增并通过 5 项单元测试（`tests/node_manager/core/services/memcache/test_scheme2_storage_decommission.py`）：
- 双线程栅栏模拟 `D1 + D2` 同一时刻并发缩容：验证省略 `target_node_labels` 下双节点原子 Cordon 零互踩、60% 冷块原地释放、40% 热块完整汇入健康节点 `D0`；
- 验证 0 字节空存储池短路跳过、ZMQ `kv_events` 配置注入、`prestop.py` 遇 `503` <0.1s 快退，以及 `HardwareProfileRegistry` 对 A2/A3 的多态装配。

## **6. CheckList**

##### 可以检视下面各项是否完成，以保证PR质量，如若已完成，可以在对应框内打勾（填写x）

- [x] 1. 代码注释完备，遵循代码规范，新增代码无语法习惯问题
- [x] 2. 正确记录维测日志，能够通过日志定位问题，无多余日志打印
- [x] 3. 是否有UT用例看护新增/修改代码
- [x] 4. 若涉及多线程场景，考虑了并发场景，不存在死锁问题
````

---

## 四、`MindIE-Motor` 仓 —— 【PR-2B】A5 增量 PR（`MindIE-Motor-a5-incremental.patch`）

**建议 PR 标题**：
`【Feature】基于 HardwareProfileRegistry 插件化支持 A5 (Ascend950) Device UB 独立 DRAM 池存储自治退役`

**直接复制以下 Markdown 正文至 `MindIE-Motor` 仓 GitCode PR 描述框**：

````markdown
## **1. 合入背景**

基于前置自治退役机制与 `HardwareProfileRegistry` 插件架构，需在不修改 `lifecycle.py` 与 `kv_cache_store.py` 核心逻辑的前提下，插件化接入 A5（`Ascend950` / `Ascend950-Pod16`）本地 Device UB（`device_urma`）独立 DRAM 池部署能力，使 A5 节点在缩容或故障回收时自动委托 Memcache 存储层执行同 UB 超节点优先的自治退役。

## **2. 修改内容**

1. **新增 A5 Device UB 硬件策略插件**（`motor/node_manager/core/services/memcache/profiles/a5_ub_profile.py`）：
   - 声明式注册 `A5_UB_PROFILE`（支持 `Ascend950` / `Ascend950-Pod16`、`device_urma` 协议、`ASCEND_LOCAL_COMM_RES={"version": "1.3"}` 校验、异步故障自愈与 `MMC_DRAIN_API_URL` 自动暴露），自动装配 `StorageDecommissionClient`，**`lifecycle.py` 与 `kv_cache_store.py` 零行改动**。
2. **启动脚本去硬编码与运行时兼容**（`startup/common.sh`、`startup/roles/engine.sh`、`memcache/worker.py`、`backends/vllm/config.py`）：
   - `common.sh` 通过 `hardware_profile --startup-sync` 多态设置 Worker DRAM 配额（`standalone` 为 `0GB`、`inprocess` 为 `16GB`）；加固 `worker.py` `init(0)` 状态码与 32-bit Rank 校验；兼容 vLLM 0.32 `MultiConnector` 子连接器 `engine_id` 透传。

## **3. 资料变更**

A5 节点现支持配置 `local_service_mode = "standalone"` 启用 Device UB 独立 DRAM 池与存储自治退役。

## **4. 接口变更**

无外部接口变更；新增内部硬件插件模块 `motor.node_manager.core.services.memcache.profiles.a5_ub_profile`。

## **5. 测试结果**

新增并通过 `test_scheme2_a5_extensible_profiles.py` 并回归通过 `test_scheme2_storage_decommission.py`（共 7 项单测全部通过）：
- 验证 `Ascend950` 自动挂载 `A5_UB_PROFILE` 并激活 `StorageDecommissionClient`、`node_label` 写入及 `stop()` `TimeoutExpired` 安全兜底；
- 验证未来硬件代际（`A6 / A7 / A8`）通过注册接口与 `MOTOR_EXTRA_HW_PROFILES_JSON` 零 `if/else` 动态接入自治退役链路。

## **6. CheckList**

##### 可以检视下面各项是否完成，以保证PR质量，如若已完成，可以在对应框内打勾（填写x）

- [x] 1. 代码注释完备，遵循代码规范，新增代码无语法习惯问题
- [x] 2. 正确记录维测日志，能够通过日志定位问题，无多余日志打印
- [x] 3. 是否有UT用例看护新增/修改代码
- [x] 4. 若涉及多线程场景，考虑了并发场景，不存在死锁问题
````

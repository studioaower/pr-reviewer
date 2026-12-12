# 01 · 零基础大白话读懂 PR #1622（含现状两张时序图）

> **阅读目标**：不堆术语、不甩长路径。用 5 分钟彻底搞懂：**什么是实例和 Pod？什么是无头节点？池化数据存在哪？什么叫“单副本”和“二次搬家”？以及当前代码的两张时序图到底在干嘛？**

---

## 一、先扫盲 4 个最基础的名词（看懂后面一切的前提）

### 1. 什么是“实例（Instance）” vs “Pod”？（饭店包间 vs 打工人）

在推理集群里，跑大模型有两种常见规模：
- **小模型（单机就能装下）**：**1 个实例 = 1 个 Pod**（1 台机器容器就能跑完一整个推理实例）。
- **超大模型（比如 DeepSeek 671B，1 台机器装不下，要跨 2 台或 4 台机器拼起来跑）**：**1 个实例 = 多个 Pod（比如 4 个 Pod 组队干活）**！

在这 4 个组队干活的 Pod 里，分工是不一样的：

```mermaid
flowchart LR
    User["外部用户请求"] --> P0_0

    subgraph Instance_P0["一个跨机大实例 P0（由 4 个 Pod 组队拼成）"]
        P0_0["主入口 Pod（接待前台）<br/>有对外营业端口，负责接单和统计排队数"]
        P0_1["子 Pod 1（无头节点 Headless）<br/>不对外接单，只在后厨闷头一起算矩阵"]
        P0_2["子 Pod 2（无头节点 Headless）<br/>不对外接单，只在后厨闷头一起算矩阵"]
        P0_3["子 Pod 3（无头节点 Headless）<br/>不对外接单，只在后厨闷头一起算矩阵"]
        P0_0 --> P0_1 & P0_2 & P0_3
    end
```

- **主入口 Pod（Ingress Pod / 前台）**：对外开门迎客，知道当前店里还有多少客人的请求没算完。
- **无头子 Pod（Headless Pod / 后厨打工人）**：“无头”的意思就是**没有对外接待客人的门面（没有对外推理端口和请求统计指标）**，它只听前台指挥一起算题。**但注意：每个后厨打工人的机器上，同样挂着一块独立的池化内存仓库！**

---

### 2. 池化 KV 数据到底存在哪？（不是存在中心服务器，而是分散在每个 Pod 肚子里！）

开启 **MemCache `standalone`（独立进程）池化模式** 后，集群里的数据是这样摆的：

```mermaid
flowchart TB
    Meta["kv-store 中心管家（MetaService :50090）<br/>⚠️ 只存“目录账本”：Key1 在 P0-1，Key2 在 D0-0<br/>同时提供“搬家调度接口” /api/v1/drain_jobs"]

    subgraph PodA["引擎 Pod A"]
        NM_A["NodeManager 节点管家"]
        VLLM_A["vLLM 推理引擎（算题的）"]
        LS_A["LocalService 独立内存仓库<br/>📦 存着 Key1、Key3（主机 DRAM）"]
    end

    subgraph PodB["引擎 Pod B"]
        NM_B["NodeManager 节点管家"]
        VLLM_B["vLLM 推理引擎（算题的）"]
        LS_B["LocalService 独立内存仓库<br/>📦 存着 Key2（主机 DRAM）"]
    end

    Meta -.->|"查账本 / 下令搬家"| LS_A & LS_B
    LS_A ==>|"搬家时直接把数据块传过去"| LS_B
```

1. **为什么叫 `standalone`（独立进程）？** 因为 `vLLM`（算题的）和 `LocalService`（管内存仓库的）是同一个 Pod 里的**两个独立进程**。哪怕 NPU 显卡坏了、`vLLM` 崩了，只要 Pod 容器还没被销毁，`LocalService` 仓库管理员还活着，就能在关机前把货搬走！
2. **为什么要救这些数据？** 用户发来几万字的长文档（前缀），算一次 Prefill 非常慢。存进池子后，下次别人再问同一篇文档就能直接复用。如果某个 Pod 关机重启或缩容被删，它肚子里的仓库直接跟着销毁，这部分缓存就永远丢了。

---

### 3. 什么叫“每份数据只保留一份（单副本）” vs “二次搬家（二次迁移）”？

这是最容易混淆的两个概念，用**搬箱子**打个比方一秒就懂：

- **“每份数据只保留一份（单副本）”—— 指的是池子里不留复印件**：
  - 整个集群所有 Pod 的仓库加起来，**同一箱货（同一个前缀 Key）在全世界只存 1 箱**，不搞一式两份（省内存）。
  - 搬家（`drain_jobs`）也是 **“真搬走，不是复印”**：把箱子从 `Pod A` 搬到 `Pod B` 后，中心账本改成“箱子现在在 `Pod B`”，`Pod A` 原地释放。搬完后全世界依然只有 **1 箱**，不会变成 2 箱。
  - **结论**：当前 PR 在这一点上是没问题的，**确实始终只保留 1 份数据**。

- **“二次搬家（二次迁移）”—— 指的是同一箱货被折腾着搬了两趟家！**

```mermaid
flowchart LR
    C["快拆掉的仓库 D2<br/>📦 有 50 箱货"] -->|"第 1 次搬家<br/>（选错了接盘侠！）"| B["马上也要拆掉/生病的仓库 D1<br/>📦 原有 50 箱 + 刚接了 D2 的 50 箱"]
    B -->|"第 2 次搬家（二次迁移！）<br/>刚落地的 50 箱货又被重新打包搬一遍"| A["真正留下来的健康仓库 D0<br/>📦 最终接盘 100 箱"]
```

  - 看上图：本来仓库 `D2` 和 `D1` 都要拆掉，应该一步到位直接把 `D2` 的货搬进健康的 `D0`（只搬 1 次）。
  - 结果因为**选接盘侠选错了**，`D2` 先把 50 箱货搬进了**马上也要拆掉（或者正在生病即将重启）的 `D1`**；过两秒轮到 `D1` 拆迁时，这 50 箱刚落地的货被迫**又从 `D1` 搬到 `D0`** —— **同一批数据白白占带宽搬了两次，这就叫“二次搬家（二次迁移）”**！更惨的是如果第二次 30 秒没搬完，这批货直接陪葬丢了。

---

## 二、当前 PR #1622 的两套流程与两张现状时序图（完整存盘）

整个代码里其实只有 **5 个角色在互动**：
1. **`Controller`（总指挥）**：管理全集群所有实例。
2. **`快死的源 Pod`（跑着 `NodeManager` + 独立仓库 `LocalService`）**：马上要被重启或删掉的节点。
3. **`健康邻居 Pod`**：其他实例里活得好好的节点，准备帮忙接盘存货。
4. **`MemCache 搬家公司`（`MetaService`）**：收到“源门牌号 -> 目标门牌号列表”后，负责真正搬运内存块。
5. **`K8s 拆迁队`（`prestop.py` 脚本）**：仅在 K8s 删 Pod 时出现，容器销毁前由 K8s 自动执行的小脚本。

> **开机时的准备工作**：每个 Pod 启动时，在 `memcache/lifecycle.py` 里给自己的仓库贴上门牌号（`node_label = 本机 Pod IP`），并在向总指挥注册时（`register_manager.py`）上报自己的唯一身份证号 `POD_UID`（防止旧 Pod 死后新 Pod 复用了同一个 IP 被总指挥误杀）。

---

### 现状时序图 1：故障整实例重配置（总指挥主动推 —— Push 模式，控制面/数据面分层高清版）

> 💡 **双版本完整图集（含开机 A3/A5 守护 + 专业工程版 + 大白话版）**：详见 [09-原基线方案(PR1622+PR1847)高清重构时序图(专业版+大白话双版本).md](09-原基线方案(PR1622+PR1847)高清重构时序图(专业版+大白话双版本).md)。

**触发时机**：某个实例显卡或引擎坏了，快速恢复救不回来，总指挥决定**把这整个实例的所有 Pod 全杀掉重启**（`strategy/reconfiguration.py`）。杀之前给全实例一共 **30 秒** 抢救 KV 数据。

```mermaid
sequenceDiagram
    autonumber
    participant C as "Controller总指挥"
    participant SNM as "快死源Pod管家 (NodeManager)"
    participant SLS as "快死源Pod仓库 (LocalService)"
    participant DNM as "健康邻居管家 (NodeManager)"
    participant DLS as "健康邻居仓库 (LocalService)"
    participant M as "MemCache搬家公司 (MetaService)"

    rect rgb(255, 240, 240)
        Note over C: 第一阶段：摘流隔离，开启全实例共享 30 秒倒计时
        C->>C: 摘流隔离 separate_instance：踢出接单池，不再派新活 [recovery_service.py]
    end

    rect rgb(235, 245, 255)
        Note over C,M: 第二阶段：两边打电话查户口，挑出能接盘的健康邻居
        C->>SNM: 查源户口 GET /node-manager/migration/inventory
        SNM->>M: GET /api/v1/capacity/segment_remaining 核实自家内存段在线
        M-->>SNM: 在线（返回内存段容量快照）
        SNM-->>C: 返回源 UID + 池子地址 + 门牌号 IP + 存储工号 rank
        C->>DNM: 挨个串行问健康邻居 GET /node-manager/migration/inventory
        DNM-->>C: 返回邻居 UID + 池子地址 + 门牌号 IP + 存储工号 rank
        C->>C: 核对同池子且 rank 不冲突，生成接盘名单 target_node_labels
    end

    rect rgb(235, 252, 242)
        Note over C,M: 第三阶段：下令下单 + 底层高速总线直传 KV 块 + 双跳查快递
        C->>SNM: 下令搬家 POST /node-manager/migration/trigger（带上接盘邻居门牌号）
        SNM->>SNM: 本地 /tmp 写 operation.json 防重账本（绑定 PID + rank）
        SNM->>M: POST /api/v1/drain_jobs 正式下异步搬家单
        M-->>SNM: 冻结源新写入，返回快递单号 drain_id (UUID)
        SNM-->>C: 把快递单号 drain_id 交回总指挥

        par 数据面：两个内存仓库直接通过高速总线搬箱子
            M->>SLS: 指挥源仓库读取并发送 KV 数据块
            SLS->>DLS: 经 A3 SDMA / A5 UB URMA / RDMA 直接传进健康邻居内存
            M->>M: 中心目录账本原子改指健康邻居，释放源仓库内存块
        and 控制面：总指挥每 0.2 秒隔着源管家双跳查一次快递
            loop 每 0.2 秒查一次，全实例共享 30 秒倒计时
                C->>SNM: GET /node-manager/migration/status?drain_id=xxx
                SNM->>M: GET /api/v1/drain_jobs/query?drain_id=xxx
                M-->>SNM: 返回状态（running / done）及成功/跳过/失败 Key 数
                SNM-->>C: 转发当前搬家状态
            end
        end
    end

    rect rgb(248, 244, 255)
        Note over C,SNM: 第四阶段：超时异步取消兜底 + 核对 UID 安全拔电源
        C->>SNM: 安全杀进程 POST /node-manager/migration/stop（核对旧 UID 无误后杀引擎与仓库重启）
    end
```

#### 📖 对照图 1 箭头编号 `[1 ~ 21]` 逐条 1:1 大白话讲解

- **箭头 `1`（先挂歇业牌，断掉新客源）**：`Controller总指挥` 发现这个实例故障救不活了（`reconfiguration.py`），调 `recovery_service.py` 里的 `separate_instance` 先把这家店从调度名单里摘掉，不再派新请求进来（注：这条路**不等**店里正在算的旧请求算完，马上开始抢救缓存，全实例所有 Pod 共享 **30 秒** 总倒计时）。
- **箭头 `2 ~ 5`（总指挥核实“快死的源 Pod”仓库还活着吗）**：总指挥调源管家的 `GET /node-manager/migration/inventory`（箭头 `2`）。源管家看一眼本地 `LocalService` 子进程活着，顺手去问 `MemCache搬家公司`（箭头 `3 ~ 4` `/api/v1/capacity/segment_remaining`）确认内存段真的在线，然后把 `身份证号 UID + 池子地址 + 门牌号 IP + 存储工号 rank` 回报给总指挥（箭头 `5`）。
- **箭头 `6 ~ 8`（总指挥挨个打电话问“健康邻居”谁能接盘）**：总指挥找出其他还活着的同配置实例，**一个一个串行打电话**问它们的 `/inventory`（箭头 `6 ~ 7`），核对必须同池子且 `rank` 不冲突，把合格邻居收进 `target_node_labels` 名单（箭头 `8`）。
- **箭头 `9 ~ 13`（总指挥命令源管家去找搬家公司下单）**：总指挥调源管家 `POST /trigger`（箭头 `9`），源管家先写 `/tmp/.../operation.json` 防重小账本（箭头 `10`），再向 `MetaService` 调 `POST /api/v1/drain_jobs` 下单并冻结源仓库新写入，拿到快递单号 `drain_id` 回传给总指挥（箭头 `11 ~ 13`）。
- **箭头 `14 ~ 20`（底层高速网线真搬箱子 + 上面每 0.2 秒双跳查进度）**：底层源仓库与健康邻居仓库直接通过 SDMA / UB URMA / RDMA 搬运 KV 块并更新中心目录账本（箭头 `14 ~ 16`）；与此同时总指挥每隔 0.2 秒通过源管家转问一次快递进度（箭头 `17 ~ 20`）。若 30 秒到点未搬完则后台线程异步发 `/cancel`。
- **箭头 `21`（验明正身，拔电源重启）**：总指挥调源管家 `POST /stop` 并带上旧 `POD_UID`，核对不是刚投胎的新容器后，杀掉引擎和仓库进程交由 K8s 重启。

---

### 现状时序图 2：K8s 主动缩容（拆迁队上门后节点反向拉 —— Pull 模式，分层高清版）

**触发时机**：业务低峰期缩减实例（比如从 `1P + 2D` 缩成 `1P + 1D`），K8s 开始删掉多余的 Pod。
**为什么原方案搞出了第二套流程？** 因为 K8s 删 Pod 时直接运行容器里的 `prestop.py`，**总指挥 `Controller` 事先不知道哪个 Pod 要被删了**，所以变成了源管家反向找总指挥求救：

```mermaid
sequenceDiagram
    autonumber
    participant K as "K8s拆迁钩子 (prestop.py)"
    participant SNM as "被拆源Pod管家 (NodeManager)"
    participant V as "本机推理引擎 (vLLM :8000)"
    participant C as "Controller总指挥"
    participant DNM as "幸存邻居管家 (NodeManager)"
    participant M as "MemCache搬家公司 (MetaService)"
    participant DLS as "幸存邻居仓库 (LocalService)"

    rect rgb(255, 246, 235)
        Note over K,V: 第一阶段：挂免战牌，等手头客人的菜做完（容器宽限期延长至 60 秒）
        K->>SNM: 挂免战牌 POST /node-manager/pause 停止接新请求
        loop 每 3 秒查一次本地引擎指标（最多等 15 秒）
            K->>V: GET /metrics 检查 running + waiting 请求数是否归零
        end
    end

    rect rgb(235, 245, 255)
        Note over K,DNM: 第二阶段：卡住大门委托管家，源管家反向找总指挥求救算幸存者
        K->>SNM: POST /node-manager/migration/prepare-exit（限时 30 秒，阻塞等回话）
        alt 本地 /tmp 已有重配置留下的有效快递单号
            SNM->>SNM: 直接复用已有快递单号 drain_id（绝不重复下单）
        else 首次触发缩容搬家
            SNM->>C: 反向求救 POST /controller/migration/exit-targets（我要被拆了，能搬给谁？）
            C->>C: 查 K8s Pod 删除戳与负载表，算出本次保留不拆的幸存实例 [scale_in_migration.py]
            C->>DNM: 挨个问幸存邻居 GET /node-manager/migration/inventory
            DNM-->>C: 在线，同池子可接盘！
            C-->>SNM: 返回安全接盘邻居名单 targets
        end
    end

    rect rgb(235, 252, 242)
        Note over SNM,DLS: 第三阶段：源管家自己下单、自己直连查快递（不经过总指挥）
        SNM->>SNM: 写本地 /tmp/operation.json 防重账本
        SNM->>M: 源管家直连下单 POST /api/v1/drain_jobs
        M-->>SNM: 返回快递单号 drain_id
        loop 源管家每 0.2 秒直连查快递，独享 30 秒倒计时
            SNM->>M: GET /api/v1/drain_jobs/query?drain_id=xxx
            M->>DLS: 后台把源仓库 KV 数据块直接搬进幸存邻居仓库
            M-->>SNM: 搬家完成 done！
        end
        SNM-->>K: 回复拆迁钩子：仓库已搬空（200 OK）
    end

    rect rgb(248, 244, 255)
        Note over K,SNM: 第四阶段：prestop.py 退出，K8s 发送 SIGTERM 销毁容器
        K->>SNM: prestop.py 退出，Kubelet 安全回收容器
    end
```

#### 📖 对照图 2 箭头编号 `[1 ~ 17]` 逐条 1:1 大白话讲解

- **箭头 `1 ~ 2`（先挂免战牌，把店里客人的菜做完）**：`prestop.py` 先调本地管家 `POST /pause` 拒接新客（箭头 `1`），再每 3 秒查一次本地 vLLM/SGLang 指标等在途请求算完（箭头 `2`，最多等 15 秒）。
- **箭头 `3 ~ 4`（拆迁钩子卡住大门，防重检查）**：`prestop.py` 调本地管家 `POST /prepare-exit` 阻塞等待（箭头 `3`）；若本地 `/tmp` 已有刚才重配置留下的单号则直接复用（箭头 `4`）。
- **箭头 `5 ~ 9`（源管家反向打电话向总指挥求救）**：源管家调总指挥 `POST /exit-targets`（箭头 `5`），总指挥去查 K8s 算哪些实例本次保留不拆（箭头 `6`），挨个核实幸存邻居在线后把 `targets` 名单回传给源管家（箭头 `7 ~ 9`）。
- **箭头 `10 ~ 16`（源管家自己记账下单、直连盯快递）**：源管家写好防重账本（箭头 `10`），直接向 `MetaService` 下单拿到 `drain_id`（箭头 `11 ~ 12`），每 0.2 秒直连查进度直至底层把 KV 数据搬进幸存邻居仓库（箭头 `13 ~ 15`），随即向门口的 `prestop.py` 报平安（箭头 `16`）。
- **箭头 `17`（功成身退，安全拆房）**：`prestop.py` 退出，K8s 发 `SIGTERM` 销毁容器。

---

## 三、核心模块职责速查表（查代码时按图索骥）

| 角色抽屉 | 对应的代码文件路径 | 一句话说清它干啥 |
| :--- | :--- | :--- |
| **开机贴门牌 & 报身份证** | `motor/node_manager/core/services/memcache/lifecycle.py`<br/>`motor/node_manager/core/services/memcache/worker.py`<br/>`motor/node_manager/core/register_manager.py` | 给独立仓库写 `node_label=PodIP`、记录 `PID+rank`，向总指挥注册时上报 `POD_UID`。 |
| **总指挥（图 1 推 & 图 2 算幸存者）** | `motor/controller/fault_tolerance/strategy/reconfiguration.py`<br/>`motor/controller/fault_tolerance/kv_migration_service.py`<br/>`motor/controller/fault_tolerance/scale_in_migration.py`<br/>`motor/controller/api_server/controller_api.py` | 图 1 杀实例前发起搬家；图 2 接 `/exit-targets` 电话查 K8s 算哪些邻居不拆迁。 |
| **源节点管家（接电话 & 下单）** | `motor/node_manager/api_server/migration_api.py`<br/>`motor/node_manager/core/services/memcache/migration.py`<br/>`motor/common/utils/kv_migration.py` | 暴露 `/inventory`、`/trigger`、`/prepare-exit` 接口，写本地 `/tmp` 防重账本，向 MemCache 下单并每 0.2s 查进度。 |
| **K8s 拆迁钩子 & 部署开关** | `examples/deployer/prestop/prestop.py`<br/>`examples/deployer/lib/generator/k8s_utils.py`<br/>`examples/deployer/lib/generator/kv_cache_store.py` | 删容器前先摘流等请求算完再触发搬家；部署时注入环境变量并把容器退出宽限期延长到 `30 + 搬家秒数`。 |

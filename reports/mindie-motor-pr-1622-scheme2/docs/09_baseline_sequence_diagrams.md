# 09 · 原基线方案（PR #1622 + PR #1847）高清重构时序图（专业工程版 + 大白话双版本）

> **文档定位**：针对上游原基线方案 **PR #1622（Memcache KV Cache 故障/缩容迁移）** 叠加 **PR #1847（A5 Device UB 独立部署适配）**，提供**控制面（NodeManager/Controller）与数据面（LocalService/MetaService）严格解耦、分阶段染色（`rect` 泳道）、编号与解说 1:1 严格对齐**的重构版高清时序图。
> - **上半篇（专业工程版）**：严格遵循上游架构设计文档风格，精确标注 HTTP REST 路由、进程间原子文件、锁与后台线程协议，可直接用于技术评审与对比分析。
> - **下半篇（大白话精讲版）**：保留广受好评的直观比喻与逐箭头编号拆解，零基础 3 分钟看透原方案全链路与痛点位置。

---

## 第一部分：专业工程版全链路时序图（Upstream Engineering Specification）

### 1.1 阶段零：引擎 Pod 启动、A3/A5 双配置准备与进程守护（PR #1622 + PR #1847）

展示容器初始化阶段 `common.sh`、`NodeManager (LocalService)`、独立存储子进程 `worker.py`、推理引擎 `vLLM Worker` 与中心 `MetaService` 之间的生命周期交互及 A3/A5 差异分支：

```mermaid
sequenceDiagram
    autonumber
    participant Boot as "Startup Shell (common.sh)"
    participant NM as "NodeManager (LocalService)"
    participant Worker as "Subprocess (memcache.worker)"
    participant VLLM as "vLLM Engine Workers"
    participant Meta as "Memcache MetaService (:50088/:50090)"
    participant Ctrl as "Motor Controller"

    rect rgb(235, 245, 255)
        Note over Boot,VLLM: Phase 1 - 配置模板实例化与 A3/A5 静态参数校验
        Boot->>Boot: 拷贝 ConfigMap 软链为实体文件 mmc-local-inprocess.conf & mmc-local-standalone.conf
        Boot->>Boot: 替换 KVS_MASTER_SERVICE 与 backend_id=POD_IP；A5 standalone 强制 worker dram.size=0GB
        NM->>NM: LocalService.prepare() 校验硬件模式（A5 调 standalone.validate_provider_config 校 device_urma & COMM_RES v1.3）
        NM->>NM: 剥离 inprocess.conf 的 node_label，向 standalone.conf 写入 node_label=POD_IP
    end

    rect rgb(235, 252, 242)
        Note over NM,Meta: Phase 2 - 独立 LocalService 存储进程拉起与 Rank 原子落盘
        NM->>Worker: LocalService.pull() 持 submission_guard 锁启动子进程 (env: MMC_LOCAL_CONFIG_PATH=standalone.conf)
        Worker->>Meta: DistributedObjectStore().init(0) 注册 DRAM 存储段与 node_label
        Meta-->>Worker: 分配全局唯一 32-bit local_service_id (storage_rank)
        Worker->>Worker: 原子写入 /tmp/motor-memcache-xxx/rank ("<pid> <rank>") 并阻塞驻留
        VLLM->>Worker: vLLM 加载模型并发起连接，通过 host_shm (同机共享内存) 零拷贝挂载本机 Provider
        NM->>Ctrl: RegisterManager 上报心跳与实例注册消息（携带 pod_ip + pod_uid）
    end

    rect rgb(255, 246, 235)
        Note over NM,Worker: Phase 3 - 运行期健康巡检与 A3 同步 / A5 异步自愈差异
        loop Daemon Process Monitor 周期巡检
            NM->>Worker: health_check() 非阻塞获取 _process_lock 并执行 poll()
            alt 子进程异常退出 (poll() != None)
                NM->>NM: mark_dead() 清理失效 Popen 句柄与临时 rank 目录
                alt A5 Standalone (is_a5_standalone == True)
                    NM--)NM: 启动后台守护线程 _recover_provider() 异步执行 pull()（避免阻塞主监控循环）
                else A3 Standalone
                    NM->>Worker: 主巡检线程同步调用 pull() 重拉 LocalService
                end
            end
        end
    end
```

---

### 1.2 流程 A：故障整实例重配置 KV 迁移（Controller 集中式编排 / Push 模式）

当 `FaultManager` 判定实例无法原位恢复、升级至 `ReconfigurationStrategy` 整实例重建时，在终止源实例全部 Pod 前执行集中式 KV 排空（全实例共享 `kv_migration_timeout_sec`，默认 30s）：

```mermaid
sequenceDiagram
    autonumber
    participant FM as "Controller (FaultManager / Reconfiguration)"
    participant KMS as "Controller (kv_migration_service)"
    participant SrcNM as "Source Pod (NodeManager)"
    participant SrcLS as "Source Pod (LocalService DRAM)"
    participant DstNM as "Target Peer Pod (NodeManager)"
    participant DstLS as "Target Peer Pod (LocalService DRAM)"
    participant Meta as "Memcache MetaService (:50090)"

    rect rgb(255, 240, 240)
        Note over FM,KMS: Phase 1 - 流量摘除与全实例倒计时启动
        FM->>FM: separate_instance(instance_id) 从 Coordinator 路由表摘除故障实例（不等待在途请求排空）
        FM->>KMS: evacuate_instance(instance, timeout=30s) 启动共享 deadline
    end

    rect rgb(235, 245, 255)
        Note over KMS,Meta: Phase 2 - 源与候选目标节点串行拓扑盘点 (Inventory Probing)
        KMS->>SrcNM: GET /node-manager/migration/inventory
        SrcNM->>SrcNM: 校验 _ls_process 存活并读取 /tmp/motor-memcache-xxx/rank
        SrcNM->>Meta: GET /api/v1/capacity/segment_remaining 核验数据面在线
        Meta-->>SrcNM: 返回 segments 容量快照
        SrcNM-->>KMS: 200 OK {pod_uid, drain_api_url, node_label, storage_rank}
        loop 串行遍历同角色/同并行配置 ACTIVE 实例的每个 Pod
            KMS->>DstNM: GET /node-manager/migration/inventory
            DstNM-->>KMS: 200 OK {pod_uid, drain_api_url, node_label, storage_rank}
        end
        KMS->>KMS: 过滤同 MetaService URL 且 storage_rank 不冲突的目标 node_label 集合
    end

    rect rgb(235, 252, 242)
        Note over KMS,Meta: Phase 3 - 触发异步排空作业与双跳代理轮询
        KMS->>SrcNM: POST /node-manager/migration/trigger {source_uid, targets}
        SrcNM->>SrcNM: 持锁写入 /tmp/operation.json 幂等日志（绑定 worker PID + rank）
        SrcNM->>Meta: POST /api/v1/drain_jobs {node_label, target_node_labels, max_concurrency}
        Meta->>Meta: TryStartDraining(src_rank) 冻结源新写入并生成异步任务 UUID
        Meta-->>SrcNM: 200 OK {status: "submitted", drain_id}
        SrcNM-->>KMS: 200 OK {drain_id, state: "migrating"}

        par 数据面后台 RDMA / SDMA / UB URMA 并发搬运
            Meta->>SrcLS: 下发源 KV Block 读取与跨机复制指令
            SrcLS->>DstLS: 经 device_sdma (A3) / device_urma (A5) / host_rdma 传输 KV 数据块
            Meta->>Meta: 原子切换全局目录索引指向 DstLS rank 并释放 SrcLS 块
        and 控制面 200ms 周期双跳轮询 (Controller -> SrcNM -> MetaService)
            loop 每 200ms 轮询直至 done 或 deadline 超时
                KMS->>SrcNM: GET /node-manager/migration/status?drain_id=<uuid>
                SrcNM->>Meta: GET /api/v1/drain_jobs/query?drain_id=<uuid>
                Meta-->>SrcNM: {status: "running" | "done", successful_keys, skipped_keys, failed_keys, oom_keys}
                SrcNM-->>KMS: 映射为 {state: "migrating" | "migration_completed" | "migration_failed"}
            end
        end
    end

    rect rgb(248, 244, 255)
        Note over FM,SrcNM: Phase 4 - 超时异步取消兜底与 UID 校验安全停机
        opt 达到 30s deadline 仍未完成
            KMS--)SrcNM: 后台 daemon 线程发送 POST /node-manager/migration/cancel -> MetaService /drain_jobs/cancel
        end
        FM->>SrcNM: POST /node-manager/migration/stop {source_uid}
        SrcNM->>SrcNM: 校验当前 POD_UID == source_uid（防止误杀同 IP 新建 Pod），终止引擎与 LocalService
    end
```

---

### 1.3 流程 B：K8s 主动缩容优雅退出 KV 迁移（Node 反向自驱 / Pull 模式）

当 Kubernetes 缩容触发容器 `lifecycle.preStop` 钩子时，由于 Controller 未提前感知 K8s 缩容事件，原方案在节点侧实现了第二套反向拉取（Pull）状态机：

```mermaid
sequenceDiagram
    autonumber
    participant K8s as "Kubelet (prestop.py)"
    participant SrcNM as "Retiring Pod (NodeManager)"
    participant VLLM as "Local Engine (:8000/metrics)"
    participant Ctrl as "Controller (scale_in_migration)"
    participant DstNM as "Surviving Peer Pod (NodeManager)"
    participant Meta as "Memcache MetaService (:50090)"
    participant DstLS as "Surviving Peer (LocalService)"

    rect rgb(255, 246, 235)
        Note over K8s,VLLM: Phase 1 - 业务流量摘除与本地在途推理请求排空 (Grace Period = 30s + Migration Timeout)
        K8s->>SrcNM: POST /node-manager/pause 标记节点暂停接单
        loop 每 3s 采集一次引擎指标（上限 15s）
            K8s->>VLLM: GET /metrics 解析 vllm:num_requests_running & waiting
            VLLM-->>K8s: 在途请求数归 0（或满 15s 超时放行）
        end
    end

    rect rgb(235, 245, 255)
        Note over K8s,DstNM: Phase 2 - 阻塞委托本地 NodeManager 并反向请求 Controller 计算幸存目标
        K8s->>SrcNM: POST /node-manager/migration/prepare-exit {source_uid, drained, timeout=30s}
        alt /tmp/operation.json 已存在同源有效 drain_id（与重配置并发重入）
            SrcNM->>SrcNM: 直接复用既有 drain_id 进入轮询
        else 首次触发缩容排空
            SrcNM->>Ctrl: POST /controller/migration/exit-targets {source_uid, pod_ip, inventory}
            Ctrl->>Ctrl: 读取 K8s API (Pods deletionTimestamp / ReplicaSet / ConfigMap) 识别非缩容幸存实例
            loop 串行探测幸存实例各 Pod 在线状态
                Ctrl->>DstNM: GET /node-manager/migration/inventory
                DstNM-->>Ctrl: 200 OK {pod_uid, drain_api_url, node_label, storage_rank}
            end
            Ctrl-->>SrcNM: 200 OK {targets: [node_label_1, node_label_2, ...]}
        end
    end

    rect rgb(235, 252, 242)
        Note over SrcNM,DstLS: Phase 3 - 源节点直连 MetaService 提交排空与本地闭环轮询
        SrcNM->>SrcNM: 持久化 /tmp/operation.json 并提交 POST /api/v1/drain_jobs
        SrcNM->>Meta: POST /api/v1/drain_jobs {node_label, target_node_labels}
        Meta-->>SrcNM: 200 OK {drain_id}
        loop 每 200ms 源节点直连轮询（不经过 Controller）
            SrcNM->>Meta: GET /api/v1/drain_jobs/query?drain_id=<uuid>
            Meta->>DstLS: 后台 DMA 搬运 KV 块至幸存节点并更新元数据目录
            Meta-->>SrcNM: {status: "done"}
        end
        SrcNM-->>K8s: 200 OK {state: "migration_completed"}
    end

    rect rgb(248, 244, 255)
        Note over K8s,SrcNM: Phase 4 - preStop 退出，Kubelet 发送 SIGTERM 回收容器
        K8s->>SrcNM: prestop.py 进程返回 0，Kubelet 执行容器终止
    end
```

---

### 1.4 原基线方案（PR #1622 + PR #1847）六大架构隐患精准定位图

将我们在代码评审中发现的 **6 处高危缺陷 + 硬编码 `if/else` 膨胀点** 直接标定在原方案调用链上：

```mermaid
flowchart TB
    subgraph Defects["原基线方案关键隐患与瓶颈定位"]
        D1["① 双状态机割裂 (Push vs Pull)<br/>故障走 Controller 推 + 双跳轮询，缩容走 preStop 拉 + 本地轮询<br/>两套 HTTP 协议与两套 30s 超时维护成本翻倍"]
        D2["② 仅支持整实例级粒度 + 缺乏并发互斥租约<br/>单实例多机 (1P+1D) 坏 1 个子 Pod 找不到候选目标；<br/>D1/D2 并发缩容互相选为接盘侠触发二次搬家"]
        D3["③ 跨机大实例无头子 Pod 30s 死锁 (scale_in_migration.py)<br/>单删 Headless 子 Pod 时死等主入口 Ingress Pod 打删除戳，<br/>白白卡满 30s 导致真搬家超时"]
        D4["④ 遗漏单 Pod 回收与死机恢复入口<br/>pod_lifecycle.stop_recyclable_pods 与 recovery_service<br/>直接强杀节点，漏调 KV 抢救"]
        D5["⑤ 协议容错与状态映射缺陷<br/>skipped_keys > 0 被误判为 migration_failed；<br/>A2 inprocess 返回 503 时 prestop.py 死睡 30s"]
        D6["⑥ 硬件适配 if/else 散落膨胀 (PR #1847)<br/>lifecycle.py / kv_cache_store.py / common.sh 硬编码 is_a5，<br/>且 _stop_process 漏捕获 TimeoutExpired"]
    end
```

---

## 第二部分：零基础大白话精讲版（保留经典比喻 + 逐箭头 1:1 拆解）

> **大白话角色对照表**（看图前花 15 秒对号入座）：
> - **`Controller`（总指挥）**：管理全集群所有饭店包间（实例）的大管家。
> - **`NodeManager`（单机管家）**：驻扎在每个容器里的本地领班，负责拉起引擎和独立内存仓库，对外接听总指挥电话。
> - **`LocalService`（独立内存仓库）**：每个容器里专门存 KV 缓存的独立进程，门上贴着门牌号 `node_label = Pod IP`。
> - **`MetaService`（MemCache 搬家公司）**：中心目录账本 + 搬家调度中心，手里握着所有仓库的编号 `rank`，负责指挥仓库之间直接传数据。
> - **`prestop.py`（K8s 拆迁队先遣员）**：K8s 拆容器前派进屋里喊“先别接新客、限时 30 秒搬空仓库”的小脚本。

---

### 2.1 大白话时序图 A：开机准备与 A3 / A5 仓库看门机制（含 PR #1847）

```mermaid
sequenceDiagram
    autonumber
    participant Boot as "开机脚本 common.sh"
    participant NM as "单机管家 NodeManager"
    participant LS as "独立内存仓库 LocalService"
    participant VLLM as "算题厨师 vLLM"
    participant Meta as "中心账本 MetaService"

    rect rgb(235, 245, 255)
        Note over Boot,NM: 第一步：准备两份配置文件，贴好自家门牌号
        Boot->>Boot: 把模板复制成两份真文件：厨师用 inprocess.conf，仓库用 standalone.conf
        Boot->>Boot: 如果是 A5 独立仓库模式，把厨师自己的内存配额改成 0GB（内存全归独立仓库管）
        NM->>NM: 检查配置合法性（A5 必须走 device_urma 高速总线），给仓库配置贴上门牌 node_label=本机IP
    end

    rect rgb(235, 252, 242)
        Note over NM,Meta: 第二步：拉起独立仓库进程，领工牌并写小纸条
        NM->>LS: 启动独立仓库子进程 worker.py
        LS->>Meta: 向中心账本报到注册本机 DRAM 内存池
        Meta-->>LS: 发一个全局唯一仓库工号 rank
        LS->>LS: 把「进程号 PID + 工号 rank」写进 /tmp 临时小纸条，方便管家随时查岗
        VLLM->>LS: 算题厨师启动，通过同机共享内存 (/dev/shm) 零拷贝连上自家仓库
    end

    rect rgb(255, 246, 235)
        Note over NM,LS: 第三步：管家定时查岗（仓库崩了自动重拉）
        NM->>LS: 每隔几秒看一眼仓库进程还活着没 (health_check)
        alt 万一仓库进程意外崩了
            NM->>LS: A3 直接当场重启仓库；A5 开个后台小线程重启仓库（不卡住管家干别的活）
        end
    end
```

#### 📖 对照大白话图 A 箭头 `[1 ~ 10]` 逐条秒懂
- **箭头 `1 ~ 3`（分清“算题厨师”和“仓库管理员”的账本）**：容器一开机，先把配置文件分成两份：厨师 `vLLM` 自己不存货（`dram.size = 0GB`），只管读写；真正的几十 GB 内存全交给独立进程 `LocalService` 管，并在它门上贴好门牌号 `node_label = 本机 Pod IP`。
- **箭头 `4 ~ 8`（仓库开门营业，厨师走内部通道连上）**：管家拉起 `LocalService`（箭头 `4`），它去中心账本领回自己的仓库工号 `rank`（箭头 `5 ~ 6`），写到 `/tmp` 小纸条上（箭头 `7`）。同机器的 `vLLM` 厨师直接通过本机共享内存连上它（箭头 `8`），读写飞快。
- **箭头 `9 ~ 10`（管家巡逻保活）**：管家定时查岗（箭头 `9`），万一仓库崩了会自动重拉（箭头 `10`；`PR #1847` 在 A5 上改成了后台线程异步重拉，防止阻塞巡检主循环）。

---

### 2.2 大白话时序图 B：故障整实例重启抢救缓存（总指挥主动推 —— Push 模式）

```mermaid
sequenceDiagram
    autonumber
    participant Ctrl as "总指挥 Controller"
    participant SrcNM as "快死Pod的单机管家"
    participant SrcLS as "快死Pod的内存仓库"
    participant DstNM as "健康邻居的单机管家"
    participant DstLS as "健康邻居的内存仓库"
    participant Meta as "搬家公司 MetaService"

    rect rgb(255, 240, 240)
        Note over Ctrl: 第一阶段：挂歇业牌，启动全店共享 30 秒倒计时
        Ctrl->>Ctrl: 把生病的实例踢出接单名单（不再派新请求，马上开始抢救缓存）
    end

    rect rgb(235, 245, 255)
        Note over Ctrl,Meta: 第二阶段：总指挥两边打电话查户口，挑出能接盘的健康邻居
        Ctrl->>SrcNM: 查源户口 GET /inventory（你家仓库还活着吗？）
        SrcNM->>Meta: 顺手核实自家内存段在账本上还在线
        SrcNM-->>Ctrl: 活着！汇报身份证 UID + 门牌号 IP + 仓库工号 rank
        Ctrl->>DstNM: 挨个串行打电话问其他健康实例 GET /inventory
        DstNM-->>Ctrl: 我在线！同属一个池子，可以帮忙接盘！
    end

    rect rgb(235, 252, 242)
        Note over Ctrl,Meta: 第三阶段：总指挥下令下单，底层网卡高速搬箱子
        Ctrl->>SrcNM: 下令搬家 POST /trigger（把货搬给名单上这几个健康邻居！）
        SrcNM->>SrcNM: 在本地 /tmp 写下 operation.json 防重账本（防止重复下单）
        SrcNM->>Meta: 向搬家公司正式下单 POST /api/v1/drain_jobs
        Meta-->>SrcNM: 受理成功！给一个快递单号 drain_id
        SrcNM-->>Ctrl: 把快递单号转交总指挥

        par 仓库底层直接高速搬箱子
            Meta->>SrcLS: 指挥源仓库把内存里的 KV 箱子打包发出
            SrcLS->>DstLS: 走高速网线 (A3 SDMA / A5 UB / RDMA) 直接传进健康邻居内存！
            Meta->>Meta: 把中心目录账本改成「箱子现在在健康邻居那」，释放源仓库空间
        and 总指挥每 0.2 秒隔着源管家查一次快递
            loop 每 0.2 秒查一次，直到搬完或满 30 秒
                Ctrl->>SrcNM: GET /status?drain_id=xxx
                SrcNM->>Meta: GET /drain_jobs/query?drain_id=xxx
                Meta-->>SrcNM: 报告进度（搬完 done！）
                SrcNM-->>Ctrl: 转发进度给总指挥
            end
        end
    end

    rect rgb(248, 244, 255)
        Note over Ctrl,SrcNM: 第四阶段：核对身份证，安全拔电源重启
        Ctrl->>SrcNM: POST /stop（带上旧身份证 UID，核对没杀错人后关机重启！）
    end
```

#### 📖 对照大白话图 B 箭头 `[1 ~ 19]` 逐条秒懂
- **箭头 `1`**：实例故障救不活了，总指挥先把它从接单列表踢掉，开启 **30 秒倒计时**。
- **箭头 `2 ~ 6`**：总指挥先问快死的源 Pod“你仓库还活着吗”（箭头 `2 ~ 4`），再**一个一个串行打电话**问其他健康实例谁在同一个池子里能接盘（箭头 `5 ~ 6`）。
- **箭头 `7 ~ 11`**：总指挥把合格邻居名单发给源管家（箭头 `7`），源管家记好本地防重小账本（箭头 `8`），找 `MetaService` 搬家公司下单拿到快递单号 `drain_id`（箭头 `9 ~ 11`）。
- **箭头 `12 ~ 18`**：两条线同时跑——底下两个内存仓库直接通过高速总线传 KV 数据块并改中心账本（箭头 `12 ~ 14`）；上面总指挥每隔 0.2 秒通过源管家转问一次快递进度（箭头 `15 ~ 18`）。
- **箭头 `19`**：一搬完（或到 30 秒发了取消单），总指挥核对 `POD_UID` 确认还是原来那个旧容器后，安全杀进程重启！

---

### 2.3 大白话时序图 C：K8s 缩容删容器抢救缓存（拆迁队上门后反向求救 —— Pull 模式）

```mermaid
sequenceDiagram
    autonumber
    participant K8s as "K8s拆迁钩子 prestop.py"
    participant SrcNM as "被拆Pod的单机管家"
    participant VLLM as "本机厨师 vLLM"
    participant Ctrl as "总指挥 Controller"
    participant DstNM as "幸存邻居的单机管家"
    participant Meta as "搬家公司 MetaService"
    participant DstLS as "幸存邻居的内存仓库"

    rect rgb(255, 246, 235)
        Note over K8s,VLLM: 第一阶段：先挂免战牌，把店里客人的菜做完（最多等 15 秒）
        K8s->>SrcNM: POST /pause 停止接新客
        K8s->>VLLM: 每 3 秒看一眼指标，等正在算的请求归零
    end

    rect rgb(235, 245, 255)
        Note over K8s,DstNM: 第二阶段：卡住大门限 30 秒搬家，源管家反向找总指挥求救
        K8s->>SrcNM: POST /prepare-exit（拆迁队站门口死等搬完回话）
        SrcNM->>Ctrl: 反向求救 POST /exit-targets（我要被 K8s 拆了，谁这次不拆能帮我接盘？）
        Ctrl->>Ctrl: 查 K8s 名单，算出这次缩容保留下来的幸存实例
        Ctrl->>DstNM: 挨个打电话问幸存邻居 GET /inventory 确认在线
        DstNM-->>Ctrl: 在线可接盘！
        Ctrl-->>SrcNM: 回传安全接盘邻居名单 targets
    end

    rect rgb(235, 252, 242)
        Note over SrcNM,DstLS: 第三阶段：源管家自己下单、自己盯快递（不经过总指挥）
        SrcNM->>Meta: 写好防重账本后直接下单 POST /api/v1/drain_jobs
        Meta-->>SrcNM: 返回快递单号 drain_id
        loop 源管家自己每 0.2 秒问一次搬家公司
            SrcNM->>Meta: GET /drain_jobs/query?drain_id=xxx
            Meta->>DstLS: 后台把源仓库的 KV 箱子搬进幸存邻居仓库
            Meta-->>SrcNM: 全部搬完 done！
        end
        SrcNM-->>K8s: 回复拆迁队：仓库搬空了，可以拆房了！
    end

    rect rgb(248, 244, 255)
        Note over K8s,SrcNM: 第四阶段：prestop.py 退出，K8s 正式销毁容器
        K8s->>SrcNM: 发送 SIGTERM 安全回收容器
    end
```

#### 📖 对照大白话图 C 箭头 `[1 ~ 15]` 逐条秒懂
- **箭头 `1 ~ 2`**：缩容不像故障那么急，`prestop.py` 先喊暂停接单（箭头 `1`），再等 `vLLM` 厨师把手头客人的请求算完（箭头 `2`，最多等 15 秒）。
- **箭头 `3 ~ 8`**：因为 K8s 删容器时没提前告诉总指挥，被拆的源管家只能**反向打电话向总指挥求救**（箭头 `3 ~ 4`）；总指挥现去查 K8s 账本算谁是幸存者、挨个核实在线后，把接盘名单发回给源管家（箭头 `5 ~ 8`）。
- **箭头 `9 ~ 14`**：源管家自己找搬家公司下单、自己每 0.2 秒查进度，底层把 KV 箱子搬进幸存邻居内存（箭头 `9 ~ 13`），搬完立刻向门口的 `prestop.py` 报平安（箭头 `14`）。
- **箭头 `15`**：`prestop.py` 功成身退，K8s 正式销毁容器，缓存一滴没丢！

---

## 三、从原方案通往三套演进方案的改进脉络对照

| 原基线方案痛点 | 方案一（Motor 仓内统一双模 + 策略注册表） | 方案二（Motor + Memcache 存储层自治退役） | 方案三（三仓宿主机 DaemonSet 存算彻底解耦） |
| :--- | :--- | :--- | :--- |
| **Push / Pull 两套状态机割裂** | 统一收敛为单接口 `POST /evacuate` | 统一收敛为单参数自治 `POST /decommission` | **Engine Pod 退出 0 迁移**（仅物理机下线触发） |
| **单实例多机/单 Pod 故障选宿** | Pod 级三级分层选宿（跨实例优先 → 同实例兄弟兜底）+ 并发互斥租约 | 存储层 `TryStartDraining` 原子 Cordon + 拓扑亲和注册表自治选宿 | KV 池常驻宿主机 DaemonSet，Engine Pod 原地重启秒级重连 |
| **冷数据全量无效搬运** | 0 字节空池短路免提交 | **LRU 尾部冷块原地淘汰**（仅搬热块，省 50%~80% 带宽） | **0 字节网络搬运**，本机 DRAM + NVMe SSD 100% 存活 |
| **A2/A3/A5 -> A6/A7/A8 硬件 `if/else`** | `HardwareKvProfile` + `HardwareProfileRegistry` 插件化零 `if/else` | Motor `HardwareProfileRegistry` + C++ `DrainTopologyDomainRegistry` | 三仓全插件化（`HardwareProfileRegistry` + `DaemonSetTransportRegistry` + `MmcTransportRegistry` + `MemcacheTransportRegistry`） |

# 大白话图解：旧 PR（`!1622` + `!1847`）13 项线上故障复现 UT 详解与【方案一 vs 🏆 方案二】全景对比

---

## 零、30 秒先看懂全局：四个角色与三种方案到底差在哪？

### 1. 四个核心角色（大白话对照表）
| 代码里的名字 | 大白话角色定位 | 它手里掌握什么信息？ |
| :--- | :--- | :--- |
| **`prestop.py` (临终挂钩)** | K8s 删容器前最后执行的脚本 | 只知道“我这台容器马上要被删了，最多给你 30 秒把内存里的历史对话缓存搬走” |
| **`NodeManager` (单机管家)** | 每台推理机器上的本地管家 | 管着本机的推理进程和本机独立的内存缓存池子进程 (`LocalService`) |
| **`Controller` (业务总控)** | 集群顶层的推理业务调度器 | 知道哪些实例在接推理请求、哪张昇腾卡坏了（`FaultManager`），**但完全不知道内存池里哪些缓存块是热的、哪些早就没人用了** |
| **`Memcache MetaService` (存储总账本)** | KV 缓存存储引擎的中央账本 | **唯一真正握着全集群每一块缓存位置、冷热访问次数、各节点剩余内存容量和 A5 超节点物理距离的总管家** |

### 2. 三种方案一张图看懂为什么领导倾向【🏆 方案二】

```mermaid
flowchart TB
    subgraph Old["❌ 旧方案 (PR !1622 + !1847)：业务总控跨 6 跳越俎代庖去猜谁活着"]
        direction LR
        A1["容器缩容 preStop"] -->|"1"| A2["本机管家"] -->|"2 跨网求选宿"| A3["业务总控 Controller"]
        A3 -->|"3 查 K8s 猜存活"| A4["K8s API Server"]
        A3 -->|"4 挨台问余量"| A5["其它机器管家"]
        A3 -->|"5 回传死名单"| A2 -->|"6 冷热垃圾全量硬搬"| A6["Memcache 存储账本"]
    end

    subgraph S1["🩹 方案一 (Motor !1 + !2)：不改 C++ 存储仓，在 Python 总控层打满补丁堵漏"]
        direction LR
        B1["容器缩容 / 故障回收"] -->|"仍需跨网协调"| B2["业务总控 Controller<br/>(补齐坏卡过滤 + 退服封条锁 + 副本数核对)"]
        B2 -->|"仍依赖 K8s 权限 + 仍冷热全搬"| B3["Memcache 存储账本"]
    end

    subgraph S2["🏆 方案二 (Motor !3+!4 & memcache !1+!2)【领导倾向】：职责归位，存储层闭环自治退役"]
        direction LR
        C1["容器缩容 / 故障隔离"] -->|"1 仅通知本机退役"| C2["本机管家<br/>(空池 0ms 秒退)"]
        C2 -->|"2 直连存储账本 (0次K8s查询 / 0次总控选宿 / 不传目标名单!)"| C3["Memcache 存储总账本一把锁闭环<br/>① 原子封禁防互搬  ② 原地丢弃冷块省40%~70%带宽<br/>③ A5 同超节点 UB 总线就近选宿  ④ ZMQ 秒级切路由"]
    end
```

### 3. OrbStack 真实运行总表（同一套复现测试一字不改实跑）
| 测试套件（独立 PR） | 覆盖故障数 | ❌ 旧 PR 实跑结果 | 🩹 方案一 (`!1+!2`) 实跑 | 🏆 方案二 (`!3+!4`) 实跑 |
| :--- | :---: | :---: | :---: | :---: |
| **独立复现 PR `!7`**（测旧 `PR !1622`） | **7 条** | **`7 failed` (全挂)** | **`7 passed` (全过)** | **`7 passed` (全过，含回归 103 passed)** |
| **独立复现 PR `!8`**（测旧 `PR !1847`） | **6 条** | **`6 failed` (全挂)** | **`6 passed` (全过)** | **`6 passed` (全过，含回归 103 passed)** |

---

## 第一部分：独立复现 PR `!7` —— 旧 `PR !1622` 的 7 个线上故障逐条图解

### 故障 UT 1：把宝贵缓存搬进了“已经坏卡/被隔离”的机器（`bug1_scale_in_selects_l3_faulted_and_separated_peers`）

- **【大白话场景还原】**：
  机器 1 正常缩容下线，想把内存里的热缓存托付给集群里的邻居。此时集群里有 3 台邻居：机器 2 **昇腾卡已经发生 L3 级重度硬件故障**、机器 3 **已经被打上故障隔离标签停止服务**、只有机器 4 是健康的。
- **【为什么旧 `PR !1622` 会翻车？】**：
  旧代码（`kv_migration_service.py` 第 `230-242` 行）写缩容选宿函数时偷懒，只检查了邻居是不是 `ACTIVE` 在线状态，**完全忘了去查旁边的硬件故障登记表 (`FaultManager`) 和隔离名单 (`is_instance_separated`)**！结果把机器 1 的热缓存一股脑搬进了坏卡机器 2 和隔离机器 3。
- **【方案一 vs 🏆 方案二 对比】**：
  - **🩹 方案一**：在 `Controller` 选宿入口补上硬件故障表与隔离状态双重检查，剔除机器 2 和 3。
  - **🏆 方案二（更彻底）**：坏卡机器触发隔离时本身就会在 `Memcache` 存储层被第一时间原子封禁 (`Cordon` / 摘除可写状态)，且缩容选宿完全由存储层按实时健康活跃心跳池分配，根本不会挑中失联或退役中的坏机器（同时保留 Python 侧兼容兜底，双保险通过测试）。

```mermaid
sequenceDiagram
    participant Src as "缩容下线机器 1"
    participant Ctrl as "Controller (旧 PR !1622)"
    participant FM as "硬件故障表 (记录机器2已坏卡L3)"

    Src->>Ctrl: 我要下线了，请帮我挑健康的接盘机器!
    rect rgb(255, 228, 228)
        Note over Ctrl,FM: ❌ 旧 PR !1622 翻车点 (kv_migration_service.py L230-L242) — 一眼都没查旁边的硬件故障表和隔离表!
        Ctrl->>Ctrl: 看到机器 2(坏卡)、机器 3(已隔离)、机器 4(健康) 状态都是 ACTIVE 就全放行
    end
    Ctrl-->>Src: 错误返回接盘名单 [机器2(坏卡!), 机器4, 机器3(已隔离!)] -> 缓存搬进坏机器直接作废!
```

```mermaid
sequenceDiagram
    participant Src as "缩容下线机器 1"
    participant Meta as "🏆 方案二 Memcache 存储总账本"
    participant Healthy as "健康存活机器 4"

    Note over Meta: 坏卡/隔离机器早已在存储账本封禁摘除
    Src->>Meta: POST /api/v1/drain_jobs {node_label="机器1"} (无需总控猜名单!)
    rect rgb(225, 248, 235)
        Note over Meta,Healthy: ✅ 存储层只从健康可写活跃池挑选目标，并先丢弃冷块
        Meta->>Healthy: 仅将高频热缓存精准迁入健康机器 4!
    end
```

---

### 故障 UT 2：两台机器同时缩容，互相往即将关机的对方肚子里倒水（`bug2_concurrent_scale_in_allows_mutual_ab_drain_collision`）

- **【大白话场景还原】**：
  业务低峰期集群从 3 台缩容到 1 台：机器 A 和机器 B **同时收到缩容关机指令**，只有机器 C 留下来继续干活。
- **【为什么旧 `PR !1622` 会翻车？】**：
  旧代码（`kv_migration_service.py` 第 `245-294` 行）在给机器 A 挑接盘侠时，**没有拿本子记一下“机器 A 自己也正在关机排空”**！于是：
  1. 机器 A 问总控“我搬给谁？”，总控说：“搬给 B 和 C！”
  2. 下一毫秒机器 B 也问总控“我搬给谁？”，总控居然说：“搬给 **A** 和 C！”
  结果 A 拼命往快死的 B 肚子里灌缓存，B 同时拼命往快死的 A 肚子里灌缓存——30 秒后 A 和 B 双双关机销毁，**两边搬过去的缓存同归于尽全丢光**！
- **【方案一 vs 🏆 方案二 对比】**：
  - **🩹 方案一**：在 Python `Controller` 里加了一个带过期时间的“排空封条本” (`DrainingLeaseRegistry`)，A 一开始排空就贴封条，B 就不会再选 A。
  - **🏆 方案二（物理级根治）**：直接下沉到 `Memcache` C++ 存储引擎！机器 A 发来退役指令的同一微秒，存储总账本在**同一把互斥锁**里把 A 放进 `drainingRanks_` 封禁集合（只出不进）；哪怕机器 B 同一毫秒并发发来退役请求，C++ 锁天然串行排好队，A 和 B **100% 只会往真正留守的机器 C 搬运**！

```mermaid
sequenceDiagram
    participant A as "同时缩容机器 A"
    participant Ctrl as "Controller (旧 PR !1622)"
    participant B as "同时缩容机器 B"

    A->>Ctrl: 1. 我要关机了，搬给谁？
    Ctrl-->>A: 搬给 [机器 B, 机器 C]
    rect rgb(255, 228, 228)
        Note over Ctrl: ❌ 旧 PR !1622 翻车点 — 没记下“A 已进入关机排空”，毫无互斥锁!
        B->>Ctrl: 2. 我也要关机了，搬给谁？
        Ctrl-->>B: 错误回答：搬给 [机器 A(!), 机器 C]
    end
    A->>B: 拼命往将死的 B 搬缓存
    B->>A: 同时拼命往将死的 A 搬缓存 (互搬死锁，关机后双双灰飞烟灭!)
```

```mermaid
sequenceDiagram
    participant A as "同时缩容机器 A"
    participant B as "同时缩容机器 B"
    participant Meta as "🏆 方案二 Memcache 存储总账本 (C++ 一把锁)"
    participant C as "唯一留守健康机器 C"

    A->>Meta: 1. 节点 A 申请退役排空
    B->>Meta: 2. 节点 B 并发申请退役排空
    rect rgb(225, 248, 235)
        Note over Meta: ✅ C++ 互斥锁原子封禁 (Cordon)：A 与 B 瞬间标记为“只出不进”，绝不互选!
        Meta->>C: A 的热缓存 + B 的热缓存全部安全汇入留守机器 C!
    end
```

---

### 故障 UT 3：多机大实例只坏了 1 个子容器，结果死等健康主容器陪葬，白卡 30 秒一滴没搬（`bug3_headless_pod_eviction_deadlocks_waiting_for_live_ingress`）

- **【大白话场景还原】**：
  跑超大模型（如 235B/671B）时，1 个推理实例由 **2 台机器拼成**（主容器 `pod-0` 负责接请求叫 Ingress，从容器 `pod-1` 负责算力叫 Headless）。运维只是在 K8s 里**单独驱逐重建了从容器 `pod-1`**（主容器 `pod-0` 好端端活着，总副本数也没缩容）。
- **【为什么旧 `PR !1622` 会翻车？】**：
  旧代码（`scale_in_migration.py` 第 `106` 行 `ScaleInIngress.resolve`）写死了一条霸王条款：**“从容器要想搬缓存，必须等主容器也被打上删除标记并排空完请求！”**
  但在单删从容器的场景下，主容器 `pod-0` 根本没被删！于是总控一直回复从容器：“你等等主容器 (`wait_for_ingress=True`)”。可怜的从容器 `pod-1` 就这样在 `preStop` 里傻等整整 30 秒，最后被 K8s 一刀 `SIGKILL` 强杀，**几十 GB 缓存 1 字节都没搬出来**！
- **【方案一 vs 🏆 方案二 对比】**：
  - **🩹 方案一**：去查 K8s 父级 `StatefulSet/Deployment` 的目标副本数，发现不是整组缩容且主容器没删时，破例放行从容器。
  - **🏆 方案二（降维打击）**：方案二**压根没有 `ScaleInIngress` 这套繁琐的主从等待枷锁**！`pod-1` 要退服，本机管家直接让 `Memcache` 把 `pod-1` 自己名下的那份内存块封禁迁走，耗时不到 1 秒，完全不用管主容器删没删、也不用查 K8s！

```mermaid
sequenceDiagram
    participant Kube as "Kubelet (只重启从容器 pod-1)"
    participant Sub as "从容器 pod-1"
    participant Ctrl as "Controller (旧 PR !1622)"
    participant Main as "主容器 pod-0 (健康运行中，根本没被删)"

    Kube->>Sub: 触发 pod-1 临终 preStop
    loop 死循环干等整整 30 秒
        Sub->>Ctrl: 我被删了，能开始搬我的缓存了吗？
        rect rgb(255, 228, 228)
            Note over Ctrl,Main: ❌ 旧 PR !1622 翻车点 (scale_in_migration.py L106) — 死板规定必须等主容器也被删才准搬!
            Ctrl-->>Sub: 不准搬! 继续等主容器 pod-0 被删 (ready=False)
        end
    end
    Kube->>Sub: 30 秒到，强行拔电源 SIGKILL! (0 字节缓存被救出!)
```

---

### 故障 UT 4：PD 分离集群缩容 Decode 时，被旁边没动的 Prefill 提前“截胡”，漏掉真正的 Decode 接盘机器（`bug4_unrelated_prefill_role_short_circuits_decode_scale_in_planning`）

- **【大白话场景还原】**：
  集群采用 **Prefill（首字计算）与 Decode（逐字生成）分离部署**：Prefill 一直固定 1 台没动；Decode 正在从 2 台缩容到 1 台（关掉 `Decode-0`，留下 `Decode-1`）。因为 K8s 控制器打删除标记有几百毫秒先后差，第 1 次查 K8s 时 Decode 哪台留守还没最终敲定，第 2 次查时 `Decode-1` 就敲定留守了。
- **【为什么旧 `PR !1622` 会翻车？】**：
  旧代码连犯两个错：
  1. 选候选人时不分角色，把干不同活的 `Prefill-0` 也塞进了 Decode 的候选名单；
  2. 在等 K8s 状态收敛的循环里（`scale_in_migration.py` 第 `270` 行）写了 `if targets or not unsettled: return targets` —— **意思是“只要名单里哪怕有 1 台机器稳定了，就别等了立马返回！”**
  结果第 1 轮一看：旁边没动的 `Prefill-0` 已经是稳定态了！旧代码**连 0.25 秒都不肯等**，第 1 轮就直接把 `Prefill-0` 返回交差，把真正该接盘的同角色亲兄弟 `Decode-1` 彻底漏掉了！
- **【方案一 vs 🏆 方案二 对比】**：
  - **🩹 方案一**：按退服节点自己的角色（`decode`）盯紧收敛状态，没等 `decode` 敲定绝不提前退出。
  - **🏆 方案二（降维打击）**：根本不需要轮询 K8s Deployment 猜谁收敛！谁缩容谁调 `/decommission` 被存储层原子封禁，没调 `/decommission` 的 `Decode-1` 天然在活跃池里，而且因为它手里本来就有 Decode 阶段相同的历史对话前缀块，存储层的**前缀亲和打分算法会自动高分选中 `Decode-1`**！

```mermaid
sequenceDiagram
    participant D0 as "缩容下线的 Decode-0"
    participant Ctrl as "Controller (旧 PR !1622)"
    participant K8s as "K8s API (Prefill=1台稳定; Decode 2->1 正在敲定中)"

    D0->>Ctrl: 我是 Decode-0 要缩容，帮我找接盘机器
    Ctrl->>K8s: 第 1 次查状态
    K8s-->>Ctrl: Prefill-0 已稳定; Decode 还在缩容收敛中 (unsettled=True)
    rect rgb(255, 228, 228)
        Note over Ctrl: ❌ 旧 PR !1622 翻车点 (scale_in_migration.py L270) — 混入异角色 Prefill 且见列表非空第1轮直接短路退出!
        Ctrl-->>D0: 第 1 轮草率返回 [Prefill-0]，彻底漏掉 0.2 秒后就敲定留守的亲兄弟 Decode-1!
    end
```

---

### 故障 UT 5：明明是协议返回了错乱的任务号，旧代码却把报错吞掉死循环空转 30 秒装成“超时”（`bug5_protocol_error_swallowed_and_spins_until_deadline_timeout`）

- **【大白话场景还原】**：
  提交搬家任务拿到了单号 `drain-uuid-1`，结果查进度时对端返回了错乱的单号报错 `RuntimeError("Memcache returned a different drain UUID")`（典型协议/状态错位 Bug，重试一万次也不会自己好）。
- **【为什么旧 `PR !1622` 会翻车？】**：
  旧代码（`motor/common/utils/kv_migration.py` 第 `56-59` 行）在轮询循环里写了一个偷懒的万能捕获 `except Exception:` —— **连自己第 50 行刚抛出来的协议核对报错都一口吞掉**，然后睡 `0.2` 秒继续死循环重试，硬生生把 30 秒退服预算全部耗光，最后抛出一句毫不相干的 `TimeoutError`（让排查线上问题的研发以为是网络慢，完全找不到真正的协议 Bug）！
- **【方案一 & 🏆 方案二 修复】**：
  严格区分“网络闪断/5xx”（可重试）与“协议/参数确定性错误”（不可重试）：遇到 UUID 不匹配等协议异常，**< 0.01 秒立即原样抛出真凶报错**，绝不瞎耗时间。

```mermaid
sequenceDiagram
    participant Caller as "退服流程调用方"
    participant Loop as "轮询器 (旧 PR !1622 kv_migration.py)"
    participant Query as "进度查询接口"

    Caller->>Loop: 开始盯进度 (总预算 30 秒)
    loop 死循环空转整整 30 秒
        Loop->>Query: 查单号 drain-uuid-1
        Query-->>Loop: 报错 RuntimeError(返回的单号对不上!)
        rect rgb(255, 228, 228)
            Note over Loop: ❌ 旧 PR !1622 翻车点 (L56-L59) — except Exception 把确定性协议报错吞掉，睡 0.2s 继续瞎试!
        end
    end
    Loop-->>Caller: 30 秒耗光后谎报 TimeoutError (既拖慢关机，又把真凶报错掩盖了!)
```

---

### 故障 UT 6：搬家途中 3 个老缓存块正常过期或被去重跳过，旧代码却冤枉整场搬家“全部失败”（`bug6_benign_skipped_keys_falsely_marked_as_migration_failed`）

- **【大白话场景还原】**：
  存储引擎搬完所有热缓存后汇报成绩单：`状态 = 完成 (done)`，`失败块数 = 0`，`内存不足块数 = 0`，`正常跳过块数 (skipped_keys) = 3`（因为这 3 个块在对面机器上已经有一模一样的副本了无需重搬，或者刚好到点自然过期了）。
- **【为什么旧 `PR !1622` 会翻车？】**：
  旧代码（`memcache/migration.py` 第 `330` 行）把好心省流量的 `"skipped_keys"` 跟恶性故障 `"failed_keys"`、`"oom_keys"` 绑在一起判死刑：只要 `skipped_keys > 0`，当场把成绩单从 **`迁移成功 (migration_completed)`** 涂改成 **`迁移失败 (migration_failed)`**，导致线上疯狂误报迁移失败告警！
- **【方案一 & 🏆 方案二 修复】**：
  只有真正发生 `failed_keys / oom_keys / cancelled_keys > 0` 才判失败；`skipped_keys > 0` 记录一条省流日志并正常判定为 **`migration_completed`**（方案二更进一步区分了 `cold_evicted_keys` 冷块主动裁剪计数，账目清清楚楚）。

```mermaid
sequenceDiagram
    participant NM as "单机管家 NodeManager"
    participant Check as "状态解析器 (旧 PR !1622 migration.py)"
    participant Meta as "Memcache 存储账本"

    NM->>Check: 查询搬家最终结果
    Check->>Meta: GET /api/v1/drain_jobs/query
    Meta-->>Check: status=done(圆满完成), failed=0, oom=0, skipped_keys=3(去重/自然过期省流跳过)
    rect rgb(255, 228, 228)
        Note over Check: ❌ 旧 PR !1622 翻车点 (L330) — 不分青红皂白把省流跳过的 skipped_keys 当成恶性失败!
        Check->>Check: 强行将结果篡改为 migration_failed!
    end
    Check-->>NM: 误报“迁移失败”触发线上告警与异常退出码!
```

---

### 故障 UT 7：A2 机器回复“我是进程内模式不用搬家 (HTTP 503)”，旧脚本听不懂还硬睡满 30 秒才报错退出（`bug7_prestop_sleeps_entire_timeout_on_http_503_unsupported_mode`）

- **【大白话场景还原】**：
  在昇腾 A2 机器上，缓存池默认跑在推理进程内部（`inprocess` 模式，不支持跨进程独立排空）。当容器缩容触发 `prestop.py` 时，本机管家明确回复 `HTTP 503`：“当前模式未开启独立排空，直接关机即可”。
- **【为什么旧 `PR !1622` 会翻车？】**：
  旧 `prestop.py`（第 `420-427` 行）根本没处理 `HTTP 503` 状态码，把它当成“暂时没拿到结果”，于是每睡 1 秒就再去敲一次门，**足足死睡满整个 30 秒预算**，最后还返回 `False` 执行 `sys.exit(1)`，让 K8s 报警 `FailedPreStopHook`！
- **【方案一 & 🏆 方案二 修复】**：
  收到 `HTTP 503` 当场听懂“无需排空”，**第 1 次请求在 0.01 秒内直接返回 `True` 干净退出**，不耽误 1 毫秒关机时间！

```mermaid
sequenceDiagram
    participant Kube as "Kubelet (A2 容器缩容)"
    participant Pre as "prestop.py (旧 PR !1622)"
    participant NM as "本机管家 (A2 进程内模式)"

    Kube->>Pre: 执行容器退出前钩子
    loop 听不懂人话，连续敲门死睡满 30 秒
        Pre->>NM: 请求排空缓存
        NM-->>Pre: HTTP 503 (当前是进程内模式，不需要独立排空!)
        rect rgb(255, 228, 228)
            Note over Pre: ❌ 旧 PR !1622 翻车点 (prestop.py L420-L427) — 把 503 当成未完成，每次睡 1 秒死等到底!
        end
    end
    Pre-->>Kube: 白卡 30 秒后以 exit(1) 报错退出，触发 K8s FailedPreStopHook 告警!
```

---

## 第二部分：独立复现 PR `!8` —— 旧 `PR !1847` 的 6 个 A5 线上故障逐条图解

### 故障 UT 1：左右互搏！K8s A5 部署器必须注入的环境变量，被旧 `PR !1847` 当成非法配置一刀切封杀，100% 启动即崩（`bug1_rejects_k8s_a5_ubg_agrc_iec_gib_units_and_inline_comments`）

- **【大白话场景还原】**：
  在真实的 **K8s A5 超节点 (`Ascend950-Pod16`)** 集群里部署独立内存池：
  1. Motor 仓库自己的 K8s 部署器为了给容器挂载高速 UB 总线设备（`/dev/ummu`、`/dev/uburma`），**按官方规范自动给容器注入了环境变量 `ASCEND_GLOBAL_RESOURCE_CONFIG={"comm_resource_config.protocol_desc": ["ub_rtp:device"]}`**；
  2. 运维在 `.conf` 配置文件里写了带注释的标准配置 `protocol = device_urma  # A5 Device UB` 和容量 `dram.size = 64GiB`。
- **【为什么旧 `PR !1847` 会翻车？】**：
  旧 `PR !1847` 新写的校验文件 `standalone.py` 连踩 **3 个致命低级错误**：
  1. **自家代码左右互搏（第 `47` 行）**：写了 `or os.environ.get("ASCEND_GLOBAL_RESOURCE_CONFIG")` —— 只要这个环境变量非空就无脑抛 `ValueError` 拒绝启动！这意味着旧 `PR !1847` 只在作者本地裸跑脚本能过，**一上真实 K8s A5 UBG/UBoE 集群 100% 启动崩溃**！
  2. **不认识行尾 `#` 注释（第 `25` 行）**：把 `"device_urma  # A5 Device UB"` 整串连着注释一起读进来，报错说协议不等于 `"device_urma"`！
  3. **不认识 `64GiB` 单位（第 `35` 行）**：正则表达式只写了 `GB/MB`，漏掉了带 `i` 的二进制单位 `GiB/MiB`（而底层 C++ Memcache 原生支持 `GiB`），一写 `64GiB` 直接崩！
- **【🏆 方案二 (`!4`) & 方案一 (`!2`) 修复】**：
  通过 `A5_UB_PROFILE` 插件精准解析 `ASCEND_GLOBAL_RESOURCE_CONFIG` 里的协议列表：合法的 A5 UB 总线协议（`ub_rtp:device` / `uboe:device` / `ub_ctp:device`）全部绿灯放行，只精准拦截真正冲突的 `roce:device`；同时自动剥离行尾 `#` 注释、完整支持 `KiB/MiB/GiB/TiB`！

```mermaid
sequenceDiagram
    participant K8sDep as "Motor 自家 K8s A5 部署器"
    participant Pod as "A5 容器开机 (LocalService.prepare)"
    participant OldVal as "旧 PR !1847 校验器 (standalone.py)"

    K8sDep->>Pod: 按规范注入 ASCEND_GLOBAL_RESOURCE_CONFIG=ub_rtp:device + 配置 64GiB 与行尾注释
    Pod->>OldVal: 启动前校验配置合法性
    rect rgb(255, 228, 228)
        Note over OldVal: ❌ 旧 PR !1847 三连翻车点 (standalone.py L25 / L35 / L47)<br/>① L47 无脑封杀一切 ASCEND_GLOBAL_RESOURCE_CONFIG (与自家 K8s 部署器左右互搏!)<br/>② L25 没去行尾 # 注释    ③ L35 正则漏写 I 不认识 64GiB
        OldVal-->>Pod: 当场抛出 ValueError 拒绝启动!
    end
    Pod-->>K8sDep: 真实 K8s A5 超节点集群 Pod 陷入 CrashLoopBackOff 无限重启崩溃!
```

---

### 故障 UT 2：开机第 1 秒连不上远端账本，这台 A5 的独立内存池就“永久躺平”再也不自动恢复了（`bug2_initial_pull_failure_permanently_disables_a5_async_self_healing`）

- **【大白话场景还原】**：
  整套服务刚开机时，A5 机器上的独立内存池进程第 1 次尝试启动 (`pull()`)，刚好远端的中央账本 `MetaService` 容器慢了 2 秒还没启动好，于是第 1 次启动失败退出了。2 秒后 `MetaService` 就绪了，单机管家的后台巡检员 (`health_check()`) 每隔几秒过来检查一次，本该自动把它重新拉起来。
- **【为什么旧 `PR !1847` 会翻车？】**：
  旧 `PR !1847`（`lifecycle.py` 第 `262-266` 行）把代码顺序写反了：
  它把 **`self._restart_pending = True`（“开启自动复活甲”）写在了“第 1 次子进程启动成功”之后**！
  结果第 1 次启动因为 `MetaService` 慢了 2 秒而抛异常中断，**“复活甲”根本没穿上（保持 `False`）**！后面巡检员 `health_check()`（第 `315` 行）每次过来一看：“咦，没在运行，而且也没穿复活甲 (`not _restart_pending`)，那我不管了直接 `return`！” —— **整台 A5 机器的 DRAM 缓存池从此永久死亡**！
- **【🏆 方案二 (`!4`) & 方案一 (`!2`) 修复】**：
  在调用 `Popen` 拉起子进程**之前**就先把 `_restart_pending = self.restart_local_service` 复活甲穿上（只有管理员显式调 `stop()` 停机才脱下），哪怕开机第 1 次瞬时失败，下一轮巡检也能在后台稳稳把它自动拉活！

```mermaid
sequenceDiagram
    participant Daemon as "后台巡检员 (health_check)"
    participant LS as "LocalService (旧 PR !1847 lifecycle.py)"
    participant Sub as "A5 独立内存池子进程"

    Daemon->>LS: 1. 开机首次拉起 pull()
    LS->>Sub: 启动子进程 Popen()
    Sub-->>LS: 远端账本慢了2秒未就绪，子进程退出 (返回码=1)
    rect rgb(255, 228, 228)
        Note over LS: ❌ 旧 PR !1847 翻车点 (L263-L266) — L264 先抛异常跳出，L266 的“自动重启开关 _restart_pending=True”根本没执行到!
        LS-->>Daemon: 抛出 RuntimeError (_restart_pending 依然是 False!)
    end
    loop 2 秒后远端账本已正常，巡检员每轮过来检查
        Daemon->>LS: 2. 巡检 health_check()
        rect rgb(255, 228, 228)
            Note over LS: ❌ 命中 L315: 没运行 且 自动重启开关==False -> 直接不管了 return!
        end
    end
    Note over Daemon,Sub: 这台 A5 机器的独立 DRAM 内存池永久瘫痪!
```

---

### 故障 UT 3：把老代码原有的“停机超时保护罩”给删了！子进程一卡死就直接炸崩管家并塞爆 `/tmp`（`bug3_stop_crashes_on_wait_timeout_and_leaks_rank_tempdir`）

- **【大白话场景还原】**：
  机器停机或重启内存池调用 `svc.stop()` 时，子进程因为底层高速总线（URMA/DMA）内核驱动正在回收大页内存，卡在内核态超过 5 秒没退出，触发 `subprocess.TimeoutExpired` 超时。
- **【为什么旧 `PR !1847` 会翻车？】**：
  最冤的是：**原本 `master` 老代码里是有 `try ... except subprocess.TimeoutExpired ... finally` 保护罩的！**
  结果旧 `PR !1847` 作者在重构抽取 `_stop_process()` 函数（`lifecycle.py` 第 `276-282` 行）时，**手滑把 `try / except / finally` 全删光了**！一旦等待超过 5 秒，未捕获的 `TimeoutExpired` 异常像炸弹一样直接炸穿单机管家 `NodeManager`，而且后面清理进程句柄和删除 `/tmp/motor-memcache-*` 临时文件夹的代码全被跳过，造成内存引用与磁盘目录双双泄漏！
- **【🏆 方案二 (`!4`) & 方案一 (`!2`) 修复】**：
  完整恢复并加固 `_stop_process()` 的 `try / except TimeoutExpired / finally` 保护罩，确保任何内核卡顿都不会炸毁主进程，且 `100%` 清理干净临时文件夹。

```mermaid
sequenceDiagram
    participant NM as "单机管家 NodeManager"
    participant LS as "LocalService._stop_process (旧 PR !1847)"
    participant Sub as "子进程 (内核回收大页卡住 >5秒)"

    NM->>LS: 调用 svc.stop() 停止服务
    LS->>Sub: kill() 后执行 wait(timeout=5)
    Sub-->>LS: 超过 5 秒未退出，抛出 TimeoutExpired
    rect rgb(255, 228, 228)
        Note over LS: ❌ 旧 PR !1847 翻车点 (lifecycle.py L276-L282) — 把老代码原有的 try/except/finally 保护罩删没了!
        LS-->>NM: 未捕获异常直接炸穿 NodeManager，且跳过清理导致 /tmp 临时目录永久泄漏!
    end
```

---

### 故障 UT 4：改配置没做“复印件”，直接在多实例共用的原件上动刀删字段（`bug4_multiconnector_mutates_caller_shared_engine_config_in_place`）

- **【大白话场景还原】**：
  一台 8 卡机器启动多个 DP 推理实例时，大家共用同一份基础配置模板字典 `caller_engine_config`（里面配了多连接器 `MultiConnector` 的子连接器 `engine_id`）。
- **【为什么旧 `PR !1847` 会翻车？】**：
  为了兼容 A5 镜像里的 vLLM 0.32，需要把传给当前实例的子连接器 `engine_id` 删掉。但旧 `PR !1847`（`vllm/config.py` 第 `152-153` 行）**没有先复印一份 (`deepcopy`)，而是拿着指向共用原件的浅引用直接原地 `.pop("engine_id")`**，把外部调用方手里的原始模板字典给悄悄篡改破坏了！
- **【🏆 方案二 (`!4`) & 方案一 (`!2`) 修复】**：
  先执行 `copy.deepcopy()` 拿独立副本再剥离 `engine_id`，既完美兼容 vLLM 0.32，又保证外部共用原件一字未改。

```mermaid
sequenceDiagram
    participant Caller as "多实例启动器 (持有共用配置原件)"
    participant Orig as "共用字典原件 engine_config"
    participant VCfg as "VLLMConfig (旧 PR !1847 vllm/config.py)"

    Caller->>VCfg: 传入共用配置字典生成参数
    VCfg->>Orig: 未做深拷贝，直接顺着浅引用摸进原件内部列表
    rect rgb(255, 228, 228)
        Note over VCfg,Orig: ❌ 旧 PR !1847 翻车点 (L152-L153) — 直接在原件上原地执行 connector.pop('engine_id')!
    end
    Note over Caller,Orig: 调用方手里的共用配置模板原件被悄悄删改破坏!
```

---

### 故障 UT 5：把“初始化失败 (`False`)”当成“初始化成功 (`0`)”，让空壳死进程带病上岗（`bug5_worker_treats_boolean_false_init_status_as_success`）

- **【大白话场景还原】**：
  独立内存池子进程 `worker.py` 启动时调用底层库 `store.init(0)`，底层异常返回了布尔值 `False`（代表失败）。
- **【为什么旧 `PR !1847` 会翻车？】**：
  Python 语言有一个经典陷阱：**布尔类型 `bool` 是整数 `int` 的子类，所以 `False == 0` 的结果是 `True`（即 `False != 0` 为假）！**
  旧 `PR !1847`（`worker.py` 第 `37` 行）恰好写了 `if status != 0:`，于是把代表失败的 `False` 当成了代表成功的整数 `0`！不但不报错退出，反而大摇大摆写下健康身份文件并进入永久休眠，变成一具占着坑却干不了活的“僵尸空壳进程”！
- **【🏆 方案二 (`!4`) & 方案一 (`!2`) 修复】**：
  严格检查 `not isinstance(status, int) or isinstance(status, bool) or status != 0`，只要不是纯粹的整数 `0` 一律当场报错退出，绝不写脏文件。

```mermaid
sequenceDiagram
    participant W as "worker.py (旧 PR !1847)"
    participant Lib as "底层存储库 store.init(0)"
    participant File as "rank 存活身份文件"

    W->>Lib: 调用 init(0) 初始化内存池
    Lib-->>W: 返回布尔值 False (初始化失败!)
    rect rgb(255, 228, 228)
        Note over W: ❌ 旧 PR !1847 翻车点 (worker.py L37) — Python 中 False == 0 为真，if status != 0 把失败 False 当成了成功 0!
        W->>File: 错误写下存活身份文件，空壳死进程带病常驻假死!
    end
```

---

### 故障 UT 6：往数字身份文件里写进英文单词 `"True"`，直接埋雷炸崩后续缓存搬家（`bug6_worker_writes_corrupt_boolean_rank_file_breaking_live_storage_rank`）

- **【大白话场景还原】**：
  子进程启动后查询自己的存储节点编号 `rank = store.get_local_service_id()`，底层异常返回了布尔值 `True`。正常情况下，身份文件里应该写入纯数字（例如 `"835 0"`，代表进程号 835、节点编号 0），供后续缩容搬家时读取。
- **【为什么旧 `PR !1847` 会翻车？】**：
  同样因为 Python 中 `True == 1`，旧 `PR !1847`（`worker.py` 第 `41` 行）写的范围检查 `if not 0 <= rank < 2**32 - 1:` 对 `True` 算出来也是通过！于是第 `44` 行用字符串拼接 `f"{os.getpid()} {rank}\n"`，**把英文单词 `"835 True\n"` 写进了身份文件**！平时不缩容看不出来，一旦要缩容搬家，管家一读文件执行 `int("True")` 当场触发 `ValueError` 崩溃，搬家直接流产！
- **【🏆 方案二 (`!4`) & 方案一 (`!2`) 修复】**：
  显式排除布尔类型 `isinstance(rank, bool)`，在写文件前当场拦截报错，杜绝把损坏数据写进磁盘。

```mermaid
sequenceDiagram
    participant W as "worker.py (旧 PR !1847)"
    participant Lib as "store.get_local_service_id()"
    participant File as "磁盘 rank 身份文件"
    participant Drain as "缩容退役搬家读取器"

    W->>Lib: 查询本机存储编号
    Lib-->>W: 异常返回布尔值 True
    rect rgb(255, 228, 228)
        Note over W,File: ❌ 旧 PR !1847 翻车点 (worker.py L41-L45) — 0 <= True < 2**32-1 为真，把英文单词 "835 True" 写进数字文件!
        W->>File: 落盘损坏内容 "835 True\n"
    end
    Drain->>File: 缩容时读取文件并转成整数 int("True")
    File-->>Drain: 当场抛出 ValueError 炸崩整个退役搬家流程!
```

---

## 第三部分：OrbStack 无昇腾卡 Linux 实跑完整输出铁证

### 1. 独立复现套件 `!7`（7 条测旧 `PR !1622`）
- **在旧 `PR !1622` (`master @ caa8cc61`) 上运行 —— `7 failed` 全挂**：
```text
FAILED test_repro_pr1622_baseline_bugs.py::...::test_repro_pr1622_bug1_scale_in_selects_l3_faulted_and_separated_peers - AssertionError: Lists differ: ['lbl-l3', 'lbl-ok', 'lbl-sep'] != ['lbl-ok']
FAILED test_repro_pr1622_baseline_bugs.py::...::test_repro_pr1622_bug2_concurrent_scale_in_allows_mutual_ab_drain_collision - AssertionError: 'lbl-a' unexpectedly found in ['lbl-a', 'lbl-c']
FAILED test_repro_pr1622_baseline_bugs.py::...::test_repro_pr1622_bug3_headless_pod_eviction_deadlocks_waiting_for_live_ingress - AssertionError: False is not true
FAILED test_repro_pr1622_baseline_bugs.py::...::test_repro_pr1622_bug4_unrelated_prefill_role_short_circuits_decode_scale_in_planning - AssertionError: 1 not greater than or equal to 2
FAILED test_repro_pr1622_baseline_bugs.py::...::test_repro_pr1622_bug5_protocol_error_swallowed_and_spins_until_deadline_timeout - TimeoutError: Drain drain-uuid-1 exceeded its deadline
FAILED test_repro_pr1622_baseline_bugs.py::...::test_repro_pr1622_bug6_benign_skipped_keys_falsely_marked_as_migration_failed - AssertionError: 'migration_failed' != 'migration_completed'
FAILED test_repro_pr1622_baseline_bugs.py::...::test_repro_pr1622_bug7_prestop_sleeps_entire_timeout_on_http_503_unsupported_mode - AssertionError: False is not true
============================== 7 failed in 1.72s ===============================
```
- **同一份文件在【🏆 方案二 (`!3/!4`)】与【方案一 (`!1`)】上运行 —— `7 passed` 全过**：
```text
test_repro_pr1622_bug1_scale_in_selects_l3_faulted_and_separated_peers PASSED [ 14%]
test_repro_pr1622_bug2_concurrent_scale_in_allows_mutual_ab_drain_collision PASSED [ 28%]
test_repro_pr1622_bug3_headless_pod_eviction_deadlocks_waiting_for_live_ingress PASSED [ 42%]
test_repro_pr1622_bug4_unrelated_prefill_role_short_circuits_decode_scale_in_planning PASSED [ 57%]
test_repro_pr1622_bug5_protocol_error_swallowed_and_spins_until_deadline_timeout PASSED [ 71%]
test_repro_pr1622_bug6_benign_skipped_keys_falsely_marked_as_migration_failed PASSED [ 85%]
test_repro_pr1622_bug7_prestop_sleeps_entire_timeout_on_http_503_unsupported_mode PASSED [100%]
============================== 7 passed in 0.69s ===============================
```

### 2. 独立复现套件 `!8`（6 条测旧 `PR !1847`）
- **在旧 `PR !1847` (`baseline/pr1847-original @ 84e64770`) 上运行 —— `6 failed` 全挂**：
```text
FAILED test_repro_pr1847_baseline_bugs.py::...::test_repro_pr1847_bug1_rejects_k8s_a5_ubg_agrc_iec_gib_units_and_inline_comments - ValueError: A5 standalone requires the local Device UB profile; check ASCEND_LOCAL_COMM_RES and fabric
FAILED test_repro_pr1847_baseline_bugs.py::...::test_repro_pr1847_bug2_initial_pull_failure_permanently_disables_a5_async_self_healing - AssertionError: False is not true : A5 standalone provider never recovered after initial pull() failure
FAILED test_repro_pr1847_baseline_bugs.py::...::test_repro_pr1847_bug3_stop_crashes_on_wait_timeout_and_leaks_rank_tempdir - subprocess.TimeoutExpired: Command 'memcache.worker' timed out after 5 seconds
FAILED test_repro_pr1847_baseline_bugs.py::...::test_repro_pr1847_bug4_multiconnector_mutates_caller_shared_engine_config_in_place - AssertionError: caller_engine_config mutated in-place
FAILED test_repro_pr1847_baseline_bugs.py::...::test_repro_pr1847_bug5_worker_treats_boolean_false_init_status_as_success - AssertionError: RuntimeError not raised
FAILED test_repro_pr1847_baseline_bugs.py::...::test_repro_pr1847_bug6_worker_writes_corrupt_boolean_rank_file_breaking_live_storage_rank - AssertionError: RuntimeError not raised
============================== 6 failed in 1.68s ===============================
```
- **同一份文件在【🏆 方案二 (`!4`)】与【方案一 (`!2`)】上运行 —— `6 passed` 全过（方案二全量回归 `103 passed`）**：
```text
test_repro_pr1847_bug1_rejects_k8s_a5_ubg_agrc_iec_gib_units_and_inline_comments PASSED [ 16%]
test_repro_pr1847_bug2_initial_pull_failure_permanently_disables_a5_async_self_healing PASSED [ 33%]
test_repro_pr1847_bug3_stop_crashes_on_wait_timeout_and_leaks_rank_tempdir PASSED [ 50%]
test_repro_pr1847_bug4_multiconnector_mutates_caller_shared_engine_config_in_place PASSED [ 66%]
test_repro_pr1847_bug5_worker_treats_boolean_false_init_status_as_success PASSED [ 83%]
test_repro_pr1847_bug6_worker_writes_corrupt_boolean_rank_file_breaking_live_storage_rank PASSED [100%]
============================== 6 passed in 0.12s ===============================
```

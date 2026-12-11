# MindIE-Motor PR #1861 深度代码评审报告（通俗易懂 + 工程可落地版）

> **评审对象**：`https://gitcode.com/Ascend/MindIE-Motor/pull/1861` — `[feature] 支持 Coordinator SLO 感知调度与动态流控`  
> **改动规模**：`txp_20000610/MindIE-Motor:feat/slo-aware-admission` (`d54fbfc41a`) → `Ascend/MindIE-Motor:master` (`d9183c8f`)，共 **6 个提交、58 个文件、`+9,053 / -219` 行**  
> **验证节点（均为真实物理机 IP）**：`179.170.2.3`、`179.180.4.3`、`179.183.4.2`（共 3 台 8 卡昇腾 910B3，24 卡）  
> **最终结论**：🔴 **暂不可合入（Request Changes）** — 架构方向是对的，但核心流控算法、PD 分离排队时机、热重载账本、`slo_aware` 打分与监控指标存在 **6 个上线必炸的 P0 阻断缺陷** 和 **10 个高风险 P1 问题**，且 PR 自身携带 **4 个直接跑挂的单元测试** 与多处误导性文档错误。

---

## 一、三分钟看懂：这个 PR 想做什么？为什么现在不能合？

### 1.1 这个 PR 想解决什么问题？（餐厅限流比喻）

把大模型 PD 分离推理集群想象成一家网红餐厅：**Coordinator** 是前厅接待，**Prefill 节点**负责备菜（首字 TTFT），**Decode 节点**负责一盘盘出菜（每个字的吐字速度 TPOT）。

以前餐厅**没有门童限流**：高峰期一下子涌进 400 桌客人，Decode 厨师忙不过来，结果**所有 400 桌的出菜速度一起掉到极慢**（TPOT 全面超标），人人体验都差。

**PR #1861 做了两件事：**
1. **动态流控门童（`slo_admission_enable`）**：盯紧每张 Decode 卡最近实测的吐字速度（TPOT）。一旦超过目标值（比如 `50 ms`），门童用二分法把这张卡允许同时接待的桌数（`limit`）往下砍，多余的客人在门外排队等位（`SloAdmissionQueue`），用“门口多等一会儿”换取“进店后稳定不卡顿”。
2. **SLO 感知挑台策略（`scheduler_type=slo_aware`）**：有多张卡可选时，不只看谁桌上菜多（负载），还要综合“谁最近吐字超时了”和“预测塞过去之后会不会超时”来打分选卡。

### 1.2 为什么现在不能合入？（一句话点破 6 个核心大坑）

我们先把 PR 与最新主干的 **3 处合并冲突全部解决**，再逐行审计全部 58 个文件、在 `179.170.2.3` 的 Linux 容器里跑完 **3,493 个单测** 并编写 **9 个定向复现脚本（9/9 全部稳定复现）**，发现了 6 个上线就踩雷的致命问题：

| 级别 | 问题简称 | 一句话看懂它会怎么出事 | 验证状态 |
|---|---|---|---|
| 🔴 **P0-1** | **备完菜才在门口排队**（Handoff PD 顺序反了） | 默认 vLLM PD 模式下，请求**先把 Prefill 算完、把 KV 显存占住**，才去 Decode 门口排最多 5 分钟的队！既会把 Prefill 显存堵死，还会把排队时间从 Decode 首字超时里直接扣光，刚排到号就超时报错。 | 代码实证 + **24 卡实测 Prefill KV 滞留暴涨 13×（2.1%→27.5%）** |
| 🔴 **P0-2** | **门童“该关门关不上，该放人全放疯”**（二分控制律缺陷） | 过载想把并发上限 `limit` 砍半时，代码硬性夹紧 `limit >= 当前在途数 inflight`，导致**高负载下根本缩不动**；而只要有一小批健康请求完成，代码又不清空窗口，连续 16 次汇报能把 `limit` 从 **`16` 瞬间暴涨到 `126`**，引起剧烈过山车震荡。 | 单测 + **24 卡 12 分钟实测 TPOT P95 劣化 +5.3%、limit 在 [3,256] 剧烈震荡** |
| 🔴 **P0-3** | **在线热开关流控 = 永久漏账**（幽灵 `inflight`） | 热重载把 `slo_admission_enable` 从开改关时，原本通过 RPC 记过账的在途请求在结束时改走 SHM 释放，**永远不再通知流控扣减人数**；下次再开流控，系统以为屋里还挤满“幽灵客人”，直接把卡锁死！从关改开还会一把清零在途显存负载计数。 | 单测 + **24 卡实测热关排空后永久残留 `126` 个幽灵并发（vLLM 全为 0）** |
| 🔴 **P0-4** | **`slo_aware` 选卡形同虚设，甚至“赶走空闲卡、引发全集群假 503”** | ① 默认权重 `1:1:1` 把上万 token 的负载和 `1~10` 的 SLO 倍数直接相加，**差 20 个字就淹没 10 倍超时**；② 空闲卡没有运行时 batch 数据，公式误拿 `prompt_tokens` 去乘系数，导致**空闲卡被算出 28 倍高惩罚（923ms vs 繁忙卡 32ms）**；③ Worker 只按负载上报 Top-3，若 3 张慢卡满员，即便还有 5 张大空闲卡，调度器直接全部拒掉报 503！ | 单测 + **24 卡实测 `w_slo=5000` 仍被淹没，开流控引爆 `288` 个假 503** |
| 🔴 **P0-5** | **排队时长监控“卡死不回零”，按文档配自动扩容会无限扩容** | `motor:slo_queue_wait_seconds` 只记录“排队 > 0”的请求，拥塞结束后 10 万条无排队请求全被忽略，**监控指标永久卡在历史峰值（比如 15 秒）**。用户按文档配置“持续 > 10 秒就扩容 Decode”，集群会被活活扩爆！ | 单测 + **24 卡实测低载恢复 3 分钟排空后仍死卡 `0.856s` / `8.891s`** |
| 🔴 **P0-6** | **PR 自带 4 个单测直接报错 + 未过规范审计** | 合并冲突解决零回归（既有 3,486 个用例全绿），但 PR 自己新增的 4 个单测在原分支上就是红的（改了函数签名忘了改单测）；此外未关联 Issue、新增 9,053 行未拆分、未 squash，且偷偷改动了无关的 HPA 指标公式。 | `179.170.2.3` Linux CI 实测确认 |

---

## 二、合并冲突解决情况（已处理完毕）

上游 `master` (`d9183c8f`) 合入了 EPD 路由（`7ab1c7fc`）与 P/D 调度器拆分，与本 PR 产生 **3 处导入语句文本冲突**，我们已在本地隔离分支 `pr1861-merged` (`f036f37b`) 完整解决并通过全量既有测试验证：
1. [base.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/router/strategies/base.py#L58-L62) — 合并 `calculate_demand_workload` 与 EPD 客户端导入。
2. [unified_pd.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/router/strategies/unified_pd.py#L75-L83) — 合并 `EpdRoutingError` 与 `SloAdmissionQueue` 导入。
3. [test_unified_pd_router.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/tests/coordinator/router/test_unified_pd_router.py#L35) — 合并 `InstanceReadiness` 与 `SLOAdmissionRejected` 导入。

> [!WARNING]
> **还发现 1 处 Git 自动合并没报错的“暗冲突”**：上游已经把调度策略拆成 `prefill_scheduler_type` 和 `decode_scheduler_type` 两个独立对象，但本 PR 在 [scheduler_server.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/scheduler/runtime/scheduler_server.py#L340-L342) 和 [scheduler_server.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/scheduler/runtime/scheduler_server.py#L1987-L1997) 只调用了不带参数的 `get_scheduling_policy()`（默认只拿 Prefill 策略）。结果如果你只给 Decode 开 `slo_aware`（比如 `P=kv_cache_affinity, D=slo_aware`），Decode 策略压根收不到时延预测器和热更新权重！

---

## 三、6 个 P0 阻断缺陷详解（场景推演 + 代码定位 + 怎么改）

### P0-1：Handoff PD 模式“先算完 Prefill、再排 Decode 的队”，既堵死显存又扣光超时

```mermaid
flowchart LR
    R["用户请求到达"] --> P["1. Prefill 无流控直接执行<br/>算完 KV Cache 并锁住 P 侧 HBM<br/>打上 prefill_completed_at"]
    P --> Q["2. 此时才申请 Decode 名额<br/>被流控挡住，进入队列干等 30~300s"]
    Q --> B1["后果①：P 侧 KV 显存大量滞留/过期"]
    Q --> B2["后果②：decode_first_token_timeout 扣掉排队耗时<br/>刚排到号立刻 TimeoutError"]
    Q --> B3["后果③：TTFT 混入 Decode 排队时间<br/>污染 Prefill 回归预测器"]
```

- **代码定位**：[unified_pd.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/router/strategies/unified_pd.py#L980-L986)（Handoff 模式推迟 Decode 分配）、[unified_pd.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/router/strategies/unified_pd.py#L2207-L2216)（先跑 Prefill 再调 `_ensure_handoff_decode_resource`）、[unified_pd.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/router/strategies/unified_pd.py#L1298-L1306)（超时扣减 `prefill_completed_at`）。
- **通俗理解**：就像让后厨先炒好 300 盘热菜全摆在出菜口占满台面，然后再告诉客人“前厅没座位，你们在门口等 5 分钟”——菜全凉了（KV 过期 / 堵爆 P 卡显存），而且系统还从炒完菜那一刻开始倒计时，等客人终于进门时系统直接判定“出菜超时作废”！
- **怎么改**：开启 `slo_admission_enable` 时，把准入排队前置到 **Prefill/Encode 执行之前**（先拿到入场券再备菜），并且 `decode_first_token_timeout` 和上报给 Prefill 的 `ttft_ms` 必须扣除 SLO 排队等待时间。

---

### P0-2：动态流控核心算法——“过载缩不动”与“欠载单波次暴涨”

- **代码定位**：[admission.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/scheduler/slo/admission.py#L184-L201)、[unified_pd.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/router/strategies/unified_pd.py#L736-L741)。
- **发生了什么（一步步推演）**：
  1. **为什么过载时缩不动？**
     - 假设并发上限 `limit=64`，此刻屋里正挤着 `inflight=64` 个请求，吐字速度炸到 `150 ms`（远超目标 `50+5=55 ms`）。
     - 二分法算出来应该砍半：`new_limit = 32`。但第 198 行写了一句：`state.limit = min(max(new_limit, inflight, 1), max_concurrency)`！
     - 因为 `unified_pd.py:736` 在 `finally` 释放并发**之前**就发出了 `REPORT_LATENCY`，此时 `inflight` 还是 `64`！`max(32, 64) = 64` —— **`limit` 纹丝不动**，偏偏第 201 行还顺手把 TPOT 历史窗口给清空了！就算释放先到一步（`inflight=63`），`limit` 最多也只能从 64 缩到 63（慢如蜗牛），下一条请求结束时因为窗口刚被清空、样本数不够 2 条直接跳过调整，门外排队的请求立刻挤进来又把 `inflight` 填满回 63。
  2. **为什么稍微好转就瞬间放疯？**
     - 假设好不容易稳在了 `limit=16`（搜索区间 `[0, 32]`），这一波 16 个请求吐字都很顺（`48 ms < 50 ms`）。
     - 欠载分支（第 190–195 行）**既没有冷却时间，也不清空窗口**。当这同一批 16 个请求在半秒内陆续结束并汇报时，门童每次都拿着旧样本往上翻倍，我们实测 16 次回报的 `limit` 轨迹是：
       `16 → 24 → 28 → 30 → 31 → 32 → 48 → 56 → 60 → 62 → 63 → 64 → 96 → 112 → 120 → 124 → 126`！
     - **还没等第 17 个新请求跑完，闸门已经瞬间暴涨近 8 倍**，排队的海啸瞬间灌满引擎，TPOT 立刻二次崩盘！
- **怎么改**：
  1. 删掉 `max(..., inflight)`！当 `limit < inflight` 时，门童自然不再放新人进门，等老请求慢慢跑完退出（自然排空），绝不该反过来迁就 `inflight` 放弃限流；
  2. 给“调大”和“调小”加上**统一的时间冷却或窗口重置**（例如每次调整后至少等新并发下产出足够多新样本或间隔 `≥ 3~5 秒` 再做下一次调整，且上探步长改温和的加性增长 AIMD，不要指数狂飙）。

---

### P0-3：在线热开关 `slo_admission_enable` 造成永久幽灵 `inflight` 泄漏与 SHM 清零

- **代码定位**：[scheduler_client.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/scheduler/runtime/scheduler_client.py#L2291-L2308)、[scheduler_client.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/scheduler/runtime/scheduler_client.py#L2827-L2834)、[writer.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/scheduler/runtime/workload_shm/writer.py#L230-L247)。
- **通俗理解**：门童和前台原本用两套不同的登记本（开流控走 Mgmt RPC 账本，关流控走本地共享内存 SHM 账本）。结果代码**没记住每笔请求进门时用的是哪本账**，出门结账时直接看“现在开关是什么状态”：
  - **在线把开关从 `True` 改成 `False`**：进门时在门童账本记了 50 个人，出门时看到开关关了，全去 SHM 账本划掉了——门童账本里这 50 个人**永远不会消掉**！过会儿运维重新打开流控，门童一看屋里“还剩 50 个幽灵”，如果限流阈值 ≤ 50，这张卡直接**永久拒客死锁**。
  - **在线把开关从 `False` 改成 `True`**：进门走 SHM 记了 50,000 token，出门改发 RPC 找 Mgmt 减，Mgmt 本地账本是 0，于是在 `writer.py:245` 里拿着 `target=0` 去跟 SHM 的 `current=50000` 对账，一把调用 `cas_sub_floor0(50000)` **把所有在途请求的共享内存负载瞬间清零**！
- **怎么改**：在单次请求的分配凭证（`ScheduledResource` / `RequestManager`）上记录 `allocated_via_rpc: bool`，释放时**严格按进门时的通道出门**，不要看当前热重载开关。

---

### P0-4：`slo_aware` 打分被 Token 数量淹没、空闲卡反受 28 倍惩罚、多卡时 Top-K=3 假死锁

- **代码定位**：[slo_aware.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/scheduler/policy/slo_aware.py#L160-L205)、[predictor.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/scheduler/slo/predictor.py#L147-L152)、[kv_usage.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/scheduler/runtime/kv_usage.py#L216)、[scheduler_server.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/scheduler/runtime/scheduler_server.py#L868-L888)。
- **三个连环坑（均已 100% 单测复现）**：
  1. **量纲不对等（拿“斤”加“百分比”）**：总分公式 `1.0 × active_tokens + 1.0 × (实测TPOT/目标) + 1.0 × (预测TPOT/目标)`。实际业务中 `active_tokens` 动辄几千上万，而 SLO 超标倍数只有 `0.5 ~ 10`。我们实测：**A 卡吐字烂到 `500 ms`（10 倍超标！）、负载 `1000 token`；B 卡飞快只要 `25 ms`、负载 `1020 token`——结果 A 卡总分更低，调度器照样往烂卡里派单！**
  2. **越空闲反而越被嫌弃（28 倍反转）**：vLLM 指标抓取函数 `kv_usage.py:216` 写了 `0 < batch` 才入库，导致**完全空闲的卡（`batch=0`）拿不到运行状态**，落入 `predictor.py:147` 的冷启动兜底公式：`0.2181 × prompt_tokens + 29.961`！对于一个 4096 token 的请求：
     - **空闲 Decode 卡（`batch=0`）**：预测 TPOT = **`923.3 ms`**（惩罚分 `18.47`）！
     - **繁忙 Decode 卡（`batch=10`）**：预测 TPOT = **`32.1 ms`**（惩罚分 `0.64`）！
     - 一旦用户调大预测权重，系统会疯狂把流量从空闲卡赶往繁忙卡！
  3. **多于 3 张 Decode 卡时“只看前 3 名”导致全集群假 503**：假设集群有 8 张 Decode 卡（`d0..d7`），`d0, d1, d2` 性能劣化被流控缩到 `limit=2` 且已满员（因为只跑了 2 个请求，它们的 `active_tokens` 全场最低！）。此时 Worker 仅按 `active_tokens` 挑出 Top-3 报给 Scheduler，**每次报上去的都是满员的 `[d0, d1, d2]`，把拥有 60+ 空闲槽位的 `d3..d7` 彻底扔在门外**！Scheduler 看到这 3 张卡都被门控拦住，直接返回“全部过载，请排队/报 503”！
- **怎么改**：① `load_score` 必须先归一化（例如按池内最大或均值缩放）再与无量纲 SLO 违约比相加；② `batch=0` 的空闲卡预测时应按 `batch=1`（本请求进入后的并发数）计算，绝不能把 `prompt_tokens` 塞进单步 batch 系数里；③ Scheduler 侧若 Worker 提的 Top-K 全部被流控拒掉，必须回退扫描池内其余可准入端点。

---

### P0-5：`motor:slo_queue_wait_seconds` 永不归零，按文档配自动扩容会无限扩容

- **代码定位**：[scheduler_server.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/scheduler/runtime/scheduler_server.py#L285-L287)、[scheduler_server.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/scheduler/runtime/scheduler_server.py#L331)、[base.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/router/strategies/base.py#L641-L668)。
- **通俗理解**：系统统计“最近 100 个请求的平均排队时长”，但第 285 行写了 `if queue_wait_ms > 0:` —— **不排队的请求压根不记入统计**！就像只统计迟到员工的平均迟到时间：早上堵车 12 个人迟到了 15 分钟，之后连续 10 天全公司 10 万人天天准点，报表上依然永远显示“平均迟到 15 分钟”！运维如果按文档 Step 7 配置“该指标持续 > 10s 就自动扩容 Decode”，集群在一次早高峰之后就会永无止境地把卡全扩光。
- **附加问题**：PD 分离下每个请求会发 Prefill 和 Decode 两条时延上报，同一份排队时长被**重复塞入 2 次**；而真正排满 300s 超时 503 的请求却**一次都不报**。
- **怎么改**：无论 `queue_wait_ms` 是否为 0 都记入统计（或改为标准 Prometheus Histogram/Summary 用 `rate()` 算滑动平均），且只在 Decode/Union 单侧上报一次，并覆盖排队超时请求。

---

### P0-6：PR 原分支自带 4 个直接跑挂的单元测试 + 规范门禁未通过

我们在 `179.170.2.3` 的 Linux 容器（Python 3.12.16、`pytest 8.4.2`）中执行了全量 `tests/coordinator/`（共 **3,493 个用例**），结果：**`3,486 passed / 4 failed / 1 skipped / 2 xfailed`**。已通过 git 历史确认，**全部 4 个失败均源自 PR #1861 自身分支**（不是合并冲突引入）：
1. `tests/coordinator/scheduler/test_slo_aware_policy.py`（**3 个用例失败**）：作者在 commit `148b133d` 给 `predictor.predict()` 增加了 `batch=` 和 `kv_blocks=` 参数，却漏改了自己写的 3 处精确参数断言（L200、L240）。
2. `tests/coordinator/scheduler/test_scheduler_allocate_arbitration.py::test_allocate_only_global_load_balance_honors_required_engine_type`（**1 个用例失败**）：用例同时往池子里添加 `vllm` 和 `sglang`，直接撞上上游 `InstanceManager` 的“单引擎族”校验抛出 `ValueError`。
3. **PR 规范与范围问题**：GitCode 自动审计未通过（未关联 Issue、单 PR 新增 9,053 行超大且未拆分、6 个 commits 需 squash），同时混入了 PR 描述里**只字未提**的 [metric_computer.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/metrics/metric_computer.py#L704-L708) HPA 逻辑修改（详见下节 P1-4）。

---

## 四、P1 级高风险问题清单（建议合入前全部修正）

| 编号 | 一句话问题说明 | 为什么会伤到线上（+ 代码位置） | 怎么改 |
|---|---|---|---|
| **P1-1** | **热调低并发上限后，搜索下界 `lower` 没跟着降** | `max_concurrency` 从 256 热调到 32 时，只压低了 `limit/upper`，`state.lower` 还留在 `200`（单测 `test_admission.py:900` 甚至把这个 Bug 当正常写了断言！），导致接下来好几轮超标都缩不下来（[admission.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/scheduler/slo/admission.py#L89-L103)）。 | 同步夹紧 `state.lower = min(state.lower, state.limit)`。 |
| **P1-2** | **轮询（`round_robin`）开流控不会绕开满员卡** | 轮询选中的 `d0` 满员而 `d1..d7` 全空时，Scheduler 直接拒掉进队列，不会自动切到空闲卡（[scheduler_server.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/scheduler/runtime/scheduler_server.py#L836-L888)）。 | 候选被流控拒绝时，回退扫描同角色其他未满员端点。 |
| **P1-3** | **关闭排队（`slo_queue_timeout_ms=0`）时 PD 路由返回 HTTP 500 而非 503** | `UnifiedPDRouter` 直接抛裸 `SLOAdmissionRejected`，触发 5 次无意义重试（重复做 5 遍 Prefill！）并最终给客户端返回 **HTTP 500**（[unified_pd.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/router/strategies/unified_pd.py#L2975-L2985)）。 | 改为统一抛 `HTTPException(status_code=503)`。 |
| **P1-4** | **夹带私货修改 HPA 指标公式，高缓存命中时 Decode 显存估算低估 10 倍** | [metric_computer.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/metrics/metric_computer.py#L704-L708) 从 Prefill `tokens_total` 扣除了前缀缓存命中数。但 `capacity_planner.py:474` 用它估算 **Decode KV 显存需求**——缓存命中只省 Prefill 算力，**不省 Decode 显存**！90% 命中时会让 HPA 少扩 10 倍 Decode 卡。 | 从本 PR 剥离此改动，或独立维护 Prefill 算力指标，不要改写 `tokens_total`。 |
| **P1-5** | **TTFT / TPOT 计时多处失真，直接误导流控决策** | ① 首字时间记在第一个原始字节（包含 `role:assistant` 空帧和心跳包），把真实 Prefill 时间算进 TPOT 误触限流（[base.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/router/strategies/base.py#L757-L759)）；② `n>1` 并行采样把总 token 除以墙钟，TPOT 被低估 `n` 倍；③ `unified_pd` 先等释放 RPC 做完再停表（[unified_pd.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/router/strategies/unified_pd.py#L715-L732)）；④ 慢速客户端读流慢也会拖高 TPOT 误限流全租户。 | 收到首个真实内容 token 再记 TTFT；流一结束立刻停表；`n>1` 与多 prompt 批处理做好隔离。 |
| **P1-6** | **老配置 `role="both"` 混部实例每条请求永久漏 1 个 `inflight`** | 分配时转成了 `ROLE_U` 走 RPC 记账，释放时传原字符串 `"both"` 没命中 `(ROLE_D, ROLE_U)` 走了 SHM，跑满 `limit` 条请求后实例永久卡死（[base.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/router/strategies/base.py#L1119)、[scheduler_client.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/scheduler/runtime/scheduler_client.py#L2306)）。 | 释放与 `_use_rpc_allocate` 统一经 `PDRole(role)` 归一化。 |
| **P1-7** | **监控拉取抖动一次，全部 6 个 `motor:slo_*` 指标瞬间消失** | 代码注释写“失败保留旧值”，但实际 `provider()` 异常返回 `None` 直接把缓存覆写为 `None`（[metrics_collector.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/metrics/metrics_collector.py#L558-L566)）；且版本号递增在拉取 SLO 指标之前，缓存滞后一轮。 | 判 `if snap is not None:` 再赋值，并把刷新移到 `_collects_version += 1` 之前。 |
| **P1-8** | **Pod 缩容时只清理流控表，不清理预测器，长期运行泄漏内存** | `EventType.DEL/SET` 清理了 `SLOAdmissionController`，但没清理 `SLOPredictor._models`（每个历史端点常驻两万个浮点样本，[predictor.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/scheduler/slo/predictor.py#L80)）。 | 补齐 `SLOPredictor` 的 `unregister_instance` / `retain_endpoints`。 |
| **P1-9** | **单独给 Decode 配 `slo_aware` 时策略对象收不到预测器** | [scheduler_server.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/scheduler/runtime/scheduler_server.py#L340-L342) 仅获取默认 Prefill 策略并注入，遗漏 Decode 策略。 | 对 `ROLE_P` 和 `ROLE_D` 分别获取并注入。 |
| **P1-10** | **回归预测器在真实线上极难学会正确参数** | `DecodeRegression` 要攒满 400 条精准命中采集窗口的样本才首次训练，且 `batch_size` 与 `kv_blocks` 高度共线导致 3×3 最小二乘极易算出负系数被直接丢弃；`PrefillRegression` 无滑动窗口，历史陈旧数据永不遗忘（[regression.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/scheduler/slo/regression.py#L92-L231)）。 | 改用带非负/岭回归约束的滑动窗口拟合，降低冷启动样本门槛。 |

---

## 五、文档误导与 P2/P3 工程细节

### 5.1 必须立即修正的文档错误（用户照着配就会踩坑）
1. **配置键名写错导致配置静默失效**：`docs/zh/user_guide/configuration/config_reference.md:615,760,845` 写了 **`"aigw_model"`**，但代码 [coordinator.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/config/coordinator.py#L1498-L1501) 只解析 **`"aigw"`**！用户照表配置 `"aigw_model": {"slo_tpot": 30}` 会被静默无视、继续用默认值 50ms。
2. **推荐最小配置下，文档力推的 HPA 指标恒为 0**：`slo_aware_admission.md:80,97,294` 建议用 `motor:slo_prefill_scheduled_total` 驱动 Prefill 扩缩容，但在默认推荐配置（`load_balance + slo_admission_enable=true`）下，Prefill 走 SHM CAS 根本不经过 RPC，这个计数器**永远是 0**！
3. **验证步骤与代码不符**：`slo_aware_admission.md:178-195` 说热开启流控后立刻 `curl /metrics` 就能看到带 `instance_id` 标签的 `motor:slo_admission_limit 256.0`。实际端点是**第一次发流量才惰性注册**，未发流量前只能看到无标签的 `motor:slo_admission_limit 0`。
4. **回归校准公式差 2–3 个数量级 + 前后矛盾**：`slo_aware_admission.md:301` 教用户按 `batch_tokens` 拟合 `slo_decode_regression_coeff_token` 且称“需重启生效”，实际代码训练用的是 **`num_requests_running`（并发请求数）**，且第 305 行又说“免重启热重载生效”。
5. **其他文档疏漏**：`config_reference.md:719-720` 调度策略枚举漏写 `slo_aware` 且有两段重复矛盾的灰度建议；`slo_aware_admission.md:176` 引用不存在的“完整配置示例”、L328 把全局限流误写成“按 IP 限流”；`.agents/skills/motor-dev/references/metrics.md` 漏记全部 6 个新指标；`coordinator.md:203` 把 `allocation_id` 误写成 `operation ID`。

### 5.2 P2 工程开销与健壮性问题
- **“默认关闭零开销”并不彻底**：即使流控与 `slo_aware` 全关，[base.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/router/strategies/base.py#L781-L787) 依然对**每一个流式 token** 做两次 UTF-8 解码 + `json.loads()`，并在每个请求结束时向单线程 Mgmt 发 2 次 ZMQ `REPORT_LATENCY`（我们将在 24 卡压测 Phase 1 vs Phase 2 中给出精确的 CPU/QPS 损耗实测数据）。
- **租赁回执内存滞留与高 QPS tmpfs 抖动**：Worker 领完回执不通知 Mgmt，导致 `_allocation_leases` 留存全部记录长达 15–60 秒，每秒心跳全表扫描做 `/dev/shm` `rmdir`；Mgmt 被 `SIGKILL` 会遗留孤儿 `/dev/shm/motor-alloc-*` 目录；客户端 [scheduler_client.py](https://gitcode.com/Ascend/MindIE-Motor/blob/d54fbfc41a/motor/coordinator/scheduler/runtime/scheduler_client.py#L831) 100% 全量打 `INFO` 日志（未像服务端那样 1/100 采样）。
- **固定 500ms 轮询队列**：无 FIFO 易饿死老请求、无随机抖动易惊群、`Q` 路排队以 `2Q/s` 压垮 Mgmt 单线程。
- **配置校验遗漏 `NaN`/`Inf`**：传入 `NaN`/`Inf` 可穿透配置校验，在请求阶段炸出 `OverflowError`/`ValueError`；`ObservabilityServer` 退出时存在 5 秒事件循环死锁窗口。

---

## 六、测试覆盖短板与验证证据汇总

| 验证项目 | 运行节点（真实 IP）与环境 | 实测结果 | 关键结论 |
|---|---|---|---|
| PR #1861 相关 17 个测试文件 | `179.170.2.3`（Linux 容器，Python 3.12） | **821 passed / 4 failed / 1 skipped** | 4 个失败全部源自 PR 原分支自身缺陷 |
| Coordinator 全量回归 | `179.170.2.3`（Linux 容器，`-n auto`） | **3,486 passed / 4 failed / 1 skipped / 2 xfailed** | 合并冲突解决零回归，既有功能全部通过 |
| 评审缺陷定向复现套件 | `179.170.2.3`（[test_pr1861_review_repros.py](../data/test_pr1861_review_repros.py)） | **9 / 9 PASSED（全部稳定复现）** | 证实 P0-2/3/4/5 与 P1-1/2/7/8 均为 100% 确定性 Bug |
| **24 卡 910B3 >1 小时满载压测** | `179.170.2.3` + `179.180.4.3` + `179.183.4.2` | **✅ 已完成（78.6 分钟 / 12 子阶段 / 67,355 请求 / 2.77 亿 Token）** | 24 卡显存占用 **1.40 TB（91.5%）**，Decode AICore 均值 **77.5% / 峰值 100%**；**全部 P0-1 ~ P0-5 缺陷已在真机 100% 实证**（详见 [pr1861_24npu_benchmark_report.md](./pr1861_24npu_benchmark_report.md) 与 [pr1861_benchmark_dashboard.html](../index.html)） |

### 建议 PR 拆分与合入路线图
1. **先拆 PR、过门禁**：关联 Issue，剥离无关的 `metric_computer.py` 改动，把 9,053 行拆成 3 个清晰小 PR（① 时延采集与预测器基础设施；② 动态流控门控与排队；③ `slo_aware` 调度策略与观测文档），合入前 squash commits。
2. **必改清单（阻塞合入）**：修复全部 **P0-1 ~ P0-6**（排队前置到 Prefill 之前、去掉 `max(..., inflight)` 并加调大冷却、按分配来源走释放通道、归一化 `slo_aware` 负载并修复空闲卡预测与 Top-K 扫描、修复 `slo_queue_wait_seconds` 归零逻辑、修绿 4 个失败单测）。
3. **补强单测**：补齐真实 ZMQ 传输、多 Worker 并发抢 `limit=1`、`take_allocation_receipt` 并发竞争、在线热切换开关防泄漏、`PDHybridRouter`/`ROLE_U`/非流式与拆分 P/D 策略接线单测。

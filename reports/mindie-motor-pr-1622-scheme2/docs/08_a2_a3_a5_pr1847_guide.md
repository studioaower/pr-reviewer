# 08 — 大白话读懂昇腾 A2 / A3 / A5 三代硬件差异、PR #1847 干了什么，以及三方案纯增量补丁指南

---

## 一、A2、A3、A5 到底是什么东西？（一张表 + 大白话秒懂）

在华为昇腾（Ascend）推理集群的代码和配置里，`A2`、`A3`、`A5` 是**三代不同硬件架构的算力服务器/超节点代号**（注：近期官方资料规范里把 A5 统一称作 `Ascend 950PR&950DT系列产品` / `Atlas 850 超节点`，代码配置里写作 `Ascend950` 或 `Ascend950-Pod16`）。

如果把 AI 集群比作**城市交通网**，三代机器最大的区别就是**“卡和卡之间修的高速公路完全换代了”**：

| 维度 | **A2**<br/>(`Atlas 800I A2 推理服务器`) | **A3**<br/>(`Atlas 800I A3 超节点服务器`) | **A5**<br/>(`Ascend 950PR/950DT` / `Atlas 850`) |
| :--- | :--- | :--- | :--- |
| **核心芯片代际** | 昇腾 **910B**（单机通常 8 卡） | 昇腾 **910C**（双 Die 合封，单机常见 16 逻辑卡） | 新一代昇腾 **950**（单机 8 卡或双模组 16 卡，约 84GiB/卡） |
| **代码里的 `hardware_type`** | `800I_A2` / `800T_A2` | `800I_A3` / `800T_A3` | `Ascend950`（8 卡）/ `Ascend950-Pod16`（同机 16 卡 UBG） |
| **跨卡/跨机高速公路** | 单机内 HCCS + **跨机传统以太网 RoCE 网卡** | **全超节点大范围 HCCS 光电直连总线** | **全新一代 UB（Unified Bus 灵衢统一总线）** |
| **MemCache 传输协议** | `device_rdma` / `host_rdma` | **`device_sdma`**（系统级直接内存搬运） | **`device_urma`**（原生设备 UB）/ `device_ub_rtp` / `device_uboe` / `host_urma` |
| **额外内核设备节点** | `/dev/davinci*` + `/dev/infiniband` | `/dev/davinci*` | 除 `/dev/davinci*` 外，**新增灵衢专属 `/dev/ummu` 与 `/dev/uburma`** |
| **PR #1622 时的池化形态** | 强制锁死 `inprocess` | **唯一允许 `standalone`（独立进程建池）** | 强制锁死 `inprocess`（冰柜焊死在 vLLM 肚子里） |

---

## 二、为什么 PR #1622（A3）之后，又得专门提一个 PR #1847 适配 A5？

`PR #1847`（**`【Feature】支持 A5 独立部署 Memcache DRAM 池`**）之所以必须单独做一次适配，是因为把 A3 的代码直接放到 A5 机器上会**连踩 4 个硬坑**：

```mermaid
flowchart TD
    P1622["PR #1622 (原本只在 A3 上跑通了 standalone 独立内存池与 KV 迁移)"] --> K1 & K2 & K3 & K4

    K1["坑 1：代码硬编码拦截\nlifecycle.py 写死非 A3 强制降级为 inprocess！\n导致 A5 上 vLLM 一重启，内存池跟着全清零，也没法做 KV 搬迁"]
    K2["坑 2：启动脚本抢改内存配额\ncommon.sh 一看是 A5 就强行把 worker 的 inprocess.conf\n从 0GB 改成 16GB（会扣减 A5 84GiB 显存预算，再开独立池直接炸显存！）"]
    K3["坑 3：底层总线协议彻底换代\nA3 默认配的是 device_sdma；\nA5 走灵衢 UB 总线，必须配 device_urma + ASCEND_LOCAL_COMM_RES=v1.3"]
    K4["坑 4：A5 配套 vLLM 0.32 传参冲突\n新引擎给 MultiConnector 子连接器自动传外层 engine_id，\n老配置子项残留的 engine_id 会导致重复传参冷启动直接报错"]

    K1 & K2 & K3 & K4 --> P1847["所以有了 PR #1847：\n① 放开 A5 standalone 白名单 + 新增 standalone.py 静态校验 UB 协议与 0GB/正数 DRAM\n② common.sh 在 A5 standalone 下保持 worker DRAM=0GB\n③ vllm/config.py 清理子连接器重复 engine_id\n④ lifecycle.py 增加后台非阻塞恢复线程（注：原 PR 留了 3 个 P2/P3 锁与超时小 Bug，我们已在增量补丁中一并修复！）"]
```

### 顺带帮您排掉的 `PR #1847` 自身 3 个评审隐患
在读取 `PR #1847` 时，我们还发现了该未合入 PR 目前尚未解决的 3 个代码缺陷，并已在我们的增量补丁里全部修复：
1. **P2 级回归**：`PR #1847` 重写 `_stop_process()` 时把原本捕获 `subprocess.TimeoutExpired` 和 `ProcessLookupError` 的 `try/except/finally` 删掉了——一旦底层建池卡在内核态 5 秒没退，整个 `NodeManager.stop()` 会直接抛未捕获异常崩掉；
2. **P3 级可观测性缺失**：`health_check()` 删掉了 `"LocalService process died"` 告警日志，池子挂了重拉后日志毫无痕迹；
3. **P3 级并发竞态**：加了后台恢复线程和 `_process_lock`，但 `_live_storage_rank()` 读进程和目录时却忘了加这把锁。

---

## 三、三大方案的 A5 纯增量补丁对照表（零重复，直接叠加）

所有 `*-a5-incremental.patch` 都是在**已经打上对应方案基础补丁的提交之上**生成的**纯增量 `git diff`**（绝不包含之前基础补丁的一行重复代码）：

| 方案目录 | 仓库 | 1️⃣ 先打基础补丁 | 2️⃣ 再叠加 A5 纯增量补丁 | A5 增量补丁核心干了什么？ |
| :--- | :--- | :--- | :--- | :--- |
| **[方案一](./scheme1-motor-unified-pod/)** | `MindIE-Motor` | [`MindIE-Motor.patch`](./scheme1-motor-unified-pod/MindIE-Motor.patch) | [`MindIE-Motor-a5-incremental.patch`](./scheme1-motor-unified-pod/MindIE-Motor-a5-incremental.patch) | 整合 `PR #1847` 解锁 A5 `device_urma` 独立池 + 修完上述 3 个 P2/P3 缺陷 + 让 A5 节点无缝走通方案一的统一 `/evacuate` 与单 Pod 三层选宿 |
| **[方案二](./scheme2-storage-decommission/)** | `MindIE-Motor` | [`MindIE-Motor.patch`](./scheme2-storage-decommission/MindIE-Motor.patch) | [`MindIE-Motor-a5-incremental.patch`](./scheme2-storage-decommission/MindIE-Motor-a5-incremental.patch) | 解锁 A5 三种灵衢协议（`device_urma` / `device_ub_rtp` / `device_uboe`）独立池并自动挂载方案二自治退役客户端 `StorageDecommissionClient` |
| **[方案二](./scheme2-storage-decommission/)** | `Ascend/memcache` | [`memcache.patch`](./scheme2-storage-decommission/memcache.patch) | [`memcache-a5-incremental.patch`](./scheme2-storage-decommission/memcache-a5-incremental.patch) | C++ `OrderCandidatesByUbSuperPodLocality`：A5 排空选目标时**优先选同一灵衢 UB 超节点内的存活节点**（免得跨超节点降速走慢网），并放行 `device_ub_rtp/uboe` 配置枚举 |
| **[方案三](./scheme3-daemonset-disaggregated/)** | `MindIE-Motor` | [`MindIE-Motor.patch`](./scheme3-daemonset-disaggregated/MindIE-Motor.patch) | [`MindIE-Motor-a5-incremental.patch`](./scheme3-daemonset-disaggregated/MindIE-Motor-a5-incremental.patch) | 宿主机 `DaemonSet` 新增 A5 **`host_urma`（0 显卡依赖走灵衢）** 与 `device_urma/ub_rtp/uboe` 模式，自动挂载 `/dev/ummu` + `/dev/uburma` 且申请 0 张 NPU 配额；修复 `common.sh` 防止 A5 `daemonset` 模式下误把 Worker DRAM 改成 `16GB` |
| **[方案三](./scheme3-daemonset-disaggregated/)** | `Ascend/memcache` | [`memcache.patch`](./scheme3-daemonset-disaggregated/memcache.patch) | [`memcache-a5-incremental.patch`](./scheme3-daemonset-disaggregated/memcache-a5-incremental.patch) | C++ `MmcSmemBmHelper` 打通 `host_shm:host_urma`、`host_shm:device_urma`、`host_shm:device_ub_rtp`、`host_shm:device_uboe` 双层协议的 Provider/Proxy 标志自动推导 |
| **[方案三](./scheme3-daemonset-disaggregated/)** | `vllm-ascend` | [`vllm-ascend.patch`](./scheme3-daemonset-disaggregated/vllm-ascend.patch) | [`vllm-ascend-a5-incremental.patch`](./scheme3-daemonset-disaggregated/vllm-ascend-a5-incremental.patch) | `MemcacheBackend` 在 A5 `daemonset` 灵衢协议下自动兜底注入 `ASCEND_LOCAL_COMM_RES={"version":"1.3"}` 并支持 `host_shm:device_urma` 懒初始化 |

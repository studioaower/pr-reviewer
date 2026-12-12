# A5 插件化适配架构与四大设计模式大白话详解（含未来 A6 / A7 / A8 零侵入扩展指南）

---

## 一、一句话讲明白：为什么要专门搞插件化设计模式？

在昇腾硬件快速迭代的背景下，集群里同时存在多代硬件：
- **A2 (`800I_A2` / 910B)**：机间走普通 RoCE 网卡，默认把缓存池嵌在推理进程里（`inprocess` 模式）；
- **A3 (`800I_A3` / 910C)**：机框内走高速 HCCS / `device_sdma` 总线，支持独立缓存池子进程（`standalone` 模式）；
- **A5 (`Ascend950` / `Ascend950-Pod16` 超节点)**：超节点内走新一代 **UnifiedBus (`device_urma / device_ub_rtp`)** 高速总线，跨超节点走 `device_uboe`，需要独立校验通信资源配置并开启后台异步自愈；
- **未来 A6 / A7 / A8**：后续还会引入光互连、CXL 内存池化等新协议与新拓扑。

### ❌ 旧 `PR !1847` 的反面做法（散弹式硬编码 Shotgun Surgery）
旧 `PR !1847` 为了让 A5 跑起独立内存池，直接在 **4 个核心主干文件**（`kv_cache_store.py`、`common.sh`、`lifecycle.py`、`standalone.py`）里到处塞 `if hardware in A5:`、`if self.is_a5_standalone:`。
**后果**：每来一代新卡（比如明年的 A6），就得把所有核心主干文件全部翻出来改一遍 `elif is_a6:`，既容易漏改出 Bug，又会把原本稳定的 A2/A3 老逻辑搞坏。

### 🏆 我们的做法（遵守“开闭原则”：对扩展新硬件开放，对修改主干代码封闭）
我们组合运用了 **4 个经典设计模式**，做到了：**接入 A5（以及未来的 A6/A7/A8）时，`lifecycle.py`、`kv_cache_store.py` 和 C++ 核心选宿器 `0` 行代码修改！**

---

## 二、四大设计模式配合全景图

```mermaid
classDiagram
    class LocalService["LocalService (3. 模板方法骨架)<br/>焊死固定四步: 解析模式 -> 校验双端配置 -> 拉起与自愈 -> 退役排空"]
    class HardwareProfileRegistry["HardwareProfileRegistry (2. 插件注册表)<br/>启动时自动扫描 profiles/ 文件夹 + 支持环境变量 JSON 热注入"]
    class HardwareKvProfile["HardwareKvProfile (1. 硬件策略卡片)<br/>声明支持模式 / 内存预算 / 协议白名单 / 环境变量规则"]
    class A2["A2_ROCE_PROFILE<br/>(仅 inprocess)"]
    class A3["A3_HCCS_PROFILE<br/>(device_sdma)"]
    class A5["A5_UB_PROFILE (独立插件 a5_ub_profile.py)<br/>(device_urma/ub_rtp/uboe + 后台异步自愈)"]
    class Future["未来 A6 / A7 / A8 插件<br/>(丢进文件夹即生效，主干 0 修改!)"]

    LocalService --> HardwareProfileRegistry : "按硬件型号查通讯录 (0 个 if/else)"
    HardwareProfileRegistry o-- HardwareKvProfile : "集中登记管理"
    HardwareKvProfile <|-- A2
    HardwareKvProfile <|-- A3
    HardwareKvProfile <|-- A5
    HardwareKvProfile <|-- Future
```

```mermaid
flowchart LR
    subgraph Cpp["方案二 C++ 存储控制面 (Ascend/memcache)：注册表 + 4. 优先级责任链模式"]
        Reg["DrainTopologyDomainRegistry<br/>(C++ 单例拓扑注册表)"]
        N1["第 1 顺位 (优先级 100)<br/>a5_ub_superpod 插件<br/>提取 A5 超节点编号，优先同超节点 UB 总线秒搬"]
        N2["第 2 顺位 (优先级 50)<br/>a3_hccs 策略<br/>提取同 A3 HCCS 高速机框域"]
        N3["第 3 顺位 (优先级 10)<br/>ipv4_subnet24 兜底策略<br/>提取同 /24 局域网子网就近搬运"]
        Reg --> N1 -->|"不匹配则顺延"| N2 -->|"不匹配则顺延"| N3
    end
```

---

## 三、四个设计模式逐个用大白话讲透

### 模式 1：策略模式（Strategy Pattern）—— 把硬件脾气印成标准“身份证卡片”
- **大白话比喻**：把每一代硬件不同的规矩（“能不能开独立池？”、“默认分 16GB 还是 0GB？”、“认哪些通信协议？”、“挂了要不要开后台线程自动拉活？”）统一印成格式一模一样的“身份证卡片”（`HardwareKvProfile`）。主程序只管按身份证上的格子办事，完全不用写 `if 是A5怎么干 else 怎么干`。
- **对应源码**：
  - Python 策略定义：`motor/node_manager/core/services/memcache/hardware_profile.py` 中的 `@dataclass(frozen=True) class HardwareKvProfile`
  - A5 策略实例：`motor/node_manager/core/services/memcache/profiles/a5_ub_profile.py` 中的 `A5_UB_PROFILE`
  - C++ 拓扑提取策略：`src/memcache/csrc/meta_service/mmc_ub_topology_plugins.h` 中的 `ExtractA5UbSuperPodDomain`

### 模式 2：注册表 + 插件自发现模式（Registry + Plugin Auto-Discovery）—— 像插 U 盘一样即插即用
- **大白话比喻**：主框架里放一本“总通讯录”（`HardwareProfileRegistry`）。写好 A5 的策略文件 `a5_ub_profile.py` 后，只要把它放进 `profiles/` 目录，程序一启动就会用 `pkgutil` 自动扫描目录把它登记进通讯录；甚至在现场联调新硬件（比如 A6 样机）时，连代码文件都不用改，直接注入一条环境变量 `MOTOR_EXTRA_HARDWARE_KV_PROFILES_JSON` 就能热加载新硬件策略！
- **对应源码**：
  - Python 自动扫描注册表：`HardwareProfileRegistry.discover_plugins()`（支持 `reload()` 幂等调用 `register_profiles()` 钩子）
  - C++ 编译期自注册器：`DrainTopologyDomainRegistry` + `DrainTopologyPluginRegistrar`（利用 C++ `inline const` 全局对象构造期自动向单例注册表登记，核心选宿代码 0 行改动）

### 模式 3：模板方法模式（Template Method Pattern）—— 焊死统一流水线骨架
- **大白话比喻**：不管你是 A2、A3 还是 A5，管理本地缓存池的标准动作永远是四步：**① 拍板运行模式 -> ② 核对配置文件与环境变量契约 -> ③ 启动子进程与健康巡检 -> ④ 退服时触发存储排空**。`LocalService` 把这四步主干流水线焊死，只在关键节点读取当前硬件卡片上的开关属性，既消灭了重复代码，又防止某一代硬件漏掉异常处理（比如旧 `PR !1847` 手滑删掉停机超时保护的事故）。
- **对应源码**：`motor/node_manager/core/services/memcache/lifecycle.py` 中的 `LocalService` 与 `HardwareKvProfile.validate_standalone_pair()`

### 模式 4：优先级责任链模式（Chain of Responsibility）—— C++ 存储选宿自动挑最近的高速路
- **大白话比喻**：方案二在 `Memcache` 存储引擎内部挑接盘机器时，注册表把所有拓扑识别插件按优先级排成一条队伍：**A5 超节点 UB 总线（100 分） -> A3 HCCS 机框（50 分） -> 同 `/24` 子网（10 分）**。退役节点过来时沿着链条往下问，谁先认出物理拓扑标签就按谁的距离圈优先就近搬家，认不出就自动滑到下一级兜底。
- **对应源码**：`src/memcache/csrc/meta_service/mmc_drain_affinity.h` 中的 `DrainTopologyDomainRegistry::ExtractDomain()`

---

## 四、未来接入下一代新硬件（如 A6）只需几步？

| 步骤 | 旧 `PR !1847` 硬编码架构 | 🏆 我们的插件化架构（方案二） |
| :--- | :--- | :--- |
| **1. Python 管控侧** | 翻开 `kv_cache_store.py`、`common.sh`、`lifecycle.py`、`standalone.py` 4 个主干文件逐一加 `elif is_a6` | 仅在 `profiles/` 目录新建 1 个 30 行的 `a6_profile.py`（或直接配环境变量 JSON），**存量主干文件 0 行修改** |
| **2. C++ 存储拓扑侧** | 修改 `MmcMetaManager` 核心选宿函数硬加分支 | 仅新建 1 个头文件用 `DrainTopologyPluginRegistrar` 注册拓扑提取函数，**核心选宿器 0 行修改** |
| **3. 回归风险** | 极高（主干分支膨胀，极易破坏 A2/A3/A5 既有逻辑） | **趋近于 0**（插件完全隔离，支持单测 `unregister` 干净卸载） |

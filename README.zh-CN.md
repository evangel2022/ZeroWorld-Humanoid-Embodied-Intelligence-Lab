<div align="center">

# ZeroWorld

## 零真实世界数据具身智能实验平台

**基于真实物理仿真的人形机器人与具身智能研究平台。**

[![版本](https://img.shields.io/badge/version-0.2.0--rc.3-blue?style=flat-square)](CHANGELOG.md)
[![状态](https://img.shields.io/badge/status-release%20candidate-orange?style=flat-square)](#当前能力与已知限制)
[![MuJoCo](https://img.shields.io/badge/physics-MuJoCo%203.3.7-5aa469?style=flat-square)](#技术架构)
[![React](https://img.shields.io/badge/UI-React%2019%20%C2%B7%20TypeScript%20%C2%B7%20Three.js-3178c6?style=flat-square)](#技术架构)
[![运行方式](https://img.shields.io/badge/runtime-%E6%9C%AC%E5%9C%B0%E4%BC%98%E5%85%88%20%C2%B7%20CPU%20%E7%89%A9%E7%90%86-informational?style=flat-square)](#技术架构)
[![许可证](https://img.shields.io/badge/license-Apache--2.0-blue?style=flat-square)](#参与贡献安全与许可证)

![ZeroWorld 仿真实验室 —— Unitree H1 人形机器人在真实 MuJoCo 物理运行中自主站立（FREE STANDING · REAL PHYSICS · MuJoCo 3.3.7 · no gantry · physics-computed pose；STANDING 徽章）](docs/images/readme/hero-humanoid.png)

*真实系统截图 —— Simulation Lab 全屏 3D 视口。Unitree H1 正在真实 MuJoCo 3.3.7 物理运行中自主站立：**无龙门架、无外部支撑、无脚本化姿态**，姿态完全由物理计算得出。`STANDING` · `assist 0.0 N`。*

**作者：Lei Meng** · **联系邮箱：[evangel2022@163.com](mailto:evangel2022@163.com)**

[GitHub 仓库](https://github.com/evangel2022/ZeroWorld-Humanoid-Embodied-Intelligence-Lab) · [English](README.md) · **中文**

</div>

---

> **ZeroWorld 是一个本地优先的人形机器人仿真与具身智能实验平台。**
> 它把六页 React/TypeScript 研究工作台、一个本地 Core Runtime，以及可选的 **MuJoCo 3.3.7 真实 CPU 物理** 栈整合在一起，面向 Unitree H1 人形机器人提供：自主站立、基于合成传感器的状态估计、动态平衡实验，以及实验性的恢复迈步（Recovery Stepping）。
>
> **一句话说明真实状态：** 真实物理与自主站立是真实、可复现的；**REAL TRAINING 尚未实现**（没有 RL、没有任何模型权重），**不控制真实机器人硬件**；恢复迈步是**实验性能力，默认关闭**。所有失败——跌倒、worker 崩溃、缺少 MuJoCo——都会如实报告为失败，绝不包装成成功。详见[当前能力与已知限制](#当前能力与已知限制)。

---

## 目录

- [ZeroWorld 是什么？](#zeroworld-是什么)
- [我们正在解决哪些痛点？](#我们正在解决哪些痛点)
- [产品界面展示](#产品界面展示)
- [3D 人形机器人](#3d-人形机器人)
- [MuJoCo 真实物理仿真](#mujoco-真实物理仿真)
- [自主站立与动态平衡](#自主站立与动态平衡)
- [实验与评估系统](#实验与评估系统)
- [技术架构](#技术架构)
- [快速安装与运行](#快速安装与运行)
- [当前能力与已知限制](#当前能力与已知限制)
- [后续计划（0.2.1）](#后续计划021)
- [参与贡献、安全与许可证](#参与贡献安全与许可证)
- [作者与联系方式](#作者与联系方式)

---

## ZeroWorld 是什么？

ZeroWorld 面向具身智能研究中最现实的一道门槛：**没有昂贵的人形机器人，能不能认真做平衡控制实验？**

它给出的答案是：一台普通电脑 + 一块 CPU + 一个真实物理引擎。项目内置 Unitree H1 的 MuJoCo 模型，通过"浏览器 UI ↔ 本地 Node 桥接 ↔ Python worker ↔ MuJoCo"的真实执行链路，把站立、自由落体、自主站立、动态平衡这些场景跑起来；每一步的姿态、接触、足底力、估计量、控制量与落脚记录都来自实际仿真状态，而不是动画。

同时，ZeroWorld 把通常散落在多个脚本里的环节收进同一个本地工作台：

- **Simulation Lab**：3D H1 视口 + 关节检查器 + Mock 预览 / Real physics（MuJoCo）场景；
- **Environment Studio**：地形预设、摩擦/坡度/初值/扰动配置与 3D 地形预览；
- **Training Center / Evaluation Center / Experiments / Dashboard**：**MOCK** 的训练预览、评估预览、实验与运行记录、总览。

需要明确的是：**ZeroWorld 不是"已训练好的行走机器人"，也不是完整的强化学习平台。** Training Center 是 MOCK 预览（不执行 PPO/RL，不产生权重）；Evaluation Center 是 MOCK 评估（无真实评估后端）；本版本不控制真实机器人硬件。它的价值在于：**一个诚实、可复现、可测量的人形机器人平衡研究底座**——真实物理是真的，限制也是真的。

---

## 我们正在解决哪些痛点？

具身智能的门槛不只在于算法，还在于"开始做实验"和"相信结果"这两件事。ZeroWorld 针对下面几个真实痛点做了设计：

| 研发痛点 | ZeroWorld 的应对方式 |
|---|---|
| 具身智能开发往往依赖昂贵的人形机器人和硬件条件 | **本地化的 MuJoCo 人形仿真**：完整 H1 模型在 CPU 上运行，一台笔记本即可开始，无需真机。 |
| 真实机器人实验成本高、周期长、难以复现 | **可脚本化、可重复的物理实验**：确定性种子、固定步长、版本化场景、JSON 结果记录，以及按种子参数化的推挤方向/幅值/传感器延迟/噪声/故障实验。 |
| 很多仿真演示只有画面，缺少可验证的物理执行链路 | **真实物理执行 + worker/bridge 集成**：浏览器经 loopback 调用本地 Node bridge，再驱动 Python worker 与 MuJoCo；遥测、接触、足底力、辅助力、落脚记录都取自实际仿真状态。 |
| 机器人平衡实验缺少可量化的遥测与可重复的测试条件 | **状态估计、遥测与平衡实验**：分层界面（Ground Truth / SYNTHETIC_SENSOR / ESTIMATE / CONTROLLER / 实际结果）、CoM–CoP–捕获点读数、跌倒检测，以及预注册的推挤/延迟矩阵与公开边界。 |
| 仿真、实验与评估结果分散在不同工具里 | **一体化的仿真、环境、训练与评估界面**：Simulation Lab、Environment Studio、Training Center、Evaluation Center、Experiments 与 Dashboard 通过统一的本地 Core Runtime 串联。 |

ZeroWorld **不宣称已经解决了整个行业的问题**。它是一个克制、诚实的研究工具：**帮助**研究者以真实物理、可测遥测和清晰边界去探索人形机器人平衡；没有实现的能力会被明确标注为"未实现"，而不是被演示效果掩盖。

---

## 产品界面展示

以下截图全部是 `0.2.0-rc.4` 当前版本在本地运行时的**真实界面截图**：凡是真实物理页面，均连接了正在运行的 MuJoCo worker；凡是 MOCK 页面，界面自身都带有 `MOCK` / `Preview data` 标注。没有拼图、没有 AI 生成的假界面、没有外部图片。

### Dashboard 总览

![ZeroWorld Dashboard](docs/images/readme/dashboard.png)

*Dashboard —— 工作台总览：实验统计、机器人参考机体卡、共享 3D 预览视口、仿真状态与实验概览。Dashboard 数据是确定性的 MOCK 展示数据，标注为 `Preview data`。*

### Simulation Lab

![ZeroWorld Simulation Lab](docs/images/readme/simulation-lab.png)

*Simulation Lab —— 3D 视口 + 19 关节检查器（逐关节角度驱动）、相机预设与运行日志。默认 `Mock preview` 引擎播放确定性预览；切换到 `Real physics · MuJoCo` 后进入由 worker 驱动的真实物理场景。*

### 自主站立（Free Standing）

![ZeroWorld Free Standing 结果](docs/images/readme/free-standing.png)

*Real physics → `Free standing` —— 10 s 自主平衡运行（5000 步 MuJoCo，步长 0.002 s）。结果：`STANDING — free-standing success`，最大 |pitch| 1.80°、最大 |roll| 0.02°、CoM 最大偏离 4.5 mm、踝关节最大力矩 39.1 N·m、饱和 0、**assist 0.0 N**——balance-pd，无龙门架、无外部支撑。对应的 3D 视口即首屏主视觉。*

### 动态平衡（Dynamic Balance）

![ZeroWorld 动态平衡 —— 带估计叠加层的 3D 视口](docs/images/readme/dynamic-balance.png)

*Real physics → `Dynamic balance` —— 3D 视口叠加实时估计层：CoM（橙）、支撑多边形与足部接触（青）、CoP 圆环与捕获点。传感器为 `SYNTHETIC_SENSOR`；控制器只消费独立估计结果（`ESTIMATED`，从不读取 Ground Truth）；无龙门架、无固定根、无辅助力。20 ms 合成延迟下 10 s 站立：`STANDING`，步数 0，assist 0.0 N。*

![ZeroWorld 动态平衡 —— 分层遥测](docs/images/readme/dynamic-balance-telemetry.png)

*同一次运行的分层遥测：`GT`（物理引擎真值）· `SYNTHETIC_SENSOR`（IMU / 接触 / 力，非真值）· `ESTIMATE`（姿态、CoM、CoM 速度、捕获点、支撑域、CoP）· `CONTROLLER`（状态机、摆动脚、捕获点参考、关节力矩、饱和）· `ACTUAL RESULT`（落脚记录：方向、计划/实际落点、误差、抬脚高度、接触、成功）。*

### Environment Studio

![ZeroWorld Environment Studio](docs/images/readme/environment-studio.png)

*Environment Studio —— 地形预设（实验室平地 / 户外碎石 / 冰面 / 倾斜坡道）、摩擦/坡度/初值/扰动控制、已保存环境，以及带 H1 的 3D 地形预览。环境配置属于预览/视觉状态；真实物理场景使用固定的 MJCF 模型。*

### Evaluation Center

![ZeroWorld Evaluation Center](docs/images/readme/evaluation-center.png)

*Evaluation Center —— 基线指标与对比视图，以及确定性的 **MOCK** 评估运行（按 seed 生成的 fixtures，右下角可见 completed 状态）。没有真实评估后端；所有数值均标注 `MOCK` / `Preview data`。*

### 更多页面

| Training Center（MOCK） | Experiments |
|---|---|
| ![ZeroWorld Training Center](docs/images/readme/training-center.png) | ![ZeroWorld Experiments](docs/images/readme/experiments.png) |

*Training Center 是 **MOCK** 训练预览：PPO 风格表单、进度计时器、fixtures 与 checkpoint 元数据——页面自己写明"No model is trained and no backend is attached"。Experiments 是实验/运行索引，支持详情、对比与 JSON/CSV 导出。*

---

## 3D 人形机器人

- **真实模型，而非示意图**：Unitree H1 的 MuJoCo Menagerie 描述（BSD-3-Clause）。共享 3D 视口使用 Meshopt 压缩的 GLB（1.78 MB），**19 个关节、286,408 个三角面、21 个部件**，是当前版本实际渲染并随关节角驱动的模型。
- **交互能力**：前 / 侧 / 顶 / 等轴测四种相机预设，拖拽环绕、右键平移、滚轮缩放，`R` 复位；支持关节选中与高亮、关节联动示意、地形渲染；切换页面时共享视口状态保持一致。
- **与物理联动**：在 dynamic-balance 场景中，3D 机体的**根位姿**（pelvis 位置与四元数朝向）随 MuJoCo 实时同步，并叠加 CoM、CoP、捕获点、支撑多边形与足部接触标记；在 free-stand / stand / drop 场景中同步关节角（其余场景的根位姿同步尚未实现，见已知限制）。
- **主视觉**：首屏 `hero-humanoid.png` 是 Simulation Lab 全屏 3D 视口的真实截图——H1 在真实物理中自主站立，画面顶部可见 `FREE STANDING · REAL PHYSICS · MuJoCo 3.3.7 · no gantry · physics-computed pose` 与 `STANDING` 徽章。

> 唯一性说明：零真实世界数据（Zero-Real-World-Data）——本项目不采集、不训练真实世界数据；3D 资产来自公开的 Unitree H1 机器人描述（BSD-3-Clause），不是"真实机器人实拍"。

---

## MuJoCo 真实物理仿真

**执行链路（全部本地）：**

```
浏览器（React UI · Three.js 视口 · 遥测面板）
        │  HTTP · http://127.0.0.1:8787（仅 loopback）
        ▼
simulation/worker_bridge.mjs —— Node.js 桥接
  /health · /sim/start · /sim/state · /sim/pause · /sim/resume · /sim/cancel
  /sim/result · /worker/restart · /shutdown   （输入清洗、同一时刻只跑一个 run）
        │  NDJSON · stdin / stdout
        ▼
simulation/mujoco_worker.py —— Python 3.12 worker
  MuJoCo 3.3.7 · simulation/models/h1_stand.xml · 19 个扭矩电机
  balance-pd（free-stand）· SYNTHETIC_SENSOR → ESTIMATED → 捕获点控制器
```

- **模型**：无网格（mesh-free）的 H1 MJCF 模型——26 qpos / 25 qvel / 19 个扭矩电机，51.44 kg，1.81 m；足部为接触胶囊，地面摩擦与接触参数固定。
- **场景**：
  - `stand` —— **legacy，带已披露的虚拟龙门架（ASSISTED）**，仅作对比，不是自由站立结果；
  - `drop` —— 自由落体 + 触地，无控制器；
  - `free-stand` —— `balance-pd`：关节 PD + 重力补偿 + 踝部 CoM/CoP 反馈 + 跌倒检测，**无龙门架 / 无固定根 / 无辅助力**；
  - `dynamic-balance` —— 合成传感器 → 独立状态估计 → 捕获点踝反馈 + 估计状态重力补偿 + 静态前馈；默认关闭实验性恢复迈步。
- **如实标注**：每一步都带 `REAL_PHYSICS_SIMULATION` 标记；结果里记录 `assistApplied`、接触数、足底力、最大俯仰/横滚、跌倒时间与原因；`assist 0.0 N` 在 free-stand / dynamic-balance 中是硬性要求。
- **外部推挤**：通过 `xfrc_applied` 在预定时间窗（默认 t=1.0 s 起 0.1 s，作用于 pelvis）施加的外力，是扰动而不是支撑，并在界面与结果中报告。
- **错误路径**：worker 中途被杀 → run `failed / WORKER_EXITED`，不产生结果；模型加载失败 → 503 + 显式 `modelError`；bridge 未启动 → "Real physics unavailable" 且 Run 按钮禁用——任何情况下都不会伪造成功。
- **桥接安全**：仅绑定 `127.0.0.1`；浏览器 CORS 默认只允许本地预览源 `http://127.0.0.1:4173` / `http://localhost:4173`（可用 `ZW_SIM_ORIGIN` 显式覆盖）；非 loopback 的 `Host` 头返回 403；外源 POST / 预检返回 403；输入全部清洗。无账号、无云端、无分析、无遥测。

---

## 自主站立与动态平衡

### 自主站立（`free-stand` · `balance-pd` · 无龙门架）

| 项目 | 实测结果 |
|---|---|
| 站立时长 | 300 s 连续站立（历史实验）；本轮 10 s 回归：最大 pitch 1.80°、CoM 偏离 4.52 mm、踝力矩 39.12 N·m、饱和 0、assist 0.0 N |
| 推挤恢复 | 50 N / 100 N（0.1 s ±x）可恢复；边界 ≈170 N 稳定 / 180 N 跌倒 |
| 侧向推挤 | 400 N / 500 N 跌倒（如实报告） |
| 持续推挤 | 30 N × 2 s 稳定；40 N × 2 s 跌倒 |

### 动态平衡（`dynamic-balance` · 合成传感器 + 独立估计）

- **传感器**：`SYNTHETIC_SENSOR` —— 100 Hz IMU（加计/陀螺）、100 Hz 接触/CoP、500 Hz 编码器；支持噪声、延迟与故障注入（accel bias step、contact dropout 等）。
- **估计器**：`ESTIMATED` —— Mahony 风格姿态 + 陀螺零偏估计、站姿锚定的运动学 CoM、低通 CoM 速度、捕获点、支撑多边形与 CoP。**从不读取 MuJoCo 真值**（静态检查证明）；异常时质量降级并安全回退；真值只用于评分与显示，并标注 `GT`。
- **控制器**：捕获点踝反馈（`k_cp 1200`）+ PD（`kp 600 / kd 40`）+ 估计状态重力补偿 + 静态前馈，带跌倒检测与分层遥测。
- **实测（估计状态控制器）**：
  - 60 s 站立（0 ms 延迟）：最大 pitch 2.99°，饱和 0 %；
  - 前/后向脉冲恢复 ≈100 N 边界（125 N 起跌倒）；
  - 侧向 150–350 N 恢复 8/10 次（400 N 能站但不收敛）；
  - 姿态初值 6/6；随机推挤 5/5；
  - **80 ms 感知延迟会失稳**；stepping OFF 时 ≤40 ms 稳定，stepping ON 时 ≤20 ms 稳定；
  - **60 s 站立足底接触内踝部位移**：0 ms 延迟 0.335 m，20 ms 名义延迟 1.827 m（目标 ≤0.15 m，**未达标**）；
  - 持续前推 30–50 N × 2 s 会跌倒。
- **能力边界**：**估计状态控制器的权限低于 Ground Truth 实验版本**（前推 ≈100 N vs 170 N）——因为 dynamic balance 用的是带噪声、带延迟的合成传感器，且没有龙门架。这是设计使然，不是隐藏的差距。

### 实验性恢复迈步（Recovery Stepping，**默认关闭**）

- **已实现**：捕获点触发 + 去抖、足底支撑域、前/后/侧向 IK 摆动腿落点、基于接触的落地判定、落地保持、单步记录、成功判定（落地 ∧ 误差 ≤80 mm ∧ 0.35 s 后仍站立）。
- **实测（20 ms 名义延迟配对实验）**：21 planned / 18 landed / 10 good landing（**47.6 %**）/ 6 success（占 landed 的 **33.3 %**）；**ON 相对 OFF 没有正向收益**，反而让 3 个本可被踝策略恢复的推挤跌倒；有 1 次试验连续 2 个成功步，但最终仍跌倒。
- **结论**：能落脚，还不能可靠恢复。默认 OFF，界面提供 "experimental — default off" 复选框供研究试跑。**它不达到预注册目标**，详见已知限制。

---

## 实验与评估系统

- **实验/运行记录（Experiments）**：实验索引支持搜索、筛选、排序、新建、复制、归档、删除与对比；可导出 JSON / CSV；详情页包含配置、运行历史（来源标签 `MOCK runtime` / `Legacy preview`）、曲线与评估摘要。运行记录来自本地 Core Runtime，不依赖后端。
- **本地 Core Runtime**：与框架无关的 TypeScript 运行时——任务生命周期状态机、调度器、事件/日志、结果与产物元数据、持久化、多标签页 leader 租约与恢复；被中断的运行会恢复为 `FAILED (RECOVERY_INTERRUPTED)`，绝不伪装完成；产物只是元数据（`hasWeights: false`）。
- **训练中心（MOCK）**：PPO 风格表单（学习率、激活、γ、GAE λ…）、奖励权重、进度计时器、日志、checkpoint 元数据与运行历史。**不执行 RL/PPO、不采集 rollout、不产生权重**——界面明确写出 "No model is trained and no backend is attached"。
- **评估中心（MOCK）**：基线选择、核心指标、稳定性/生存指标、多 seed 确定性 MOCK 评估（按 seed 的 fixtures）、对比与 JSON/CSV 导出；legacy 评估任务面板标注 `Not connected`——没有真实评估后端。
- **可复现性**：确定性 seed、固定步长（0.002 s）、固定场景参数，结果 JSON 记录完整 outcome（`standing` / `fallen` + fallTimeS + fallReason + 遥测）；P1 配对实验的失败样本全部保留，未删除。

---

## 技术架构

只列出实际使用的技术。所有组件都在本机运行。

| 层 | 技术 | 职责 |
|---|---|---|
| 界面 | **React 19** · **TypeScript 5.8** · **Three.js r187** · Vite 6 | 六页研究工作台、共享 H1 3D 视口、分层遥测面板 |
| 本地 Core Runtime | TypeScript（与框架无关） | 任务状态机、调度、事件/日志、结果、产物元数据、持久化、多标签页租约、恢复 |
| Worker 桥接 | **Node.js**（内置 `http`、`child_process`） | 本地 loopback HTTP API（`127.0.0.1:8787`）、输入清洗、单 run、worker 生命周期 |
| 物理 worker | **Python 3.12**（NDJSON stdin/stdout） | 加载 MJCF 模型、推进 MuJoCo、回传状态帧、处理 reset / cancel / shutdown |
| 物理引擎 | **MuJoCo 3.3.7**（CPU） | 刚体动力学、接触、执行器、外部推挤（`xfrc_applied`） |
| 平衡栈 | Python（`sensor_model`、`state_estimator`、`balance_controller`、`dynamic_balance_controller`、`h1_stance`、`dyn_sim`） | 合成传感器、独立状态估计、平衡控制器、恢复迈步、实验脚本 |
| 测试 | Vitest · Playwright · Python / Node 测试套件 | 297 个单元测试、70 个 E2E、仿真与桥接检查 |

**目录结构（公开快照相关部分）：**

```
src/                 React UI + 本地 Core Runtime（core/ · lib/ · pages/ · components/ · test/）
simulation/          MuJoCo 模型、worker、bridge、控制器、传感器、估计器、实验与测试
public/models/h1/    Unitree H1 Meshopt GLB + LICENSE / README（BSD-3-Clause）
e2e/                 11 个 Playwright spec（六页面流程、3D、真实物理、free-stand、dynamic-balance）
docs/images/readme/  README 使用的真实界面截图（10 张）
README.md · README.zh-CN.md · LICENSE · CHANGELOG.md · CONTRIBUTING.md · SECURITY.md · THIRD-PARTY-NOTICES.md
```

> 说明：内部工程报告、测试记录、审计材料与内部工具脚本**不进入公开仓库**；`docs/` 下仅公开 `docs/images/readme/` 的展示图片。完整的工程证据由项目所有者本地留存。

---

## 快速安装与运行

**环境要求：** Node.js 20+（实测 26.13.0）、npm 10+、Chromium 系浏览器。真实物理另需 Python 3.12 + MuJoCo 3.3.7 + NumPy 的项目本地 `.venv-mujoco`（仅 CPU，无需 GPU）。已在 Windows 11 验证；Linux / macOS 未验证。

### 1. 运行应用（MOCK 产品面，无需任何后端）

```powershell
npm ci                # 按 package-lock.json 安装（公共 npm registry；无 postinstall）
npm run dev           # 开发服务器 → http://127.0.0.1:5173
npm run build         # tsc --noEmit && vite build → dist/
npm run preview       # 生产预览 → http://127.0.0.1:4173
```

打开 `http://127.0.0.1:4173/`。六个页面无需后端即可使用；MOCK 页面都有明确标注。

### 2. 启用真实 MuJoCo 物理（可选，本地）

创建项目本地 Python 环境（或使用自己的 Python 3.12 环境）：

```powershell
py -3.12 -m venv .venv-mujoco
.\.venv-mujoco\Scripts\python.exe -m pip install mujoco==3.3.7 numpy
# simulation/requirements.txt 记录了构建机使用的运行时包
```

然后启动本地桥接（保持该终端运行）：

```powershell
node simulation/worker_bridge.mjs    # → http://127.0.0.1:8787（仅 loopback）
```

界面操作：**Simulation Lab → Engine 选 `Real physics · MuJoCo` → Check worker → 显示 `Worker connected` → 选择场景 → Run**。
停止桥接：`Ctrl+C`，或 `POST http://127.0.0.1:8787/shutdown`。
没有 bridge 时，界面会明确显示 "Real physics unavailable" 并禁用 Run 按钮——绝不会伪造结果。

> `.venv-mujoco` 不随仓库提交，请在本机重建。`ZW_PYTHON` 可让 bridge 指向其它 Python；`ZW_SIM_PORT` 修改 bridge 端口（默认 8787）；`ZW_SIM_ORIGIN` 覆盖 CORS 白名单。

### 3. 测试

```powershell
npm run typecheck                     # tsc --noEmit
npm run test                          # Vitest —— 33 个文件 / 297 个测试
npm run test:e2e                      # Playwright（Chromium，workers 1）—— 70 个测试，约 20 分钟
npm run real-sim:model                # H1 模型不变量检查
npm run real-sim:smoke                # bridge 协议（stand / drop / 关节控制，24 项）
npm run free-stand:check              # 自主站立：静态 / 100 N 恢复 / 400 N 跌倒
npm run free-stand:smoke              # free-stand bridge（11 项）
npm run dynamic-balance:check         # 传感器 → 估计器 → 控制器（10 项）
npm run dynamic-balance:validate      # 状态估计验证
npm run dynamic-balance:smoke         # bridge 级动态平衡（14 项）
node simulation/test_bridge_security.mjs   # CORS / Host 加固（11 项）
node simulation/test_worker_crash.mjs      # worker 被杀 → WORKER_EXITED → 重启（14 项）
```

真实物理 E2E 会自行在 8787 端口启动 bridge；缺少 `.venv-mujoco` 时这些测试会被跳过。Playwright 使用本机已安装的 Chromium，新机器上可先执行一次 `npx playwright install chromium`。`capture` / `*:evidence` 属于内部证据工具脚本，不在公开仓库快照内。

---

## 当前能力与已知限制

**版本状态：`0.2.0-rc.4` 发布候选** —— 本地评估用版本，不是生产发布，未发布到 npm 或任何 registry。

| 模块 | 引擎 / 数据 | 状态 |
|---|---|---|
| 六个页面（Dashboard、Simulation Lab、Training Center、Environment Studio、Evaluation Center、Experiments） | React UI + 本地 Core Runtime | ✅ 可运行 |
| Simulation Lab — Mock preview | 确定性 `mock-simulation` 预览 | ✅ MOCK（有标注） |
| Simulation Lab — Real physics | MuJoCo 3.3.7 CPU，经 worker + bridge → `REAL_PHYSICS_SIMULATION` | ✅ 本地可运行（可选） |
| ↳ `stand` | legacy 虚拟龙门架 | ✅ 可运行 —— **ASSISTED**，不是自由站立结果 |
| ↳ `drop` | 自由落体 + 触地 | ✅ 可运行 |
| ↳ `free-stand` | balance-pd，无龙门架、无辅助 | ✅ 真实物理，已实测 |
| ↳ `dynamic-balance` | SYNTHETIC_SENSOR → ESTIMATED → 捕获点控制器 | ✅ 真实物理（估计状态），已实测 |
| ↳ Recovery Stepping | 实验性 | ⚠️ **PARTIAL，默认关闭** |
| Training Center | MOCK training 引擎（fixtures、checkpoint 元数据） | ✅ 可运行 —— **无真实训练、无权重** |
| Evaluation Center | MOCK evaluation 引擎（按 seed 的 fixtures） | ✅ 可运行 —— **无真实评估后端** |
| Environment Studio | 地形预设 + 3D 预览 | ✅ 预览 / 视觉状态 |
| Experiments | 实验与运行记录、结果、元数据 | ✅ 可运行 |
| **REAL TRAINING**（RL / PPO、策略学习） | — | ❌ **未实现** |
| **真实机器人硬件控制** | — | ❌ **未实现** |
| 真实评估后端、云端服务、账号、遥测 | — | ❌ 未实现（本地优先设计） |

**必须知道的限制：**

- **恢复迈步（Recovery Stepping）未达到目标，默认 OFF。** 20 ms 延迟配对实验中：落地 18/21，但合格落地仅 10/21（47.6 %），落地后恢复 6/18（33.3 %）；stepping ON 相对 OFF 没有正向收益，反而让 3 个本可站立的推挤跌倒。界面把它作为实验性复选框提供，不要依赖它来恢复。
- **站立过程存在一定蠕动。** 60 s 站立中足底接触内的踝部位移：0 ms 延迟 0.335 m，20 ms 名义延迟 1.827 m（预注册目标 ≤0.15 m，**未达标**）。机器人不会跌倒或滑走（最大 pitch 3–4.4°），但它不是一个完全静止的站立控制器。
- **80 ms 感知延迟超出稳定包络。** 动态平衡在 80 ms 合成延迟下会跌倒；stepping OFF 时稳定上限约 40 ms，stepping ON 时约 20 ms。界面仍保留 80 ms 选项（诚实压力测试）——它会跌倒。
- **动态平衡的估计状态控制器弱于 Ground Truth 版本。** 前/后向脉冲边界 ≈100 N（GT 的 free-stand 控制器 ≈170 N）；持续前推 30–50 N × 2 s 会跌倒。这符合预期：dynamic balance 使用的是带噪声、带延迟的合成传感器，且没有龙门架。
- **Firefox / Safari 与真实 GPU 下的动态平衡帧率尚未验证。** 只测过 Chromium；headless SwiftShader 下 dynamic-balance 页面为 5–8 fps；真实 GPU 的该页面帧率仍待测量；Linux / macOS 也未验证。另有一个已知的 Chromium `SVGDocumentExtensions` 堆增长问题（约 130 KB/次页面切换）本轮未重测。
- **REAL TRAINING 尚未实现。** Training Center 是 MOCK 预览：不执行 RL/PPO、不采集 rollout、不产生权重或策略；checkpoint 清单只是元数据。
- **真实机器人硬件控制尚未实现。** 没有硬件链路、没有真机驱动，也不宣称任何 sim-to-real 迁移。
- **许可证（Apache-2.0）与第三方边界。** ZeroWorld 的自有代码与文档采用 **Apache License 2.0**（Copyright 2026 Lei Meng，见 [`LICENSE`](LICENSE)）。第三方组件与资产**不**随 Apache-2.0 重新许可，仍遵循各自许可证：Unitree H1 模型为 **BSD-3-Clause**、MuJoCo 为 **Apache-2.0**（本地使用、不随包分发）、JavaScript 依赖为 MIT / ISC 等（见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)）。
- 其它已披露限制：`stand` 场景是 ASSISTED（虚拟龙门架），不能当作自由站立结果；根位姿视觉同步目前只在 dynamic-balance 场景实现；估计器的 yaw 不可观测；CoM 估计锚定在初始站姿，足底滑动可能带来偏差直到下一次接触；`npm audit` 的 3 条告警来自仅开发期使用的测试工具依赖（不在生产 bundle 中）。

---

## 后续计划（0.2.1）

计划而非承诺，不设日期：

1. 恢复迈步可靠化：抬脚前重心侧移 / 收窄站距、hip-yaw 辅助侧向落点、落地后角动量控制、多步规划；
2. 降低站立蠕动（速度估计、滤波、死区、滑移感知参考）；
3. 80 ms 延迟补偿；
4. 持续前推能力；
5. 估计器故障 + 大推挤的闭环试验；真实 worker 崩溃的 UI E2E；
6. 真实 GPU 下 dynamic-balance 帧率测量；Firefox / Safari 验证；SVG 堆问题重测；
7. 升级测试工具链（清理 dev-only 的 `npm audit` 告警）；

---

## 参与贡献、安全与许可证

- [CONTRIBUTING.md](CONTRIBUTING.md) —— 贡献指南与项目不变式（不混用 MOCK / REAL_PHYSICS / REAL_TRAINING；不伪造物理结果；不把真值喂给估计器；保留历史）。
- [SECURITY.md](SECURITY.md) —— 本地优先的安全姿态：仅 loopback 的 bridge、CORS 白名单、无凭据、无遥测；以及私下报告问题的方式。
- [CHANGELOG.md](CHANGELOG.md) —— 发布候选历史（`0.2.0-rc.1` → `0.2.0-rc.4`）。
- [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) —— 第三方组件与许可证。Unitree H1 资产为 **BSD-3-Clause**（MuJoCo Menagerie `unitree_h1`），许可证随附于 [`public/models/h1/LICENSE`](public/models/h1/LICENSE)。
- [NOTICE](NOTICE) —— Apache-2.0 发布的版权（`Copyright 2026 Lei Meng`）与第三方归属声明。
- **许可证：** ZeroWorld 的自有代码与文档采用 **Apache License 2.0** — Copyright 2026 Lei Meng（完整 Apache-2.0 文本见 [`LICENSE`](LICENSE)；版权与第三方归属见 [`NOTICE`](NOTICE)）。第三方组件与资产**不**随 Apache-2.0 重新许可，保留各自许可证：Unitree H1 模型 **BSD-3-Clause**（[`public/models/h1/LICENSE`](public/models/h1/LICENSE)）、MuJoCo **Apache-2.0**（仅本地、不随包分发）、JavaScript 依赖 MIT / ISC 等（见 [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md)）。

---

## 作者与联系方式

<div align="center">

### Lei Meng

**ZeroWorld 创建者与维护者**

📧 **邮箱：** [evangel2022@163.com](mailto:evangel2022@163.com)

项目：**ZeroWorld — 零真实世界数据具身智能实验平台（Zero-Real-World-Data Embodied Intelligence Lab）**

[GitHub：evangel2022/ZeroWorld-Humanoid-Embodied-Intelligence-Lab](https://github.com/evangel2022/ZeroWorld-Humanoid-Embodied-Intelligence-Lab)

*问题、合作或研究交流，请联系：[evangel2022@163.com](mailto:evangel2022@163.com)*

</div>

---

<div align="center">

[English](README.md) · **中文** · [GitHub 仓库](https://github.com/evangel2022/ZeroWorld-Humanoid-Embodied-Intelligence-Lab)

<sub>ZeroWorld 0.2.0-rc.4 · 发布候选 · 本地评估版本 · 作者 Lei Meng · evangel2022@163.com</sub>

</div>

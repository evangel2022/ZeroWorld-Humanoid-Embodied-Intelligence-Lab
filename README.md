<div align="center">

# ZeroWorld

### Zero-Real-World-Data Embodied Intelligence Lab

**A Physics-Driven Humanoid Simulation and Embodied Intelligence Research Platform.**

[![Version](https://img.shields.io/badge/version-0.2.0--rc.3-blue?style=flat-square)](CHANGELOG.md)
[![Status](https://img.shields.io/badge/status-release%20candidate-orange?style=flat-square)](#project-status)
[![MuJoCo](https://img.shields.io/badge/physics-MuJoCo%203.3.7-5aa469?style=flat-square)](#technical-architecture)
[![React](https://img.shields.io/badge/UI-React%2019%20%C2%B7%20TypeScript%20%C2%B7%20Three.js-3178c6?style=flat-square)](#technical-architecture)
[![Runtime](https://img.shields.io/badge/runtime-local%20first%20%C2%B7%20CPU%20physics-informational?style=flat-square)](#technical-architecture)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue?style=flat-square)](#contributing-security--license)

![ZeroWorld Simulation Lab — Unitree H1 humanoid holding an autonomous free-standing balance in a real MuJoCo physics run (FREE STANDING · REAL PHYSICS · MuJoCo 3.3.7 · no gantry · physics-computed pose; STANDING badge)](docs/images/readme/hero-humanoid.png)

*Real system screenshot — Simulation Lab, fullscreen 3D viewport. The Unitree H1 is balancing autonomously in a real MuJoCo 3.3.7 physics run: **no gantry, no external support, no scripted pose**; the pose is computed by physics. `STANDING` · `assist 0.0 N`.*

**Created by Lei Meng** · **Contact: [evangel2022@163.com](mailto:evangel2022@163.com)**

[GitHub Repository](https://github.com/evangel2022/ZeroWorld-Humanoid-Embodied-Intelligence-Lab) · **English** · [中文](README.zh-CN.md)

</div>

---

> **ZeroWorld is a local-first research workstation for humanoid simulation and embodied-intelligence experiments.**
> It combines a six-page React/TypeScript UI, an integrated local runtime, and an optional **real MuJoCo 3.3.7 CPU physics** stack for the Unitree H1 humanoid — autonomous free standing, synthetic-sensor state estimation, dynamic balance experiments, and experimental recovery stepping.
>
> **Honest status in one line:** real physics and free standing are real and reproducible; **REAL TRAINING is not implemented** (no RL, no model weights), **no real robot hardware is controlled**, and recovery stepping is **experimental, off by default**. Everything that fails — a fall, a worker crash, missing MuJoCo — is reported as a failure, never as a success. See [Project status](#project-status) and [Known limitations](#known-limitations).

---

## Table of Contents

- [Why ZeroWorld?](#why-zeroworld)
- [Explore ZeroWorld](#explore-zeroworld)
- [Core capabilities](#core-capabilities)
- [Measured results at a glance](#measured-results-at-a-glance)
- [Technical architecture](#technical-architecture)
- [Quick start](#quick-start)
- [Project status — what is real, what is MOCK, what is not implemented](#project-status)
- [Known limitations](#known-limitations)
- [Roadmap (0.2.1)](#roadmap-021)
- [Contributing, security & license](#contributing-security--license)
- [Author](#author)

---

## Why ZeroWorld?

Embodied AI work is hard to start and hard to trust. ZeroWorld is designed to lower the entry barrier for **humanoid balance research on a single PC** and to keep every claim tied to a reproducible computational run.

| Pain point | How ZeroWorld helps address it |
|---|---|
| Embodied AI development often depends on expensive physical robots and hardware access. | **Local humanoid simulation using MuJoCo** — a full Unitree H1 model runs on CPU, on a laptop, with no robot in the loop. |
| Real-world robot experiments can be costly, slow and difficult to reproduce. | **Scriptable, repeatable physics experiments** — deterministic seeds, versioned scenarios, fixed step sizes, JSON result records, and seed-parameterised runs (push direction, magnitude, sensor latency/noise/faults). |
| Many simulation demos show visuals without a verifiable physics execution pipeline. | **Real physics execution with worker / bridge integration** — the browser talks to a local Node bridge over loopback, which drives a Python worker and MuJoCo; telemetry, contacts, floor forces, assist forces and step records come from the actual simulation state, not from an animation. |
| Robot balance experiments are difficult to evaluate without measurable telemetry and repeatable test conditions. | **State estimation, telemetry and balance experiments** — layered UI (Ground Truth / SYNTHETIC_SENSOR / ESTIMATE / CONTROLLER / actual result), CoM–CoP–capture-point readouts, fall detection, and pre-registered push/latency matrices with published boundaries. |
| Simulation, experiments and evaluation results are often fragmented across separate tools. | **Integrated simulation, environment, training and evaluation UI** — one local workspace: Simulation Lab, Environment Studio, Training Center, Evaluation Center, Experiments and a Dashboard, linked through a framework-agnostic local Core Runtime. |

ZeroWorld **does not claim to solve these problems for the industry**. It is a focused, honest research tool: a platform that *helps* explore humanoid balance with real physics, measurable telemetry and clearly labelled limits. Capabilities that are not implemented are labelled as such instead of being simulated for show.

---

## Explore ZeroWorld

All screenshots below are **real, current UI captures** from the `0.2.0-rc.4` build running against a live local MuJoCo worker (unless a page is explicitly a MOCK page). No mock-ups, no AI-generated art, no external images.

### 3D Humanoid Robot

![ZeroWorld 3D humanoid robot — hero](docs/images/readme/hero-humanoid.png)

*The shared 3D viewport (Three.js r187) renders the Unitree H1 from a Meshopt-compressed GLB — 19 joints, 286,408 triangles, 21 parts — with camera presets (front / side / top / iso), orbit / pan / zoom, joint selection, and a live root pose driven by MuJoCo during dynamic-balance runs.*

### Dashboard

![ZeroWorld Dashboard](docs/images/readme/dashboard.png)

*Dashboard — workspace overview: experiment stats, robot reference rig card, shared 3D preview viewport, simulation status and experiment overview. Dashboard data is a deterministic MOCK presentation fixture and is labelled `Preview data`.*

### Simulation Lab

![ZeroWorld Simulation Lab](docs/images/readme/simulation-lab.png)

*Simulation Lab — the 3D viewport with the 19-joint inspector, per-joint angle drivers, camera presets and runtime log. The default `Mock preview` engine replays a deterministic preview; switching to `Real physics · MuJoCo` runs the worker-driven physics scenarios.*

### Autonomous Free Standing

![ZeroWorld Free Standing result](docs/images/readme/free-standing.png)

*Real physics → `Free standing` — a 10 s autonomous balance run (5000 MuJoCo steps at 0.002 s). Result: `STANDING — free-standing success`, max |pitch| 1.80°, max |roll| 0.02°, max CoM deviation 4.5 mm, max ankle torque 39.1 N·m, saturation 0, **assist 0.0 N** — balance-pd with no gantry and no external support. The same viewport is shown in the hero image.*

### Dynamic Balance

![ZeroWorld Dynamic Balance — 3D viewport with estimate overlay](docs/images/readme/dynamic-balance.png)

*Real physics → `Dynamic balance` — the 3D viewport with the live estimate overlay: CoM (orange), support polygon and foot contacts (teal), CoP ring and capture point. Sensors are `SYNTHETIC_SENSOR`; the controller consumes only the independent estimate (`ESTIMATED`, never ground truth); no gantry, no fixed root, no assist. 10 s standing run at 20 ms synthetic latency: `STANDING`, steps 0, assist 0.0 N.*

![ZeroWorld Dynamic Balance — telemetry layers](docs/images/readme/dynamic-balance-telemetry.png)

*The labelled telemetry layers of the same run: `GT` (physical engine · Ground Truth) · `SYNTHETIC_SENSOR` (IMU / contacts / force, never Ground Truth) · `ESTIMATE` (attitude, CoM, CoM velocity, capture point, support, CoP) · `CONTROLLER` (FSM, swing foot, capture-point reference, joint torques, saturation) · `ACTUAL RESULT` (step records: direction, planned vs actual landing, error, lift height, contact, success).*

### Environment Studio

![ZeroWorld Environment Studio](docs/images/readme/environment-studio.png)

*Environment Studio — terrain presets (lab flat, outdoor gravel, ice floor, tilted ramp), friction / slope / initial-state / perturbation controls, saved environments and a 3D terrain preview with the H1. Environment settings are preview/visual state; the real-physics modes use the fixed MJCF model.*

### Evaluation Center

![ZeroWorld Evaluation Center](docs/images/readme/evaluation-center.png)

*Evaluation Center — baseline metrics and comparison views plus a deterministic **MOCK** evaluation run (per-seed fixtures, completed state shown bottom-right). No real evaluation backend is attached; every value is labelled `MOCK` / `Preview data`.*

### More pages

| Training Center (MOCK) | Experiments |
|---|---|
| ![ZeroWorld Training Center](docs/images/readme/training-center.png) | ![ZeroWorld Experiments](docs/images/readme/experiments.png) |

*Training Center is a **MOCK** training preview: PPO-style form, progress timer, fixtures, checkpoint metadata — the page itself says "No model is trained and no backend is attached". Experiments is the experiment/run index with detail views, comparison and JSON/CSV export.*

---

## Core capabilities

- **Interactive 3D Humanoid Visualization** — shared Three.js viewport for the Unitree H1: Meshopt GLB (1.78 MB), 19 joints with a joint inspector, four camera presets, orbit / pan / zoom, terrain rendering, joint highlight / linkage, and a root-pose sync (position + orientation) that follows the MuJoCo pelvis in the dynamic-balance scenario. Estimate overlays (CoM, CoP, capture point, support polygon, foot contacts) are drawn in the same scene.
- **MuJoCo Physics Simulation** — real MuJoCo 3.3.7 rigid-body physics on CPU for a mesh-free H1 model (26 qpos / 25 qvel / 19 torque motors, 51.44 kg, 1.81 m). Scenarios: `stand` (legacy, **ASSISTED** by a disclosed virtual gantry), `drop` (free fall + impact), `free-stand` (autonomous balance-pd), `dynamic-balance` (estimated-state capture-point control). A Python worker speaks NDJSON over stdin/stdout; a local Node bridge exposes a loopback HTTP API to the browser. External pushes are applied as scheduled `xfrc_applied` forces and reported — they are disturbances, not support.
- **Autonomous Free Standing** — `free-stand` with `balance-pd`: joint PD + gravity compensation + ankle CoM/CoP feedback + fall detection, **no gantry, no fixed root, no assist force**. Measured 300 s standing; 50 N / 100 N pushes recovered; impulse boundary ≈170 N (0.1 s ±x); 400 / 500 N lateral falls; sustained 30 N × 2 s stable, 40 N × 2 s falls. Falls are reported with time and reason.
- **State Estimation** — `SYNTHETIC_SENSOR` (100 Hz IMU, 100 Hz contact/CoP, 500 Hz encoders; configurable noise, latency, faults) feeds an independent estimator: Mahony-style attitude + gyro-bias estimation, stance-anchored kinematic CoM, low-passed CoM velocity, capture point, support polygon and CoP. The estimator never reads MuJoCo ground truth (a static test proves it); anomalies trigger `degraded` quality and safe fallbacks. Ground Truth is used only for scoring and display, labelled `GT`.
- **Dynamic Balance Experiments** — capture-point ankle feedback (`k_cp 1200`) + PD (`kp 600 / kd 40`) + estimated-state gravity compensation + static feedforward, with fall detection and a layered telemetry UI. Measured on the estimated-state controller: 60 s standing (0 ms latency: max pitch 2.99°, 0 % saturation); ≈100 N forward / backward impulse recovery (125 N first fall); lateral 150–350 N recovered in 8/10 trials (400 N stands but does not settle); posture offsets 6/6; random pushes 5/5; **80 ms latency destabilises the loop**; 60 s in-contact ankle travel 0.335 m at 0 ms and 1.827 m at 20 ms nominal latency.
- **Experimental Recovery Stepping** — capture-point trigger with debounce, footprint support region, forward / backward / lateral IK swing-leg landing, contact-based landing detection, hold-landing pose, per-step records and a success metric (landed ∧ error ≤80 mm ∧ still standing 0.35 s later). **Status: experimental, OFF by default.** In the paired 20 ms-latency experiment: 21 planned / 18 landed / 10 good landings (47.6 %) / 6 successful steps (33.3 % of landed); stepping ON gave **no positive benefit over OFF** and harmed 3 trials that the ankle strategy recovered with stepping OFF; one trial reached two consecutive successful steps but still fell. Honest conclusion: it lands steps, it does not yet recover the robot.
- **Environment Management** — terrain presets and parameters (friction, slope, initial state, perturbations), saved / named environments, 3D terrain preview. Preview/visual state; the real-physics modes use the fixed MJCF model.
- **Evaluation and Experiment Comparison** — baseline selection, headline metrics, metric tables, comparison across baselines, JSON/CSV export, experiment index with search / filter / sort, run history, and a deterministic MOCK evaluation engine. The legacy evaluation-task surface is labelled `Not connected`; no real evaluation backend exists.
- **Integrated local Core Runtime** — framework-agnostic TypeScript runtime (state machine, scheduler, events / logs, results, artifact metadata, persistence, multi-tab leader lease, recovery). Interrupted runs are recovered as `FAILED (RECOVERY_INTERRUPTED)` — never fake-completed. Artifacts are metadata only (`hasWeights: false`); there are no model weights.

---

## Measured results at a glance

Facts from the `0.2.0-rc.4` verification run (Windows 11, Node 26.13.0, Chromium / Playwright 1.65.1, Python 3.12.13, MuJoCo 3.3.7, CPU-only).

| Area | Result | Notes |
|---|---|---|
| Test suites | **33 Vitest files / 297 tests**, **11 Playwright specs / 70 E2E tests**, Python + Node simulation suites | all pass in the rc.3 regression |
| Worker / bridge | 24 protocol checks (stand / drop / joint control); free-stand bridge 11/11; dynamic-balance bridge 14/14; state-estimation validation pass | real MuJoCo worker over NDJSON + loopback HTTP |
| Bridge security | 11/11 — local-origin CORS allowlist, non-loopback `Host` rejected, foreign-origin POST / preflight rejected | loopback-only, unauthenticated local tool |
| Crash / error paths | worker killed mid-run → `WORKER_EXITED` (no fake result) → restart → new run completes; model load error → 503; bridge down → "Real physics unavailable" | 14/14 crash checks |
| Free standing | 300 s standing; 50 N push recovered; boundary ≈170 N (0.1 s ±x); 400 / 500 N lateral falls; sustained 30 N × 2 s stands / 40 N × 2 s falls | `balance-pd`, no gantry, assist 0 N |
| Dynamic balance (estimated state) | 60 s standing; ≈100 N fwd/bwd impulse recovery; lateral 150–350 N in 8/10; 30–50 N × 2 s forward push falls; posture 6/6; random 5/5 | `SYNTHETIC_SENSOR` → `ESTIMATED` → controller |
| Dynamic balance stability envelope | 80 ms sensor latency falls; ≤40 ms stable with stepping OFF; ≤20 ms stable with stepping ON | nominal latency 20 ms |
| Standing drift (60 s) | in-contact ankle travel 0.335 m (0 ms latency) / 1.827 m (20 ms latency) | target ≤0.15 m **not met** |
| Recovery stepping (20 ms latency) | 21 planned / 18 landed / 10 good landings (47.6 %) / 6 success (33.3 %); ON vs OFF: 0 benefit, 3 regressions | **experimental, default OFF** |
| Robot model | Unitree H1 — 19 DoF (19 torque motors), 51.44 kg, 1.81 m; 26 qpos / 25 qvel; 286,408 triangles / 21 parts; 1.78 MB Meshopt GLB | H1 description BSD-3-Clause |
| Release package | `release/ZW-0.2.0-rc.4/` — clean public-release candidate (public source snapshot + built app + README images + licences, no internal audit material); SHA-256 manifest verified; extracted package boots standalone and runs the real-physics demo | MOCK product runs without a backend; real physics needs the source workspace / `.venv-mujoco` |

---

## Technical architecture

Only the technologies actually used are listed. Everything runs locally.

| Layer | Technology | Role |
|---|---|---|
| UI | **React 19**, **TypeScript 5.8**, **Three.js r187**, Vite 6 | Six-page research workstation, shared 3D H1 viewport, layered telemetry panels |
| Local Core Runtime | TypeScript (framework-agnostic) | Task lifecycle state machine, scheduler, events / logs, results, artifacts, persistence, multi-tab lease, recovery |
| Worker bridge | **Node.js** (built-in `http`, `child_process`) | Loopback HTTP API (`127.0.0.1:8787`), input sanitising, one run at a time, worker lifecycle |
| Physics worker | **Python 3.12** (NDJSON stdin/stdout) | Loads the MJCF model, steps MuJoCo, returns state frames, handles reset / cancel / shutdown |
| Physics engine | **MuJoCo 3.3.7** (CPU) | Rigid-body dynamics, contacts, actuators, external pushes (`xfrc_applied`) |
| Balance stack | Python (`sensor_model`, `state_estimator`, `balance_controller`, `dynamic_balance_controller`, `h1_stance`, `dyn_sim`) | Synthetic sensors, independent state estimation, balance controllers, recovery stepping, experiments |
| Tests | Vitest, Playwright, Python / Node suites | 297 unit tests, 70 E2E tests, simulation and bridge checks |

**Real-physics execution chain (dynamic balance / free standing):**

```
┌──────────────────────────────────────────────────────────────────────────────┐
│  Browser — React UI · Three.js viewport · telemetry panels                   │
└───────────────────────────────┬──────────────────────────────────────────────┘
                                │  HTTP  ·  http://127.0.0.1:8787  (loopback only)
                                ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│  simulation/worker_bridge.mjs — Node.js bridge                               │
│  /health · /sim/start · /sim/state · /sim/pause · /sim/resume · /sim/cancel   │
│  /sim/result · /worker/restart · /shutdown     (sanitises inputs, one run)   │
└───────────────────────────────┬──────────────────────────────────────────────┘
                                │  NDJSON  ·  stdin / stdout
                                ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│  simulation/mujoco_worker.py — Python 3.12 worker                            │
│  MuJoCo 3.3.7 · simulation/models/h1_stand.xml · 19 torque motors             │
│  balance-pd (free-stand) · SYNTHETIC_SENSOR → ESTIMATED → capture-point ctrl  │
└──────────────────────────────────────────────────────────────────────────────┘
```

- **Real physics path:** `stand` (legacy ASSISTED virtual gantry), `drop`, `free-stand` (no gantry), `dynamic-balance` (synthetic sensors + estimator).
- **MOCK path:** everything else — Dashboard preview data, the default `Mock preview` simulation engine, Training Center, Evaluation Center fixtures, Experiments preview data — all run in-browser through the same local Core Runtime contract and are labelled `MOCK` / `Preview data`.
- **Bridge hardening:** loopback bind only; browser CORS allowed only for `http://127.0.0.1:4173` / `http://localhost:4173` (override with `ZW_SIM_ORIGIN`); non-loopback `Host` headers rejected (403); foreign-origin POST / preflight rejected (403); inputs sanitised. No accounts, no cloud, no analytics, no telemetry.

---

## Quick start

**Requirements:** Node.js 20+ (verified on 26.13.0), npm 10+, a Chromium-based browser. For real physics: Python 3.12 + MuJoCo 3.3.7 + NumPy in a project-local `.venv-mujoco` (CPU only — no GPU is required). Verified on Windows 11; Linux / macOS are not verified.

### 1. Run the app (MOCK product — no backend required)

```powershell
npm ci                # from package-lock.json (public npm registry; no postinstall)
npm run dev           # dev server   → http://127.0.0.1:5173
npm run build         # tsc --noEmit && vite build → dist/
npm run preview       # production preview → http://127.0.0.1:4173
```

Open `http://127.0.0.1:4173/`. All six pages work without any backend; MOCK pages are labelled.

### 2. Enable real MuJoCo physics (optional, local)

Create the project-local Python environment (or bring your own Python 3.12 environment):

```powershell
py -3.12 -m venv .venv-mujoco
.\.venv-mujoco\Scripts\python.exe -m pip install mujoco==3.3.7 numpy
# requirements.txt in simulation/ lists the runtime packages used on the build machine
```

Then start the local bridge (keep the terminal open):

```powershell
node simulation/worker_bridge.mjs    # → http://127.0.0.1:8787  (loopback only)
```

In the UI: **Simulation Lab → Engine: `Real physics · MuJoCo` → Check worker → `Worker connected` → choose a scenario → Run**.
Stop the bridge with `Ctrl+C` or `POST http://127.0.0.1:8787/shutdown`.
Without the bridge the UI shows an explicit "Real physics unavailable" state and disables the Run button — it never fakes a result.

> The `.venv-mujoco` directory is not committed; recreate it on your machine. `ZW_PYTHON` can point the bridge to another Python interpreter; `ZW_SIM_PORT` changes the bridge port (default 8787), `ZW_SIM_ORIGIN` the CORS allowlist.

### 3. Tests

```powershell
npm run typecheck                     # tsc --noEmit
npm run test                          # Vitest — 33 files / 297 tests
npm run test:e2e                      # Playwright (Chromium, workers 1) — 70 tests, ~20 min
npm run real-sim:model                # H1 model invariants
npm run real-sim:smoke                # bridge protocol (stand / drop / joint control, 24 checks)
npm run free-stand:check              # free-stand: static / 100 N recovered / 400 N falls
npm run free-stand:smoke              # free-stand bridge (11 checks)
npm run dynamic-balance:check         # sensors → estimator → controller (10 checks)
npm run dynamic-balance:validate      # state-estimation validation
npm run dynamic-balance:smoke         # bridge-level dynamic balance (14 checks)
node simulation/test_bridge_security.mjs   # CORS / Host hardening (11 checks)
node simulation/test_worker_crash.mjs      # worker kill → WORKER_EXITED → restart (14 checks)
```

Real-physics E2E specs spawn their own bridge on port 8787 and are skipped when `.venv-mujoco` is missing. Playwright uses the installed Chromium; on another machine run `npx playwright install chromium` once. The `capture` / `*:evidence` npm scripts are internal tooling and are not part of the public repository snapshot.

---

## Project status

**Release candidate `0.2.0-rc.4`** — a local, evaluation-oriented release. Not a production release; no version has been published to npm or any registry.

| Area | Engine / data | Status |
|---|---|---|
| Six product pages (Dashboard, Simulation Lab, Training Center, Environment Studio, Evaluation Center, Experiments) | React UI + local Core Runtime | ✅ runs |
| Simulation Lab — Mock preview | deterministic `mock-simulation` fixture | ✅ MOCK (labelled) |
| Simulation Lab — Real physics | MuJoCo 3.3.7 CPU via worker + bridge → `REAL_PHYSICS_SIMULATION` | ✅ runs locally (optional) |
| ↳ `stand` | legacy virtual gantry | ✅ runs — **ASSISTED**, not a free-standing result |
| ↳ `drop` | free fall + impact | ✅ runs |
| ↳ `free-stand` | balance-pd, no gantry / no assist | ✅ real physics, measured |
| ↳ `dynamic-balance` | SYNTHETIC_SENSOR → ESTIMATED → capture-point controller | ✅ real physics (estimated state), measured |
| ↳ recovery stepping | experimental | ⚠️ **PARTIAL, default OFF** |
| Training Center | MOCK training engine (fixtures, checkpoint metadata) | ✅ runs — **no real training, no weights** |
| Evaluation Center | MOCK evaluation engine (per-seed fixtures) | ✅ runs — **no real evaluation backend** |
| Environment Studio | terrain presets + 3D preview | ✅ preview / visual state |
| Experiments | experiment & run history, results, metadata | ✅ runs |
| **REAL TRAINING** (RL / PPO, policy learning) | — | ❌ **not implemented** |
| **Real robot hardware control** | — | ❌ **not implemented** |
| Real evaluation backend, cloud services, accounts, telemetry | — | ❌ not implemented (local-first by design) |

- **MOCK vs REAL PHYSICS vs REAL TRAINING are never mixed.** `MOCK` = deterministic fixtures; `REAL_PHYSICS_SIMULATION` = MuJoCo CPU physics result (on-run, on-result, in logs, in the viewport); `REAL_TRAINING` does not exist and is never shown.
- **No fake success:** a fall is `outcome: fallen` with a fall time and reason; a crashed worker is `failed / WORKER_EXITED`; a missing bridge is an explicit error. Checkpoint manifests and "artifacts" are metadata only (`hasWeights: false`) — there are no model weights anywhere.
- **No hidden assist:** free-stand and dynamic-balance report `assist 0.0 N`, no fixed root, no teleporting feet, no external support; pushes are scheduled external forces and are reported.
- **Data stays local:** browser `localStorage` only; export/import via JSON files; no network requests other than the localhost bridge.

---

## Known limitations

Read this before evaluating a demo. These are the limitations disclosed with the `0.2.0-rc.4` release candidate.

- **Recovery stepping did not reach its targets and is OFF by default.** In the paired 20 ms-latency experiment it landed 18/21 steps but only 10/21 were good landings (47.6 %), 6/18 landed steps led to recovery (33.3 %), and stepping ON gave no benefit over OFF (3 trials that stood with stepping OFF fell with it ON). It is exposed as an experimental checkbox; do not rely on it to recover.
- **Standing has some drift / creep.** In-contact ankle travel over 60 s of standing is 0.335 m at 0 ms latency and 1.827 m at the nominal 20 ms latency (pre-registered target ≤0.15 m — **not met**). The robot does not fall or slide away (max pitch 3–4.4°), but it is not a perfectly still standing controller.
- **80 ms perception latency is outside the stability envelope.** Dynamic balance falls at 80 ms synthetic latency; it is stable up to 40 ms with stepping OFF and up to 20 ms with stepping ON. The UI still offers 80 ms as an honest stress option — it will fall.
- **The estimated-state dynamic-balance controller is weaker than the Ground-Truth free-standing controller.** ≈100 N forward/backward impulse boundary vs ≈170 N for the GT-based free-stand controller; sustained forward 30–50 N × 2 s falls. That is expected: dynamic balance consumes noisy, delayed synthetic sensors and runs no gantry.
- **Firefox / Safari and real-GPU dynamic-balance frame rate are not verified.** Only Chromium was tested; headless SwiftShader rendering is 5–8 fps on the dynamic-balance page. A real-GPU FPS measurement for that page is still pending. Linux / macOS are not verified either. A known Chromium `SVGDocumentExtensions` heap-growth issue (≈130 KB per page switch) was not re-measured.
- **REAL TRAINING is not implemented.** Training Center is a MOCK preview: no RL/PPO is executed, no rollout is collected, no weights or policies are produced, and checkpoint manifests are metadata only.
- **Real robot hardware control is not implemented.** There is no hardware link, no real-robot driver, and no claim of sim-to-real transfer.
- **License (Apache-2.0) and third-party boundaries.** ZeroWorld's own code and documentation are licensed under the **Apache License 2.0** — Copyright 2026 Lei Meng (see [LICENSE](LICENSE)). Third-party components and assets are **not** relicensed under Apache-2.0 and keep their own licenses: Unitree H1 model **BSD-3-Clause**, MuJoCo **Apache-2.0** (local, not bundled), JavaScript dependencies MIT / ISC etc. (see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)).
- Other disclosed limits: the `stand` scenario is ASSISTED (virtual gantry) and is not a free-standing result; root-pose visual sync exists only for the dynamic-balance scenario; yaw is not observable for the estimator; the CoM estimate is anchored on the initial stance and can be biased by foot slip until the next contact; three `npm audit` advisories are dev-only test-tooling dependencies (not in the production bundle).

> Internal engineering documents (design notes, engineering reports, test records, audit material) are intentionally **not** part of the public repository snapshot — only the README display images under `docs/images/readme/` are published under `docs/`. The list of files that may be published is maintained by the project owner.

---

## Roadmap (0.2.1)

Planned, not promised — no dates:

1. Recovery stepping: weight shift / narrower stance before lift-off, hip-yaw-assisted lateral placement, post-landing angular-momentum control, multi-step planning.
2. Reduce standing creep (velocity estimation, filtering, dead-band, slip-aware reference).
3. Latency compensation for ≥80 ms sensor delay.
4. Sustained forward push capacity.
5. Closed-loop estimator-fault + large-push trials; real worker-crash UI E2E.
6. Real-GPU dynamic-balance FPS measurement; Firefox / Safari verification; SVG heap re-measurement.
7. Upgrade the test toolchain (clear the dev-only `npm audit` advisories).

---

## Contributing, security & license

- [CONTRIBUTING.md](CONTRIBUTING.md) — how to work on ZeroWorld without breaking its invariants (do not mix MOCK / REAL_PHYSICS / REAL_TRAINING; never fake physics results; never feed ground truth into the estimator; preserve history).
- [SECURITY.md](SECURITY.md) — local-first security posture: loopback-only bridge, CORS allowlist, no credentials, no telemetry; how to report a finding privately.
- [CHANGELOG.md](CHANGELOG.md) — release-candidate history (`0.2.0-rc.1` → `0.2.0-rc.4`).
- [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) — third-party components and licenses. The Unitree H1 asset is **BSD-3-Clause** (MuJoCo Menagerie, `unitree_h1`); its license ships at [`public/models/h1/LICENSE`](public/models/h1/LICENSE).
- [NOTICE](NOTICE) — copyright (`Copyright 2026 Lei Meng`) and third-party attribution notice for the Apache-2.0 release.
- **License:** ZeroWorld's own code and documentation are licensed under the **Apache License 2.0** — Copyright 2026 Lei Meng (see [`LICENSE`](LICENSE) for the full Apache-2.0 text and [`NOTICE`](NOTICE) for the copyright and third-party attribution notice). Third-party components and assets are **not** relicensed under Apache-2.0 and keep their own licenses: the Unitree H1 model is **BSD-3-Clause** ([`public/models/h1/LICENSE`](public/models/h1/LICENSE)), MuJoCo is **Apache-2.0** (local only, not bundled), and the JavaScript dependencies keep MIT / ISC / etc. (see [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md)).

---

## Author

<div align="center">

### Lei Meng

**Creator & maintainer of ZeroWorld**

📧 **Email:** [evangel2022@163.com](mailto:evangel2022@163.com)

Project: **ZeroWorld — Zero-Real-World-Data Embodied Intelligence Lab**

[GitHub: evangel2022/ZeroWorld-Humanoid-Embodied-Intelligence-Lab](https://github.com/evangel2022/ZeroWorld-Humanoid-Embodied-Intelligence-Lab)

*For questions, collaboration or research exchange, contact: [evangel2022@163.com](mailto:evangel2022@163.com)*

</div>

---

<div align="center">

**English** · [中文](README.zh-CN.md) · [GitHub Repository](https://github.com/evangel2022/ZeroWorld-Humanoid-Embodied-Intelligence-Lab)

<sub>ZeroWorld 0.2.0-rc.4 · Release candidate · Local evaluation build · Created by Lei Meng · evangel2022@163.com</sub>

</div>

# CONTRIBUTING.md — ZeroWorld

Thanks for your interest. ZeroWorld is a **local research** project; this guide explains
how to work on it without breaking its invariants.

## 1. Ground rules

1. **Do not mix MOCK, REAL_PHYSICS_SIMULATION and REAL_TRAINING.** Every run/result carries
   a label. MOCK (deterministic fixtures) is the default for Dashboard/Training/Evaluation
   flows; real MuJoCo physics is an opt-in engine in Simulation Lab; **real training,
   real evaluation backends and robot hardware are not implemented** — never present
   fixtures or metadata manifests as real models/training.
2. **Do not fake physics results.** Failures (falls, worker crash, missing MuJoCo, invalid
   input) must remain visible: a failed run is `failed`, a fall is `outcome: fallen` with a
   fall time, an unavailable bridge is an explicit error. No silent success.
3. **Ground Truth ≠ sensor observation.** In the dynamic-balance path the estimator only
   consumes synthetic sensor frames; GT may be used only for scoring/display as GT
   (labelled). Do not feed `data.qpos/qvel/qfrc_bias` into the estimator/controller.
4. **No teleportation / fixed root / hidden assist.** Feet move only via joint torques and
   IK joint targets; external pushes are applied via `xfrc_applied` only during their
   scheduled window and are reported; `assistForceN=0` for free-stand/dynamic-balance.
5. **Preserve history.** Never modify or delete `_audit/ZW-*` reports/screenshots or
   `release/ZW-*` packages. New work goes into a new audit directory / a new release dir.
6. **No Git writes / remote publishing** in this workspace (it is not a git repository);
   no Windows system config/driver/security changes; no real hardware; no paid assets.
7. **Do not weaken tests or change expectations to make them pass.** Add failing-case
   tests; document known limitations instead of hiding them.

## 2. Setup

```powershell
# frontend (Node 20+, tested 26.13.0)
npm ci
npm run typecheck
npm run test          # vitest: 33 files / 297 tests
npm run build
npm run preview       # http://127.0.0.1:4173

# optional real physics (project-local Python)
# see docs/SETUP-AND-USAGE.md §5 — .venv-mujoco with Python 3.12 + MuJoCo 3.3.7 + NumPy
node simulation/worker_bridge.mjs      # 127.0.0.1:8787
npm run free-stand:check
npm run dynamic-balance:check
```

E2E: `npx playwright test` (chromium, workers 1; auto-starts preview; ~19 min full suite;
`e2e/dynamic-balance.spec.ts` alone ~2.5 min). E2E tests for real physics spawn the bridge
themselves (port 8787).

## 3. Where things live

| path | content |
|---|---|
| `src/core/` | contract types, schema validators, runtime, engines (mock + `mujocoPhysicsEngine`) |
| `src/lib/` | store, persistence, `physicsSync.ts` (MuJoCo↔three pose math) |
| `src/pages/`, `src/components/` | six pages, shared 3D viewport (`robot/three/h1Scene.ts`) |
| `simulation/` | MuJoCo model + `mujoco_worker.py`, `worker_bridge.mjs`, controllers/estimator/sensors, experiments, tests |
| `scripts/` | capture/evidence/acceptance + `build-release-sprint-package.mjs` |
| `e2e/`, `src/test/` | Playwright specs and vitest suites |
| `docs/` | user/developer guides, release notes, known limitations |
| `_audit/` | per-milestone reports + evidence (never overwrite) |
| `release/` | local release candidate packages (never overwrite) |

## 4. Changing the physics / balance stack

- Run the targeted checks before/after: `npm run real-sim:model`, `npm run free-stand:check`,
  `npm run dynamic-balance:check`, `npm run dynamic-balance:smoke`,
  `node simulation/test_bridge_security.mjs`, `npx vitest run`, relevant Playwright specs.
- Any change to sensor/estimator/controller parameters must be **pre-registered** in an
  experiment protocol (criteria fixed before the run) and the evidence JSON kept; failed
  trials are never deleted. If a change does not improve the pre-registered targets,
  revert it and document the attempt.
- Capability claims must come from measured evidence files (example: the sprint P1 test
  showed recovery stepping has no ON/OFF benefit → default OFF, documented limitation).

## 5. Pull-request / change checklist (local review)

- [ ] `npx tsc --noEmit` clean; `npm run build` ok
- [ ] `npx vitest run` passes (add tests for new behaviour)
- [ ] Playwright: relevant specs pass; full suite before a release candidate
- [ ] No fake success / no GT-as-sensor / no hidden assist
- [ ] Docs updated (README, KNOWN-LIMITATIONS, CHANGELOG, applicable guides)
- [ ] No secrets / personal paths / temp artifacts added to tracked deliverables
- [ ] Historical audit/release artefacts untouched
- [ ] Evidence + report for the milestone in a new `_audit/ZW-<MILESTONE>/` directory

## 6. Licence

ZeroWorld's own code and documentation are licensed under the **Apache License 2.0**
(Copyright 2026 Lei Meng — see `LICENSE`). By contributing, you agree that your
contributions are licensed under Apache-2.0. Third-party components and assets keep their
own licences (`THIRD-PARTY-NOTICES.md`) and are not relicensed under Apache-2.0 — do not
add assets whose source or licence cannot be verified.

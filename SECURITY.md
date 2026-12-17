# SECURITY.md — ZeroWorld 0.2.0-rc.4

ZeroWorld is a **local** research-workstation front-end + optional local MuJoCo physics
worker. It has no backend service, no accounts, no analytics, no cloud calls and no
credentials. This document states the security posture and how to report a problem.

## 1. Data & privacy

- All application data lives in the browser's `localStorage` (keys `zeroworld:preview:v1`,
  `zeroworld:runtime:v1`, etc.) and in user-exported JSON files. Nothing is uploaded.
- No API keys, tokens, passwords or personal data are stored in the repository or in the
  release package. A regex scan of the workspace (excluding node_modules/dist/release/
  test artifacts) found **0** credential-like strings (2026-12-17, release sprint P0).
- Export files contain configurations / run metadata / results only — no credentials, no
  machine paths from the app itself.

## 2. Local services (attack surface)

| service | bind | auth | notes |
|---|---|---|---|
| static preview (`npm run preview`) | `127.0.0.1:4173` | none | serves `dist/`; local only |
| MuJoCo bridge (`node simulation/worker_bridge.mjs`) | `127.0.0.1:8787` (loopback only) | none | HTTP API: `/health`, `/sim/start|state|pause|resume|cancel|result`, `/worker/restart`, `/shutdown` |
| Python worker (`simulation/mujoco_worker.py`) | none (stdin/stdout NDJSON) | n/a | spawned by the bridge only; fixed command set |

Hardening (since rc.3, `DSH-ZW-RELEASE-SPRINT-001` · P2 F-01):
- CORS: only the local preview origins `http://127.0.0.1:4173` and `http://localhost:4173`
  receive `access-control-allow-origin` by default. Any other browser Origin gets no CORS
  header; its preflight and its POSTs are rejected with `403 FORBIDDEN_ORIGIN`.
  Override with `ZW_SIM_ORIGIN` (comma-separated origins, or `*`) if you serve the app
  from another origin.
- Host header: requests whose `Host` is not `127.0.0.1` / `localhost` / `[::1]` are
  rejected with `403 FORBIDDEN_HOST` (DNS-rebinding protection).
- Inputs are sanitised: scenario/controller whitelists, `seconds` 0.2–120, `speed` 0.25–8,
  perturbations ≤20 with |F| ≤ 2000 N, sensor options clamped, fault types whitelisted,
  unknown joints ignored. The bridge never executes arbitrary commands and never reads or
  writes arbitrary files.
- The bridge is unauthenticated by design (loopback, single-user local tool). Do not bind
  it to a non-loopback interface or expose it through a proxy. There is no multi-user
  isolation.

## 3. Dependency advisories (known, dev-only)

`npm audit` (2026-12-17): 1 moderate (`@vitest/mocker`), 2 critical (`vitest`, `tinypool`)
— all **devDependencies** (test tooling). They are not in the production bundle
(`app/assets/*.js` contains only react/react-dom/react-router-dom/lucide-react/three +
project code) and are not installed by users of the release package. Fixing them requires
a semver-major vitest upgrade; kept locked for this RC and tracked for 0.2.1
(`docs/KNOWN-LIMITATIONS.md`). No `npm audit fix --force` was run.

## 4. Release package hygiene

- The package excludes `node_modules`, `.venv-mujoco`, sourcemaps, unused GLB variants,
  test output, temp/dev artifacts, old demo video and absolute personal paths (replaced by
  `<project-root>` in copied docs). `SHA256SUMS.txt` covers every file.

## 5. Reporting

ZeroWorld is publicly hosted at https://github.com/evangel2022/ZeroWorld-Humanoid-Embodied-Intelligence-Lab
(issues and feedback: GitHub Issues). For **security** findings, do not open a public
issue — report them privately to the project owner, Lei Meng, at evangel2022@163.com.
Include the affected version (`0.2.0-rc.4`), the endpoint or component, and a minimal
reproduction. Do not include secrets in reports.

## 6. Supported scope

- Supported: current local Windows 11 + Node 20+/Chromium environment; loopback-only
  deployment; MOCK and Real Physics simulation both run locally.
- Not supported / out of scope: public internet exposure, multi-user use, untrusted
  browser origins (blocked by default policy), real robot hardware control (not
  implemented), remote training/evaluation services (not implemented).

## 7. Licence

ZeroWorld's own code and documentation are licensed under the **Apache License 2.0**
(Copyright 2026 Lei Meng — see `LICENSE`). Third-party components and assets keep their own
licences (Unitree H1 model BSD-3-Clause; MuJoCo Apache-2.0; JavaScript dependencies
MIT / ISC / etc. — see `THIRD-PARTY-NOTICES.md`) and are not relicensed under Apache-2.0.

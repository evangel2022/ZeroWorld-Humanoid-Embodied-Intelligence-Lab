# CHANGELOG — ZeroWorld

All notable changes to ZeroWorld (Humanoid Embodied Intelligence Lab).
This project is published publicly on GitHub:
https://github.com/evangel2022/ZeroWorld-Humanoid-Embodied-Intelligence-Lab
(entries describe release candidates; nothing is published to npm or other registries).

## 0.2.0-rc.4 — 2026-12-17 — DSH-ZW-FINAL-PUBLICATION-001 (final public release)

First public release of ZeroWorld.

### Licence
- **Project code and documentation adopted the Apache License 2.0** (owner decision, 2026-12-17; `Copyright 2026 Lei Meng`). `LICENSE` is the official, unmodified Apache-2.0 text (GitHub license detection reports Apache-2.0); copyright and third-party attribution are in the new `NOTICE` file; `package.json` `license` set to `Apache-2.0`; README (EN/ZH) badge and licence sections, `SECURITY.md`, `CONTRIBUTING.md` and `THIRD-PARTY-NOTICES.md` updated.
- Third-party components and assets keep their own licences and are **not** relicensed under Apache-2.0: Unitree H1 model BSD-3-Clause, MuJoCo Apache-2.0 (local only), JavaScript dependencies MIT / ISC / etc.

### Publication
- Repository `evangel2022/ZeroWorld-Humanoid-Embodied-Intelligence-Lab` made public; `main` branch pushed; GitHub **Pre-release** `v0.2.0-rc.4` — "ZeroWorld 0.2.0-rc.4 — Public Evaluation Candidate" with the validated 188-file candidate ZIP attached.
- Public file scope: **175 files** — the rc.4 prep allowlist (174) + `NOTICE`; `LICENSE` is the canonical Apache-2.0 text, READMEs/notices/metadata updated.

### Unchanged
- No changes to simulation algorithms, balance controllers, physics model, application logic or tests; version remains `0.2.0-rc.4`.

## 0.2.0-rc.4 — 2026-12-17 — DSH-ZW-PUBLIC-RELEASE-PREP-001 (public-release preparation)

Local public-release preparation candidate. Not a Git tag, not a GitHub release, not published.

### Changed
- Version `0.2.0-rc.3` → `0.2.0-rc.4` (package.json, package-lock.json, UI version badge `APP_VERSION`, README × 2, CHANGELOG, LICENSE/SECURITY/THIRD-PARTY-NOTICES version identifiers).
- README (EN/ZH): fixed badge anchor links (EN license badge → `#contributing-security--license`; ZH license badge → `#参与贡献安全与许可证`) and the Chinese TOC anchor for the roadmap (`#后续计划021`); refreshed all 10 README screenshots for the rc.4 build (docs/images/readme/); updated release-package row.
- New clean public-release candidate package `release/ZW-0.2.0-rc.4/` — public source snapshot + built app + README images + licences, **no internal audit material** — with `SHA256SUMS.txt` and `PUBLIC-FILES.txt`; new ZIP `release/ZW-0.2.0-rc.4.zip`.
- Public file scope reviewed per file (RC.4); public allowlist / exclusion list / licence & IP audit / owner decisions recorded in the local release-prep audit.

### Unchanged
- No changes to simulation algorithms, balance controllers, physics model, application logic, tests or user-facing features.
- `LICENSE` was still the all-rights-reserved / evaluation-only placeholder at the prep stage; **no open-source licence had been selected** at that point. *(Superseded by the owner's decision in DSH-ZW-FINAL-PUBLICATION-001: project code adopted Apache-2.0 — see the final-publication entry below.)* Third-party components keep their own licences.
- Historical release candidates (`rc.1`, `rc.2`, `rc.3`) and historical audit material are unchanged.

## 0.2.0-rc.3 — 2026-12-17 — DSH-ZW-RELEASE-SPRINT-001 (release sprint)

Audit, one time-boxed recovery-stepping attempt, minimal release fixes, regression,
documentation and local release-candidate package. Verdict: **GO_WITH_RESERVATIONS**
(see `_audit/ZW-RELEASE-SPRINT-001/FINAL-RELEASE-REPORT.md`).

### Added
- Release-sprint audit evidence: `_audit/ZW-RELEASE-SPRINT-001/` (P0 audit, P1 recovery
  results, P2 fix log, P3 regression results, P4 documentation audit, P5 package
  validation, P6 release gate, SHA256SUMS, screenshots/evidence).
- Release materials: `LICENSE`, `THIRD-PARTY-NOTICES.md`, `CHANGELOG.md`,
  `CONTRIBUTING.md`, `SECURITY.md`, `docs/KNOWN-LIMITATIONS.md`, `docs/DEMO-GUIDE.md`.
- Bridge loopback hardening test `simulation/test_bridge_security.mjs` (11 checks) and
  P1 paired recovery experiment `simulation/experiments_recovery_sprint.py`.
- Release package builder/verifier: `scripts/build-release-sprint-package.mjs`,
  `scripts/verify-release-sprint-package.mjs`.
- Local release candidate package `release/ZW-0.2.0-rc.3/` (app + docs + reports +
  screenshots + licenses + SHA256SUMS).

### Changed (minimal, release-blocking / HIGH items only)
- **Security (HIGH)**: `simulation/worker_bridge.mjs` no longer defaults to
  `access-control-allow-origin: *`. Browser CORS is granted only to the local preview
  origins (`http://127.0.0.1:4173`, `http://localhost:4173`); a non-loopback `Host` header
  is rejected (403 FORBIDDEN_HOST, DNS-rebinding protection); state-changing POSTs /
  preflights from a foreign Origin are rejected (403 FORBIDDEN_ORIGIN); `ZW_SIM_ORIGIN`
  (comma-separated or `*`) is the explicit override. Non-browser clients (no Origin) are
  unaffected.
- **Honest default (HIGH)**: dynamic-balance "recovery stepping" is now **OFF by default**
  in the Simulation Lab (checkbox `recovery stepping (experimental — default off)`), since
  the P1 paired evaluation showed no positive ON/OFF benefit (and harm at 75 N forward /
  125 N backward / 400 N lateral). The feature remains available when explicitly enabled.
- **Release metadata (HIGH)**: version `0.2.0-rc.2` → `0.2.0-rc.3` (package.json,
  package-lock.json, docs); package description no longer claims "no real simulation".
- Documentation updated to the rc.3 state (real MuJoCo physics, free standing, dynamic
  balance, recovery-stepping status, test counts, MuJoCo install/run, known limitations).
- Dynamic-balance E2E/capture scripts updated for the default-OFF stepping state.

### Investigated / not adopted
- One concentrated recovery-stepping optimization attempt (adaptive early capture-point
  trigger, lateral landing reach clamp, shorter-swing probes, slip-filter probes): no
  improvement over the baseline and 3 regressions in the ON/OFF pairs; reverted. Full
  numbers and the reverted state are recorded in
  `_audit/ZW-RELEASE-SPRINT-001/P1-RECOVERY-RESULTS.md`. Controller defaults are identical
  to 0.2.0-rc.2 + ZW-DYNAMIC-BALANCE-001.

### Known limitations carried (see `docs/KNOWN-LIMITATIONS.md`)
- Recovery stepping lands steps but does not reliably recover after landing (P1 PARTIAL).
- Standing micro-rocking creep: 60 s in-contact ankle travel 0.335 m (0 ms latency) /
  1.827 m (20 ms latency) — target ≤ 0.15 m not met.
- 80 ms synthetic sensor latency destabilises dynamic balance (supported ≤ 40 ms with
  stepping OFF; ≤ 20 ms with stepping ON).
- Estimated-state dynamic balance authority is below the GT-based free-standing
  controller (≈100 N vs 170 N forward impulse); sustained forward push 30 N × 2 s falls.
- Real training / real evaluation / real robot hardware not implemented (MOCK only).
- Firefox/Safari not verified; real-GPU dynamic-balance FPS not verified this cycle;
  Chromium SVG-registry heap-growth issue not re-measured.
- 3 dev-only npm audit advisories (vitest/tinypool critical, @vitest/mocker moderate).
- Project code license not selected (all rights reserved placeholder; owner decision). *(Superseded — Apache-2.0 adopted by the owner on 2026-12-17; see the DSH-ZW-FINAL-PUBLICATION-001 entry.)*

## 0.2.0-rc.2 — 2026-12-16 — ZW-PRE-RELEASE-001

- Core runtime (task lifecycle state machine, scheduling, events/logs, results, artifact
  metadata, persistence, import/export, recovery), six product pages, shared 3D viewport,
  a11y pass, RC acceptance, release package `release/ZW-0.2.0-rc.2/`.
- 29 vitest files / 261 tests, 60 E2E, 51/51 acceptance workflows.
- MOCK engines only at this point; docs and package reflect the MOCK scope.

## 0.2.0-rc.1 — 2026-12-15 — first local release candidate

- Pre-release candidate: six-page MOCK front-end, runtime preview, screenshots and audit
  bundle (`_audit/ZW-PRE-RELEASE-001/`), package `release/ZW-0.2.0-rc.1/`.

## Post-rc.2 milestones in the workspace (code included in rc.3; separate audit dirs)

- **DSH-ZW-REAL-SIMULATION-001** — real MuJoCo 3.3.7 CPU physics via a local Python worker
  + loopback bridge: `stand` (legacy assisted virtual gantry) and `drop` scenarios,
  `REAL_PHYSICS_SIMULATION` labels, honest unavailability/error paths.
- **DSH-ZW-FREE-STANDING-001** — free-stand scenario (`balance-pd`, no gantry/assist):
  joint PD + gravity comp + ankle CoM/CoP feedback + fall detection; 300 s standing,
  pushes up to 170 N (0.1 s) recovered; boundary reported; 3D joint sync.
- **DSH-ZW-DYNAMIC-BALANCE-001** — synthetic IMU/encoder/contact sensors
  (`SYNTHETIC_SENSOR`) → independent state estimator (`ESTIMATED`, never GT) →
  capture-point dynamic-balance controller → experimental recovery stepping; 3D root-pose
  sync + estimate overlay; A–L benchmark; 13 reports. Verdict PASS_WITH_RESERVATIONS.

# THIRD-PARTY NOTICES — ZeroWorld 0.2.0-rc.4

This file lists the third-party components and assets used by ZeroWorld and their licenses.
ZeroWorld's own code and documentation are licensed under the Apache License 2.0 (see `LICENSE`,
Copyright 2026 Lei Meng). The third-party components and assets listed below keep their own
licences and are NOT relicensed under Apache-2.0.

## 1. Runtime JavaScript dependencies (shipped in `app/assets/*.js`)

| package | version | license | use |
|---|---|---|---|
| react | 19.1.10 | MIT | UI framework |
| react-dom | 19.1.10 | MIT | UI rendering |
| react-router-dom | 7.18.7 | MIT | six-page client routing |
| lucide-react | 0.544.0 | ISC | icons |
| three | 0.187.0 | MIT | 3D viewport (lazy chunk) |

The production bundle contains only these runtime dependencies plus ZeroWorld's own code.
(Each package's full licence text is available in `node_modules/<package>/LICENSE` in the
source workspace and from the public npm registry.)

## 2. Development / test dependencies (NOT shipped in the app bundle)

vite 6.4.6 (MIT), @vitejs/plugin-react 4.7.0 (MIT), typescript 5.8.3 (Apache-2.0),
vitest 3.2.7 (MIT), jsdom 26.1.0 (MIT), @testing-library/react 16.3.3 (MIT),
@testing-library/jest-dom 6.6.3 (MIT), @testing-library/user-event 14.6.15 (MIT),
@playwright/test 1.65.1 (Apache-2.0), @gltf-transform/{core,extensions,functions} 4.5.1
(MIT), draco3d 1.5.9 (Apache-2.0), meshoptimizer 1.3.0 (MIT), @types/node 26.6.12 (MIT),
@types/react 19.3.4 (MIT), @types/react-dom 19.3.0 (MIT), @types/three 0.187.0 (MIT).

Transitive dependency licences (from `node_modules/*/package.json` `license` fields, counted
in `_audit/ZW-PRE-RELEASE-001/DEPENDENCY-LICENSE-REPORT.md`): MIT 174, Apache-2.0 12,
ISC 8, BSD-2-Clause 2, BSD-3-Clause 2, MIT-0 1, Apache-2.0 AND LGPL-3.0-or-later 1,
CC-BY-4.0 1 — all permissive/public; the LGPL/CC-BY entries are transitive dev-only tools
and do not enter the production bundle.

Known dev-only advisories (`npm audit`, 2026-12-17): vitest (critical), tinypool
(critical), @vitest/mocker (moderate). All are devDependencies/test tooling, not in the
production bundle; fixing requires a semver-major vitest upgrade — tracked as a known
limitation for 0.2.1 (see `docs/KNOWN-LIMITATIONS.md`, `SECURITY.md`).

## 3. Robot model — Unitree H1 (3D asset + MJCF physics model)

- Asset: Unitree H1 description (MJCF / STL / GLB), from **MuJoCo Menagerie**, subdirectory
  `unitree_h1` (repository: https://github.com/google-deepmind/mujoco_menagerie, upstream
  commit `c78175e250ba36b0c131b8886bdce64eb77bb22a`).
- License: **BSD-3-Clause** — Copyright (c) 2016-2023 HangZhou YuShu TECHNOLOGY CO.,LTD.
  ("Unitree Robotics") All rights reserved. Redistribution requires retaining the copyright
  notice, conditions and disclaimer; the name of the copyright holder may not be used to
  endorse derived products.
- Full text: `app/models/h1/LICENSE`, `docs/model-source/unitree_h1/LICENSE`.
- Files shipped in the app: `app/models/h1/unitree-h1-meshopt.glb` (optimized build: welded
  + smooth normals + EXT_meshopt_compression; 21 meshes / 286,408 triangles; texture-free;
  `asset.copyright` set) + its `LICENSE` and `README.md`. Original STL/MJCF sources are in
  the source workspace under `docs/model-source/unitree_h1/` and `public/models/h1/`
  (rollback variants are kept in the source workspace only).
- The physics model (`simulation/models/h1_stand.xml`) is a mesh-free derivative of the
  Menagerie H1 kinematics/inertials (same BSD-3-Clause attribution applies); modifications
  are documented in `_audit/ZW-REAL-SIMULATION-001/MODEL-AUDIT.md`.

## 4. MuJoCo physics engine

- MuJoCo 3.3.7 (DeepMind) — **Apache-2.0** — used only by the optional local real-physics
  mode through the project-local Python environment (`.venv-mujoco`); not bundled in the
  static app and not installed by `npm ci`. License: https://github.com/google-deepmind/mujoco/blob/main/LICENSE
- Python 3.12.13 (PSF License), NumPy 2.5.5 (BSD-3-Clause), plus their transitive packages
  in the project-local `.venv-mujoco` (not shipped).

## 5. Fonts / icons / other assets

- Icons: lucide (ISC) via lucide-react.
- No paid or unlicensed assets; no textures; no external fonts bundled (system font stack).
- No analytics, no third-party network requests at runtime.

## 6. Attribution summary for redistribution

When redistributing ZeroWorld (or a release-candidate package), keep this file, the
`LICENSE` file (Apache-2.0 for ZeroWorld's own code), `app/models/h1/LICENSE`,
`app/models/h1/README.md` and `docs/model-source/unitree_h1/LICENSE` intact, together with
the notices they contain. Third-party components remain under their own licences; do not
apply Apache-2.0 to them.

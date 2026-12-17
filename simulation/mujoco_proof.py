"""DSH-ZW-REAL-SIMULATION-001 · P1 MuJoCo minimal technical proof.

Runs entirely on CPU (MuJoCo's physics is CPU-only; no GPU rendering involved).
Creates a tiny MJCF (sphere + box above a plane), steps the physics, verifies:
  - gravity acts (free-fall acceleration)
  - collision & contact occur (contact count / normal force)
  - state can be read (qpos/qvel/contact)
  - timing (steps/sec), numerical stability (no NaN/explosion)

Usage: .venv-mujoco/Scripts/python.exe simulation/mujoco_proof.py
Exit code 0 on all proofs passing.
"""
from __future__ import annotations

import json
import math
import platform
import sys
import time

import mujoco
import numpy as np

MJCF = """
<mujoco model="zw_minimal_proof">
  <option timestep="0.002" gravity="0 0 -9.81" integrator="implicitfast"/>
  <worldbody>
    <geom name="floor" type="plane" size="2 2 0.1" friction="0.8 0.01 0.001"/>
    <body name="ball" pos="0 0 1.0">
      <freejoint name="ball_free"/>
      <geom name="ball_geom" type="sphere" size="0.08" mass="1.0"/>
    </body>
    <body name="box" pos="0.6 0 0.1">
      <freejoint name="box_free"/>
      <geom name="box_geom" type="box" size="0.1 0.1 0.1" mass="2.0"/>
    </body>
  </worldbody>
</mujoco>
"""


def main() -> int:
    out: dict = {
        "python": platform.python_version(),
        "mujoco": mujoco.__version__,
        "numpy": np.__version__,
        "platform": platform.platform(),
    }
    model = mujoco.MjModel.from_xml_string(MJCF)
    data = mujoco.MjData(model)
    out["model"] = {
        "timestep": float(model.opt.timestep),
        "integrator": int(model.opt.integrator),
        "gravity": [float(v) for v in model.opt.gravity],
        "nq": int(model.nq),
        "nv": int(model.nv),
        "nbody": int(model.nbody),
        "ngeom": int(model.ngeom),
        "ncon_max": int(model.nconmax),
    }

    # --- 1) gravity: ball starts at z=1.0, measure free-fall acceleration over early steps ---
    ball_z0 = float(data.qpos[2])
    t0 = time.perf_counter()
    ball_z_prev = ball_z0
    t_prev = 0.0
    accs = []
    n_free_steps = 60  # 60 * 0.002 = 0.12 s of free fall (ball still in the air: drop ~0.07 m)
    for i in range(n_free_steps):
        mujoco.mj_step(model, data)
        z = float(data.qpos[2])
        t = float(data.time)
        if i >= 5:
            v = (z - ball_z_prev) / (t - t_prev)
            accs.append(v)
        ball_z_prev = z
        t_prev = t
    # velocity change over time → acceleration estimate from ball qvel[2]
    v_after = float(data.qvel[2])
    t_after = float(data.time)
    measured_g = -v_after / t_after if t_after > 0 else 0.0
    out["gravity"] = {
        "config_gravity": float(model.opt.gravity[2]),
        "start_z": ball_z0,
        "z_after_0.12s": float(data.qpos[2]),
        "vz_after_0.12s": v_after,
        "measured_g_mps2": round(measured_g, 3),
        "gravity_ok": abs(measured_g - 9.81) < 0.2,
    }

    # --- 2) continue until contact: ball hits the floor ---
    contacts_seen = 0
    max_contacts = 0
    max_contact_force = 0.0
    t_start = time.perf_counter()
    steps = 0
    nan = False
    z_min = float("inf")
    for i in range(1500):
        mujoco.mj_step(model, data)
        steps += 1
        ncon = int(data.ncon)
        max_contacts = max(max_contacts, ncon)
        if ncon > 0:
            contacts_seen += 1
            for ci in range(ncon):
                force = np.zeros(6)
                mujoco.mj_contactForce(model, data, ci, force)
                max_contact_force = max(max_contact_force, float(np.linalg.norm(force[:3])))
        if not np.all(np.isfinite(data.qpos)) or not np.all(np.isfinite(data.qvel)):
            nan = True
            break
        z_min = min(z_min, float(data.qpos[2]))
        if contacts_seen > 0 and data.time > 0.5:
            break
    wall = time.perf_counter() - t_start
    out["contact"] = {
        "contacts_seen": contacts_seen,
        "max_contacts_in_step": max_contacts,
        "max_contact_force_magnitude": round(max_contact_force, 3),
        "contact_ok": contacts_seen > 0 and max_contact_force > 0,
        "ball_z_min": round(z_min, 4),
        "sim_time": round(float(data.time), 3),
    }

    # --- 3) stability + performance over a longer run (5 s sim) ---
    mujoco.mj_resetData(model, data)
    t1 = time.perf_counter()
    n_steps = 5000
    unstable = False
    for _ in range(n_steps):
        mujoco.mj_step(model, data)
        if not np.all(np.isfinite(data.qpos)) or not np.all(np.isfinite(data.qvel)):
            unstable = True
            break
    wall_long = time.perf_counter() - t1
    out["stability"] = {
        "steps": n_steps,
        "sim_seconds": round(n_steps * float(model.opt.timestep), 3),
        "wall_seconds": round(wall_long, 4),
        "steps_per_second": round(n_steps / wall_long, 1),
        "finite": not unstable,
        "final_qpos_finite": bool(np.all(np.isfinite(data.qpos))),
        "ball_final_z": round(float(data.qpos[2]), 4),
    }
    out["first_sample_steps"] = {"steps": steps, "wall_seconds": round(wall, 4), "steps_per_second": round(steps / wall, 1) if wall > 0 else 0}

    out["proof"] = {
        "mujoco_step_executes": out["stability"]["finite"] and out["stability"]["steps"] == n_steps,
        "gravity_verified": out["gravity"]["gravity_ok"],
        "contact_verified": out["contact"]["contact_ok"],
        "state_readable": bool(np.isfinite(data.qpos[0])),
        "numerically_stable": out["stability"]["finite"] and not nan,
    }
    out["all_passed"] = all(out["proof"].values())
    print(json.dumps(out, indent=2))
    return 0 if out["all_passed"] else 1


if __name__ == "__main__":
    sys.exit(main())

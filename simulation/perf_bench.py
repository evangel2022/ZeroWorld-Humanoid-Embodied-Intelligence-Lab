"""DSH-ZW-REAL-SIMULATION-001 · physics throughput / memory benchmark (CPU MuJoCo).

Measures (real measurements, no estimates):
  - H1 stand scenario: steps/s and sim-time/real-time ratio for 1 s and 5 s runs
  - H1 drop scenario steps/s
  - model memory footprint (RSS of this process, mujoco nbody/ngeom)
  - 5 s continuous run stability check (finite)

Writes simulation/perf-bench.json.
"""
from __future__ import annotations

import json
import os
import platform
import sys
import time
from pathlib import Path

import mujoco
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
MODEL = ROOT / "simulation" / "models" / "h1_stand.xml"
OUT = ROOT / "simulation" / "perf-bench.json"
DT = 0.002
STANCE_DELTAS = {2: 0.2, 3: -0.2, 4: -0.05, 7: 0.2, 8: -0.2, 9: -0.05}


def rss_mb() -> float | None:
    try:
        if platform.system() == "Windows":
            import ctypes
            from ctypes import wintypes

            class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
                _fields_ = [("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD), ("PeakWorkingSetSize", ctypes.c_size_t), ("WorkingSetSize", ctypes.c_size_t), ("QuotaPeakPagedPoolUsage", ctypes.c_size_t), ("QuotaPagedPoolUsage", ctypes.c_size_t), ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t), ("QuotaNonPagedPoolUsage", ctypes.c_size_t), ("PagefileUsage", ctypes.c_size_t), ("PeakPagefileUsage", ctypes.c_size_t)]

            ctypes.windll.kernel32.GetCurrentProcess.restype = wintypes.HANDLE
            k32 = ctypes.windll.kernel32
            psapi = ctypes.windll.psapi
            h = k32.GetCurrentProcess()
            counters = PROCESS_MEMORY_COUNTERS()
            counters.cb = ctypes.sizeof(PROCESS_MEMORY_COUNTERS)
            if psapi.GetProcessMemoryInfo(h, ctypes.byref(counters), counters.cb):
                return round(counters.WorkingSetSize / (1024 * 1024), 1)
        return None
    except Exception:  # noqa: BLE001
        return None


def run_scenario(model, scenario: str, seconds: float) -> dict:
    d = mujoco.MjData(model)
    qadr = model.jnt_qposadr[model.jnt_type == mujoco.mjtJoint.mjJNT_HINGE]
    vadr = model.jnt_dofadr[model.jnt_type == mujoco.mjtJoint.mjJNT_HINGE]
    pelvis = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_BODY, "pelvis")
    floor = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_GEOM, "floor")
    mujoco.mj_resetDataKeyframe(model, d, 0)
    target = np.array(model.key_qpos[0][7:], dtype=float)
    if scenario == "stand":
        for i, dv in STANCE_DELTAS.items():
            target[i] += dv
        d.qpos[qadr] = target
        d.qpos[2] = 0.996
        gz = 0.996
    else:
        d.qpos[qadr] = target
        d.qpos[2] = float(model.key_qpos[0][2]) + 0.05
        gz = float(model.key_qpos[0][2])
    mujoco.mj_forward(model, d)
    p_radius = 0.0
    n = int(round(seconds / DT))
    t0 = time.perf_counter()
    floor_contacts = 0
    finite = True
    zmax = -1.0
    for i in range(n):
        if scenario == "stand":
            q = d.qpos[qadr]
            qd = d.qvel[vadr]
            bias = d.qfrc_bias[vadr]
            d.ctrl[:] = 600.0 * (target - q) - 40.0 * qd + bias
            x = d.qpos[0:3]
            v = d.qvel[0:3]
            w, qx, qy, qz = d.qpos[3:7]
            roll = np.arctan2(2 * (w * qx + qy * qz), 1 - 2 * (qx * qx + qy * qy))
            pitch = np.arcsin(max(-1.0, min(1.0, 2 * (w * qy - qz * qx))))
            F = np.array([3000.0 * (0.0 - x[0]) - 200.0 * v[0], 3000.0 * (0.0 - x[1]) - 200.0 * v[1], 5000.0 * (gz - x[2]) - 2000.0 * v[2]])
            T = np.array([-800.0 * roll - 60.0 * d.qvel[3], -800.0 * pitch - 60.0 * d.qvel[4], 0.0])
            d.xfrc_applied[pelvis, 0:3] = F
            d.xfrc_applied[pelvis, 3:6] = T
            p_radius = max(p_radius, float(np.linalg.norm(F)))
        else:
            d.ctrl[:] = 0.0
        mujoco.mj_step(model, d)
        for ci in range(d.ncon):
            c = d.contact[ci]
            if c.geom1 == floor or c.geom2 == floor:
                floor_contacts += 1
                break
        if i % 500 == 0:
            if not (np.all(np.isfinite(d.qpos)) and np.all(np.isfinite(d.qvel))):
                finite = False
                break
        zmax = max(zmax, float(d.qpos[2]))
    wall = time.perf_counter() - t0
    return {
        "scenario": scenario, "seconds": seconds, "steps": n, "wall_seconds": round(wall, 4),
        "steps_per_second": round(n / wall, 1) if wall > 0 else 0,
        "realtime_factor": round(seconds / wall, 2) if wall > 0 else 0,
        "sim_time_per_wall": round(seconds / wall, 2) if wall > 0 else 0,
        "finite": finite, "final_pelvis_z": round(float(d.qpos[2]), 4),
        "max_assist_force_n": round(p_radius, 2),
    }


def main() -> int:
    model = mujoco.MjModel.from_xml_path(str(MODEL))
    out = {
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "mujoco": mujoco.__version__, "numpy": np.__version__, "python": platform.python_version(),
        "cpu": platform.processor(), "machine": platform.machine(),
        "model": {"nq": int(model.nq), "nv": int(model.nv), "nu": int(model.nu), "nbody": int(model.nbody), "ngeom": int(model.ngeom), "timestep": float(model.opt.timestep)},
        "process_rss_mb_after": rss_mb(),
    }
    out["stand_1s"] = run_scenario(model, "stand", 1.0)
    out["stand_5s"] = run_scenario(model, "stand", 5.0)
    out["drop_1s"] = run_scenario(model, "drop", 1.0)
    out["process_rss_mb_end"] = rss_mb()
    OUT.write_text(json.dumps(out, indent=2), encoding="utf-8")
    print(json.dumps(out, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())

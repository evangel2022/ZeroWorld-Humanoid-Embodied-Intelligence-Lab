"""DSH-ZW-FREE-STANDING-001 · automated free-standing controller checks.

Fast, repeatable checks of the real `balance_controller.BalanceController` on the real
MuJoCo model with NO external assist (xfrc_applied = 0 except the test push):
  C1 static 10 s → standing, small tilt, CoM in support, zero assist/zero external force
  C2 100 N × 0.1 s push (+x) → recovered (standing)
  C3 400 N × 0.1 s push (+x) → FALLEN (fall detected, fall time recorded) — honest failure
  C4 controller `none` baseline → falls (the controller is what keeps it upright)
  C5 finite state throughout (no NaN/Inf)

Writes _audit/ZW-FREE-STANDING-001/evidence/free-stand-checks.json; exit 0 iff all pass.

Run: .venv-mujoco\\Scripts\\python.exe simulation\\test_free_stand.py
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import mujoco
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "simulation"))
from balance_controller import BalanceController, BalanceParams, quat_to_euler  # noqa: E402

MODEL = ROOT / "simulation" / "models" / "h1_stand.xml"
OUT = ROOT / "_audit" / "ZW-FREE-STANDING-001" / "evidence" / "free-stand-checks.json"
DT = 0.002
FREE_STAND_DELTAS = {2: 0.2, 3: -0.2, 7: 0.2, 8: -0.2}


def run(secs: float, perturbations: list[dict] | None = None, controller: str = "balance-pd") -> dict:
    m = mujoco.MjModel.from_xml_path(str(MODEL))
    d = mujoco.MjData(m)
    qadr = m.jnt_qposadr[m.jnt_type == mujoco.mjtJoint.mjJNT_HINGE]
    pelvis = mujoco.mj_name2id(m, mujoco.mjtObj.mjOBJ_BODY, "pelvis")
    target = np.array(m.key_qpos[0][7:], dtype=float)
    for i, dv in FREE_STAND_DELTAS.items():
        target[i] += dv
    mujoco.mj_resetDataKeyframe(m, d, 0)
    d.qpos[qadr] = target
    d.qpos[2] = 0.99
    d.qvel[:] = 0
    d.xfrc_applied[:] = 0
    mujoco.mj_forward(m, d)
    ctrl = BalanceController(m, BalanceParams()) if controller == "balance-pd" else None
    if ctrl:
        ctrl.reset(d, target)
    pert = perturbations or []
    max_xfrc = 0.0
    finite = True
    for i in range(int(round(secs / DT))):
        t = float(d.time)
        fx = fy = fz = 0.0
        for p in pert:
            if p["tStart"] <= t < p["tStart"] + p["duration"]:
                fx += p.get("fx", 0.0); fy += p.get("fy", 0.0); fz += p.get("fz", 0.0)
        d.xfrc_applied[pelvis, 0:6] = [fx, fy, fz, 0.0, 0.0, 0.0]
        # external force must be exactly the scheduled perturbation (zero when none) — no gantry/assist
        if not pert:
            max_xfrc = max(max_xfrc, float(np.max(np.abs(d.xfrc_applied))))
        if ctrl:
            d.ctrl[:] = ctrl.compute(d)
        else:
            d.ctrl[:] = 0.0
        mujoco.mj_step(m, d)
        if ctrl:
            ctrl.after_step(d)
        if not (np.all(np.isfinite(d.qpos)) and np.all(np.isfinite(d.qvel))):
            finite = False
            break
    out = {"steps": i + 1, "finite": finite, "maxAbsXfrcWithoutPerturbation": round(max_xfrc, 6)}
    if ctrl:
        out.update(ctrl.summary(float(d.time), i + 1))
        out["finalPitchDeg"] = round(float(math.degrees(quat_to_euler(d.qpos[3:7])[1])), 2)
        out["finalRollDeg"] = round(float(math.degrees(quat_to_euler(d.qpos[3:7])[0])), 2)
        out["finalPelvisZ"] = round(float(d.qpos[2]), 4)
        out["finalComX"] = round(float(d.subtree_com[pelvis][0]), 4)
    else:
        r, p, _ = quat_to_euler(d.qpos[3:7])
        out.update({"outcome": "no-control", "finalPitchDeg": round(math.degrees(p), 1), "finalPelvisZ": round(float(d.qpos[2]), 3), "maxAbsPitchDeg": round(abs(math.degrees(p)), 1)})
    return out


def main() -> int:
    OUT.parent.mkdir(parents=True, exist_ok=True)
    checks: dict = {}
    res: dict = {}
    # C1 static
    c1 = run(10.0)
    res["static_10s"] = c1
    checks["C1_static_standing"] = c1["outcome"] == "standing" and c1["fell"] is False
    checks["C1_static_small_tilt"] = c1["maxAbsPitchDeg"] < 3.0 and c1["maxAbsRollDeg"] < 1.0
    checks["C1_static_com_small"] = c1["maxComDeviationMm"] < 15.0
    checks["C1_static_no_assist"] = c1["assistForceN"] == 0 and c1["maxAbsXfrcWithoutPerturbation"] == 0.0
    checks["C1_static_finite"] = c1["finite"] is True
    # C2 100 N push recovered
    c2 = run(8.0, [{"tStart": 1.0, "duration": 0.1, "fx": 100.0, "fy": 0.0}])
    res["push_100N"] = c2
    checks["C2_push100_recovered"] = c2["outcome"] == "standing" and c2["fell"] is False
    # C3 400 N push falls (honest)
    c3 = run(6.0, [{"tStart": 1.0, "duration": 0.1, "fx": 400.0, "fy": 0.0}])
    res["push_400N"] = c3
    checks["C3_push400_fallen"] = c3["outcome"] == "fallen" and c3["fell"] is True and isinstance(c3["fallTimeS"], (int, float)) and c3["fallTimeS"] > 1.0
    checks["C3_fall_reason_recorded"] = isinstance(c3["fallReason"], str) and len(c3["fallReason"]) > 0
    # C4 no-control baseline falls
    c4 = run(3.0, controller="none")
    res["no_control"] = c4
    checks["C4_no_control_falls"] = c4["finalPelvisZ"] < 0.7 or abs(c4["finalPitchDeg"]) > 30
    # C5 numerical
    checks["C5_finite"] = all(r.get("finite", True) for r in res.values())
    ok = all(checks.values())
    OUT.write_text(json.dumps({"allPassed": ok, "checks": checks, "results": res}, indent=2), encoding="utf-8")
    print(json.dumps({"allPassed": ok, "checks": checks}, indent=2))
    print("static:", {k: c1[k] for k in ("outcome", "standTimeS", "maxAbsPitchDeg", "maxAbsRollDeg", "maxComDeviationMm", "maxAnkleTorqueNm", "saturatedSteps", "assistForceN")})
    print("push100:", {k: c2[k] for k in ("outcome", "maxAbsPitchDeg")})
    print("push400:", {k: c3[k] for k in ("outcome", "fell", "fallTimeS", "fallReason", "maxAbsPitchDeg")})
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())

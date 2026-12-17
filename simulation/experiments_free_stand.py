"""DSH-ZW-FREE-STANDING-001 · P3: free-standing stability experiments.

Runs the pre-registered experiment protocol (EXPERIMENT-PROTOCOL.md) with the real
`balance_controller.BalanceController` (the exact code the worker uses) on the real
MuJoCo model (`simulation/models/h1_stand.xml`, CPU). No external assist: xfrc_applied is
zero except for the scheduled perturbation pushes in B/C/D.

Experiments:
  A. static standing — 30 s and 60 s, no disturbance
  B. small disturbance — 50 N × 0.1 s pushes in +x, -x, +y, -y at t=2 s (recovery trace)
  C. disturbance intensity sweep — +x/-x 0..400 N (0.1 s) and duration sweep, to find the
     stability boundary (we do NOT assume all recoverable)
  D. repeated randomised trials — 5 seeds (fixed RNG): initial pose noise ±0.5°, push
     magnitude 40..120 N at a random time/direction; report success rate, fall rate,
     recovery time
  E. initial posture variations — hip_pitch/knee/ankle offsets (still no assist)
  F. no-control baseline — controller `none` falls (sanity: the controller is doing the work)

Writes:
  _audit/ZW-FREE-STANDING-001/evidence/experiments.json
  _audit/ZW-FREE-STANDING-001/evidence/trace-*.json  (a few representative traces)

Run: .venv-mujoco\\Scripts\\python.exe simulation\\experiments_free_stand.py
"""
from __future__ import annotations

import json
import math
import sys
import time
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "simulation"))
import mujoco  # noqa: E402
from balance_controller import BalanceController, BalanceParams, quat_to_euler  # noqa: E402

MODEL = ROOT / "simulation" / "models" / "h1_stand.xml"
OUT_DIR = ROOT / "_audit" / "ZW-FREE-STANDING-001" / "evidence"
OUT_DIR.mkdir(parents=True, exist_ok=True)
OUT = OUT_DIR / "experiments.json"

FREE_STAND_DELTAS = {2: 0.2, 3: -0.2, 7: 0.2, 8: -0.2}  # hip_pitch -0.2, knee 0.6, ankle -0.4 (flat foot)
FREE_STAND_Z = 0.99
DT = 0.002


class Sim:
    def __init__(self):
        self.m = mujoco.MjModel.from_xml_path(str(MODEL))
        self.d = mujoco.MjData(self.m)
        self.qadr = self.m.jnt_qposadr[self.m.jnt_type == mujoco.mjtJoint.mjJNT_HINGE]
        self.vadr = self.m.jnt_dofadr[self.m.jnt_type == mujoco.mjtJoint.mjJNT_HINGE]
        self.pelvis = mujoco.mj_name2id(self.m, mujoco.mjtObj.mjOBJ_BODY, "pelvis")
        self.base_target = np.array(self.m.key_qpos[0][7:], dtype=float)
        for i, dv in FREE_STAND_DELTAS.items():
            self.base_target[i] += dv

    def run(self, params: BalanceParams | None = None, target: np.ndarray | None = None, secs: float = 10.0,
            perturbations: list[dict] | None = None, z0: float = FREE_STAND_Z,
            initial_vel: np.ndarray | None = None, trace: bool = False, trace_every: float = 0.25) -> dict:
        m, d = self.m, self.d
        tgt = (self.base_target if target is None else np.clip(np.asarray(target, dtype=float), -1.5, 2.5)).copy()
        ctrl = BalanceController(m, params or BalanceParams())
        mujoco.mj_resetDataKeyframe(m, d, 0)
        d.qpos[self.qadr] = tgt
        d.qpos[2] = z0
        d.qvel[:] = 0
        if initial_vel is not None:
            d.qvel[: len(initial_vel)] = initial_vel
        d.xfrc_applied[:] = 0
        mujoco.mj_forward(m, d)
        ctrl.reset(d, tgt)
        pert = perturbations or []
        n = int(round(secs / DT))
        tr = []
        t_wall0 = time.perf_counter()
        for i in range(n):
            tau = ctrl.compute(d)
            d.ctrl[:] = tau
            t = float(d.time)
            fx = fy = fz = 0.0
            for p in pert:
                if p["tStart"] <= t < p["tStart"] + p["duration"]:
                    fx += p.get("fx", 0.0); fy += p.get("fy", 0.0); fz += p.get("fz", 0.0)
            d.xfrc_applied[self.pelvis, 0:3] = [fx, fy, fz]
            if not (np.all(np.isfinite(d.qpos)) and np.all(np.isfinite(d.qvel))):
                return {"outcome": "numerical", "fell": True, "t": round(t, 3), "finite": False}
            mujoco.mj_step(m, d)
            obs = ctrl.after_step(d)
            if trace and i % int(round(trace_every / DT)) == 0:
                tr.append({
                    "t": round(float(d.time), 3),
                    "pitch_deg": round(obs["pitch_deg"], 3), "roll_deg": round(obs["roll_deg"], 3),
                    "com_x": obs["com"][0], "com_y": obs["com"][1], "com_vx": obs["com_vx"],
                    "com_dev_x_mm": obs["com_dev_x_mm"], "margin_x_mm": obs["margin_x_mm"],
                    "in_support": obs["in_support"], "contacts": (obs["support"] or {}).get("contacts", 0),
                    "ankle_torque_nm": round(float(ctrl.last_tau[4]), 2),
                    "perturbation_force_n": round(math.hypot(fx, fy, fz), 1),
                    "fallen": bool(ctrl.fallen),
                })
        wall = time.perf_counter() - t_wall0
        s = ctrl.summary(float(d.time), n)
        s["wallSeconds"] = round(wall, 4)
        s["stepsPerSecond"] = round(n / wall, 1) if wall > 0 else 0
        s["finalPitchDeg"] = round(float(math.degrees(quat_to_euler(d.qpos[3:7])[1])), 2)
        s["finalRollDeg"] = round(float(math.degrees(quat_to_euler(d.qpos[3:7])[0])), 2)
        s["finalComX"] = round(float(d.subtree_com[self.pelvis][0]), 4)
        s["finalComY"] = round(float(d.subtree_com[self.pelvis][1]), 4)
        s["finite"] = bool(np.all(np.isfinite(d.qpos)) and np.all(np.isfinite(d.qvel)))
        if trace:
            s["trace"] = tr
        return s


def recovery_time(trace: list[dict], push_t: float, push_dur: float, tol_pitch_deg: float = 0.5, tol_mm: float = 2.0) -> float | None:
    """Recovery time = first time after the push ends from which pitch and CoM deviation stay
    within `tol_pitch_deg` / `tol_mm` of their pre-push baseline for the remainder of the trace.
    Returns None if the trace never settles (e.g. fallen)."""
    pre = [p for p in trace if p["t"] < push_t]
    if not pre:
        return None
    p_base = pre[-1]["pitch_deg"]
    c_base = pre[-1]["com_dev_x_mm"]
    end_t = push_t + push_dur
    t_rec = None
    for p in trace:
        if p["t"] < end_t:
            continue
        ok = abs(p["pitch_deg"] - p_base) < tol_pitch_deg and abs(p["com_dev_x_mm"] - c_base) < tol_mm
        if not ok:
            t_rec = None
        elif t_rec is None:
            t_rec = p["t"]
    return None if t_rec is None else round(t_rec - end_t, 2)


def main() -> int:
    sim = Sim()
    out: dict = {"generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "mujoco": mujoco.__version__, "numpy": np.__version__,
                 "controller": "balance-pd (balance_controller.BalanceController)", "params": BalanceParams().to_dict(),
                 "model": "simulation/models/h1_stand.xml", "timestep": DT, "assist": "none (xfrc_applied=0 except perturbation pushes)"}
    # ---------- F. no-control baseline (sanity: the controller does the work) ----------
    m, d = sim.m, sim.d
    mujoco.mj_resetDataKeyframe(m, d, 0)
    d.qpos[sim.qadr] = sim.base_target.copy(); d.qpos[2] = FREE_STAND_Z; d.qvel[:] = 0; d.xfrc_applied[:] = 0
    mujoco.mj_forward(m, d)
    fell_t = None
    for i in range(int(6.0 / DT)):
        d.ctrl[:] = 0
        d.xfrc_applied[:] = 0
        mujoco.mj_step(m, d)
        r, p, _ = quat_to_euler(d.qpos[3:7])
        if fell_t is None and (abs(math.degrees(p)) > 30 or abs(math.degrees(r)) > 30 or d.qpos[2] < 0.7):
            fell_t = round(float(d.time), 3)
    out["F_no_control_baseline"] = {"fell": fell_t is not None, "fallTimeS": fell_t, "finalPitchDeg": round(float(math.degrees(quat_to_euler(d.qpos[3:7])[1])), 1),
                                    "note": "controller none: zero joint torques — the robot falls, so the balance-pd controller is what keeps it standing."}

    # ---------- A. static standing ----------
    a30 = sim.run(secs=30.0)
    a60 = sim.run(secs=60.0)
    a300 = sim.run(secs=300.0, trace=False)
    out["A_static"] = {
        "30s": {k: a30[k] for k in ("outcome", "fell", "fallTimeS", "standTimeS", "maxAbsPitchDeg", "maxAbsRollDeg", "maxComDeviationMm", "minSupportMarginMm", "maxAnkleTorqueNm", "maxTorqueRatio", "saturatedSteps", "finalPitchDeg", "finalRollDeg", "finalComX", "finalComY", "finite", "stepsPerSecond", "simulatedTimeS")},
        "60s": {k: a60[k] for k in ("outcome", "fell", "fallTimeS", "standTimeS", "maxAbsPitchDeg", "maxAbsRollDeg", "maxComDeviationMm", "minSupportMarginMm", "maxAnkleTorqueNm", "maxTorqueRatio", "saturatedSteps", "finalPitchDeg", "finalRollDeg", "finalComX", "finalComY", "finite", "stepsPerSecond", "simulatedTimeS")},
        "300s": {k: a300[k] for k in ("outcome", "fell", "fallTimeS", "standTimeS", "maxAbsPitchDeg", "maxAbsRollDeg", "maxComDeviationMm", "minSupportMarginMm", "maxAnkleTorqueNm", "maxTorqueRatio", "saturatedSteps", "finalPitchDeg", "finalRollDeg", "finalComX", "finalComY", "finite", "stepsPerSecond", "simulatedTimeS")},
    }
    # trace for the 30 s static (0.5 s sampling) — saved separately
    a30t = sim.run(secs=30.0, trace=True, trace_every=0.5)
    (OUT_DIR / "trace-static-30s.json").write_text(json.dumps({"params": BalanceParams().to_dict(), "trace": a30t["trace"]}, indent=1), encoding="utf-8")

    # ---------- B. small disturbance (50 N × 0.1 s, t=2 s) ----------
    b_out = {}
    for name, fx, fy in (("+x", 50.0, 0.0), ("-x", -50.0, 0.0), ("+y", 0.0, 50.0), ("-y", 0.0, -50.0)):
        r = sim.run(secs=10.0, perturbations=[{"tStart": 2.0, "duration": 0.1, "fx": fx, "fy": fy}], trace=True, trace_every=0.1)
        rt = recovery_time(r["trace"], 2.0, 0.1)
        tr = r.pop("trace")
        r["recoveryTimeS"] = rt
        b_out[name] = r
        (OUT_DIR / f"trace-push50-{name.strip('+-')}{'x' if fx else 'y'}{'pos' if (fx > 0 or fy > 0) else 'neg'}.json").write_text(json.dumps({"perturbation": {"fx": fx, "fy": fy, "tStart": 2.0, "duration": 0.1}, "trace": tr}, indent=1), encoding="utf-8")
    out["B_small_disturbance_50N_0.1s"] = b_out

    # ---------- C. intensity sweep / boundary ----------
    def sweep(axis: str, values: list[float], duration: float = 0.1) -> list[dict]:
        rows = []
        for f in values:
            fx, fy = (f, 0.0) if axis == "x" else (0.0, f)
            r = sim.run(secs=8.0, perturbations=[{"tStart": 2.0, "duration": duration, "fx": fx, "fy": fy}], trace=True, trace_every=0.02)
            rt = recovery_time(r["trace"], 2.0, duration)
            tr = r.pop("trace")
            rows.append({"forceN": f, "durationS": duration, "outcome": r["outcome"], "fell": r["fell"], "fallTimeS": r["fallTimeS"],
                         "fallReason": r["fallReason"], "maxAbsPitchDeg": r["maxAbsPitchDeg"], "maxAbsRollDeg": r["maxAbsRollDeg"],
                         "maxComDeviationMm": r["maxComDeviationMm"], "recoveryTimeS": rt,
                         "standTimeS": r["standTimeS"], "saturatedSteps": r["saturatedSteps"], "maxAnkleTorqueNm": r["maxAnkleTorqueNm"]})
        return rows

    xs = [0, 25, 50, 75, 100, 120, 140, 150, 160, 170, 180, 200, 250, 300, 400]
    c_x = sweep("x", xs, 0.1)
    c_mx = sweep("x", [-f for f in [25, 50, 75, 100, 120, 140, 150, 160, 170, 180, 200, 250, 300]], 0.1)
    c_y = sweep("y", [50, 100, 150, 200, 300, 400, 500, 600, 800], 0.1)
    c_dur = []
    for dur in (0.05, 0.1, 0.2, 0.5):
        for f in (20, 50, 80, 100, 150, 200, 300, 400, 500):
            r = sim.run(secs=8.0, perturbations=[{"tStart": 2.0, "duration": dur, "fx": f, "fy": 0.0}])
            c_dur.append({"forceN": f, "durationS": dur, "impulseNs": round(f * dur, 2), "outcome": r["outcome"], "fell": r["fell"], "fallTimeS": r["fallTimeS"], "maxAbsPitchDeg": r["maxAbsPitchDeg"]})

    def summarize(rows: list[dict]) -> dict:
        stable = [r["forceN"] for r in rows if r["outcome"] == "standing"]
        fell = [r["forceN"] for r in rows if r["fell"]]
        abs_stable = [abs(v) for v in stable if v != 0]
        abs_fell = [abs(v) for v in fell]
        return {"maxStableAbsN": max(abs_stable) if abs_stable else None, "minFallAbsN": min(abs_fell) if abs_fell else None,
                "stableForcesN": stable, "fallForcesN": fell,
                "note": "forces applied for 0.1 s on the pelvis; sign = +x (toward toes) / -x (toward heels) / +-y lateral; magnitudes are absolute"}

    out["C_intensity_sweep_0.1s"] = {
        "x_positive": {"rows": c_x, "summary": summarize(c_x)},
        "x_negative": {"rows": c_mx, "summary": summarize(c_mx)},
        "y_lateral": {"rows": c_y, "summary": summarize(c_y)},
        "duration_scan_x_positive": c_dur,
    }

    # ---------- C2. sustained push (steady force for 2 s, t=1..3 s) ----------
    c_sust = []
    for f in (10, 20, 30, 40, 50, 60, 80, 100):
        r = sim.run(secs=9.0, perturbations=[{"tStart": 1.0, "duration": 2.0, "fx": float(f), "fy": 0.0}], trace=True, trace_every=0.02)
        tr = r.pop("trace")
        c_sust.append({"forceN": f, "durationS": 2.0, "outcome": r["outcome"], "fell": r["fell"], "fallTimeS": r["fallTimeS"],
                       "fallReason": r["fallReason"], "maxAbsPitchDeg": r["maxAbsPitchDeg"],
                       "maxComDeviationMm": r["maxComDeviationMm"], "saturatedSteps": r["saturatedSteps"]})
    out["C2_sustained_push_2s"] = c_sust

    # ---------- D. randomised repeated trials (5 seeds) ----------
    d_rows = []
    for seed in range(5):
        rng = np.random.default_rng(seed)
        # initial pose noise ±0.5° on the 6 leg joints
        tgt = sim.base_target.copy()
        for j in (2, 3, 4, 7, 8, 9):
            tgt[j] += math.radians(float(rng.uniform(-0.5, 0.5)))
        mag = float(rng.uniform(40, 120))
        ang = float(rng.uniform(0, 2 * math.pi))
        t_start = float(rng.uniform(1.5, 4.0))
        pert = [{"tStart": round(t_start, 3), "duration": 0.1, "fx": round(mag * math.cos(ang), 2), "fy": round(mag * math.sin(ang), 2)}]
        r = sim.run(target=tgt, secs=12.0, perturbations=pert, trace=True, trace_every=0.02)
        rt = recovery_time(r["trace"], t_start, 0.1)
        r.pop("trace")
        d_rows.append({"seed": seed, "perturbation": pert[0], "forceMagnitudeN": round(mag, 1), "recoveryTimeS": rt,
                       "outcome": r["outcome"], "fell": r["fell"], "fallTimeS": r["fallTimeS"], "standTimeS": r["standTimeS"],
                       "maxAbsPitchDeg": r["maxAbsPitchDeg"], "maxAbsRollDeg": r["maxAbsRollDeg"], "maxComDeviationMm": r["maxComDeviationMm"]})
    d_stand = [r for r in d_rows if r["outcome"] == "standing"]
    d_fell = [r for r in d_rows if r["fell"]]
    out["D_randomised_trials"] = {
        "seeds": 5, "rows": d_rows,
        "successRate": round(len(d_stand) / len(d_rows), 3), "fallRate": round(len(d_fell) / len(d_rows), 3),
        "meanRecoveryTimeS": round(float(np.mean([r["recoveryTimeS"] for r in d_stand])), 2) if d_stand else None,
    }

    # ---------- E. initial posture variations ----------
    e_rows = []
    for name, delta, idx in (
        ("hip_pitch_-3deg", -0.05, (2, 7)), ("hip_pitch_+3deg", 0.05, (2, 7)),
        ("knee_-3deg", -0.05, (3, 8)), ("knee_+3deg", 0.05, (3, 8)),
        ("ankle_-3deg", -0.05, (4, 9)), ("ankle_+3deg", 0.05, (4, 9)),
    ):
        tgt = sim.base_target.copy()
        for j in idx:
            tgt[j] += delta
        r = sim.run(target=tgt, secs=10.0)
        e_rows.append({"variation": name, "deltaRad": delta, "outcome": r["outcome"], "fell": r["fell"], "fallTimeS": r["fallTimeS"], "maxAbsPitchDeg": r["maxAbsPitchDeg"], "maxAbsRollDeg": r["maxAbsRollDeg"], "finalPitchDeg": r["finalPitchDeg"]})
    out["E_initial_posture_variations"] = e_rows

    # ---------- G. start from a few cm higher (drop-in landing: settle into standing) ----------
    g_rows = []
    for z0 in (0.99, 1.01, 1.03, 1.05, 1.08, 1.12):
        r = sim.run(secs=8.0, z0=z0)
        g_rows.append({"startZ": z0, "outcome": r["outcome"], "fell": r["fell"], "fallTimeS": r["fallTimeS"], "maxAbsPitchDeg": r["maxAbsPitchDeg"], "finalPitchDeg": r["finalPitchDeg"], "maxAnkleTorqueNm": r["maxAnkleTorqueNm"], "saturatedSteps": r["saturatedSteps"]})
    out["G_start_height_scan"] = g_rows

    OUT.write_text(json.dumps(out, indent=1), encoding="utf-8")
    # console summary
    print("F baseline fell:", out["F_no_control_baseline"]["fell"], "at", out["F_no_control_baseline"]["fallTimeS"])
    for k, v in out["A_static"].items():
        print(f"A static {k}: outcome={v['outcome']} standT={v['standTimeS']} maxPitch={v['maxAbsPitchDeg']} maxRoll={v['maxAbsRollDeg']} comDev={v['maxComDeviationMm']} maxAnkle={v['maxAnkleTorqueNm']} ratio={v['maxTorqueRatio']} finalPitch={v['finalPitchDeg']} sps={v['stepsPerSecond']}")
    for name, r in out["B_small_disturbance_50N_0.1s"].items():
        print(f"B {name}: outcome={r['outcome']} maxPitch={r['maxAbsPitchDeg']} maxRoll={r['maxAbsRollDeg']} recovery={r['recoveryTimeS']}s")
    print("C boundary x+:", out["C_intensity_sweep_0.1s"]["x_positive"]["summary"])
    print("C boundary x-:", out["C_intensity_sweep_0.1s"]["x_negative"]["summary"])
    print("C boundary y:", out["C_intensity_sweep_0.1s"]["y_lateral"]["summary"])
    print("C2 sustained 2s:", [(r["forceN"], r["outcome"], r["maxAbsPitchDeg"]) for r in c_sust])
    print("D randomised:", out["D_randomised_trials"]["successRate"], "success,", out["D_randomised_trials"]["fallRate"], "fall, mean recovery", out["D_randomised_trials"]["meanRecoveryTimeS"])
    for r in out["E_initial_posture_variations"]:
        print(f"E {r['variation']}: {r['outcome']} maxPitch={r['maxAbsPitchDeg']} finalPitch={r['finalPitchDeg']}")
    for r in out["G_start_height_scan"]:
        print(f"G startZ={r['startZ']}: {r['outcome']} maxPitch={r['maxAbsPitchDeg']} finalPitch={r['finalPitchDeg']}")
    print("wrote", OUT)
    return 0


if __name__ == "__main__":
    sys.exit(main())

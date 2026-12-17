"""DSH-ZW-DYNAMIC-BALANCE-001 · P5: reproducibility & robustness benchmark (A–L).

Pre-registered criteria: _audit/ZW-DYNAMIC-BALANCE-001/EXPERIMENT-PROTOCOL.md (§4).
Runs closed-loop dynamic balance (synthetic sensors → estimator → controller → MuJoCo)
and writes _audit/ZW-DYNAMIC-BALANCE-001/evidence/experiments-dynamic-balance.json.

Run:  .venv-mujoco\\Scripts\\python.exe simulation\\experiments_dynamic_balance.py [--quick]
"""
from __future__ import annotations

import argparse
import json
import math
import sys
import time
from dataclasses import asdict
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from dyn_sim import run_dyn, DynRunResult  # noqa: E402
from dynamic_balance_controller import DynBalanceParams  # noqa: E402
from sensor_model import SensorConfig  # noqa: E402
from h1_stance import EQUILIBRIUM_Q, EQUILIBRIUM_PELVIS, EQUILIBRIUM_QUAT  # noqa: E402
from state_estimator import q_from_euler  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "_audit" / "ZW-DYNAMIC-BALANCE-001" / "evidence"
OUT_DIR.mkdir(parents=True, exist_ok=True)
OUT = OUT_DIR / "experiments-dynamic-balance.json"

PUSH_T0 = 2.0
PUSH_DUR = 0.1


def P(**kw):
    """P2 baseline params: recovery stepping disabled for A-J (stepping is evaluated in K)."""
    return DynBalanceParams(step_enabled=False, **kw)

FP_KEYS = ("index", "direction", "swingFoot", "tStart", "tEnd", "durationS", "plannedXY", "actualXY", "landingErrorM", "swingHeightM", "landedContact", "success", "reason")


def trial_record(tag: str, r: DynRunResult, recovered: bool | None = None, extra: dict | None = None) -> dict:
    d = {
        "tag": tag,
        "outcome": r.outcome,
        "fell": r.fell,
        "fallTimeS": r.fall_time_s,
        "standTimeS": r.stand_time_s,
        "recovered": recovered,
        "recoveryTimeS": r.recovery_time_s,
        "gtMaxPitchDeg": r.gt_max_pitch_deg,
        "gtMaxRollDeg": r.gt_max_roll_deg,
        "gtFinalPitchDeg": r.gt_final_pitch_deg,
        "gtFinalRollDeg": r.gt_final_roll_deg,
        "gtMinPelvisZ": r.gt_min_pelvis_z,
        "gtMaxComSpeed": r.gt_max_com_speed,
        "stepsPlanned": r.steps_planned,
        "stepsLanded": r.steps_landed,
        "stepsSuccess": r.steps_success,
        "stepSuccessRate": r.step_success_rate,
        "maxStepLandingErrorM": r.max_step_landing_error_m,
        "steps": [{k: (round(float(s[k]), 4) if isinstance(s[k], (int, float)) and s[k] is not None else s[k]) for k in FP_KEYS} for s in r.step_records],
        "footSlipTotalM": r.foot_slip_total_m,
        "torqueSaturationFraction": r.torque_saturation_fraction,
        "maxTorqueRatio": r.max_torque_ratio,
        "ikFailures": r.ik_failures,
        "attitudeErrRmseDeg": r.attitude_err_rmse_deg,
        "attitudeErrMaxDeg": r.attitude_err_max_deg,
        "comErrRmseMm": r.com_err_rmse_mm,
        "comErrMaxMm": r.com_err_max_mm,
        "copErrRmseMm": r.cop_err_rmse_mm,
        "estQualityCounts": r.est_quality_counts,
        "anomalyFlags": r.anomaly_flags,
        "wallSeconds": r.wall_seconds,
        "stepsPerSecond": r.steps_per_second,
        "seconds": r.seconds,
        "friction": r.friction,
    }
    if extra:
        d.update(extra)
    return d


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--quick", action="store_true", help="small subset for a smoke test")
    args = ap.parse_args()
    t_all = time.time()
    out: dict = {
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "protocol": "_audit/ZW-DYNAMIC-BALANCE-001/EXPERIMENT-PROTOCOL.md (§4, pre-registered)",
        "pipeline": "MuJoCo GT -> SyntheticSensors (SYNTHETIC_SENSOR) -> StateEstimator -> DynamicBalanceController -> MuJoCo",
        "controllerDefaults": P().to_dict(),
        "sensorDefaults": SensorConfig().to_dict(),
        "assistApplied": False,
        "scenarios": {},
        "criteria": {},
    }
    quiet = args.quick

    def p(*a):
        if not quiet:
            print(*a, flush=True)

    # ---------------- L: no-control reference (also fall detector check) ----------------
    r = run_dyn("L_no_control", P(), seconds=5.0, no_control=True)
    out["scenarios"]["L_no_control"] = [trial_record("L_no_control", r)]
    p("L no-control: fell", r.fell, "fallTimeS", r.fall_time_s)

    # ---------------- A: no disturbance 60 s ----------------
    r = run_dyn("A_nodisturbance", P(), seconds=10.0 if args.quick else 60.0)
    rec = trial_record("A_nodisturbance", r, recovered=None)
    A_pass = bool((not r.fell) and r.steps_planned == 0 and r.gt_max_pitch_deg <= 6.0 and r.gt_max_roll_deg <= 3.0
                  and r.gt_max_com_speed <= 0.3 and r.foot_slip_total_m <= 0.15 and r.torque_saturation_fraction <= 0.005)
    out["scenarios"]["A_nodisturbance"] = [rec]
    out["criteria"]["A"] = {"pass": A_pass, "maxPitchDeg": r.gt_max_pitch_deg, "maxRollDeg": r.gt_max_roll_deg, "comSpeed": r.gt_max_com_speed,
                            "slipM": r.foot_slip_total_m, "saturation": r.torque_saturation_fraction, "steps": r.steps_planned}
    p("A no-disturbance:", "PASS" if A_pass else "FAIL", "pitch", r.gt_max_pitch_deg, "roll", r.gt_max_roll_deg, "slip", r.foot_slip_total_m, "sat", r.torque_saturation_fraction, "steps", r.steps_planned, "attErr", r.attitude_err_rmse_deg, "comErr", r.com_err_rmse_mm)

    # ---------------- B: forward impulses ----------------
    levels = [50, 75, 100, 125, 150, 200]
    if args.quick:
        levels = [50, 100, 150]
    B = []
    for fx in levels:
        r = run_dyn(f"B_fwd_{fx}", P(), seconds=7.0, perturbations=[{"tStart": PUSH_T0, "duration": PUSH_DUR, "fx": fx, "fy": 0}], recovery_window=(PUSH_T0, PUSH_T0 + PUSH_DUR))
        recovered = bool(r.outcome == "standing" and r.recovery_time_s is not None)
        B.append(trial_record(f"B_forward_{fx}N", r, recovered, {"push": {"fx": fx, "fy": 0, "tStart": PUSH_T0, "duration": PUSH_DUR}}))
        p(f"B +x{fx}N:", r.outcome, "rec", r.recovery_time_s, "steps", r.steps_planned, "maxPitch", r.gt_max_pitch_deg)
    B_rec = sum(1 for b in B if b["recovered"])
    out["scenarios"]["B_forward_impulse"] = B
    out["criteria"]["B"] = {"pass": B_rec / len(B) >= 0.5, "recovered": B_rec, "levels": len(B), "minRecoveredN": max([b["push"]["fx"] for b in B if b["recovered"]], default=None),
                            "firstFallenN": min([b["push"]["fx"] for b in B if not b["recovered"]], default=None)}
    p("B forward:", f"{B_rec}/{len(B)} recovered")

    # ---------------- C: backward impulses ----------------
    C = []
    for fx in levels:
        r = run_dyn(f"C_bwd_{fx}", P(), seconds=7.0, perturbations=[{"tStart": PUSH_T0, "duration": PUSH_DUR, "fx": -fx, "fy": 0}], recovery_window=(PUSH_T0, PUSH_T0 + PUSH_DUR))
        recovered = bool(r.outcome == "standing" and r.recovery_time_s is not None)
        C.append(trial_record(f"C_backward_{fx}N", r, recovered, {"push": {"fx": -fx, "fy": 0, "tStart": PUSH_T0, "duration": PUSH_DUR}}))
        p(f"C -x{fx}N:", r.outcome, "rec", r.recovery_time_s, "steps", r.steps_planned, "maxPitch", r.gt_max_pitch_deg)
    C_rec = sum(1 for c in C if c["recovered"])
    out["scenarios"]["C_backward_impulse"] = C
    out["criteria"]["C"] = {"pass": C_rec / len(C) >= 0.5, "recovered": C_rec, "levels": len(C), "minRecoveredN": max([c["push"]["fx"] * -1 for c in C if c["recovered"]], default=None),
                            "firstFallenN": min([c["push"]["fx"] * -1 for c in C if not c["recovered"]], default=None)}
    p("C backward:", f"{C_rec}/{len(C)} recovered")

    # ---------------- D: lateral impulses (±y) ----------------
    D = []
    for fy in ([150, 250, 300, 350, 400] if not args.quick else [150, 300, 400]):
        for sgn in (1, -1):
            r = run_dyn(f"D_lat_{sgn*fy}", P(), seconds=7.0, perturbations=[{"tStart": PUSH_T0, "duration": PUSH_DUR, "fx": 0, "fy": sgn * fy}], recovery_window=(PUSH_T0, PUSH_T0 + PUSH_DUR))
            recovered = bool(r.outcome == "standing" and r.recovery_time_s is not None)
            D.append(trial_record(f"D_lateral_{sgn*fy:+d}N", r, recovered, {"push": {"fx": 0, "fy": sgn * fy, "tStart": PUSH_T0, "duration": PUSH_DUR}}))
            p(f"D y{sgn*fy:+d}N:", r.outcome, "rec", r.recovery_time_s, "steps", r.steps_planned, "maxRoll", r.gt_max_roll_deg)
    D_rec = sum(1 for d in D if d["recovered"])
    out["scenarios"]["D_lateral_impulse"] = D
    out["criteria"]["D"] = {"pass": D_rec / len(D) >= 0.5, "recovered": D_rec, "trials": len(D)}
    p("D lateral:", f"{D_rec}/{len(D)} recovered")

    # ---------------- E: sustained push 2 s ----------------
    E = []
    for axis, val in [("x", 30), ("x", 40), ("x", 50), ("y", 30), ("y", 40), ("y", 50)]:
        if args.quick and val == 40:
            continue
        pf = {"tStart": PUSH_T0, "duration": 2.0, "fx": val if axis == "x" else 0, "fy": val if axis == "y" else 0}
        r = run_dyn(f"E_{axis}{val}", P(), seconds=8.0, perturbations=[pf], recovery_window=(PUSH_T0, PUSH_T0 + 2.0))
        recovered = bool(r.outcome == "standing" and r.recovery_time_s is not None)
        E.append(trial_record(f"E_sustained_{axis}{val}N_2s", r, recovered, {"push": pf}))
        p(f"E sustained {axis}{val}N 2s:", r.outcome, "rec", r.recovery_time_s, "steps", r.steps_planned, "maxPitch", r.gt_max_pitch_deg, "maxRoll", r.gt_max_roll_deg)
    E_rec = sum(1 for e in E if e["recovered"])
    out["scenarios"]["E_sustained_push"] = E
    out["criteria"]["E"] = {"pass": E_rec / len(E) >= 0.5, "recovered": E_rec, "trials": len(E)}
    p("E sustained:", f"{E_rec}/{len(E)} recovered")

    # ---------------- F: initial posture offsets ----------------
    F = []
    q_eq = np.array(EQUILIBRIUM_Q, dtype=float)
    offsets = [
        ("pitch_forward_3deg", {4: 0.05, 9: 0.05}),          # ankles +0.05 rad -> body leans forward
        ("pitch_backward_3deg", {4: -0.05, 9: -0.05}),
        ("roll_1p4deg", {1: 0.025, 6: 0.025}),
        ("roll_m1p4deg", {1: -0.025, 6: -0.025}),
        ("yaw_2p9deg", {0: 0.05, 5: 0.05}),
        ("diag_ankle_plus_roll", {4: 0.05, 9: 0.05, 1: 0.02, 6: 0.02}),
    ]
    for name, offs in offsets:
        q0 = q_eq.copy()
        for i, dv in offs.items():
            q0[i] += dv
        r = run_dyn(f"F_{name}", P(), seconds=8.0, init_q=q0)
        ok = bool(r.outcome == "standing")
        F.append(trial_record(f"F_{name}", r, recovered=ok, extra={"initJointOffsets": {str(k): v for k, v in offs.items()}}))
        p(f"F {name}:", r.outcome, "maxPitch", r.gt_max_pitch_deg, "maxRoll", r.gt_max_roll_deg, "steps", r.steps_planned)
    F_ok = sum(1 for f in F if f["outcome"] == "standing")
    out["scenarios"]["F_initial_posture"] = F
    out["criteria"]["F"] = {"pass": F_ok >= 5 and all(len(f["steps"]) == 0 for f in F), "standing": F_ok, "trials": len(F)}
    p("F initial posture:", f"{F_ok}/{len(F)} standing")

    # ---------------- G: sensor noise levels ----------------
    G = []
    for s in ([0.5, 1, 2, 4] if not args.quick else [1, 4]):
        cfg = SensorConfig(gyro_noise_rad_s=0.006 * s, accel_noise_m_s2=0.08 * s, encoder_noise_rad=0.0015 * s,
                           encoder_vel_noise_rad_s=0.02 * s, contact_pos_noise_m=0.002 * s, contact_force_noise_frac=0.05 * s,
                           latency_s=0.02, seed=1234)
        r0 = run_dyn(f"G{s}_stand", P(), seconds=20.0, sensor_cfg=cfg)
        r1 = run_dyn(f"G{s}_push", P(), seconds=7.0, sensor_cfg=cfg, perturbations=[{"tStart": PUSH_T0, "duration": PUSH_DUR, "fx": 75, "fy": 0}], recovery_window=(PUSH_T0, PUSH_T0 + PUSH_DUR))
        rec = trial_record(f"G_noise_x{s}_stand", r0, recovered=bool(r0.outcome == "standing"), extra={"noiseScale": s, "trial": "standing_20s", "attitudeErrRmseDeg": r0.attitude_err_rmse_deg, "steps": r0.steps_planned})
        rec2 = trial_record(f"G_noise_x{s}_push75", r1, recovered=bool(r1.outcome == "standing" and r1.recovery_time_s is not None), extra={"noiseScale": s, "trial": "push75"})
        G += [rec, rec2]
        p(f"G noise x{s}: stand", r0.outcome, "steps", r0.steps_planned, "attErr", r0.attitude_err_rmse_deg, "| push75", r1.outcome, "rec", r1.recovery_time_s)
    G_stand = [g for g in G if g["trial"] == "standing_20s"]
    G_pass = all(g["outcome"] == "standing" and g["stepsPlanned"] == 0 for g in G_stand) and all(g["attitudeErrRmseDeg"] <= 1.5 for g in G_stand)
    out["scenarios"]["G_sensor_noise"] = G
    out["criteria"]["G"] = {"pass": G_pass, "noiseScales": [g["noiseScale"] for g in G_stand], "attErrRmseDeg": {str(g["noiseScale"]): g["attitudeErrRmseDeg"] for g in G_stand}}
    p("G noise:", "PASS" if G_pass else "FAIL")

    # ---------------- H: sensor latency ----------------
    H = []
    for lat in ([0.0, 0.01, 0.02, 0.04, 0.08] if not args.quick else [0.0, 0.02, 0.08]):
        cfg = SensorConfig(latency_s=lat, seed=1234)
        r0 = run_dyn(f"H{int(lat*1000)}_stand", P(), seconds=20.0, sensor_cfg=cfg)
        r1 = run_dyn(f"H{int(lat*1000)}_push", P(), seconds=7.0, sensor_cfg=cfg, perturbations=[{"tStart": PUSH_T0, "duration": PUSH_DUR, "fx": 75, "fy": 0}], recovery_window=(PUSH_T0, PUSH_T0 + PUSH_DUR))
        H.append(trial_record(f"H_latency_{int(lat*1000)}ms_stand", r0, recovered=bool(r0.outcome == "standing"), extra={"latencyS": lat, "trial": "standing_20s"}))
        H.append(trial_record(f"H_latency_{int(lat*1000)}ms_push75", r1, recovered=bool(r1.outcome == "standing" and r1.recovery_time_s is not None), extra={"latencyS": lat, "trial": "push75"}))
        p(f"H latency {int(lat*1000)}ms: stand", r0.outcome, "attErr", r0.attitude_err_rmse_deg, "| push75", r1.outcome, "rec", r1.recovery_time_s)
    H_stand = [h for h in H if h["trial"] == "standing_20s"]
    H_pass = all(h["outcome"] == "standing" for h in H_stand) and all(h["attitudeErrRmseDeg"] <= 1.5 for h in H_stand)
    out["scenarios"]["H_sensor_latency"] = H
    out["criteria"]["H"] = {"pass": H_pass, "latencyMs": [int(h["latencyS"] * 1000) for h in H_stand], "attErrRmseDeg": {str(int(h["latencyS"] * 1000)): h["attitudeErrRmseDeg"] for h in H_stand}}
    p("H latency:", "PASS" if H_pass else "FAIL")

    # ---------------- I: floor friction ----------------
    I = []
    for mu in ([1.0, 0.6, 0.4, 0.3] if not args.quick else [1.0, 0.4]):
        r0 = run_dyn(f"I_mu{mu}_stand", P(), seconds=10.0, friction=mu)
        r1 = run_dyn(f"I_mu{mu}_push", P(), seconds=7.0, friction=mu, perturbations=[{"tStart": PUSH_T0, "duration": PUSH_DUR, "fx": 100, "fy": 0}], recovery_window=(PUSH_T0, PUSH_T0 + PUSH_DUR))
        I.append(trial_record(f"I_friction_{mu}_stand", r0, recovered=bool(r0.outcome == "standing"), extra={"friction": mu, "trial": "standing_10s"}))
        I.append(trial_record(f"I_friction_{mu}_push100", r1, recovered=bool(r1.outcome == "standing" and r1.recovery_time_s is not None), extra={"friction": mu, "trial": "push100", "footSlipM": r1.foot_slip_total_m}))
        p(f"I friction {mu}: stand", r0.outcome, "slip", r0.foot_slip_total_m, "| push100", r1.outcome, "rec", r1.recovery_time_s, "slip", r1.foot_slip_total_m)
    I_stand = [i for i in I if i["trial"] == "standing_10s"]
    I_pass = all(i["outcome"] == "standing" for i in I_stand if i["friction"] >= 0.4)
    out["scenarios"]["I_floor_friction"] = I
    out["criteria"]["I"] = {"pass": I_pass, "standingFriction": {str(i["friction"]): i["outcome"] for i in I_stand}}
    p("I friction:", "PASS" if I_pass else "FAIL")

    # ---------------- J: random seeds / random pushes ----------------
    J = []
    for k in range(5 if not args.quick else 2):
        rng = np.random.RandomState(5000 + k)
        ang = rng.uniform(0, 2 * math.pi)
        mag = rng.uniform(60, 120)
        cfg = SensorConfig(seed=900 + k)
        r = run_dyn(f"J_seed{k}", P(), seconds=15.0, sensor_cfg=cfg,
                    perturbations=[{"tStart": 3.0, "duration": PUSH_DUR, "fx": float(mag * math.cos(ang)), "fy": float(mag * math.sin(ang))}],
                    recovery_window=(3.0, 3.0 + PUSH_DUR))
        ok = bool(r.outcome == "standing" and r.recovery_time_s is not None)
        J.append(trial_record(f"J_seed{k}", r, recovered=ok, extra={"seed": 900 + k, "randomPush": {"magnitudeN": round(float(mag), 1), "angleDeg": round(float(math.degrees(ang)), 1), "fx": round(float(mag * math.cos(ang)), 1), "fy": round(float(mag * math.sin(ang)), 1)}}))
        p(f"J seed {k}: push {mag:.0f}N@{math.degrees(ang):.0f}deg ->", r.outcome, "rec", r.recovery_time_s, "steps", r.steps_planned)
    J_ok = sum(1 for j in J if j["outcome"] != "fallen")
    out["scenarios"]["J_random_seeds"] = J
    out["criteria"]["J"] = {"pass": J_ok >= 4, "notFallen": J_ok, "trials": len(J)}
    p("J random:", f"{J_ok}/{len(J)} not fallen")

    # ---------------- K: stepping evaluation (P3) ----------------
    K = []
    kl = [150, 200, 250, 300] if not args.quick else [150, 250]
    for fx in kl:
        for en in (True, False):
            params = DynBalanceParams(step_enabled=en)
            r = run_dyn(f"K_{fx}_{'on' if en else 'off'}", params, seconds=8.0, perturbations=[{"tStart": PUSH_T0, "duration": PUSH_DUR, "fx": fx, "fy": 0}], recovery_window=(PUSH_T0, PUSH_T0 + PUSH_DUR), collect_trace=True, trace_dt=0.05)
            rec = trial_record(f"K_step_{'on' if en else 'off'}_fwd{fx}N", r, recovered=bool(r.outcome == "standing" and r.recovery_time_s is not None), extra={"steppingEnabled": en, "push": {"fx": fx, "fy": 0}, "traceSamples": len(r.trace)})
            K.append(rec)
            if en:
                # persist a compact trace for the report / UI overlay evidence
                K[-1]["trace"] = r.trace
            p(f"K step {'ON ' if en else 'OFF'} +x{fx}N:", r.outcome, "steps", f"{r.steps_planned}/{r.steps_landed}/{r.steps_success}", "maxPitch", r.gt_max_pitch_deg, "ikFail", r.ik_failures)
    for fy in ([300, 400] if not args.quick else [300]):
        for en in (True, False):
            params = DynBalanceParams(step_enabled=en)
            r = run_dyn(f"K_lat_{fy}_{'on' if en else 'off'}", params, seconds=8.0, perturbations=[{"tStart": PUSH_T0, "duration": PUSH_DUR, "fx": 0, "fy": fy}], recovery_window=(PUSH_T0, PUSH_T0 + PUSH_DUR), collect_trace=True, trace_dt=0.05)
            rec = trial_record(f"K_step_{'on' if en else 'off'}_lat{fy}N", r, recovered=bool(r.outcome == "standing" and r.recovery_time_s is not None), extra={"steppingEnabled": en, "push": {"fx": 0, "fy": fy}, "traceSamples": len(r.trace)})
            K.append(rec)
            if en:
                K[-1]["trace"] = r.trace
            p(f"K step {'ON ' if en else 'OFF'} y+{fy}N:", r.outcome, "steps", f"{r.steps_planned}/{r.steps_landed}/{r.steps_success}", "maxRoll", r.gt_max_roll_deg)
    on_trials = [k for k in K if k["steppingEnabled"]]
    steps_landed = sum(k["stepsLanded"] for k in on_trials)
    steps_success = sum(k["stepsSuccess"] for k in on_trials)
    steps_planned = sum(k["stepsPlanned"] for k in on_trials)
    # P3 criterion: at least one recovery step that landed, error <= 80 mm and followed by 0.35 s standing
    any_good = any(s["success"] and s["landedContact"] and (s["landingErrorM"] or 9) <= 0.08 for k in on_trials for s in k["steps"])
    out["scenarios"]["K_stepping"] = K
    out["criteria"]["K"] = {"p3AnyEffectiveRecoveryStep": bool(any_good), "stepsPlanned": steps_planned, "stepsLanded": steps_landed, "stepsSuccess": steps_success,
                            "landedFraction": round(steps_landed / steps_planned, 3) if steps_planned else None,
                            "successFraction": round(steps_success / steps_planned, 3) if steps_planned else None}
    p("K stepping:", "steps planned/landed/success", steps_planned, steps_landed, steps_success, "| P3 any effective step:", any_good)

    out["meta"] = {"wallSeconds": round(time.time() - t_all, 1), "quick": bool(args.quick)}
    OUT.write_text(json.dumps(out, indent=1, default=lambda o: float(o) if isinstance(o, (np.floating,)) else (int(o) if isinstance(o, np.integer) else str(o))), encoding="utf-8")
    print("wrote", OUT, "in", round(time.time() - t_all, 1), "s")
    print("CRITERIA:", json.dumps({k: v.get("pass", v.get("p3AnyEffectiveRecoveryStep")) for k, v in out["criteria"].items()}))
    return 0


if __name__ == "__main__":
    sys.exit(main())

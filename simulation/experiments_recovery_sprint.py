"""DSH-ZW-RELEASE-SPRINT-001 · P1 recovery-stepping paired evaluation (ON vs OFF).

Pre-registered protocol: _audit/ZW-RELEASE-SPRINT-001/P1-RECOVERY-RESULTS.md §1.
Uses the release-sprint controller defaults (adaptive early sagittal trigger: margin_x 30 mm
quiet / 60 mm early when |com_vx| > 0.20 m/s; margin_y 40 mm; land_y_max 0.32; step_duration
0.24 s / height 0.06 s). 8 s trials, push 0.1 s at t=2.0 s, nominal sensors (latency 20 ms,
noise x1, seed 7) unless stated. Every trial (incl. failures) is written.

Output: _audit/ZW-RELEASE-SPRINT-001/evidence/p1-recovery-pairs.json
Run:    .venv-mujoco\\Scripts\\python.exe simulation\\experiments_recovery_sprint.py
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from dyn_sim import run_dyn  # noqa: E402
from dynamic_balance_controller import DynBalanceParams  # noqa: E402
from sensor_model import SensorConfig  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "_audit" / "ZW-RELEASE-SPRINT-001" / "evidence" / "p1-recovery-pairs.json"
OUT.parent.mkdir(parents=True, exist_ok=True)
T0 = 2.0
DUR = 0.1
STEP_KEYS = ("index", "direction", "swingFoot", "tStart", "tEnd", "durationS", "plannedXY", "actualXY", "landingErrorM", "swingHeightM", "landedContact", "success", "reason")


def rec(tag: str, r, extra: dict | None = None) -> dict:
    d = {
        "tag": tag,
        "outcome": r.outcome, "fell": r.fell, "fallTimeS": r.fall_time_s, "recovered": bool(r.outcome == "standing" and r.recovery_time_s is not None),
        "recoveryTimeS": r.recovery_time_s,
        "maxPitchDeg": r.gt_max_pitch_deg, "maxRollDeg": r.gt_max_roll_deg,
        "stepsPlanned": r.steps_planned, "stepsLanded": r.steps_landed, "stepsSuccess": r.steps_success,
        "stepSuccessRate": r.step_success_rate,
        "maxLandingErrorM": r.max_step_landing_error_m,
        "steps": [{k: (round(float(s[k]), 4) if isinstance(s[k], (int, float)) and s[k] is not None else s[k]) for k in STEP_KEYS} for s in r.step_records],
        "ikFailures": r.ik_failures,
        "footSlipM": r.foot_slip_total_m,
        "torqueSaturationFraction": r.torque_saturation_fraction,
        "attitudeErrRmseDeg": r.attitude_err_rmse_deg,
        "fallReason": (r.controller_summary or {}).get("fallReason") if r.outcome != "standing" else None,
        "wallSeconds": r.wall_seconds,
    }
    if extra:
        d.update(extra)
    return d


def main() -> int:
    t_all = time.time()
    out: dict = {
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "protocol": "_audit/ZW-RELEASE-SPRINT-001/P1-RECOVERY-RESULTS.md §1 (pre-registered)",
        "controllerDefaults": DynBalanceParams().to_dict(),
        "sensorDefaults": SensorConfig(latency_s=0.02, seed=7).to_dict(),
        "pairs": [],
        "standing": [],
        "latency": [],
        "slip": [],
    }
    pushes = [("fwd", 75, 0), ("fwd", 100, 0), ("fwd", 125, 0), ("fwd", 150, 0), ("fwd", 200, 0), ("fwd", 250, 0), ("fwd", 300, 0), ("bwd", 125, 0), ("bwd", 150, 0), ("lat", 300, 0), ("lat", 400, 0), ("lat", 500, 0)]
    for kind, mag, _ in pushes:
        fx = mag if kind == "fwd" else (-mag if kind == "bwd" else 0)
        fy = mag if kind == "lat" else 0
        pair = {"kind": kind, "magnitudeN": mag, "fx": fx, "fy": fy, "on": None, "off": None}
        for en in (True, False):
            r = run_dyn(f"P1_{kind}{mag}_{'on' if en else 'off'}", DynBalanceParams(step_enabled=en), seconds=8.0,
                        sensor_cfg=SensorConfig(latency_s=0.02, seed=7),
                        perturbations=[{"tStart": T0, "duration": DUR, "fx": fx, "fy": fy}], recovery_window=(T0, T0 + DUR))
            pair["on" if en else "off"] = rec(f"P1_{kind}{mag}_{'on' if en else 'off'}", r, {"steppingEnabled": en})
        out["pairs"].append(pair)
        on, off = pair["on"], pair["off"]
        print(f"{kind} {mag}N: ON {on['outcome']} steps {on['stepsPlanned']}/{on['stepsLanded']}/{on['stepsSuccess']} maxP {on['maxPitchDeg']} | OFF {off['outcome']} maxP {off['maxPitchDeg']}", flush=True)

    # standing with stepping ON (20 s, several sensor seeds / noise / latency)
    for name, kw, secs in [
        ("nominal_seed0", dict(seed=0, latency_s=0.02), 20.0),
        ("nominal_seed1234", dict(seed=1234, latency_s=0.02), 20.0),
        ("noise_x4", dict(seed=1234, latency_s=0.02, noise=4), 20.0),
        ("latency_40ms", dict(seed=0, latency_s=0.04), 20.0),
    ]:
        noise = kw.pop("noise", 1)
        cfg = SensorConfig(gyro_noise_rad_s=0.006 * noise, accel_noise_m_s2=0.08 * noise, encoder_noise_rad=0.0015 * noise,
                           encoder_vel_noise_rad_s=0.02 * noise, contact_pos_noise_m=0.002 * noise, contact_force_noise_frac=0.03 * noise, **kw)
        r = run_dyn(f"P1_stand_{name}", DynBalanceParams(step_enabled=True), seconds=secs, sensor_cfg=cfg)
        out["standing"].append(rec(f"P1_stand_{name}", r, {"case": name}))
        print(f"stand {name}: {r.outcome} steps={r.steps_planned} maxPitch={r.gt_max_pitch_deg} slip={r.foot_slip_total_m}", flush=True)

    # 60 s foot slip, stepping OFF and ON (nominal)
    for en in (False, True):
        r = run_dyn(f"P1_slip60_{'on' if en else 'off'}", DynBalanceParams(step_enabled=en), seconds=60.0, sensor_cfg=SensorConfig(latency_s=0.02, seed=0))
        out["slip"].append(rec(f"P1_slip60_{'on' if en else 'off'}", r, {"steppingEnabled": en}))
        print(f"60s slip stepping {'ON' if en else 'OFF'}: {r.outcome} slip={r.foot_slip_total_m} maxPitch={r.gt_max_pitch_deg} steps={r.steps_planned}", flush=True)

    # 80 ms latency boundary with stepping ON: standing 20 s + forward pushes
    lat80 = SensorConfig(latency_s=0.08, seed=7)
    for name, fx in [("stand", None), ("fwd125", 125), ("fwd150", 150)]:
        pert = [] if fx is None else [{"tStart": T0, "duration": DUR, "fx": fx, "fy": 0}]
        r = run_dyn(f"P1_lat80_{name}", DynBalanceParams(step_enabled=True), seconds=20.0 if fx is None else 8.0, sensor_cfg=lat80, perturbations=pert,
                    recovery_window=None if fx is None else (T0, T0 + DUR))
        out["latency"].append(rec(f"P1_lat80_{name}", r, {"case": name, "latencyMs": 80, "steppingEnabled": True}))
        print(f"80ms stepping ON {name}: {r.outcome} steps={r.steps_planned} maxPitch={r.gt_max_pitch_deg} fallT={r.fall_time_s}", flush=True)

    # summary metrics (pre-registered definitions)
    pairs = out["pairs"]
    on_trials = [p["on"] for p in pairs]
    off_trials = [p["off"] for p in pairs]
    planned = sum(t["stepsPlanned"] for t in on_trials)
    landed = sum(t["stepsLanded"] for t in on_trials)
    good_land = sum(1 for t in on_trials for s in t["steps"] if s["landedContact"] and (s["landingErrorM"] or 9) <= 0.08)
    step_success = sum(t["stepsSuccess"] for t in on_trials)
    consec = []
    for t in on_trials:
        run = 0
        best = 0
        for s in t["steps"]:
            if s["success"]:
                run += 1
                best = max(best, run)
            else:
                run = 0
        if best >= 2:
            consec.append({"tag": t["tag"], "consecutiveSuccess": best})
    benefit = [p["kind"] + str(p["magnitudeN"]) for p in pairs if p["on"]["outcome"] == "standing" and p["off"]["outcome"] != "standing"]
    harm = [p["kind"] + str(p["magnitudeN"]) for p in pairs if p["on"]["outcome"] != "standing" and p["off"]["outcome"] == "standing"]
    on_recovered = sum(1 for t in on_trials if t["recovered"])
    off_recovered = sum(1 for t in off_trials if t["recovered"])
    summary = {
        "trials": len(pairs) * 2,
        "stepsPlanned": planned, "stepsLanded": landed, "stepsGoodLanding": good_land, "stepsSuccess": step_success,
        "landingSuccessRate": round(good_land / planned, 3) if planned else None,
        "postLandingRecoveryRate": round(step_success / landed, 3) if landed else None,
        "consecutiveSuccessTrials": consec,
        "onRecoveredTrials": on_recovered, "offRecoveredTrials": off_recovered,
        "onStanding": sum(1 for t in on_trials if t["outcome"] == "standing"),
        "offStanding": sum(1 for t in off_trials if t["outcome"] == "standing"),
        "onBenefitOverOff": benefit, "onHarmVsOff": harm,
        "slip60sOff": next((s["footSlipM"] for s in out["slip"] if not s["steppingEnabled"]), None),
        "slip60sOn": next((s["footSlipM"] for s in out["slip"] if s["steppingEnabled"]), None),
    }
    out["summary"] = summary
    out["meta"] = {"wallSeconds": round(time.time() - t_all, 1)}
    OUT.write_text(json.dumps(out, indent=1), encoding="utf-8")
    print("SUMMARY", json.dumps(summary, ensure_ascii=False))
    print("wrote", OUT, "in", round(time.time() - t_all, 1), "s")
    return 0


if __name__ == "__main__":
    sys.exit(main())

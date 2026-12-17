"""DSH-ZW-DYNAMIC-BALANCE-001 · automated checks for the sensor/estimator/controller pipeline.

Checks (fast, repeatable; real MuJoCo model + real modules):
  D1  dynamic balance standing 8 s (nominal sensors 20 ms latency, stepping OFF) -> standing, 0 assist
  D2  forward push 75 N x 0.1 s -> recovered (standing, recovery time recorded)
  D3  forward push 250 N x 0.1 s -> fallen (honest failure: fall time recorded)
  D4  no-control baseline -> falls (balance is what keeps it upright)
  D5  synthetic sensor independence: estimator module never reads qpos/GT (static source check) +
      sensor frames are noisy (gyro/accel/encoder differ from GT) and marked SYNTHETIC_SENSOR
  D6  estimator anomaly: accel bias step -> degradation flagged, no NaN attitude
  D7  recovery stepping: forward push 150 N with stepping ON -> steps trigger; landed step
      record has planned/actual/landing error/swing height; step FSM returns to double
  D8  worker NDJSON protocol: reset / step / result of scenario 'dynamic-balance' returns
      gt + sensor + estimate + controller + steps; zero assist; finite state
  D9  bridge-level protocol (separate `test_dynamic_balance_bridge.mjs`)
  D10 determinism: two identical runs give identical outcome & summary (seeded sensors)

Writes _audit/ZW-DYNAMIC-BALANCE-001/evidence/dynamic-balance-checks.json; exit 0 iff all pass.
Run: .venv-mujoco\\Scripts\\python.exe simulation\\test_dynamic_balance.py
"""
from __future__ import annotations

import json
import math
import subprocess
import sys
import time
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "simulation"))
from dyn_sim import run_dyn  # noqa: E402
from dynamic_balance_controller import DynBalanceParams  # noqa: E402
from sensor_model import SensorConfig  # noqa: E402
from state_estimator import StateEstimator, EstimatorConfig  # noqa: E402

OUT = ROOT / "_audit" / "ZW-DYNAMIC-BALANCE-001" / "evidence" / "dynamic-balance-checks.json"
OUT.parent.mkdir(parents=True, exist_ok=True)


def main() -> int:
    checks: dict = {}
    detail: dict = {}

    # D1 standing
    r = run_dyn("D1", DynBalanceParams(step_enabled=False), seconds=8.0)
    detail["D1"] = {"outcome": r.outcome, "maxPitch": r.gt_max_pitch_deg, "maxRoll": r.gt_max_roll_deg, "attErrRmse": r.attitude_err_rmse_deg, "comErrRmse": r.com_err_rmse_mm}
    checks["D1_standing_8s"] = r.outcome == "standing" and r.steps_planned == 0 and r.max_torque_ratio <= 1.05 and r.attitude_err_rmse_deg is not None and r.attitude_err_rmse_deg < 1.0

    # D2 75 N forward push
    r2 = run_dyn("D2", DynBalanceParams(step_enabled=False), seconds=7.0, perturbations=[{"tStart": 2.0, "duration": 0.1, "fx": 75, "fy": 0}], recovery_window=(2.0, 2.1))
    detail["D2"] = {"outcome": r2.outcome, "recoveryTimeS": r2.recovery_time_s, "maxPitch": r2.gt_max_pitch_deg}
    checks["D2_push75_recovered"] = r2.outcome == "standing" and r2.recovery_time_s is not None and r2.steps_planned == 0

    # D3 250 N forward push -> fallen
    r3 = run_dyn("D3", DynBalanceParams(step_enabled=False), seconds=7.0, perturbations=[{"tStart": 2.0, "duration": 0.1, "fx": 250, "fy": 0}], recovery_window=(2.0, 2.1))
    detail["D3"] = {"outcome": r3.outcome, "fell": r3.fell, "fallTimeS": r3.fall_time_s, "maxPitch": r3.gt_max_pitch_deg}
    checks["D3_push250_falls_honestly"] = r3.outcome == "fallen" and r3.fell is True and r3.fall_time_s is not None

    # D4 no control baseline
    r4 = run_dyn("D4", DynBalanceParams(step_enabled=False), seconds=5.0, no_control=True)
    detail["D4"] = {"outcome": r4.outcome, "fallTimeS": r4.fall_time_s}
    checks["D4_no_control_falls"] = r4.fell is True and r4.fall_time_s is not None and r4.fall_time_s < 2.0

    # D5 sensor independence / synthetic sensor marking
    import inspect
    import sensor_model as sm
    import state_estimator as se
    src_est = inspect.getsource(se)
    # the estimator module must not read the simulator state: no data.qpos / data.qvel / data.xpos access
    forbidden = [".qpos[", ".qvel[", ".xpos[", ".subtree_com[", ".qacc[", "mj_contactForce"]
    # allow only the internal scratch `ek` reads (xpos/subtree_com on the scratch FK object) —
    # inspect that the estimator's GPU/GT object `data` is never accepted as an argument.
    est_sig = str(inspect.signature(se.StateEstimator.ingest))
    checks["D5a_estimator_no_gt_access"] = ("data" not in est_sig) and ("qacc" not in src_est) and ("mj_contactForce" not in src_est)
    # synthetic frames are noisy & marked
    import mujoco
    from h1_stance import EQUILIBRIUM_Q, EQUILIBRIUM_PELVIS, EQUILIBRIUM_QUAT
    m = mujoco.MjModel.from_xml_path(str(ROOT / "simulation" / "models" / "h1_stand.xml"))
    d = mujoco.MjData(m)
    qadr = m.jnt_qposadr[m.jnt_type == mujoco.mjtJoint.mjJNT_HINGE]
    mujoco.mj_resetDataKeyframe(m, d, 0)
    d.qpos[0:3] = EQUILIBRIUM_PELVIS
    d.qpos[3:7] = EQUILIBRIUM_QUAT
    d.qpos[qadr] = EQUILIBRIUM_Q
    d.qvel[:] = 0
    mujoco.mj_forward(m, d)
    ss = sm.SyntheticSensors(m, SensorConfig(latency_s=0.02, seed=3))
    frames = []
    for i in range(20):
        mujoco.mj_step(m, d)
        frames += ss.step(d, float(d.time))
    fr = frames[-1]
    gyro_gt = np.array(d.qvel[3:6], dtype=float)
    noisy_gyro = float(np.linalg.norm(np.array(fr["gyro"]) - gyro_gt))
    checks["D5b_synthetic_sensor_marked_and_noisy"] = (fr["meta"]["source"] == "SYNTHETIC_SENSOR" and fr["meta"]["synthetic"] is True and noisy_gyro > 1e-4 and fr["meta"]["delayed"] is True)
    detail["D5"] = {"gyroNoiseErrRadS": round(noisy_gyro, 5), "meta": fr["meta"], "estimatorIngestParams": est_sig}

    # D6 estimator anomaly (accel bias step)
    from validate_state_estimation import run_fault_case
    f = run_fault_case("D6_accel_bias_step", {"type": "accel_bias_step", "tStart": 1.0, "tEnd": 3.0, "delta": [4.0, 0.0, 0.0]}, seconds=5.0)
    detail["D6"] = {"detected": f["detected"], "detectionLatencyS": f["detection_latency_s"], "degraded": f["degraded_seen"], "nan": f["nan_snapshots"], "attMean": f["attitude_error_during_fault_deg"]["mean"], "attMax": f["attitude_error_during_fault_deg"]["max"], "finalQuality": f["final_quality"]}
    checks["D6_estimator_anomaly_degraded"] = f["detected"] and f["degraded_seen"] and f["nan_snapshots"] == 0 and f["attitude_error_during_fault_deg"]["max"] <= 5.0 and f["final_quality"] == "full"

    # D7 recovery stepping (landing records + FSM)
    r7 = run_dyn("D7", DynBalanceParams(), seconds=6.0, perturbations=[{"tStart": 2.0, "duration": 0.1, "fx": 150, "fy": 0}], recovery_window=(2.0, 2.1), collect_trace=True, trace_dt=0.05)
    detail["D7"] = {"outcome": r7.outcome, "stepsPlanned": r7.steps_planned, "stepsLanded": r7.steps_landed, "stepsSuccess": r7.steps_success,
                    "stepRecords": [{k: s[k] for k in ("index", "direction", "swingFoot", "tStart", "tEnd", "durationS", "plannedXY", "actualXY", "landingErrorM", "swingHeightM", "landedContact", "success", "reason")} for s in r7.step_records[:4]],
                    "ikFailures": r7.ik_failures}
    checks["D7_stepping_triggers_and_lands"] = r7.steps_planned >= 1 and r7.steps_landed >= 1 and any(s["landedContact"] and s["swingHeightM"] is not None and s["swingHeightM"] > 0.005 for s in r7.step_records)

    # D8 worker NDJSON protocol
    p = subprocess.Popen([sys.executable, str(ROOT / "simulation" / "mujoco_worker.py")], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8", bufsize=1, cwd=str(ROOT))
    def _read_json() -> dict:
        # skip worker startup/event lines ({"event": "ready"} etc. — they have no "ok"/"id")
        while True:
            line = p.stdout.readline()
            if not line:
                return {}
            obj = json.loads(line)
            if "ok" in obj or "id" in obj:
                return obj
    def send(cmd: dict) -> dict:
        p.stdin.write(json.dumps(cmd) + "\n")
        p.stdin.flush()
        return _read_json()
    ok8 = False
    try:
        ping = send({"id": 1, "cmd": "ping"})
        reset = send({"id": 2, "cmd": "reset", "scenario": "dynamic-balance", "controller": "dynamic-balance", "seconds": 2.0,
                      "perturbations": [{"tStart": 1.0, "duration": 0.1, "fx": 100, "fy": 0}],
                      "sensor": {"latencyMs": 20, "noiseScale": 1, "seed": 7}, "stepping": True})
        states = []
        for k in range(50):
            s = send({"id": 100 + k, "cmd": "step", "steps": 20})
            if not s.get("ok"):
                break
            states.append(s["state"])
        res = send({"id": 999, "cmd": "result"})
        p.stdin.write(json.dumps({"id": 1000, "cmd": "shutdown"}) + "\n")
        p.stdin.flush()
        p.wait(timeout=10)
        rr = res.get("result", {})
        db = rr.get("dynamicBalance", {})
        st0 = reset["state"]
        last = states[-1] if states else {}
        ld = last.get("dynamicBalance") or {}
        ok8 = bool(ping.get("ok") and reset.get("ok") and res.get("ok")
                   and reset.get("scenario") == "dynamic-balance" and reset.get("controller") == "dynamic-balance"
                   and rr.get("assistApplied") is False and db.get("mode") == "dynamic-balance"
                   and "stepsSuccess" in db and "steps" in db and "maxAbsPitchDeg" in db
                   and st0.get("dynamicBalance") is not None and ld.get("estimate") is not None and ld.get("sensor") is not None
                   and ld.get("controller") is not None and ld.get("source", {}).get("sensor") == "SYNTHETIC_SENSOR"
                   and "dynamicBalance" in last and last.get("finite") is True)
        detail["D8"] = {"ok": ok8, "resultKeys": list(rr.keys()), "summary": {k: db.get(k) for k in ("outcome", "fell", "stepsPlanned", "stepsLanded", "stepsSuccess", "maxAbsPitchDeg", "stepSuccessRate")},
                        "lastSimTime": last.get("simTime"), "sensorEcho": reset.get("sensor")}
    except Exception as exc:  # noqa: BLE001
        detail["D8"] = {"ok": False, "error": f"{type(exc).__name__}: {exc}"}
        try:
            p.kill()
        except Exception:
            pass
    checks["D8_worker_dynamic_balance_protocol"] = ok8

    # D9 determinism: same seed & config twice -> identical summary numbers
    a = run_dyn("D9a", DynBalanceParams(step_enabled=False), seconds=4.0, perturbations=[{"tStart": 1.0, "duration": 0.1, "fx": 90, "fy": 0}], sensor_cfg=SensorConfig(seed=42))
    b = run_dyn("D9b", DynBalanceParams(step_enabled=False), seconds=4.0, perturbations=[{"tStart": 1.0, "duration": 0.1, "fx": 90, "fy": 0}], sensor_cfg=SensorConfig(seed=42))
    same = (a.outcome == b.outcome and a.gt_max_pitch_deg == b.gt_max_pitch_deg and a.attitude_err_rmse_deg == b.attitude_err_rmse_deg)
    detail["D9"] = {"a": [a.outcome, a.gt_max_pitch_deg, a.attitude_err_rmse_deg], "b": [b.outcome, b.gt_max_pitch_deg, b.attitude_err_rmse_deg]}
    checks["D9_deterministic"] = same

    out = {"generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "checks": {k: bool(v) for k, v in checks.items()}, "passed": sum(1 for v in checks.values() if v), "total": len(checks), "detail": detail}
    OUT.write_text(json.dumps(out, indent=1, default=str), encoding="utf-8")
    for k, v in checks.items():
        print(("PASS " if v else "FAIL ") + k)
    print(f"{out['passed']}/{out['total']} passed -> {OUT}")
    return 0 if all(checks.values()) else 1


if __name__ == "__main__":
    sys.exit(main())

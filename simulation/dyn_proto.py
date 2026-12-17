"""Scratch: dynamic balance standing probe (stepping off)."""
import sys
sys.path.insert(0, "simulation")
from dyn_sim import run_dyn
from dynamic_balance_controller import DynBalanceParams

if __name__ == "__main__":
    # 1) standing only, no stepping, nominal sensors
    r = run_dyn("stand", DynBalanceParams(step_enabled=False), seconds=10.0, collect_trace=True, trace_dt=0.5)
    print("stand:", r.outcome, "fell", r.fell, "maxPitch", r.gt_max_pitch_deg, "maxRoll", r.gt_max_roll_deg, "comSpeed", r.gt_max_com_speed, "slip", r.foot_slip_total_m, "sat", r.torque_saturation_fraction, "attErrRMSE", r.attitude_err_rmse_deg, "comErr", r.com_err_rmse_mm, "sps", r.steps_per_second)
    for tr in r.trace[:6]:
        print("  t", tr["t"], "pitch_est", tr["pitch_est"], "pitch_gt", tr["pitch_gt"], "com", [tr["com_x"], tr["com_y"]], "com_est", tr["com_est"][:2], "cp", tr["cp"], "support", tr["support"])
    # 2) standing with a push (no stepping): see if ankle balance from estimate handles 50-100 N
    for fx in [50, 100, 150]:
        r = run_dyn("push", DynBalanceParams(step_enabled=False), seconds=8.0, perturbations=[{"tStart": 2.0, "duration": 0.1, "fx": fx, "fy": 0}], recovery_window=(2.0, 2.1))
        print(f"push +{fx}N (no step):", r.outcome, "maxPitch", r.gt_max_pitch_deg, "recovery", r.recovery_time_s)

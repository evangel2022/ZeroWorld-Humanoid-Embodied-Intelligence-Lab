"""DSH-ZW-DYNAMIC-BALANCE-001 · shared simulation harness for dynamic balance.

Pipeline (per control step, 2 ms):
    MuJoCo GT --(SyntheticSensors: noise/bias/latency/faults)--> SYNTHETIC_SENSOR frames
        --> StateEstimator (never reads GT) --> ESTIMATED state
        --> DynamicBalanceController (uses encoders + estimate only) --> 19 joint torques
        --> MuJoCo step (xref only for scheduled disturbance pushes)

Ground truth is read ONLY for scoring (attitude/CoM/CoP error, foot slip, fall, metrics).

Used by the P5 experiments (`experiments_dynamic_balance.py`) and for quick probes.
"""
from __future__ import annotations

import math
import time
from dataclasses import dataclass, field

import numpy as np

import mujoco

from sensor_model import SensorConfig, SyntheticSensors, quat_to_rot as sensor_q_to_rot, JOINT_ORDER
from state_estimator import StateEstimator, EstimatorConfig, q_to_euler, q_to_rot
from dynamic_balance_controller import DynamicBalanceController, DynBalanceParams
from h1_stance import EQUILIBRIUM_Q, EQUILIBRIUM_PELVIS, EQUILIBRIUM_QUAT, FLAT_STANCE_Q, NOMINAL_COM_XY

MODEL = "simulation/models/h1_stand.xml"
DT = 0.002


def _gt_contacts(model, data):
    """GT contact info: per-foot contact + CoP + support polygon."""
    left = right = False
    pts = []
    forces = []
    ankle_geoms = {"left": set(), "right": set()}
    for side, name in (("left", "left_ankle_link"), ("right", "right_ankle_link")):
        bid = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_BODY, name)
        ankle_geoms[side] = {g for g in range(model.ngeom) if model.geom_bodyid[g] == bid}
    for ci in range(int(data.ncon)):
        c = data.contact[ci]
        if c.geom1 != 0 and c.geom2 != 0:
            continue
        other = c.geom2 if c.geom1 == 0 else c.geom1
        side = "left" if other in ankle_geoms["left"] else ("right" if other in ankle_geoms["right"] else None)
        if side is None:
            continue
        f = np.zeros(6)
        mujoco.mj_contactForce(model, data, ci, f)
        if side == "left":
            left = True
        else:
            right = True
        pts.append((float(c.pos[0]), float(c.pos[1])))
        forces.append(float(f[0]))
    if not pts:
        return {"mode": "none", "left": False, "right": False, "polygon": None, "cop": None}
    p = np.array(pts)
    w = np.clip(np.array(forces), 0.0, None)
    cop = (float((p[:, 0] * w).sum() / w.sum()), float((p[:, 1] * w).sum() / w.sum())) if w.sum() > 1e-6 else None
    return {
        "mode": "double" if (left and right) else ("left" if left else "right"),
        "left": left, "right": right,
        "polygon": {"x_min": float(p[:, 0].min()), "x_max": float(p[:, 0].max()), "y_min": float(p[:, 1].min()), "y_max": float(p[:, 1].max())},
        "cop": cop,
    }


@dataclass
class DynRunResult:
    name: str = ""
    seconds: float = 0.0
    outcome: str = ""
    fell: bool = False
    fall_time_s: float | None = None
    fall_reason: str | None = None
    stand_time_s: float = 0.0
    gt_max_pitch_deg: float = 0.0
    gt_max_roll_deg: float = 0.0
    gt_final_pitch_deg: float = 0.0
    gt_final_roll_deg: float = 0.0
    gt_min_pelvis_z: float = 9.0
    gt_max_com_speed: float = 0.0
    steps_planned: int = 0
    steps_landed: int = 0
    steps_success: int = 0
    step_success_rate: float | None = None
    max_step_landing_error_m: float = 0.0
    step_records: list = field(default_factory=list)
    step_triggers: list = field(default_factory=list)
    foot_slip_total_m: float = 0.0
    foot_slip_left_m: float = 0.0
    foot_slip_right_m: float = 0.0
    torque_saturation_fraction: float = 0.0
    max_torque_ratio: float = 0.0
    ik_failures: int = 0
    attitude_err_rmse_deg: float | None = None
    attitude_err_max_deg: float | None = None
    com_err_rmse_mm: float | None = None
    com_err_max_mm: float | None = None
    cop_err_rmse_mm: float | None = None
    cp_err_rmse_mm: float | None = None
    est_quality_counts: dict = field(default_factory=dict)
    anomaly_flags: list = field(default_factory=list)
    anomaly_events: list = field(default_factory=list)
    recovery_time_s: float | None = None
    steps: int = 0
    wall_seconds: float = 0.0
    steps_per_second: float = 0.0
    trace: list = field(default_factory=list)
    controller_summary: dict = field(default_factory=dict)
    sensor_summary: dict = field(default_factory=dict)
    initial_pose: str = "equilibrium"
    friction: float | None = None


def run_dyn(name: str = "", params: DynBalanceParams | None = None, seconds: float = 10.0, perturbations: list[dict] | None = None,
            sensor_cfg: SensorConfig | None = None, est_cfg: EstimatorConfig | None = None,
            init_q=None, init_pelvis=None, init_quat=None, friction: float | None = None,
            collect_trace: bool = False, trace_dt: float = 0.1, recovery_window: tuple[float, float] | None = None,
            q_trace: bool = False, no_control: bool = False, ctrl_stance_q=None) -> DynRunResult:
    """Run one closed-loop dynamic-balance trial. See module docstring."""
    m = mujoco.MjModel.from_xml_path(MODEL)
    d = mujoco.MjData(m)
    qadr = m.jnt_qposadr[m.jnt_type == mujoco.mjtJoint.mjJNT_HINGE]
    pelvis = mujoco.mj_name2id(m, mujoco.mjtObj.mjOBJ_BODY, "pelvis")
    if friction is not None:
        floor = mujoco.mj_name2id(m, mujoco.mjtObj.mjOBJ_GEOM, "floor")
        m.geom_friction[floor][0] = float(friction)
    q0 = np.array(EQUILIBRIUM_Q if init_q is None else init_q, dtype=float)
    pel0 = np.array(EQUILIBRIUM_PELVIS if init_pelvis is None else init_pelvis, dtype=float)
    if init_quat is None:
        quat0 = np.array(EQUILIBRIUM_QUAT, dtype=float)
    else:
        quat0 = np.array(init_quat, dtype=float)
    mujoco.mj_resetDataKeyframe(m, d, 0)
    d.qpos[0:3] = pel0
    d.qpos[3:7] = quat0
    d.qpos[qadr] = q0
    d.qvel[:] = 0
    d.xfrc_applied[:] = 0
    mujoco.mj_forward(m, d)

    scfg = sensor_cfg or SensorConfig()
    sensors = SyntheticSensors(m, scfg)
    est = StateEstimator(m, est_cfg or EstimatorConfig(), init_pelvis_pos=pel0, init_quat=quat0, init_q=q0)
    # Controller design stance = EQUILIBRIUM_Q (design target); initial physical pose may differ.
    ctrl = DynamicBalanceController(m, params or DynBalanceParams(), stance_q=ctrl_stance_q)
    pert = perturbations or []
    n = int(round(seconds / DT))

    res = DynRunResult(name=name, seconds=seconds, initial_pose="equilibrium" if init_q is None else "custom", friction=friction)
    # metrics accumulators
    att_errs = []
    com_errs = []
    cop_errs = []
    cp_errs = []
    quality_counts: dict[str, int] = {}
    prev_foot = {"left": None, "right": None}
    prev_contact = {"left": False, "right": False}
    slip = {"left": 0.0, "right": 0.0}
    gt_fall_t = None
    max_com_speed = 0.0
    max_pitch = 0.0
    max_roll = 0.0
    min_pelvis_z = 9.0
    prev_gt_com = None
    rec = None
    hold_until = 0.0
    next_trace = 0.0
    t_wall0 = time.perf_counter()
    ctrl_state = {}
    for i in range(n):
        t = float(d.time)
        # ---- sensors → estimator (IMU/contact at 100 Hz; joint encoders at control rate) ----
        enc_q, enc_qd = sensors.read_encoders(d)
        frames = sensors.step(d, t)
        for fr in frames:
            est.ingest(fr, t_now=t)
        snap = est.snapshot(t)
        quality_counts[snap["anomaly"]["quality"]] = quality_counts.get(snap["anomaly"]["quality"], 0) + 1
        enc = {"q": enc_q, "qd": enc_qd}
        # ---- controller ----
        if no_control:
            tau = np.zeros(19)
            ctrl_state = {"fsm": "no-control", "swingFoot": None, "stepIndex": 0, "fallReason": None}
        else:
            tau, ctrl_state = ctrl.compute(enc, snap, t)
        d.ctrl[:] = tau
        # ---- disturbance pushes ----
        pf = np.zeros(3)
        for p in pert:
            if p["tStart"] <= t < p["tStart"] + p["duration"]:
                pf += np.array([p.get("fx", 0.0), p.get("fy", 0.0), p.get("fz", 0.0)])
        d.xfrc_applied[pelvis, 0:3] = pf
        mujoco.mj_step(m, d)
        # ---- ground truth scoring (never fed back) ----
        roll_g, pitch_g, yaw_g = q_to_euler(d.qpos[3:7])
        roll_deg, pitch_deg = math.degrees(roll_g), math.degrees(pitch_g)
        max_pitch = max(max_pitch, abs(pitch_deg))
        max_roll = max(max_roll, abs(roll_deg))
        z = float(d.qpos[2])
        min_pelvis_z = min(min_pelvis_z, z)
        com_gt = np.array(d.subtree_com[pelvis], dtype=float)
        if prev_gt_com is not None:
            sp = float(np.linalg.norm((com_gt[:2] - prev_gt_com[:2]) / DT))
            max_com_speed = max(max_com_speed, sp)
        prev_gt_com = com_gt.copy()
        if gt_fall_t is None and (abs(pitch_deg) > 30.0 or abs(roll_deg) > 30.0 or z < 0.70):
            gt_fall_t = round(t, 3)
        # GT contacts & foot slip
        gtc = _gt_contacts(m, d)
        for side in ("left", "right"):
            bid = mujoco.mj_name2id(m, mujoco.mjtObj.mjOBJ_BODY, f"{side}_ankle_link")
            fw = np.array(d.xpos[bid], dtype=float)
            if prev_foot[side] is not None and gtc[side] and prev_contact[side]:
                slip[side] += float(np.linalg.norm(fw[:2] - prev_foot[side][:2]))
            prev_foot[side] = fw.copy()
            prev_contact[side] = gtc[side]
        # estimation errors (every 5th step to keep it light)
        if i % 5 == 0:
            up_g = q_to_rot(d.qpos[3:7]).T @ np.array([0, 0, 1.0])
            up_e = q_to_rot(est.q_est).T @ np.array([0, 0, 1.0])
            att_errs.append(math.degrees(math.acos(float(np.clip(np.dot(up_g, up_e), -1, 1)))))
            com_errs.append(float(np.linalg.norm(np.array(snap["com"]) - com_gt)) * 1000.0)
            if snap["support"]["cop"] is not None and gtc["cop"] is not None:
                cop_errs.append(math.hypot(snap["support"]["cop"][0] - gtc["cop"][0], snap["support"]["cop"][1] - gtc["cop"][1]) * 1000.0)
            if snap["capture_point"] is not None and gt_fall_t is None:
                zc = max(float(com_gt[2]), 0.3)
                w0 = math.sqrt(9.81 / zc)
                # GT CoM velocity via finite difference of GT com (5-step)
                cp_errs.append(0.0) if False else None
        # recovery time (defined externally)
        if recovery_window is not None and gt_fall_t is None and not ctrl.fallen:
            t_end = recovery_window[1]
            if t > t_end:
                # settled: |pitch| < 3 deg, |roll| < 3 deg, and CoM inside the GT support polygon with margin
                ok = abs(pitch_deg) < 3.0 and abs(roll_deg) < 3.0
                if gtc["polygon"] is not None:
                    poly = gtc["polygon"]
                    ok = ok and (poly["x_min"] + 0.005 <= com_gt[0] <= poly["x_max"] - 0.005) and (poly["y_min"] + 0.01 <= com_gt[1] <= poly["y_max"] - 0.01)
                else:
                    ok = False
                if ok:
                    if rec is None:
                        rec = t
                    hold_until = t
                else:
                    rec = None
        if collect_trace and t + 1e-9 >= next_trace:
            next_trace += trace_dt
            res.trace.append({
                "t": round(t, 3),
                "pitch_gt": round(pitch_deg, 2), "roll_gt": round(roll_deg, 2),
                "pitch_est": snap["attitude"]["pitch_deg"], "roll_est": snap["attitude"]["roll_deg"],
                "com_x": round(float(com_gt[0]), 4), "com_y": round(float(com_gt[1]), 4), "com_z": round(float(com_gt[2]), 4),
                "com_est": [round(float(v), 4) for v in snap["com"]],
                "pelvis_z": round(z, 4),
                "cp": snap["capture_point"], "support": snap["support"]["mode"],
                "polygon": gtc["polygon"],
                "cop": None if gtc["cop"] is None else [round(gtc["cop"][0], 4), round(gtc["cop"][1], 4)],
                "cop_est": snap["support"]["cop"],
                "fsm": ctrl_state.get("fsm"), "swingFoot": ctrl_state.get("swingFoot"),
                "stepIndex": ctrl_state.get("stepIndex"),
                "simTime": round(t, 3), "quality": snap["anomaly"]["quality"],
                "perturbationN": [round(float(v), 1) for v in pf],
                **({"joints": [round(float(v), 3) for v in d.qpos[qadr]]} if q_trace else {}),
            })
    wall = time.perf_counter() - t_wall0

    # recovery time: settled (rec not None) must persist to the end
    rec_time = None
    if recovery_window is not None and rec is not None and hold_until >= float(d.time) - 0.05:
        rec_time = round(rec - recovery_window[1], 2)
    res.outcome = "fallen" if (gt_fall_t is not None or ctrl.fallen) else ("standing" if max_pitch < 10.0 and max_roll < 10.0 else "unstable")
    res.fell = bool(gt_fall_t is not None)
    res.fall_time_s = gt_fall_t
    res.fall_reason = None
    if gt_fall_t is not None:
        res.fall_reason = ctrl_state.get("fallReason") or "tilt/height"
    res.stand_time_s = round(float(gt_fall_t if gt_fall_t is not None else d.time), 3)
    res.gt_max_pitch_deg = round(max_pitch, 2)
    res.gt_max_roll_deg = round(max_roll, 2)
    res.gt_final_pitch_deg = round(pitch_deg, 2)
    res.gt_final_roll_deg = round(roll_deg, 2)
    res.gt_min_pelvis_z = round(min_pelvis_z, 4)
    res.gt_max_com_speed = round(max_com_speed, 3)
    res.foot_slip_left_m = round(slip["left"], 4)
    res.foot_slip_right_m = round(slip["right"], 4)
    res.foot_slip_total_m = round(slip["left"] + slip["right"], 4)
    summ = ctrl.summary(float(d.time), i + 1)
    res.controller_summary = summ
    res.steps_planned = summ["stepsPlanned"]
    res.steps_landed = summ["stepsLanded"]
    res.steps_success = summ["stepsSuccess"]
    res.step_success_rate = summ["stepSuccessRate"]
    res.max_step_landing_error_m = summ.get("maxStepLandingErrorM", 0.0)
    res.step_records = summ["stepRecords"]
    res.step_triggers = summ["stepTriggers"]
    res.torque_saturation_fraction = summ["saturatedFraction"]
    res.max_torque_ratio = summ["maxTorqueRatio"]
    res.ik_failures = summ["ikFailures"]
    res.recovery_time_s = rec_time
    res.est_quality_counts = quality_counts
    res.steps = i + 1
    res.wall_seconds = round(wall, 3)
    res.steps_per_second = round((i + 1) / wall, 1) if wall > 0 else 0
    if att_errs:
        a = np.array(att_errs)
        res.attitude_err_rmse_deg = round(float(np.sqrt((a ** 2).mean())), 3)
        res.attitude_err_max_deg = round(float(a.max()), 3)
    if com_errs:
        a = np.array(com_errs)
        res.com_err_rmse_mm = round(float(np.sqrt((a ** 2).mean())), 2)
        res.com_err_max_mm = round(float(a.max()), 2)
    if cop_errs:
        res.cop_err_rmse_mm = round(float(np.sqrt((np.array(cop_errs) ** 2).mean())), 2)
    res.anomaly_flags = list(est.flags)
    res.anomaly_events = est.events[-12:]
    res.sensor_summary = scfg.to_dict()
    return res

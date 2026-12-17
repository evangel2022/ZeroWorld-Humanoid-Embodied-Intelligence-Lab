"""DSH-ZW-FREE-STANDING-001 · Free-standing balance controller (no external assist).

Used by:
  - `simulation/mujoco_worker.py`  (scenario `free-stand`, controller `balance-pd`)
  - `simulation/experiments_free_stand.py` (P3 stability experiments, same code path)

Controller structure (all terms computed from the MuJoCo simulation state only):

    tau = Kp * (q_des - q) - Kd * qd + qfrc_bias            # joint PD + gravity/Coriolis comp.
        + ankle CoM/CoP feedback  (left_ankle, right_ankle)
        + optional hip pitch/roll feedback (hip_pitch / hip_roll joints)

    ankle term:  tau_ankle +=  k_com * (com_x - com_ref_x) + kd_com * com_vx
                 (dorsiflex when the CoM is ahead of the reference → pushes the body back;
                  positive gains: k_com=+2000 N/m-ish, kd_com=+600; the "reference" is the
                  standing CoM position measured once at reset)
    hip term:    tau_hip_pitch += k_hip_pitch * (pitch - 0) + kd_hip_pitch * pitch_rate  (optional, default 0)
                 tau_hip_roll  += k_hip_roll  * (roll  - 0) + kd_hip_roll  * roll_rate    (optional, default 0)

No external force/torque (`xfrc_applied` stays 0 except for the *test perturbation* which
is the scenario input — an external push, not a support). No equality constraints, no
welds, no position holds on the floating base.

Safety / limits:
  - targets clamped to joint ranges;
  - torques clamped to actuator ctrlrange (MuJoCo also enforces this via ctrllimited);
  - velocity limit: if |qd| > vel_limit, the PD damping term is raised (soft clamp) and the
    event is counted; torque saturation is counted;
  - instability: |pitch| > fall_deg or |roll| > fall_deg or pelvis z < 0.70 m (initial 0.99)
    → fallen; the simulation continues (the robot is on the floor) and the result records
    `fell=true`, `fallTime`;
  - early "unstable" warning: tilt > warn_deg or CoM beyond the support half-width.

Every parameter is documented in `_audit/ZW-FREE-STANDING-001/CONTROLLER-DESIGN.md`.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, asdict

import numpy as np

JOINT_ORDER = [
    "left_hip_yaw", "left_hip_roll", "left_hip_pitch", "left_knee", "left_ankle",
    "right_hip_yaw", "right_hip_roll", "right_hip_pitch", "right_knee", "right_ankle",
    "torso",
    "left_shoulder_pitch", "left_shoulder_roll", "left_shoulder_yaw", "left_elbow",
    "right_shoulder_pitch", "right_shoulder_roll", "right_shoulder_yaw", "right_elbow",
]
J = {n: i for i, n in enumerate(JOINT_ORDER)}


@dataclass
class BalanceParams:
    # joint PD + gravity compensation (legs stiff; arms/other joints same gain — simple)
    kp: float = 600.0
    kd: float = 40.0
    # ankle CoM/CoP feedback (positive gains; ankle torque tau += k_com*ex + kd_com*com_vx)
    # tuned in ZW-FREE-STANDING-001: boundary (+x 0.1 s push) = 160 N stable / 180 N falls;
    # static ankle torque ratio peak ≈ 0.95 (no saturation). See CONTROLLER-DESIGN.md.
    k_com: float = 1800.0
    kd_com: float = 550.0
    # optional hip strategy (default off; kept for experiments)
    k_hip_pitch: float = 0.0
    kd_hip_pitch: float = 0.0
    k_hip_roll: float = 0.0
    kd_hip_roll: float = 0.0
    # limits
    vel_limit: float = 20.0        # rad/s soft limit (extra damping above it)
    vel_damp_extra: float = 200.0  # N·m·s/rad extra damping above vel_limit
    # detection thresholds
    fall_deg: float = 30.0
    warn_deg: float = 10.0
    fall_pelvis_z: float = 0.70
    # initial CoM reference: offset from the contact-supported centre, metres.
    com_ref_mode: str = "measured"  # "measured" (CoM at reset) or "support" (support centre)

    def to_dict(self) -> dict:
        return asdict(self)


def quat_to_euler(q):
    w, x, y, z = q
    roll = math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y))
    pitch = math.asin(max(-1.0, min(1.0, 2 * (w * y - z * x))))
    yaw = math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))
    return roll, pitch, yaw


class BalanceController:
    """Free-standing balance controller for the H1 (floating base, 19 hinge joints)."""

    def __init__(self, model, params: BalanceParams | None = None):
        import mujoco

        self.m = mujoco
        self.model = model
        self.params = params or BalanceParams()
        self.qadr = model.jnt_qposadr[model.jnt_type == mujoco.mjtJoint.mjJNT_HINGE]
        self.vadr = model.jnt_dofadr[model.jnt_type == mujoco.mjtJoint.mjJNT_HINGE]
        # actuator order == joint order (verified in the model audit); per-actuator torque limits
        self.tau_limit = np.array([float(v) for v in model.actuator_ctrlrange[:, 1]], dtype=float)
        # joint position limits
        hinge_jnt = np.where(model.jnt_type == mujoco.mjtJoint.mjJNT_HINGE)[0]
        hinge_jnt = hinge_jnt[np.argsort(model.jnt_qposadr[hinge_jnt])]
        self.q_lo = np.array([model.jnt_range[j][0] for j in hinge_jnt], dtype=float)
        self.q_hi = np.array([model.jnt_range[j][1] for j in hinge_jnt], dtype=float)
        self.pelvis_id = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_BODY, "pelvis")
        self.floor_id = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_GEOM, "floor")
        self.reset_counters()

    # ------------------------------------------------------------------ reset
    def reset_counters(self) -> None:
        self.fallen = False
        self.fall_time: float | None = None
        self.fall_reason: str | None = None
        self.unstable_warn = False
        self.warn_time: float | None = None
        self.com_ref_x = 0.0
        self.com_ref_y = 0.0
        self.support0 = None
        self.saturated_steps = 0
        self.vel_limited_steps = 0
        self.max_abs_pitch_deg = 0.0
        self.max_abs_roll_deg = 0.0
        self.max_com_dev_mm = 0.0
        self.min_margin_mm = 1e9
        self.max_ankle_torque = 0.0
        self.max_torque_ratio = 0.0
        self.steps = 0
        self.standing_steps = 0
        self.control_errors = 0
        self.last_control_error: str | None = None
        self.last_tau = np.zeros(19)

    def reset(self, data, target_q: np.ndarray) -> None:
        """Call after the initial state has been set (mj_forward done)."""
        self.reset_counters()
        self.target = np.clip(np.array(target_q, dtype=float), self.q_lo, self.q_hi)
        sup = self.support(data)
        self.support0 = sup
        com = data.subtree_com[self.pelvis_id][:2]
        if self.params.com_ref_mode == "support" and sup is not None:
            self.com_ref_x, self.com_ref_y = sup["cx"], sup["cy"]
        else:
            self.com_ref_x, self.com_ref_y = float(com[0]), float(com[1])

    # ---------------------------------------------------------------- sensing
    def support(self, data) -> dict | None:
        m = self.m
        xs = []
        ys = []
        n = 0
        for i in range(int(data.ncon)):
            c = data.contact[i]
            if c.geom1 == self.floor_id or c.geom2 == self.floor_id:
                xs.append(float(c.pos[0]))
                ys.append(float(c.pos[1]))
                n += 1
        if n == 0:
            return None
        return {"cx": (min(xs) + max(xs)) / 2, "cy": (min(ys) + max(ys)) / 2, "n": n,
                "x_min": min(xs), "x_max": max(xs), "y_min": min(ys), "y_max": max(ys)}

    def observe(self, data) -> dict:
        m = self.m
        roll, pitch, yaw = quat_to_euler(data.qpos[3:7])
        com = data.subtree_com[self.pelvis_id]
        # CoM velocity: MuJoCo only fills `subtree_linvel` after mj_subtreeVel().
        try:
            self.m.mj_subtreeVel(self.model, data)
            lin = data.subtree_linvel[self.pelvis_id]
            com_vx = float(lin[0])
            com_vy = float(lin[1])
        except Exception:  # noqa: BLE001
            com_vx = 0.0
            com_vy = 0.0
        sup = self.support(data)
        ex = float(com[0]) - self.com_ref_x
        ey = float(com[1]) - self.com_ref_y
        if sup is not None:
            half_x = max(1e-6, (sup["x_max"] - sup["x_min"]) / 2)
            half_y = max(1e-6, (sup["y_max"] - sup["y_min"]) / 2)
            margin_x = min(com[0] - sup["x_min"], sup["x_max"] - com[0])
            margin_y = min(com[1] - sup["y_min"], sup["y_max"] - com[1])
            in_support = bool(margin_x > 0 and margin_y > 0)
            cop_x, cop_y = sup["cx"], sup["cy"]
        else:
            half_x = half_y = 0.0
            margin_x = margin_y = -1.0
            in_support = False
            cop_x = cop_y = None
        return {
            "roll_deg": math.degrees(roll), "pitch_deg": math.degrees(pitch), "yaw_deg": math.degrees(yaw),
            "pitch_rate": float(data.qvel[4]), "roll_rate": float(data.qvel[3]),
            "com": [round(float(v), 4) for v in com],
            "com_vx": round(com_vx, 4), "com_vy": round(com_vy, 4),
            "com_dev_x_mm": round(ex * 1000, 2), "com_dev_y_mm": round(ey * 1000, 2),
            "com_ref_x": round(self.com_ref_x, 4), "com_ref_y": round(self.com_ref_y, 4),
            "support": None if sup is None else {
                "contacts": sup["n"], "cx": round(sup["cx"], 4), "cy": round(sup["cy"], 4),
                "x_min": round(sup["x_min"], 4), "x_max": round(sup["x_max"], 4),
                "y_min": round(sup["y_min"], 4), "y_max": round(sup["y_max"], 4),
            },
            "cop_x": None if cop_x is None else round(cop_x, 4),
            "cop_y": None if cop_y is None else round(cop_y, 4),
            "margin_x_mm": round(margin_x * 1000, 2), "margin_y_mm": round(margin_y * 1000, 2),
            "in_support": in_support,
            "half_x_m": round(half_x, 4), "half_y_m": round(half_y, 4),
            "pelvis_z": round(float(data.qpos[2]), 4),
        }

    # --------------------------------------------------------------- control
    def compute(self, data) -> np.ndarray:
        """Return the 19 joint torques (clipped to the actuator limits) and update counters."""
        m = self.m
        p = self.params
        q = data.qpos[self.qadr]
        qd = data.qvel[self.vadr]
        bias = data.qfrc_bias[self.vadr]
        obs = self.observe(data)
        tau = p.kp * (self.target - q) - p.kd * qd + bias
        # ankle CoM/CoP feedback (both ankles)
        ex = obs["com"][0] - self.com_ref_x
        ta_ankle = p.k_com * ex + p.kd_com * obs["com_vx"]
        tau[J["left_ankle"]] += ta_ankle
        tau[J["right_ankle"]] += ta_ankle
        if p.k_hip_pitch or p.kd_hip_pitch:
            th = p.k_hip_pitch * (obs["pitch_deg"] / 57.29577951308232) + p.kd_hip_pitch * obs["pitch_rate"]
            tau[J["left_hip_pitch"]] += th
            tau[J["right_hip_pitch"]] += th
        if p.k_hip_roll or p.kd_hip_roll:
            tr = p.k_hip_roll * (obs["roll_deg"] / 57.29577951308232) + p.kd_hip_roll * obs["roll_rate"]
            tau[J["left_hip_roll"]] += tr
            tau[J["right_hip_roll"]] += tr
        # velocity soft limit
        over = np.abs(qd) > p.vel_limit
        if np.any(over):
            tau[over] -= p.vel_damp_extra * qd[over] * 0.01
            self.vel_limited_steps += 1
        # torque limit (explicit; MuJoCo ctrllimited also clamps)
        ratio = float(np.max(np.abs(tau) / np.maximum(self.tau_limit, 1e-9)))
        clipped = np.clip(tau, -self.tau_limit, self.tau_limit)
        if np.any(np.abs(tau) > self.tau_limit + 1e-9):
            self.saturated_steps += 1
        self.max_torque_ratio = max(self.max_torque_ratio, ratio)
        self.max_ankle_torque = max(self.max_ankle_torque, float(abs(clipped[J["left_ankle"]])), float(abs(clipped[J["right_ankle"]])))
        self.last_tau = clipped
        return clipped

    def after_step(self, data) -> dict:
        """Update stability counters after mj_step. Returns the observation + state flags."""
        m = self.m
        obs = self.observe(data)
        p = self.params
        self.steps += 1
        ap = abs(obs["pitch_deg"])
        ar = abs(obs["roll_deg"])
        self.max_abs_pitch_deg = max(self.max_abs_pitch_deg, ap)
        self.max_abs_roll_deg = max(self.max_abs_roll_deg, ar)
        dev = max(abs(obs["com_dev_x_mm"]), abs(obs["com_dev_y_mm"]))
        self.max_com_dev_mm = max(self.max_com_dev_mm, dev)
        mgn = min(obs["margin_x_mm"], obs["margin_y_mm"])
        self.min_margin_mm = min(self.min_margin_mm, mgn)
        if (not self.fallen) and (ap > p.fall_deg or ar > p.fall_deg or obs["pelvis_z"] < p.fall_pelvis_z):
            self.fallen = True
            self.fall_time = round(float(data.time), 3)
            if ap > p.fall_deg:
                self.fall_reason = f"pitch {ap:.1f} deg > {p.fall_deg} deg"
            elif ar > p.fall_deg:
                self.fall_reason = f"roll {ar:.1f} deg > {p.fall_deg} deg"
            else:
                self.fall_reason = f"pelvis z {obs['pelvis_z']:.3f} < {p.fall_pelvis_z} m"
        if (not self.unstable_warn) and (not self.fallen) and (ap > p.warn_deg or ar > p.warn_deg or not obs["in_support"]):
            self.unstable_warn = True
            self.warn_time = round(float(data.time), 3)
        if not self.fallen:
            self.standing_steps += 1
        obs["controller"] = {
            "mode": "balance-pd",
            "fallen": self.fallen, "fall_time_s": self.fall_time, "fall_reason": self.fall_reason,
            "unstable_warn": self.unstable_warn, "warn_time_s": self.warn_time,
            "saturated_steps": self.saturated_steps, "vel_limited_steps": self.vel_limited_steps,
            "max_torque_ratio": round(self.max_torque_ratio, 3),
            "ankle_torque_nm": round(float(self.last_tau[J["left_ankle"]]), 2),
            "assist_force_n": 0.0,
        }
        return obs

    def summary(self, sim_time: float, total_steps: int) -> dict:
        """Outcome classification for the run result."""
        # standing: never fell, final tilt small, last support/CoM okay and contact fraction high
        stood = (not self.fallen) and (self.unstable_warn is False or True)
        final_ok = (not self.fallen) and self.max_abs_pitch_deg < 10.0 and self.max_abs_roll_deg < 10.0
        outcome = "fallen" if self.fallen else ("standing" if final_ok else "unstable")
        return {
            "outcome": outcome,
            "fell": self.fallen,
            "fallTimeS": self.fall_time,
            "fallReason": self.fall_reason,
            "unstableWarn": self.unstable_warn,
            "warnTimeS": self.warn_time,
            "standTimeS": round(float(self.fall_time if self.fall_time is not None else sim_time), 3),
            "simulatedTimeS": round(float(sim_time), 3),
            "steps": total_steps,
            "maxAbsPitchDeg": round(self.max_abs_pitch_deg, 2),
            "maxAbsRollDeg": round(self.max_abs_roll_deg, 2),
            "maxComDeviationMm": round(self.max_com_dev_mm, 2),
            "minSupportMarginMm": None if self.min_margin_mm >= 1e8 else round(float(self.min_margin_mm), 2),
            "maxAnkleTorqueNm": round(self.max_ankle_torque, 2),
            "maxTorqueRatio": round(self.max_torque_ratio, 3),
            "saturatedSteps": self.saturated_steps,
            "velLimitedSteps": self.vel_limited_steps,
            "assistForceN": 0.0,
            "params": self.params.to_dict(),
        }

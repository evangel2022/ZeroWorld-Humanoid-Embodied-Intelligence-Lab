"""DSH-ZW-DYNAMIC-BALANCE-001 · P2/P3: dynamic balance controller with recovery stepping.

Runs on the ESTIMATED state only (state_estimator snapshot + joint encoders); it never
reads MuJoCo ground truth. (The worker supplies the sensor/estimator pipeline; the
controller gets `enc` = encoder readings and `est` = estimator snapshot.)

Control law (dynamic balance):
  - joint PD (kp 600, kd 40) + gravity/Coriolis compensation computed on the ESTIMATED
    state (dynamics scratch data from pelvis estimate + encoders + gyro) -> `qfrc_bias`;
  - sagittal balance: capture-point / CoP feedback on the ankles:
        tau_ankle += k_cp * (cp_x - cp_ref_x) + kd_cp * com_vx          (k_cp 1800, kd_cp 550)
    (cp = com + com_vel / omega0, LIPM; equivalent to the free-standing ankle CoM law);
  - trunk attitude: hip pitch PD on the torso pitch error during single support
    (k_pitch, kd_pitch) + ankle attitude damping;
  - lateral: hip roll PD on roll error + lateral CoM (k_lat) — optional, tuned on/off;
  - limits: joint positions clamped, velocities soft-limited, torques clipped to
    actuator ctrlrange, saturation counted; joint target of the swing leg validated by IK.

Recovery stepping (P3) — finite state machine:
    DOUBLE -> (capture point exits the safe support region) -> SWING -> DOUBLE ...
  Trigger (only when estimator quality == 'full'):
    - cp_x > x_max - margin_x          -> FORWARD step   (swing: left foot; alternating)
    - cp_x < x_min + margin_x          -> BACKWARD step  (swing: right foot; alternating)
    - cp_y > y_max - margin_y          -> RIGHT step     (swing: right foot, outward)
    - cp_y < y_min + margin_y          -> LEFT step      (swing: left foot, outward)
  Step target (foot landing):
    - forward/backward: x = cp_x + sign * step_margin, y = current foot y
    - lateral:          y = cp_y + sign * step_margin, x = current foot x
    clamped to reachable ranges.
  Swing trajectory: foot world target follows a smooth profile (lift height h, smoothstep
  x/y, sinusoidal lift); solved each control step with a damped-least-squares IK on the
  swing leg (hip_roll, hip_pitch, knee, ankle; hip_yaw 0) for ankle position + flat foot
  orientation (roll/pitch) using the estimated pelvis pose. PD tracks the IK targets.
  Landing: swing foot contact reported by the contact sensor and phase >= land_phase ->
  next DOUBLE; the planned vs actual landing position is recorded.
  A step is a success if: landing contact detected, |actual - planned| <= tolerance, and
  the robot is still standing (not fallen) 0.35 s after landing.
  Step failure / fall: fall = |pitch| or |roll| > 30 deg or pelvis z < 0.70 m (estimated);
  falls are recorded with time and reason; stepping stops.

All step records: {index, direction, swingFoot, tStart, tEnd, durationS, plannedXY,
actualXY, landingErrorM, landedContact, swingHeightM, success}.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, asdict

import numpy as np


def quat_to_rot(q):
    w, x, y, z = q
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
        [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
        [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
    ], dtype=float)


def quat_to_euler(q):
    w, x, y, z = q
    roll = math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y))
    pitch = math.asin(max(-1.0, min(1.0, 2 * (w * y - z * x))))
    yaw = math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))
    return roll, pitch, yaw


@dataclass
class DynBalanceParams:
    # joint PD + gravity comp
    kp: float = 600.0
    kd: float = 40.0
    # sagittal balance: capture-point feedback on the ankles
    # ta = k_cp*(cp_x - cp_ref_x) + kd_cp*com_vx  ; with kd_cp=0 the effective velocity
    # damping is k_cp/omega0 (~375 at k_cp=1200) — tuned with the noisy estimated CoM.
    k_cp: float = 1200.0
    kd_cp: float = 0.0
    # trunk attitude (hip pitch) and lateral (hip roll)
    k_pitch: float = 0.0
    kd_pitch: float = 0.0
    k_lat: float = 0.0       # hip roll: lateral CoM feedback (N per m)
    kd_lat: float = 0.0      # hip roll: lateral CoM velocity damping
    k_roll: float = 0.0      # hip roll: roll attitude feedback
    kd_roll: float = 0.0
    # stepping
    step_enabled: bool = True
    margin_x: float = 0.030          # trigger when cp within this of the x support edge
    margin_y: float = 0.045          # trigger when cp within this of the y support edge
    trigger_persist_s: float = 0.060  # the CP must stay outside the trigger margin this long (debounce)
    step_margin: float = 0.060       # land this far beyond the capture point
    sagittal_land_y_frac: float = 1.0   # forward/backward step: land at y = frac * current foot y (1.0 = same y)
    land_x_min: float = -0.42
    land_x_max: float = 0.48
    land_y_min: float = 0.10
    land_y_max: float = 0.40
    step_height: float = 0.060
    step_duration: float = 0.24      # s
    land_phase: float = 0.72         # earliest phase at which contact is accepted
    swing_kp: float = 900.0
    swing_kd: float = 45.0
    step_cooldown: float = 0.10      # s in double support before the next step may trigger
    settle_after_step: float = 0.35  # s to judge step success (still standing)
    ik_iters: int = 8
    ik_damping: float = 0.02
    # limits
    vel_limit: float = 20.0
    vel_damp_extra: float = 200.0
    # fall detection (estimated)
    fall_deg: float = 30.0
    fall_pelvis_z: float = 0.70
    gait: str = "alternate"          # 'alternate' | 'left' | 'right'

    def to_dict(self) -> dict:
        return asdict(self)


JOINT_ORDER = [
    "left_hip_yaw", "left_hip_roll", "left_hip_pitch", "left_knee", "left_ankle",
    "right_hip_yaw", "right_hip_roll", "right_hip_pitch", "right_knee", "right_ankle",
    "torso",
    "left_shoulder_pitch", "left_shoulder_roll", "left_shoulder_yaw", "left_elbow",
    "right_shoulder_pitch", "right_shoulder_roll", "right_shoulder_yaw", "right_elbow",
]
J = {n: i for i, n in enumerate(JOINT_ORDER)}
LEG = {
    "left": {"yaw": J["left_hip_yaw"], "roll": J["left_hip_roll"], "pitch": J["left_hip_pitch"], "knee": J["left_knee"], "ankle": J["left_ankle"]},
    "right": {"yaw": J["right_hip_yaw"], "roll": J["right_hip_roll"], "pitch": J["right_hip_pitch"], "knee": J["right_knee"], "ankle": J["right_ankle"]},
}


def smoothstep(s: float) -> float:
    s = max(0.0, min(1.0, s))
    return s * s * (3 - 2 * s)


class DynamicBalanceController:
    def __init__(self, model, params: DynBalanceParams | None = None, stance_q=None, flat_stance_q=None):
        import mujoco
        from h1_stance import EQUILIBRIUM_Q, FLAT_STANCE_Q, EQUILIBRIUM_COM_XY, NOMINAL_COM_XY, FREE_STAND_K_COM

        self.m = mujoco
        self.model = model
        self.p = params or DynBalanceParams()
        # PD target = the settled equilibrium pose; the static joint torques that hold the
        # equilibrium are provided by a feedforward vector derived from the free-standing
        # controller's equilibrium: ff = kp*(flat_stance - equilibrium) + ankle static term
        # k_free*(com_eq - com_flat). (Model-derived ESTIMATE; see CONTROLLER-DESIGN.md.)
        self.stance_q = np.array(EQUILIBRIUM_Q if stance_q is None else stance_q, dtype=float)
        flat = np.array(FLAT_STANCE_Q if flat_stance_q is None else flat_stance_q, dtype=float)
        self.ff = self.p.kp * (flat - self.stance_q)
        extra = FREE_STAND_K_COM * (EQUILIBRIUM_COM_XY[0] - NOMINAL_COM_XY[0])
        self.ff[J["left_ankle"]] += extra
        self.ff[J["right_ankle"]] += extra
        self.nominal_com_xy = tuple(EQUILIBRIUM_COM_XY)
        self.qadr = model.jnt_qposadr[model.jnt_type == mujoco.mjtJoint.mjJNT_HINGE]
        self.vadr = model.jnt_dofadr[model.jnt_type == mujoco.mjtJoint.mjJNT_HINGE]
        self.tau_limit = np.array([float(v) for v in model.actuator_ctrlrange[:, 1]], dtype=float)
        hinge_jnt = np.where(model.jnt_type == mujoco.mjtJoint.mjJNT_HINGE)[0]
        hinge_jnt = hinge_jnt[np.argsort(model.jnt_qposadr[hinge_jnt])]
        self.q_lo = np.array([model.jnt_range[j][0] for j in hinge_jnt], dtype=float)
        self.q_hi = np.array([model.jnt_range[j][1] for j in hinge_jnt], dtype=float)
        self.pelvis_id = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_BODY, "pelvis")
        self.ankle_ids = {
            "left": mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_BODY, "left_ankle_link"),
            "right": mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_BODY, "right_ankle_link"),
        }
        self.dyn = mujoco.MjData(model)
        self.ik = mujoco.MjData(model)
        self.reset()

    # ------------------------------------------------------------------ reset
    def reset(self) -> None:
        p = self.p
        self.state = "double"
        self.swing_foot: str | None = None
        self.step_index = 0
        self.steps: list[dict] = []
        self._step: dict | None = None
        self._double_since = 0.0
        self._last_step_end: float | None = None
        self._phase = 0.0
        self._swing_start = np.zeros(3)
        self._swing_target = np.zeros(3)
        self._swing_t0 = 0.0
        self._leg_targets = {s: {k: float(self.stance_q[i]) for k, i in LEG[s].items()} for s in ("left", "right")}
        self._cp_ref = None
        self._com_ref = None
        self._pitch_ref = 0.0
        self._roll_ref = 0.0
        self.fallen = False
        self.fall_time = None
        self.fall_reason = None
        self.min_margin_mm = 1e9
        self.max_cp_excursion_m = 0.0
        self.saturated_steps = 0
        self.vel_limited_steps = 0
        self.max_torque_ratio = 0.0
        self.max_abs_pitch_deg = 0.0
        self.max_abs_roll_deg = 0.0
        self.max_abs_com_vel = 0.0
        self.ik_failures = 0
        self.control_steps = 0
        self.step_trigger_log: list[dict] = []
        self._pending_success_check: list[dict] = []
        self._zero_tau = np.zeros(19)
        self._cand_dir = None
        self._cand_since = None

    def _set_reference(self, est: dict) -> None:
        if self._cp_ref is None:
            # Reference = the settled-equilibrium CoM (design constant, see h1_stance).
            self._cp_ref = np.array(self.nominal_com_xy, dtype=float)
            self._com_ref = self._cp_ref.copy()

    # ---------------------------------------------------------------- helpers
    def _gravity_comp(self, est: dict, q: np.ndarray, qd: np.ndarray) -> np.ndarray:
        """Gravity/Coriolis compensation from the ESTIMATED state (no GT)."""
        d = self.dyn
        d.qpos[:] = 0.0
        d.qpos[0:3] = est["pelvis_pos"]
        d.qpos[3:7] = est["attitude"]["quat"]
        d.qpos[self.qadr] = q
        d.qvel[:] = 0.0
        d.qvel[0:3] = est["com_vel"]  # approximate pelvis velocity with CoM velocity
        d.qvel[3:6] = est["gyro_est"]
        d.qvel[self.vadr] = qd
        self.m.mj_forward(self.model, d)
        return np.array(d.qfrc_bias[self.vadr], dtype=float)

    def _leg_ik(self, side: str, pelvis_est: dict, q_cur: np.ndarray, target_world: np.ndarray, foot_pitch_world=0.0, foot_roll_world=None) -> np.ndarray | None:
        """Damped-least-squares IK for one leg: ankle position + foot pitch.

        Foot ROLL is intentionally not constrained: the H1 has no ankle-roll joint, so the
        foot roll follows the hip roll (the sagittal steps preserve the stance splay, the
        lateral steps land on a rolled foot — a physical property of this leg design; the
        actual landing roll is recorded in the step record). Constraints: ankle x, y, z and
        foot pitch (flat in world) -> 4 equations, 4 joints (hip_roll, hip_pitch, knee, ankle).
        """
        m = self.m
        ek = self.ik
        R_est = quat_to_rot(pelvis_est["attitude"]["quat"])
        pelvis = np.array(pelvis_est["pelvis_pos"], dtype=float)
        target_body = R_est.T @ (target_world - pelvis)
        R_foot_w = _rot_zyx(0.0 if foot_roll_world is None else foot_roll_world, foot_pitch_world, 0.0)
        R_foot_body = R_est.T @ R_foot_w
        _, pitch_t, _ = quat_to_euler(_rot_to_quat(R_foot_body))
        li = LEG[side]
        idx = [li["roll"], li["pitch"], li["knee"], li["ankle"]]
        q = q_cur.copy()
        best = None
        best_err = 1e9
        for _ in range(self.p.ik_iters):
            ek.qpos[:] = 0.0
            ek.qpos[3:7] = [1.0, 0.0, 0.0, 0.0]
            ek.qpos[self.qadr] = q
            ek.qvel[:] = 0.0
            m.mj_forward(self.model, ek)
            pos = np.array(ek.xpos[self.ankle_ids[side]], dtype=float)
            body_id = self.ankle_ids[side]
            R_ankle = np.array(ek.xmat[body_id], dtype=float).reshape(3, 3)
            _, ap, _ = quat_to_euler(_rot_to_quat(R_ankle))
            e = np.array([
                target_body[0] - pos[0], target_body[1] - pos[1], target_body[2] - pos[2],
                _wrap(pitch_t - ap),
            ])
            err = float(np.linalg.norm(e))
            if err < best_err:
                best_err = err
                best = q.copy()
            if err < 2e-4:
                break
            jacp = np.zeros((3, self.model.nv))
            jacr = np.zeros((3, self.model.nv))
            m.mj_jac(self.model, ek, jacp, jacr, pos, body_id)
            dofs = [self.vadr[i] for i in idx]
            Jm = np.zeros((4, 4))
            for c, dof in enumerate(dofs):
                Jm[0:3, c] = jacp[:, dof]
                Jm[3, c] = jacr[1, dof]   # pitch rate (about y)
            lam = self.p.ik_damping
            dq = Jm.T @ np.linalg.solve(Jm @ Jm.T + lam * np.eye(4), e)
            dq = np.clip(dq, -0.25, 0.25)
            q[idx] = q[idx] + dq
            q[idx] = np.clip(q[idx], self.q_lo[idx], self.q_hi[idx])
        if best is None or best_err > 0.06:
            self.ik_failures += 1
            return None
        return best

    def _foot_world(self, est: dict, side: str, q: np.ndarray) -> np.ndarray:
        ek = self.ik
        ek.qpos[:] = 0.0
        ek.qpos[3:7] = [1.0, 0.0, 0.0, 0.0]
        ek.qpos[self.qadr] = q
        ek.qvel[:] = 0.0
        self.m.mj_forward(self.model, ek)
        r = np.array(ek.xpos[self.ankle_ids[side]], dtype=float)
        R = quat_to_rot(est["attitude"]["quat"])
        return np.array(est["pelvis_pos"], dtype=float) + R @ r

    # --------------------------------------------------------------- stepping
    def _start_step(self, side: str, direction: str, est: dict, t: float, q: np.ndarray, cp: np.ndarray, support: dict) -> None:
        foot_cur = self._foot_world(est, side, q)
        x0, y0, z0 = float(foot_cur[0]), float(foot_cur[1]), float(foot_cur[2])
        p = self.p
        if direction in ("forward", "backward"):
            # Sagittal recovery step: land at the capture point (+margin) and pull the foot
            # toward the centreline (crossover) so that after landing the CoM is inside the
            # new support hull in y as well: with the wide splayed stance a purely sagittal
            # step leaves the single-support foot 0.24 m off the CoM line (lateral fall).
            tx = float(cp[0] + p.step_margin) if direction == "forward" else float(cp[0] - p.step_margin)
            ty = float(p.sagittal_land_y_frac * y0)
        elif direction == "right":      # falling toward -y -> step the right foot further out (-y)
            tx, ty = x0, float(cp[1] - p.step_margin)
        else:  # left                    # falling toward +y -> step the left foot further out (+y)
            tx, ty = x0, float(cp[1] + p.step_margin)
        tx = max(p.land_x_min, min(p.land_x_max, tx))
        ty = max(p.land_y_min if ty > 0 else -p.land_y_max, min(p.land_y_max if ty > 0 else -p.land_y_min, ty))
        z_ground = z0
        self.state = "swing"
        self.swing_foot = side
        self._phase = 0.0
        self._swing_start = np.array([x0, y0, z0])
        self._swing_target = np.array([tx, ty, z_ground])
        self._swing_t0 = t
        self._swing_max_z = z0
        self._step = {
            "index": self.step_index + 1, "direction": direction, "swingFoot": side,
            "tStart": round(t, 3), "plannedXY": [round(tx, 4), round(ty, 4)],
            "fromXY": [round(x0, 4), round(y0, 4)], "triggerCP": [round(float(cp[0]), 4), round(float(cp[1]), 4)],
            "triggerSupport": None if support is None else {k: round(float(v), 3) for k, v in support.items()},
            "durationS": None, "actualXY": None, "landingErrorM": None, "landedContact": False,
            "swingHeightM": None, "success": None, "tEnd": None, "reason": None,
        }
        self.step_trigger_log.append({"t": round(t, 3), "foot": side, "direction": direction, "cp": [round(float(cp[0]), 4), round(float(cp[1]), 4)], "planned": [round(tx, 4), round(ty, 4)]})

    def _finish_step(self, t: float, est: dict, q: np.ndarray, landed: bool, reason: str = "") -> None:
        s = self._step
        if s is None:
            return
        actual = self._foot_world(est, s["swingFoot"], q)
        s["tEnd"] = round(t, 3)
        s["durationS"] = round(t - s["tStart"], 3)
        s["actualXY"] = [round(float(actual[0]), 4), round(float(actual[1]), 4)]
        s["actualZ"] = round(float(actual[2]), 4)
        s["swingHeightM"] = round(max(0.0, getattr(self, "_swing_max_z", self._swing_start[2]) - self._swing_start[2]), 4)
        s["landingErrorM"] = round(float(math.hypot(actual[0] - s["plannedXY"][0], actual[1] - s["plannedXY"][1])), 4)
        s["landedContact"] = bool(landed)
        s["reason"] = reason or ("landed" if landed else "timeout")
        s["success"] = None  # judged after settle_after_step
        self.step_index += 1
        self._pending_success_check.append(s)
        self.steps.append(s)
        landed_side = s["swingFoot"]
        self._step = None
        self.state = "double"
        self.swing_foot = None
        self._double_since = t
        self._last_step_end = t
        self._phase = 0.0
        # Hold the landing pose: the landed leg's joint target becomes its current joint
        # angles (do NOT drag the foot back to the original stance). The static feedforward
        # `ff` stays on top, as at the equilibrium.
        if landed:
            for k, i in LEG[landed_side].items():
                if k != "yaw":
                    self.stance_q[i] = float(q[i])
        self._leg_targets = {sd: {k: float(self.stance_q[i]) for k, i in LEG[sd].items()} for sd in ("left", "right")}
        # After a step the support has moved: the balance target (capture-point reference)
        # becomes the centre of the NEW support region (footprints of the stance feet).
        region = self._support_region(est)
        if region is not None:
            self._cp_ref = np.array([(region["x_min"] + region["x_max"]) / 2.0, self._com_ref[1]], dtype=float)
            self._com_ref = self._cp_ref.copy()
            s["newSupportCenterX"] = round(float(self._cp_ref[0]), 4)

    def _support_region(self, est: dict) -> dict | None:
        """Stepping support region = footprints of the feet currently in contact."""
        support = est["support"]
        fps = support.get("footprints") or {}
        fpos = est.get("foot_pos") or {}
        cts = support.get("contacts") or {}
        xs, ys = [], []
        for s in ("left", "right"):
            if cts.get(s) and s in fps and s in fpos:
                fw = fpos[s]
                f = fps[s]
                xs += [fw[0] + f["dx_min"], fw[0] + f["dx_max"]]
                ys += [fw[1] + f["dy_min"], fw[1] + f["dy_max"]]
        if not xs:
            return None
        return {"x_min": min(xs), "x_max": max(xs), "y_min": min(ys), "y_max": max(ys)}

    # ---------------------------------------------------------------- compute
    def compute(self, enc: dict, est: dict, t: float) -> tuple[np.ndarray, dict]:
        p = self.p
        q = np.array(enc["q"], dtype=float)
        qd = np.array(enc["qd"], dtype=float)
        qd_clip = qd
        pitch_deg = float(est["attitude"]["pitch_deg"])
        roll_deg = float(est["attitude"]["roll_deg"])
        pitch = math.radians(pitch_deg)
        roll = math.radians(roll_deg)
        quality = est["anomaly"]["quality"]
        control_mode = est["anomaly"]["control_mode"]
        com = np.array(est["com"], dtype=float)
        com_vel = np.array(est["com_vel"], dtype=float)
        cp = est.get("capture_point")
        support = est["support"]
        poly = support.get("polygon")
        # Support region for STEPPING decisions = footprint of the currently-stance feet
        # (the geometric sole region from the foot-print calibration), NOT the instantaneous
        # contact patch (which shrinks to the toes when the foot rocks and would trigger
        # wrong steps). The instantaneous contact polygon is still used for the CoP/CoM margin.
        region = self._support_region(est) or poly
        self._set_reference(est)
        self.control_steps += 1
        self.max_abs_pitch_deg = max(self.max_abs_pitch_deg, abs(pitch_deg))
        self.max_abs_roll_deg = max(self.max_abs_roll_deg, abs(roll_deg))
        self.max_abs_com_vel = max(self.max_abs_com_vel, float(np.linalg.norm(com_vel[:2])))
        # ---------------- fall detection (estimated) ----------------
        if not self.fallen and (abs(pitch_deg) > p.fall_deg or abs(roll_deg) > p.fall_deg or est["pelvis_pos"][2] < p.fall_pelvis_z):
            self.fallen = True
            self.fall_time = round(float(t), 3)
            self.fall_reason = (f"pitch {pitch_deg:.1f} deg" if abs(pitch_deg) > p.fall_deg else (f"roll {roll_deg:.1f} deg" if abs(roll_deg) > p.fall_deg else f"pelvis z {est['pelvis_pos'][2]:.3f} m"))
            if self._step is not None:
                self._finish_step(t, est, q, landed=False, reason="fallen")
            self.state = "fallen"
        # pending success checks (still standing 0.35 s after landing)
        still = []
        for s in self._pending_success_check:
            if s["success"] is None:
                if self.fallen:
                    s["success"] = False
                elif t - (s["tEnd"] or t) >= p.settle_after_step:
                    s["success"] = bool(s["landedContact"] and (s["landingErrorM"] or 9) <= 0.08)
                    self.max_step_error = max(getattr(self, "max_step_error", 0.0), s["landingErrorM"] or 0.0)
                else:
                    still.append(s)
        self._pending_success_check = still

        # ---------------- state machine: step triggers ----------------
        trigger = None
        if not self.fallen and quality == "full" and p.step_enabled and region is not None and cp is not None:
            in_double = self.state == "double"
            if in_double and (t - self._double_since) >= p.step_cooldown:
                x_min, x_max = region["x_min"], region["x_max"]
                y_min, y_max = region["y_min"], region["y_max"]
                margin = min(float(cp[0]) - (x_min + p.margin_x), (x_max - p.margin_x) - float(cp[0]),
                             float(cp[1]) - (y_min + p.margin_y), (y_max - p.margin_y) - float(cp[1]))
                self.min_margin_mm = min(self.min_margin_mm, margin * 1000.0)
                exc = max(0.0, float(cp[0]) - x_max, x_min - float(cp[0]), float(cp[1]) - y_max, y_min - float(cp[1]))
                self.max_cp_excursion_m = max(self.max_cp_excursion_m, exc)
                dx_margin = float(cp[0]) - (x_max - p.margin_x)
                dxm_margin = (x_min + p.margin_x) - float(cp[0])
                dy_margin = float(cp[1]) - (y_max - p.margin_y)
                dym_margin = (y_min + p.margin_y) - float(cp[1])
                cand = max(dx_margin, dxm_margin, dy_margin, dym_margin)
                cand_dir = None
                if cand > 0:
                    if cand == dx_margin:
                        side = "left" if (self.step_index % 2 == 0 or p.gait == "left") else "right"
                        if p.gait == "right":
                            side = "right"
                        cand_dir = (side, "forward")
                    elif cand == dxm_margin:
                        side = "right" if (self.step_index % 2 == 0 or p.gait == "right") else "left"
                        if p.gait == "left":
                            side = "left"
                        cand_dir = (side, "backward")
                    elif cand == dy_margin:      # CP beyond the +y edge -> falling left (+y)
                        cand_dir = ("left", "left")
                    else:                        # CP beyond the -y edge -> falling right (-y)
                        cand_dir = ("right", "right")
                # debounce: the same candidate must persist `trigger_persist_s` before stepping
                if cand_dir is not None:
                    if self._cand_dir == cand_dir and self._cand_since is not None:
                        if (t - self._cand_since) >= p.trigger_persist_s:
                            trigger = cand_dir
                    else:
                        self._cand_dir = cand_dir
                        self._cand_since = t
                else:
                    self._cand_dir = None
                    self._cand_since = None
            elif self.state == "swing" and self._step is not None:
                # safety timeout: abort the step if it takes too long
                if (t - self._swing_t0) > p.step_duration * 2.2:
                    self._finish_step(t, est, q, landed=False, reason="swing_timeout")
        if trigger is not None:
            self._start_step(trigger[0], trigger[1], est, t, q, cp, region)

        # ---------------- joint targets ----------------
        target = self.stance_q.copy()
        if self.state == "swing" and self._step is not None:
            side = self.swing_foot
            other = "right" if side == "left" else "left"
            dur = p.step_duration
            self._phase = min(1.0, (t - self._swing_t0) / max(dur, 1e-6))
            s = self._phase
            fp_now = est.get("foot_pos") or {}
            if side in fp_now:
                self._swing_max_z = max(self._swing_max_z, float(fp_now[side][2]))
            x = self._swing_start[0] + (self._swing_target[0] - self._swing_start[0]) * smoothstep(s)
            y = self._swing_start[1] + (self._swing_target[1] - self._swing_start[1]) * smoothstep(s)
            z = self._swing_start[2] + p.step_height * math.sin(math.pi * min(1.0, s))
            target_w = np.array([x, y, z])
            ik_q = self._leg_ik(side, est, q, target_w, foot_pitch_world=0.0, foot_roll_world=0.0)
            if ik_q is not None:
                for k, i in LEG[side].items():
                    if k != "yaw":
                        self._leg_targets[side][k] = float(ik_q[i])
                self._swing_height_actual = max(getattr(self, "_swing_height_actual", 0.0), float(z - self._swing_start[2]))
            # stance leg holds the stance pose
            for k, i in LEG[other].items():
                self._leg_targets[other][k] = float(self.stance_q[i])
            # landing: contact reported on the swing foot after land_phase
            contact_swing = bool(support["contacts"].get(side, False))
            if s >= p.land_phase and contact_swing and t > self._swing_t0 + 0.05:
                self._finish_step(t, est, q, landed=True, reason="landed")
                target = self.stance_q.copy()
            else:
                for sd in ("left", "right"):
                    for k, i in LEG[sd].items():
                        target[i] = self._leg_targets[sd][k]
        else:
            # double support: hold the stance pose
            for sd in ("left", "right"):
                for k, i in LEG[sd].items():
                    target[i] = float(self.stance_q[i])
        target = np.clip(target, self.q_lo, self.q_hi)

        # ---------------- control law ----------------
        bias = self._gravity_comp(est, q, qd_clip)
        tau = p.kp * (target - q) - p.kd * qd + bias
        # stance legs = both in double support; only the stance leg during a swing.
        # The static feedforward and the balance feedback act on the STANCE joints only
        # (the swing leg is driven purely by its PD trajectory + gravity compensation).
        if self.state == "swing" and self.swing_foot is not None:
            stance_legs = ["right" if self.swing_foot == "left" else "left"]
        else:
            stance_legs = ["left", "right"]
        for sd in stance_legs:
            for k, i in LEG[sd].items():
                tau[i] += self.ff[i]
        # sagittal capture-point / CoP feedback on the stance ankle(s)
        cp_ref_x = float(self._cp_ref[0])
        cp_err = (float(cp[0]) - cp_ref_x) if cp is not None else (com[0] - self._com_ref[0])
        ta = p.k_cp * cp_err + p.kd_cp * float(com_vel[0])
        for sd in stance_legs:
            tau[LEG[sd]["ankle"]] += ta
        # trunk attitude: hip pitch (sagittal) on the stance hips
        if p.k_pitch or p.kd_pitch:
            th = p.k_pitch * (pitch - self._pitch_ref) + p.kd_pitch * float(est["gyro_est"][1])
            for sd in stance_legs:
                tau[LEG[sd]["pitch"]] += th
        # lateral: hip roll feedback (attitude + lateral CoM) on the stance hips
        if p.k_lat or p.kd_lat or p.k_roll or p.kd_roll:
            tr = p.k_roll * (roll - self._roll_ref) + p.kd_roll * float(est["gyro_est"][0]) \
                + p.k_lat * (com[1] - self._com_ref[1]) + p.kd_lat * float(com_vel[1])
            for sd in stance_legs:
                tau[LEG[sd]["roll"]] += tr
        # velocity soft limit
        over = np.abs(qd) > p.vel_limit
        if np.any(over):
            tau[over] -= p.vel_damp_extra * qd[over] * 0.01
            self.vel_limited_steps += 1
        # torque limit
        ratio = float(np.max(np.abs(tau) / np.maximum(self.tau_limit, 1e-9)))
        self.max_torque_ratio = max(self.max_torque_ratio, ratio)
        clipped = np.clip(tau, -self.tau_limit, self.tau_limit)
        if np.any(np.abs(tau) > self.tau_limit + 1e-9):
            self.saturated_steps += 1
        self._last_tau = clipped
        ctrl_state = {
            "mode": "dynamic-balance",
            "fsm": self.state,
            "swingFoot": self.swing_foot,
            "stepIndex": self.step_index,
            "phase": round(float(self._phase), 3),
            "cpRef": [round(float(self._cp_ref[0]), 4), round(float(self._cp_ref[1]), 4)],
            "capturePoint": None if cp is None else [round(float(cp[0]), 4), round(float(cp[1]), 4)],
            "comErrorMm": [round((com[0] - self._com_ref[0]) * 1000, 1), round((com[1] - self._com_ref[1]) * 1000, 1)],
            "kneeTorqueL": round(float(clipped[J["left_knee"]]), 1),
            "ankleTorqueL": round(float(clipped[J["left_ankle"]]), 1),
            "ankleTorqueR": round(float(clipped[J["right_ankle"]]), 1),
            "hipPitchTorqueL": round(float(clipped[J["left_hip_pitch"]]), 1),
            "hipRollTorqueL": round(float(clipped[J["left_hip_roll"]]), 1),
            "fallen": self.fallen,
            "fallTimeS": self.fall_time,
            "fallReason": self.fall_reason,
            "saturatedSteps": self.saturated_steps,
            "maxTorqueRatio": round(self.max_torque_ratio, 3),
        }
        return clipped, ctrl_state

    # ---------------------------------------------------------------- summary
    def summary(self, sim_time: float, steps: int) -> dict:
        p = self.p
        done_steps = [s for s in self.steps if s["success"] is not None]
        success_steps = [s for s in done_steps if s["success"]]
        fall_time = self.fall_time
        return {
            "mode": "dynamic-balance",
            "outcome": "fallen" if self.fallen else ("standing" if self.max_abs_pitch_deg < 10 and self.max_abs_roll_deg < 10 else "unstable"),
            "fell": self.fallen,
            "fallTimeS": fall_time,
            "fallReason": self.fall_reason,
            "standTimeS": round(float(fall_time if fall_time is not None else sim_time), 3),
            "simulatedTimeS": round(float(sim_time), 3),
            "steps": steps,
            "stepsPlanned": len(self.steps),
            "stepsLanded": len([s for s in self.steps if s["landedContact"]]),
            "stepsSuccess": len(success_steps),
            "stepSuccessRate": round(len(success_steps) / len(done_steps), 3) if done_steps else None,
            "maxAbsPitchDeg": round(self.max_abs_pitch_deg, 2),
            "maxAbsRollDeg": round(self.max_abs_roll_deg, 2),
            "maxComSpeedMs": round(self.max_abs_com_vel, 3),
            "maxCapturePointExcursionM": round(self.max_cp_excursion_m, 4),
            "minCapturePointMarginMm": round(float(self.min_margin_mm), 1) if self.min_margin_mm < 1e8 else None,
            "maxTorqueRatio": round(self.max_torque_ratio, 3),
            "saturatedSteps": self.saturated_steps,
            "saturatedFraction": round(self.saturated_steps / max(self.control_steps, 1), 4),
            "ikFailures": self.ik_failures,
            "controllerSteps": self.control_steps,
            "maxStepLandingErrorM": round(getattr(self, "max_step_error", 0.0), 4),
            "stepTriggers": self.step_trigger_log,
            "stepRecords": self.steps,
            "assistForceN": 0.0,
            "params": p.to_dict(),
        }


# ---------------------------------------------------------------- small math --
def _wrap(a):
    while a > math.pi:
        a -= 2 * math.pi
    while a < -math.pi:
        a += 2 * math.pi
    return a


def _rot_to_quat(R):
    tr = R[0, 0] + R[1, 1] + R[2, 2]
    if tr > 0:
        s = math.sqrt(tr + 1.0) * 2
        w = 0.25 * s
        x = (R[2, 1] - R[1, 2]) / s
        y = (R[0, 2] - R[2, 0]) / s
        z = (R[1, 0] - R[0, 1]) / s
    elif R[0, 0] > R[1, 1] and R[0, 0] > R[2, 2]:
        s = math.sqrt(1.0 + R[0, 0] - R[1, 1] - R[2, 2]) * 2
        w = (R[2, 1] - R[1, 2]) / s
        x = 0.25 * s
        y = (R[0, 1] + R[1, 0]) / s
        z = (R[0, 2] + R[2, 0]) / s
    elif R[1, 1] > R[2, 2]:
        s = math.sqrt(1.0 + R[1, 1] - R[0, 0] - R[2, 2]) * 2
        w = (R[0, 2] - R[2, 0]) / s
        x = (R[0, 1] + R[1, 0]) / s
        y = 0.25 * s
        z = (R[1, 2] + R[2, 1]) / s
    else:
        s = math.sqrt(1.0 + R[2, 2] - R[0, 0] - R[1, 1]) * 2
        w = (R[1, 0] - R[0, 1]) / s
        x = (R[0, 2] + R[2, 0]) / s
        y = (R[1, 2] + R[2, 1]) / s
        z = 0.25 * s
    return np.array([w, x, y, z], dtype=float)


def _rot_zyx(roll, pitch, yaw):
    cr, sr = math.cos(roll), math.sin(roll)
    cp, sp = math.cos(pitch), math.sin(pitch)
    cy, sy = math.cos(yaw), math.sin(yaw)
    return np.array([
        [cy * cp, cy * sp * sr - sy * cr, cy * sp * cr + sy * sr],
        [sy * cp, sy * sp * sr + cy * cr, sy * sp * cr - cy * sr],
        [-sp, cp * sr, cp * cr],
    ], dtype=float)

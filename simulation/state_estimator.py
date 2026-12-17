"""DSH-ZW-DYNAMIC-BALANCE-001 · P1: independent state estimator.

Consumes ONLY synthetic sensor frames (`sensor_model.SyntheticSensors`, marked
SYNTHETIC_SENSOR): noisy/delayed gyro + accelerometer, joint encoders, foot contact/CoP.
It never reads MuJoCo ground truth (no qpos/qvel/contact of the simulator).

Estimates:
  - attitude quaternion (roll/pitch observable; yaw is not observable with IMU only and
    is propagated from gyro — flagged `yaw_observable: false`); gyro bias estimate;
  - body-frame gravity direction;
  - CoM position & velocity (kinematic estimate anchored on the stance feet, using joint
    encoders + estimated attitude; no external motion capture);
  - foot positions (FK + pelvis estimate), support polygon (from contact sensor points),
    CoP (force-weighted contact centroid), support mode (double / left / right / none);
  - capture point (LIPM): xi = com + com_vel / omega0, omega0 = sqrt(g / z_com);
  - anomaly detection and safe degradation:
      * non-finite sample            -> dropped, degraded
      * |accel| inconsistent with g  -> accel correction disabled after persistence
      * gyro out of range            -> sample rejected
      * accel innovation huge        -> accel ignored for that sample
      * stale (no samples)           -> quality 'hold'
    quality: 'full' -> 'degraded' (gyro-only attitude, no accel) -> 'hold' (no fresh data).
    Control mode: 'full' | 'degraded' | 'hold' (controller uses it to skip stepping / fall
    back to joint PD).

Attitude filter: Mahony-style complementary filter on SO(3) (quaternion, gyro
propagation + accelerometer gravity correction + gyro bias integral).
"""
from __future__ import annotations

import math
from dataclasses import dataclass, asdict

import numpy as np

GRAVITY = 9.81
UP_WORLD = np.array([0.0, 0.0, 1.0], dtype=float)


# ---------------------------------------------------------------- quaternions --
def q_mul(a, b):
    w1, x1, y1, z1 = a
    w2, x2, y2, z2 = b
    return np.array([
        w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2,
        w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
        w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2,
        w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2,
    ], dtype=float)


def q_norm(q):
    n = float(np.linalg.norm(q))
    return q / n if n > 1e-12 else np.array([1.0, 0.0, 0.0, 0.0])


def q_conj(q):
    return np.array([q[0], -q[1], -q[2], -q[3]], dtype=float)


def q_to_rot(q):
    w, x, y, z = q
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
        [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
        [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
    ], dtype=float)


def q_to_euler(q):
    w, x, y, z = q
    roll = math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y))
    pitch = math.asin(max(-1.0, min(1.0, 2 * (w * y - z * x))))
    yaw = math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))
    return roll, pitch, yaw


def q_from_euler(roll, pitch, yaw):
    cr, sr = math.cos(roll / 2), math.sin(roll / 2)
    cp, sp = math.cos(pitch / 2), math.sin(pitch / 2)
    cy, sy = math.cos(yaw / 2), math.sin(yaw / 2)
    return np.array([
        cr * cp * cy + sr * sp * sy,
        sr * cp * cy - cr * sp * sy,
        cr * sp * cy + sr * cp * sy,
        cr * cp * sy - sr * sp * cy,
    ], dtype=float)


# ---------------------------------------------------------------- config ------
@dataclass
class EstimatorConfig:
    # Mahony complementary filter
    kp: float = 1.0                  # accel correction gain (1/s) -> attitude time constant ~1 s
    ki: float = 0.08                 # gyro bias integral gain
    init_from_accel: bool = False    # start from the given initial attitude (known initial pose)
    accel_norm_tol: float = 2.2      # | |a| - g | threshold for an accel anomaly (m/s^2)
    innovation_max_rad: float = 0.35 # accel-vs-gyro attitude error above this -> accel sample unused
    accel_anomaly_persist_s: float = 0.15   # sustained bad accel before degraded
    accel_recover_s: float = 0.5     # sustained good accel before resuming correction
    gyro_max_rad_s: float = 12.0     # gyro sample above this is rejected (H1 rates are < ~6 rad/s)
    gyro_anomaly_persist_s: float = 0.1
    contact_loss_persist_s: float = 0.15   # both feet off the ground this long -> contact sensor anomaly
    stale_s: float = 0.25            # no fresh sample for this long -> quality 'hold'
    com_vel_alpha: float = 0.93      # low-pass for CoM velocity FD (noisy position -> filtered velocity)
    omega_g: float = 9.81

    def to_dict(self) -> dict:
        return asdict(self)


class StateEstimator:
    """Independent estimator: synthetic sensors in, state estimate out."""

    def __init__(self, model, config: EstimatorConfig | None = None, init_pelvis_pos=(0.0, 0.0, 0.99), init_quat=(1.0, 0.0, 0.0, 0.0), init_q=None):
        import mujoco

        self.m = mujoco
        self.model = model
        self.cfg = config or EstimatorConfig()
        self.qadr = model.jnt_qposadr[model.jnt_type == mujoco.mjtJoint.mjJNT_HINGE]
        self.pelvis_id = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_BODY, "pelvis")
        self.ankle_ids = {
            "left": mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_BODY, "left_ankle_link"),
            "right": mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_BODY, "right_ankle_link"),
        }
        self.ek = mujoco.MjData(model)  # scratch for FK / CoM kinematics (no GT copied in)
        self.reset(init_pelvis_pos, init_quat, init_q)

    # ------------------------------------------------------------------ reset
    def reset(self, init_pelvis_pos=(0.0, 0.0, 0.99), init_quat=(1.0, 0.0, 0.0, 0.0), init_q=None) -> None:
        self.q_est = q_norm(np.array(init_quat, dtype=float))
        self.gyro_bias = np.zeros(3)
        self.last_t: float | None = None
        self.last_sample_t: float | None = None
        self.first_sample = True
        self.samples = 0
        self.pelvis_pos = np.array(init_pelvis_pos, dtype=float)
        self.prev_contact = {"left": True, "right": True}
        # Stance anchors from the known initial pose (calibration at start, like placing the
        # robot on the floor): foot world = init pelvis + R_init * r_foot(init_q).
        R0 = q_to_rot(self.q_est)
        if init_q is not None:
            r_foot0, r_com0 = self._fk(np.array(init_q, dtype=float))
            self.foot_world = {s: self.pelvis_pos + R0 @ r_foot0[s] for s in ("left", "right")}
            self.com = self.pelvis_pos + R0 @ r_com0
        else:
            self.foot_world = None
            self.com = self.pelvis_pos.copy()
        self._init_q = init_q
        self._pending_foot_init = False
        self.com_vel = np.zeros(3)
        self.prev_com = None
        self.gyro_est = np.zeros(3)
        self.gravity_body = np.array([0.0, 0.0, -GRAVITY])
        # anomaly state
        self.accel_trusted = True
        self.accel_bad_since: float | None = None
        self.accel_good_since: float | None = None
        self.accel_bad_reason = ""
        self.gyro_bad_since: float | None = None
        self.gyro_good_since: float | None = None
        self.gyro_degraded = False
        self.contact_lost_since: float | None = None
        self.contact_anomaly = False
        self.degraded = False
        self.quality = "full"
        self.flags: list[str] = []
        self.events: list[dict] = []
        self.contact_mode = "double"
        self.support_polygon = None
        self.cop = None
        self.in_support = True
        self.capture_point = None
        self.footprints = None
        self.last_frame_t = None
        self.last_contacts = None
        self._last_q = None
        self._last_qd = None

    # -------------------------------------------------------------- helpers ---
    def _event(self, t, code, detail=""):
        ev = {"t": round(float(t), 3), "code": code, "detail": detail}
        if not self.events or self.events[-1]["code"] != code or abs(self.events[-1]["t"] - t) > 0.3:
            self.events.append(ev)
            if len(self.events) > 60:
                self.events = self.events[-60:]
        if code not in self.flags:
            self.flags.append(code)

    def _fk(self, q_enc):
        """Kinematics in the pelvis frame: foot positions, CoM (relative to pelvis)."""
        ek = self.ek
        ek.qpos[:] = 0.0
        ek.qpos[3:7] = [1.0, 0.0, 0.0, 0.0]
        ek.qpos[self.qadr] = q_enc
        ek.qvel[:] = 0.0
        self.m.mj_forward(self.model, ek)
        r_foot = {s: np.array(ek.xpos[self.ankle_ids[s]], dtype=float) for s in ("left", "right")}
        r_com = np.array(ek.subtree_com[self.pelvis_id], dtype=float)
        return r_foot, r_com

    # ---------------------------------------------------------------- ingest --
    def ingest(self, frame: dict, t_now: float | None = None) -> None:
        """Process one SYNTHETIC_SENSOR frame (IMU + encoders + contact/CoP)."""
        t = float(frame.get("t", 0.0))
        if t_now is None:
            t_now = t
        self.last_sample_t = t
        self.last_frame_t = frame
        gyro = np.array(frame.get("gyro", [0.0, 0.0, 0.0]), dtype=float)
        accel = np.array(frame.get("accel", [0.0, 0.0, 0.0]), dtype=float)
        q_enc = np.array(frame.get("q", self._last_q if self._last_q is not None else np.zeros(19)), dtype=float)
        qd_enc = np.array(frame.get("qd", self._last_qd if self._last_qd is not None else np.zeros(19)), dtype=float)
        self._last_q = q_enc
        self._last_qd = qd_enc
        contacts = frame.get("contacts") or {}
        self.last_contacts = contacts
        self.samples += 1

        # ---------------- IMU sanity / anomaly detection ----------------
        cfg = self.cfg
        finite = bool(np.all(np.isfinite(gyro)) and np.all(np.isfinite(accel)))
        gyro_norm = float(np.linalg.norm(gyro)) if np.all(np.isfinite(gyro)) else float("inf")
        gyro_bad = (not finite) or gyro_norm > cfg.gyro_max_rad_s
        accel_norm = float(np.linalg.norm(accel)) if np.all(np.isfinite(accel)) else float("inf")
        accel_norm_bad = (not finite) or abs(accel_norm - GRAVITY) > cfg.accel_norm_tol
        if not finite:
            self._event(t, "non_finite", "IMU sample contains NaN/Inf")
        if gyro_bad and finite:
            self._event(t, "gyro_range", f"|gyro|={gyro_norm:.1f} rad/s > {cfg.gyro_max_rad_s}")
        # gyro trust state machine (sustained out-of-range samples -> degraded)
        if gyro_bad:
            if self.gyro_bad_since is None:
                self.gyro_bad_since = t
            self.gyro_good_since = None
            if (not self.gyro_degraded) and (t - self.gyro_bad_since) >= cfg.gyro_anomaly_persist_s:
                self.gyro_degraded = True
                self._event(t, "gyro_anomaly", f"gyro out of range for {cfg.gyro_anomaly_persist_s}s")
        else:
            self.gyro_bad_since = None
            if self.gyro_good_since is None:
                self.gyro_good_since = t
            if self.gyro_degraded and (t - self.gyro_good_since) >= cfg.accel_recover_s:
                self.gyro_degraded = False
                self._event(t, "gyro_recovered", "gyro sane again")

        # ---------------- attitude filter (Mahony) ----------------
        if self.last_t is None:
            dt = 0.0
        else:
            dt = max(0.0, min(0.05, t - self.last_t))
        self.last_t = t
        g = gyro if (finite and not gyro_bad) else np.zeros(3)
        if self.first_sample and cfg.init_from_accel and finite and not accel_norm_bad:
            a = accel / max(accel_norm, 1e-9)
            pitch = math.asin(max(-1.0, min(1.0, -a[0])))
            roll = math.atan2(a[1], a[2])
            self.q_est = q_from_euler(roll, pitch, 0.0)
        self.first_sample = False
        # propagate with gyro + bias estimate
        if dt > 0:
            omega = g + self.gyro_bias
            dq = q_mul(self.q_est, np.array([1.0, 0.5 * omega[0] * dt, 0.5 * omega[1] * dt, 0.5 * omega[2] * dt]))
            self.q_est = q_norm(dq)
        # accelerometer usability: norm plausible + innovation vs gyro-propagated attitude
        accel_usable = finite and (not accel_norm_bad) and (not gyro_bad)
        ang = None
        err = np.zeros(3)
        if accel_usable:
            an = accel / max(accel_norm, 1e-9)
            R = q_to_rot(self.q_est)
            v = R.T @ UP_WORLD
            ang = math.acos(float(np.clip(np.dot(an, v), -1.0, 1.0)))
            err = np.cross(an, v)
            if ang > cfg.innovation_max_rad:
                accel_usable = False
                self._event(t, "innovation", f"accel-vs-gyro angle {math.degrees(ang):.1f} deg > {math.degrees(cfg.innovation_max_rad):.0f} deg")
        # accel trust state machine: sustained bad accel -> degraded (gyro-only)
        if not accel_usable:
            if self.accel_bad_since is None:
                self.accel_bad_since = t
                self.accel_bad_reason = "nan" if not finite else ("norm" if accel_norm_bad else "innovation")
            self.accel_good_since = None
            if self.accel_trusted and (t - self.accel_bad_since) >= cfg.accel_anomaly_persist_s:
                self.accel_trusted = False
                self._event(t, "accel_anomaly", f"accelerometer unusable ({self.accel_bad_reason}) for {cfg.accel_anomaly_persist_s}s")
        else:
            self.accel_bad_since = None
            if self.accel_good_since is None:
                self.accel_good_since = t
            if (not self.accel_trusted) and (t - self.accel_good_since) >= cfg.accel_recover_s:
                self.accel_trusted = True
                self._event(t, "accel_recovered", "accelerometer sane again; correction resumed")
        # apply correction only when the accel is trusted and this sample is usable
        if accel_usable and self.accel_trusted and dt > 0:
            corr = cfg.kp * err
            dq = q_mul(self.q_est, np.array([1.0, 0.5 * corr[0] * dt, 0.5 * corr[1] * dt, 0.5 * corr[2] * dt]))
            self.q_est = q_norm(dq)
            self.gyro_bias += cfg.ki * err * dt
        if not np.all(np.isfinite(self.q_est)):
            self.q_est = np.array([1.0, 0.0, 0.0, 0.0])
        self.gyro_est = g
        R_est = q_to_rot(self.q_est)
        roll, pitch, yaw = q_to_euler(self.q_est)
        self.gravity_body = R_est.T @ (np.array([0.0, 0.0, -GRAVITY]))

        # ---------------- kinematic CoM / feet / support ----------------
        r_foot, r_com = self._fk(q_enc)
        in_contact = {"left": bool(contacts.get("left", False)), "right": bool(contacts.get("right", False))}
        if self.foot_world is None:
            # initialise the stance anchors from the given initial pose (no GT read)
            self.foot_world = {s: self.pelvis_pos + R_est @ r_foot[s] for s in ("left", "right")}
        # pelvis position from anchored stance feet
        anchored = [s for s in ("left", "right") if in_contact[s] and self.prev_contact.get(s, False)]
        used = anchored if anchored else [s for s in ("left", "right") if in_contact[s]]
        if used:
            self.pelvis_pos = np.mean([self.foot_world[s] - R_est @ r_foot[s] for s in used], axis=0)
        # update foot world positions (stance feet anchored; swing feet from FK)
        new_foot_world = {}
        for s in ("left", "right"):
            if in_contact[s] and self.prev_contact.get(s, False) and self.foot_world is not None:
                new_foot_world[s] = self.foot_world[s]
            else:
                new_foot_world[s] = self.pelvis_pos + R_est @ r_foot[s]
        self.foot_world = new_foot_world
        self.prev_contact = in_contact
        # footprint of each foot in the ankle frame, captured from the first flat-contact frame
        per = contacts.get("perSide") or {}
        if self.footprints is None and per.get("left", {}).get("points") and per.get("right", {}).get("points"):
            fp = {}
            for s in ("left", "right"):
                pts = np.array(per[s]["points"], dtype=float)
                fw = self.foot_world[s]
                fp[s] = {
                    "dx_min": round(float(pts[:, 0].min() - fw[0]), 4), "dx_max": round(float(pts[:, 0].max() - fw[0]), 4),
                    "dy_min": round(float(pts[:, 1].min() - fw[1]), 4), "dy_max": round(float(pts[:, 1].max() - fw[1]), 4),
                }
            self.footprints = fp
        com_world = self.pelvis_pos + R_est @ r_com
        if self.prev_com is not None and dt > 0:
            raw_v = (com_world - self.prev_com) / dt
            raw_v = np.clip(raw_v, -3.0, 3.0)
            a = self.cfg.com_vel_alpha
            self.com_vel = a * self.com_vel + (1 - a) * raw_v
        elif self.prev_com is None:
            self.com_vel = np.zeros(3)
        self.prev_com = com_world.copy()
        self.com = com_world

        # support polygon & CoP from synthetic contact sensor
        pts = contacts.get("points") or []
        if pts:
            p = np.array(pts, dtype=float)
            self.support_polygon = {
                "x_min": round(float(p[:, 0].min()), 4), "x_max": round(float(p[:, 0].max()), 4),
                "y_min": round(float(p[:, 1].min()), 4), "y_max": round(float(p[:, 1].max()), 4),
            }
        else:
            self.support_polygon = None
        cop = contacts.get("cop")
        self.cop = [float(cop[0]), float(cop[1])] if cop else None
        self.contact_mode = "double" if (in_contact["left"] and in_contact["right"]) else ("left" if in_contact["left"] else ("right" if in_contact["right"] else "none"))
        # contact-sensor anomaly: both feet report no contact for a sustained time
        if self.contact_mode == "none":
            if self.contact_lost_since is None:
                self.contact_lost_since = t
            if (not self.contact_anomaly) and (t - self.contact_lost_since) >= self.cfg.contact_loss_persist_s:
                self.contact_anomaly = True
                self._event(t, "contact_loss", f"no foot contact for {self.cfg.contact_loss_persist_s}s")
        else:
            self.contact_lost_since = None
            if self.contact_anomaly and t - (self.contact_lost_since or t) >= 0:
                self.contact_anomaly = False
                self._event(t, "contact_recovered", "foot contact reported again")
        if self.support_polygon is not None:
            sp = self.support_polygon
            self.in_support = bool(sp["x_min"] <= self.com[0] <= sp["x_max"] and sp["y_min"] <= self.com[1] <= sp["y_max"])
        else:
            self.in_support = False
        # capture point (LIPM)
        zc = max(float(self.com[2]), 0.3)
        omega = math.sqrt(GRAVITY / zc)
        self.capture_point = [round(float(self.com[0] + self.com_vel[0] / omega), 4), round(float(self.com[1] + self.com_vel[1] / omega), 4)]

    # -------------------------------------------------------------- snapshot --
    def snapshot(self, t_now: float | None = None) -> dict:
        """Current estimate (called at control rate). Handles staleness & quality."""
        if t_now is None:
            t_now = self.last_sample_t if self.last_sample_t is not None else 0.0
        age = (t_now - self.last_sample_t) if self.last_sample_t is not None else 1e9
        if age > self.cfg.stale_s:
            self.quality = "hold"
            self._event(t_now, "stale", f"no fresh sample for {age:.2f}s")
        elif (not self.accel_trusted) or self.gyro_degraded or self.contact_anomaly:
            self.quality = "degraded"
        else:
            self.quality = "full"
        self.degraded = self.quality != "full"
        control_mode = "hold" if self.quality == "hold" else ("degraded" if self.quality == "degraded" else "full")
        roll, pitch, yaw = q_to_euler(self.q_est)
        return {
            "t": round(float(t_now), 4),
            "attitude": {
                "quat": [round(float(v), 6) for v in self.q_est],
                "roll_deg": round(math.degrees(roll), 3), "pitch_deg": round(math.degrees(pitch), 3), "yaw_deg": round(math.degrees(yaw), 3),
                "yaw_observable": False,
            },
            "gyro_est": [round(float(v), 4) for v in self.gyro_est],
            "gyro_bias_est": [round(float(v), 5) for v in self.gyro_bias],
            "gravity_body": [round(float(v), 4) for v in self.gravity_body],
            "com": [round(float(v), 4) for v in self.com],
            "com_vel": [round(float(v), 4) for v in self.com_vel],
            "pelvis_pos": [round(float(v), 4) for v in self.pelvis_pos],
            "foot_pos": None if self.foot_world is None else {s: [round(float(v), 4) for v in self.foot_world[s]] for s in ("left", "right")},
            "support": {
                "mode": self.contact_mode, "contacts": dict(self.prev_contact),
                "polygon": self.support_polygon, "cop": self.cop, "in_support": self.in_support,
                "footprints": self.footprints,
            },
            "capture_point": self.capture_point,
            "omega0": round(math.sqrt(GRAVITY / max(float(self.com[2]), 0.3)), 4),
            "anomaly": {
                "degraded": self.degraded, "quality": self.quality, "control_mode": control_mode,
                "accel_trusted": self.accel_trusted, "gyro_degraded": self.gyro_degraded,
                "contact_anomaly": self.contact_anomaly, "accel_bad_reason": self.accel_bad_reason or None,
                "flags": list(self.flags), "events": self.events[-20:],
                "samples": self.samples,
            },
            "timing": {
                "last_sample_t": round(float(self.last_sample_t), 4) if self.last_sample_t is not None else None,
                "age_s": round(max(0.0, float(age)), 4),
                "samples": self.samples,
            },
            "source": {"type": "ESTIMATED", "estimator": "mahony-attitude + stance-anchored-kinematic-com", "gt_used": False},
        }

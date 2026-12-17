"""DSH-ZW-DYNAMIC-BALANCE-001 · P1: synthetic sensor model (SYNTHETIC_SENSOR).

Produces IMU-style observations, joint-encoder readings and foot contact/CoP
readings from the MuJoCo ground truth, with configurable:
  - sampling period (default 100 Hz IMU/contact, encoders at the same rate),
  - Gaussian noise and constant bias on gyro / accelerometer,
  - observation latency (delay buffer, measurement timestamps preserved),
  - fault injection (for anomaly-detection / safe-degradation tests).

Everything produced here is labelled `SYNTHETIC_SENSOR`: the readings are derived
from the simulator's ground truth, NOT from real hardware. The estimator
(`state_estimator.py`) only consumes these frames — it never reads MuJoCo state.

Frame contents (one per sampling instant, released after the latency):
  t                  measurement timestamp (sim seconds)
  gyro               body-frame angular velocity (rad/s), noisy + biased
  accel              body-frame specific force (m/s^2), noisy + biased
  q                  joint encoder positions (19, rad), noisy
  qd                 joint encoder velocities (19, rad/s), noisy
  contacts           {left: bool, right: bool, points: [[x,y],...],
                      forces: [fn,...], cop: [x,y]|None, normal_force_sum}
  meta               {synthetic: true, source: 'SYNTHETIC_SENSOR', delayed: bool}

Ground-truth source (FACT, from MuJoCo):
  gyro_body   = qvel[3:6]                           (free-joint rotational dofs are body-local)
  accel_body  = R^T (qacc[0:3] - g)                  (specific force at the pelvis origin)
  R           = quaternion of the pelvis free joint (qpos[3:7])
  contact pts/forces = mj_contactForce on floor contacts of the ankle geoms
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field, asdict
from typing import Any

import numpy as np

GRAVITY = np.array([0.0, 0.0, -9.81], dtype=float)
JOINT_ORDER = [
    "left_hip_yaw", "left_hip_roll", "left_hip_pitch", "left_knee", "left_ankle",
    "right_hip_yaw", "right_hip_roll", "right_hip_pitch", "right_knee", "right_ankle",
    "torso",
    "left_shoulder_pitch", "left_shoulder_roll", "left_shoulder_yaw", "left_elbow",
    "right_shoulder_pitch", "right_shoulder_roll", "right_shoulder_yaw", "right_elbow",
]


def quat_to_rot(q) -> np.ndarray:
    w, x, y, z = q
    return np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
        [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
        [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
    ], dtype=float)


@dataclass
class SensorConfig:
    """Sensor parameters. Defaults = a plausible MEMS IMU + 100 Hz pipeline."""
    period_s: float = 0.01            # 100 Hz sampling for IMU / contact / encoders
    latency_s: float = 0.0            # total observation delay (delay buffer)
    gyro_noise_rad_s: float = 0.006   # per-axis std per sample
    gyro_bias_rad_s: tuple = (0.0, 0.0, 0.0)
    accel_noise_m_s2: float = 0.08    # per-axis std per sample
    accel_bias_m_s2: tuple = (0.0, 0.0, 0.0)
    encoder_noise_rad: float = 0.0015
    encoder_vel_noise_rad_s: float = 0.02
    contact_pos_noise_m: float = 0.002
    contact_force_noise_frac: float = 0.03
    seed: int = 0
    # Optional fault injection: {"type": "...", "tStart": s, "tEnd": s, ...}
    fault: dict | None = None

    def to_dict(self) -> dict:
        return asdict(self)


class SyntheticSensors:
    """Generates noisy, delayed SYNTHETIC_SENSOR frames from MuJoCo ground truth."""

    def __init__(self, model, config: SensorConfig | None = None):
        import mujoco

        self.m = mujoco
        self.model = model
        self.cfg = config or SensorConfig()
        self.rng = np.random.default_rng(self.cfg.seed)
        self.qadr = model.jnt_qposadr[model.jnt_type == mujoco.mjtJoint.mjJNT_HINGE]
        self.pelvis_id = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_BODY, "pelvis")
        self.floor_id = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_GEOM, "floor")
        self.ankle_ids = {
            "left": mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_BODY, "left_ankle_link"),
            "right": mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_BODY, "right_ankle_link"),
        }
        self.ankle_geoms = {
            "left": [g for g in range(model.ngeom) if model.geom_bodyid[g] == self.ankle_ids["left"]],
            "right": [g for g in range(model.ngeom) if model.geom_bodyid[g] == self.ankle_ids["right"]],
        }
        self._buf: list[tuple[float, dict]] = []
        self._next_t = self.cfg.period_s
        self._fault_active: list[str] = []

    # ------------------------------------------------------------------ reset
    def reset(self) -> None:
        self._buf = []
        self._next_t = self.cfg.period_s
        self._fault_active = []

    # --------------------------------------------------------- ground truth ---
    def _get_qd(self, data) -> np.ndarray:
        vadr = self.model.jnt_dofadr[self.model.jnt_type == self.m.mjtJoint.mjJNT_HINGE]
        return np.array(data.qvel[vadr], dtype=float)

    def _contacts(self, data) -> dict:
        """Synthetic foot contact / CoP sensor from MuJoCo floor contacts (per-foot points)."""
        m = self.m
        out = {"left": False, "right": False, "points": [], "forces": [], "cop": None, "normal_force_sum": 0.0}
        per: dict[str, dict] = {"left": {"points": [], "forces": []}, "right": {"points": [], "forces": []}}
        pts = []
        forces = []
        total = 0.0
        for ci in range(int(data.ncon)):
            c = data.contact[ci]
            if c.geom1 != self.floor_id and c.geom2 != self.floor_id:
                continue
            other = c.geom2 if c.geom1 == self.floor_id else c.geom1
            side = "left" if other in self.ankle_geoms["left"] else ("right" if other in self.ankle_geoms["right"] else None)
            if side is None:
                continue
            f = np.zeros(6)
            m.mj_contactForce(self.model, data, ci, f)
            fn = float(f[0])
            out[side] = True
            pts.append([float(c.pos[0]), float(c.pos[1])])
            forces.append(fn)
            per[side]["points"].append([float(c.pos[0]), float(c.pos[1])])
            per[side]["forces"].append(fn)
            total += fn
        out["perSide"] = per
        if pts:
            out["points"] = pts
            out["forces"] = forces
            out["normal_force_sum"] = round(total, 2)
            w = np.array(forces, dtype=float)
            w = np.clip(w, 0.0, None)
            if w.sum() > 1e-6:
                p = np.array(pts, dtype=float)
                out["cop"] = [round(float((p[:, 0] * w).sum() / w.sum()), 4), round(float((p[:, 1] * w).sum() / w.sum()), 4)]
        return out

    # ------------------------------------------------------------ sampling ---
    def read_encoders(self, data) -> tuple[np.ndarray, np.ndarray]:
        """Joint encoders sampled at the control rate (2 ms): q, qd + small noise, no delay.

        (Real joint encoders are fast; the 100 Hz pipeline is for the IMU and the foot
        contact/CoP sensor. Keeping the PD loop on fresh encoders avoids artificial 10 ms
        staleness that would destabilize the stiff joint PD.)
        """
        cfg = self.cfg
        q = np.array(data.qpos[self.qadr], dtype=float) + self.rng.normal(0.0, cfg.encoder_noise_rad, 19)
        qd = self._get_qd(data) + self.rng.normal(0.0, cfg.encoder_vel_noise_rad_s, 19)
        return q, qd

    def _apply_fault(self, t: float, gyro: np.ndarray, accel: np.ndarray) -> tuple[np.ndarray, np.ndarray, dict | None]:
        """Apply the configured fault window (if any) to a raw sample."""
        f = self.cfg.fault
        if not f:
            return gyro, accel, None
        t0 = float(f.get("tStart", 0.0))
        t1 = float(f.get("tEnd", 1e9))
        if not (t0 <= t < t1):
            return gyro, accel, None
        kind = f.get("type", "")
        g = gyro.copy()
        a = accel.copy()
        active = {"type": kind, "t": round(t, 3)}
        if kind == "accel_bias_step":
            a = a + np.array(f.get("delta", [4.0, 0.0, 0.0]), dtype=float)
        elif kind == "accel_spike":
            a = a + np.array(f.get("delta", [30.0, 0.0, 0.0]), dtype=float)
        elif kind == "accel_stuck":
            a = np.array(f.get("value", [0.0, 0.0, 9.81]), dtype=float)
        elif kind == "gyro_spike":
            g = g + np.array(f.get("delta", [0.0, 25.0, 0.0]), dtype=float)
        elif kind == "nan":
            if f.get("channel", "accel") == "accel":
                a = np.array([np.nan, 0.0, 0.0])
            else:
                g = np.array([np.nan, 0.0, 0.0])
        elif kind == "contact_dropout":
            active = {"type": kind, "t": round(t, 3)}
        else:
            active = None
        return g, a, active

    def step(self, data, t: float) -> list[dict]:
        """Advance the sensor pipeline to simulation time t; return released frames.

        Called every control step (2 ms). A frame is sampled every `period_s` and
        released when `t >= t_sample + latency_s`.
        """
        cfg = self.cfg
        if t + 1e-12 >= self._next_t:
            ts = self._next_t
            self._next_t += cfg.period_s
            R = quat_to_rot(data.qpos[3:7])
            gyro_gt = np.array(data.qvel[3:6], dtype=float)
            accel_gt = R.T @ (np.array(data.qacc[0:3], dtype=float) - GRAVITY)
            gyro = gyro_gt + np.array(cfg.gyro_bias_rad_s, dtype=float) + self.rng.normal(0.0, cfg.gyro_noise_rad_s, 3)
            accel = accel_gt + np.array(cfg.accel_bias_m_s2, dtype=float) + self.rng.normal(0.0, cfg.accel_noise_m_s2, 3)
            gyro, accel, fault = self._apply_fault(ts, gyro, accel)
            q = np.array(data.qpos[self.qadr], dtype=float) + self.rng.normal(0.0, cfg.encoder_noise_rad, 19)
            qd = self._get_qd(data) + self.rng.normal(0.0, cfg.encoder_vel_noise_rad_s, 19)
            contacts = self._contacts(data)
            if cfg.fault and cfg.fault.get("type") == "contact_dropout" and cfg.fault.get("tStart", 0) <= ts < cfg.fault.get("tEnd", 1e9):
                contacts = {"left": False, "right": False, "points": [], "forces": [], "cop": None, "normal_force_sum": 0.0}
            # sensor noise on contact points / forces / CoP (per-foot lists merged: left then right)
            per = contacts.get("perSide") or {"left": {"points": [], "forces": []}, "right": {"points": [], "forces": []}}
            nl = len(per["left"]["points"])
            allpts = per["left"]["points"] + per["right"]["points"]
            allforces = per["left"]["forces"] + per["right"]["forces"]
            if allpts:
                pts = np.array(allpts, dtype=float) + self.rng.normal(0.0, cfg.contact_pos_noise_m, (len(allpts), 2))
                forces = np.array(allforces, dtype=float) * (1.0 + self.rng.normal(0.0, cfg.contact_force_noise_frac, len(allforces)))
                forces = np.clip(forces, 0.0, None)
                noisy_pts = [[round(float(x), 4), round(float(y), 4)] for x, y in pts]
                noisy_f = [round(float(fn), 2) for fn in forces]
                contacts["points"] = noisy_pts
                contacts["forces"] = noisy_f
                contacts["perSide"] = {
                    "left": {"points": noisy_pts[:nl], "forces": noisy_f[:nl]},
                    "right": {"points": noisy_pts[nl:], "forces": noisy_f[nl:]},
                }
                w = np.clip(forces, 0.0, None)
                if w.sum() > 1e-6:
                    contacts["cop"] = [round(float((pts[:, 0] * w).sum() / w.sum()), 4), round(float((pts[:, 1] * w).sum() / w.sum()), 4)]
                contacts["normal_force_sum"] = round(float(forces.sum()), 2)
            frame = {
                "t": round(ts, 4),
                "gyro": [round(float(v), 5) for v in gyro],
                "accel": [round(float(v), 4) for v in accel],
                "q": [round(float(v), 5) for v in q],
                "qd": [round(float(v), 4) for v in qd],
                "contacts": contacts,
                "fault": fault,
                "meta": {"synthetic": True, "source": "SYNTHETIC_SENSOR", "delayed": cfg.latency_s > 0},
            }
            self._buf.append((ts, frame))
        released = []
        while self._buf and self._buf[0][0] + cfg.latency_s <= t + 1e-9:
            released.append(self._buf.pop(0)[1])
        return released

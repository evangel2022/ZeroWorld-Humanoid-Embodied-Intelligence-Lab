"""DSH-ZW-REAL-SIMULATION-001 + DSH-ZW-FREE-STANDING-001 · ZeroWorld MuJoCo physics worker.

Long-running child process speaking **newline-delimited JSON (NDJSON)** on
stdin/stdout with the Node bridge (`simulation/worker_bridge.mjs`). Each request
is one JSON object on a line; each response is one JSON object on a line.

Protocol (fixed command set — NO arbitrary command execution; no shell, no
network, no file paths from the caller):
  {"id": 1, "cmd": "ping"}
  {"id": 2, "cmd": "load_model"}                        # loads the fixed H1 MJCF
  {"id": 3, "cmd": "reset", "scenario": "stand"|"drop"|"free-stand",
     "controller": "gantry-pd"|"none"|"balance-pd",
     "seconds": 10, "targetJointsDeg": {name: deg} | null, "speed": 1.0,
     "perturbations": [{"tStart": 2.0, "duration": 0.1, "fx": 100, "fy": 0, "fz": 0}] | null}
  {"id": 4, "cmd": "step", "steps": 10}                  # advance N physics steps, return state
  {"id": 5, "cmd": "cancel"}
  {"id": 6, "cmd": "shutdown"}

The worker does NOT read timers or do real-time sleeping: the bridge drives the
loop with `step`. Everything is deterministic given the same initial state.

Physics: MuJoCo on **CPU** (mj_step). This is NOT GPU rendering — the 3D WebGL
view in the browser is a separate presentation layer that receives the joint /
root state from this worker.

Scenarios:
  stand      : H1 at the previous milestone's stance pose; a documented external
               support (virtual gantry spring-damper on the pelvis) + joint PD +
               gravity compensation keeps the robot upright. ASSISTED — kept for
               backward compatibility only.
  drop       : NO external support and no controller — the robot falls under
               gravity and contacts the floor (real rigid-body + contact).
  free-stand : DSH-ZW-FREE-STANDING-001. NO external support, NO gantry, NO
               equality constraints (xfrc_applied = 0 except explicit test
               perturbations). The `balance-pd` controller
               (simulation/balance_controller.py: joint PD + gravity compensation +
               ankle CoM/CoP feedback + limits + instability detection) keeps the
               H1 standing on its own feet. Optional `perturbations` are external
               pushes (documented disturbance input), not support.
"""
from __future__ import annotations

import json
import math
import sys
import traceback
from pathlib import Path

import mujoco
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
MODEL_PATH = ROOT / "simulation" / "models" / "h1_stand.xml"

# DSH-ZW-FREE-STANDING-001 · free-standing balance controller (no external assist).
sys.path.insert(0, str(Path(__file__).resolve().parent))
from balance_controller import BalanceController, BalanceParams  # noqa: E402

# DSH-ZW-DYNAMIC-BALANCE-001 · synthetic sensors + independent estimator + dynamic balance
from sensor_model import SensorConfig, SyntheticSensors  # noqa: E402
from state_estimator import StateEstimator, EstimatorConfig  # noqa: E402
from dynamic_balance_controller import DynamicBalanceController, DynBalanceParams  # noqa: E402
from h1_stance import (  # noqa: E402
    EQUILIBRIUM_Q, EQUILIBRIUM_PELVIS, EQUILIBRIUM_QUAT,
)

JOINT_ORDER = [
    "left_hip_yaw", "left_hip_roll", "left_hip_pitch", "left_knee", "left_ankle",
    "right_hip_yaw", "right_hip_roll", "right_hip_pitch", "right_knee", "right_ankle",
    "torso",
    "left_shoulder_pitch", "left_shoulder_roll", "left_shoulder_yaw", "left_elbow",
    "right_shoulder_pitch", "right_shoulder_roll", "right_shoulder_yaw", "right_elbow",
]

# Timestep & control constants (documented in MODEL-PARAMETERS.md).
PHYSICS_DT = 0.002          # s — explicit in models/h1_stand.xml
REPORT_EVERY_N_STEPS = 1    # state returned per `step` call

# "Stand" stance pose: the upstream `home` keyframe is a visualization pose whose
# CoM sits ~64 mm behind the support centre (it tips backwards). A small search
# over the leg joint offsets found a statically balanced stance (CoM over the
# support centre, 8 foot contacts): hip_pitch -0.2 rad, knee 0.6 rad, ankle -0.45 rad
# (deltas +0.2 / -0.2 / -0.05 from the home keyframe, both legs). This is a
# lab-derived stance pose (documented in MODEL-PARAMETERS.md) — NOT a vendor value.
STAND_POSE_DELTAS = {2: 0.2, 3: -0.2, 4: -0.05, 7: 0.2, 8: -0.2, 9: -0.05}  # indices into JOINT_ORDER
STAND_PELVIS_Z = 0.996      # pelvis height of the stance pose resting on the floor
GANTRY_KZ = 5000.0          # N/m — soft virtual gantry (only stabilises; feet carry ~96% weight)
GANTRY_KXY = 3000.0
GANTRY_KROT = 800.0

# DSH-ZW-FREE-STANDING-001 · FREE STANDING (no gantry, no external assist)
# Flat-foot stance: hip_pitch -0.2 rad, knee 0.6 rad, ankle -0.4 rad (the upstream home
# ankle value), both legs. With ankle -0.4 rad the whole sole (heel + mid + toe capsules)
# touches the floor flat; the CoM then sits ~3.6 mm inside a 0.175 m x 0.4 m support
# polygon. The previous `stand` stance used ankle -0.45 rad (a rocker contact) and relied
# on the virtual gantry. Lab-derived (ESTIMATE) — not a vendor value. See MODEL-AUDIT.md.
FREE_STAND_POSE_DELTAS = {2: 0.2, 3: -0.2, 7: 0.2, 8: -0.2}  # hip_pitch -0.2, knee 0.6, ankle -0.4 (home)
FREE_STAND_PELVIS_Z = 0.99   # pelvis height of the flat-foot stance resting on the floor
FREE_STAND_CONTROLLER = "balance-pd"


class WorkerState:
    def __init__(self) -> None:
        self.model: mujoco.MjModel | None = None
        self.data: mujoco.MjData | None = None
        self.loaded_path: str | None = None
        self.scenario: str | None = None
        self.controller: str = "none"
        self.seconds = 0.0
        self.target_steps = 0
        self.steps = 0
        self.run_id = 0
        self.finished = False
        self.cancelled = False
        self.speed = 1.0
        self.qadr = None
        self.vadr = None
        self.pelvis_id = -1
        self.floor_id = -1
        self.target: np.ndarray | None = None
        self.stand_target = np.zeros(19)
        self.contact_force_max = 0.0
        self.assist_force_max = 0.0
        self.last_assist = [0.0, 0.0, 0.0]
        self.last_contact = {"ncon": 0, "floor_contacts": 0, "floor_normal_force_sum": 0.0}
        self.initial_pelvis: list[float] = [0.0, 0.0, 0.0]
        self.min_pelvis_z = 10.0
        self.max_pelvis_z = -10.0
        self.started_at = None
        # DSH-ZW-FREE-STANDING-001
        self.free_ctrl = None
        self.last_obs: dict | None = None
        self.perturbations: list[dict] = []
        self.perturbation_active = False
        self.perturbation_force = [0.0, 0.0, 0.0]
        self.perturbation_applied_s = 0.0
        self.perturbation_count = 0
        self.last_perturbation: dict | None = None
        # DSH-ZW-DYNAMIC-BALANCE-001
        self.dyn_ctrl = None
        self.dyn_est = None
        self.dyn_sensors = None
        self.dyn_last: dict | None = None
        self.dyn_sensor_cfg: dict | None = None

    # --- helpers ------------------------------------------------------------
    def _ensure_model(self) -> None:
        if self.model is None:
            self.model = mujoco.MjModel.from_xml_path(str(MODEL_PATH))
            self.data = mujoco.MjData(self.model)
            self.qadr = self.model.jnt_qposadr[self.model.jnt_type == mujoco.mjtJoint.mjJNT_HINGE]
            self.vadr = self.model.jnt_dofadr[self.model.jnt_type == mujoco.mjtJoint.mjJNT_HINGE]
            self.pelvis_id = mujoco.mj_name2id(self.model, mujoco.mjtObj.mjOBJ_BODY, "pelvis")
            self.floor_id = mujoco.mj_name2id(self.model, mujoco.mjtObj.mjOBJ_GEOM, "floor")
            self.loaded_path = str(MODEL_PATH)

    def model_info(self) -> dict:
        m = self.model
        names = [mujoco.mj_id2name(m, mujoco.mjtObj.mjOBJ_JOINT, i) for i in range(m.njnt)]
        hinges = [(i, names[i]) for i in range(m.njnt) if m.jnt_type[i] == mujoco.mjtJoint.mjJNT_HINGE]
        hinges.sort(key=lambda t: int(m.jnt_qposadr[t[0]]))
        return {
            "path": "simulation/models/h1_stand.xml",
            "version": mujoco.__version__,
            "nq": int(m.nq), "nv": int(m.nv), "nu": int(m.nu),
            "nbody": int(m.nbody), "ngeom": int(m.ngeom), "njnt": int(m.njnt),
            "timestep": float(m.opt.timestep),
            "gravity": [float(v) for v in m.opt.gravity],
            "totalMassKg": round(float(np.sum(m.body_mass)), 3),
            "jointOrder": [n for _, n in hinges],
            "actuatorOrder": [mujoco.mj_id2name(m, mujoco.mjtObj.mjOBJ_ACTUATOR, i) for i in range(m.nu)],
            "actuatorCtrlRanges": [
                [float(m.actuator_ctrlrange[i][0]), float(m.actuator_ctrlrange[i][1])] for i in range(m.nu)
            ],
            "homePoseQpos": [float(v) for v in m.key_qpos[0]] if m.nkey > 0 else None,
        }

    def contact_info(self) -> dict:
        d = self.data
        m = self.model
        n = int(d.ncon)
        floor_contacts = 0
        force_sum = 0.0
        max_force = 0.0
        for ci in range(n):
            c = d.contact[ci]
            if c.geom1 == self.floor_id or c.geom2 == self.floor_id:
                floor_contacts += 1
                f = np.zeros(6)
                mujoco.mj_contactForce(m, d, ci, f)
                fn = float(f[0])
                force_sum += fn
                max_force = max(max_force, fn)
        return {"ncon": n, "floor_contacts": floor_contacts, "floor_normal_force_sum": round(force_sum, 2), "max_normal_force": round(max_force, 2)}

    def euler_deg(self) -> list[float]:
        w, x, y, z = self.data.qpos[3:7]
        roll = math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y))
        pitch = math.asin(max(-1.0, min(1.0, 2 * (w * y - z * x))))
        yaw = math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))
        return [round(math.degrees(roll), 2), round(math.degrees(pitch), 2), round(math.degrees(yaw), 2)]

    # --- DSH-ZW-DYNAMIC-BALANCE-001 helpers ---------------------------------
    @staticmethod
    def _dyn_sensor_config(cmd: dict) -> tuple[SensorConfig, dict]:
        """Sanitised sensor options from the reset command -> SensorConfig + echo dict."""
        s = cmd.get("sensor") if isinstance(cmd.get("sensor"), dict) else {}
        def num(v, lo, hi, default):
            try:
                f = float(v)
            except (TypeError, ValueError):
                return default
            if not math.isfinite(f):
                return default
            return max(lo, min(hi, f))
        noise = num(s.get("noiseScale"), 0.0, 6.0, 1.0)
        lat_ms = num(s.get("latencyMs"), 0.0, 250.0, 20.0)
        try:
            seed = int(s.get("seed", 0))
        except (TypeError, ValueError):
            seed = 0
        seed = max(0, min(1_000_000, seed))
        fault = None
        f = s.get("fault")
        if isinstance(f, dict):
            ftype = f.get("type")
            if ftype in ("accel_bias_step", "accel_spike", "gyro_spike", "nan", "contact_dropout"):
                fault = {"type": ftype}
                try:
                    fault["tStart"] = max(0.0, min(115.0, float(f.get("tStart", 3.0))))
                    fault["tEnd"] = max(fault["tStart"] + 0.05, min(119.0, float(f.get("tEnd", fault["tStart"] + 2.0))))
                except (TypeError, ValueError):
                    fault["tStart"], fault["tEnd"] = 3.0, 5.0
                if ftype == "accel_bias_step":
                    fault["delta"] = [4.0, 0.0, 0.0]
                elif ftype in ("accel_spike", "gyro_spike"):
                    fault["delta"] = [0.0, 30.0, 0.0] if ftype == "gyro_spike" else [30.0, 0.0, 0.0]
                elif ftype == "nan":
                    fault["channel"] = "accel"
        cfg = SensorConfig(
            latency_s=lat_ms / 1000.0,
            gyro_noise_rad_s=0.006 * noise,
            accel_noise_m_s2=0.08 * noise,
            encoder_noise_rad=0.0015 * noise,
            encoder_vel_noise_rad_s=0.02 * noise,
            contact_pos_noise_m=0.002 * noise,
            contact_force_noise_frac=0.03 * noise,
            seed=seed,
            fault=fault,
        )
        echo = {"noiseScale": noise, "latencyMs": lat_ms, "seed": seed, "fault": fault, "source": "SYNTHETIC_SENSOR", "imuPeriodS": cfg.period_s, "encoderRateHz": 500}
        return cfg, echo

    def _dyn_wire(self) -> dict | None:
        """Compact wire payload: synthetic sensor frame + estimate + controller state."""
        if self.dyn_last is None:
            return None
        est = self.dyn_last.get("estimate")
        ctrl = self.dyn_last.get("controller")
        fr = self.dyn_last.get("frame")
        out = {"source": {"groundTruth": "GT", "sensor": "SYNTHETIC_SENSOR", "estimate": "ESTIMATED", "controller": "CONTROLLER_INTERNAL", "result": "GT"},
               "sensor": None if fr is None else {
                   "t": fr.get("t"), "gyro": fr.get("gyro"), "accel": fr.get("accel"),
                   "contacts": {k: bool((fr.get("contacts") or {}).get(k, False)) for k in ("left", "right")},
                   "cop": (fr.get("contacts") or {}).get("cop"),
                   "normalForceN": (fr.get("contacts") or {}).get("normal_force_sum"),
                   "delayed": bool((fr.get("meta") or {}).get("delayed", False)),
                   "fault": fr.get("fault"), "source": "SYNTHETIC_SENSOR",
               },
               "estimate": None if est is None else {
                   "t": est.get("t"),
                   "attitude": est.get("attitude"), "gyroBiasEst": est.get("gyro_bias_est"),
                   "com": est.get("com"), "comVel": est.get("com_vel"), "pelvisPos": est.get("pelvis_pos"),
                   "footPos": est.get("foot_pos"), "capturePoint": est.get("capture_point"), "omega0": est.get("omega0"),
                   "support": est.get("support"),
                   "anomaly": {k: est.get("anomaly", {}).get(k) for k in ("degraded", "quality", "control_mode", "accel_trusted", "flags", "accel_bad_reason", "samples")},
                   "timing": est.get("timing"), "source": est.get("source"),
               },
               "controller": ctrl,
               "steps": (self.dyn_ctrl.steps if self.dyn_ctrl is not None else []),
               "stepTriggers": (self.dyn_ctrl.step_trigger_log if self.dyn_ctrl is not None else [])}
        return out

    def apply_control(self) -> None:
        m = self.model
        d = self.data
        q = d.qpos[self.qadr]
        qd = d.qvel[self.vadr]
        bias = d.qfrc_bias[self.vadr]
        if self.controller == "dynamic-balance":
            # DYNAMIC BALANCE (DSH-ZW-DYNAMIC-BALANCE-001): synthetic sensors -> independent
            # estimator -> controller (uses ONLY the encoder reading + the estimate). No GT.
            enc_q, enc_qd = self.dyn_sensors.read_encoders(d)
            frames = self.dyn_sensors.step(d, float(d.time))
            for fr in frames:
                self.dyn_est.ingest(fr, t_now=float(d.time))
            snap = self.dyn_est.snapshot(float(d.time))
            tau, cstate = self.dyn_ctrl.compute({"q": enc_q, "qd": enc_qd}, snap, float(d.time))
            d.ctrl[:] = tau
            d.xfrc_applied[self.pelvis_id, 0:6] = 0.0
            self.last_assist = [0.0, 0.0, 0.0]
            self._apply_perturbation()
            prev_frame = (self.dyn_last or {}).get("frame")
            self.dyn_last = {"frame": frames[-1] if frames else prev_frame, "estimate": snap, "controller": cstate}
        elif self.controller == "balance-pd":
            # FREE STANDING: no gantry, no external assist. Only the joint torques from the
            # balance controller + (optional) explicit disturbance forces (test input).
            tau = self.free_ctrl.compute(d)
            d.ctrl[:] = tau
            d.xfrc_applied[self.pelvis_id, 0:6] = 0.0
            self.last_assist = [0.0, 0.0, 0.0]
            self._apply_perturbation()
        elif self.controller == "gantry-pd":
            # Joint-space PD around the target + exact gravity/Coriolis compensation.
            d.ctrl[:] = 600.0 * (self.target - q) - 40.0 * qd + bias
            # External support (virtual gantry) on the pelvis: spring-damper holding the
            # pelvis at the standing height/orientation. Documented assist (see MODEL-PARAMETERS.md).
            x = d.qpos[0:3]
            v = d.qvel[0:3]
            qw = d.qpos[3:7]
            w = d.qvel[3:6]
            r, p, yaw = self._euler_rad(qw)
            kx, ky, kz = GANTRY_KXY, GANTRY_KXY, GANTRY_KZ
            cxy, cz = 200.0, 2000.0
            krot, crot = GANTRY_KROT, 60.0
            F = np.array([
                kx * (self.gantry_xy[0] - x[0]) - cxy * v[0],
                ky * (self.gantry_xy[1] - x[1]) - cxy * v[1],
                kz * (self.gantry_z - x[2]) - cz * v[2],
            ])
            T = np.array([-krot * r - crot * w[0], -krot * p - crot * w[1], 0.0])
            d.xfrc_applied[self.pelvis_id, 0:3] = F
            d.xfrc_applied[self.pelvis_id, 3:6] = T
            self.last_assist = [round(float(F[0]), 2), round(float(F[1]), 2), round(float(F[2]), 2)]
            self.assist_force_max = max(self.assist_force_max, float(np.linalg.norm(F)))
        else:
            # No controller: zero torques, no external force (free fall + contact only).
            d.ctrl[:] = 0.0
            d.xfrc_applied[self.pelvis_id, 0:6] = 0.0
            self.last_assist = [0.0, 0.0, 0.0]

    @staticmethod
    def _sanitize_perturbations(raw) -> list[dict]:
        """Validate/normalise a disturbance list: [{tStart, duration, fx, fy, fz}] (max 20)."""
        out: list[dict] = []
        if not isinstance(raw, list):
            return out
        for item in raw[:20]:
            if not isinstance(item, dict):
                continue
            try:
                t0 = float(item.get("tStart", 0.0))
                dur = float(item.get("duration", 0.1))
                fx = float(item.get("fx", 0.0))
                fy = float(item.get("fy", 0.0))
                fz = float(item.get("fz", 0.0))
            except (TypeError, ValueError):
                continue
            if not all(math.isfinite(v) for v in (t0, dur, fx, fy, fz)):
                continue
            t0 = max(0.0, min(120.0, t0))
            dur = max(0.01, min(5.0, dur))
            mag = math.sqrt(fx * fx + fy * fy + fz * fz)
            if mag > 2000.0:
                s = 2000.0 / mag
                fx, fy, fz = fx * s, fy * s, fz * s
            out.append({"tStart": round(t0, 4), "duration": round(dur, 4), "fx": round(fx, 2), "fy": round(fy, 2), "fz": round(fz, 2)})
        return out

    def _apply_perturbation(self) -> None:
        """Apply the scheduled external disturbance force(s) on the pelvis for the current time.

        A perturbation is an external push (test input) — NOT a support. It is applied via
        `xfrc_applied` on the pelvis and is reported in the state (`perturbation`).
        """
        d = self.data
        t = float(d.time)
        fx = fy = fz = 0.0
        active = None
        for p in self.perturbations:
            if p["tStart"] <= t < p["tStart"] + p["duration"]:
                fx += p["fx"]
                fy += p["fy"]
                fz += p["fz"]
                active = p
        if active is not None:
            self.perturbation_active = True
            self.perturbation_force = [round(fx, 2), round(fy, 2), round(fz, 2)]
            self.last_perturbation = active
            d.xfrc_applied[self.pelvis_id, 0:3] = [fx, fy, fz]
        else:
            if self.perturbation_active:
                # just ended
                self.last_perturbation = None
            self.perturbation_active = False
            self.perturbation_force = [0.0, 0.0, 0.0]
            d.xfrc_applied[self.pelvis_id, 0:3] = [0.0, 0.0, 0.0]

    @staticmethod
    def _euler_rad(q):
        w, x, y, z = q
        roll = math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y))
        pitch = math.asin(max(-1.0, min(1.0, 2 * (w * y - z * x))))
        yaw = math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))
        return roll, pitch, yaw

    def snapshot(self) -> dict:
        m = self.model
        d = self.data
        ci = self.contact_info()
        self.last_contact = ci
        q = d.qpos[self.qadr]
        qd = d.qvel[self.vadr]
        finite = bool(np.all(np.isfinite(d.qpos)) and np.all(np.isfinite(d.qvel)))
        z = float(d.qpos[2])
        self.min_pelvis_z = min(self.min_pelvis_z, z)
        self.max_pelvis_z = max(self.max_pelvis_z, z)
        return {
            "simTime": round(float(d.time), 4),
            "step": self.steps,
            "totalSteps": self.target_steps,
            "scenario": self.scenario,
            "controller": self.controller,
            "finite": finite,
            "pelvis": {
                "pos": [round(float(v), 4) for v in d.qpos[0:3]],
                "quat": [round(float(v), 4) for v in d.qpos[3:7]],
                "eulerDeg": self.euler_deg(),
                "vel": [round(float(v), 4) for v in d.qvel[0:3]],
            },
            "jointsDeg": {JOINT_ORDER[i]: round(math.degrees(float(q[i])), 2) for i in range(19)},
            "jointVelRad": {JOINT_ORDER[i]: round(float(qd[i]), 3) for i in range(19)},
            "jointTargetDeg": {JOINT_ORDER[i]: round(math.degrees(float(self.target[i])), 2) for i in range(19)} if self.target is not None else None,
            "contacts": ci,
            "assistForceN": self.last_assist,
            "com": [round(float(v), 4) for v in d.subtree_com[self.pelvis_id]],
            "timestep": float(m.opt.timestep),
            # DSH-ZW-FREE-STANDING-001 (null for the legacy gantry/drop controllers)
            "balance": self.last_obs,
            # DSH-ZW-DYNAMIC-BALANCE-001 (null unless controller == dynamic-balance)
            "dynamicBalance": self._dyn_wire() if self.controller == "dynamic-balance" else None,
            "perturbation": {
                "active": self.perturbation_active,
                "forceN": self.perturbation_force,
                "count": len(self.perturbations),
                "activeCount": sum(1 for p in self.perturbations if p["tStart"] <= float(d.time) < p["tStart"] + p["duration"]),
                "assistNote": "external push input (disturbance) — NOT a support",
            },
        }

    def reset(self, cmd: dict) -> dict:
        self._ensure_model()
        scenario = cmd.get("scenario")
        controller = cmd.get("controller")
        if scenario == "dynamic-balance" or controller == "dynamic-balance":
            # DYNAMIC BALANCE (DSH-ZW-DYNAMIC-BALANCE-001): synthetic sensors + estimator +
            # dynamic balance controller. Not a gantry/drop scenario.
            scenario = "dynamic-balance"
            controller = "dynamic-balance"
        elif scenario == "free-stand" or controller == "balance-pd":
            # FREE STANDING (DSH-ZW-FREE-STANDING-001): no gantry / no external assist.
            scenario = "free-stand"
            controller = "balance-pd"
        else:
            if scenario not in ("stand", "drop"):
                scenario = "stand"
            if controller not in ("gantry-pd", "none"):
                controller = "gantry-pd"
            if scenario == "drop":
                controller = "none"
        self.scenario = scenario
        self.controller = controller
        self.perturbations = self._sanitize_perturbations(cmd.get("perturbations"))
        self.perturbation_active = False
        self.perturbation_force = [0.0, 0.0, 0.0]
        self.last_perturbation = None
        self.last_obs = None
        self.free_ctrl = None
        self.dyn_ctrl = None
        self.dyn_est = None
        self.dyn_sensors = None
        self.dyn_last = None
        self.dyn_sensor_cfg = None
        seconds = cmd.get("seconds")
        try:
            seconds = float(seconds)
        except (TypeError, ValueError):
            seconds = 6.0
        seconds = max(0.2, min(120.0, seconds))
        self.seconds = seconds
        self.target_steps = int(round(seconds / PHYSICS_DT))
        self.steps = 0
        self.run_id += 1
        self.finished = False
        self.cancelled = False
        self.contact_force_max = 0.0
        self.assist_force_max = 0.0
        self.min_pelvis_z = 10.0
        self.max_pelvis_z = -10.0
        m = self.model
        d = self.data
        mujoco.mj_resetDataKeyframe(m, d, 0)
        # home pose (qpos ordering: free joint 7 + 19 hinges)
        target = np.array(m.key_qpos[0][7:], dtype=float)
        if self.scenario == "stand":
            for idx, delta in STAND_POSE_DELTAS.items():
                target[idx] += delta
        elif self.scenario == "free-stand":
            for idx, delta in FREE_STAND_POSE_DELTAS.items():
                target[idx] += delta
        elif self.scenario == "dynamic-balance":
            target = np.array(EQUILIBRIUM_Q, dtype=float)
        tj = cmd.get("targetJointsDeg")
        if isinstance(tj, dict) and self.scenario != "dynamic-balance":
            for i, name in enumerate(JOINT_ORDER):
                if name in tj:
                    v = tj[name]
                    if isinstance(v, (int, float)) and math.isfinite(v):
                        target[i] = math.radians(max(-170.0, min(170.0, float(v))))
        # clamp target to joint limits
        hinge_jnt = np.where(m.jnt_type == mujoco.mjtJoint.mjJNT_HINGE)[0]
        hinge_jnt = hinge_jnt[np.argsort(m.jnt_qposadr[hinge_jnt])]
        for i, jid in enumerate(hinge_jnt):
            lo, hi = m.jnt_range[jid]
            target[i] = min(hi, max(lo, target[i]))
        self.target = target
        # set the initial joint state to the target (so the stand starts at the pose)
        d.qpos[self.qadr] = target
        d.qvel[:] = 0.0
        d.ctrl[:] = 0.0
        d.qfrc_applied[:] = 0.0
        d.xfrc_applied[:] = 0.0
        if self.scenario == "dynamic-balance":
            # start from the measured standing equilibrium (see h1_stance.py)
            d.qpos[0:3] = EQUILIBRIUM_PELVIS
            d.qpos[3:7] = EQUILIBRIUM_QUAT
        # pelvis height/gantry target: stance height for stand, home height for drop
        self.gantry_xy = [0.0, 0.0]
        if self.scenario == "drop":
            self.gantry_z = float(m.key_qpos[0][2])
            # free fall from a small height (0.05 m above home) under gravity only
            d.qpos[2] = float(m.key_qpos[0][2]) + 0.05
        elif self.scenario == "free-stand":
            self.gantry_z = float(m.key_qpos[0][2])  # unused (no gantry)
            d.qpos[2] = FREE_STAND_PELVIS_Z
        elif self.scenario == "dynamic-balance":
            self.gantry_z = float(m.key_qpos[0][2])  # unused (no gantry)
        else:
            self.gantry_z = STAND_PELVIS_Z
            d.qpos[2] = STAND_PELVIS_Z
        mujoco.mj_forward(m, d)
        if self.controller == "balance-pd":
            self.free_ctrl = BalanceController(m, BalanceParams())
            self.free_ctrl.reset(d, target)
            self.last_obs = self.free_ctrl.observe(d)
            self.last_obs["controller"] = {
                "mode": "balance-pd",
                "fallen": False, "fall_time_s": None, "fall_reason": None,
                "unstable_warn": False, "warn_time_s": None,
                "saturated_steps": 0, "vel_limited_steps": 0, "max_torque_ratio": 0.0,
                "ankle_torque_nm": 0.0, "assist_force_n": 0.0,
            }
        elif self.controller == "dynamic-balance":
            scfg, secho = self._dyn_sensor_config(cmd)
            self.dyn_sensor_cfg = secho
            self.dyn_sensors = SyntheticSensors(m, scfg)
            self.dyn_est = StateEstimator(m, EstimatorConfig(), init_pelvis_pos=EQUILIBRIUM_PELVIS,
                                          init_quat=EQUILIBRIUM_QUAT, init_q=target)
            stepping = cmd.get("stepping")
            stepping = True if stepping is None else bool(stepping)
            self.dyn_ctrl = DynamicBalanceController(m, DynBalanceParams(step_enabled=stepping), stance_q=target)
            snap0 = self.dyn_est.snapshot(0.0)
            cstate0 = {"mode": "dynamic-balance", "fsm": "double", "swingFoot": None, "stepIndex": 0, "phase": 0.0,
                       "cpRef": None, "capturePoint": None, "comErrorMm": [0.0, 0.0], "fallen": False, "fallTimeS": None,
                       "fallReason": None, "saturatedSteps": 0, "maxTorqueRatio": 0.0, "steppingEnabled": stepping}
            self.dyn_last = {"frame": None, "estimate": snap0, "controller": cstate0}
        self.initial_pelvis = [round(float(v), 4) for v in d.qpos[0:3]]
        return {
            "runId": f"mujoco-{self.run_id}",
            "scenario": self.scenario,
            "controller": self.controller,
            "seconds": self.seconds,
            "totalSteps": self.target_steps,
            "timestep": float(m.opt.timestep),
            "perturbations": self.perturbations,
            "sensor": self.dyn_sensor_cfg,
            "state": self.snapshot(),
        }

    def step(self, cmd: dict) -> dict:
        if self.model is None:
            self._ensure_model()
        if self.target is None:
            self.reset({})
        n = cmd.get("steps", 1)
        try:
            n = int(n)
        except (TypeError, ValueError):
            n = 1
        n = max(1, min(2000, n))
        m = self.model
        d = self.data
        for _ in range(n):
            if self.steps >= self.target_steps:
                break
            self.apply_control()
            mujoco.mj_step(m, d)
            self.steps += 1
            if self.controller == "balance-pd" and self.free_ctrl is not None:
                self.last_obs = self.free_ctrl.after_step(d)
            ci = self.contact_info()
            self.contact_force_max = max(self.contact_force_max, ci["max_normal_force"])
            if not (np.all(np.isfinite(d.qpos)) and np.all(np.isfinite(d.qvel))):
                self.finished = True
                return {"ok": False, "error": "NUMERICAL", "message": "Non-finite state (NaN/Inf) during physics step.", "state": self.snapshot(), "done": True}
        if self.steps >= self.target_steps:
            self.finished = True
        snap = self.snapshot()
        return {"ok": True, "done": self.finished, "state": snap}

    def result(self) -> dict:
        snap = self.snapshot()
        out = {
            "runId": f"mujoco-{self.run_id}",
            "scenario": self.scenario,
            "controller": self.controller,
            "seconds": self.seconds,
            "timestep": float(self.model.opt.timestep),
            "steps": self.steps,
            "final": snap,
            "diagnostics": {
                "initialPelvis": self.initial_pelvis,
                "minPelvisZ": round(self.min_pelvis_z, 4),
                "maxPelvisZ": round(self.max_pelvis_z, 4),
                "maxContactNormalForceN": round(self.contact_force_max, 2),
                "maxAssistForceN": round(self.assist_force_max, 2),
            },
            "perturbations": self.perturbations,
        }
        if self.controller == "balance-pd" and self.free_ctrl is not None:
            out["freeStand"] = self.free_ctrl.summary(float(self.data.time), self.steps)
            out["assistApplied"] = False
            out["assistNote"] = "Free standing: no external support (no virtual gantry, no equality constraints, xfrc_applied=0 except the listed disturbance pushes)."
        elif self.controller == "dynamic-balance" and self.dyn_ctrl is not None:
            out["dynamicBalance"] = self.dyn_ctrl.summary(float(self.data.time), self.steps)
            out["sensorModel"] = self.dyn_sensor_cfg
            out["assistApplied"] = False
            out["assistNote"] = ("Dynamic balance (DSH-ZW-DYNAMIC-BALANCE-001): no external support; torques only from the "
                                 "dynamic balance controller driven by SYNTHETIC_SENSOR frames + independent estimate; "
                                 "xfrc_applied only for the listed disturbance pushes; no gantry, no fixed root.")
        elif self.controller == "gantry-pd":
            out["assistApplied"] = True
            out["assistNote"] = "ASSISTED stand (legacy): virtual gantry spring-damper on the pelvis. Not a free standing result."
        else:
            out["assistApplied"] = False
            out["assistNote"] = "No controller, no assist (free fall / contact only)."
        return out


STATE = WorkerState()


def handle(cmd: dict) -> dict:
    rid = cmd.get("id")
    name = cmd.get("cmd")
    base = {"id": rid}
    try:
        if name == "ping":
            return {**base, "ok": True, "pong": True, "worker": "zeroworld-mujoco-worker", "python": sys.version.split()[0], "mujoco": mujoco.__version__, "numpy": np.__version__}
        if name == "load_model":
            STATE._ensure_model()
            return {**base, "ok": True, "model": STATE.model_info()}
        if name == "reset":
            return {**base, "ok": True, **STATE.reset(cmd)}
        if name == "step":
            return {**base, **STATE.step(cmd)}
        if name == "result":
            return {**base, "ok": True, "result": STATE.result()}
        if name == "cancel":
            STATE.cancelled = True
            return {**base, "ok": True, "cancelled": True, "steps": STATE.steps}
        if name == "shutdown":
            return {**base, "ok": True, "bye": True}
        return {**base, "ok": False, "error": "UNKNOWN_COMMAND", "message": f"Unknown command: {name!r}"}
    except Exception as exc:  # noqa: BLE001 — report protocol errors back, never crash silently
        return {**base, "ok": False, "error": "INTERNAL", "message": f"{type(exc).__name__}: {exc}", "trace": traceback.format_exc(limit=4)}


def main() -> int:
    # Probe model availability at start → surfaces "model load failure" early.
    try:
        import os
        if os.environ.get("ZW_SIM_FORCE_MODEL_ERROR") == "1":
            raise RuntimeError("simulated model load failure (ZW_SIM_FORCE_MODEL_ERROR=1)")
        STATE._ensure_model()
        print(json.dumps({"event": "ready", "worker": "zeroworld-mujoco-worker", "mujoco": mujoco.__version__, "model": "h1_stand.xml"}), flush=True)
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"event": "model_error", "message": f"{type(exc).__name__}: {exc}"}), flush=True)
        return 3
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            cmd = json.loads(line)
        except json.JSONDecodeError as e:
            print(json.dumps({"ok": False, "error": "BAD_JSON", "message": str(e)}), flush=True)
            continue
        if not isinstance(cmd, dict):
            print(json.dumps({"ok": False, "error": "BAD_COMMAND", "message": "Command must be a JSON object."}), flush=True)
            continue
        resp = handle(cmd)
        print(json.dumps(resp), flush=True)
        if cmd.get("cmd") == "shutdown":
            break
    return 0


if __name__ == "__main__":
    sys.exit(main())

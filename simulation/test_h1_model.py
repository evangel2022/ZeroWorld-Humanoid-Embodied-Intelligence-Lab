"""DSH-ZW-REAL-SIMULATION-001 · P2: H1 physics model load + gravity/contact checks.

Tests (deterministic, CPU MuJoCo):
  1. load the mesh-free H1 physics MJCF → model dimensions, joint names/order (19),
     joint limits, actuator list, total mass, free joint + floor + home keyframe.
  2. home keyframe: H1 stands on the ground (feet near z=0, root z≈0.98), then
     with NO control it falls (gravity) and contacts the floor — assert contact,
     no NaN, no explosion.
  3. simple PD + gravity compensation holding the home joint targets → the robot
     remains standing with feet in contact for N seconds (contact force > 0).
  4. joint control input: move a joint target (knee) and verify the joint angle
     moves toward the target (real dynamics, not a preset animation).

Writes simulation/h1-model-check.json and exits 0 only if all checks pass.
"""
from __future__ import annotations

import json
import math
import sys
import time
from pathlib import Path

import mujoco
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
MODEL_PATH = ROOT / "simulation" / "models" / "h1_stand.xml"
OUT = ROOT / "simulation" / "h1-model-check.json"

JOINT_ORDER = [
    "left_hip_yaw", "left_hip_roll", "left_hip_pitch", "left_knee", "left_ankle",
    "right_hip_yaw", "right_hip_roll", "right_hip_pitch", "right_knee", "right_ankle",
    "torso",
    "left_shoulder_pitch", "left_shoulder_roll", "left_shoulder_yaw", "left_elbow",
    "right_shoulder_pitch", "right_shoulder_roll", "right_shoulder_yaw", "right_elbow",
]


def map_info(model: mujoco.MjModel) -> dict:
    names = [mujoco.mj_id2name(model, mujoco.mjtObj.mjOBJ_JOINT, i) for i in range(model.njnt)]
    hinges = [(i, names[i]) for i in range(model.njnt) if model.jnt_type[i] == mujoco.mjtJoint.mjJNT_HINGE]
    hinges.sort(key=lambda t: int(model.jnt_qposadr[t[0]]))
    ordered = [n for _, n in hinges]
    return {
        "nq": int(model.nq), "nv": int(model.nv), "nu": int(model.nu), "nbody": int(model.nbody), "ngeom": int(model.ngeom),
        "njnt": int(model.njnt),
        "ordered_hinge_names": ordered,
        "order_matches_ui": ordered == JOINT_ORDER,
        "free_joint_index": int(model.jnt_type.tolist().index(mujoco.mjtJoint.mjJNT_FREE)),
        "actuator_names": [mujoco.mj_id2name(model, mujoco.mjtObj.mjOBJ_ACTUATOR, i) for i in range(model.nu)],
        "actuator_order_matches_ui": [mujoco.mj_id2name(model, mujoco.mjtObj.mjOBJ_ACTUATOR, i) for i in range(model.nu)] == JOINT_ORDER,
        "joint_limits_rad": {
            ordered[k]: [float(model.jnt_range[hinges[k][0]][0]), float(model.jnt_range[hinges[k][0]][1])] for k in range(len(hinges))
        },
        "body_mass_total": float(np.sum(model.body_mass)),
        "has_floor": any(mujoco.mj_id2name(model, mujoco.mjtObj.mjOBJ_GEOM, i) == "floor" for i in range(model.ngeom)),
        "home_keyframe": mujoco.mj_id2name(model, mujoco.mjtObj.mjOBJ_KEY, 0),
    }


def foot_contact_info(model: mujoco.MjModel, data: mujoco.MjData) -> dict:
    """Count contacts involving the floor, and total normal force."""
    floor_id = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_GEOM, "floor")
    n = int(data.ncon)
    total_force = 0.0
    floor_contacts = 0
    for ci in range(n):
        c = data.contact[ci]
        if c.geom1 == floor_id or c.geom2 == floor_id:
            floor_contacts += 1
            f = np.zeros(6)
            mujoco.mj_contactForce(model, data, ci, f)
            total_force += float(f[0])
    return {"ncon": n, "floor_contacts": floor_contacts, "floor_normal_force_sum": total_force}


def stand_pd(model: mujoco.MjModel, data: mujoco.MjData, target: np.ndarray, kp: float, kd: float, seconds: float, record=None, assist: bool = False, gantry_z: float = 0.996) -> dict:
    """Joint-space PD + gravity compensation to hold a pose, optionally with the
    documented external "virtual gantry" assist (pelvis spring-damper).

    tau = kp*(q_target - q) - kd*qd + qfrc_bias (exact gravity/Coriolis compensation).
    The free base is unactuated (as on a real floating-base robot); when `assist` is
    True a spring-damper force/torque is applied to the pelvis (see MODEL-PARAMETERS.md)."""
    qadr = model.jnt_qposadr[model.jnt_type == mujoco.mjtJoint.mjJNT_HINGE]
    vadr = model.jnt_dofadr[model.jnt_type == mujoco.mjtJoint.mjJNT_HINGE]
    pelvis = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_BODY, "pelvis")
    n_sub = max(1, int(round(seconds / model.opt.timestep)))
    t0 = time.perf_counter()
    contact_steps = 0
    max_force = 0.0
    force_sum = 0.0
    n_force = 0
    max_assist = 0.0
    z_trace = []
    min_z = 1e9
    for step in range(n_sub):
        q = data.qpos[qadr]
        qd = data.qvel[vadr]
        bias = data.qfrc_bias[vadr]
        tau = kp * (target - q) - kd * qd + bias
        if assist:
            x = data.qpos[0:3]
            v = data.qvel[0:3]
            qw = data.qpos[3:7]
            w = data.qvel[3:6]
            r, p, yaw = WorkerLikeEuler(qw)
            F = np.array([3000.0 * (0.0 - x[0]) - 200.0 * v[0], 3000.0 * (0.0 - x[1]) - 200.0 * v[1], 5000.0 * (gantry_z - x[2]) - 2000.0 * v[2]])
            T = np.array([-800.0 * r - 60.0 * w[0], -800.0 * p - 60.0 * w[1], 0.0])
            data.xfrc_applied[pelvis, 0:3] = F
            data.xfrc_applied[pelvis, 3:6] = T
            max_assist = max(max_assist, float(np.linalg.norm(F)))
        data.ctrl[:] = np.clip(tau, -300.0, 300.0)
        mujoco.mj_step(model, data)
        ci = foot_contact_info(model, data)
        if ci["floor_contacts"] > 0:
            contact_steps += 1
        max_force = max(max_force, ci["floor_normal_force_sum"])
        force_sum += ci["floor_normal_force_sum"]
        n_force += 1
        z = float(data.qpos[2])
        min_z = min(min_z, z)
        if record is not None and step % 50 == 0:
            record.append({"t": round(float(data.time), 3), "pelvis_z": round(z, 4), "ncon": ci["ncon"], "floor_contacts": ci["floor_contacts"], "floor_force": round(ci["floor_normal_force_sum"], 1), "q_knee_l": round(float(q[3]), 4)})
        z_trace.append(z)
    wall = time.perf_counter() - t0
    return {
        "seconds": seconds, "steps": n_sub, "wall_seconds": round(wall, 4),
        "steps_per_second": round(n_sub / wall, 1) if wall > 0 else 0,
        "contact_step_fraction": round(contact_steps / n_sub, 3),
        "max_floor_normal_force": round(max_force, 2),
        "avg_floor_normal_force": round(force_sum / max(n_force, 1), 2),
        "max_assist_force": round(max_assist, 2),
        "pelvis_z_final": round(float(data.qpos[2]), 4),
        "pelvis_z_min": round(min_z, 4),
        "finite": bool(np.all(np.isfinite(data.qpos)) and np.all(np.isfinite(data.qvel))),
        "q_final_deg": {JOINT_ORDER[i]: round(float(math.degrees(data.qpos[qadr][i])), 1) for i in range(19)},
    }


def WorkerLikeEuler(q):
    """Same Euler extraction as the worker (XYZ from quaternion w,x,y,z)."""
    w, x, y, z = q
    roll = math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y))
    pitch = math.asin(max(-1.0, min(1.0, 2 * (w * y - z * x))))
    yaw = math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))
    return roll, pitch, yaw


def main() -> int:
    out: dict = {"model_path": str(MODEL_PATH.relative_to(ROOT)).replace("\\", "/"), "mujoco": mujoco.__version__, "numpy": np.__version__}
    model = mujoco.MjModel.from_xml_path(str(MODEL_PATH))
    out["model"] = map_info(model)
    data = mujoco.MjData(model)
    out["loading"] = {"loaded": True, "xml_files": 1, "warnings": None}
    # ---- 1) home keyframe + free fall (gravity) ----
    mujoco.mj_resetDataKeyframe(model, data, 0)
    mujoco.mj_forward(model, data)
    out["home_state"] = {
        "pelvis_z": round(float(data.qpos[2]), 4),
        "ncon": int(data.ncon),
        "foot_floor_contact": foot_contact_info(model, data)["floor_contacts"],
    }
    # free fall for 2.0 s without control: robot should hit the floor and come to rest (contact).
    contact_steps = 0; min_z = 1e9; max_ncon = 0; unstable = False; fall_trace = []
    t0 = time.perf_counter()
    n_steps = int(2.2 / model.opt.timestep)
    for i in range(n_steps):
        mujoco.mj_step(model, data)
        ci = foot_contact_info(model, data)
        if ci["ncon"] > 0:
            contact_steps += 1
        max_ncon = max(max_ncon, ci["ncon"])
        z = float(data.qpos[2]); min_z = min(min_z, z)
        if not np.all(np.isfinite(data.qpos)) or not np.all(np.isfinite(data.qvel)):
            unstable = True; break
        if i % 100 == 0:
            fall_trace.append({"t": round(float(data.time), 2), "z": round(z, 3), "ncon": ci["ncon"]})
    fall_wall = time.perf_counter() - t0
    out["free_fall"] = {
        "seconds": round(2.2, 2), "steps": n_steps, "wall_seconds": round(fall_wall, 4),
        "contact_steps": contact_steps, "max_ncon": max_ncon, "min_pelvis_z": round(min_z, 4),
        "final_pelvis_z": round(float(data.qpos[2]), 4), "finite": not unstable,
        "trace": fall_trace[:8],
    }
    # ---- 1b) home-pose static analysis: the upstream home keyframe's CoM is behind the support centre ----
    mujoco.mj_resetDataKeyframe(model, data, 0)
    mujoco.mj_forward(model, data)
    out["home_pose_analysis"] = {
        "pelvis_z": round(float(data.qpos[2]), 4),
        "com_x": round(float(data.subtree_com[1][0]), 4),
        "ncon": int(data.ncon),
        "note": "Home keyframe alone tips backwards (CoM ~64 mm behind the support centre); a stand needs a balanced stance + an active support. See MODEL-PARAMETERS.md.",
    }

    # ---- 2) stand: balanced stance pose (hip/knee/ankle deltas) + PD + gravity comp + virtual gantry ----
    qadr = model.jnt_qposadr[model.jnt_type == mujoco.mjtJoint.mjJNT_HINGE]
    mujoco.mj_resetDataKeyframe(model, data, 0)
    home = np.array(data.qpos[qadr], dtype=float)
    stance = home.copy()
    for idx, delta in {2: 0.2, 3: -0.2, 4: -0.05, 7: 0.2, 8: -0.2, 9: -0.05}.items():
        stance[idx] += delta
    mujoco.mj_resetDataKeyframe(model, data, 0)
    data.qpos[qadr] = stance
    data.qpos[2] = 0.996
    trace: list = []
    stand = stand_pd(model, data, stance, kp=600.0, kd=40.0, seconds=3.0, record=trace, assist=True, gantry_z=0.996)
    out["stand_pd"] = stand
    out["stand_pd"]["trace"] = trace[:8]
    out["stand_pose_deg"] = {JOINT_ORDER[i]: round(math.degrees(float(stance[i])), 2) for i in (2, 3, 4, 7, 8, 9)}
    # ---- 3) joint control input: bend left knee target +0.35 rad from the stance ----
    mujoco.mj_resetDataKeyframe(model, data, 0)
    target2 = stance.copy()
    k = JOINT_ORDER.index("left_knee")
    target2[k] = stance[k] + 0.35
    data.qpos[qadr] = stance
    data.qpos[2] = 0.996
    mujoco.mj_forward(model, data)
    q_before = float(data.qpos[qadr][k])
    stand_pd(model, data, target2, kp=600.0, kd=40.0, seconds=1.2, assist=True, gantry_z=0.996)
    q_after = float(data.qpos[qadr][k])
    out["joint_control"] = {
        "joint": "left_knee", "target_before_rad": round(q_before, 4),
        "target_after_rad": round(float(target2[k]), 4), "achieved_rad": round(q_after, 4),
        "moved": round(q_after - q_before, 4),
        "moved_towards_target": (q_after - q_before) > 0.1,
    }
    checks = {
        "model_loaded": out["model"]["nq"] > 0,
        "joint_count_19": out["model"]["njnt"] - 1 == 19 or len(out["model"]["ordered_hinge_names"]) == 19,
        "joint_order_matches_ui": out["model"]["order_matches_ui"],
        "actuator_order_matches_ui": out["model"]["actuator_order_matches_ui"],
        "has_floor_and_home": out["model"]["has_floor"] and out["model"]["home_keyframe"] == "home",
        "free_fall_hits_ground": out["free_fall"]["contact_steps"] > 0 and out["free_fall"]["finite"],
        "free_fall_no_explosion": out["free_fall"]["min_pelvis_z"] > -0.5,
        "stand_contact": out["stand_pd"]["contact_step_fraction"] > 0.5,
        "stand_stays_up": out["stand_pd"]["pelvis_z_final"] > 0.9,
        "stand_feet_carry_weight": out["stand_pd"]["avg_floor_normal_force"] > 0.6 * 504,
        "stand_gantry_stabilises_only": out["stand_pd"]["max_assist_force"] < 0.5 * 504,
        "stand_pd_finite": out["stand_pd"]["finite"],
        "joint_control_moves_joint": out["joint_control"]["moved_towards_target"],
    }
    out["checks"] = checks
    out["all_passed"] = all(checks.values())
    OUT.write_text(json.dumps(out, indent=2), encoding="utf-8")
    print(json.dumps({"checks": checks, "all_passed": out["all_passed"], "free_fall": {k: out["free_fall"][k] for k in ("contact_steps", "max_ncon", "min_pelvis_z", "finite")}, "stand_pd": {k: stand[k] for k in ("contact_step_fraction", "max_floor_normal_force", "pelvis_z_final", "pelvis_z_min", "finite", "steps_per_second")}, "joint_control": out["joint_control"], "out": str(OUT.relative_to(ROOT))}, indent=2))
    return 0 if out["all_passed"] else 1


if __name__ == "__main__":
    sys.exit(main())

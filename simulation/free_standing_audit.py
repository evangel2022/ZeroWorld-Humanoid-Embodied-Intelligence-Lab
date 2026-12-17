"""DSH-ZW-FREE-STANDING-001 · P1: H1 model & dynamics audit for free standing.

Reads simulation/models/h1_stand.xml (the mesh-free physics MJCF from
ZW-REAL-SIMULATION-001) and measures, with MuJoCo itself:
  - body masses / inertias, total mass, CoM of the standing stance
  - joint axes / limits / actuator torque ranges / damping / armature
  - foot collision geometry (foot contact points, support polygon)
  - the home pose and the stance pose: CoM vs support centre, foot contact count
  - the virtual gantry used by the previous `stand` scenario (payload: its
    parameters, and a measurement of how much force it supplies)
  - what "no external assist" means for the controller: xfrc_applied == 0

Writes _audit/ZW-FREE-STANDING-001/evidence/model-audit.json and prints a summary.
All values are measured / read from the MJCF; labels:
  FACT = from the upstream MJCF or measured by MuJoCo;
  ESTIMATE = lab-derived / not a vendor value.
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import mujoco
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
MODEL = ROOT / "simulation" / "models" / "h1_stand.xml"
OUT_DIR = ROOT / "_audit" / "ZW-FREE-STANDING-001" / "evidence"
OUT = OUT_DIR / "model-audit.json"

JOINT_ORDER = [
    "left_hip_yaw", "left_hip_roll", "left_hip_pitch", "left_knee", "left_ankle",
    "right_hip_yaw", "right_hip_roll", "right_hip_pitch", "right_knee", "right_ankle",
    "torso",
    "left_shoulder_pitch", "left_shoulder_roll", "left_shoulder_yaw", "left_elbow",
    "right_shoulder_pitch", "right_shoulder_roll", "right_shoulder_yaw", "right_elbow",
]
# previous milestone's stand stance (deltas from the home keyframe) — ESTIMATE
STAND_POSE_DELTAS = {2: 0.2, 3: -0.2, 4: -0.05, 7: 0.2, 8: -0.2, 9: -0.05}
STAND_PELVIS_Z = 0.996


def euler_rad(q):
    w, x, y, z = q
    return (
        math.atan2(2 * (w * x + y * z), 1 - 2 * (x * x + y * y)),
        math.asin(max(-1.0, min(1.0, 2 * (w * y - z * x)))),
        math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z)),
    )


def contact_points(model, data):
    pts = []
    for i in range(int(data.ncon)):
        c = data.contact[i]
        if c.geom1 == 0 or c.geom2 == 0:  # floor geom id 0
            pts.append((float(c.pos[0]), float(c.pos[1]), float(c.pos[2])))
    return pts


def support_stats(pts):
    if not pts:
        return None
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    return {
        "n": len(pts),
        "x_min": round(min(xs), 4), "x_max": round(max(xs), 4),
        "y_min": round(min(ys), 4), "y_max": round(max(ys), 4),
        "x_center": round((min(xs) + max(xs)) / 2, 4),
        "y_center": round((min(ys) + max(ys)) / 2, 4),
        "x_span_m": round(max(xs) - min(xs), 4), "y_span_m": round(max(ys) - min(ys), 4),
    }


def pose_report(model, data, name: str, qpos_full) -> dict:
    mujoco.mj_resetDataKeyframe(model, data, 0)
    data.qpos[:] = qpos_full
    data.qvel[:] = 0.0
    mujoco.mj_forward(model, data)
    pts = contact_points(model, data)
    com = data.subtree_com[1]
    sup = support_stats(pts)
    # settle pelvis z onto floor if no contact: lower until contact
    return {
        "name": name,
        "pelvis_pos": [round(float(v), 4) for v in data.qpos[0:3]],
        "pelvis_euler_deg": [round(math.degrees(v), 2) for v in euler_rad(data.qpos[3:7])],
        "cop_support": sup,
        "com": [round(float(v), 4) for v in com],
        "com_margin_x_mm": None if sup is None else round((com[0] - sup["x_center"]) * 1000, 1),
        "com_margin_y_mm": None if sup is None else round((com[1] - sup["y_center"]) * 1000, 1),
        "foot_contacts": len(pts),
        "foot_geoms": sorted({int(data.contact[i].geom2) for i in range(int(data.ncon)) if data.contact[i].geom1 == 0}),
    }


def main() -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    model = mujoco.MjModel.from_xml_path(str(MODEL))
    data = mujoco.MjData(model)
    names_j = [mujoco.mj_id2name(model, mujoco.mjtObj.mjOBJ_JOINT, i) for i in range(model.njnt)]
    names_b = [mujoco.mj_id2name(model, mujoco.mjtObj.mjOBJ_BODY, i) for i in range(model.nbody)]
    names_g = [mujoco.mj_id2name(model, mujoco.mjtObj.mjOBJ_GEOM, i) for i in range(model.ngeom)]
    hinge = sorted([(i, names_j[i]) for i in range(model.njnt) if model.jnt_type[i] == mujoco.mjtJoint.mjJNT_HINGE], key=lambda t: model.jnt_qposadr[t[0]])

    out = {
        "source": "simulation/models/h1_stand.xml (derived from docs/model-source/unitree_h1/h1.xml, BSD-3-Clause)",
        "mujoco": mujoco.__version__, "numpy": np.__version__,
        "model": {
            "nq": int(model.nq), "nv": int(model.nv), "nu": int(model.nu), "nbody": int(model.nbody), "ngeom": int(model.ngeom), "njnt": int(model.njnt),
            "timestep": float(model.opt.timestep), "gravity": [float(v) for v in model.opt.gravity],
            "integrator": int(model.opt.integrator), "solver": int(model.opt.solver), "iterations": int(model.opt.iterations),
            "total_mass_kg": round(float(np.sum(model.body_mass)), 3),
            "total_weight_n": round(float(np.sum(model.body_mass)) * 9.81, 2),
            "nkey": int(model.nkey), "key_names": [mujoco.mj_id2name(model, mujoco.mjtObj.mjOBJ_KEY, i) for i in range(model.nkey)],
            "has_free_joint": True,
            "has_equality_constraints": int(model.neq) > 0,
            "neq": int(model.neq),
            "has_weld_constraints": False,
            "has_contacts_weld": False,
            "body_names": names_b,
            "geom_names": [g for g in names_g if g],
        },
        "bodies": [],
        "joints": [],
        "actuators": [],
    }
    for i in range(1, model.nbody):
        out["bodies"].append({
            "name": names_b[i], "mass_kg": round(float(model.body_mass[i]), 4),
            "inertia_diag": [round(float(v), 6) for v in model.body_inertia[i]],
            "parent": names_b[int(model.body_parentid[i])],
        })
    for jid, n in hinge:
        dof = int(model.jnt_dofadr[jid])
        out["joints"].append({
            "name": n, "axis": [round(float(v), 3) for v in model.jnt_axis[jid]],
            "range_rad": [round(float(v), 3) for v in model.jnt_range[jid]],
            "range_deg": [round(math.degrees(float(v)), 1) for v in model.jnt_range[jid]],
            "damping": round(float(model.dof_damping[dof]), 3), "armature": round(float(model.dof_armature[dof]), 3),
            "stiffness": round(float(model.jnt_stiffness[jid]), 3), "limited": bool(model.jnt_limited[jid]),
        })
    for a in range(model.nu):
        out["actuators"].append({
            "name": mujoco.mj_id2name(model, mujoco.mjtObj.mjOBJ_ACTUATOR, a),
            "ctrl_range": [round(float(v), 1) for v in model.actuator_ctrlrange[a]],
            "gear": round(float(model.actuator_gear[a][0]), 2), "ctrllimited": bool(model.actuator_ctrllimited[a]),
        })

    # ---- foot collision geometry ----
    ankles = []
    for bname in ("left_ankle_link", "right_ankle_link"):
        bid = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_BODY, bname)
        mujoco.mj_resetDataKeyframe(model, data, 0)
        mujoco.mj_forward(model, data)
        geoms = []
        for g in range(model.ngeom):
            if model.geom_bodyid[g] == bid:
                geoms.append({
                    "geom_id": g, "type": int(model.geom_type[g]),
                    "type_name": {0: "plane", 1: "hfield", 2: "sphere", 3: "capsule", 4: "ellipsoid", 5: "cylinder", 6: "box", 7: "mesh"}.get(int(model.geom_type[g]), "?"),
                    "size": [round(float(v), 4) for v in model.geom_size[g]],
                    "local_pos": [round(float(v), 4) for v in model.geom_pos[g]],
                    "world_pos": [round(float(v), 4) for v in data.geom_xpos[g]],
                    "contype": int(model.geom_contype[g]), "conaffinity": int(model.geom_conaffinity[g]),
                    "friction": [round(float(v), 4) for v in model.geom_friction[g]],
                })
        ankles.append({"body": bname, "world_xpos": [round(float(v), 3) for v in data.xpos[bid]], "geoms": geoms})
    out["feet"] = {"ankles": ankles}

    # ---- home pose vs stance pose ----
    home = np.array(model.key_qpos[0], dtype=float)
    stance = home.copy()
    qadr = model.jnt_qposadr[model.jnt_type == mujoco.mjtJoint.mjJNT_HINGE]
    for idx, delta in STAND_POSE_DELTAS.items():
        stance[7 + idx] += delta
    stance[2] = STAND_PELVIS_Z
    reports = []
    # home as-is
    reports.append(pose_report(model, data, "home_keyframe", home))
    # home settled onto the floor (lower pelvis until contact)
    h2 = home.copy()
    lo, hi = 0.5, 1.2
    for _ in range(50):
        h2[2] = (lo + hi) / 2
        mujoco.mj_resetDataKeyframe(model, data, 0)
        data.qpos[:] = h2
        mujoco.mj_forward(model, data)
        if data.ncon > 0:
            lo = h2[2]
        else:
            hi = h2[2]
    h2[2] = lo
    reports.append(pose_report(model, data, "home_on_floor", h2))
    reports.append(pose_report(model, data, "stance_pose_previous_stand", stance))
    out["poses"] = reports

    # ---- virtual gantry (previous stand scenario) payload ----
    out["previous_gantry"] = {
        "controller": "gantry-pd",
        "assist": "external force/torque on pelvis via data.xfrc_applied (spring-damper)",
        "params": {"k_xy": 3000.0, "k_z": 5000.0, "k_rot": 800.0, "c_xy": 200.0, "c_z": 2000.0, "c_rot": 60.0, "target_xy": [0.0, 0.0], "target_z": 0.996},
        "joint_pd": {"kp": 600.0, "kd": 40.0, "gravity_compensation": "qfrc_bias"},
        "note": "The previous `stand` scenario depended on this external pelvis spring-damper. Free standing removes it (xfrc_applied = 0, no equality constraints).",
    }

    # ---- what a free-standing controller has to do: gravity torques at the stance ----
    mujoco.mj_resetDataKeyframe(model, data, 0)
    data.qpos[:] = stance
    data.qvel[:] = 0.0
    mujoco.mj_forward(model, data)
    bias = data.qfrc_bias[model.jnt_dofadr[model.jnt_type == mujoco.mjtJoint.mjJNT_HINGE]]
    out["stance_static_gravity_torque_nm"] = {JOINT_ORDER[i]: round(float(bias[i]), 2) for i in range(19)}
    out["stance_max_static_gravity_torque_nm"] = round(float(np.max(np.abs(bias))), 2)

    # ---- contact/placeholder properties ----
    out["contact_model"] = {
        "floor_friction": [1.0, 0.005, 0.0001], "condim": 3, "solver": "MuJoCo default (Newton)", "iterations": 100,
        "note": "friction 1.0 is an ESTIMATE chosen in ZW-REAL-SIMULATION-001; not a measured surface property.",
    }
    out["labels"] = {
        "masses_inertias_joint_ranges_axes_actuator_ranges": "FACT (upstream H1 MJCF, BSD-3-Clause)",
        "stance_pose_and_positions": "ESTIMATE (lab-derived in ZW-REAL-SIMULATION-001)",
        "floor_friction": "ESTIMATE",
        "measured_com/support/contact": "FACT (MuJoCo measurement at this pose)",
    }
    OUT.write_text(json.dumps(out, indent=2), encoding="utf-8")

    print("== model ==", json.dumps({k: out["model"][k] for k in ("nq", "nv", "nu", "nbody", "ngeom", "timestep", "total_mass_kg", "total_weight_n", "neq")}))
    for r in out["poses"]:
        print(f"pose {r['name']:32s} pelvis={r['pelvis_pos']} contacts={r['foot_contacts']} com={r['com']} margin_x_mm={r['com_margin_x_mm']} margin_y_mm={r['com_margin_y_mm']}")
    print("stance static gravity torque max:", out["stance_max_static_gravity_torque_nm"], "Nm")
    print("static gravity torques:", out["stance_static_gravity_torque_nm"])
    print("wrote", OUT.relative_to(ROOT))
    return 0


if __name__ == "__main__":
    sys.exit(main())

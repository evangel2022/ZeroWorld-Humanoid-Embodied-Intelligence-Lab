"""DSH-ZW-DYNAMIC-BALANCE-001 · H1 standing equilibrium (lab-derived, ESTIMATE).

The equilibrium reached by the ZW-FREE-STANDING-001 balance-pd controller from the
flat-foot stance (measured at t = 15 s: pelvis (-0.00456, 0, 0.98855), pitch -1.82 deg,
hips splayed +-0.055 rad, ankles at y = +-0.244). Starting the dynamic-balance
scenario from this settled state removes the initial drop transient (which otherwise
disturbs the stance-estimation anchor and wastes ~1 s of each run).

These are ESTIMATE values measured in the simulator — not vendor data.
"""
from __future__ import annotations

# The flat-foot stance target used by the ZW-FREE-STANDING-001 balance-pd controller
# (home keyframe + hip_pitch +0.2, knee -0.2; ankle stays at the home -0.4 = flat foot).
FLAT_STANCE_Q = [
    -0.00190, 0.0, -0.20, 0.60, -0.40,
    0.00187, 0.0, -0.20, 0.60, -0.40,
    0.0,
    0.0, 0.0, 0.0, 0.0,
    0.0, 0.0, 0.0, 0.0,
]
# CoM of the nominal flat stance (measured at the flat-foot initial pose, pelvis z 0.99).
NOMINAL_COM_XY = (0.0193, 0.0009)
# CoM at the settled equilibrium (measured at the equilibrium pose).
EQUILIBRIUM_COM_XY = (0.0143, 0.0009)
# The ZW-FREE-STANDING-001 ankle CoM feedback gain (used to derive the static feedforward
# at the equilibrium: k * (com_eq - com_flat)).
FREE_STAND_K_COM = 1800.0

# 19 hinge joints in the standard order (left leg, right leg, torso, left arm, right arm)
EQUILIBRIUM_Q = [
    -0.00190, 0.05523, -0.18897, 0.64801, -0.43681,
    0.00187, -0.05471, -0.18908, 0.64764, -0.43641,
    0.0,
    0.0, 0.0, 0.0, 0.0,
    0.0, 0.0, 0.0, 0.0,
]
EQUILIBRIUM_PELVIS = [-0.00456, -0.00002, 0.98855]
EQUILIBRIUM_QUAT = [0.99987, -0.00017, -0.01592, -0.00026]

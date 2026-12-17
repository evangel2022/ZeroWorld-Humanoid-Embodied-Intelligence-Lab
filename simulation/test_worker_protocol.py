"""DSH-ZW-REAL-SIMULATION-001 · P3: smoke-test the MuJoCo worker NDJSON protocol.

Spawns the worker, sends ping / load_model / reset(stand) / several step /
result / cancel / reset(drop) / step / shutdown and checks the responses.
Exits 0 only if all assertions pass.
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PY = ROOT / ".venv-mujoco" / "Scripts" / "python.exe"
WORKER = ROOT / "simulation" / "mujoco_worker.py"


def send(proc: subprocess.Popen, cmd: dict) -> dict:
    proc.stdin.write(json.dumps(cmd) + "\n")
    proc.stdin.flush()
    line = proc.stdout.readline()
    if not line:
        raise RuntimeError(f"worker closed stdout after {cmd}")
    return json.loads(line)


def main() -> int:
    proc = subprocess.Popen([str(PY), "-u", str(WORKER)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8")
    try:
        ready = json.loads(proc.stdout.readline())
        assert ready.get("event") == "ready", ready
        out = {"ready": ready}
        p = send(proc, {"id": 1, "cmd": "ping"})
        assert p["ok"] and p["pong"], p
        lm = send(proc, {"id": 2, "cmd": "load_model"})
        assert lm["ok"] and len(lm["model"]["jointOrder"]) == 19, lm
        out["model"] = {k: lm["model"][k] for k in ("nq", "nv", "nu", "nbody", "timestep", "totalMassKg")}
        # stand scenario
        r = send(proc, {"id": 3, "cmd": "reset", "scenario": "stand", "seconds": 1.0, "controller": "gantry-pd"})
        assert r["ok"] and r["state"]["scenario"] == "stand", r
        steps = 0
        states = []
        while True:
            s = send(proc, {"id": 4, "cmd": "step", "steps": 10})
            assert s["ok"], s
            states.append(s["state"])
            steps += 1
            if s["done"]:
                break
        last = states[-1]
        stand = {
            "apiCalls": steps, "simTime": last["simTime"], "pelvisZ": last["pelvis"]["pos"][2],
            "floorContacts": last["contacts"]["floor_contacts"], "floorNormalForce": last["contacts"]["floor_normal_force_sum"],
            "assistZ": last["assistForceN"][2], "finite": last["finite"],
        }
        assert stand["finite"] and stand["pelvisZ"] > 0.85 and stand["floorContacts"] > 0, stand
        # feet must carry most of the robot weight (~504 N); the virtual gantry only stabilises
        assert stand["floorNormalForce"] > 0.6 * 504, stand
        assert abs(stand["assistZ"]) < 0.5 * 504, stand
        out["stand"] = stand
        res = send(proc, {"id": 5, "cmd": "result"})
        assert res["ok"] and res["result"]["steps"] == 500, res.get("result", {}).get("steps")
        out["result_summary"] = {k: res["result"]["diagnostics"][k] for k in ("minPelvisZ", "maxPelvisZ", "maxContactNormalForceN", "maxAssistForceN")}
        # drop scenario
        r2 = send(proc, {"id": 6, "cmd": "reset", "scenario": "drop", "seconds": 1.0, "controller": "none"})
        assert r2["ok"], r2
        drop_states = []
        while True:
            s = send(proc, {"id": 7, "cmd": "step", "steps": 10})
            drop_states.append(s["state"])
            if s["done"]:
                break
        dl = drop_states[-1]
        out["drop"] = {"firstZ": round(drop_states[0]["pelvis"]["pos"][2], 4), "lastZ": round(dl["pelvis"]["pos"][2], 4), "floorContacts": dl["contacts"]["floor_contacts"], "finite": dl["finite"]}
        assert dl["finite"] and dl["contacts"]["floor_contacts"] > 0 and dl["pelvis"]["pos"][2] < 0.5, dl
        # cancel + shutdown
        c = send(proc, {"id": 8, "cmd": "cancel"})
        assert c["ok"]
        sh = send(proc, {"id": 9, "cmd": "shutdown"})
        assert sh["ok"] and sh["bye"]
        proc.wait(timeout=10)
        out["shutdown_exit_code"] = proc.returncode
        print(json.dumps(out, indent=2))
        return 0
    finally:
        if proc.poll() is None:
            proc.kill()


if __name__ == "__main__":
    sys.exit(main())

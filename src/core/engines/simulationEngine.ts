/* ==========================================================================
   ZW-CORE-ARCHITECTURE-001 · Mock Simulation Engine (P10 + P13)

   A REAL executable mock engine: validates the submission config, executes
   the configured number of deterministic steps (gait-phase joint sweep that
   mirrors the UI preview animation), emits progress + logs, honours
   pause/cancel via ctx.delay/signal, and returns a structured result with a
   stable digest.

   It is NOT a physics simulator and says so in its result/label.
   ========================================================================== */
import type { EngineAdapter, EngineContext, EngineOutput, SimulationSubmission } from '../contracts';
import { RuntimeError } from '../contracts';
import { clampNumber, digestValue, validateEnvironmentDomain, validateSimulationConfig } from '../schema';
import { ROBOT_JOINTS } from '../../lib/data';
import type { SimulationResult } from '../types';

export const SIMULATION_ENGINE_ID = 'mock-simulation';
export const SIMULATION_ENGINE_VERSION = '1.0.0';

/** Joint targets (degrees) for a deterministic gait-phase sweep (display fixture). */
export function gaitPoseAt(step: number, ampScale: number): Record<string, number> {
  const out: Record<string, number> = {};
  ROBOT_JOINTS.forEach((j, i) => {
    const phase = step * 0.12 + i * 0.55;
    const amp = (j.group === 'left-leg' || j.group === 'right-leg' ? 16 : 4) * ampScale;
    out[j.name] = Math.round(clampNumber(j.home + Math.sin(phase) * amp, j.range[0], j.range[1]) * 100) / 100;
  });
  return out;
}

export function createMockSimulationEngine(): EngineAdapter<SimulationSubmission, SimulationResult> {
  return {
    id: SIMULATION_ENGINE_ID,
    version: SIMULATION_ENGINE_VERSION,
    kind: 'simulation',
    capabilities: {
      kind: 'simulation',
      label: 'MOCK',
      features: ['deterministic-steps', 'joint-gait-fixture', 'progress-events', 'cancel', 'pause', 'resume', 'no-physics'],
      supportsCancel: true,
      supportsPause: true,
      supportsResume: true,
      deterministic: true,
      mock: true,
      maxConcurrency: 2,
    },
    validate(raw: unknown): SimulationSubmission {
      if (typeof raw !== 'object' || raw === null || (raw as { kind?: unknown }).kind !== 'simulation') {
        throw new RuntimeError('INVALID_CONFIG', 'Expected a simulation submission (kind: "simulation").');
      }
      const sub = raw as SimulationSubmission;
      const sim = sub.simulation;
      if (typeof sim !== 'object' || sim === null) throw new RuntimeError('INVALID_CONFIG', 'simulation config is required.');
      const res = validateSimulationConfig(sim);
      if (!res.ok) {
        throw new RuntimeError('INVALID_CONFIG', res.errors.map((e) => `${e.path}: ${e.message}`).join('; '));
      }
      const envRes = validateEnvironmentDomain(sim.env);
      if (!envRes.ok) {
        throw new RuntimeError('INVALID_CONFIG', envRes.errors.map((e) => `env.${e.path}: ${e.message}`).join('; '));
      }
      return { kind: 'simulation', simulation: res.value, ...(sub.idempotencyKey ? { idempotencyKey: sub.idempotencyKey } : {}) };
    },
    async execute(config: SimulationSubmission, ctx: EngineContext, emitProgress: (step: number, total: number, message?: string) => void): Promise<EngineOutput<SimulationResult, SimulationSubmission>> {
      const sim = config.simulation;
      const total = sim.steps;
      const ampScale = 0.25 + 0.75 * clampNumber(sim.zoom / 2, 0, 1);
      ctx.log(`Mock simulation started: robot=${sim.robotId}, terrain=${sim.env.terrain}, steps=${total}, seed=${sim.seed}. No physics engine is attached.`, 'info');
      let lastPose: Record<string, number> = gaitPoseAt(0, ampScale);
      for (let step = 1; step <= total; step += 1) {
        if (ctx.signal.aborted) throw new RuntimeError('CANCELLED', 'Simulation cancelled by user.', { retryable: true });
        await ctx.delay((ctx.getStepDelayMs ? ctx.getStepDelayMs() : ctx.stepDelayMs));
        if (ctx.signal.aborted) throw new RuntimeError('CANCELLED', 'Simulation cancelled by user.', { retryable: true });
        // Deterministic step: pose = home + phase sweep scaled by terrain roughness.
        const perspective = Math.abs(step / total - 0.5) < 0.5 ? 1 : 1; // no-op placeholder to keep step deterministic
        void perspective;
        lastPose = gaitPoseAt(step, ampScale);
        if (step === Math.ceil(total / 2)) ctx.log(`Mock simulation: reached half-way (step ${step}/${total}).`, 'info');
        emitProgress(step, total, `step ${step}/${total}`);
      }
      // Deterministic digest over the pose trajectory (not persisted per-step; recomputed).
      const digest = digestValue({ robotId: sim.robotId, terrain: sim.env.terrain, steps: total, seed: sim.seed, final: lastPose });
      const result: SimulationResult = {
        kind: 'simulation',
        label: 'MOCK',
        summary: {
          steps: total,
          robotId: sim.robotId,
          terrain: sim.env.terrain,
          finalJointAnglesDeg: lastPose,
          digest,
        },
        notes: `MOCK simulation fixture (${SIMULATION_ENGINE_ID}@${SIMULATION_ENGINE_VERSION}). No physics engine (MuJoCo/Gymnasium etc.) is attached. Deterministic display data only.`,
      };
      ctx.log(`Mock simulation finished: ${total} steps, digest ${digest.slice(0, 8)}.`, 'info');
      return {
        result,
        config,
        artifacts: [
          {
            kind: 'simulation-trace',
            name: `simulation-trace-${sim.env.terrain}-${total}steps.json`,
            mime: 'application/json',
            bytes: JSON.stringify(result).length,
            label: 'MOCK',
            hasWeights: false,
            description: 'Deterministic mock simulation trace summary (metadata only; no physics state).',
          },
        ],
      };
    },
  };
}

import { describe, expect, it } from 'vitest';
import {
  createMockEvaluationEngine,
  createMockSimulationEngine,
  createMockTrainingEngine,
  EVALUATION_ENGINE_ID,
  SIMULATION_ENGINE_ID,
  TRAINING_ENGINE_ID,
  mockMeanReturn,
  mockEpisodeSample,
  gaitPoseAt,
} from '../core';
import { RuntimeError, type EngineContext } from '../core/contracts';
import { defaultEnvironmentConfig, defaultTrainingConfig } from '../lib/data';
import type { EvaluationResult, SimulationResult, TrainingResult } from '../core/types';

const SIM = {
  robotId: 'zw-h1',
  envId: null,
  env: defaultEnvironmentConfig(),
  taskId: 'flat-locomotion' as const,
  camera: 'iso' as const,
  zoom: 1,
  showGrid: true,
  showLabels: false,
  seed: 7,
  steps: 5,
  stepIntervalMs: 0,
};
const TRAIN = {
  kind: 'training' as const,
  experimentId: 'exp-0142',
  robotId: 'zw-h1',
  taskId: 'flat-locomotion' as const,
  training: { ...defaultTrainingConfig(), maxUpdates: 5, seed: 7 },
  environment: defaultEnvironmentConfig(),
  rewards: { forwardVelocity: 1.4 },
};
const EVAL = {
  kind: 'evaluation' as const,
  evaluation: { checkpointId: null, environmentId: null, episodeCount: 2, seeds: [0, 1, 2], episodeLengthSeconds: 20 },
};

function makeCtx(runId: string, opts: { stepDelayMs?: number; aborted?: boolean; signal?: AbortSignal } = {}): { ctx: EngineContext; logs: string[]; checkpoints: { id: string; update: number; meanReturn: number }[]; progress: number[] } {
  const logs: string[] = [];
  const checkpoints: { id: string; update: number; meanReturn: number }[] = [];
  const progress: number[] = [];
  const controller = new AbortController();
  if (opts.aborted) controller.abort('cancel');
  const ctx: EngineContext = {
    runId,
    signal: opts.signal ?? controller.signal,
    isPaused: () => false,
    log: (message) => logs.push(message),
    checkpoint: (cp) => checkpoints.push(cp),
    stepDelayMs: opts.stepDelayMs ?? 0,
    delay: async () => {
      if (ctx.signal.aborted) throw new Error('aborted');
    },
  };
  void progress;
  return { ctx, logs, checkpoints, progress };
}

describe('Simulation adapter contract (P10)', () => {
  const engine = createMockSimulationEngine();

  it('declares capabilities: MOCK label, deterministic, cancellable, no physics', () => {
    expect(engine.kind).toBe('simulation');
    expect(engine.id).toBe(SIMULATION_ENGINE_ID);
    expect(engine.capabilities).toMatchObject({ kind: 'simulation', label: 'MOCK', mock: true, deterministic: true, supportsCancel: true, supportsPause: true, supportsResume: true });
    expect(engine.capabilities.features).toContain('no-physics');
  });

  it('validate accepts valid config and rejects invalid configs', () => {
    expect(engine.validate({ kind: 'simulation', simulation: SIM })).toMatchObject({ kind: 'simulation' });
    expect(() => engine.validate({ kind: 'simulation', simulation: { ...SIM, steps: 0 } })).toThrowError(RuntimeError);
    expect(() => engine.validate({ kind: 'training', training: {} })).toThrowError(RuntimeError);
    try {
      engine.validate({ kind: 'simulation', simulation: { ...SIM, env: { ...SIM.env, terrain: 'bogus' } } });
    } catch (e) {
      expect((e as RuntimeError).code).toBe('INVALID_CONFIG');
    }
  });

  it('execute runs deterministic steps, emits progress and logs, returns structured result', async () => {
    const { ctx, logs } = makeCtx('sim_x');
    const steps: number[] = [];
    const out = await engine.execute({ kind: 'simulation', simulation: SIM }, ctx, (step) => steps.push(step));
    expect(steps).toEqual([1, 2, 3, 4, 5]);
    const result = out.result as SimulationResult;
    expect(result.kind).toBe('simulation');
    expect(result.label).toBe('MOCK');
    expect(result.summary.steps).toBe(5);
    expect(Object.keys(result.summary.finalJointAnglesDeg)).toHaveLength(19);
    expect(result.notes).toMatch(/MOCK/);
    expect(result.notes).toMatch(/No physics engine/i);
    expect(logs.some((l) => /Mock simulation started/.test(l))).toBe(true);
    expect(logs.some((l) => /Mock simulation finished/.test(l))).toBe(true);
    expect(out.artifacts?.[0]).toMatchObject({ kind: 'simulation-trace', hasWeights: false, label: 'MOCK' });
    // deterministic: a second run yields the identical result
    const second = await engine.execute({ kind: 'simulation', simulation: SIM }, makeCtx('sim_x').ctx, () => undefined);
    expect(second.result).toEqual(result);
  });

  it('is cancellable: when the signal is already aborted it throws CANCELLED (no result)', async () => {
    const { ctx } = makeCtx('sim_c', { aborted: true });
    await expect(engine.execute({ kind: 'simulation', simulation: SIM }, ctx, () => undefined)).rejects.toMatchObject({ code: 'CANCELLED' });
    // abort mid-run after first progress
    const controller = new AbortController();
    const ctx2 = makeCtx('sim_c2', { signal: controller.signal }).ctx;
    let n = 0;
    await expect(
      engine.execute({ kind: 'simulation', simulation: SIM }, ctx2, () => {
        n += 1;
        if (n === 2) controller.abort('cancel');
      }),
    ).rejects.toMatchObject({ code: 'CANCELLED' });
  });

  it('gaitPoseAt is deterministic and respects joint ranges', () => {
    const a = gaitPoseAt(3, 1);
    expect(a).toEqual(gaitPoseAt(3, 1));
    expect(a).not.toEqual(gaitPoseAt(4, 1));
    expect(Object.keys(a)).toHaveLength(19);
  });
});

describe('Training adapter contract (P11)', () => {
  const engine = createMockTrainingEngine();

  it('declares capabilities: MOCK, checkpoint metadata, no weights', () => {
    expect(engine.kind).toBe('training');
    expect(engine.id).toBe(TRAINING_ENGINE_ID);
    expect(engine.capabilities).toMatchObject({ kind: 'training', label: 'MOCK', mock: true, deterministic: true, supportsCancel: true });
    expect(engine.capabilities.features).toContain('no-weights');
  });

  it('validate rejects invalid training configs (missing ids, bad maxUpdates, bad reward)', () => {
    expect(engine.validate(TRAIN)).toMatchObject({ kind: 'training', experimentId: 'exp-0142' });
    expect(() => engine.validate({ ...TRAIN, experimentId: '' })).toThrowError(RuntimeError);
    expect(() => engine.validate({ ...TRAIN, training: { ...TRAIN.training, maxUpdates: 0 } })).toThrowError(RuntimeError);
    expect(() => engine.validate({ ...TRAIN, rewards: { a: 'x' } as never })).toThrowError(RuntimeError);
    expect(() => engine.validate({ kind: 'evaluation', evaluation: {} })).toThrowError(RuntimeError);
  });

  it('execute emits progress, checkpoint metadata and a structured deterministic result', async () => {
    const { ctx, logs, checkpoints } = makeCtx('trn_x');
    const steps: number[] = [];
    const out = await engine.execute(engine.validate(TRAIN), ctx, (step) => steps.push(step));
    expect(steps).toEqual([1, 2, 3, 4, 5]);
    expect(checkpoints.length).toBeGreaterThan(0);
    expect(checkpoints.every((c) => c.id.startsWith('trn_x-ckpt-'))).toBe(true);
    const result = out.result as TrainingResult;
    expect(result.kind).toBe('training');
    expect(result.label).toBe('MOCK');
    expect(result.summary.updates).toBe(5);
    expect(result.summary.seed).toBe(7);
    expect(result.summary.checkpoints.length).toBe(checkpoints.length);
    expect(result.summary.bestCheckpoint?.meanReturn).toBe(Math.max(...result.summary.checkpoints.map((c) => c.meanReturn)));
    expect(result.summary.meanReturn).toBe(mockMeanReturn(7, 5, 5));
    expect(result.notes).toMatch(/no model weights/i);
    expect(logs.some((l) => /Mock training started/.test(l))).toBe(true);
    const kinds = (out.artifacts ?? []).map((a) => a.kind);
    expect(kinds).toContain('checkpoint-manifest');
    expect(kinds).toContain('metrics-report');
    expect((out.artifacts ?? []).every((a) => a.hasWeights === false && a.label === 'MOCK')).toBe(true);
    // deterministic across executions
    const second = await engine.execute(engine.validate(TRAIN), makeCtx('trn_x').ctx, () => undefined);
    expect(second.result).toEqual(result);
  });

  it('is cancellable mid-run', async () => {
    const controller = new AbortController();
    const ctx = makeCtx('trn_c', { signal: controller.signal }).ctx;
    let n = 0;
    await expect(
      engine.execute(engine.validate(TRAIN), ctx, () => {
        n += 1;
        if (n === 1) controller.abort('cancel');
      }),
    ).rejects.toMatchObject({ code: 'CANCELLED' });
  });
});

describe('Evaluation adapter contract (P12)', () => {
  const engine = createMockEvaluationEngine();

  it('declares capabilities: MOCK, multi-seed, no real evaluator', () => {
    expect(engine.kind).toBe('evaluation');
    expect(engine.id).toBe(EVALUATION_ENGINE_ID);
    expect(engine.capabilities).toMatchObject({ kind: 'evaluation', label: 'MOCK', mock: true, deterministic: true, supportsCancel: true });
    expect(engine.capabilities.features).toContain('multi-seed');
    expect(engine.capabilities.features).toContain('no-real-evaluator');
  });

  it('validate accepts valid config, rejects empty/duplicate/invalid seeds and bad episode counts', () => {
    expect(engine.validate(EVAL)).toMatchObject({ kind: 'evaluation' });
    expect(() => engine.validate({ ...EVAL, evaluation: { ...EVAL.evaluation, seeds: [] } })).toThrowError(RuntimeError);
    expect(() => engine.validate({ ...EVAL, evaluation: { ...EVAL.evaluation, seeds: [1, 1] } })).toThrowError(RuntimeError);
    expect(() => engine.validate({ ...EVAL, evaluation: { ...EVAL.evaluation, seeds: [-1] } })).toThrowError(RuntimeError);
    expect(() => engine.validate({ ...EVAL, evaluation: { ...EVAL.evaluation, episodeCount: 0 } })).toThrowError(RuntimeError);
  });

  it('execute runs seeds × episodes, emits progress/logs and returns per-seed + aggregate metrics', async () => {
    const { ctx, logs } = makeCtx('eva_x');
    const steps: number[] = [];
    const out = await engine.execute(engine.validate(EVAL), ctx, (step) => steps.push(step));
    expect(steps).toEqual([1, 2, 3, 4, 5, 6]); // 3 seeds × 2 episodes
    const result = out.result as EvaluationResult;
    expect(result.kind).toBe('evaluation');
    expect(result.label).toBe('MOCK');
    expect(result.summary.seeds).toEqual([0, 1, 2]);
    expect(result.summary.perSeed).toHaveLength(3);
    for (const s of result.summary.perSeed) {
      expect(s.status).toBe('mock');
      expect(typeof s.meanReturn).toBe('number');
      expect(s.meanReturn).toBeGreaterThan(0);
      expect(s.fallRate).toBeGreaterThanOrEqual(0);
      expect(s.survivalTime).toBeGreaterThan(0);
    }
    const meanSummary = result.summary.summaries.find((s) => s.metric === 'meanReturn')!;
    expect(meanSummary.validSamples).toBe(3);
    expect(meanSummary.totalSeeds).toBe(3);
    expect(meanSummary.mean).toBeCloseTo(
      result.summary.perSeed.reduce((a, s) => a + (s.meanReturn ?? 0), 0) / 3,
      1,
    );
    expect(meanSummary.std).not.toBeNull();
    expect(result.notes).toMatch(/MOCK/);
    expect(logs.some((l) => /Mock evaluation started/.test(l))).toBe(true);
    expect(out.artifacts?.[0]).toMatchObject({ kind: 'evaluation-report', hasWeights: false, label: 'MOCK' });
    // deterministic
    const second = await engine.execute(engine.validate(EVAL), makeCtx('eva_x').ctx, () => undefined);
    expect(second.result).toEqual(result);
    // deterministic per-episode sample helper
    expect(mockEpisodeSample(2, 1)).toEqual(mockEpisodeSample(2, 1));
  });

  it('is cancellable mid-run', async () => {
    const controller = new AbortController();
    const ctx = makeCtx('eva_c', { signal: controller.signal }).ctx;
    let n = 0;
    await expect(
      engine.execute(engine.validate(EVAL), ctx, () => {
        n += 1;
        if (n === 1) controller.abort('cancel');
      }),
    ).rejects.toMatchObject({ code: 'CANCELLED' });
  });
});

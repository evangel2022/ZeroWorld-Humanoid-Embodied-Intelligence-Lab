/* ==========================================================================
   ZW-CORE-ARCHITECTURE-001 · Mock Training Engine (P11 + P13)

   Executes the configured number of deterministic "updates", emitting
   progress, periodic checkpoints (metadata only) and logs. Honours
   pause/resume/cancel. Returns a structured TrainingResult whose values are
   deterministic functions of (seed, update, config) — MOCK/PREVIEW only.
   NO model weights, optimizer state or policy artifacts are produced.
   ========================================================================== */
import type { EngineAdapter, EngineContext, EngineOutput, TrainingSubmission } from '../contracts';
import { RuntimeError } from '../contracts';
import { digestValue, validateEnvironmentDomain, validateTrainingConfig } from '../schema';
import { seeded } from '../../lib/format';
import type { TrainingResult } from '../types';

export const TRAINING_ENGINE_ID = 'mock-training';
export const TRAINING_ENGINE_VERSION = '1.0.0';

/** Deterministic mean-return curve used for both progress logs and checkpoints. */
export function mockMeanReturn(seed: number, update: number, total: number): number {
  const progress = 1 - Math.exp(-3.4 * (update / Math.max(1, total)));
  const rng = seeded(seed + update * 31);
  return Math.round((680 * progress + 20) * (1 + (rng() - 0.5) * 0.04));
}

export function mockPolicyLoss(update: number, total: number): number {
  return 0.06 * Math.exp(-2.6 * (update / Math.max(1, total))) + 0.004;
}

export function createMockTrainingEngine(): EngineAdapter<TrainingSubmission, TrainingResult> {
  return {
    id: TRAINING_ENGINE_ID,
    version: TRAINING_ENGINE_VERSION,
    kind: 'training',
    capabilities: {
      kind: 'training',
      label: 'MOCK',
      features: ['deterministic-updates', 'checkpoint-metadata', 'progress-events', 'cancel', 'pause', 'resume', 'no-weights'],
      supportsCancel: true,
      supportsPause: true,
      supportsResume: true,
      deterministic: true,
      mock: true,
      maxConcurrency: 1,
    },
    validate(raw: unknown): TrainingSubmission {
      if (typeof raw !== 'object' || raw === null || (raw as { kind?: unknown }).kind !== 'training') {
        throw new RuntimeError('INVALID_CONFIG', 'Expected a training submission (kind: "training").');
      }
      const sub = raw as TrainingSubmission;
      if (typeof sub.experimentId !== 'string' || sub.experimentId.trim() === '') throw new RuntimeError('INVALID_CONFIG', 'experimentId is required.');
      if (typeof sub.robotId !== 'string' || sub.robotId.trim() === '') throw new RuntimeError('INVALID_CONFIG', 'robotId is required.');
      if (typeof sub.taskId !== 'string' || sub.taskId.trim() === '') throw new RuntimeError('INVALID_CONFIG', 'taskId is required.');
      const tRes = validateTrainingConfig(sub.training);
      if (!tRes.ok) throw new RuntimeError('INVALID_CONFIG', tRes.errors.map((e) => `training.${e.path}: ${e.message}`).join('; '));
      const eRes = validateEnvironmentDomain(sub.environment);
      if (!eRes.ok) throw new RuntimeError('INVALID_CONFIG', eRes.errors.map((e) => `environment.${e.path}: ${e.message}`).join('; '));
      const rewards = sub.rewards ?? {};
      if (typeof rewards !== 'object' || rewards === null || Array.isArray(rewards)) throw new RuntimeError('INVALID_CONFIG', 'rewards must be an object.');
      for (const [k, v] of Object.entries(rewards)) {
        if (typeof v !== 'number' || !Number.isFinite(v)) throw new RuntimeError('INVALID_CONFIG', `rewards.${k} must be a finite number.`);
      }
      return {
        kind: 'training',
        experimentId: sub.experimentId,
        robotId: sub.robotId,
        taskId: sub.taskId,
        training: tRes.value,
        environment: eRes.value,
        rewards: { ...rewards },
        ...(sub.idempotencyKey ? { idempotencyKey: sub.idempotencyKey } : {}),
      };
    },
    async execute(config: TrainingSubmission, ctx: EngineContext, emitProgress: (step: number, total: number, message?: string) => void): Promise<EngineOutput<TrainingResult, TrainingSubmission>> {
      const total = config.training.maxUpdates;
      const seed = config.training.seed;
      const ckptEvery = Math.max(1, Math.floor(total / 6));
      const logEvery = Math.max(1, Math.floor(total / 4));
      const checkpoints: { id: string; update: number; meanReturn: number }[] = [];
      let lastMeanReturn = mockMeanReturn(seed, 0, total);
      ctx.log(`Mock training started: experiment=${config.experimentId}, robot=${config.robotId}, maxUpdates=${total}, seed=${seed}. Preview timer/mock — no real PPO training, no weights produced.`, 'info');
      for (let update = 1; update <= total; update += 1) {
        if (ctx.signal.aborted) throw new RuntimeError('CANCELLED', 'Training cancelled by user.', { retryable: true });
        await ctx.delay((ctx.getStepDelayMs ? ctx.getStepDelayMs() : ctx.stepDelayMs));
        if (ctx.signal.aborted) throw new RuntimeError('CANCELLED', 'Training cancelled by user.', { retryable: true });
        lastMeanReturn = mockMeanReturn(seed, update, total);
        if (update % ckptEvery === 0) {
          const cp = { id: `${ctx.runId}-ckpt-${update}`, update, meanReturn: lastMeanReturn };
          checkpoints.push(cp);
          if (ctx.checkpoint) ctx.checkpoint(cp);
          if (checkpoints.length > 12) checkpoints.splice(0, checkpoints.length - 12);
        }
        if (update % logEvery === 0 || update === total) {
          ctx.log(`update ${update}/${total} · mock mean return ${lastMeanReturn} · mock policy_loss ≈ ${mockPolicyLoss(update, total).toFixed(4)}`, 'info');
        }
        emitProgress(update, total, `update ${update}/${total}`);
      }
      const finalPolicyLoss = Math.round(mockPolicyLoss(total, total) * 10000) / 10000;
      const finalValueLoss = Math.round((0.02 * Math.exp(-2.2) + 0.0015) * 10000) / 10000;
      const entropy = Math.round(0.6 * Math.exp(-1.1) * 10000) / 10000;
      const best = checkpoints.reduce<{ id: string; update: number; meanReturn: number } | null>((a, c) => (!a || c.meanReturn > a.meanReturn ? c : a), null);
      const summary = {
        updates: total,
        meanReturn: lastMeanReturn,
        finalPolicyLoss,
        finalValueLoss,
        entropy,
        seed,
        bestCheckpoint: best,
        checkpoints,
        digest: digestValue({ experimentId: config.experimentId, seed, total, checkpoints, meanReturn: lastMeanReturn }),
      };
      const result: TrainingResult = {
        kind: 'training',
        label: 'MOCK',
        summary,
        notes: `MOCK training fixture (${TRAINING_ENGINE_ID}@${TRAINING_ENGINE_VERSION}). Deterministic mock updates only — no PPO, no model weights, no optimizer state. Checkpoints are metadata records.`,
      };
      ctx.log(`Mock training finished: ${total} updates, best checkpoint ${best?.id ?? 'none'}, digest ${summary.digest.slice(0, 8)}. No model was trained.`, 'info');
      return {
        result,
        config,
        artifacts: [
          {
            kind: 'checkpoint-manifest',
            name: `checkpoint-manifest-${config.experimentId}.json`,
            mime: 'application/json',
            bytes: JSON.stringify(summary).length,
            label: 'MOCK',
            hasWeights: false,
            description: 'Checkpoint metadata manifest (no weights exist).',
          },
          {
            kind: 'metrics-report',
            name: `training-metrics-${config.experimentId}.json`,
            mime: 'application/json',
            bytes: JSON.stringify({ meanReturn: lastMeanReturn, finalPolicyLoss, finalValueLoss, entropy }).length,
            label: 'MOCK',
            hasWeights: false,
            description: 'Deterministic mock training metrics (not real training output).',
          },
        ],
      };
    },
  };
}

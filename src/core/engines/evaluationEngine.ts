/* ==========================================================================
   ZW-CORE-ARCHITECTURE-001 · Mock Evaluation Engine (P12 + P13)

   Executes deterministic per-seed episodes (count = seeds × episodes per
   seed), emits progress/logs, honours cancellation, and returns structured
   per-seed + aggregate metrics (mean/std) labelled MOCK. No real evaluator,
   no real policy, no real simulator is attached.
   ========================================================================== */
import type { EngineAdapter, EngineContext, EngineOutput, EvaluationSubmission } from '../contracts';
import { RuntimeError } from '../contracts';
import { digestValue, validateEvaluationConfig } from '../schema';
import { seeded } from '../../lib/format';
import type { EvaluationResult } from '../types';

export const EVALUATION_ENGINE_ID = 'mock-evaluation';
export const EVALUATION_ENGINE_VERSION = '1.0.0';

/** Deterministic fixture per (seed, episode index): a small jitter around baseline values. */
export function mockEpisodeSample(seed: number, episode: number): { meanReturn: number; fallRate: number; survivalTime: number } {
  const rng = seeded(seed * 7919 + episode * 104729 + 17);
  const jitter = (amp: number) => 1 + (rng() - 0.5) * 2 * amp;
  return {
    meanReturn: Math.round(640 * jitter(0.06)),
    fallRate: Math.max(0, Math.min(1, 0.03 * jitter(0.3))),
    survivalTime: Math.round(12.4 * jitter(0.08) * 100) / 100,
  };
}

function meanOf(values: number[]): number | null {
  if (values.length === 0) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}
function stdOf(values: number[]): number | null {
  if (values.length < 2) return null;
  const m = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - m) * (b - m), 0) / (values.length - 1);
  return Math.sqrt(variance);
}

export function createMockEvaluationEngine(): EngineAdapter<EvaluationSubmission, EvaluationResult> {
  return {
    id: EVALUATION_ENGINE_ID,
    version: EVALUATION_ENGINE_VERSION,
    kind: 'evaluation',
    capabilities: {
      kind: 'evaluation',
      label: 'MOCK',
      features: ['deterministic-episodes', 'multi-seed', 'per-seed-metrics', 'aggregate-mean-std', 'progress-events', 'cancel', 'pause', 'resume', 'no-real-evaluator'],
      supportsCancel: true,
      supportsPause: true,
      supportsResume: true,
      deterministic: true,
      mock: true,
      maxConcurrency: 1,
    },
    validate(raw: unknown): EvaluationSubmission {
      if (typeof raw !== 'object' || raw === null || (raw as { kind?: unknown }).kind !== 'evaluation') {
        throw new RuntimeError('INVALID_CONFIG', 'Expected an evaluation submission (kind: "evaluation").');
      }
      const sub = raw as EvaluationSubmission;
      const ev = sub.evaluation;
      if (typeof ev !== 'object' || ev === null) throw new RuntimeError('INVALID_CONFIG', 'evaluation config is required.');
      const res = validateEvaluationConfig(ev);
      if (!res.ok) throw new RuntimeError('INVALID_CONFIG', res.errors.map((e) => `${e.path}: ${e.message}`).join('; '));
      return {
        kind: 'evaluation',
        evaluation: res.value,
        baselineExperimentId: typeof sub.baselineExperimentId === 'string' ? sub.baselineExperimentId : null,
        ...(sub.idempotencyKey ? { idempotencyKey: sub.idempotencyKey } : {}),
      };
    },
    async execute(config: EvaluationSubmission, ctx: EngineContext, emitProgress: (step: number, total: number, message?: string) => void): Promise<EngineOutput<EvaluationResult, EvaluationSubmission>> {
      const ev = config.evaluation;
      const seeds = ev.seeds;
      const episodes = ev.episodeCount;
      const totalSteps = seeds.length * episodes;
      const perSeed: { seed: number; meanReturn: number | null; fallRate: number | null; survivalTime: number | null; status: 'completed' | 'mock' }[] = [];
      ctx.log(`Mock evaluation started: seeds=[${seeds.join(', ')}], episodes/seed=${episodes}, checkpoint=${ev.checkpointId ?? 'none'}. No real evaluator or policy is attached.`, 'info');
      let step = 0;
      for (const seed of seeds) {
        let sumReturn = 0;
        let sumFall = 0;
        let sumSurvival = 0;
        for (let ep = 0; ep < episodes; ep += 1) {
          if (ctx.signal.aborted) throw new RuntimeError('CANCELLED', 'Evaluation cancelled by user.', { retryable: true });
          await ctx.delay((ctx.getStepDelayMs ? ctx.getStepDelayMs() : ctx.stepDelayMs));
          if (ctx.signal.aborted) throw new RuntimeError('CANCELLED', 'Evaluation cancelled by user.', { retryable: true });
          const sample = mockEpisodeSample(seed, ep);
          sumReturn += sample.meanReturn;
          sumFall += sample.fallRate;
          sumSurvival += sample.survivalTime;
          step += 1;
          emitProgress(step, totalSteps, `seed ${seed} episode ${ep + 1}/${episodes}`);
        }
        perSeed.push({
          seed,
          meanReturn: Math.round((sumReturn / episodes) * 100) / 100,
          fallRate: Math.round((sumFall / episodes) * 10000) / 10000,
          survivalTime: Math.round((sumSurvival / episodes) * 100) / 100,
          status: 'mock',
        });
        ctx.log(`Mock evaluation seed ${seed} complete: meanReturn=${perSeed[perSeed.length - 1]?.meanReturn}, fallRate=${perSeed[perSeed.length - 1]?.fallRate}, survivalTime=${perSeed[perSeed.length - 1]?.survivalTime}.`, 'info');
      }
      const metrics: { key: string; label: string }[] = [
        { key: 'meanReturn', label: 'meanReturn' },
        { key: 'fallRate', label: 'fallRate' },
        { key: 'survivalTime', label: 'survivalTime' },
      ];
      const summaries = metrics.map(({ key }) => {
        const values = perSeed.map((p) => p[key as keyof typeof p] as number | null).filter((v): v is number => typeof v === 'number');
        return {
          metric: key,
          mean: meanOf(values) === null ? null : Math.round(meanOf(values)! * 1000) / 1000,
          std: stdOf(values) === null ? null : Math.round(stdOf(values)! * 1000) / 1000,
          validSamples: values.length,
          totalSeeds: perSeed.length,
        };
      });
      const digest = digestValue({ seeds, episodes, perSeed });
      const result: EvaluationResult = {
        kind: 'evaluation',
        label: 'MOCK',
        summary: {
          episodeCount: episodes,
          seeds,
          perSeed,
          summaries,
          digest,
        },
        notes: `MOCK evaluation fixture (${EVALUATION_ENGINE_ID}@${EVALUATION_ENGINE_VERSION}). Deterministic per-seed fixture metrics — not real policy evaluation.`,
      };
      ctx.log(`Mock evaluation finished: ${seeds.length} seed(s), digest ${digest.slice(0, 8)}.`, 'info');
      return {
        result,
        config,
        artifacts: [
          {
            kind: 'evaluation-report',
            name: `evaluation-report-${seeds.length}seeds.json`,
            mime: 'application/json',
            bytes: JSON.stringify(result).length,
            label: 'MOCK',
            hasWeights: false,
            description: 'Deterministic mock evaluation report (multi-seed metadata).',
          },
        ],
      };
    },
  };
}

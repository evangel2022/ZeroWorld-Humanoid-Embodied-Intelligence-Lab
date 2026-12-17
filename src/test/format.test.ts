import { describe, expect, it } from 'vitest';
import {
  clamp,
  fnv1a,
  fmtCompact,
  fmtDurationShort,
  fmtNumber,
  fmtPercent,
  fmtSigned,
  pctDelta,
  seeded,
} from '../lib/format';
import { buildDashboardTrend, buildExperiments, buildTrainingCurve, makeMetrics } from '../lib/data';

describe('format helpers', () => {
  it('formats numbers, signs and percentages deterministically', () => {
    expect(fmtNumber(0.6234, 2)).toBe('0.62');
    expect(fmtNumber(NaN, 2)).toBe('—');
    expect(fmtSigned(0.8, 2)).toBe('+0.80');
    expect(fmtSigned(-0.8, 2)).toBe('-0.80');
    expect(fmtPercent(0.029, 1)).toBe('2.9%');
    expect(fmtCompact(12400)).toBe('12.4k');
    expect(fmtCompact(150)).toBe('150');
    expect(fmtDurationShort(182)).toBe('3.0 h');
    expect(fmtDurationShort(42)).toBe('42 min');
  });

  it('clamps values', () => {
    expect(clamp(5, 0, 3)).toBe(3);
    expect(clamp(-1, 0, 3)).toBe(0);
    expect(clamp(2, 0, 3)).toBe(2);
  });

  it('hashes and seeds deterministically', () => {
    expect(fnv1a('zeroworld')).toBe(fnv1a('zeroworld'));
    expect(fnv1a('zeroworld')).not.toBe(fnv1a('zeroworld!'));
    const a = seeded(42);
    const b = seeded(42);
    expect(a()).toBe(b());
    expect(a()).toBe(b());
  });

  it('computes percentage delta against a baseline', () => {
    expect(pctDelta(110, 100)).toBeCloseTo(0.1);
    expect(pctDelta(90, 100)).toBeCloseTo(-0.1);
    expect(pctDelta(5, 0)).toBe(0);
  });
});

describe('preview data fixtures', () => {
  it('builds deterministic experiment fixtures flagged as preview', () => {
    const a = buildExperiments();
    const b = buildExperiments();
    expect(a).toHaveLength(8);
    expect(a.every((e) => e.preview === true)).toBe(true);
    expect(a.map((e) => e.id)).toEqual(b.map((e) => e.id));
    expect(a[0]?.name).toBe('Flat-ground gait baseline');
    // Every fixture carries the full metric set used by the UI.
    for (const e of a) {
      for (const key of ['meanSpeed', 'distance', 'stepSymmetry', 'uprightAngle', 'angularRate', 'fallRate', 'survivalTime']) {
        expect(Number.isFinite(e.metrics[key])).toBe(true);
      }
    }
  });

  it('produces monotone-bounded learning curves', () => {
    const curve = buildTrainingCurve(7, 200, 720);
    expect(curve).toHaveLength(201);
    expect(curve[0]?.update).toBe(0);
    expect(curve.at(-1)?.update).toBe(200);
    expect(curve.every((c) => c.reward >= 0)).toBe(true);
    expect(curve.every((c) => c.entropy > 0)).toBe(true);
    // The deterministic fixture should improve overall.
    expect((curve.at(-1)?.reward ?? 0) > (curve[0]?.reward ?? 0)).toBe(true);
    expect(curve.at(-1)?.reward ?? 0).toBeGreaterThan(0);
  });

  it('builds a 28-day dashboard trend', () => {
    const trend = buildDashboardTrend();
    expect(trend).toHaveLength(28);
    expect(trend[0]?.day).toBe('Nov 18');
    expect(trend.at(-1)?.day).toBe('Dec 15');
  });

  it('derives metrics with biases relative to the baseline seed', () => {
    const base = makeMetrics(0, 1);
    const worse = makeMetrics(-0.2, 1);
    expect(worse.meanSpeed!).toBeLessThan(base.meanSpeed!);
    expect(worse.fallRate!).toBeGreaterThan(base.fallRate!);
  });
});

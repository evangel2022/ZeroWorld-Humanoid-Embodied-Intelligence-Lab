/* Chart scale calculations — pure helpers shared by all chart components. */

export interface Scale {
  (value: number): number;
}

export function extent(values: number[]): [number, number] {
  if (values.length === 0) return [0, 1];
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
  return [min, max];
}

export function linearScale(domain: [number, number], range: [number, number]): Scale {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  const span = d1 - d0 || 1;
  return (value: number) => r0 + ((value - d0) / span) * (r1 - r0);
}

/**
 * "Nice" tick marks covering [min, max].
 * Returns ascending ticks plus an adjusted domain that includes both original bounds.
 */
export function niceTicks(min: number, max: number, count = 4): { ticks: number[]; domain: [number, number] } {
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    return { ticks: [0, 1], domain: [0, 1] };
  }
  if (min === max) {
    const pad = Math.abs(min) * 0.1 || 0.5;
    min -= pad;
    max += pad;
  }
  const span = max - min;
  const rawStep = span / Math.max(1, count);
  const magnitude = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const residual = rawStep / magnitude;
  let step: number;
  if (residual > 5.5) step = 10 * magnitude;
  else if (residual > 2.8) step = 5 * magnitude;
  else if (residual > 1.4) step = 2 * magnitude;
  else step = magnitude;
  const niceMin = Math.floor(min / step) * step;
  const niceMax = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  const eps = step * 1e-6;
  for (let v = niceMin; v <= niceMax + eps; v += step) {
    ticks.push(Math.round(v / eps) * eps);
  }
  return { ticks, domain: [niceMin, niceMax] };
}

/**
 * Cubic Bézier path through points (x must be ascending), Fritsch–Carlson
 * monotone tangents. `baseY` closes the path into a fillable area.
 */
export function monotonePath(points: { x: number; y: number }[], baseY: number): { line: string; area: string } {
  const n = points.length;
  if (n === 0) return { line: '', area: '' };
  if (n === 1) {
    const p = points[0]!;
    return { line: `M ${p.x} ${p.y}`, area: `M ${p.x} ${p.y} L ${p.x} ${baseY} Z` };
  }
  const dx: number[] = [];
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i += 1) {
    const a = points[i]!;
    const b = points[i + 1]!;
    dx.push(b.x - a.x);
    slope.push((b.y - a.y) / (b.x - a.x || 1));
  }
  const m: number[] = new Array(n).fill(0);
  m[0] = slope[0] ?? 0;
  m[n - 1] = slope[n - 2] ?? 0;
  for (let i = 1; i < n - 1; i += 1) {
    const s0 = slope[i - 1]!;
    const s1 = slope[i]!;
    if (s0 * s1 <= 0) m[i] = 0;
    else {
      const h0 = dx[i - 1]!;
      const h1 = dx[i]!;
      const w1 = 2 * h1 + h0;
      const w2 = h1 + 2 * h0;
      m[i] = (w1 + w2) / (w1 / s0 + w2 / s1);
    }
  }
  let d = `M ${points[0]!.x.toFixed(2)} ${points[0]!.y.toFixed(2)}`;
  for (let i = 0; i < n - 1; i += 1) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const h = dx[i]! / 3;
    const c1 = { x: a.x + h, y: a.y + m[i]! * h };
    const c2 = { x: b.x - h, y: b.y - m[i + 1]! * h };
    d += ` C ${c1.x.toFixed(2)} ${c1.y.toFixed(2)}, ${c2.x.toFixed(2)} ${c2.y.toFixed(2)}, ${b.x.toFixed(2)} ${b.y.toFixed(2)}`;
  }
  const last = points[n - 1]!;
  const first = points[0]!;
  const area = `${d} L ${last.x.toFixed(2)} ${baseY} L ${first.x.toFixed(2)} ${baseY} Z`;
  return { line: d, area };
}

export function pathFromPoints(points: { x: number; y: number }[]): string {
  return points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(2)} ${p.y.toFixed(2)}`)
    .join(' ');
}

export function formatTick(value: number, tickStep: number): string {
  const abs = Math.abs(value);
  const decimals = tickStep >= 1 ? 0 : Math.min(4, Math.ceil(-Math.log10(tickStep)));
  if (abs >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return value.toFixed(Number.isFinite(decimals) ? decimals : 2);
}

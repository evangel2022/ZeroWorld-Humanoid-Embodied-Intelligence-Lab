import { useMemo, useRef, useState } from 'react';
import { linearScale, monotonePath, niceTicks, pathFromPoints } from './scale';
import { ChartLegend } from './ChartLegend';

export interface LineSeries {
  id: string;
  label: string;
  color: string;
  /** Point count must match `labels` (or be shorter and left-aligned to the tail). */
  values: number[];
  dashed?: boolean;
  showArea?: boolean;
  /** Hide from the tooltip/legend if false. */
  visible?: boolean;
}

interface LineChartProps {
  labels: string[];
  series: LineSeries[];
  height?: number;
  yFormat?: (value: number) => string;
  yMin?: number;
  yMax?: number;
  yTicks?: number;
  xTickCount?: number;
  ariaLabel: string;
  showLegend?: boolean;
  showArea?: boolean;
}

const W = 720;
const M = { top: 16, right: 16, bottom: 26, left: 46 };

/** Compact, self-scaling tick label formatter. */
function autoTick(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1000) return `${(value / 1000).toFixed(1)}k`;
  if (abs >= 100) return value.toFixed(0);
  if (abs >= 10) return value.toFixed(1).replace(/\.0$/, '');
  if (abs >= 1) return value.toFixed(2).replace(/0$/, '').replace(/\.$/, '');
  return value.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
}

export function LineChart({
  labels,
  series,
  height = 220,
  yFormat = autoTick,
  yMin,
  yMax,
  yTicks = 4,
  xTickCount = 6,
  ariaLabel,
  showLegend = true,
  showArea = true,
}: LineChartProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);

  const visible = series.filter((s) => s.visible !== false);
  const innerW = W - M.left - M.right;
  const innerH = height - M.top - M.bottom;

  const { yScale, ticks, xPos } = useMemo(() => {
    const all: number[] = [];
    for (const s of visible) {
      for (const v of s.values) if (Number.isFinite(v)) all.push(v);
    }
    const [mn, mx] = all.length ? [Math.min(...all), Math.max(...all)] : [0, 1];
    const { ticks: tk, domain } = niceTicks(mn, mx, yTicks);
    const d0 = yMin ?? domain[0];
    const d1 = yMax ?? domain[1];
    const ys = linearScale([d0, d1], [M.top + innerH, M.top]);
    const n = labels.length;
    const xp = (i: number) => M.left + (n <= 1 ? innerW / 2 : (i / (n - 1)) * innerW);
    return { yScale: ys, ticks: tk, xPos: xp };
  }, [visible, labels.length, yMin, yMax, yTicks, innerH, innerW]);

  const xTickIndices = useMemo(() => {
    const n = labels.length;
    if (n <= xTickCount) return labels.map((_, i) => i);
    const out = new Set<number>();
    for (let k = 0; k < xTickCount; k += 1) out.add(Math.round((k / (xTickCount - 1)) * (n - 1)));
    return Array.from(out).sort((a, b) => a - b);
  }, [labels, xTickCount]);

  const hoverIndex =
    hover === null || labels.length === 0 ? null : Math.min(labels.length - 1, Math.max(0, Math.round(hover)));

  const handleMove = (clientX: number) => {
    const el = wrapRef.current;
    if (!el || labels.length === 0) return;
    const rect = el.getBoundingClientRect();
    const scaleX = W / rect.width;
    const x = (clientX - rect.left) * scaleX;
    const t = (x - M.left) / innerW;
    setHover(Math.max(0, Math.min(1, t)) * (labels.length - 1));
  };

  const tooltipLeftPct = hoverIndex === null ? 0 : (xPos(hoverIndex) / W) * 100;
  const tooltipTopPx =
    hoverIndex === null
      ? 0
      : Math.min(
          height,
          ...visible
            .map((s) => {
              const offset = labels.length - s.values.length;
              const idx = hoverIndex - offset;
              const v = idx >= 0 ? s.values[idx] : undefined;
              return v !== undefined && Number.isFinite(v) ? yScale(v) : height;
            }),
        );

  return (
    <div className="zw-chart" ref={wrapRef}>
      {showLegend ? (
        <ChartLegend
          items={visible.map((s) => ({
            label: s.label,
            color: s.color,
            variant: s.showArea ? 'swatch' : 'line',
          }))}
        />
      ) : null}
      <svg
        viewBox={`0 0 ${W} ${height}`}
        role="img"
        aria-label={ariaLabel}
        style={{ height: 'auto' }}
        onPointerMove={(e) => handleMove(e.clientX)}
        onPointerLeave={() => setHover(null)}
      >
        <defs>
          {visible.map((s) => (
            <linearGradient key={s.id} id={`zw-area-${s.id}`} x1="0" y1="0" x2="0" y2="1">
              {/* Unitless stop offsets (0..1) instead of percentages: percentage SVG lengths
                  make the root <svg> register in Chromium's SVGDocumentExtensions
                  "relative length descendants" set (strong Member<SVGSVGElement>), which
                  retained the entire old page's React tree after SPA unmount. See
                  ZW-3D-COMPATIBILITY-001 P1. Visually identical. */}
              <stop offset="0" stopColor={s.color} stopOpacity={0.22} />
              <stop offset="1" stopColor={s.color} stopOpacity={0.01} />
            </linearGradient>
          ))}
        </defs>

        {/* horizontal grid */}
        {ticks.map((t) => (
          <line
            key={`g-${t}`}
            x1={M.left}
            x2={W - M.right}
            y1={yScale(t)}
            y2={yScale(t)}
            stroke="var(--zw-chart-grid)"
            strokeWidth={1}
          />
        ))}
        {/* y tick labels */}
        {ticks.map((t) => (
          <text
            key={`yl-${t}`}
            x={M.left - 8}
            y={yScale(t) + 3}
            textAnchor="end"
            fontSize={10}
            fill="var(--zw-text-4)"
            fontFamily="var(--zw-font-mono)"
          >
            {yFormat(t)}
          </text>
        ))}
        {/* x tick labels */}
        {xTickIndices.map((i) => (
          <text
            key={`xl-${i}`}
            x={xPos(i)}
            y={height - 8}
            textAnchor={i === 0 ? 'start' : i === labels.length - 1 ? 'end' : 'middle'}
            fontSize={10}
            fill="var(--zw-text-4)"
            fontFamily="var(--zw-font-mono)"
          >
            {labels[i]}
          </text>
        ))}
        {/* x axis */}
        <line
          x1={M.left}
          x2={W - M.right}
          y1={M.top + innerH}
          y2={M.top + innerH}
          stroke="var(--zw-chart-axis)"
          strokeWidth={1}
        />

        {/* series */}
        {visible.map((s) => {
          const offset = labels.length - s.values.length;
          const pts = s.values
            .map((v, idx) => ({ x: xPos(idx + offset), y: yScale(v) }))
            .filter((p) => Number.isFinite(p.y));
          if (pts.length === 0) return null;
          const baseY = M.top + innerH;
          const { line, area } = monotonePath(pts, baseY);
          const single = pts.length === 1;
          return (
            <g key={s.id}>
              {showArea && s.showArea !== false && !s.dashed && pts.length > 1 ? (
                <path d={area} fill={`url(#zw-area-${s.id})`} stroke="none" />
              ) : null}
              {single ? (
                <circle cx={pts[0]!.x} cy={pts[0]!.y} r={3.2} fill={s.color} />
              ) : (
                <path
                  d={s.dashed ? pathFromPoints(pts) : line}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeDasharray={s.dashed ? '5 4' : undefined}
                />
              )}
            </g>
          );
        })}

        {/* hover marker + crosshair */}
        {hoverIndex !== null ? (
          <g>
            <line
              x1={xPos(hoverIndex)}
              x2={xPos(hoverIndex)}
              y1={M.top}
              y2={M.top + innerH}
              stroke="var(--zw-line-strong)"
              strokeWidth={1}
              strokeDasharray="3 3"
            />
            {visible.map((s) => {
              const offset = labels.length - s.values.length;
              const idx = hoverIndex - offset;
              const v = idx >= 0 ? s.values[idx] : undefined;
              if (v === undefined || !Number.isFinite(v)) return null;
              return (
                <circle
                  key={`dot-${s.id}`}
                  cx={xPos(hoverIndex)}
                  cy={yScale(v)}
                  r={4}
                  fill="var(--zw-surface-1)"
                  stroke={s.color}
                  strokeWidth={2}
                />
              );
            })}
          </g>
        ) : null}
      </svg>

      {hoverIndex !== null ? (
        <div
          className="zw-chart-tooltip"
          style={{ left: `${tooltipLeftPct}%`, top: `${Math.max(40, tooltipTopPx - 8)}px` }}
          role="status"
        >
          <div className="zw-chart-tooltip__title">{labels[hoverIndex]}</div>
          {visible.map((s) => {
            const offset = labels.length - s.values.length;
            const idx = hoverIndex - offset;
            const v = idx >= 0 ? s.values[idx] : undefined;
            if (v === undefined || !Number.isFinite(v)) return null;
            return (
              <div key={s.id} className="zw-chart-tooltip__row">
                <span>
                  <span
                    className="zw-legend-swatch"
                    style={{ background: s.color, display: 'inline-block', marginRight: 4 }}
                  />
                  {s.label}
                </span>
                <span>{yFormat(v)}</span>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

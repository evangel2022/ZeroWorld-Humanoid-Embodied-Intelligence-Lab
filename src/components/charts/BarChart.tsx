import { useRef, useState } from 'react';
import { linearScale, niceTicks, formatTick } from './scale';

export interface BarDatum {
  id: string;
  label: string;
  value: number;
  color?: string;
  hint?: string;
}

interface BarChartProps {
  data: BarDatum[];
  height?: number;
  /** Force a zero baseline for signed values (defaults to true if any value is negative). */
  signed?: boolean;
  valueFormat?: (value: number) => string;
  ariaLabel: string;
}

const W = 720;
const M = { top: 18, right: 12, bottom: 34, left: 46 };

export function BarChart({ data, height = 220, signed, valueFormat, ariaLabel }: BarChartProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<string | null>(null);
  const innerW = W - M.left - M.right;
  const innerH = height - M.top - M.bottom;
  const anyNegative = signed ?? data.some((d) => d.value < 0);
  const values = data.map((d) => d.value);
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const { ticks, domain } = niceTicks(min, max, 4);
  const d0 = anyNegative ? Math.min(domain[0], min) : 0;
  const d1 = Math.max(domain[1], max);
  const y = linearScale([d0, d1], [M.top + innerH, M.top]);
  const zeroY = y(0);

  const band = data.length > 0 ? innerW / data.length : innerW;
  const barW = Math.max(8, Math.min(56, band * 0.52));

  const fmt = valueFormat ?? ((v: number) => formatTick(v, (ticks[1] ?? 1) - (ticks[0] ?? 0) || 1));

  return (
    <div className="zw-chart" ref={wrapRef}>
      <svg
        viewBox={`0 0 ${W} ${height}`}
        role="img"
        aria-label={ariaLabel}
        onPointerLeave={() => setHover(null)}
      >
        {ticks
          .filter((t) => t >= d0 - 1e-9 && t <= d1 + 1e-9)
          .map((t) => (
            <g key={`g-${t}`}>
              <line x1={M.left} x2={W - M.right} y1={y(t)} y2={y(t)} stroke="var(--zw-chart-grid)" strokeWidth={1} />
              <text
                x={M.left - 8}
                y={y(t) + 3}
                textAnchor="end"
                fontSize={10}
                fill="var(--zw-text-4)"
                fontFamily="var(--zw-font-mono)"
              >
                {fmt(t)}
              </text>
            </g>
          ))}
        <line
          x1={M.left}
          x2={W - M.right}
          y1={zeroY}
          y2={zeroY}
          stroke="var(--zw-chart-axis)"
          strokeWidth={1}
        />
        {data.map((d, i) => {
          const cx = M.left + band * i + band / 2;
          const x = cx - barW / 2;
          const v = d.value;
          const top = Math.min(y(v), zeroY);
          const h = Math.max(2, Math.abs(y(v) - zeroY));
          const positive = v >= 0;
          return (
            <g key={d.id} onPointerEnter={() => setHover(d.id)}>
              <rect x={cx - band / 2} y={M.top} width={band} height={innerH} fill="transparent" />
              <rect
                x={x}
                y={top}
                width={barW}
                height={h}
                rx={3}
                fill={d.color ?? (positive ? 'var(--zw-chart-1)' : 'var(--zw-chart-5)')}
                opacity={hover === null || hover === d.id ? 0.92 : 0.5}
                style={{ transition: 'opacity 120ms ease' }}
              />
              <text
                x={cx}
                y={positive ? top - 6 : top + h + 12}
                textAnchor="middle"
                fontSize={10}
                fill="var(--zw-text-3)"
                fontFamily="var(--zw-font-mono)"
              >
                {valueFormat ? valueFormat(v) : fmt(v)}
              </text>
              <text
                x={cx}
                y={height - 8}
                textAnchor="middle"
                fontSize={10}
                fill="var(--zw-text-3)"
                fontFamily="var(--zw-font-sans)"
              >
                {d.label}
              </text>
              {hover === d.id && d.hint ? (
                <g>
                  <rect
                    x={Math.max(M.left, Math.min(W - M.right - 150, cx - 75))}
                    y={M.top + 2}
                    width={150}
                    height={22}
                    rx={5}
                    fill="#1a1f29"
                    stroke="var(--zw-line-strong)"
                  />
                  <text
                    x={Math.max(M.left, Math.min(W - M.right - 150, cx - 75)) + 75}
                    y={M.top + 17}
                    textAnchor="middle"
                    fontSize={10}
                    fill="var(--zw-text-2)"
                  >
                    {d.hint}
                  </text>
                </g>
              ) : null}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

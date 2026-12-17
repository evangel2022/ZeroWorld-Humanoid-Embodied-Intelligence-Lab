interface DonutSegment {
  id: string;
  label: string;
  value: number;
  color: string;
}

interface DonutChartProps {
  segments: DonutSegment[];
  centerLabel?: string;
  centerValue?: string;
  size?: number;
  ariaLabel: string;
}

export function DonutChart({ segments, centerLabel, centerValue, size = 132, ariaLabel }: DonutChartProps) {
  const total = segments.reduce((acc, s) => acc + Math.max(0, s.value), 0) || 1;
  const r = 52;
  const c = 2 * Math.PI * r;
  let offset = 0;
  const strokeW = 13;
  return (
    <div className="zw-donut" role="img" aria-label={ariaLabel} style={{ position: 'relative', width: size, height: size, flex: 'none' }}>
      <svg viewBox="0 0 132 132" width={size} height={size} aria-hidden="true" focusable="false">
        <circle cx="66" cy="66" r={r} fill="none" stroke="var(--zw-surface-3)" strokeWidth={strokeW} />
        <g transform="rotate(-90 66 66)">
          {segments.map((s) => {
            const frac = Math.max(0, s.value) / total;
            const dash = frac * c;
            const el = (
              <circle
                key={s.id}
                cx="66"
                cy="66"
                r={r}
                fill="none"
                stroke={s.color}
                strokeWidth={strokeW}
                strokeDasharray={`${dash} ${c - dash}`}
                strokeDashoffset={-offset}
                strokeLinecap="butt"
              />
            );
            offset += dash;
            return el;
          })}
        </g>
      </svg>
      {centerValue ? (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            pointerEvents: 'none',
          }}
        >
          <span style={{ fontFamily: 'var(--zw-font-display)', fontWeight: 620, fontSize: 20, letterSpacing: '-0.02em', color: 'var(--zw-text)', fontVariantNumeric: 'tabular-nums' }}>
            {centerValue}
          </span>
          {centerLabel ? <span style={{ fontSize: 10, color: 'var(--zw-text-4)', marginTop: 2 }}>{centerLabel}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

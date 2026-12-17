interface RoundMeterProps {
  /** 0..1 fraction. */
  value: number;
  label?: string;
  sublabel?: string;
  size?: number;
  color?: string;
}

/** Thin radial progress meter used for preview run completion. */
export function RoundMeter({ value, label, sublabel, size = 76, color = 'var(--zw-accent)' }: RoundMeterProps) {
  const pct = Math.min(1, Math.max(0, value));
  const r = 30;
  const c = 2 * Math.PI * r;
  const dash = pct * c;
  return (
    <div style={{ position: 'relative', width: size, height: size, flex: 'none' }}>
      <svg viewBox="0 0 76 76" width={size} height={size} aria-hidden="true">
        <circle cx="38" cy="38" r={r} fill="none" stroke="var(--zw-surface-3)" strokeWidth="5" />
        <circle
          cx="38"
          cy="38"
          r={r}
          fill="none"
          stroke={color}
          strokeWidth="5"
          strokeLinecap="round"
          strokeDasharray={`${dash} ${c - dash}`}
          transform="rotate(-90 38 38)"
        />
      </svg>
      <div
        style={{
          position: 'absolute',
          inset: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 1,
        }}
      >
        <span
          style={{
            fontFamily: 'var(--zw-font-display)',
            fontSize: 17,
            fontWeight: 620,
            color: 'var(--zw-text)',
            letterSpacing: '-0.02em',
            fontVariantNumeric: 'tabular-nums',
            lineHeight: 1,
          }}
        >
          {label ?? `${Math.round(pct * 100)}%`}
        </span>
        {sublabel ? (
          <span style={{ fontSize: 9.5, color: 'var(--zw-text-4)', letterSpacing: '0.04em', textTransform: 'uppercase' }}>
            {sublabel}
          </span>
        ) : null}
      </div>
    </div>
  );
}

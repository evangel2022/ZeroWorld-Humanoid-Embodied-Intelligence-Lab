import { linearScale, pathFromPoints } from './scale';

interface SparklineProps {
  values: number[];
  color?: string;
  width?: number;
  height?: number;
  filled?: boolean;
  ariaLabel?: string;
}

export function Sparkline({
  values,
  color = 'var(--zw-accent)',
  width = 96,
  height = 28,
  filled = true,
  ariaLabel,
}: SparklineProps) {
  if (values.length < 2) {
    return <svg className="zw-sparkline" viewBox={`0 0 ${width} ${height}`} width={width} height={height} aria-label={ariaLabel} role="img" />;
  }
  const min = Math.min(...values);
  const max = Math.max(...values);
  const pad = (max - min) * 0.15 || 1;
  const y = linearScale([min - pad, max + pad], [height - 2, 2]);
  const x = (i: number) => (i / (values.length - 1)) * width;
  const pts = values.map((v, i) => ({ x: x(i), y: y(v) }));
  const line = pathFromPoints(pts);
  const area = `${line} L ${width} ${height} L 0 ${height} Z`;
  return (
    <svg className="zw-sparkline" viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" aria-label={ariaLabel}>
      {filled ? <path d={area} fill={color} opacity={0.12} /> : null}
      <path d={line} fill="none" stroke={color} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export interface LegendItem {
  label: string;
  color: string;
  variant?: 'swatch' | 'line';
}

export function ChartLegend({ items }: { items: LegendItem[] }) {
  return (
    <div className="zw-chart__legend" data-testid="chart-legend">
      {items.map((item) => (
        <span key={item.label} className="zw-legend-item">
          <span
            className={`zw-legend-swatch${item.variant === 'line' ? ' zw-legend-swatch--line' : ''}`}
            style={{ background: item.color }}
          />
          {item.label}
        </span>
      ))}
    </div>
  );
}

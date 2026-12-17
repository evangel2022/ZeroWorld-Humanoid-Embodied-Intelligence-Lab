import type { ReactNode } from 'react';
import { Box, Camera, Crosshair, Scan } from 'lucide-react';
import type { CameraPreset } from '../../lib/types';

/** Camera axis gizmo shown in the bottom-right of the 3D viewport. */
export function CameraGizmo({ camera, zoom }: { camera: string; zoom: number }) {
  return (
    <div className="zw-gizmo" aria-hidden="true" data-testid="camera-gizmo">
      <span title="X axis">
        <i style={{ background: '#e56a6a' }} />X
      </span>
      <span title="Y axis">
        <i style={{ background: '#4cc38a' }} />Y
      </span>
      <span title="Z axis">
        <i style={{ background: '#6b8afd' }} />Z
      </span>
      <span className="zw-gizmo__meta">
        {camera} · {zoom.toFixed(1)}×
      </span>
    </div>
  );
}

/** Camera preset buttons shared by every 3D viewport consumer. */
export function CameraPresetButtons({
  value,
  onChange,
}: {
  value: CameraPreset;
  onChange: (camera: CameraPreset) => void;
}) {
  const presets: { id: CameraPreset; label: string; icon: ReactNode }[] = [
    { id: 'front', label: 'Front', icon: <Scan aria-hidden="true" /> },
    { id: 'side', label: 'Side', icon: <Crosshair aria-hidden="true" /> },
    { id: 'top', label: 'Top', icon: <Camera aria-hidden="true" /> },
    { id: 'iso', label: 'Iso', icon: <Box aria-hidden="true" /> },
  ];
  return (
    <div className="zw-segmented" role="group" aria-label="Camera presets">
      {presets.map((p) => (
        <button
          key={p.id}
          type="button"
          className={`zw-segmented__btn${value === p.id ? ' is-active' : ''}`}
          aria-pressed={value === p.id}
          onClick={() => onChange(p.id)}
        >
          {p.icon}
          {p.label}
        </button>
      ))}
    </div>
  );
}

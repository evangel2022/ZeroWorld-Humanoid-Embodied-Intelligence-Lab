/* ==========================================================================
   ZW-3D-PERFORMANCE-001 · P2 code-split entry for the shared 3D viewport.

   This module is intentionally light: it contains NO three.js imports. It
   renders a same-size placeholder and lazily imports the WebGL implementation
   (`RobotViewportSurface` -> `three/h1Scene` -> three.js + GLTFLoader +
   MeshoptDecoder) only when a viewport actually mounts. Pages without a 3D
   viewport (Training Center / Evaluation Center / Experiments) therefore never
   download or initialise the 3D engine.
   ========================================================================== */
import { Component, Suspense, lazy, useMemo, useState } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { Box, Maximize2 } from 'lucide-react';
import type { CameraPreset, EnvironmentConfig, RobotJoint } from '../../lib/types';
import { HUMANOID_MODEL_LABEL, HUMANOID_MODEL_URL } from './humanoidModel';
import type { H1SceneStats } from './humanoidModel';
import type { ViewportMode } from './RobotViewportSurface';

export { HUMANOID_MODEL_URL, HUMANOID_MODEL_LABEL } from './humanoidModel';
export type { ViewportMode } from './RobotViewportSurface';
export type { H1SceneStats } from './humanoidModel';

/**
 * Lazy surface factory. A NEW lazy component is created per retry attempt so a
 * transient network failure while fetching the 3D chunk can be retried
 * (React.lazy caches a rejected import promise for the same component object).
 */
function makeLazySurface() {
  return lazy(async () => {
    const mod = await import('./RobotViewportSurface');
    return { default: mod.RobotViewportSurface };
  });
}

/**
 * Error boundary for the lazily-imported 3D chunk (network interruption / chunk
 * 404 / chunk parse failure). Without it a failed dynamic import would tear
 * down the whole page; instead the viewport shows an explicit error state with
 * a Retry button (P5: network interruption of the 3D engine).
 */
class ChunkErrorBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  componentDidCatch(error: Error, info: ErrorInfo): void {
    // Diagnostics only: this path is reached only when the 3D chunk really failed to load.
    console.warn('[viewport] 3D engine chunk failed to load:', error.message, info.componentStack ?? '');
  }
  render() {
    if (this.state.failed) return this.props.fallback;
    return this.props.children;
  }
}

export interface ProfessionalHumanoidViewportProps {
  mode?: ViewportMode;
  joints: RobotJoint[];
  camera: CameraPreset;
  zoom: number;
  onZoomChange: (zoom: number) => void;
  onCameraChange?: (camera: CameraPreset) => void;
  onResetView?: () => void;
  showGrid?: boolean;
  onToggleGrid?: () => void;
  showLabels?: boolean;
  onToggleLabels?: () => void;
  env?: EnvironmentConfig | null;
  selectedJoint?: string | null;
  onSelectJoint?: (name: string) => void;
  height?: number;
  topLeft?: ReactNode;
  topRight?: ReactNode;
  bottomLeft?: ReactNode;
  bottomRight?: ReactNode;
  className?: string;
  testId?: string;
  modelUrl?: string;
  modelLabel?: string;
  onStats?: (stats: H1SceneStats) => void;
  /** DSH-ZW-DYNAMIC-BALANCE-001 · MuJoCo pelvis → GLB root pose. */
  rootPose?: import('../../lib/physicsSync').RootPoseThree | null;
  /** DSH-ZW-DYNAMIC-BALANCE-001 · estimate overlay markers. */
  overlay?: import('../../lib/physicsSync').PhysicsOverlay | null;
}

/**
 * Same viewport contract/DOM as the real surface, shown only while the 3D
 * chunk is being fetched (keeps the layout stable - no white flash / layout
 * shift when the WebGL surface mounts).
 */
function SurfacePlaceholder({
  mode,
  height,
  testId,
  className,
  topLeft,
  bottomLeft,
  bottomRight,
  modelLabel,
  camera,
  env,
  joints,
  modelUrl,
  state = 'loading',
  errorDetail,
  onRetry,
}: {
  mode: ViewportMode;
  height: number;
  testId: string;
  className: string;
  topLeft?: ReactNode;
  bottomLeft?: ReactNode;
  bottomRight?: ReactNode;
  modelLabel: string;
  camera: CameraPreset;
  env: EnvironmentConfig | null;
  joints: RobotJoint[];
  modelUrl: string;
  state?: 'loading' | 'error';
  errorDetail?: string;
  onRetry?: () => void;
}) {
  const viewLabel = camera.toUpperCase();
  const isError = state === 'error';
  return (
    <div
      className={`zw-viewport zw-viewport--3d zw-viewport--${mode} ${className}`}
      data-testid={testId}
      data-mode={mode}
      data-camera={camera}
      data-zoom="1.00"
      data-model-state={state}
      data-model-url={modelUrl}
      data-model-label={modelLabel}
      data-joint-count={joints.length}
      data-terrain={env?.terrain ?? 'flat'}
      data-surface="placeholder"
      style={{ height }}
      role="application"
      aria-label={isError ? '3D humanoid robot viewport — engine failed to load' : '3D humanoid robot viewport loading'}
    >
      <div className="zw-viewport__grid" aria-hidden="true" />
      <div className="zw-viewport__top">
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <span className="zw-viewport__tag" data-testid="viewport-view-tag">
            <Box aria-hidden="true" />
            {modelLabel} · {viewLabel}
          </span>
          {topLeft}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <div className="zw-viewport__tools" role="toolbar" aria-label="Viewport camera controls">
            <button type="button" className="zw-viewport__tool" aria-label="Toggle fullscreen" disabled>
              <Maximize2 aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
      <div className="zw-viewport__scene zw-viewport__scene--3d">
        {isError ? (
          <div className="zw-j3d-state zw-j3d-state--error" data-testid="robot-3d-chunk-error" role="alert">
            <div className="zw-j3d-state__title">3D engine failed to load</div>
            <div className="zw-j3d-state__desc">{errorDetail ?? 'The 3D chunk could not be loaded (network interruption?).'}</div>
            {onRetry ? (
              <button type="button" className="zw-btn zw-btn--sm zw-btn--default" onClick={onRetry}>
                Retry
              </button>
            ) : null}
          </div>
        ) : (
          <div className="zw-j3d-state" data-testid="robot-3d-loading" role="status">
            <div className="zw-j3d-state__spinner" aria-hidden="true" />
            <div className="zw-j3d-state__title">Loading 3D engine &amp; Unitree H1 model…</div>
            <div className="zw-j3d-state__desc">WebGL chunk is fetched on demand — only pages with a 3D viewport load it.</div>
          </div>
        )}
      </div>
      <div className="zw-viewport__bottom zw-viewport__bottom--3d">
        <span className="zw-viewport__hint zw-viewport__hint--3d">{isError ? '3D engine unavailable' : 'loading 3D engine…'}</span>
        <div className="zw-viewport__bottom-row">
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, minWidth: 0 }}>{bottomLeft}</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 'none' }}>
            {bottomRight}
            <span className="zw-viewport__status-tag" data-testid="robot-3d-status" data-state={state}>
              {isError ? '3D engine load failed' : 'Loading model…'}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Shared professional 3D humanoid viewport (public entry).
 * Lazily loads the WebGL surface; renders a same-size placeholder meanwhile.
 * If the chunk fails to load (network interruption), an explicit error state
 * with Retry is shown instead of tearing down the page.
 */
export function ProfessionalHumanoidViewport(props: ProfessionalHumanoidViewportProps) {
  const {
    mode = 'sim',
    joints,
    camera,
    height = 540,
    env = null,
    topLeft,
    bottomLeft,
    bottomRight,
    modelUrl = HUMANOID_MODEL_URL,
    modelLabel = HUMANOID_MODEL_LABEL,
    className = '',
    testId = 'robot-viewport-3d',
  } = props;

  // Fresh lazy component per retry attempt (a rejected React.lazy is cached per component).
  const [attempt, setAttempt] = useState(0);
  const LazySurface = useMemo(() => makeLazySurface(), [attempt]);

  // The placeholder has the same dimensions / DOM contract as the real surface,
  // so there is no white flash or layout shift while the 3D chunk is fetched.
  const fallback = useMemo(
    () => (
      <SurfacePlaceholder
        mode={mode}
        height={height}
        testId={testId}
        className={className}
        topLeft={topLeft}
        bottomLeft={bottomLeft}
        bottomRight={bottomRight}
        modelLabel={modelLabel}
        camera={camera}
        env={env}
        joints={joints}
        modelUrl={modelUrl}
      />
    ),
    [mode, height, testId, className, topLeft, bottomLeft, bottomRight, modelLabel, camera, env, joints, modelUrl],
  );
  const chunkError = useMemo(
    () => (
      <SurfacePlaceholder
        mode={mode}
        height={height}
        testId={testId}
        className={className}
        topLeft={topLeft}
        bottomLeft={bottomLeft}
        bottomRight={bottomRight}
        modelLabel={modelLabel}
        camera={camera}
        env={env}
        joints={joints}
        modelUrl={modelUrl}
        state="error"
        errorDetail="The 3D engine chunk failed to load (network interruption?)."
        onRetry={() => setAttempt((a) => a + 1)}
      />
    ),
    [mode, height, testId, className, topLeft, bottomLeft, bottomRight, modelLabel, camera, env, joints, modelUrl],
  );
  return (
    <ChunkErrorBoundary key={attempt} fallback={chunkError}>
      <Suspense fallback={fallback}>
        <LazySurface {...props} />
      </Suspense>
    </ChunkErrorBoundary>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Box, Grid3x3, Eye, EyeOff, Maximize2, RotateCcw } from 'lucide-react';
import type { CameraPreset, EnvironmentConfig, RobotJoint } from '../../lib/types';
import { createH1Scene, CAMERA_PRESETS, type H1SceneController, type ModelState } from './three/h1Scene';
import type { PhysicsOverlay, RootPoseThree } from '../../lib/physicsSync';
import type { H1SceneStats } from './humanoidModel';
import { HUMANOID_MODEL_LABEL, HUMANOID_MODEL_URL } from './humanoidModel';
import { CameraGizmo } from './ViewportChrome';

/**
 * Shared viewport display modes:
 *  - `sim`     full Simulation Lab viewport: joint picking, labels, 1–4 camera keys, full chrome
 *  - `compact` Dashboard / Experiment Detail preview: orbit + zoom + reset, no joint picking
 *  - `env`     Environment Studio preview: same robot on real 3D terrain geometry
 */
export type ViewportMode = 'sim' | 'compact' | 'env';

export interface RobotViewportSurfaceProps {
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
  /** DSH-ZW-DYNAMIC-BALANCE-001 · MuJoCo pelvis → GLB root pose (null = rest pose). */
  rootPose?: RootPoseThree | null;
  /** DSH-ZW-DYNAMIC-BALANCE-001 · estimate overlay: CoM / CoP / capture point / support / feet. */
  overlay?: PhysicsOverlay | null;
}

/**
 * Professional 3D humanoid viewport (Three.js + WebGL + GLB).
 * Single shared renderer used by Dashboard, Simulation Lab, Environment Studio and
 * Experiment Detail: same Unitree H1 asset, same 19-DoF joint definition, same
 * materials / lighting / camera presets / wheel behaviour / resource disposal.
 */
export function RobotViewportSurface({
  mode = 'sim',
  joints,
  camera,
  zoom,
  onZoomChange,
  onCameraChange,
  onResetView,
  showGrid = true,
  onToggleGrid,
  showLabels = false,
  onToggleLabels,
  env = null,
  selectedJoint = null,
  onSelectJoint,
  height = 540,
  topLeft,
  topRight,
  bottomLeft,
  bottomRight,
  className = '',
  testId = 'robot-viewport-3d',
  modelUrl = HUMANOID_MODEL_URL,
  modelLabel = HUMANOID_MODEL_LABEL,
  onStats,
  rootPose = null,
  overlay = null,
}: RobotViewportSurfaceProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const controllerRef = useRef<H1SceneController | null>(null);
  const [modelState, setModelState] = useState<ModelState>('loading');
  const [stateDetail, setStateDetail] = useState<string | null>(null);
  const [stats, setStats] = useState<H1SceneStats | null>(null);
  const [terrainInfo, setTerrainInfo] = useState<{
    terrain: string;
    slopeDeg: number;
    groundSize: number;
    steps: number;
    roughness: number;
    vertices: number;
    triangles: number;
    standTiltZ: number;
    standTiltX: number;
  } | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [retryTick, setRetryTick] = useState(0);

  const jointsRef = useRef(joints);
  jointsRef.current = joints;
  const envRef = useRef(env);
  envRef.current = env;
  const selectedRef = useRef(selectedJoint);
  selectedRef.current = selectedJoint;
  const onZoomRef = useRef(onZoomChange);
  onZoomRef.current = onZoomChange;
  const onSelectRef = useRef(onSelectJoint);
  onSelectRef.current = onSelectJoint;
  const onStatsRef = useRef(onStats);
  onStatsRef.current = onStats;
  const rootPoseRef = useRef(rootPose);
  rootPoseRef.current = rootPose;
  const overlayRef = useRef(overlay);
  overlayRef.current = overlay;

  const interactive = mode === 'sim';
  const canPick = interactive || Boolean(onSelectJoint);

  /* --- create the WebGL scene once per mount (and on retry) --- */
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    setModelState('loading');
    setStateDetail(null);
    setStats(null);
    let disposed = false;
    const controller = createH1Scene(canvas, {
      modelUrl,
      showGrid,
      showLabels,
      selectedJoint,
      onJointPick: canPick ? (name) => onSelectRef.current?.(name) : undefined,
      onState: (state, detail) => {
        if (disposed) return;
        setModelState(state);
        setStateDetail(detail ?? null);
      },
      onStats: (s) => {
        if (disposed) return;
        setStats(s);
        onStatsRef.current?.(s);
      },
      onZoomFromWheel: (z) => onZoomRef.current(z),
    });
    controllerRef.current = controller;
    // Apply initial props then load.
    controller.setJoints(jointsRef.current);
    controller.setShowGrid(showGrid);
    controller.setShowLabels(showLabels);
    controller.setSelectedJoint(selectedJoint);
    controller.setEnv(env);
    setTerrainInfo(controller.getInfo().terrain);
    controller.load().then(() => {
      if (disposed) return;
      controller.setJoints(jointsRef.current);
      controller.setCameraPreset(camera);
      controller.setZoom(zoom);
      controller.setSelectedJoint(selectedJoint);
      controller.setEnv(envRef.current);
      controller.setRootPose(rootPoseRef.current);
      controller.setOverlay(overlayRef.current);
      setTerrainInfo(controller.getInfo().terrain);
    });
    return () => {
      disposed = true;
      // Full GPU resource release: renderer, geometries, materials, textures, env RT, listeners.
      controller.dispose();
      controllerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retryTick, modelUrl]);

  /* --- react to prop changes --- */
  useEffect(() => {
    controllerRef.current?.setJoints(joints);
  }, [joints]);

  useEffect(() => {
    controllerRef.current?.setSelectedJoint(selectedJoint);
  }, [selectedJoint]);

  useEffect(() => {
    controllerRef.current?.setShowGrid(showGrid);
  }, [showGrid]);

  useEffect(() => {
    controllerRef.current?.setShowLabels(showLabels);
  }, [showLabels]);

  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    controller.setEnv(env);
    setTerrainInfo(controller.getInfo().terrain);
  }, [env]);

  useEffect(() => {
    controllerRef.current?.setCameraPreset(camera);
  }, [camera]);

  useEffect(() => {
    controllerRef.current?.setZoom(zoom);
  }, [zoom]);

  useEffect(() => {
    controllerRef.current?.setRootPose(rootPose);
  }, [rootPose]);

  useEffect(() => {
    controllerRef.current?.setOverlay(overlay);
  }, [overlay]);

  /* --- fullscreen --- */
  const toggleFullscreen = useCallback(() => {
    const el = viewportRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      el.requestFullscreen?.().catch(() => setFullscreen(true));
      setFullscreen(true);
    } else {
      document.exitFullscreen?.().catch(() => undefined);
      setFullscreen(false);
    }
  }, []);
  useEffect(() => {
    const onFs = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  /* --- keyboard shortcuts inside the viewport (sim mode): 1-4 presets, R reset, +/- zoom --- */
  const onKeyDown = (e: React.KeyboardEvent) => {
    // Keys handled by the focused 3D viewport must not bubble to the app-level
    // number-key page shortcuts (AppShell listens on window for 1..6). Pressing
    // "1–4" inside the viewport = camera presets; outside (body focus) = navigation.
    if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      e.stopPropagation();
      onZoomChange(Math.min(2.4, Math.round((zoom + 0.1) * 100) / 100));
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      e.stopPropagation();
      onZoomChange(Math.max(0.65, Math.round((zoom - 0.1) * 100) / 100));
    } else if (e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      e.stopPropagation();
      onResetView?.();
    } else if (interactive && (e.key === '1' || e.key === '2' || e.key === '3' || e.key === '4')) {
      e.preventDefault();
      e.stopPropagation();
      const presets: CameraPreset[] = ['front', 'side', 'top', 'iso'];
      const p = presets[Number(e.key) - 1];
      if (p) onCameraChange?.(p);
    }
  };

  const viewLabel = CAMERA_PRESETS[camera]?.label ?? camera.toUpperCase();
  const statusTag =
    modelState === 'loading'
      ? 'Loading model…'
      : modelState === 'error'
        ? 'Model load failed'
        : modelState === 'unavailable'
          ? 'WebGL unavailable'
          : '3D ready';
  const hint =
    mode === 'sim'
      ? 'drag to orbit · right-drag to pan · scroll to zoom · 1–4 cameras · R reset'
      : 'drag to orbit · right-drag to pan · scroll to zoom';
  const terrainAttr = env?.terrain ?? 'flat';

  return (
    <div
      ref={viewportRef}
      className={`zw-viewport zw-viewport--3d zw-viewport--${mode} ${className}`}
      data-testid={testId}
      data-mode={mode}
      data-camera={camera}
      data-camera-label={viewLabel}
      data-zoom={zoom.toFixed(2)}
      data-model-state={modelState}
      data-model-url={modelUrl}
      data-model-label={modelLabel}
      data-joint-count={joints.length}
      data-terrain={terrainAttr}
      data-terrain-kind={terrainInfo?.terrain ?? ''}
      data-terrain-steps={terrainInfo?.steps ?? 0}
      data-terrain-vertices={terrainInfo?.vertices ?? 0}
      data-terrain-tiltz={terrainInfo ? terrainInfo.standTiltZ.toFixed(4) : ''}
      data-webgl={modelState === 'unavailable' ? 'unavailable' : 'webgl'}
      data-load-ms={stats?.loadMs ?? ''}
      data-fps={stats?.fps ?? ''}
      data-frame-ms={stats?.frameMs ?? ''}
      data-init-ms={stats?.initMs ?? ''}
      data-renderer-init-ms={stats?.rendererInitMs ?? ''}
      data-draw-calls={stats?.drawCalls ?? ''}
      data-triangles={stats?.triangles ?? ''}
      data-geometries={stats?.geometries ?? ''}
      data-textures={stats?.textures ?? ''}
      data-webgl-label={stats?.webgl ?? ''}
      style={fullscreen ? { borderRadius: 0, border: 'none', height: '100vh' } : { height }}
      tabIndex={0}
      role="application"
      aria-label="3D humanoid robot viewport. Drag to rotate, right-drag to pan, scroll to zoom, keys 1-4 select camera, R resets view."
      onKeyDown={onKeyDown}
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
          {topRight}
          <div className="zw-viewport__tools" role="toolbar" aria-label="Viewport camera controls">
            <button
              type="button"
              className="zw-viewport__tool"
              aria-label="Reset camera"
              data-tip="Reset view (R)"
              onClick={() => onResetView?.()}
            >
              <RotateCcw aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`zw-viewport__tool${showGrid ? ' is-active' : ''}`}
              aria-label="Toggle grid"
              aria-pressed={showGrid}
              data-tip="Toggle grid"
              onClick={onToggleGrid}
            >
              <Grid3x3 aria-hidden="true" />
            </button>
            {onToggleLabels ? (
              <button
                type="button"
                className={`zw-viewport__tool${showLabels ? ' is-active' : ''}`}
                aria-label="Toggle joint labels"
                aria-pressed={showLabels}
                data-tip="Joint labels"
                onClick={onToggleLabels}
              >
                {showLabels ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
              </button>
            ) : null}
            <button
              type="button"
              className="zw-viewport__tool"
              aria-label="Toggle fullscreen"
              data-tip="Fullscreen"
              onClick={toggleFullscreen}
            >
              <Maximize2 aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      <div className="zw-viewport__scene zw-viewport__scene--3d">
        {/* key={retryTick}: Retry must mount a FRESH <canvas>. dispose() calls
            forceContextLoss(), and a context-lost canvas cannot host a new
            WebGLRenderer (three fails with "Cannot read properties of null
            (reading 'precision')") — the old canvas is discarded instead. */}
        <canvas key={retryTick} ref={canvasRef} className="zw-viewport__canvas" data-testid="robot-3d-canvas" />

        {modelState === 'loading' && (
          <div className="zw-j3d-state" data-testid="robot-3d-loading" role="status">
            <div className="zw-j3d-state__spinner" aria-hidden="true" />
            <div className="zw-j3d-state__title">Loading Unitree H1 3D model…</div>
            <div className="zw-j3d-state__desc">GLB mesh + MJCF joint hierarchy (21 meshes, 286k triangles).</div>
          </div>
        )}
        {modelState === 'error' && (
          <div className="zw-j3d-state zw-j3d-state--error" data-testid="robot-3d-error" role="alert">
            <div className="zw-j3d-state__title">3D model failed to load</div>
            <div className="zw-j3d-state__desc">{stateDetail ?? 'The GLB asset could not be loaded.'}</div>
            <button type="button" className="zw-btn zw-btn--sm zw-btn--default" onClick={() => setRetryTick((t) => t + 1)}>
              Retry
            </button>
          </div>
        )}
        {modelState === 'unavailable' && (
          <div className="zw-j3d-state zw-j3d-state--warn" data-testid="robot-3d-unavailable" role="alert">
            <div className="zw-j3d-state__title">WebGL is not available</div>
            <div className="zw-j3d-state__desc">
              The 3D viewport requires WebGL. Enable hardware acceleration or use a WebGL-capable browser to view the
              humanoid robot model. {stateDetail}
            </div>
          </div>
        )}
      </div>

      <div className="zw-viewport__bottom zw-viewport__bottom--3d">
        <span className="zw-viewport__hint zw-viewport__hint--3d">{hint}</span>
        <div className="zw-viewport__bottom-row">
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, minWidth: 0 }}>{bottomLeft}</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 'none' }}>
            {bottomRight}
            <span
              className="zw-viewport__status-tag"
              data-testid="robot-3d-status"
              data-state={modelState}
              title={stats ? `${stats.triangles.toLocaleString('en-US')} triangles · GLB ${modelUrl}` : statusTag}
            >
              {stats && modelState === 'ready' ? `${stats.fps} fps · ${stats.loadMs} ms` : statusTag}
            </span>
            <CameraGizmo camera={camera} zoom={zoom} />
          </div>
        </div>
      </div>
    </div>
  );
}

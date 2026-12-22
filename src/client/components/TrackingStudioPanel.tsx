import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Crosshair,
  Diamond,
  Link2,
  Loader2,
  MapPin,
  PenTool,
  Play,
  Scan,
  Trash2,
  Unlink2,
  Wrench,
} from 'lucide-react';
import {
  defaultAdjustmentLayerConfig,
  defaultColorCorrection,
  defaultLayerMask,
  defaultProColorGrading,
  defaultTrackParentingLink,
} from '../../core/editing/commands';
import { defaultBezierMaskPoints } from '../../core/editing/maskEngine';
import { evaluateMotionTrackAtTime } from '../../core/tracking';
import type {
  MotionTrack,
  MotionTrackMode,
  PlanarQuad,
  TimelineClip,
  TrackParentingLink,
} from '../../core/types';
import { runMotionTracking } from '../api';
import { BezierMaskEditor } from './inspector/BezierMaskEditor';

interface TrackingStudioPanelProps {
  projectId: string;
  playheadSec: number;
  selectedClip: TimelineClip | null;
  visualClips: TimelineClip[];
  motionTracks: MotionTrack[];
  onSelectClip: (clipId: string) => void;
  onUpdateClip: (clipId: string, patch: Partial<TimelineClip>, label: string) => void;
  onUpsertMotionTrack: (track: MotionTrack, label?: string) => void;
  onDeleteMotionTrack: (trackId: string) => void;
  onUpsertManualAnchor: (trackId: string, timeSec: number, x: number, y: number) => void;
  onRepairDegradedSegments: (trackId: string) => void;
  onUpsertClipMaskKeyframe: (clipId: string, timeSec: number) => void;
  onRemoveClipMaskKeyframe: (clipId: string, keyframeId: string) => void;
  onSeek: (sec: number) => void;
  onError?: (msg: string) => void;
  onInfo?: (msg: string) => void;
}

type StudioSubTab = 'tracker' | 'clip_mask';

const DEFAULT_QUAD: PlanarQuad = [
  { x: 0.35, y: 0.35 },
  { x: 0.65, y: 0.35 },
  { x: 0.65, y: 0.65 },
  { x: 0.35, y: 0.65 },
];

function quadBoundingBox(quad: PlanarQuad) {
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const p of quad) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return {
    x: (minX + maxX) / 2,
    y: (minY + maxY) / 2,
    width: Math.max(0.06, maxX - minX),
    height: Math.max(0.06, maxY - minY),
  };
}

function formatFailureReason(reason?: string): string {
  switch (reason) {
    case 'low_texture':
      return 'Baja textura en la región';
    case 'low_confidence':
      return 'Correlación visual baja';
    case 'high_reprojection_error':
      return 'Error de reproyección alto';
    case 'insufficient_inliers':
      return 'Inliers RANSAC insuficientes';
    case 'out_of_bounds':
      return 'Fuera de encuadre';
    default:
      return 'Degradación detectada';
  }
}

function getTrackOverallStatus(track: MotionTrack): 'good' | 'degraded' | 'failed' {
  const q = track.quality;
  if (!q || q.frameCount === 0) return 'degraded';
  if (q.lostFrames > q.frameCount * 0.4) return 'failed';
  if (q.lostFrames > 0 || q.degradedFrames > 0) return 'degraded';
  return 'good';
}

export const TrackingStudioPanel: React.FC<TrackingStudioPanelProps> = ({
  projectId,
  playheadSec,
  selectedClip,
  visualClips,
  motionTracks,
  onSelectClip,
  onUpdateClip,
  onUpsertMotionTrack,
  onDeleteMotionTrack,
  onUpsertManualAnchor,
  onRepairDegradedSegments,
  onUpsertClipMaskKeyframe,
  onRemoveClipMaskKeyframe,
  onSeek,
  onError,
  onInfo,
}) => {
  const [subTab, setSubTab] = useState<StudioSubTab>('tracker');
  const [mode, setMode] = useState<MotionTrackMode>('point');
  const [trackName, setTrackName] = useState('');
  const [refBox, setRefBox] = useState({ x: 0.5, y: 0.5, width: 0.22, height: 0.22 });
  const [refQuad, setRefQuad] = useState<PlanarQuad>(DEFAULT_QUAD);
  const [searchRadiusNorm, setSearchRadiusNorm] = useState(0.14);
  const [sampleFps, setSampleFps] = useState(12);
  const [running, setRunning] = useState(false);
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(
    motionTracks[0]?.id ?? null
  );
  const [draggingQuadIdx, setDraggingQuadIdx] = useState<number | null>(null);
  const [draggingCenter, setDraggingCenter] = useState(false);
  const [anchorX, setAnchorX] = useState(0.5);
  const [anchorY, setAnchorY] = useState(0.5);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const targetClip = useMemo(() => {
    if (
      selectedClip &&
      (selectedClip.kind === 'video' ||
        selectedClip.kind === 'image' ||
        selectedClip.kind === 'adjustment')
    ) {
      return selectedClip;
    }
    return visualClips[0] ?? null;
  }, [selectedClip, visualClips]);

  const trackableVideoClips = useMemo(
    () => visualClips.filter((c) => c.kind === 'video' || c.kind === 'image'),
    [visualClips]
  );

  const sourceClipForTracking = useMemo(() => {
    if (targetClip && (targetClip.kind === 'video' || targetClip.kind === 'image')) {
      return targetClip;
    }
    return trackableVideoClips[0] ?? null;
  }, [targetClip, trackableVideoClips]);

  const activeTrack = useMemo(() => {
    if (selectedTrackId) {
      const found = motionTracks.find((t) => t.id === selectedTrackId);
      if (found) return found;
    }
    return motionTracks[0] ?? null;
  }, [motionTracks, selectedTrackId]);

  const evaluatedSample = useMemo(
    () => (activeTrack ? evaluateMotionTrackAtTime(activeTrack, playheadSec) : null),
    [activeTrack, playheadSec]
  );

  const clipLocalSec = targetClip
    ? Math.max(
        0,
        Math.min(
          targetClip.durationSec,
          Math.round((playheadSec - targetClip.startSec) * 100) / 100
        )
      )
    : 0;

  const handleRunTracking = async () => {
    if (!sourceClipForTracking) {
      onError?.('Añade y selecciona un clip de vídeo para ejecutar tracking 2D.');
      return;
    }
    setRunning(true);
    try {
      const effectiveBox = mode === 'planar' ? quadBoundingBox(refQuad) : refBox;
      const resp = await runMotionTracking(projectId, {
        clipId: sourceClipForTracking.id,
        mode,
        name: trackName.trim() || undefined,
        referenceBox: effectiveBox,
        referenceQuad: mode === 'planar' ? refQuad : undefined,
        searchRadiusNorm,
        sampleFps,
        saveToProject: false,
      });
      onUpsertMotionTrack(
        resp.track,
        `Tracking ${mode === 'planar' ? 'Planar' : '2D'} "${resp.track.name}"`
      );
      setSelectedTrackId(resp.track.id);
      setTrackName('');
      const q = resp.track.quality;
      const overall = getTrackOverallStatus(resp.track);
      onInfo?.(
        `Tracking completado (${resp.analyzedFrames} fotogramas): confianza ${Math.round((q?.avgConfidence ?? 0) * 100)}%, error medio ${(q?.avgReprojectionErrorPx ?? 0).toFixed(2)} px (${overall}).`
      );
    } catch (err) {
      onError?.(err instanceof Error ? err.message : 'Error al ejecutar tracking 2D.');
    } finally {
      setRunning(false);
    }
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!svgRef.current) return;
    if (draggingQuadIdx === null && !draggingCenter) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = Math.max(0.04, Math.min(0.96, Math.round(((e.clientX - rect.left) / rect.width) * 1000) / 1000));
    const ny = Math.max(0.04, Math.min(0.96, Math.round(((e.clientY - rect.top) / rect.height) * 1000) / 1000));

    if (draggingQuadIdx !== null) {
      setRefQuad((prev) => {
        const next = prev.map((pt, idx) => (idx === draggingQuadIdx ? { x: nx, y: ny } : pt)) as PlanarQuad;
        return next;
      });
      return;
    }
    if (draggingCenter) {
      setRefBox((prev) => ({ ...prev, x: nx, y: ny }));
      setAnchorX(nx);
      setAnchorY(ny);
    }
  };

  const updateClipTransformTrackLink = (link?: TrackParentingLink) => {
    if (!targetClip) return;
    onUpdateClip(
      targetClip.id,
      { transformTrackLink: link },
      link ? 'Acoplar transformación de clip a track' : 'Desacoplar transformación de clip'
    );
  };

  const updateClipMaskTrackLink = (link?: TrackParentingLink) => {
    if (!targetClip) return;
    if (targetClip.kind === 'adjustment') {
      const adj = targetClip.adjustment ?? defaultAdjustmentLayerConfig();
      const mask = adj.mask ?? defaultLayerMask();
      onUpdateClip(
        targetClip.id,
        {
          adjustment: {
            ...adj,
            mask: { ...mask, enabled: true, trackLink: link },
          },
        },
        link ? 'Acoplar máscara de capa de ajuste a track' : 'Desacoplar máscara de capa de ajuste'
      );
      return;
    }
    const mask = targetClip.mask ?? defaultLayerMask();
    onUpdateClip(
      targetClip.id,
      {
        mask: { ...mask, enabled: true, trackLink: link },
      },
      link ? 'Acoplar máscara de clip a track' : 'Desacoplar máscara de clip'
    );
  };

  const updatePowerWindowTrackLink = (link?: TrackParentingLink) => {
    if (!targetClip) return;
    const cc = targetClip.colorCorrection ?? defaultColorCorrection();
    const pro = cc.proGrading ?? defaultProColorGrading();
    onUpdateClip(
      targetClip.id,
      {
        colorCorrection: {
          ...cc,
          proGrading: {
            ...pro,
            enabled: true,
            powerWindow: {
              ...pro.powerWindow,
              enabled: true,
              trackLink: link,
            },
          },
        },
      },
      link ? 'Acoplar Power Window a track' : 'Desacoplar Power Window'
    );
  };

  const clipMask = targetClip
    ? targetClip.kind === 'adjustment'
      ? targetClip.adjustment?.mask ?? defaultLayerMask()
      : targetClip.mask ?? defaultLayerMask()
    : defaultLayerMask();

  const patchTargetMask = (patch: Partial<typeof clipMask>, label: string) => {
    if (!targetClip) return;
    const nextMask = { ...clipMask, ...patch };
    if (targetClip.kind === 'adjustment') {
      const adj = targetClip.adjustment ?? defaultAdjustmentLayerConfig();
      onUpdateClip(targetClip.id, { adjustment: { ...adj, mask: nextMask } }, label);
      return;
    }
    onUpdateClip(targetClip.id, { mask: nextMask }, label);
  };

  const vbW = 320;
  const vbH = 180;

  return (
    <section
      className="flex-1 min-h-0 bg-[#0C0F16] border-t border-slate-800 flex flex-col overflow-hidden"
      aria-label="Estudio de Máscaras y Tracking 2D"
    >
      {/* Top Bar */}
      <div className="h-9 px-3 border-b border-slate-800 bg-[#10131C] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSubTab('tracker')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs cursor-pointer ${
              subTab === 'tracker'
                ? 'bg-cyan-600/25 border border-cyan-500/40 text-cyan-200 font-medium'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Crosshair className="w-3.5 h-3.5" />
            Tracking 2D &amp; Planar
          </button>
          <button
            type="button"
            onClick={() => setSubTab('clip_mask')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs cursor-pointer ${
              subTab === 'clip_mask'
                ? 'bg-fuchsia-600/25 border border-fuchsia-500/40 text-fuchsia-200 font-medium'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <PenTool className="w-3.5 h-3.5" />
            Máscara Bézier de Clip
          </button>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <span className="text-[11px] text-slate-400 hidden sm:inline">Clip objetivo:</span>
          <select
            value={targetClip?.id ?? ''}
            onChange={(e) => e.target.value && onSelectClip(e.target.value)}
            className="px-2 py-1 rounded bg-[#0B0D12] border border-slate-700 text-xs text-slate-200 max-w-[180px]"
          >
            {visualClips.length === 0 ? (
              <option value="">Sin clips visuales</option>
            ) : (
              visualClips.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.kind})
                </option>
              ))
            )}
          </select>
        </div>
      </div>

      {/* Main Content */}
      <div className="flex-1 min-h-0 overflow-y-auto p-3">
        {subTab === 'tracker' ? (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
            {/* Column 1: Tracker Setup & Run */}
            <div className="p-3 rounded-lg bg-[#10131C] border border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-200 flex items-center gap-1.5">
                  <Scan className="w-3.5 h-3.5 text-cyan-400" />
                  Nuevo Tracking Verificable
                </span>
                <span className="text-[10px] text-slate-500 font-mono">
                  {sourceClipForTracking ? sourceClipForTracking.name : 'Sin vídeo'}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                {(['point', 'planar'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMode(m)}
                    className={`py-1.5 rounded text-xs border cursor-pointer ${
                      mode === m
                        ? 'bg-cyan-600/25 border-cyan-500/50 text-cyan-100 font-medium'
                        : 'bg-[#0B0D12] border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {m === 'point' ? 'Punto 2D (KLT/ZNCC)' : 'Planar 3×3 (RANSAC)'}
                  </button>
                ))}
              </div>

              <input
                type="text"
                value={trackName}
                onChange={(e) => setTrackName(e.target.value)}
                placeholder={
                  mode === 'planar' ? 'Ej. Cartel fachada (Planar)' : 'Ej. Rostro / Objeto (Punto)'
                }
                className="w-full px-2 py-1.5 rounded bg-[#0B0D12] border border-slate-700 text-xs text-slate-100"
              />

              <div className="grid grid-cols-2 gap-2 text-[10px]">
                <div>
                  <div className="flex justify-between text-slate-400">
                    <span>Radio búsqueda</span>
                    <span className="font-mono">{Math.round(searchRadiusNorm * 100)}%</span>
                  </div>
                  <input
                    type="range"
                    min={0.04}
                    max={0.32}
                    step={0.01}
                    value={searchRadiusNorm}
                    onChange={(e) => setSearchRadiusNorm(Number(e.target.value))}
                    className="w-full accent-cyan-500"
                  />
                </div>
                <div>
                  <div className="flex justify-between text-slate-400">
                    <span>Muestreo FPS</span>
                    <span className="font-mono">{sampleFps} fps</span>
                  </div>
                  <input
                    type="range"
                    min={4}
                    max={24}
                    step={2}
                    value={sampleFps}
                    onChange={(e) => setSampleFps(Number(e.target.value))}
                    className="w-full accent-cyan-500"
                  />
                </div>
              </div>

              {mode === 'point' && (
                <div className="grid grid-cols-2 gap-2 text-[10px]">
                  <div>
                    <div className="flex justify-between text-slate-400">
                      <span>Ancho caja</span>
                      <span className="font-mono">{refBox.width.toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min={0.06}
                      max={0.5}
                      step={0.02}
                      value={refBox.width}
                      onChange={(e) =>
                        setRefBox((prev) => ({ ...prev, width: Number(e.target.value) }))
                      }
                      className="w-full accent-cyan-500"
                    />
                  </div>
                  <div>
                    <div className="flex justify-between text-slate-400">
                      <span>Alto caja</span>
                      <span className="font-mono">{refBox.height.toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min={0.06}
                      max={0.5}
                      step={0.02}
                      value={refBox.height}
                      onChange={(e) =>
                        setRefBox((prev) => ({ ...prev, height: Number(e.target.value) }))
                      }
                      className="w-full accent-cyan-500"
                    />
                  </div>
                </div>
              )}

              <button
                type="button"
                disabled={running || !sourceClipForTracking}
                onClick={() => void handleRunTracking()}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-md bg-cyan-600 hover:bg-cyan-500 disabled:opacity-40 text-xs font-medium text-white cursor-pointer"
              >
                {running ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Analizando fotogramas...
                  </>
                ) : (
                  <>
                    <Play className="w-3.5 h-3.5" />
                    Ejecutar Tracking {mode === 'planar' ? 'Planar' : 'de Punto'}
                  </>
                )}
              </button>

              {/* Saved Motion Tracks List */}
              <div className="pt-2 border-t border-slate-800 space-y-1.5">
                <p className="text-[11px] font-medium text-slate-300">
                  Tracks guardados ({motionTracks.length})
                </p>
                {motionTracks.length === 0 ? (
                  <p className="text-[10px] text-slate-500">
                    Aún no hay tracks en el proyecto. Arrastra la región en el visor central y pulsa
                    Ejecutar Tracking.
                  </p>
                ) : (
                  <div className="space-y-1 max-h-32 overflow-y-auto">
                    {motionTracks.map((trk) => {
                      const selected = activeTrack?.id === trk.id;
                      const overall = getTrackOverallStatus(trk);
                      const badgeColor =
                        overall === 'good'
                          ? 'text-emerald-300'
                          : overall === 'degraded'
                            ? 'text-amber-300'
                            : 'text-red-300';
                      return (
                        <div
                          key={trk.id}
                          className={`flex items-center gap-1.5 px-2 py-1.5 rounded border text-[11px] ${
                            selected
                              ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-100'
                              : 'border-slate-800 bg-[#0B0D12] text-slate-300'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => setSelectedTrackId(trk.id)}
                            className="flex-1 text-left truncate cursor-pointer"
                          >
                            <span className="font-medium">{trk.name}</span>
                            <span className={`ml-1.5 text-[10px] font-mono ${badgeColor}`}>
                              [{trk.mode} · {Math.round((trk.quality?.avgConfidence ?? 0) * 100)}%]
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteMotionTrack(trk.id)}
                            title="Eliminar track y desacoplar referencias"
                            className="p-0.5 text-slate-500 hover:text-red-400 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* Column 2: Interactive 16:9 Trajectory & Quality Visualizer */}
            <div className="p-3 rounded-lg bg-[#10131C] border border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-200">
                  Región &amp; Trayectoria Verificable 16:9
                </span>
                <span className="text-[10px] font-mono text-slate-400">
                  t = {playheadSec.toFixed(2)}s
                </span>
              </div>

              <svg
                ref={svgRef}
                viewBox={`0 0 ${vbW} ${vbH}`}
                onPointerMove={handleCanvasPointerMove}
                onPointerUp={() => {
                  setDraggingQuadIdx(null);
                  setDraggingCenter(false);
                }}
                onPointerLeave={() => {
                  setDraggingQuadIdx(null);
                  setDraggingCenter(false);
                }}
                className="w-full aspect-video rounded bg-[#080A0E] border border-slate-800 select-none touch-none"
              >
                {/* Grid */}
                {[0.25, 0.5, 0.75].map((f) => (
                  <React.Fragment key={f}>
                    <line
                      x1={f * vbW}
                      y1={0}
                      x2={f * vbW}
                      y2={vbH}
                      stroke="rgba(148,163,184,0.12)"
                      strokeWidth={0.8}
                    />
                    <line
                      x1={0}
                      y1={f * vbH}
                      x2={vbW}
                      y2={f * vbH}
                      stroke="rgba(148,163,184,0.12)"
                      strokeWidth={0.8}
                    />
                  </React.Fragment>
                ))}

                {/* Active Track Trajectory Polyline */}
                {activeTrack && activeTrack.keyframes.length > 1 && (
                  <polyline
                    fill="none"
                    stroke="#22D3EE"
                    strokeWidth={1.6}
                    strokeOpacity={0.75}
                    points={activeTrack.keyframes
                      .map((kf) => `${(kf.x * vbW).toFixed(1)},${(kf.y * vbH).toFixed(1)}`)
                      .join(' ')}
                  />
                )}

                {/* Tracked Current Frame Planar Quad or Point */}
                {evaluatedSample?.quad && (
                  <polygon
                    points={evaluatedSample.quad
                      .map((p) => `${(p.x * vbW).toFixed(1)},${(p.y * vbH).toFixed(1)}`)
                      .join(' ')}
                    fill="rgba(34, 211, 238, 0.18)"
                    stroke="#22D3EE"
                    strokeWidth={1.6}
                  />
                )}
                {evaluatedSample && (
                  <g>
                    <circle
                      cx={evaluatedSample.x * vbW}
                      cy={evaluatedSample.y * vbH}
                      r={5}
                      fill={
                        evaluatedSample.status === 'ok'
                          ? '#10B981'
                          : evaluatedSample.status === 'degraded'
                            ? '#F59E0B'
                            : '#EF4444'
                      }
                      stroke="#080A0E"
                      strokeWidth={1.4}
                    />
                  </g>
                )}

                {/* Draggable Reference Box or Planar Quad for next run */}
                {mode === 'planar' ? (
                  <g>
                    <polygon
                      points={refQuad
                        .map((p) => `${(p.x * vbW).toFixed(1)},${(p.y * vbH).toFixed(1)}`)
                        .join(' ')}
                      fill="rgba(245, 158, 11, 0.14)"
                      stroke="#F59E0B"
                      strokeDasharray="4 2"
                      strokeWidth={1.2}
                    />
                    {refQuad.map((p, idx) => (
                      <circle
                        key={idx}
                        cx={p.x * vbW}
                        cy={p.y * vbH}
                        r={4.5}
                        fill="#FBBF24"
                        stroke="#080A0E"
                        strokeWidth={1}
                        className="cursor-grab"
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          e.currentTarget.setPointerCapture(e.pointerId);
                          setDraggingQuadIdx(idx);
                        }}
                      />
                    ))}
                  </g>
                ) : (
                  <g>
                    <rect
                      x={(refBox.x - refBox.width / 2) * vbW}
                      y={(refBox.y - refBox.height / 2) * vbH}
                      width={refBox.width * vbW}
                      height={refBox.height * vbH}
                      fill="rgba(245, 158, 11, 0.12)"
                      stroke="#F59E0B"
                      strokeDasharray="4 2"
                      strokeWidth={1.2}
                    />
                    <circle
                      cx={refBox.x * vbW}
                      cy={refBox.y * vbH}
                      r={5}
                      fill="#FBBF24"
                      stroke="#080A0E"
                      strokeWidth={1.2}
                      className="cursor-grab"
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        e.currentTarget.setPointerCapture(e.pointerId);
                        setDraggingCenter(true);
                      }}
                    />
                  </g>
                )}
              </svg>

              {/* Verifiable Quality Metrics & Shot-Segmented Bar */}
              {activeTrack ? (
                <div className="space-y-2">
                  <div className="grid grid-cols-3 gap-1.5 text-[10px] font-mono tabular-nums">
                    <div className="p-1.5 rounded bg-[#0B0D12] border border-slate-800">
                      <span className="block text-slate-500">Confianza</span>
                      <span className="text-slate-100">
                        {Math.round(
                          (evaluatedSample?.confidence ?? activeTrack.quality?.avgConfidence ?? 0) *
                            100
                        )}
                        %
                      </span>
                    </div>
                    <div className="p-1.5 rounded bg-[#0B0D12] border border-slate-800">
                      <span className="block text-slate-500">Reproyección</span>
                      <span className="text-slate-100">
                        {(
                          evaluatedSample?.reprojectionErrorPx ??
                          activeTrack.quality?.avgReprojectionErrorPx ??
                          0
                        ).toFixed(2)}{' '}
                        px
                      </span>
                    </div>
                    <div className="p-1.5 rounded bg-[#0B0D12] border border-slate-800">
                      <span className="block text-slate-500">Inliers</span>
                      <span className="text-slate-100">
                        {Math.round(
                          (evaluatedSample?.inlierRatio ??
                            activeTrack.quality?.avgInlierRatio ??
                            1) * 100
                        )}
                        %
                      </span>
                    </div>
                  </div>

                  {/* Shot-segmented quality bar */}
                  {activeTrack.quality && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[10px] text-slate-400">
                        <span>Diagnóstico por tramos ({activeTrack.quality.segments.length})</span>
                        <span className="inline-flex items-center gap-1">
                          {getTrackOverallStatus(activeTrack) === 'good' ? (
                            <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                          ) : (
                            <AlertTriangle className="w-3 h-3 text-amber-400" />
                          )}
                          {getTrackOverallStatus(activeTrack)}
                        </span>
                      </div>
                      <div className="flex h-2.5 rounded overflow-hidden border border-slate-800 bg-[#0B0D12]">
                        {activeTrack.quality.segments.map((seg, idx) => {
                          const color =
                            seg.quality === 'good'
                              ? 'bg-emerald-500/80'
                              : seg.quality === 'degraded'
                                ? 'bg-amber-500/80'
                                : 'bg-red-500/80';
                          return (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => onSeek(seg.startTimeSec)}
                              title={`${seg.startTimeSec.toFixed(2)}s–${seg.endTimeSec.toFixed(2)}s · ${seg.quality} (${seg.frameCount}f)${seg.reason !== 'none' ? `: ${formatFailureReason(seg.reason)}` : ''}`}
                              style={{ flexGrow: Math.max(1, seg.frameCount) }}
                              className={`${color} hover:opacity-100 opacity-85 border-r border-[#0B0D12] cursor-pointer`}
                            />
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Manual Anchor & Repair Controls */}
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    <button
                      type="button"
                      onClick={() =>
                        onUpsertManualAnchor(
                          activeTrack.id,
                          playheadSec,
                          anchorX,
                          anchorY
                        )
                      }
                      title="Inserta una ancla manual verificada en el cabezal usando la posición de la caja amarilla"
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 text-[10px] text-emerald-200 cursor-pointer"
                    >
                      <MapPin className="w-3 h-3" />
                      Ancla Manual ({playheadSec.toFixed(2)}s)
                    </button>
                    <button
                      type="button"
                      onClick={() => onRepairDegradedSegments(activeTrack.id)}
                      title="Interpola tramos degradados o perdidos entre anclas confiables"
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 text-[10px] text-amber-200 cursor-pointer"
                    >
                      <Wrench className="w-3 h-3" />
                      Reparar tramos
                    </button>
                  </div>
                </div>
              ) : (
                <p className="text-[10px] text-slate-500">
                  Arrastra el marcador amarillo (o las 4 esquinas en modo Planar) para fijar el
                  objetivo inicial.
                </p>
              )}
            </div>

            {/* Column 3: Unified Track Parenting / Coupling */}
            <div className="p-3 rounded-lg bg-[#10131C] border border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-200 flex items-center gap-1.5">
                  <Link2 className="w-3.5 h-3.5 text-violet-400" />
                  Acoplamiento (Parenting)
                </span>
                <span className="text-[10px] text-slate-500 truncate max-w-[120px]">
                  {targetClip ? targetClip.name : 'Sin clip'}
                </span>
              </div>

              {!activeTrack || !targetClip ? (
                <p className="text-[11px] text-slate-500">
                  Crea o selecciona un Motion Track y un clip objetivo para acoplarlo a
                  transformaciones, Power Windows o máscaras Bézier.
                </p>
              ) : (
                <div className="space-y-2 text-[11px]">
                  {/* 1. Clip Transform Link */}
                  {targetClip.kind !== 'adjustment' && (
                    <div className="p-2 rounded bg-[#0B0D12] border border-slate-800 space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-slate-200">
                          Transformación del Clip
                        </span>
                        {targetClip.transformTrackLink?.trackId === activeTrack.id ? (
                          <button
                            type="button"
                            onClick={() => updateClipTransformTrackLink(undefined)}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-500/15 text-red-300 text-[10px] cursor-pointer"
                          >
                            <Unlink2 className="w-2.5 h-2.5" /> Desacoplar
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              updateClipTransformTrackLink(
                                defaultTrackParentingLink(activeTrack.id)
                              )
                            }
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-cyan-500/20 text-cyan-200 text-[10px] cursor-pointer"
                          >
                            <Link2 className="w-2.5 h-2.5" /> Acoplar aquí
                          </button>
                        )}
                      </div>
                      {targetClip.transformTrackLink && (
                        <div className="flex flex-wrap gap-2 text-[10px] text-slate-400">
                          {(['applyPosition', 'applyScale', 'applyRotation'] as const).map(
                            (flag) => (
                              <label key={flag} className="inline-flex items-center gap-1 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={Boolean(targetClip.transformTrackLink?.[flag])}
                                  onChange={(e) =>
                                    updateClipTransformTrackLink({
                                      ...targetClip.transformTrackLink!,
                                      [flag]: e.target.checked,
                                    })
                                  }
                                  className="accent-cyan-500"
                                />
                                {flag === 'applyPosition'
                                  ? 'Pos'
                                  : flag === 'applyScale'
                                    ? 'Escala'
                                    : 'Rot'}
                              </label>
                            )
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* 2. Clip / Adjustment Mask Link */}
                  <div className="p-2 rounded bg-[#0B0D12] border border-slate-800 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-slate-200">
                        {targetClip.kind === 'adjustment'
                          ? 'Máscara de Capa de Ajuste'
                          : 'Máscara Bézier del Clip'}
                      </span>
                      {clipMask.trackLink?.trackId === activeTrack.id ? (
                        <button
                          type="button"
                          onClick={() => updateClipMaskTrackLink(undefined)}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-500/15 text-red-300 text-[10px] cursor-pointer"
                        >
                          <Unlink2 className="w-2.5 h-2.5" /> Desacoplar
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            updateClipMaskTrackLink({
                              ...defaultTrackParentingLink(activeTrack.id),
                              applyPerspective: activeTrack.mode === 'planar',
                            })
                          }
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-fuchsia-500/20 text-fuchsia-200 text-[10px] cursor-pointer"
                        >
                          <Link2 className="w-2.5 h-2.5" /> Acoplar aquí
                        </button>
                      )}
                    </div>
                    {clipMask.trackLink && (
                      <div className="flex flex-wrap gap-2 text-[10px] text-slate-400">
                        {(
                          [
                            ['applyPosition', 'Pos'],
                            ['applyScale', 'Escala'],
                            ['applyRotation', 'Rot'],
                            ['applyPerspective', 'Perspectiva 3×3'],
                          ] as const
                        ).map(([flag, lbl]) => (
                          <label key={flag} className="inline-flex items-center gap-1 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={Boolean(clipMask.trackLink?.[flag])}
                              onChange={(e) =>
                                updateClipMaskTrackLink({
                                  ...clipMask.trackLink!,
                                  [flag]: e.target.checked,
                                })
                              }
                              className="accent-fuchsia-500"
                            />
                            {lbl}
                          </label>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* 3. Power Window Link */}
                  <div className="p-2 rounded bg-[#0B0D12] border border-slate-800 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-slate-200">Power Window (Color Pro)</span>
                      {targetClip.colorCorrection?.proGrading?.powerWindow.trackLink?.trackId ===
                      activeTrack.id ? (
                        <button
                          type="button"
                          onClick={() => updatePowerWindowTrackLink(undefined)}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-500/15 text-red-300 text-[10px] cursor-pointer"
                        >
                          <Unlink2 className="w-2.5 h-2.5" /> Desacoplar
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            updatePowerWindowTrackLink(defaultTrackParentingLink(activeTrack.id))
                          }
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-violet-500/20 text-violet-200 text-[10px] cursor-pointer"
                        >
                          <Link2 className="w-2.5 h-2.5" /> Acoplar aquí
                        </button>
                      )}
                    </div>
                    <p className="text-[10px] text-slate-500">
                      Desplaza, escala y rota la Power Window automáticamente con paridad en Canvas
                      2D y FFmpeg.
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          /* Sub-tab 2: Clip Bézier Mask Editor & Keyframes */
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div className="p-3 rounded-lg bg-[#10131C] border border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={clipMask.enabled}
                    disabled={!targetClip}
                    onChange={(e) =>
                      patchTargetMask(
                        {
                          enabled: e.target.checked,
                          ...(e.target.checked &&
                          clipMask.shape === 'bezier' &&
                          (!clipMask.points || clipMask.points.length < 3)
                            ? { points: defaultBezierMaskPoints() }
                            : {}),
                        },
                        'Alternar máscara de clip'
                      )
                    }
                    className="accent-fuchsia-500"
                  />
                  Activar máscara en {targetClip ? `"${targetClip.name}"` : 'clip'}
                </label>

                <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={clipMask.invert}
                    disabled={!targetClip}
                    onChange={(e) =>
                      patchTargetMask({ enabled: true, invert: e.target.checked }, 'Invertir máscara')
                    }
                    className="accent-fuchsia-500"
                  />
                  Invertir
                </label>
              </div>

              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    ['bezier', 'Bézier'],
                    ['ellipse', 'Elipse'],
                    ['rectangle', 'Rectángulo'],
                  ] as const
                ).map(([shape, lbl]) => (
                  <button
                    key={shape}
                    type="button"
                    disabled={!targetClip}
                    onClick={() =>
                      patchTargetMask(
                        {
                          enabled: true,
                          shape,
                          ...(shape === 'bezier' &&
                          (!clipMask.points || clipMask.points.length < 3)
                            ? { points: defaultBezierMaskPoints() }
                            : {}),
                        },
                        `Cambiar forma de máscara a ${lbl}`
                      )
                    }
                    className={`py-1 rounded text-xs border cursor-pointer ${
                      clipMask.shape === shape
                        ? 'bg-fuchsia-600/25 border-fuchsia-500/50 text-fuchsia-100 font-medium'
                        : 'bg-[#0B0D12] border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>

              {clipMask.shape === 'bezier' ? (
                <BezierMaskEditor
                  points={clipMask.points}
                  rotationDeg={clipMask.rotationDeg ?? 0}
                  onChangeRotationDeg={(deg) =>
                    patchTargetMask({ enabled: true, rotationDeg: deg }, 'Rotar máscara')
                  }
                  onChange={(pts) =>
                    patchTargetMask({ enabled: true, points: pts }, 'Editar contorno Bézier')
                  }
                />
              ) : (
                <div className="space-y-2 text-[10px]">
                  {(
                    [
                      ['x', 'Centro X', 0, 1, 0.01],
                      ['y', 'Centro Y', 0, 1, 0.01],
                      ['width', 'Ancho', 0.05, 1, 0.01],
                      ['height', 'Alto', 0.05, 1, 0.01],
                      ['rotationDeg', 'Rotación (°)', -180, 180, 1],
                    ] as const
                  ).map(([key, label, min, max, step]) => (
                    <div key={key}>
                      <div className="flex justify-between text-slate-400">
                        <span>{label}</span>
                        <span className="font-mono">
                          {key === 'rotationDeg'
                            ? `${(clipMask.rotationDeg ?? 0).toFixed(0)}°`
                            : Number(clipMask[key]).toFixed(2)}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={min}
                        max={max}
                        step={step}
                        value={key === 'rotationDeg' ? clipMask.rotationDeg ?? 0 : Number(clipMask[key])}
                        onChange={(e) =>
                          patchTargetMask(
                            { enabled: true, [key]: Number(e.target.value) },
                            `Ajustar máscara ${label}`
                          )
                        }
                        className="w-full accent-fuchsia-500"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Right: Feather, Keyframes & Track Link */}
            <div className="p-3 rounded-lg bg-[#10131C] border border-slate-800 space-y-3">
              <div>
                <div className="flex justify-between text-[11px] text-slate-400">
                  <span>Suavizado de borde (Feather)</span>
                  <span className="font-mono">{clipMask.feather.toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={0.4}
                  step={0.01}
                  value={clipMask.feather}
                  disabled={!targetClip}
                  onChange={(e) =>
                    patchTargetMask(
                      { enabled: true, feather: Number(e.target.value) },
                      'Ajustar suavizado de máscara'
                    )
                  }
                  className="w-full accent-fuchsia-500"
                />
              </div>

              <div className="pt-2 border-t border-slate-800 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-slate-200">
                    Keyframes de máscara ({clipMask.keyframes?.length ?? 0})
                  </span>
                  {targetClip && (
                    <button
                      type="button"
                      onClick={() => onUpsertClipMaskKeyframe(targetClip.id, clipLocalSec)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-fuchsia-500/40 bg-fuchsia-500/15 hover:bg-fuchsia-500/25 text-[10px] text-fuchsia-200 cursor-pointer"
                    >
                      <Diamond className="w-3 h-3" />
                      Guardar en {clipLocalSec.toFixed(2)}s
                    </button>
                  )}
                </div>

                {clipMask.keyframes && clipMask.keyframes.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {clipMask.keyframes.map((kf) => (
                      <div
                        key={kf.id}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-fuchsia-500/35 bg-fuchsia-500/10 text-[10px] text-fuchsia-200"
                      >
                        <button
                          type="button"
                          onClick={() => targetClip && onSeek(targetClip.startSec + kf.timeSec)}
                          className="font-mono hover:underline cursor-pointer"
                        >
                          {kf.timeSec.toFixed(2)}s
                        </button>
                        <button
                          type="button"
                          onClick={() => targetClip && onRemoveClipMaskKeyframe(targetClip.id, kf.id)}
                          className="text-fuchsia-300/70 hover:text-red-400 cursor-pointer"
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[10px] text-slate-500">
                    Añade 2 o más keyframes en distintos instantes del clip para animar los nodos y
                    tangentes Bézier suavemente.
                  </p>
                )}
              </div>

              <div className="pt-2 border-t border-slate-800 space-y-1.5">
                <label className="block text-[11px] font-medium text-slate-300">
                  Acoplar máscara a Motion Track
                </label>
                <select
                  value={clipMask.trackLink?.trackId ?? ''}
                  disabled={!targetClip}
                  onChange={(e) => {
                    const tid = e.target.value;
                    if (!tid) {
                      updateClipMaskTrackLink(undefined);
                      return;
                    }
                    const trk = motionTracks.find((t) => t.id === tid);
                    updateClipMaskTrackLink({
                      ...defaultTrackParentingLink(tid),
                      applyPerspective: trk?.mode === 'planar',
                    });
                  }}
                  className="w-full px-2 py-1.5 rounded bg-[#0B0D12] border border-slate-700 text-xs text-slate-100"
                >
                  <option value="">Sin acoplar (estática / solo keyframes)</option>
                  {motionTracks.map((trk) => (
                    <option key={trk.id} value={trk.id}>
                      {trk.name} ({trk.mode})
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
};

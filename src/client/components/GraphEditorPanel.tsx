import React, { useMemo, useRef, useState } from 'react';
import { Activity, Plus, Trash2, TrendingUp } from 'lucide-react';
import {
  evaluateBezierTrackWithDerivative,
  resolveSegmentBezierHandles,
  sampleBezierTrackForGraphUi,
} from '../../core/mograph/bezierGraph';
import type {
  Keyframe,
  KeyframeBezierTangents,
  KeyframeInterpolationMode,
  KeyframeTangentMode,
  TimelineClip,
} from '../../core/types';

export interface GraphEditorPanelProps {
  clip: TimelineClip | null;
  playheadSec: number;
  onSeek: (projectSec: number) => void;
  onUpsertBezierKeyframe: (
    clipId: string,
    params: {
      property: Keyframe['property'];
      timeSec: number;
      value: number;
      interpolationIn?: KeyframeInterpolationMode;
      interpolationOut?: KeyframeInterpolationMode;
      tangents?: KeyframeBezierTangents;
    }
  ) => void;
  onUpdateClipKeyframes: (clipId: string, keyframes: Keyframe[], label: string) => void;
  onRemoveKeyframe: (clipId: string, keyframeId: string) => void;
}

type GraphViewMode = 'value' | 'speed';

const PROPERTY_META: Array<{
  key: Keyframe['property'];
  label: string;
  unit: string;
  defaultRange: [number, number];
  fallbackFromClip: (clip: TimelineClip) => number;
}> = [
  { key: 'x', label: 'Posición X', unit: '', defaultRange: [-1, 1], fallbackFromClip: (c) => c.transform.x },
  { key: 'y', label: 'Posición Y', unit: '', defaultRange: [-1, 1], fallbackFromClip: (c) => c.transform.y },
  { key: 'scale', label: 'Escala', unit: '×', defaultRange: [0.2, 2.5], fallbackFromClip: (c) => c.transform.scale },
  { key: 'rotationDeg', label: 'Rotación', unit: '°', defaultRange: [-180, 180], fallbackFromClip: (c) => c.transform.rotationDeg },
  { key: 'opacity', label: 'Opacidad', unit: '', defaultRange: [0, 1], fallbackFromClip: (c) => c.transform.opacity },
  { key: 'volume', label: 'Volumen', unit: '×', defaultRange: [0, 2], fallbackFromClip: (c) => c.volume },
  { key: 'pan', label: 'Pan', unit: '', defaultRange: [-1, 1], fallbackFromClip: () => 0 },
];

const SVG_W = 680;
const SVG_H = 190;
const PAD_L = 46;
const PAD_R = 18;
const PAD_T = 16;
const PAD_B = 24;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export const GraphEditorPanel: React.FC<GraphEditorPanelProps> = ({
  clip,
  playheadSec,
  onSeek,
  onUpsertBezierKeyframe,
  onUpdateClipKeyframes,
  onRemoveKeyframe,
}) => {
  const [property, setProperty] = useState<Keyframe['property']>('x');
  const [viewMode, setViewMode] = useState<GraphViewMode>('value');
  const [selectedKfId, setSelectedKfId] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const propMeta = useMemo(
    () => PROPERTY_META.find((p) => p.key === property) ?? PROPERTY_META[0],
    [property]
  );

  const durationSec = Math.max(0.25, clip?.durationSec ?? 4);
  const localPlayheadSec = clip ? clamp(playheadSec - clip.startSec, 0, durationSec) : 0;

  const propKeyframes = useMemo(() => {
    if (!clip) return [];
    return clip.keyframes
      .filter((k) => k.property === property)
      .sort((a, b) => a.timeSec - b.timeSec);
  }, [clip, property]);

  const fallbackVal = clip ? propMeta.fallbackFromClip(clip) : 0;

  const sampledPoints = useMemo(() => {
    return sampleBezierTrackForGraphUi(propKeyframes, 0, durationSec, 96, fallbackVal);
  }, [propKeyframes, durationSec, fallbackVal]);

  const currentEval = useMemo(() => {
    return evaluateBezierTrackWithDerivative(propKeyframes, localPlayheadSec, fallbackVal);
  }, [propKeyframes, localPlayheadSec, fallbackVal]);

  const [yMin, yMax] = useMemo(() => {
    const vals = sampledPoints.map((p) => (viewMode === 'value' ? p.value : p.speed));
    if (viewMode === 'value') {
      propKeyframes.forEach((k) => vals.push(k.value));
    }
    if (vals.length === 0) return propMeta.defaultRange;
    let lo = Math.min(...vals);
    let hi = Math.max(...vals);
    if (Math.abs(hi - lo) < 1e-4) {
      const span = Math.max(1, Math.abs(lo) * 0.5, (propMeta.defaultRange[1] - propMeta.defaultRange[0]) * 0.25);
      lo -= span;
      hi += span;
    } else {
      const margin = (hi - lo) * 0.22;
      lo -= margin;
      hi += margin;
    }
    return [lo, hi];
  }, [sampledPoints, propKeyframes, viewMode, propMeta]);

  const plotW = SVG_W - PAD_L - PAD_R;
  const plotH = SVG_H - PAD_T - PAD_B;

  const timeToX = (t: number) => PAD_L + (clamp(t, 0, durationSec) / durationSec) * plotW;
  const valToY = (v: number) => {
    const norm = (v - yMin) / Math.max(1e-6, yMax - yMin);
    return PAD_T + (1 - norm) * plotH;
  };
  const xToTime = (svgX: number) => clamp(((svgX - PAD_L) / plotW) * durationSec, 0, durationSec);
  const yToVal = (svgY: number) => {
    const norm = 1 - (svgY - PAD_T) / plotH;
    return yMin + norm * (yMax - yMin);
  };

  const getSvgCoords = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: ((clientX - rect.left) / rect.width) * SVG_W,
      y: ((clientY - rect.top) / rect.height) * SVG_H,
    };
  };

  const selectedKf = useMemo(
    () => propKeyframes.find((k) => k.id === selectedKfId) ?? propKeyframes[0] ?? null,
    [propKeyframes, selectedKfId]
  );

  const curvePathD = useMemo(() => {
    if (sampledPoints.length === 0) return '';
    return sampledPoints
      .map((pt, idx) => {
        const x = timeToX(pt.timeSec);
        const y = valToY(viewMode === 'value' ? pt.value : pt.speed);
        return `${idx === 0 ? 'M' : 'L'} ${x.toFixed(2)} ${y.toFixed(2)}`;
      })
      .join(' ');
  }, [sampledPoints, viewMode, durationSec, yMin, yMax]);

  const startDragKeyframe = (e: React.PointerEvent, kf: Keyframe) => {
    if (!clip || viewMode !== 'value') return;
    e.stopPropagation();
    e.preventDefault();
    setSelectedKfId(kf.id);

    const onMove = (ev: PointerEvent) => {
      const pt = getSvgCoords(ev.clientX, ev.clientY);
      if (!pt) return;
      const nextTime = Math.round(xToTime(pt.x) * 100) / 100;
      const nextValue = Math.round(yToVal(pt.y) * 1000) / 1000;
      const nextKeyframes = clip.keyframes.map((k) =>
        k.id === kf.id ? { ...k, timeSec: nextTime, value: nextValue } : k
      );
      onUpdateClipKeyframes(clip.id, nextKeyframes, `Mover keyframe ${property}`);
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  const startDragHandle = (
    e: React.PointerEvent,
    segIdx: number,
    handleEnd: 'out' | 'in'
  ) => {
    if (!clip || viewMode !== 'value') return;
    e.stopPropagation();
    e.preventDefault();
    const kfA = propKeyframes[segIdx];
    const kfB = propKeyframes[segIdx + 1];
    if (!kfA || !kfB) return;

    const spanT = Math.max(0.01, kfB.timeSec - kfA.timeSec);
    const deltaV = kfB.value - kfA.value;
    const safeDeltaV = Math.abs(deltaV) < 1e-4 ? 1 : deltaV;

    const onMove = (ev: PointerEvent) => {
      const pt = getSvgCoords(ev.clientX, ev.clientY);
      if (!pt) return;
      const t = xToTime(pt.x);
      const v = yToVal(pt.y);
      const normX = clamp((t - kfA.timeSec) / spanT, 0.02, 0.98);
      const normY = clamp((v - kfA.value) / safeDeltaV, -1.5, 2.5);

      const targetKf = handleEnd === 'out' ? kfA : kfB;
      const existingTangents: KeyframeBezierTangents = targetKf.tangents ?? {
        inX: 0.65,
        inY: 1,
        outX: 0.35,
        outY: 0,
        tangentMode: 'smooth',
      };

      const nextTangents: KeyframeBezierTangents =
        handleEnd === 'out'
          ? {
              ...existingTangents,
              outX: Math.round(normX * 1000) / 1000,
              outY: Math.round(normY * 1000) / 1000,
              ...(existingTangents.tangentMode === 'smooth'
                ? {
                    inX: Math.round(clamp(1 - normX, 0.02, 0.98) * 1000) / 1000,
                    inY: Math.round(clamp(1 - normY, -1.5, 2.5) * 1000) / 1000,
                  }
                : {}),
            }
          : {
              ...existingTangents,
              inX: Math.round(normX * 1000) / 1000,
              inY: Math.round(normY * 1000) / 1000,
              ...(existingTangents.tangentMode === 'smooth'
                ? {
                    outX: Math.round(clamp(1 - normX, 0.02, 0.98) * 1000) / 1000,
                    outY: Math.round(clamp(1 - normY, -1.5, 2.5) * 1000) / 1000,
                  }
                : {}),
            };

      const nextKeyframes = clip.keyframes.map((k) => {
        if (k.id !== targetKf.id) return k;
        return {
          ...k,
          interpolationOut: handleEnd === 'out' ? ('bezier' as const) : k.interpolationOut,
          interpolationIn: handleEnd === 'in' ? ('bezier' as const) : k.interpolationIn,
          tangents: nextTangents,
        };
      });
      onUpdateClipKeyframes(clip.id, nextKeyframes, `Ajustar tangente Bézier ${property}`);
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
  };

  const applyPresetToSelected = (preset: 'ease' | 'overshoot' | 'linear' | 'hold') => {
    if (!clip || !selectedKf) return;
    const nextKeyframes = clip.keyframes.map((k) => {
      if (k.id !== selectedKf.id) return k;
      if (preset === 'linear') {
        return { ...k, easing: 'linear' as const, interpolationOut: 'linear' as const };
      }
      if (preset === 'hold') {
        return { ...k, interpolationOut: 'hold' as const };
      }
      if (preset === 'overshoot') {
        return {
          ...k,
          easing: 'ease-in-out' as const,
          interpolationOut: 'bezier' as const,
          tangents: {
            inX: 0.65,
            inY: 1.25,
            outX: 0.3,
            outY: -0.25,
            tangentMode: 'broken' as const,
          },
        };
      }
      return {
        ...k,
        easing: 'ease-in-out' as const,
        interpolationOut: 'bezier' as const,
        tangents: {
          inX: 0.6,
          inY: 1,
          outX: 0.4,
          outY: 0,
          tangentMode: 'smooth' as const,
        },
      };
    });
    onUpdateClipKeyframes(clip.id, nextKeyframes, `Preset Bézier (${preset})`);
  };

  const updateSelectedMode = (
    patch: { interpolationOut?: KeyframeInterpolationMode; tangentMode?: KeyframeTangentMode }
  ) => {
    if (!clip || !selectedKf) return;
    const nextKeyframes = clip.keyframes.map((k) => {
      if (k.id !== selectedKf.id) return k;
      const tangents: KeyframeBezierTangents = {
        inX: k.tangents?.inX ?? 0.65,
        inY: k.tangents?.inY ?? 1,
        outX: k.tangents?.outX ?? 0.35,
        outY: k.tangents?.outY ?? 0,
        tangentMode: patch.tangentMode ?? k.tangents?.tangentMode ?? 'smooth',
      };
      return {
        ...k,
        interpolationOut: patch.interpolationOut ?? k.interpolationOut ?? 'bezier',
        tangents,
      };
    });
    onUpdateClipKeyframes(clip.id, nextKeyframes, `Modo de interpolación ${property}`);
  };

  if (!clip) {
    return (
      <div className="p-4 text-xs text-slate-400">
        Selecciona un clip en la línea de tiempo para abrir el Graph Editor Bézier.
      </div>
    );
  }

  const handleSvgBackgroundClick = (e: React.PointerEvent<SVGSVGElement>) => {
    const pt = getSvgCoords(e.clientX, e.clientY);
    if (!pt) return;
    const t = xToTime(pt.x);
    onSeek(clip.startSec + t);
  };

  return (
    <div className="flex flex-col gap-2.5 h-full min-h-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 flex-wrap">
          <select
            aria-label="Propiedad del Graph Editor"
            value={property}
            onChange={(e) => {
              setProperty(e.target.value as Keyframe['property']);
              setSelectedKfId(null);
            }}
            className="bg-[#0B0D12] border border-slate-700 rounded px-2 py-1 text-xs text-slate-200"
          >
            {PROPERTY_META.map((p) => (
              <option key={p.key} value={p.key}>
                {p.label}
              </option>
            ))}
          </select>

          <div className="inline-flex rounded border border-slate-700 bg-[#0B0D12] p-0.5">
            <button
              type="button"
              onClick={() => setViewMode('value')}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] cursor-pointer ${
                viewMode === 'value' ? 'bg-cyan-600/30 text-cyan-200 font-medium' : 'text-slate-400'
              }`}
            >
              <TrendingUp className="w-3 h-3" /> Valor
            </button>
            <button
              type="button"
              onClick={() => setViewMode('speed')}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] cursor-pointer ${
                viewMode === 'speed' ? 'bg-amber-600/30 text-amber-200 font-medium' : 'text-slate-400'
              }`}
            >
              <Activity className="w-3 h-3" /> Velocidad (dv/dt)
            </button>
          </div>

          <button
            type="button"
            onClick={() =>
              onUpsertBezierKeyframe(clip.id, {
                property,
                timeSec: localPlayheadSec,
                value: Math.round(currentEval.value * 1000) / 1000,
                interpolationOut: 'bezier',
                tangents: { inX: 0.65, inY: 1, outX: 0.35, outY: 0, tangentMode: 'smooth' },
              })
            }
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-cyan-500/40 bg-cyan-500/15 hover:bg-cyan-500/25 text-[11px] text-cyan-200 cursor-pointer"
          >
            <Plus className="w-3 h-3" /> Keyframe en {localPlayheadSec.toFixed(2)}s
          </button>

          {selectedKf && (
            <button
              type="button"
              onClick={() => onRemoveKeyframe(clip.id, selectedKf.id)}
              title="Eliminar keyframe seleccionado"
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-red-500/30 bg-red-500/10 hover:bg-red-500/20 text-[11px] text-red-300 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-3 text-[11px] font-mono tabular-nums text-slate-300">
          <span>t={localPlayheadSec.toFixed(2)}s</span>
          <span className="text-cyan-300">
            v={currentEval.value.toFixed(2)}
            {propMeta.unit}
          </span>
          <span className="text-amber-300">dv/dt={currentEval.speed.toFixed(2)}/s</span>
        </div>
      </div>

      <div className="flex-1 min-h-[150px] rounded-lg border border-slate-800 bg-[#090B10] overflow-hidden relative">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${SVG_W} ${SVG_H}`}
          preserveAspectRatio="none"
          onPointerDown={handleSvgBackgroundClick}
          className="w-full h-full select-none cursor-crosshair"
        >
          {/* Horizontal grid lines */}
          {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
            const y = PAD_T + frac * plotH;
            const v = yMax - frac * (yMax - yMin);
            return (
              <g key={`h_${frac}`}>
                <line
                  x1={PAD_L}
                  y1={y}
                  x2={SVG_W - PAD_R}
                  y2={y}
                  stroke="#1E293B"
                  strokeWidth="1"
                  strokeDasharray={frac === 0.5 ? '3 3' : undefined}
                />
                <text
                  x={PAD_L - 6}
                  y={y + 3}
                  textAnchor="end"
                  fill="#64748B"
                  fontSize="9"
                  fontFamily="monospace"
                >
                  {v.toFixed(1)}
                </text>
              </g>
            );
          })}

          {/* Vertical time ticks */}
          {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
            const t = frac * durationSec;
            const x = timeToX(t);
            return (
              <g key={`v_${frac}`}>
                <line x1={x} y1={PAD_T} x2={x} y2={SVG_H - PAD_B} stroke="#1E293B" strokeWidth="1" />
                <text
                  x={x}
                  y={SVG_H - 7}
                  textAnchor="middle"
                  fill="#64748B"
                  fontSize="9"
                  fontFamily="monospace"
                >
                  {t.toFixed(1)}s
                </text>
              </g>
            );
          })}

          {/* Evaluated Value or Speed curve */}
          {curvePathD && (
            <path
              d={curvePathD}
              fill="none"
              stroke={viewMode === 'value' ? '#38BDF8' : '#F59E0B'}
              strokeWidth="2.2"
            />
          )}

          {/* Playhead line */}
          <line
            x1={timeToX(localPlayheadSec)}
            y1={PAD_T}
            x2={timeToX(localPlayheadSec)}
            y2={SVG_H - PAD_B}
            stroke="#F43F5E"
            strokeWidth="1.5"
          />

          {/* Bézier tangent handles in Value Graph mode */}
          {viewMode === 'value' &&
            propKeyframes.slice(0, -1).map((kfA, idx) => {
              const kfB = propKeyframes[idx + 1];
              const isHold = kfA.interpolationOut === 'hold';
              const isLinear =
                kfA.interpolationOut === 'linear' && kfB.interpolationIn !== 'bezier';
              if (isHold || isLinear) return null;

              const handles = resolveSegmentBezierHandles(
                kfA,
                kfB,
                idx > 0 ? propKeyframes[idx - 1] : undefined,
                idx + 2 < propKeyframes.length ? propKeyframes[idx + 2] : undefined
              );
              const spanT = kfB.timeSec - kfA.timeSec;
              const deltaV = kfB.value - kfA.value;

              const ax = timeToX(kfA.timeSec);
              const ay = valToY(kfA.value);
              const bx = timeToX(kfB.timeSec);
              const by = valToY(kfB.value);

              const h1x = timeToX(kfA.timeSec + handles.x1 * spanT);
              const h1y = valToY(kfA.value + handles.y1 * deltaV);
              const h2x = timeToX(kfA.timeSec + handles.x2 * spanT);
              const h2y = valToY(kfA.value + handles.y2 * deltaV);

              return (
                <g key={`seg_${kfA.id}_${kfB.id}`}>
                  <line x1={ax} y1={ay} x2={h1x} y2={h1y} stroke="#A855F7" strokeWidth="1.2" />
                  <circle
                    cx={h1x}
                    cy={h1y}
                    r="4.5"
                    fill="#C084FC"
                    stroke="#0F172A"
                    strokeWidth="1.5"
                    className="cursor-grab"
                    onPointerDown={(e) => startDragHandle(e, idx, 'out')}
                  />
                  <line x1={bx} y1={by} x2={h2x} y2={h2y} stroke="#A855F7" strokeWidth="1.2" />
                  <circle
                    cx={h2x}
                    cy={h2y}
                    r="4.5"
                    fill="#C084FC"
                    stroke="#0F172A"
                    strokeWidth="1.5"
                    className="cursor-grab"
                    onPointerDown={(e) => startDragHandle(e, idx, 'in')}
                  />
                </g>
              );
            })}

          {/* Keyframe diamonds */}
          {viewMode === 'value' &&
            propKeyframes.map((kf) => {
              const cx = timeToX(kf.timeSec);
              const cy = valToY(kf.value);
              const isSel = selectedKf?.id === kf.id;
              return (
                <rect
                  key={kf.id}
                  x={cx - 5}
                  y={cy - 5}
                  width="10"
                  height="10"
                  transform={`rotate(45 ${cx} ${cy})`}
                  fill={isSel ? '#FACC15' : '#38BDF8'}
                  stroke="#0F172A"
                  strokeWidth="1.5"
                  className="cursor-grab"
                  onPointerDown={(e) => startDragKeyframe(e, kf)}
                />
              );
            })}
        </svg>
      </div>

      {selectedKf && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] bg-[#12161F] border border-slate-800 rounded px-2.5 py-1.5">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-slate-400">Interpolación:</span>
            {(['bezier', 'linear', 'hold'] as KeyframeInterpolationMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => updateSelectedMode({ interpolationOut: mode })}
                className={`px-2 py-0.5 rounded border cursor-pointer ${
                  (selectedKf.interpolationOut ?? 'bezier') === mode
                    ? 'border-cyan-500/60 bg-cyan-500/20 text-cyan-200'
                    : 'border-slate-700 text-slate-400 hover:text-slate-200'
                }`}
              >
                {mode}
              </button>
            ))}

            <span className="text-slate-400 ml-1">Tangente:</span>
            {(['smooth', 'broken', 'auto'] as KeyframeTangentMode[]).map((tMode) => (
              <button
                key={tMode}
                type="button"
                onClick={() => updateSelectedMode({ tangentMode: tMode })}
                className={`px-2 py-0.5 rounded border cursor-pointer ${
                  (selectedKf.tangents?.tangentMode ?? 'smooth') === tMode
                    ? 'border-purple-500/60 bg-purple-500/20 text-purple-200'
                    : 'border-slate-700 text-slate-400 hover:text-slate-200'
                }`}
              >
                {tMode}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            <span className="text-slate-400">Presets:</span>
            <button
              type="button"
              onClick={() => applyPresetToSelected('ease')}
              className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
            >
              Suave
            </button>
            <button
              type="button"
              onClick={() => applyPresetToSelected('overshoot')}
              className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-amber-200 cursor-pointer"
            >
              Overshoot
            </button>
            <button
              type="button"
              onClick={() => applyPresetToSelected('linear')}
              className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
            >
              Lineal
            </button>
            <button
              type="button"
              onClick={() => applyPresetToSelected('hold')}
              className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
            >
              Hold
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

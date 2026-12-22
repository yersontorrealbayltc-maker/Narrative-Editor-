import React, { useMemo, useRef, useState } from 'react';
import {
  CircleDot,
  Download,
  Eye,
  Grid3x3,
  Layers,
  Palette,
  Pipette,
  RotateCcw,
  Sliders,
  Sparkles,
  Sun,
  Wand2,
} from 'lucide-react';
import type { FrameColorAnalysisReport } from '../../core/color/frameAnalysis';
import {
  bakeProColorGradingToCubeText,
  evaluateMonotoneCurve,
} from '../../core/color/proColorGrading';
import {
  cloneProColorGrading,
  defaultColorCorrection,
  defaultProColorGrading,
  defaultTrackParentingLink,
} from '../../core/editing/commands';
import type {
  ColorCurvePoint,
  ColorCurvesConfig,
  ColorSpaceId,
  ColorWheelVector,
  HdrZoneWheelVector,
  MotionTrack,
  ProColorGradingConfig,
  TimelineClip,
} from '../../core/types';

type StudioTab = 'wheels' | 'hdr' | 'curves' | 'mixer' | 'qualifier' | 'window' | 'cst';
type CurveChannelKey = Exclude<keyof ColorCurvesConfig, 'enabled'>;

interface ColorGradingStudioPanelProps {
  selectedClip: TimelineClip | null;
  visualClips: TimelineClip[];
  technicalStats: FrameColorAnalysisReport | null;
  motionTracks?: MotionTrack[];
  onSelectClip: (clipId: string) => void;
  onUpdateClip: (clipId: string, patch: Partial<TimelineClip>, label: string) => void;
}

const WHEEL_ANGLES = {
  r: -Math.PI / 2, // top
  g: (5 * Math.PI) / 6, // bottom-left
  b: Math.PI / 6, // bottom-right
};

function rgbDeltaToWheelXY(r: number, g: number, b: number, maxRange: number): [number, number] {
  const x =
    (r * Math.cos(WHEEL_ANGLES.r) + g * Math.cos(WHEEL_ANGLES.g) + b * Math.cos(WHEEL_ANGLES.b)) /
    Math.max(0.01, maxRange);
  const y =
    (r * Math.sin(WHEEL_ANGLES.r) + g * Math.sin(WHEEL_ANGLES.g) + b * Math.sin(WHEEL_ANGLES.b)) /
    Math.max(0.01, maxRange);
  const mag = Math.hypot(x, y);
  if (mag > 1) return [x / mag, y / mag];
  return [x, y];
}

function wheelXYToRgbDelta(x: number, y: number, maxRange: number): [number, number, number] {
  const mag = Math.hypot(x, y);
  const cx = mag > 1 ? x / mag : x;
  const cy = mag > 1 ? y / mag : y;
  const r = (cx * Math.cos(WHEEL_ANGLES.r) + cy * Math.sin(WHEEL_ANGLES.r)) * maxRange;
  const g = (cx * Math.cos(WHEEL_ANGLES.g) + cy * Math.sin(WHEEL_ANGLES.g)) * maxRange;
  const b = (cx * Math.cos(WHEEL_ANGLES.b) + cy * Math.sin(WHEEL_ANGLES.b)) * maxRange;
  return [
    Math.round(r * 1000) / 1000,
    Math.round(g * 1000) / 1000,
    Math.round(b * 1000) / 1000,
  ];
}

interface ColorWheelControlProps {
  title: string;
  subtitle: string;
  r: number;
  g: number;
  b: number;
  master: number;
  masterLabel: string;
  masterMin: number;
  masterMax: number;
  masterStep: number;
  maxChromaRange: number;
  onChangeRgb: (r: number, g: number, b: number) => void;
  onChangeMaster: (master: number) => void;
  onReset: () => void;
}

const ColorWheelControl: React.FC<ColorWheelControlProps> = ({
  title,
  subtitle,
  r,
  g,
  b,
  master,
  masterLabel,
  masterMin,
  masterMax,
  masterStep,
  maxChromaRange,
  onChangeRgb,
  onChangeMaster,
  onReset,
}) => {
  const diskRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);

  const [nx, ny] = rgbDeltaToWheelXY(r, g, b, maxChromaRange);

  const updateFromClient = (clientX: number, clientY: number) => {
    const el = diskRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const radius = Math.max(12, rect.width / 2 - 4);
    const dx = (clientX - cx) / radius;
    const dy = (clientY - cy) / radius;
    const [nr, ng, nb] = wheelXYToRgbDelta(dx, dy, maxChromaRange);
    onChangeRgb(nr, ng, nb);
  };

  return (
    <div className="p-2.5 rounded-lg bg-[#10131C] border border-slate-800/90 flex flex-col items-center gap-2">
      <div className="w-full flex items-center justify-between">
        <div>
          <p className="text-[11px] font-semibold text-slate-200 leading-tight">{title}</p>
          <p className="text-[9px] text-slate-500">{subtitle}</p>
        </div>
        <button
          type="button"
          onClick={onReset}
          title={`Restablecer ${title}`}
          className="p-1 rounded text-slate-500 hover:text-slate-200 hover:bg-slate-800 cursor-pointer"
        >
          <RotateCcw className="w-3 h-3" />
        </button>
      </div>

      <div
        ref={diskRef}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          setDragging(true);
          updateFromClient(e.clientX, e.clientY);
        }}
        onPointerMove={(e) => {
          if (!dragging) return;
          updateFromClient(e.clientX, e.clientY);
        }}
        onPointerUp={(e) => {
          if (dragging) {
            e.currentTarget.releasePointerCapture(e.pointerId);
            setDragging(false);
          }
        }}
        onDoubleClick={onReset}
        className="relative w-28 h-28 rounded-full border border-slate-700/90 cursor-crosshair select-none touch-none shadow-inner"
        style={{
          background:
            'radial-gradient(circle, rgba(22,26,36,0.92) 0%, rgba(22,26,36,0.55) 45%, rgba(22,26,36,0.12) 100%), conic-gradient(from 0deg, #ef4444, #eab308, #22c55e, #06b6d4, #3b82f6, #d946ef, #ef4444)',
        }}
      >
        <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
          <div className="w-full h-px bg-white/15" />
        </div>
        <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
          <div className="h-full w-px bg-white/15" />
        </div>
        <div
          className="absolute w-3.5 h-3.5 rounded-full border-2 border-white bg-slate-900/90 shadow-md pointer-events-none"
          style={{
            left: `${50 + nx * 44}%`,
            top: `${50 + ny * 44}%`,
            transform: 'translate(-50%, -50%)',
          }}
        />
      </div>

      <div className="w-full space-y-1">
        <div className="flex justify-between text-[10px] text-slate-400 font-mono tabular-nums">
          <span>{masterLabel}</span>
          <span>{master.toFixed(2)}</span>
        </div>
        <input
          type="range"
          min={masterMin}
          max={masterMax}
          step={masterStep}
          value={master}
          onChange={(e) => onChangeMaster(Number(e.target.value))}
          className="w-full accent-violet-500 h-1.5"
        />
        <div className="flex justify-between text-[9px] font-mono tabular-nums text-slate-500">
          <span className="text-red-400/90">R {r >= 0 ? `+${r.toFixed(2)}` : r.toFixed(2)}</span>
          <span className="text-emerald-400/90">G {g >= 0 ? `+${g.toFixed(2)}` : g.toFixed(2)}</span>
          <span className="text-blue-400/90">B {b >= 0 ? `+${b.toFixed(2)}` : b.toFixed(2)}</span>
        </div>
      </div>
    </div>
  );
};

const CURVE_CHANNELS: ReadonlyArray<{
  key: CurveChannelKey;
  label: string;
  stroke: string;
  isHueCurve: boolean;
}> = [
  { key: 'master', label: 'Master Y', stroke: '#e2e8f0', isHueCurve: false },
  { key: 'red', label: 'Rojo', stroke: '#ef4444', isHueCurve: false },
  { key: 'green', label: 'Verde', stroke: '#22c55e', isHueCurve: false },
  { key: 'blue', label: 'Azul', stroke: '#3b82f6', isHueCurve: false },
  { key: 'hueVsHue', label: 'Hue vs Hue', stroke: '#f59e0b', isHueCurve: true },
  { key: 'hueVsSat', label: 'Hue vs Sat', stroke: '#ec4899', isHueCurve: true },
  { key: 'hueVsLum', label: 'Hue vs Lum', stroke: '#a78bfa', isHueCurve: true },
  { key: 'lumVsSat', label: 'Lum vs Sat', stroke: '#38bdf8', isHueCurve: true },
];

interface CurveGraphEditorProps {
  channel: CurveChannelKey;
  points: ColorCurvePoint[];
  stroke: string;
  isHueCurve: boolean;
  onChangePoints: (next: ColorCurvePoint[]) => void;
  onResetChannel: () => void;
}

const CurveGraphEditor: React.FC<CurveGraphEditorProps> = ({
  channel,
  points,
  stroke,
  isHueCurve,
  onChangePoints,
  onResetChannel,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const W = 320;
  const H = 164;

  const sorted = useMemo(
    () => [...points].sort((a, b) => a.x - b.x),
    [points]
  );

  const pathD = useMemo(() => {
    const samples = 64;
    const cmds: string[] = [];
    for (let i = 0; i <= samples; i++) {
      const xNorm = i / samples;
      const yNorm = evaluateMonotoneCurve(sorted, xNorm);
      const sx = xNorm * W;
      const sy = (1 - yNorm) * H;
      cmds.push(`${i === 0 ? 'M' : 'L'}${sx.toFixed(1)},${sy.toFixed(1)}`);
    }
    return cmds.join(' ');
  }, [sorted]);

  const toNorm = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const y = Math.max(0, Math.min(1, 1 - (clientY - rect.top) / Math.max(1, rect.height)));
    return { x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 };
  };

  const handleSvgPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    const pos = toNorm(e.clientX, e.clientY);
    if (!pos) return;
    // Check if near an existing point
    let nearest = -1;
    let bestDist = 0.055;
    sorted.forEach((pt, idx) => {
      const d = Math.hypot(pt.x - pos.x, pt.y - pos.y);
      if (d < bestDist) {
        bestDist = d;
        nearest = idx;
      }
    });
    if (nearest >= 0) {
      e.currentTarget.setPointerCapture(e.pointerId);
      setActiveIdx(nearest);
      return;
    }
    if (sorted.length < 10) {
      const next = [...sorted, pos].sort((a, b) => a.x - b.x);
      const insertedIdx = next.findIndex((p) => p.x === pos.x && p.y === pos.y);
      onChangePoints(next);
      e.currentTarget.setPointerCapture(e.pointerId);
      setActiveIdx(insertedIdx >= 0 ? insertedIdx : null);
    }
  };

  const handleSvgPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (activeIdx === null) return;
    const pos = toNorm(e.clientX, e.clientY);
    if (!pos) return;
    const next = sorted.map((pt, idx) => {
      if (idx !== activeIdx) return pt;
      const isFirst = idx === 0;
      const isLast = idx === sorted.length - 1;
      const minX = isFirst ? 0 : Math.min(0.98, sorted[idx - 1].x + 0.02);
      const maxX = isLast ? 1 : Math.max(0.02, sorted[idx + 1].x - 0.02);
      const clampedX = isFirst ? 0 : isLast ? 1 : Math.max(minX, Math.min(maxX, pos.x));
      return { x: Math.round(clampedX * 1000) / 1000, y: pos.y };
    });
    onChangePoints(next);
  };

  const handleSvgPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (activeIdx !== null) {
      e.currentTarget.releasePointerCapture(e.pointerId);
      setActiveIdx(null);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-[10px] text-slate-400">
        <span>
          Click para añadir punto · Arrastra para moldear · Doble click en punto interior para borrar
        </span>
        <button
          type="button"
          onClick={onResetChannel}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 cursor-pointer"
        >
          <RotateCcw className="w-3 h-3" />
          Reset curva
        </button>
      </div>

      <div className="rounded-lg border border-slate-800 bg-[#080A0E] p-2">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${W} ${H}`}
          onPointerDown={handleSvgPointerDown}
          onPointerMove={handleSvgPointerMove}
          onPointerUp={handleSvgPointerUp}
          className="w-full h-40 cursor-crosshair select-none touch-none"
        >
          {/* Grid */}
          {[0.25, 0.5, 0.75].map((f) => (
            <React.Fragment key={f}>
              <line
                x1={f * W}
                y1={0}
                x2={f * W}
                y2={H}
                stroke="rgba(148,163,184,0.14)"
                strokeWidth="1"
              />
              <line
                x1={0}
                y1={f * H}
                x2={W}
                y2={f * H}
                stroke="rgba(148,163,184,0.14)"
                strokeWidth="1"
              />
            </React.Fragment>
          ))}

          {/* Baseline reference */}
          {isHueCurve ? (
            <line
              x1={0}
              y1={H / 2}
              x2={W}
              y2={H / 2}
              stroke="rgba(148,163,184,0.35)"
              strokeDasharray="4 3"
              strokeWidth="1"
            />
          ) : (
            <line
              x1={0}
              y1={H}
              x2={W}
              y2={0}
              stroke="rgba(148,163,184,0.28)"
              strokeDasharray="4 3"
              strokeWidth="1"
            />
          )}

          {/* Curve spline */}
          <path d={pathD} fill="none" stroke={stroke} strokeWidth="2.2" />

          {/* Draggable points */}
          {sorted.map((pt, idx) => (
            <circle
              key={`${channel}_${idx}`}
              cx={pt.x * W}
              cy={(1 - pt.y) * H}
              r={activeIdx === idx ? 5.5 : 4.5}
              fill="#0B0D12"
              stroke={stroke}
              strokeWidth="2"
              onDoubleClick={(ev) => {
                ev.stopPropagation();
                if (idx > 0 && idx < sorted.length - 1) {
                  onChangePoints(sorted.filter((_, i) => i !== idx));
                }
              }}
            />
          ))}
        </svg>

        {isHueCurve && channel !== 'lumVsSat' && (
          <div
            className="h-2 mt-1.5 rounded-sm opacity-80"
            style={{
              background:
                'linear-gradient(to right, #ef4444, #eab308, #22c55e, #06b6d4, #3b82f6, #d946ef, #ef4444)',
            }}
          />
        )}
        {channel === 'lumVsSat' && (
          <div
            className="h-2 mt-1.5 rounded-sm"
            style={{
              background: 'linear-gradient(to right, #090b10, #64748b, #f8fafc)',
            }}
          />
        )}
      </div>
    </div>
  );
};

export const ColorGradingStudioPanel: React.FC<ColorGradingStudioPanelProps> = ({
  selectedClip,
  visualClips,
  technicalStats,
  motionTracks = [],
  onSelectClip,
  onUpdateClip,
}) => {
  const [activeTab, setActiveTab] = useState<StudioTab>('wheels');
  const [activeCurve, setActiveCurve] = useState<CurveChannelKey>('master');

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

  const cc = targetClip?.colorCorrection ?? defaultColorCorrection();
  const pro: ProColorGradingConfig = cc.proGrading ?? defaultProColorGrading();

  const updatePro = (
    mutator: (draft: ProColorGradingConfig) => void,
    label: string,
    autoEnable = true
  ) => {
    if (!targetClip) return;
    const nextPro = cloneProColorGrading(pro);
    if (autoEnable) nextPro.enabled = true;
    mutator(nextPro);
    onUpdateClip(
      targetClip.id,
      {
        colorCorrection: {
          ...cc,
          proGrading: nextPro,
        },
      },
      label
    );
  };

  const handleAutoWhiteBalance = () => {
    if (!targetClip || !technicalStats) return;
    const wb = technicalStats.autoWhiteBalanceOffset;
    updatePro(
      (draft) => {
        draft.wheels.offset.r = Math.max(-0.5, Math.min(0.5, draft.wheels.offset.r + wb.r));
        draft.wheels.offset.g = Math.max(-0.5, Math.min(0.5, draft.wheels.offset.g + wb.g));
        draft.wheels.offset.b = Math.max(-0.5, Math.min(0.5, draft.wheels.offset.b + wb.b));
      },
      'Auto Balance de Blancos (Gray-World)'
    );
  };

  const handleExportCubeLut = () => {
    if (!targetClip) return;
    const safeName = targetClip.name.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40) || 'grade';
    const cubeText = bakeProColorGradingToCubeText(pro, 33, `Narrative_${safeName}`);
    const blob = new Blob([cubeText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeName}_33.cube`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const updatePrimaryWheel = (
    key: 'lift' | 'gamma' | 'gain' | 'offset',
    patch: Partial<ColorWheelVector>,
    label: string
  ) => {
    updatePro((draft) => {
      draft.wheels[key] = { ...draft.wheels[key], ...patch };
    }, label);
  };

  const updateHdrZone = (
    key: 'shadows' | 'midtones' | 'highlights',
    patch: Partial<HdrZoneWheelVector>,
    label: string
  ) => {
    updatePro((draft) => {
      draft.hdrZones.enabled = true;
      draft.hdrZones[key] = { ...draft.hdrZones[key], ...patch };
    }, label);
  };

  const activeCurveMeta =
    CURVE_CHANNELS.find((c) => c.key === activeCurve) ?? CURVE_CHANNELS[0];

  if (!targetClip) {
    return (
      <section className="flex-1 min-h-0 bg-[#0B0D12] p-6 flex items-center justify-center">
        <div className="max-w-md text-center space-y-2 p-5 rounded-xl border border-slate-800 bg-[#10131A]">
          <Palette className="w-6 h-6 text-violet-400 mx-auto" />
          <p className="text-sm font-semibold text-slate-200">Estudio de Color Profesional (B5)</p>
          <p className="text-xs text-slate-400">
            Añade y selecciona un clip de vídeo, imagen o capa de ajuste en la línea de tiempo para
            etalonar con ruedas primarias, zonas HDR, curvas RGB/HSL, RGB Mixer, Qualifier HSL, Power
            Windows y gestión de espacio de color (CST).
          </p>
        </div>
      </section>
    );
  }

  return (
    <section
      className="flex-1 min-h-0 bg-[#0B0D12] flex flex-col overflow-hidden"
      aria-label="Estudio de Color Profesional"
    >
      {/* Studio Top Bar */}
      <div className="px-3 py-2 border-b border-slate-800/90 bg-[#10131A] flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Palette className="w-4 h-4 text-violet-400 shrink-0" />
          <span className="text-xs font-semibold text-white">Color Pro</span>
          <select
            value={targetClip.id}
            onChange={(e) => onSelectClip(e.target.value)}
            className="max-w-[190px] px-2 py-1 rounded bg-[#0B0D12] border border-slate-700 text-[11px] text-slate-200 truncate"
            title="Clip objetivo de etalonaje"
          >
            {visualClips.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.kind})
              </option>
            ))}
          </select>

          <label className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-[#0B0D12] border border-slate-700 text-[11px] text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={pro.enabled}
              onChange={(e) =>
                updatePro(
                  (draft) => {
                    draft.enabled = e.target.checked;
                  },
                  e.target.checked ? 'Activar Color Pro' : 'Desactivar Color Pro',
                  false
                )
              }
              className="accent-violet-500"
            />
            {pro.enabled ? 'Activo' : 'Bypass'}
          </label>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {technicalStats && (
            <div className="hidden lg:flex items-center gap-2 px-2 py-1 rounded bg-[#0B0D12] border border-slate-800 text-[10px] font-mono tabular-nums">
              <span className="text-slate-400">IRE {technicalStats.avgIre.toFixed(0)}</span>
              <span
                className={
                  technicalStats.clippedBlacksPct > 2 ? 'text-amber-300' : 'text-slate-400'
                }
              >
                Negros {technicalStats.clippedBlacksPct.toFixed(1)}%
              </span>
              <span
                className={
                  technicalStats.clippedWhitesPct > 2 ? 'text-rose-300' : 'text-slate-400'
                }
              >
                Luces {technicalStats.clippedWhitesPct.toFixed(1)}%
              </span>
            </div>
          )}

          <button
            type="button"
            disabled={!technicalStats}
            onClick={handleAutoWhiteBalance}
            title="Compensa dominantes cromáticas (Gray-World) sobre el Offset"
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 disabled:opacity-40 text-[11px] text-cyan-200 cursor-pointer"
          >
            <Wand2 className="w-3.5 h-3.5" />
            Auto WB
          </button>

          <button
            type="button"
            onClick={handleExportCubeLut}
            title="Exportar el grado actual como LUT 3D estándar Adobe .cube (33×33×33)"
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-[11px] text-emerald-200 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Exportar .cube
          </button>

          <button
            type="button"
            onClick={() =>
              onUpdateClip(
                targetClip.id,
                {
                  colorCorrection: {
                    ...cc,
                    proGrading: defaultProColorGrading(),
                  },
                },
                'Restablecer Color Pro'
              )
            }
            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300 cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            Reset Pro
          </button>
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="px-3 py-1.5 border-b border-slate-800/80 bg-[#0D1017] flex items-center gap-1 overflow-x-auto shrink-0">
        {(
          [
            ['wheels', 'Primarias & Offset', Sliders],
            ['hdr', 'Ruedas HDR', Sun],
            ['curves', 'Curvas RGB / HSL', Sparkles],
            ['mixer', 'RGB Mixer', Grid3x3],
            ['qualifier', 'Qualifier HSL', Pipette],
            ['window', 'Power Windows', CircleDot],
            ['cst', 'Espacio Color (CST)', Layers],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setActiveTab(id)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] whitespace-nowrap cursor-pointer transition-colors ${
              activeTab === id
                ? 'bg-violet-600/25 text-violet-200 border border-violet-500/40 font-medium'
                : 'text-slate-400 hover:text-slate-200 border border-transparent'
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            {label}
          </button>
        ))}
      </div>

      {/* Active Studio Body */}
      <div className="flex-1 min-h-0 overflow-y-auto p-3">
        {activeTab === 'wheels' && (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <ColorWheelControl
              title="Lift"
              subtitle="Sombras"
              r={pro.wheels.lift.r}
              g={pro.wheels.lift.g}
              b={pro.wheels.lift.b}
              master={pro.wheels.lift.master}
              masterLabel="Y Lift"
              masterMin={-0.5}
              masterMax={0.5}
              masterStep={0.01}
              maxChromaRange={0.35}
              onChangeRgb={(r, g, b) => updatePrimaryWheel('lift', { r, g, b }, 'Ajustar rueda Lift')}
              onChangeMaster={(master) => updatePrimaryWheel('lift', { master }, 'Ajustar Y Lift')}
              onReset={() =>
                updatePrimaryWheel('lift', { r: 0, g: 0, b: 0, master: 0 }, 'Restablecer Lift')
              }
            />
            <ColorWheelControl
              title="Gamma"
              subtitle="Medios"
              r={pro.wheels.gamma.r}
              g={pro.wheels.gamma.g}
              b={pro.wheels.gamma.b}
              master={pro.wheels.gamma.master}
              masterLabel="Y Gamma"
              masterMin={-0.5}
              masterMax={0.5}
              masterStep={0.01}
              maxChromaRange={0.45}
              onChangeRgb={(r, g, b) =>
                updatePrimaryWheel('gamma', { r, g, b }, 'Ajustar rueda Gamma')
              }
              onChangeMaster={(master) => updatePrimaryWheel('gamma', { master }, 'Ajustar Y Gamma')}
              onReset={() =>
                updatePrimaryWheel('gamma', { r: 0, g: 0, b: 0, master: 0 }, 'Restablecer Gamma')
              }
            />
            <ColorWheelControl
              title="Gain"
              subtitle="Altas luces"
              r={pro.wheels.gain.r}
              g={pro.wheels.gain.g}
              b={pro.wheels.gain.b}
              master={pro.wheels.gain.master}
              masterLabel="Y Gain"
              masterMin={-0.5}
              masterMax={0.8}
              masterStep={0.01}
              maxChromaRange={0.5}
              onChangeRgb={(r, g, b) => updatePrimaryWheel('gain', { r, g, b }, 'Ajustar rueda Gain')}
              onChangeMaster={(master) => updatePrimaryWheel('gain', { master }, 'Ajustar Y Gain')}
              onReset={() =>
                updatePrimaryWheel('gain', { r: 0, g: 0, b: 0, master: 0 }, 'Restablecer Gain')
              }
            />
            <ColorWheelControl
              title="Offset"
              subtitle="Desplazamiento global"
              r={pro.wheels.offset.r}
              g={pro.wheels.offset.g}
              b={pro.wheels.offset.b}
              master={pro.wheels.offset.master}
              masterLabel="Y Offset"
              masterMin={-0.5}
              masterMax={0.5}
              masterStep={0.01}
              maxChromaRange={0.35}
              onChangeRgb={(r, g, b) =>
                updatePrimaryWheel('offset', { r, g, b }, 'Ajustar rueda Offset')
              }
              onChangeMaster={(master) =>
                updatePrimaryWheel('offset', { master }, 'Ajustar Y Offset')
              }
              onReset={() =>
                updatePrimaryWheel('offset', { r: 0, g: 0, b: 0, master: 0 }, 'Restablecer Offset')
              }
            />
          </div>
        )}

        {activeTab === 'hdr' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3 p-2.5 rounded-lg bg-[#10131C] border border-slate-800">
              <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={pro.hdrZones.enabled}
                  onChange={(e) =>
                    updatePro(
                      (draft) => {
                        draft.hdrZones.enabled = e.target.checked;
                      },
                      'Activar ruedas HDR por zonas'
                    )
                  }
                  className="accent-violet-500"
                />
                Activar Ruedas HDR (Sombras / Medios / Altas Luces)
              </label>

              <div className="flex items-center gap-4 text-[11px] text-slate-300">
                <label className="flex items-center gap-2">
                  <span>Pivote sombras ({pro.hdrZones.shadowPivot.toFixed(2)})</span>
                  <input
                    type="range"
                    min={0.1}
                    max={0.48}
                    step={0.02}
                    value={pro.hdrZones.shadowPivot}
                    onChange={(e) =>
                      updatePro(
                        (draft) => {
                          draft.hdrZones.shadowPivot = Number(e.target.value);
                        },
                        'Ajustar pivote de sombras HDR'
                      )
                    }
                    className="w-24 accent-violet-500"
                  />
                </label>
                <label className="flex items-center gap-2">
                  <span>Pivote luces ({pro.hdrZones.highlightPivot.toFixed(2)})</span>
                  <input
                    type="range"
                    min={0.52}
                    max={0.92}
                    step={0.02}
                    value={pro.hdrZones.highlightPivot}
                    onChange={(e) =>
                      updatePro(
                        (draft) => {
                          draft.hdrZones.highlightPivot = Number(e.target.value);
                        },
                        'Ajustar pivote de altas luces HDR'
                      )
                    }
                    className="w-24 accent-violet-500"
                  />
                </label>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {(
                [
                  ['shadows', 'Sombras HDR', 'Rango oscuro'],
                  ['midtones', 'Medios HDR', 'Tonos de piel y rango medio'],
                  ['highlights', 'Altas Luces HDR', 'Especulares y cielo'],
                ] as const
              ).map(([key, title, subtitle]) => (
                <ColorWheelControl
                  key={key}
                  title={title}
                  subtitle={subtitle}
                  r={pro.hdrZones[key].r}
                  g={pro.hdrZones[key].g}
                  b={pro.hdrZones[key].b}
                  master={pro.hdrZones[key].exposure}
                  masterLabel="Exposición (EV)"
                  masterMin={-2}
                  masterMax={2}
                  masterStep={0.05}
                  maxChromaRange={0.45}
                  onChangeRgb={(r, g, b) =>
                    updateHdrZone(key, { r, g, b }, `Ajustar color ${title}`)
                  }
                  onChangeMaster={(exposure) =>
                    updateHdrZone(key, { exposure }, `Ajustar EV ${title}`)
                  }
                  onReset={() =>
                    updateHdrZone(
                      key,
                      { r: 0, g: 0, b: 0, exposure: 0 },
                      `Restablecer ${title}`
                    )
                  }
                />
              ))}
            </div>
          </div>
        )}

        {activeTab === 'curves' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
            <div className="lg:col-span-4 space-y-2">
              <p className="text-[11px] font-medium text-slate-300">Canal de curva</p>
              <div className="grid grid-cols-2 gap-1.5">
                {CURVE_CHANNELS.map((ch) => (
                  <button
                    key={ch.key}
                    type="button"
                    onClick={() => setActiveCurve(ch.key)}
                    className={`px-2 py-1.5 rounded text-[11px] text-left border cursor-pointer flex items-center gap-1.5 ${
                      activeCurve === ch.key
                        ? 'bg-slate-800 border-violet-500/50 text-white font-medium'
                        : 'bg-[#10131C] border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: ch.stroke }}
                    />
                    <span className="truncate">{ch.label}</span>
                  </button>
                ))}
              </div>

              <div className="pt-2 border-t border-slate-800/80 space-y-1.5">
                <p className="text-[10px] text-slate-400">Presets rápidos de curva</p>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      updatePro((draft) => {
                        draft.curves.enabled = true;
                        draft.curves.master = [
                          { x: 0, y: 0 },
                          { x: 0.25, y: 0.19 },
                          { x: 0.5, y: 0.5 },
                          { x: 0.75, y: 0.82 },
                          { x: 1, y: 1 },
                        ];
                      }, 'Aplicar curva S cinematográfica')
                    }
                    className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-200 cursor-pointer"
                  >
                    Curva S Cine
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      updatePro((draft) => {
                        draft.curves.enabled = true;
                        draft.curves.master = [
                          { x: 0, y: 0.08 },
                          { x: 0.25, y: 0.24 },
                          { x: 0.75, y: 0.78 },
                          { x: 1, y: 0.94 },
                        ];
                      }, 'Aplicar curva Faded Film')
                    }
                    className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-200 cursor-pointer"
                  >
                    Faded Film
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      updatePro((draft) => {
                        draft.curves.enabled = true;
                        draft.curves.lumVsSat = [
                          { x: 0, y: 0.25 },
                          { x: 0.2, y: 0.5 },
                          { x: 0.85, y: 0.5 },
                          { x: 1, y: 0.25 },
                        ];
                      }, 'Desaturar extremos (Lum vs Sat)')
                    }
                    className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-200 cursor-pointer"
                  >
                    Limpiar Negros/Luces
                  </button>
                </div>
              </div>
            </div>

            <div className="lg:col-span-8">
              <CurveGraphEditor
                channel={activeCurve}
                points={pro.curves[activeCurve]}
                stroke={activeCurveMeta.stroke}
                isHueCurve={activeCurveMeta.isHueCurve}
                onChangePoints={(nextPts) =>
                  updatePro(
                    (draft) => {
                      draft.curves.enabled = true;
                      draft.curves[activeCurve] = nextPts;
                    },
                    `Ajustar curva ${activeCurveMeta.label}`
                  )
                }
                onResetChannel={() =>
                  updatePro(
                    (draft) => {
                      draft.curves[activeCurve] = activeCurveMeta.isHueCurve
                        ? [
                            { x: 0, y: 0.5 },
                            { x: 1, y: 0.5 },
                          ]
                        : [
                            { x: 0, y: 0 },
                            { x: 1, y: 1 },
                          ];
                    },
                    `Restablecer curva ${activeCurveMeta.label}`
                  )
                }
              />
            </div>
          </div>
        )}

        {activeTab === 'mixer' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-[#10131C] border border-slate-800">
              <div className="flex items-center gap-4">
                <label className="inline-flex items-center gap-2 text-xs text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pro.rgbMixer.enabled}
                    onChange={(e) =>
                      updatePro(
                        (draft) => {
                          draft.rgbMixer.enabled = e.target.checked;
                        },
                        'Activar RGB Mixer'
                      )
                    }
                    className="accent-violet-500"
                  />
                  Activar RGB Mixer (Matriz 3×3)
                </label>
                <label className="inline-flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pro.rgbMixer.preserveLuminance}
                    onChange={(e) =>
                      updatePro(
                        (draft) => {
                          draft.rgbMixer.preserveLuminance = e.target.checked;
                        },
                        'Preservar luminancia en RGB Mixer'
                      )
                    }
                    className="accent-cyan-500"
                  />
                  Preservar luminancia Rec.709
                </label>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    updatePro((draft) => {
                      draft.rgbMixer = {
                        ...draft.rgbMixer,
                        enabled: true,
                        rr: 0.2126,
                        rg: 0.7152,
                        rb: 0.0722,
                        gr: 0.2126,
                        gg: 0.7152,
                        gb: 0.0722,
                        br: 0.2126,
                        bg: 0.7152,
                        bb: 0.0722,
                      };
                    }, 'Preset RGB Mixer: Monocromo Cine')
                  }
                  className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-200 cursor-pointer"
                >
                  Monocromo
                </button>
                <button
                  type="button"
                  onClick={() =>
                    updatePro((draft) => {
                      draft.rgbMixer = {
                        ...draft.rgbMixer,
                        enabled: true,
                        rr: 1.15,
                        rg: -0.1,
                        rb: -0.05,
                        gr: -0.05,
                        gg: 1.05,
                        gb: 0.05,
                        br: -0.15,
                        bg: 0.2,
                        bb: 0.95,
                      };
                    }, 'Preset RGB Mixer: Teal Push')
                  }
                  className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-200 cursor-pointer"
                >
                  Teal Push
                </button>
                <button
                  type="button"
                  onClick={() =>
                    updatePro((draft) => {
                      draft.rgbMixer = {
                        enabled: true,
                        preserveLuminance: draft.rgbMixer.preserveLuminance,
                        rr: 1,
                        rg: 0,
                        rb: 0,
                        gr: 0,
                        gg: 1,
                        gb: 0,
                        br: 0,
                        bg: 0,
                        bb: 1,
                      };
                    }, 'Restablecer matriz RGB Mixer')
                  }
                  className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-300 cursor-pointer"
                >
                  Identidad
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {(
                [
                  ['Salida Rojo', 'text-red-300', ['rr', 'rg', 'rb'] as const],
                  ['Salida Verde', 'text-emerald-300', ['gr', 'gg', 'gb'] as const],
                  ['Salida Azul', 'text-blue-300', ['br', 'bg', 'bb'] as const],
                ] as const
              ).map(([title, colorCls, keys]) => (
                <div
                  key={title}
                  className="p-2.5 rounded-lg bg-[#10131C] border border-slate-800 space-y-2"
                >
                  <p className={`text-[11px] font-semibold ${colorCls}`}>{title}</p>
                  {keys.map((k, idx) => (
                    <div key={k}>
                      <div className="flex justify-between text-[10px] text-slate-400 font-mono tabular-nums">
                        <span>{['Entrada R', 'Entrada G', 'Entrada B'][idx]}</span>
                        <span>{pro.rgbMixer[k].toFixed(2)}</span>
                      </div>
                      <input
                        type="range"
                        min={-2}
                        max={2}
                        step={0.02}
                        value={pro.rgbMixer[k]}
                        onChange={(e) =>
                          updatePro(
                            (draft) => {
                              draft.rgbMixer.enabled = true;
                              draft.rgbMixer[k] = Number(e.target.value);
                            },
                            `Ajustar RGB Mixer ${k}`
                          )
                        }
                        className="w-full accent-violet-500 h-1.5"
                      />
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === 'qualifier' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div className="p-3 rounded-lg bg-[#10131C] border border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pro.qualifier.enabled}
                    onChange={(e) =>
                      updatePro(
                        (draft) => {
                          draft.qualifier.enabled = e.target.checked;
                        },
                        'Activar Qualifier HSL'
                      )
                    }
                    className="accent-violet-500"
                  />
                  Selección HSL Secundaria
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      updatePro(
                        (draft) => {
                          draft.qualifier.enabled = true;
                          draft.qualifier.showMask = !draft.qualifier.showMask;
                        },
                        'Alternar vista de máscara Qualifier HSL'
                      )
                    }
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] border cursor-pointer ${
                      pro.qualifier.showMask
                        ? 'bg-amber-500/25 border-amber-500/50 text-amber-200'
                        : 'bg-slate-800 border-slate-700 text-slate-300'
                    }`}
                  >
                    <Eye className="w-3 h-3" />
                    Ver Máscara
                  </button>
                  <label className="inline-flex items-center gap-1 text-[10px] text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={pro.qualifier.invert}
                      onChange={(e) =>
                        updatePro(
                          (draft) => {
                            draft.qualifier.enabled = true;
                            draft.qualifier.invert = e.target.checked;
                          },
                          'Invertir selección HSL'
                        )
                      }
                      className="accent-violet-500"
                    />
                    Invertir
                  </label>
                </div>
              </div>

              {(
                [
                  ['hueCenter', 'Tono central (°)', 0, 360, 1],
                  ['hueWidth', 'Ancho de tono (°)', 5, 180, 1],
                  ['satMin', 'Saturación mín.', 0, 1, 0.02],
                  ['satMax', 'Saturación máx.', 0, 1, 0.02],
                  ['lumMin', 'Luminancia mín.', 0, 1, 0.02],
                  ['lumMax', 'Luminancia máx.', 0, 1, 0.02],
                  ['softness', 'Suavizado de borde', 0.01, 0.5, 0.01],
                ] as const
              ).map(([key, label, min, max, step]) => (
                <div key={key}>
                  <div className="flex justify-between text-[10px] text-slate-400 font-mono tabular-nums">
                    <span>{label}</span>
                    <span>
                      {pro.qualifier[key].toFixed(
                        key === 'hueCenter' || key === 'hueWidth' ? 0 : 2
                      )}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={min}
                    max={max}
                    step={step}
                    value={pro.qualifier[key]}
                    onChange={(e) =>
                      updatePro(
                        (draft) => {
                          draft.qualifier.enabled = true;
                          draft.qualifier[key] = Number(e.target.value);
                        },
                        `Ajustar Qualifier ${label}`
                      )
                    }
                    className="w-full accent-violet-500 h-1.5"
                  />
                </div>
              ))}
            </div>

            <div className="p-3 rounded-lg bg-[#10131C] border border-slate-800 space-y-2.5">
              <p className="text-xs font-medium text-slate-200">
                Grado Secundario (solo zona seleccionada)
              </p>
              <p className="text-[10px] text-slate-400">
                Aísla piel, cielo o un color específico para desplazar tono, saturación o brillo con
                paridad exacta vía LUT 33³ en exportación FFmpeg.
              </p>

              {(
                [
                  ['hueShiftDeg', 'Rotación de tono (°)', -180, 180, 1],
                  ['saturation', 'Saturación secundaria', 0, 2.5, 0.05],
                  ['brightness', 'Brillo secundario', -0.5, 0.5, 0.02],
                  ['tintR', 'Tinte Rojo', -0.5, 0.5, 0.02],
                  ['tintG', 'Tinte Verde', -0.5, 0.5, 0.02],
                  ['tintB', 'Tinte Azul', -0.5, 0.5, 0.02],
                ] as const
              ).map(([key, label, min, max, step]) => (
                <div key={key}>
                  <div className="flex justify-between text-[10px] text-slate-400 font-mono tabular-nums">
                    <span>{label}</span>
                    <span>{pro.qualifier[key].toFixed(key === 'hueShiftDeg' ? 0 : 2)}</span>
                  </div>
                  <input
                    type="range"
                    min={min}
                    max={max}
                    step={step}
                    value={pro.qualifier[key]}
                    onChange={(e) =>
                      updatePro(
                        (draft) => {
                          draft.qualifier.enabled = true;
                          draft.qualifier[key] = Number(e.target.value);
                        },
                        `Ajustar grado secundario ${label}`
                      )
                    }
                    className="w-full accent-cyan-500 h-1.5"
                  />
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === 'window' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div className="p-3 rounded-lg bg-[#10131C] border border-slate-800 space-y-2.5">
              <div className="flex items-center justify-between">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pro.powerWindow.enabled}
                    onChange={(e) =>
                      updatePro(
                        (draft) => {
                          draft.powerWindow.enabled = e.target.checked;
                        },
                        'Activar Power Window'
                      )
                    }
                    className="accent-violet-500"
                  />
                  Activar Power Window (viñeta / foco selectivo)
                </label>
                <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pro.powerWindow.invert}
                    onChange={(e) =>
                      updatePro(
                        (draft) => {
                          draft.powerWindow.enabled = true;
                          draft.powerWindow.invert = e.target.checked;
                        },
                        'Invertir Power Window'
                      )
                    }
                    className="accent-violet-500"
                  />
                  Invertir (afectar exterior)
                </label>
              </div>

              <div className="flex items-center gap-2">
                {(['ellipse', 'rectangle'] as const).map((shape) => (
                  <button
                    key={shape}
                    type="button"
                    onClick={() =>
                      updatePro(
                        (draft) => {
                          draft.powerWindow.enabled = true;
                          draft.powerWindow.shape = shape;
                        },
                        `Forma Power Window: ${shape}`
                      )
                    }
                    className={`flex-1 py-1.5 rounded text-xs border cursor-pointer ${
                      pro.powerWindow.shape === shape
                        ? 'bg-violet-600/25 border-violet-500/50 text-violet-100 font-medium'
                        : 'bg-[#0B0D12] border-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {shape === 'ellipse' ? 'Elipse / Circular' : 'Rectángulo'}
                  </button>
                ))}
              </div>

              {(
                [
                  ['x', 'Centro X', 0, 1, 0.01],
                  ['y', 'Centro Y', 0, 1, 0.01],
                  ['width', 'Ancho', 0.05, 1, 0.01],
                  ['height', 'Alto', 0.05, 1, 0.01],
                  ['rotationDeg', 'Rotación (°)', -180, 180, 1],
                  ['feather', 'Suavizado (Feather)', 0, 0.5, 0.01],
                ] as const
              ).map(([key, label, min, max, step]) => (
                <div key={key}>
                  <div className="flex justify-between text-[10px] text-slate-400 font-mono tabular-nums">
                    <span>{label}</span>
                    <span>
                      {key === 'rotationDeg'
                        ? `${pro.powerWindow[key].toFixed(0)}°`
                        : pro.powerWindow[key].toFixed(2)}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={min}
                    max={max}
                    step={step}
                    value={pro.powerWindow[key]}
                    onChange={(e) =>
                      updatePro(
                        (draft) => {
                          draft.powerWindow.enabled = true;
                          draft.powerWindow[key] = Number(e.target.value);
                        },
                        `Ajustar Power Window ${label}`
                      )
                    }
                    className="w-full accent-violet-500 h-1.5"
                  />
                </div>
              ))}

              <div className="pt-2 border-t border-slate-800 space-y-1">
                <label className="block text-[10px] text-slate-400">
                  Acoplar Power Window a Motion Track (Tracking 2D / Planar)
                </label>
                <select
                  value={pro.powerWindow.trackLink?.trackId ?? ''}
                  onChange={(e) => {
                    const tid = e.target.value;
                    updatePro(
                      (draft) => {
                        draft.powerWindow.enabled = true;
                        draft.powerWindow.trackLink = tid
                          ? defaultTrackParentingLink(tid)
                          : undefined;
                      },
                      tid ? 'Acoplar Power Window a track' : 'Desacoplar Power Window'
                    );
                  }}
                  className="w-full px-2 py-1 rounded bg-[#0B0D12] border border-slate-700 text-[11px] text-slate-100"
                >
                  <option value="">Sin acoplar (estática)</option>
                  {motionTracks.map((trk) => (
                    <option key={trk.id} value={trk.id}>
                      {trk.name} ({trk.mode})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Interactive Power Window mini-preview */}
            <div className="p-3 rounded-lg bg-[#10131C] border border-slate-800 flex flex-col justify-between gap-2">
              <p className="text-xs font-medium text-slate-200">Esquema geométrico 16:9</p>
              <div className="relative w-full aspect-video rounded bg-[#080A0E] border border-slate-800 overflow-hidden">
                <svg viewBox="0 0 160 90" className="w-full h-full">
                  <rect
                    x={0}
                    y={0}
                    width={160}
                    height={90}
                    fill={pro.powerWindow.invert ? 'rgba(139,92,246,0.22)' : 'transparent'}
                  />
                  <g
                    transform={`translate(${pro.powerWindow.x * 160} ${pro.powerWindow.y * 90}) rotate(${pro.powerWindow.rotationDeg})`}
                  >
                    {pro.powerWindow.shape === 'ellipse' ? (
                      <ellipse
                        cx={0}
                        cy={0}
                        rx={(pro.powerWindow.width * 160) / 2}
                        ry={(pro.powerWindow.height * 90) / 2}
                        fill={pro.powerWindow.invert ? '#080A0E' : 'rgba(139,92,246,0.28)'}
                        stroke="#a78bfa"
                        strokeWidth="1.2"
                      />
                    ) : (
                      <rect
                        x={-(pro.powerWindow.width * 160) / 2}
                        y={-(pro.powerWindow.height * 90) / 2}
                        width={pro.powerWindow.width * 160}
                        height={pro.powerWindow.height * 90}
                        fill={pro.powerWindow.invert ? '#080A0E' : 'rgba(139,92,246,0.28)'}
                        stroke="#a78bfa"
                        strokeWidth="1.2"
                      />
                    )}
                  </g>
                </svg>
              </div>
              <p className="text-[10px] text-slate-400">
                La máscara se rasteriza idénticamente en Canvas 2D y en exportación FFmpeg mediante{' '}
                <code className="text-slate-300">alphamerge + overlay</code>.
              </p>
            </div>
          </div>
        )}

        {activeTab === 'cst' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div className="p-3 rounded-lg bg-[#10131C] border border-slate-800 space-y-3">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={pro.colorSpace.enabled}
                  onChange={(e) =>
                    updatePro(
                      (draft) => {
                        draft.colorSpace.enabled = e.target.checked;
                      },
                      'Activar gestión de espacio de color (CST)'
                    )
                  }
                  className="accent-violet-500"
                />
                Activar Transformación de Espacio de Color (CST)
              </label>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    Espacio de entrada
                  </label>
                  <select
                    value={pro.colorSpace.inputSpace}
                    onChange={(e) =>
                      updatePro(
                        (draft) => {
                          draft.colorSpace.enabled = true;
                          draft.colorSpace.inputSpace = e.target.value as ColorSpaceId;
                        },
                        'Cambiar espacio de color de entrada'
                      )
                    }
                    className="w-full px-2.5 py-1.5 rounded bg-[#0B0D12] border border-slate-700 text-xs text-slate-100"
                  >
                    <option value="rec709">Rec. 709 (Gamma 2.4)</option>
                    <option value="srgb">sRGB (IEC 61966-2-1)</option>
                    <option value="rec2020">Rec. 2020 (UHD Wide Gamut)</option>
                    <option value="aces_cct">ACEScct (AP1 Log)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">
                    Espacio de salida
                  </label>
                  <select
                    value={pro.colorSpace.outputSpace}
                    onChange={(e) =>
                      updatePro(
                        (draft) => {
                          draft.colorSpace.enabled = true;
                          draft.colorSpace.outputSpace = e.target.value as ColorSpaceId;
                        },
                        'Cambiar espacio de color de salida'
                      )
                    }
                    className="w-full px-2.5 py-1.5 rounded bg-[#0B0D12] border border-slate-700 text-xs text-slate-100"
                  >
                    <option value="rec709">Rec. 709 (Gamma 2.4)</option>
                    <option value="srgb">sRGB (Web)</option>
                    <option value="rec2020">Rec. 2020 (UHD)</option>
                    <option value="aces_cct">ACEScct (Log)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[11px] text-slate-400 mb-1">
                  Mapeo tonal de altas luces (Tone Mapping)
                </label>
                <div className="flex gap-2">
                  {(
                    [
                      ['soft_rolloff', 'Soft Roll-off (Filmic)'],
                      ['clip', 'Recorte directo (Clip)'],
                    ] as const
                  ).map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() =>
                        updatePro(
                          (draft) => {
                            draft.colorSpace.enabled = true;
                            draft.colorSpace.toneMapMode = mode;
                          },
                          `Tone Mapping: ${label}`
                        )
                      }
                      className={`flex-1 py-1.5 rounded text-xs border cursor-pointer ${
                        pro.colorSpace.toneMapMode === mode
                          ? 'bg-violet-600/25 border-violet-500/50 text-violet-100 font-medium'
                          : 'bg-[#0B0D12] border-slate-800 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="p-3 rounded-lg bg-[#10131C] border border-slate-800 space-y-2 text-[11px] text-slate-300">
              <p className="font-semibold text-slate-200">
                Pipeline científico de color (Rec.709 / Rec.2020 / ACEScct)
              </p>
              <p className="text-slate-400 leading-relaxed">
                Cada ajuste en este estudio se compila en una tabla 3D Adobe{' '}
                <code className="text-slate-200">.cube (33×33×33)</code> compartida entre el monitor
                Canvas 2D y la exportación FFmpeg (<code className="text-slate-200">lut3d</code> +{' '}
                <code className="text-slate-200">setparams</code>), garantizando paridad cromática y
                reproducibilidad en <code className="text-slate-200">.narrative</code> v1.1.0.
              </p>
              <div className="pt-1 border-t border-slate-800/80 text-[10px] text-slate-400 space-y-1">
                <p className="font-medium text-slate-300">
                  Estándar objetivo (narrative-color-pipeline):
                </p>
                <p>• Espacio de entrega por defecto: Rec. 709 Gamma 2.4 · 0–100 IRE</p>
                <p>• Alerta automática de clipping: &gt; 2 % en negros (≤ 2/255) o luces (≥ 253/255)</p>
                <p>• Vectorscopio con línea de piel (I-line ~123°) y objetivos al 75 %</p>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
};

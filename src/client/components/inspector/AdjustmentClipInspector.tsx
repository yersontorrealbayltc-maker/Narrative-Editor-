import React, { useState } from 'react';
import {
  BookmarkPlus,
  ClipboardPaste,
  Copy,
  Diamond,
  GitBranch,
  Layers,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  ADJUSTMENT_PRESETS,
  defaultAdjustmentLayerConfig,
  defaultColorCorrection,
  defaultLayerMask,
  defaultTrackParentingLink,
} from '../../../core/editing/commands';
import { defaultBezierMaskPoints } from '../../../core/editing/maskEngine';
import { BLEND_MODE_OPTIONS } from '../../../core/operators/blendModes';
import type {
  AdjustmentInfluenceMode,
  BlendMode2D,
  ColorCorrection,
  MotionTrack,
  SavedAdjustmentPreset,
  TimelineClip,
  TimelineTrack,
  WorkMode,
} from '../../../core/types';
import { BezierMaskEditor } from './BezierMaskEditor';
import { Lut3DSection } from './Lut3DSection';

interface AdjustmentClipInspectorProps {
  projectId?: string;
  workMode: WorkMode;
  clip: TimelineClip;
  clipLocalSec: number;
  allClips?: TimelineClip[];
  motionTracks?: MotionTrack[];
  lowerVisualTracks: TimelineTrack[];
  customPresets?: SavedAdjustmentPreset[];
  hasCopiedAdjustment: boolean;
  onSeek?: (sec: number) => void;
  onUpdateClip: (clipId: string, patch: Partial<TimelineClip>, label: string) => void;
  onCopyAdjustmentConfig: (clip: TimelineClip) => void;
  onPasteAdjustmentConfig: (clipId: string) => void;
  onOpenAdjustmentInNodes?: (clip: TimelineClip) => void;
  onSaveAdjustmentPreset?: (clipId: string, name: string) => void;
  onApplySavedAdjustmentPreset?: (clipId: string, presetId: string) => void;
  onDeleteAdjustmentPreset?: (presetId: string) => void;
  onSetAdjustmentGroup?: (clipId: string, groupName: string) => void;
  onToggleAdjustmentGroupEnabled?: (groupId: string, enabled: boolean) => void;
  onUpsertMaskKeyframe?: (clipId: string, timeSec: number) => void;
  onRemoveMaskKeyframe?: (clipId: string, keyframeId: string) => void;
}

export const AdjustmentClipInspector: React.FC<AdjustmentClipInspectorProps> = ({
  projectId,
  workMode,
  clip,
  clipLocalSec,
  allClips = [],
  motionTracks = [],
  lowerVisualTracks,
  customPresets = [],
  hasCopiedAdjustment,
  onSeek,
  onUpdateClip,
  onCopyAdjustmentConfig,
  onPasteAdjustmentConfig,
  onOpenAdjustmentInNodes,
  onSaveAdjustmentPreset,
  onApplySavedAdjustmentPreset,
  onDeleteAdjustmentPreset,
  onSetAdjustmentGroup,
  onToggleAdjustmentGroupEnabled,
  onUpsertMaskKeyframe,
  onRemoveMaskKeyframe,
}) => {
  const adj = clip.adjustment ?? defaultAdjustmentLayerConfig();
  const cc = clip.colorCorrection ?? defaultColorCorrection();
  const mask = adj.mask ?? defaultLayerMask();

  const [presetDraftName, setPresetDraftName] = useState('');
  const [groupDraftName, setGroupDraftName] = useState(adj.groupName ?? '');

  const groupMembers = adj.groupId
    ? allClips.filter((c) => c.kind === 'adjustment' && c.adjustment?.groupId === adj.groupId)
    : [];
  const anyGroupEnabled = groupMembers.some((c) => c.adjustment?.enabled !== false);

  const updateAdj = (
    patch: Partial<typeof adj>,
    ccPatch?: Partial<typeof cc>,
    label = 'Editar capa de ajuste'
  ) => {
    onUpdateClip(
      clip.id,
      {
        adjustment: { ...adj, ...patch },
        colorCorrection: ccPatch ? { ...cc, ...ccPatch } : cc,
      },
      label
    );
  };

  return (
    <div className="pt-3 border-t border-slate-800/80 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <label className="inline-flex items-center gap-2 font-medium text-amber-200 cursor-pointer">
          <input
            type="checkbox"
            checked={adj.enabled}
            onChange={(e) =>
              updateAdj({ enabled: e.target.checked }, undefined, 'Alternar capa de ajuste')
            }
            className="accent-amber-500"
          />
          Capa de ajuste activa
        </label>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => onCopyAdjustmentConfig(clip)}
            title="Copiar configuración completa (color, efectos, máscara y fusión)"
            className="p-1 rounded border border-slate-700 bg-[#141822] hover:bg-slate-800 text-slate-300 cursor-pointer"
          >
            <Copy className="w-3 h-3" />
          </button>
          <button
            type="button"
            disabled={!hasCopiedAdjustment}
            onClick={() => onPasteAdjustmentConfig(clip.id)}
            title="Pegar configuración copiada"
            className="p-1 rounded border border-slate-700 bg-[#141822] hover:bg-slate-800 disabled:opacity-35 text-slate-300 cursor-pointer"
          >
            <ClipboardPaste className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Built-in & Saveable Project Presets */}
      <div className="space-y-1.5">
        <label className="flex items-center gap-1 text-[11px] text-slate-400">
          <Sparkles className="w-3 h-3 text-amber-400" />
          Presets narrativos
        </label>
        <div className="grid grid-cols-2 gap-1.5">
          {ADJUSTMENT_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() =>
                onUpdateClip(
                  clip.id,
                  {
                    name: preset.name,
                    colorCorrection: { ...preset.colorCorrection },
                    adjustment: {
                      ...adj,
                      ...preset.adjustment,
                    },
                  },
                  `Aplicar preset ${preset.name}`
                )
              }
              title={preset.description}
              className={`px-2 py-1.5 rounded border text-left text-[10px] truncate cursor-pointer ${
                adj.presetName === preset.name
                  ? 'border-amber-400 bg-amber-500/20 text-amber-100'
                  : 'border-slate-700 bg-[#141822] text-slate-300 hover:bg-slate-800'
              }`}
            >
              {preset.name}
            </button>
          ))}
        </div>

        {customPresets.length > 0 && onApplySavedAdjustmentPreset && (
          <div className="space-y-1 pt-1">
            <p className="text-[10px] text-slate-400">Presets guardados en el proyecto</p>
            <div className="space-y-1">
              {customPresets.map((preset) => (
                <div
                  key={preset.id}
                  className="flex items-center gap-1 rounded border border-slate-800 bg-[#141821] px-2 py-1"
                >
                  <button
                    type="button"
                    onClick={() => onApplySavedAdjustmentPreset(clip.id, preset.id)}
                    className="flex-1 text-left text-[10px] text-slate-200 hover:text-amber-200 truncate cursor-pointer"
                  >
                    {preset.name}
                  </button>
                  {onDeleteAdjustmentPreset && (
                    <button
                      type="button"
                      onClick={() => onDeleteAdjustmentPreset(preset.id)}
                      title="Eliminar preset guardado"
                      className="p-0.5 text-slate-500 hover:text-red-400 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {onSaveAdjustmentPreset && (
          <div className="flex items-center gap-1 pt-1">
            <input
              type="text"
              value={presetDraftName}
              onChange={(e) => setPresetDraftName(e.target.value)}
              placeholder="Guardar ajuste como preset..."
              className="flex-1 px-2 py-1 rounded bg-[#0B0D12] border border-slate-700 text-[10px] text-slate-200 focus:outline-none focus:border-amber-500"
            />
            <button
              type="button"
              disabled={presetDraftName.trim().length === 0}
              onClick={() => {
                onSaveAdjustmentPreset(clip.id, presetDraftName.trim());
                setPresetDraftName('');
              }}
              title="Guardar preset en el proyecto"
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-35 text-[10px] text-amber-200 cursor-pointer"
            >
              <BookmarkPlus className="w-3 h-3" />
              Guardar
            </button>
          </div>
        )}
      </div>

      {/* Opacity / Intensity */}
      <div>
        <div className="flex justify-between text-[11px] text-slate-400 mb-1 tabular-nums">
          <span>Intensidad / Opacidad</span>
          <span className="font-mono">{Math.round(clip.transform.opacity * 100)}%</span>
        </div>
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={clip.transform.opacity}
          onChange={(e) =>
            onUpdateClip(
              clip.id,
              {
                transform: {
                  ...clip.transform,
                  opacity: Number(e.target.value),
                },
              },
              'Ajustar intensidad de capa'
            )
          }
          className="w-full accent-amber-500"
        />
      </div>

      {workMode !== 'simple' && (
        <>
          {/* Adjustment Layer Grouping */}
          {onSetAdjustmentGroup && (
            <div className="p-2 rounded bg-[#141821] border border-slate-800 space-y-1.5">
              <div className="flex items-center justify-between text-[10px] text-slate-400">
                <span className="inline-flex items-center gap-1 font-medium text-slate-300">
                  <Layers className="w-3 h-3 text-amber-400" />
                  Grupo de capas
                </span>
                {adj.groupId && (
                  <span className="text-[10px] text-amber-300">
                    {groupMembers.length} {groupMembers.length === 1 ? 'capa' : 'capas'}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1">
                <input
                  type="text"
                  value={groupDraftName}
                  onChange={(e) => setGroupDraftName(e.target.value)}
                  placeholder="Ej. Look Escena 1"
                  className="flex-1 px-2 py-1 rounded bg-[#0B0D12] border border-slate-700 text-[10px] text-slate-200 focus:outline-none focus:border-amber-500"
                />
                <button
                  type="button"
                  onClick={() => onSetAdjustmentGroup(clip.id, groupDraftName)}
                  className="px-2 py-1 rounded border border-slate-700 bg-[#0B0D12] hover:bg-slate-800 text-[10px] text-slate-200 cursor-pointer"
                >
                  {groupDraftName.trim() ? 'Agrupar' : 'Quitar'}
                </button>
              </div>
              {adj.groupId && onToggleAdjustmentGroupEnabled && (
                <button
                  type="button"
                  onClick={() => onToggleAdjustmentGroupEnabled(adj.groupId!, !anyGroupEnabled)}
                  className="w-full px-2 py-1 rounded border border-amber-500/30 bg-amber-500/10 hover:bg-amber-500/20 text-[10px] text-amber-200 cursor-pointer"
                >
                  {anyGroupEnabled
                    ? `Desactivar todo el grupo "${adj.groupName}"`
                    : `Activar todo el grupo "${adj.groupName}"`}
                </button>
              )}
            </div>
          )}

          {/* Blend Mode (10 modes) & Scope */}
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Modo de fusión</label>
              <select
                value={adj.blendMode}
                onChange={(e) =>
                  updateAdj(
                    { blendMode: e.target.value as BlendMode2D },
                    undefined,
                    'Cambiar fusión'
                  )
                }
                className="w-full px-2 py-1 rounded bg-[#0B0D12] border border-slate-700 text-slate-100"
              >
                {BLEND_MODE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Alcance</label>
              <select
                value={adj.influenceMode}
                onChange={(e) =>
                  updateAdj(
                    {
                      influenceMode: e.target.value as AdjustmentInfluenceMode,
                    },
                    undefined,
                    'Cambiar alcance de ajuste'
                  )
                }
                className="w-full px-2 py-1 rounded bg-[#0B0D12] border border-slate-700 text-slate-100"
              >
                <option value="all_below">Todas debajo</option>
                <option value="selected">Solo seleccionadas</option>
                <option value="exclude">Excluir pistas</option>
              </select>
            </div>
          </div>

          {adj.influenceMode !== 'all_below' && (
            <div className="p-2 rounded bg-[#141821] border border-slate-800 space-y-1">
              <p className="text-[10px] text-slate-400">
                {adj.influenceMode === 'selected' ? 'Pistas afectadas:' : 'Pistas excluidas:'}
              </p>
              {lowerVisualTracks.length > 0 ? (
                lowerVisualTracks.map((t) => {
                  const checked = adj.targetTrackIds.includes(t.id);
                  return (
                    <label
                      key={t.id}
                      className="flex items-center gap-2 text-[11px] text-slate-200 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          const nextIds = e.target.checked
                            ? [...adj.targetTrackIds, t.id]
                            : adj.targetTrackIds.filter((id) => id !== t.id);
                          updateAdj(
                            { targetTrackIds: nextIds },
                            undefined,
                            'Actualizar pistas objetivo'
                          );
                        }}
                        className="accent-amber-500"
                      />
                      <span className="truncate">{t.name}</span>
                    </label>
                  );
                })
              ) : (
                <p className="text-[10px] text-slate-500">
                  No hay pistas de vídeo/texto por debajo de esta pista.
                </p>
              )}
            </div>
          )}

          {/* Primary Color Correction */}
          <div className="pt-2 border-t border-slate-800 space-y-2">
            <p className="text-[11px] font-medium text-slate-300">
              Corrección de color de capa
            </p>
            {(
              [
                ['exposure', 'Exposición', -0.8, 0.8, 0.04],
                ['brightness', 'Brillo', -0.4, 0.4, 0.02],
                ['contrast', 'Contraste', 0.4, 2.0, 0.05],
                ['saturation', 'Saturación', 0, 2.4, 0.05],
                ['temperature', 'Temperatura', -1, 1, 0.05],
              ] as const
            ).map(([key, label, min, max, step]) => (
              <div key={key}>
                <div className="flex justify-between text-[11px] text-slate-400 tabular-nums">
                  <span>{label}</span>
                  <span className="font-mono">{cc[key].toFixed(2)}</span>
                </div>
                <input
                  type="range"
                  min={min}
                  max={max}
                  step={step}
                  value={cc[key]}
                  onChange={(e) =>
                    updateAdj({}, { [key]: Number(e.target.value) }, `Ajustar ${label}`)
                  }
                  className="w-full accent-amber-500"
                />
              </div>
            ))}

            {workMode === 'pro' &&
              (
                [
                  ['lift', 'Lift (Sombras)', -0.3, 0.3, 0.02, 0],
                  ['gamma', 'Gamma (Medios)', 0.5, 2.0, 0.05, 1],
                  ['gain', 'Gain (Luces)', 0.5, 2.0, 0.05, 1],
                ] as const
              ).map(([key, label, min, max, step, fallback]) => (
                <div key={key}>
                  <div className="flex justify-between text-[11px] text-slate-400 tabular-nums">
                    <span>{label}</span>
                    <span className="font-mono">{(cc[key] ?? fallback).toFixed(2)}</span>
                  </div>
                  <input
                    type="range"
                    min={min}
                    max={max}
                    step={step}
                    value={cc[key] ?? fallback}
                    onChange={(e) =>
                      updateAdj({}, { [key]: Number(e.target.value) }, `Ajustar ${label}`)
                    }
                    className="w-full accent-violet-500"
                  />
                </div>
              ))}
          </div>

          {/* Built-in Layer Optical Effects & LUT */}
          <div className="pt-2 border-t border-slate-800 space-y-2">
            <p className="text-[11px] font-medium text-slate-300">Efectos visuales reales</p>
            <div>
              <div className="flex justify-between text-[11px] text-slate-400">
                <span>Desenfoque (Blur)</span>
                <span className="font-mono">{(adj.blurAmount ?? 0).toFixed(1)} px</span>
              </div>
              <input
                type="range"
                min={0}
                max={24}
                step={0.5}
                value={adj.blurAmount ?? 0}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  updateAdj({ blurAmount: v }, { blur: v }, 'Ajustar desenfoque');
                }}
                className="w-full accent-amber-500"
              />
            </div>
            <div>
              <div className="flex justify-between text-[11px] text-slate-400">
                <span>Nitidez (Sharpen)</span>
                <span className="font-mono">{(adj.sharpenAmount ?? 0).toFixed(2)}</span>
              </div>
              <input
                type="range"
                min={0}
                max={3}
                step={0.1}
                value={adj.sharpenAmount ?? 0}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  updateAdj({ sharpenAmount: v }, { sharpen: v }, 'Ajustar nitidez');
                }}
                className="w-full accent-amber-500"
              />
            </div>
            <div>
              <div className="flex justify-between text-[11px] text-slate-400">
                <span>Glow HDR</span>
                <span className="font-mono">{Math.round((adj.glowAmount ?? 0) * 100)}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={adj.glowAmount ?? 0}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  updateAdj({ glowAmount: v }, { glow: v }, 'Ajustar Glow');
                }}
                className="w-full accent-amber-500"
              />
            </div>
            <div>
              <div className="flex justify-between text-[11px] text-slate-400">
                <span>Viñeta óptica</span>
                <span className="font-mono">
                  {Math.round((adj.vignetteAmount ?? 0) * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={adj.vignetteAmount ?? 0}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  updateAdj({ vignetteAmount: v }, { vignette: v }, 'Ajustar viñeta');
                }}
                className="w-full accent-amber-500"
              />
            </div>
            <div>
              <div className="flex justify-between text-[11px] text-slate-400">
                <span>Semitonos (Halftone)</span>
                <span className="font-mono">{Math.round((cc.halftone ?? 0) * 100)}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={cc.halftone ?? 0}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  updateAdj({}, { halftone: v }, 'Ajustar Halftone');
                }}
                className="w-full accent-amber-500"
              />
            </div>
            <Lut3DSection
              projectId={projectId}
              clipId={clip.id}
              colorCorrection={cc}
              onApplyLut={(nextLut, label) => {
                const nextCc: ColorCorrection = { ...cc };
                if (nextLut) nextCc.lut3d = nextLut;
                else delete nextCc.lut3d;
                onUpdateClip(clip.id, { colorCorrection: nextCc }, label);
              }}
            />
          </div>

          {/* 2D Mask: Ellipse / Rectangle / Freehand Bézier + Keyframes */}
          <div className="pt-2 border-t border-slate-800 space-y-2">
            <label className="flex items-center gap-2 text-[11px] font-medium text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={mask.enabled}
                onChange={(e) =>
                  updateAdj(
                    { mask: { ...mask, enabled: e.target.checked } },
                    undefined,
                    'Alternar máscara 2D'
                  )
                }
                className="accent-fuchsia-500"
              />
              Máscara 2D (geométrica, Bézier y keyframes)
            </label>

            {mask.enabled && (
              <div className="p-2 rounded bg-[#141821] border border-slate-800 space-y-2">
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={mask.shape}
                    onChange={(e) => {
                      const nextShape = e.target.value as 'rectangle' | 'ellipse' | 'bezier';
                      updateAdj(
                        {
                          mask: {
                            ...mask,
                            shape: nextShape,
                            ...(nextShape === 'bezier' && (!mask.points || mask.points.length < 3)
                              ? { points: defaultBezierMaskPoints() }
                              : {}),
                          },
                        },
                        undefined,
                        'Cambiar forma de máscara'
                      );
                    }}
                    className="px-2 py-1 rounded bg-[#0B0D12] border border-slate-700 text-slate-100"
                  >
                    <option value="ellipse">Elipse</option>
                    <option value="rectangle">Rectángulo</option>
                    <option value="bezier">Trazado libre (Bézier)</option>
                  </select>
                  <label className="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={mask.invert}
                      onChange={(e) =>
                        updateAdj(
                          { mask: { ...mask, invert: e.target.checked } },
                          undefined,
                          'Invertir máscara'
                        )
                      }
                      className="accent-fuchsia-500"
                    />
                    Invertir
                  </label>
                </div>

                {mask.shape === 'bezier' ? (
                  <BezierMaskEditor
                    compact
                    points={mask.points}
                    rotationDeg={mask.rotationDeg ?? 0}
                    onChangeRotationDeg={(deg) =>
                      updateAdj(
                        { mask: { ...mask, rotationDeg: deg } },
                        undefined,
                        'Rotar máscara de capa de ajuste'
                      )
                    }
                    onChange={(nextPoints) =>
                      updateAdj(
                        { mask: { ...mask, points: nextPoints } },
                        undefined,
                        'Editar trazado Bézier de máscara'
                      )
                    }
                  />
                ) : (
                  (
                    [
                      ['x', 'Centro X', 0, 1, 0.02],
                      ['y', 'Centro Y', 0, 1, 0.02],
                      ['width', 'Ancho', 0.1, 1, 0.02],
                      ['height', 'Alto', 0.1, 1, 0.02],
                    ] as const
                  ).map(([key, label, min, max, step]) => (
                    <div key={key}>
                      <div className="flex justify-between text-[10px] text-slate-400">
                        <span>{label}</span>
                        <span className="font-mono">{mask[key].toFixed(2)}</span>
                      </div>
                      <input
                        type="range"
                        min={min}
                        max={max}
                        step={step}
                        value={mask[key]}
                        onChange={(e) =>
                          updateAdj(
                            {
                              mask: {
                                ...mask,
                                [key]: Number(e.target.value),
                              },
                            },
                            undefined,
                            `Ajustar máscara ${label}`
                          )
                        }
                        className="w-full accent-fuchsia-500"
                      />
                    </div>
                  ))
                )}

                <div>
                  <div className="flex justify-between text-[10px] text-slate-400">
                    <span>Suavizado (Feather)</span>
                    <span className="font-mono">{mask.feather.toFixed(2)}</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={0.4}
                    step={0.01}
                    value={mask.feather}
                    onChange={(e) =>
                      updateAdj(
                        { mask: { ...mask, feather: Number(e.target.value) } },
                        undefined,
                        'Ajustar suavizado de máscara'
                      )
                    }
                    className="w-full accent-fuchsia-500"
                  />
                </div>

                {motionTracks.length > 0 && (
                  <div className="pt-1.5 border-t border-slate-800 space-y-1">
                    <label className="block text-[10px] text-slate-400">
                      Acoplar máscara a Motion Track
                    </label>
                    <select
                      value={mask.trackLink?.trackId ?? ''}
                      onChange={(e) => {
                        const tid = e.target.value;
                        const trk = motionTracks.find((t) => t.id === tid);
                        updateAdj(
                          {
                            mask: {
                              ...mask,
                              trackLink: tid
                                ? {
                                    ...defaultTrackParentingLink(tid),
                                    applyPerspective: trk?.mode === 'planar',
                                  }
                                : undefined,
                            },
                          },
                          undefined,
                          tid ? 'Acoplar máscara a track' : 'Desacoplar máscara de track'
                        );
                      }}
                      className="w-full px-2 py-1 rounded bg-[#0B0D12] border border-slate-700 text-[10px] text-slate-100"
                    >
                      <option value="">Sin acoplar</option>
                      {motionTracks.map((trk) => (
                        <option key={trk.id} value={trk.id}>
                          {trk.name} ({trk.mode})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Mask Keyframes */}
                {onUpsertMaskKeyframe && (
                  <div className="pt-1.5 border-t border-slate-800 space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] text-slate-400">
                        Animación de máscara ({mask.keyframes?.length ?? 0} kf)
                      </span>
                      <button
                        type="button"
                        onClick={() => onUpsertMaskKeyframe(clip.id, clipLocalSec)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-fuchsia-500/40 bg-fuchsia-500/15 hover:bg-fuchsia-500/25 text-[10px] text-fuchsia-200 cursor-pointer"
                      >
                        <Diamond className="w-2.5 h-2.5" />
                        Keyframe ({clipLocalSec.toFixed(2)}s)
                      </button>
                    </div>
                    {mask.keyframes && mask.keyframes.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {mask.keyframes.map((kf) => (
                          <div
                            key={kf.id}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-fuchsia-500/30 bg-fuchsia-500/10 text-[10px] text-fuchsia-200"
                          >
                            <button
                              type="button"
                              onClick={() => onSeek?.(clip.startSec + kf.timeSec)}
                              className="font-mono hover:underline cursor-pointer"
                            >
                              {kf.timeSec.toFixed(2)}s
                            </button>
                            {onRemoveMaskKeyframe && (
                              <button
                                type="button"
                                onClick={() => onRemoveMaskKeyframe(clip.id, kf.id)}
                                title="Eliminar keyframe de máscara"
                                className="text-fuchsia-300/70 hover:text-red-400 cursor-pointer"
                              >
                                ×
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {onOpenAdjustmentInNodes && (
            <button
              type="button"
              onClick={() => onOpenAdjustmentInNodes(clip)}
              className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-2 rounded border border-violet-500/40 bg-violet-500/15 hover:bg-violet-500/25 text-[11px] font-medium text-violet-200 cursor-pointer"
            >
              <GitBranch className="w-3.5 h-3.5" />
              {adj.nodeGraph?.enabled
                ? 'Editar Grafo Nodal de Capa'
                : 'Convertir en Grafo de Nodos'}
            </button>
          )}
        </>
      )}
    </div>
  );
};

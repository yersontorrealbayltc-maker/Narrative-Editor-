import React from 'react';
import {
  ArrowDown,
  ArrowUp,
  GitBranch,
  Palette,
  RotateCcw,
  Sliders,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { defaultColorCorrection } from '../../../core/editing/commands';
import {
  buildEffectDefaultParams,
  getOperator,
  getOperatorCompatibilityWarning,
} from '../../../core/operators';
import type {
  ColorCorrection,
  EffectInstance,
  TimelineClip,
  WorkMode,
} from '../../../core/types';
import { EffectsLibraryBrowser } from './EffectsLibraryBrowser';
import { Lut3DSection } from './Lut3DSection';

interface ClipColorInspectorProps {
  projectId?: string;
  workMode: WorkMode;
  clip: TimelineClip;
  onUpdateClip: (clipId: string, patch: Partial<TimelineClip>, label: string) => void;
  onOpenColorStudio?: (clip: TimelineClip) => void;
}

export const ClipColorInspector: React.FC<ClipColorInspectorProps> = ({
  projectId,
  workMode,
  clip,
  onUpdateClip,
  onOpenColorStudio,
}) => {
  const cc = clip.colorCorrection ?? defaultColorCorrection();

  return (
    <div className="pt-3 border-t border-slate-800/80 space-y-2.5">
      <div className="flex items-center justify-between">
        <span className="font-medium text-slate-300 flex items-center gap-1.5">
          <Sliders className="w-3.5 h-3.5 text-blue-400" />
          Color y efectos
        </span>
        <button
          type="button"
          onClick={() =>
            onUpdateClip(
              clip.id,
              { colorCorrection: defaultColorCorrection() },
              'Restablecer color y efectos'
            )
          }
          className="text-[10px] text-slate-400 hover:text-white cursor-pointer"
        >
          Reset
        </button>
      </div>

      {(
        workMode === 'simple'
          ? ([
              ['brightness', 'Brillo', -0.4, 0.4, 0.02],
              ['contrast', 'Contraste', 0.5, 1.8, 0.05],
              ['saturation', 'Saturación', 0, 2, 0.05],
            ] as const)
          : ([
              ['exposure', 'Exposición', -0.8, 0.8, 0.04],
              ['brightness', 'Brillo', -0.4, 0.4, 0.02],
              ['contrast', 'Contraste', 0.5, 1.8, 0.05],
              ['saturation', 'Saturación', 0, 2, 0.05],
              ['temperature', 'Temperatura', -1, 1, 0.05],
            ] as const)
      ).map(([key, label, min, max, step]) => (
        <div key={key}>
          <div className="flex justify-between text-[11px] text-slate-400 mb-0.5 tabular-nums">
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
              onUpdateClip(
                clip.id,
                {
                  colorCorrection: {
                    ...cc,
                    [key]: Number(e.target.value),
                  },
                },
                `Ajustar ${label}`
              )
            }
            className="w-full accent-blue-500"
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
            <div className="flex justify-between text-[11px] text-slate-400 mb-0.5 tabular-nums">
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
                onUpdateClip(
                  clip.id,
                  {
                    colorCorrection: {
                      ...cc,
                      [key]: Number(e.target.value),
                    },
                  },
                  `Ajustar ${label}`
                )
              }
              className="w-full accent-violet-500"
            />
          </div>
        ))}

      {workMode !== 'simple' &&
        (
          [
            ['blur', 'Desenfoque (Blur)', 0, 24, 0.5, 0],
            ['sharpen', 'Nitidez (Sharpen)', 0, 3, 0.1, 0],
            ['glow', 'Glow HDR', 0, 1, 0.05, 0],
            ['vignette', 'Viñeta', 0, 1, 0.05, 0],
            ['halftone', 'Semitonos (Halftone)', 0, 1, 0.05, 0],
          ] as const
        ).map(([key, label, min, max, step, fallback]) => (
          <div key={key}>
            <div className="flex justify-between text-[11px] text-slate-400 mb-0.5 tabular-nums">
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
                onUpdateClip(
                  clip.id,
                  {
                    colorCorrection: {
                      ...cc,
                      [key]: Number(e.target.value),
                    },
                  },
                  `Ajustar ${label}`
                )
              }
              className="w-full accent-blue-500"
            />
          </div>
        ))}

      {workMode !== 'simple' && (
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
      )}
      {workMode !== 'simple' && onOpenColorStudio && (
        <button
          type="button"
          onClick={() => onOpenColorStudio(clip)}
          className="w-full inline-flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-violet-500/15 hover:bg-violet-500/25 border border-violet-500/35 text-[11px] font-medium text-violet-200 cursor-pointer transition-colors"
        >
          <span className="inline-flex items-center gap-1.5">
            <Palette className="w-3.5 h-3.5 text-amber-300" />
            Abrir Estudio Color Pro
          </span>
          {cc.proGrading?.enabled && (
            <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[9px]">
              Activo
            </span>
          )}
        </button>
      )}
    </div>
  );
};

interface ClipEffectsChainInspectorProps {
  workMode: WorkMode;
  clip: TimelineClip;
  onAddClipEffect: (clipId: string, effectType: string) => void;
  onUpdateClipEffect: (
    clipId: string,
    effectId: string,
    patch: Partial<Pick<EffectInstance, 'enabled' | 'params'>>
  ) => void;
  onRemoveClipEffect: (clipId: string, effectId: string) => void;
  onReorderClipEffect?: (clipId: string, effectId: string, direction: -1 | 1) => void;
  onApplyEffectRecipe?: (clipId: string, recipeId: string) => void;
  onOpenClipEffectsInNodes?: (clip: TimelineClip) => void;
}

export const ClipEffectsChainInspector: React.FC<ClipEffectsChainInspectorProps> = ({
  workMode,
  clip,
  onAddClipEffect,
  onUpdateClipEffect,
  onRemoveClipEffect,
  onReorderClipEffect,
  onApplyEffectRecipe,
  onOpenClipEffectsInNodes,
}) => {
  return (
    <div className="pt-3 border-t border-slate-800 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
          <p className="text-[11px] font-medium text-slate-300">
            Cadena de efectos ({clip.effects.length})
          </p>
        </div>
        {onOpenClipEffectsInNodes && clip.effects.length > 0 && (
          <button
            type="button"
            onClick={() => onOpenClipEffectsInNodes(clip)}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-violet-500/15 border border-violet-500/35 text-[10px] text-violet-200 hover:bg-violet-500/25 cursor-pointer"
            title="Desplegar cadena de efectos en el Compositor Nodal"
          >
            <GitBranch className="w-3 h-3" />
            Abrir como nodos
          </button>
        )}
      </div>

      <EffectsLibraryBrowser
        workMode={workMode}
        onAddEffect={(effectType) => onAddClipEffect(clip.id, effectType)}
        onApplyRecipe={
          onApplyEffectRecipe ? (recipeId) => onApplyEffectRecipe(clip.id, recipeId) : undefined
        }
      />

      {clip.effects.length === 0 ? (
        <p className="text-[10px] text-slate-500">
          Añade efectos o recetas con paridad real Preview ↔ FFmpeg; luego puedes desplegarlos como grafo nodal.
        </p>
      ) : (
        <div className="space-y-2">
          {clip.effects.map((eff, idx) => {
            const op = getOperator(eff.type);
            const warn = getOperatorCompatibilityWarning(eff.type);
            return (
              <div
                key={eff.id}
                className="p-2 rounded-lg bg-[#141821] border border-slate-800 space-y-2"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <label className="flex items-center gap-1.5 text-[11px] text-slate-200 cursor-pointer min-w-0">
                    <input
                      type="checkbox"
                      checked={eff.enabled}
                      onChange={(e) =>
                        onUpdateClipEffect(clip.id, eff.id, {
                          enabled: e.target.checked,
                        })
                      }
                      className="accent-emerald-500 shrink-0"
                    />
                    <span className="font-medium truncate">{op?.label ?? eff.type}</span>
                  </label>
                  <div className="flex items-center gap-0.5 shrink-0">
                    {onReorderClipEffect && clip.effects.length > 1 && (
                      <>
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => onReorderClipEffect(clip.id, eff.id, -1)}
                          className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
                          title="Subir en la cadena"
                          aria-label={`Subir efecto ${op?.label ?? eff.type}`}
                        >
                          <ArrowUp className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === clip.effects.length - 1}
                          onClick={() => onReorderClipEffect(clip.id, eff.id, 1)}
                          className="p-1 rounded text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-30 cursor-pointer"
                          title="Bajar en la cadena"
                          aria-label={`Bajar efecto ${op?.label ?? eff.type}`}
                        >
                          <ArrowDown className="w-3 h-3" />
                        </button>
                      </>
                    )}
                    {op && (
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateClipEffect(clip.id, eff.id, {
                            params: buildEffectDefaultParams(op.id),
                          })
                        }
                        className="p-1 rounded text-slate-400 hover:text-blue-300 hover:bg-blue-500/10 cursor-pointer"
                        title="Restablecer parámetros por defecto"
                        aria-label={`Restablecer ${op.label}`}
                      >
                        <RotateCcw className="w-3 h-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onRemoveClipEffect(clip.id, eff.id)}
                      className="p-1 rounded text-slate-400 hover:text-red-300 hover:bg-red-500/10 cursor-pointer"
                      aria-label={`Eliminar efecto ${op?.label ?? eff.type}`}
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                {warn && <p className="text-[10px] text-amber-300">{warn}</p>}

                {op &&
                  eff.enabled &&
                  op.params.map((schema) => {
                    const currentVal =
                      eff.params[schema.key] !== undefined
                        ? eff.params[schema.key]
                        : schema.defaultValue;
                    if (schema.kind === 'number') {
                      const numVal = Number(currentVal);
                      return (
                        <div key={schema.key}>
                          <div className="flex justify-between text-[10px] text-slate-400 tabular-nums">
                            <span>{schema.label}</span>
                            <span className="font-mono">{numVal.toFixed(2)}</span>
                          </div>
                          <input
                            type="range"
                            min={schema.min ?? -10}
                            max={schema.max ?? 10}
                            step={schema.step ?? 0.05}
                            value={numVal}
                            onChange={(e) =>
                              onUpdateClipEffect(clip.id, eff.id, {
                                params: { [schema.key]: Number(e.target.value) },
                              })
                            }
                            className="w-full accent-emerald-500"
                          />
                        </div>
                      );
                    }
                    if (schema.kind === 'boolean') {
                      return (
                        <label
                          key={schema.key}
                          className="flex items-center gap-1.5 text-[10px] text-slate-300 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={Boolean(currentVal)}
                            onChange={(e) =>
                              onUpdateClipEffect(clip.id, eff.id, {
                                params: { [schema.key]: e.target.checked },
                              })
                            }
                            className="accent-emerald-500"
                          />
                          {schema.label}
                        </label>
                      );
                    }
                    if (schema.kind === 'enum' && schema.options) {
                      return (
                        <div key={schema.key}>
                          <label className="block text-[10px] text-slate-400 mb-0.5">
                            {schema.label}
                          </label>
                          <select
                            value={String(currentVal)}
                            onChange={(e) =>
                              onUpdateClipEffect(clip.id, eff.id, {
                                params: { [schema.key]: e.target.value },
                              })
                            }
                            className="w-full px-2 py-1 rounded bg-[#0B0D12] border border-slate-700 text-[10px] text-slate-100"
                          >
                            {schema.options.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      );
                    }
                    return null;
                  })}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

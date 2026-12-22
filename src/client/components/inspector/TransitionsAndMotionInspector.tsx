import React, { useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Diamond,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import type {
  Keyframe,
  TimelineClip,
  VideoTransitionType,
} from '../../../core/types';

const VIDEO_TRANSITION_OPTIONS: Array<{ value: VideoTransitionType; label: string }> = [
  { value: 'none', label: 'Sin transición' },
  { value: 'fade', label: 'Fundido (Fade)' },
  { value: 'dissolve', label: 'Disolución (Dissolve)' },
  { value: 'wipeleft', label: 'Barrido izquierda' },
  { value: 'wiperight', label: 'Barrido derecha' },
  { value: 'slideleft', label: 'Deslizar desde izq.' },
  { value: 'slideright', label: 'Deslizar desde der.' },
  { value: 'slideup', label: 'Deslizar desde abajo' },
  { value: 'slidedown', label: 'Deslizar desde arriba' },
];

const KEYFRAME_PROPERTY_LABELS: Record<Keyframe['property'], string> = {
  opacity: 'Opacidad',
  scale: 'Escala',
  x: 'Posición X',
  y: 'Posición Y',
  rotationDeg: 'Rotación',
  volume: 'Volumen',
  pan: 'Paneo estéreo',
};

interface TransitionsAndMotionInspectorProps {
  clip: TimelineClip;
  clipLocalSec: number;
  playheadInsideClip: boolean;
  hasPreviousClipOnTrack: boolean;
  getActivePropValue: (prop: Keyframe['property']) => number;
  onSeek?: (sec: number) => void;
  onUpdateClip: (clipId: string, patch: Partial<TimelineClip>, label: string) => void;
  onApplyCrossfadeToPrevious?: (
    clipId: string,
    transitionType: VideoTransitionType,
    durationSec: number
  ) => void;
  onUpsertKeyframe?: (
    clipId: string,
    property: Keyframe['property'],
    timeSec: number,
    value: number,
    easing: Keyframe['easing']
  ) => void;
  onRemoveKeyframe?: (clipId: string, keyframeId: string) => void;
}

export const TransitionsAndMotionInspector: React.FC<TransitionsAndMotionInspectorProps> = ({
  clip,
  clipLocalSec,
  playheadInsideClip,
  hasPreviousClipOnTrack,
  getActivePropValue,
  onSeek,
  onUpdateClip,
  onApplyCrossfadeToPrevious,
  onUpsertKeyframe,
  onRemoveKeyframe,
}) => {
  const [kfEasing, setKfEasing] = useState<Keyframe['easing']>('ease-in-out');

  const applyClipPropValue = (prop: Keyframe['property'], nextVal: number, label: string) => {
    const hasPropKfs = clip.keyframes.some((k) => k.property === prop);
    if (hasPropKfs && onUpsertKeyframe) {
      onUpsertKeyframe(clip.id, prop, clipLocalSec, nextVal, kfEasing);
      return;
    }
    if (prop === 'volume') {
      onUpdateClip(clip.id, { volume: nextVal }, label);
      return;
    }
    if (prop === 'pan') {
      onUpdateClip(
        clip.id,
        {
          audioProcessing: {
            ...(clip.audioProcessing ?? {}),
            pan: nextVal,
          },
        },
        label
      );
      return;
    }
    onUpdateClip(
      clip.id,
      {
        transform: {
          ...clip.transform,
          [prop]: nextVal,
        },
      },
      label
    );
  };

  const evalOpacity = getActivePropValue('opacity');
  const evalScale = getActivePropValue('scale');
  const evalRot = getActivePropValue('rotationDeg');
  const evalX = getActivePropValue('x');
  const evalY = getActivePropValue('y');

  return (
    <>
      <div className="pt-3 border-t border-slate-800/80 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="font-medium text-slate-300">Transiciones y fades</span>
          {(clip.transitionIn?.type && clip.transitionIn.type !== 'none') ||
          (clip.transitionOut?.type && clip.transitionOut.type !== 'none') ||
          (clip.audioFadeInSec ?? 0) > 0 ||
          (clip.audioFadeOutSec ?? 0) > 0 ? (
            <button
              type="button"
              onClick={() =>
                onUpdateClip(
                  clip.id,
                  {
                    transitionIn: undefined,
                    transitionOut: undefined,
                    audioFadeInSec: 0,
                    audioFadeOutSec: 0,
                  },
                  'Limpiar transiciones'
                )
              }
              className="text-[10px] text-slate-400 hover:text-white cursor-pointer"
            >
              Limpiar
            </button>
          ) : null}
        </div>

        {(clip.kind === 'video' || clip.kind === 'image' || clip.kind === 'text') && (
          <>
            <div className="space-y-1.5">
              <label className="block text-[11px] text-slate-400">
                Transición de entrada
              </label>
              <select
                aria-label="Transición de entrada"
                value={clip.transitionIn?.type ?? 'none'}
                onChange={(e) => {
                  const nextType = e.target.value as VideoTransitionType;
                  const maxDur = Math.max(0.2, clip.durationSec - 0.05);
                  const dur = Math.min(maxDur, clip.transitionIn?.durationSec ?? 0.6);
                  onUpdateClip(
                    clip.id,
                    {
                      transitionIn:
                        nextType === 'none'
                          ? undefined
                          : { type: nextType, durationSec: dur },
                    },
                    'Cambiar transición de entrada'
                  );
                }}
                className="w-full px-2 py-1 rounded bg-[#0B0D12] border border-slate-700 text-slate-100"
              >
                {VIDEO_TRANSITION_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              {clip.transitionIn && clip.transitionIn.type !== 'none' && (
                <div>
                  <div className="flex justify-between text-[10px] text-slate-400 tabular-nums">
                    <span>Duración entrada</span>
                    <span className="font-mono">
                      {clip.transitionIn.durationSec.toFixed(2)}s
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.1}
                    max={Math.min(5, Math.max(0.2, clip.durationSec - 0.05))}
                    step={0.05}
                    value={clip.transitionIn.durationSec}
                    onChange={(e) =>
                      onUpdateClip(
                        clip.id,
                        {
                          transitionIn: {
                            type: clip.transitionIn!.type,
                            durationSec: Number(e.target.value),
                          },
                        },
                        'Ajustar duración transición entrada'
                      )
                    }
                    className="w-full accent-blue-500"
                  />
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <label className="block text-[11px] text-slate-400">
                Transición de salida
              </label>
              <select
                aria-label="Transición de salida"
                value={clip.transitionOut?.type ?? 'none'}
                onChange={(e) => {
                  const nextType = e.target.value as VideoTransitionType;
                  const maxDur = Math.max(0.2, clip.durationSec - 0.05);
                  const dur = Math.min(maxDur, clip.transitionOut?.durationSec ?? 0.6);
                  onUpdateClip(
                    clip.id,
                    {
                      transitionOut:
                        nextType === 'none'
                          ? undefined
                          : { type: nextType, durationSec: dur },
                    },
                    'Cambiar transición de salida'
                  );
                }}
                className="w-full px-2 py-1 rounded bg-[#0B0D12] border border-slate-700 text-slate-100"
              >
                {VIDEO_TRANSITION_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              {clip.transitionOut && clip.transitionOut.type !== 'none' && (
                <div>
                  <div className="flex justify-between text-[10px] text-slate-400 tabular-nums">
                    <span>Duración salida</span>
                    <span className="font-mono">
                      {clip.transitionOut.durationSec.toFixed(2)}s
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.1}
                    max={Math.min(5, Math.max(0.2, clip.durationSec - 0.05))}
                    step={0.05}
                    value={clip.transitionOut.durationSec}
                    onChange={(e) =>
                      onUpdateClip(
                        clip.id,
                        {
                          transitionOut: {
                            type: clip.transitionOut!.type,
                            durationSec: Number(e.target.value),
                          },
                        },
                        'Ajustar duración transición salida'
                      )
                    }
                    className="w-full accent-blue-500"
                  />
                </div>
              )}
            </div>
          </>
        )}

        {(clip.kind === 'video' || clip.kind === 'audio') && (
          <div className="grid grid-cols-2 gap-2 pt-1">
            <div>
              <div className="flex justify-between text-[10px] text-slate-400 tabular-nums">
                <span>Audio Fade-In</span>
                <span className="font-mono">{(clip.audioFadeInSec ?? 0).toFixed(2)}s</span>
              </div>
              <input
                type="range"
                aria-label="Audio Fade-In"
                min={0}
                max={Math.min(5, Math.max(0.5, clip.durationSec - 0.05))}
                step={0.05}
                value={clip.audioFadeInSec ?? 0}
                onChange={(e) =>
                  onUpdateClip(
                    clip.id,
                    { audioFadeInSec: Number(e.target.value) },
                    'Ajustar audio fade-in'
                  )
                }
                className="w-full accent-emerald-500"
              />
            </div>
            <div>
              <div className="flex justify-between text-[10px] text-slate-400 tabular-nums">
                <span>Audio Fade-Out</span>
                <span className="font-mono">{(clip.audioFadeOutSec ?? 0).toFixed(2)}s</span>
              </div>
              <input
                type="range"
                aria-label="Audio Fade-Out"
                min={0}
                max={Math.min(5, Math.max(0.5, clip.durationSec - 0.05))}
                step={0.05}
                value={clip.audioFadeOutSec ?? 0}
                onChange={(e) =>
                  onUpdateClip(
                    clip.id,
                    { audioFadeOutSec: Number(e.target.value) },
                    'Ajustar audio fade-out'
                  )
                }
                className="w-full accent-emerald-500"
              />
            </div>
          </div>
        )}

        {hasPreviousClipOnTrack && onApplyCrossfadeToPrevious && (
          <button
            type="button"
            onClick={() =>
              onApplyCrossfadeToPrevious(
                clip.id,
                clip.transitionIn?.type && clip.transitionIn.type !== 'none'
                  ? clip.transitionIn.type
                  : 'dissolve',
                0.6
              )
            }
            className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded border border-cyan-500/40 bg-cyan-500/10 hover:bg-cyan-500/20 text-[11px] text-cyan-200 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5 text-cyan-400" />
            Crossfade con clip anterior (0.6s)
          </button>
        )}
      </div>

      {(clip.kind === 'video' || clip.kind === 'image' || clip.kind === 'text') && (
        <div className="pt-3 border-t border-slate-800/80 space-y-3">
          <div className="flex items-center justify-between">
            <p className="font-medium text-slate-300">Transformación</p>
            {clip.kind !== 'text' && (
              <button
                type="button"
                onClick={() =>
                  onUpdateClip(
                    clip.id,
                    {
                      transform: {
                        x: 0,
                        y: 0,
                        scale: 1,
                        rotationDeg: 0,
                        opacity: 1,
                      },
                      keyframes: clip.keyframes.filter((k) => k.property === 'volume'),
                    },
                    'Restablecer transformación'
                  )
                }
                title="Restablecer transformación"
                className="inline-flex items-center gap-1 text-[10px] text-slate-400 hover:text-white cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                Reset
              </button>
            )}
          </div>

          <div>
            <div className="flex justify-between text-[11px] text-slate-400 mb-1 tabular-nums">
              <span>Opacidad</span>
              <span className="font-mono">{Math.round(evalOpacity * 100)}%</span>
            </div>
            <input
              type="range"
              aria-label="Opacidad"
              min={0}
              max={1}
              step={0.05}
              value={evalOpacity}
              onChange={(e) =>
                applyClipPropValue('opacity', Number(e.target.value), 'Ajustar opacidad')
              }
              className="w-full accent-blue-500"
            />
          </div>

          {clip.kind !== 'text' && (
            <>
              <div>
                <div className="flex justify-between text-[11px] text-slate-400 mb-1 tabular-nums">
                  <span>Escala</span>
                  <span className="font-mono">{Math.round(evalScale * 100)}%</span>
                </div>
                <input
                  type="range"
                  aria-label="Escala"
                  min={0.1}
                  max={2.5}
                  step={0.05}
                  value={evalScale}
                  onChange={(e) =>
                    applyClipPropValue('scale', Number(e.target.value), 'Ajustar escala')
                  }
                  className="w-full accent-blue-500"
                />
              </div>

              <div>
                <div className="flex justify-between text-[11px] text-slate-400 mb-1 tabular-nums">
                  <span>Rotación</span>
                  <span className="font-mono">{Math.round(evalRot)}°</span>
                </div>
                <input
                  type="range"
                  aria-label="Rotación"
                  min={-180}
                  max={180}
                  step={1}
                  value={evalRot}
                  onChange={(e) =>
                    applyClipPropValue(
                      'rotationDeg',
                      Number(e.target.value),
                      'Ajustar rotación'
                    )
                  }
                  className="w-full accent-blue-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Posición X</label>
                  <input
                    type="number"
                    step={0.05}
                    min={-1}
                    max={1}
                    value={Number(evalX.toFixed(2))}
                    onChange={(e) =>
                      applyClipPropValue('x', Number(e.target.value), 'Mover posición X')
                    }
                    className="w-full px-2 py-1 rounded bg-[#0B0D12] border border-slate-700 font-mono text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-slate-400 mb-1">Posición Y</label>
                  <input
                    type="number"
                    step={0.05}
                    min={-1}
                    max={1}
                    value={Number(evalY.toFixed(2))}
                    onChange={(e) =>
                      applyClipPropValue('y', Number(e.target.value), 'Mover posición Y')
                    }
                    className="w-full px-2 py-1 rounded bg-[#0B0D12] border border-slate-700 font-mono text-slate-100"
                  />
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {onUpsertKeyframe && onRemoveKeyframe && (
        <div className="pt-3 border-t border-slate-800/80 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-slate-300 flex items-center gap-1.5">
              <Diamond className="w-3.5 h-3.5 text-amber-400" />
              Keyframes ({clip.keyframes.length})
            </span>
            <div className="flex items-center gap-1.5">
              <span className="text-[10px] font-mono text-slate-400 tabular-nums">
                t={clipLocalSec.toFixed(2)}s
              </span>
              {!playheadInsideClip && onSeek && (
                <button
                  type="button"
                  onClick={() => onSeek(clip.startSec)}
                  className="text-[10px] text-amber-300 hover:underline cursor-pointer"
                >
                  Ir al clip
                </button>
              )}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <label className="text-[10px] text-slate-400">Interpolación</label>
            <select
              aria-label="Curva de interpolación de keyframe"
              value={kfEasing}
              onChange={(e) => setKfEasing(e.target.value as Keyframe['easing'])}
              className="px-2 py-0.5 rounded bg-[#0B0D12] border border-slate-700 text-[11px] text-slate-100"
            >
              <option value="linear">Lineal</option>
              <option value="ease-in">Ease In</option>
              <option value="ease-out">Ease Out</option>
              <option value="ease-in-out">Ease In-Out</option>
            </select>
          </div>

          <div className="space-y-1">
            {(clip.kind === 'audio'
              ? (['volume'] as Keyframe['property'][])
              : clip.kind === 'text'
                ? (['opacity'] as Keyframe['property'][])
                : clip.kind === 'image'
                  ? (['opacity', 'scale', 'x', 'y', 'rotationDeg'] as Keyframe['property'][])
                  : ([
                      'opacity',
                      'scale',
                      'x',
                      'y',
                      'rotationDeg',
                      'volume',
                    ] as Keyframe['property'][])
            ).map((prop) => {
              const propKfs = clip.keyframes
                .filter((k) => k.property === prop)
                .sort((a, b) => a.timeSec - b.timeSec);
              const atPlayhead = propKfs.find(
                (k) => Math.abs(k.timeSec - clipLocalSec) <= 0.03
              );
              const prevKf = [...propKfs]
                .reverse()
                .find((k) => k.timeSec < clipLocalSec - 0.03);
              const nextKf = propKfs.find((k) => k.timeSec > clipLocalSec + 0.03);
              const curVal = getActivePropValue(prop);

              return (
                <div
                  key={prop}
                  className="flex items-center justify-between gap-1.5 px-2 py-1 rounded bg-[#141821] border border-slate-800/80 text-[11px]"
                >
                  <span className="text-slate-300 truncate">
                    {KEYFRAME_PROPERTY_LABELS[prop]}
                  </span>
                  <div className="flex items-center gap-1 shrink-0">
                    {propKfs.length > 0 && (
                      <span className="text-[10px] font-mono text-amber-300/80 tabular-nums mr-1">
                        ({propKfs.length})
                      </span>
                    )}
                    {onSeek && (
                      <>
                        <button
                          type="button"
                          disabled={!prevKf}
                          onClick={() => prevKf && onSeek(clip.startSec + prevKf.timeSec)}
                          title="Keyframe anterior"
                          className="p-0.5 rounded text-slate-400 hover:text-white disabled:opacity-25 cursor-pointer"
                        >
                          <ChevronLeft className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          disabled={!nextKf}
                          onClick={() => nextKf && onSeek(clip.startSec + nextKf.timeSec)}
                          title="Keyframe siguiente"
                          className="p-0.5 rounded text-slate-400 hover:text-white disabled:opacity-25 cursor-pointer"
                        >
                          <ChevronRight className="w-3 h-3" />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      aria-label={`Alternar keyframe de ${KEYFRAME_PROPERTY_LABELS[prop]}`}
                      onClick={() => {
                        if (atPlayhead) {
                          onRemoveKeyframe(clip.id, atPlayhead.id);
                        } else {
                          onUpsertKeyframe(clip.id, prop, clipLocalSec, curVal, kfEasing);
                        }
                      }}
                      title={
                        atPlayhead
                          ? `Eliminar keyframe en ${clipLocalSec.toFixed(2)}s`
                          : `Añadir keyframe (${curVal.toFixed(2)}) en ${clipLocalSec.toFixed(2)}s`
                      }
                      className={`p-1 rounded cursor-pointer ${
                        atPlayhead
                          ? 'text-amber-400 bg-amber-500/15'
                          : 'text-slate-400 hover:text-amber-300 hover:bg-slate-800'
                      }`}
                    >
                      <Diamond
                        className="w-3 h-3"
                        fill={atPlayhead ? 'currentColor' : 'none'}
                      />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {clip.keyframes.length > 0 && (
            <button
              type="button"
              onClick={() =>
                onUpdateClip(clip.id, { keyframes: [] }, 'Limpiar todos los keyframes')
              }
              className="text-[10px] text-slate-400 hover:text-red-300 cursor-pointer"
            >
              Limpiar todos los keyframes
            </button>
          )}
        </div>
      )}
    </>
  );
};

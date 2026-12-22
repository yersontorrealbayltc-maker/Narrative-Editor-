import React, { useState } from 'react';
import {
  Activity,
  Diamond,
  Gauge,
  Plus,
  Scissors,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  createId,
  defaultAudioProcessing,
  LOUDNESS_TARGET_PRESETS,
} from '../../../core/editing/commands';
import { normalizeAudioProcessing } from '../../../core/editing/evaluation';
import {
  AUDIO_OPERATOR_REGISTRY,
  DEFAULT_MASTER_LIMITER_CEILING_DB,
} from '../../../core/operators';
import type {
  AudioLoudnessReport,
  Keyframe,
  ParametricEqBand,
  ParametricEqBandType,
  ProjectSettings,
  TimelineClip,
  WorkMode,
} from '../../../core/types';
import { analyzeMediaLoudness } from '../../api';

interface AudioDspInspectorProps {
  projectId?: string;
  workMode: WorkMode;
  clip: TimelineClip;
  clipLocalSec?: number;
  analyzingAudio: boolean;
  projectSettings?: ProjectSettings;
  onUpdateClip: (clipId: string, patch: Partial<TimelineClip>, label: string) => void;
  onUpdateClipSpeed: (clipId: string, speed: number) => void;
  onAutoCutSilences: (clip: TimelineClip) => Promise<void>;
  onDetectBeatMarkers: (clip: TimelineClip) => Promise<void>;
  onUpdateProjectSettings?: (patch: Partial<ProjectSettings>, label: string) => void;
  onUpsertKeyframe?: (
    clipId: string,
    property: Keyframe['property'],
    timeSec: number,
    value: number,
    easing: Keyframe['easing']
  ) => void;
}

function formatPan(pan: number): string {
  if (Math.abs(pan) < 0.02) return 'Centro';
  return pan < 0 ? `Izq ${Math.round(-pan * 100)}%` : `Der ${Math.round(pan * 100)}%`;
}

export const AudioDspInspector: React.FC<AudioDspInspectorProps> = ({
  projectId,
  workMode,
  clip,
  clipLocalSec = 0,
  analyzingAudio,
  projectSettings,
  onUpdateClip,
  onUpdateClipSpeed,
  onAutoCutSilences,
  onDetectBeatMarkers,
  onUpdateProjectSettings,
  onUpsertKeyframe,
}) => {
  const dsp = normalizeAudioProcessing(clip);
  const [measuringLufs, setMeasuringLufs] = useState(false);
  const [loudnessReport, setLoudnessReport] = useState<AudioLoudnessReport | null>(null);
  const [loudnessError, setLoudnessError] = useState<string | null>(null);

  const patchAudioProcessing = (
    patch: Partial<ReturnType<typeof defaultAudioProcessing>>,
    label: string
  ) => {
    onUpdateClip(
      clip.id,
      {
        audioProcessing: {
          ...(clip.audioProcessing ?? defaultAudioProcessing()),
          ...patch,
        },
      },
      label
    );
  };

  const handleAddParametricBand = () => {
    const existing = dsp.parametricEqBands;
    if (existing.length >= 6) return;
    const defaultFreqs = [80, 250, 1000, 3200, 8000, 12000];
    const defaultTypes: ParametricEqBandType[] = [
      'lowshelf',
      'peaking',
      'peaking',
      'peaking',
      'highshelf',
      'peaking',
    ];
    const idx = existing.length;
    const nextBand: ParametricEqBand = {
      id: createId('eqb'),
      enabled: true,
      type: defaultTypes[idx] ?? 'peaking',
      frequencyHz: defaultFreqs[idx] ?? 1000,
      gainDb: 0,
      q: defaultTypes[idx] === 'peaking' ? 1.4 : 0.71,
    };
    patchAudioProcessing(
      { parametricEqBands: [...existing, nextBand] },
      'Añadir banda EQ paramétrico'
    );
  };

  const handleUpdateParametricBand = (
    bandId: string,
    patch: Partial<ParametricEqBand>
  ) => {
    const nextBands = dsp.parametricEqBands.map((b) =>
      b.id === bandId ? { ...b, ...patch } : b
    );
    patchAudioProcessing(
      { parametricEqBands: nextBands },
      'Ajustar banda EQ paramétrico'
    );
  };

  const handleRemoveParametricBand = (bandId: string) => {
    patchAudioProcessing(
      { parametricEqBands: dsp.parametricEqBands.filter((b) => b.id !== bandId) },
      'Eliminar banda EQ paramétrico'
    );
  };

  const handleMeasureLoudness = async () => {
    if (!projectId || !clip.mediaId) return;
    setMeasuringLufs(true);
    setLoudnessError(null);
    try {
      const res = await analyzeMediaLoudness(projectId, clip.mediaId, dsp.normalizeTargetLufs);
      setLoudnessReport({
        ...res.report,
        samplePeakDb: res.report.truePeakDbtp,
        rmsDb: res.report.integratedLufs,
        durationSec: clip.durationSec,
        recommendedGainDb: res.recommendedGainDb,
      });
      patchAudioProcessing(
        {
          normalizeEnabled: true,
          normalizeGainDb: res.recommendedGainDb,
        },
        `Calibrar normalización ${dsp.normalizeTargetLufs} LUFS`
      );
    } catch (err) {
      setLoudnessError(
        err instanceof Error ? err.message : 'No se pudo medir sonoridad con FFmpeg.'
      );
    } finally {
      setMeasuringLufs(false);
    }
  };

  const volKfCount = clip.keyframes.filter((k) => k.property === 'volume').length;
  const panKfCount = clip.keyframes.filter((k) => k.property === 'pan').length;

  return (
    <>
      <div className="pt-3 border-t border-slate-800/80 space-y-2.5">
        <div className="flex justify-between text-[11px] text-slate-400 tabular-nums">
          <span className="font-medium text-slate-300">Velocidad</span>
          <span className="font-mono text-slate-200">{clip.speed.toFixed(2)}×</span>
        </div>
        <input
          type="range"
          aria-label="Velocidad del clip"
          min={0.25}
          max={4}
          step={0.05}
          value={clip.speed}
          onChange={(e) => onUpdateClipSpeed(clip.id, Number(e.target.value))}
          className="w-full accent-blue-500"
        />
        <div className="grid grid-cols-4 gap-1">
          {[0.5, 1, 1.5, 2].map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => onUpdateClipSpeed(clip.id, preset)}
              className={`py-1 rounded border text-[11px] font-mono cursor-pointer ${
                Math.abs(clip.speed - preset) < 0.01
                  ? 'border-blue-500 bg-blue-600/20 text-blue-200'
                  : 'border-slate-700 bg-[#141822] text-slate-300 hover:bg-slate-800'
              }`}
            >
              {preset}×
            </button>
          ))}
        </div>
      </div>

      <div className="pt-3 border-t border-slate-800/80 space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="font-medium text-slate-300">Audio y ritmo</span>
          <button
            type="button"
            onClick={() =>
              onUpdateClip(
                clip.id,
                { muted: !clip.muted },
                clip.muted ? 'Activar audio del clip' : 'Silenciar clip'
              )
            }
            className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] cursor-pointer ${
              clip.muted
                ? 'border-red-500/40 bg-red-500/10 text-red-300'
                : 'border-slate-700 bg-slate-800 text-slate-300'
            }`}
          >
            {clip.muted ? (
              <>
                <VolumeX className="w-3 h-3" /> Silenciado
              </>
            ) : (
              <>
                <Volume2 className="w-3 h-3" /> Activo
              </>
            )}
          </button>
        </div>

        {/* Volume + Envelope Keyframe Quick Action */}
        <div>
          <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1 tabular-nums">
            <span>Volumen</span>
            <div className="flex items-center gap-1.5">
              <span className="font-mono text-slate-200">{Math.round(clip.volume * 100)}%</span>
              {onUpsertKeyframe && workMode !== 'simple' && (
                <button
                  type="button"
                  title="Insertar keyframe de envolvente de volumen en el playhead"
                  onClick={() =>
                    onUpsertKeyframe(clip.id, 'volume', clipLocalSec, clip.volume, 'linear')
                  }
                  className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border text-[9px] cursor-pointer ${
                    volKfCount > 0
                      ? 'border-amber-500/50 bg-amber-500/15 text-amber-200'
                      : 'border-slate-700 bg-[#141822] text-slate-400 hover:text-white'
                  }`}
                >
                  <Diamond className="w-2.5 h-2.5" />
                  {volKfCount > 0 ? volKfCount : 'KF'}
                </button>
              )}
            </div>
          </div>
          <input
            type="range"
            aria-label="Volumen del clip"
            min={0}
            max={2}
            step={0.05}
            value={clip.volume}
            onChange={(e) =>
              onUpdateClip(clip.id, { volume: Number(e.target.value) }, 'Ajustar volumen')
            }
            className="w-full accent-blue-500"
          />
        </div>

        {/* Stereo Pan + Envelope Keyframe Quick Action */}
        <div>
          <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1 tabular-nums">
            <span>Paneo estéreo</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => patchAudioProcessing({ pan: 0 }, 'Centrar paneo')}
                className="font-mono text-cyan-300 hover:text-white cursor-pointer"
              >
                {formatPan(dsp.pan)}
              </button>
              {onUpsertKeyframe && workMode !== 'simple' && (
                <button
                  type="button"
                  title="Insertar keyframe de paneo estéreo en el playhead"
                  onClick={() =>
                    onUpsertKeyframe(clip.id, 'pan', clipLocalSec, dsp.pan, 'linear')
                  }
                  className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border text-[9px] cursor-pointer ${
                    panKfCount > 0
                      ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
                      : 'border-slate-700 bg-[#141822] text-slate-400 hover:text-white'
                  }`}
                >
                  <Diamond className="w-2.5 h-2.5" />
                  {panKfCount > 0 ? panKfCount : 'KF'}
                </button>
              )}
            </div>
          </div>
          <input
            type="range"
            aria-label="Paneo estéreo del clip"
            min={-1}
            max={1}
            step={0.05}
            value={dsp.pan}
            onChange={(e) =>
              patchAudioProcessing({ pan: Number(e.target.value) }, 'Ajustar paneo estéreo')
            }
            className="w-full accent-cyan-500"
          />
        </div>

        <div className="space-y-1.5 pt-1">
          <button
            type="button"
            disabled={analyzingAudio}
            onClick={() => void onAutoCutSilences(clip)}
            className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded border border-slate-700 bg-[#141822] hover:bg-slate-800 text-[11px] text-slate-200 disabled:opacity-50 cursor-pointer"
          >
            <Scissors className="w-3.5 h-3.5 text-amber-400" />
            {analyzingAudio ? 'Analizando FFmpeg...' : 'Recortar silencios (FFmpeg)'}
          </button>

          {workMode !== 'simple' && (
            <button
              type="button"
              disabled={analyzingAudio}
              onClick={() => void onDetectBeatMarkers(clip)}
              className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded border border-slate-700 bg-[#141822] hover:bg-slate-800 text-[11px] text-slate-200 disabled:opacity-50 cursor-pointer"
            >
              <Activity className="w-3.5 h-3.5 text-emerald-400" />
              Marcar picos de ritmo (SFX)
            </button>
          )}
        </div>

        <div className="pt-2 border-t border-slate-800/60 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-emerald-300">
              Cadena DSP Profesional
            </span>
            {(dsp.hasActiveDsp || dsp.autoDucking) && (
              <button
                type="button"
                onClick={() =>
                  onUpdateClip(
                    clip.id,
                    { audioProcessing: defaultAudioProcessing() },
                    'Restablecer DSP de audio'
                  )
                }
                className="text-[10px] text-slate-400 hover:text-white cursor-pointer"
              >
                Reset DSP
              </button>
            )}
          </div>

          {/* Auto-Ducking */}
          <label className="flex items-center justify-between gap-2 px-2 py-1.5 rounded bg-[#141821] border border-slate-800/80 text-[11px] text-slate-200 cursor-pointer">
            <span>Auto-ducking (bajar con diálogos)</span>
            <input
              type="checkbox"
              checked={dsp.autoDucking}
              onChange={(e) =>
                patchAudioProcessing(
                  { autoDucking: e.target.checked },
                  'Alternar Auto-ducking'
                )
              }
              className="accent-emerald-500"
            />
          </label>

          {dsp.autoDucking && (
            <div className="p-2 rounded bg-[#121722] border border-emerald-900/50 space-y-2">
              <div className="text-[10px] font-medium text-emerald-300">
                Parámetros de Auto-ducking (sidechain)
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <div className="flex justify-between text-[10px] text-slate-400 tabular-nums">
                    <span>Umbral</span>
                    <span className="font-mono">{dsp.duckingThresholdDb} dB</span>
                  </div>
                  <input
                    type="range"
                    aria-label="Umbral auto-ducking"
                    min={-50}
                    max={-4}
                    step={1}
                    value={dsp.duckingThresholdDb}
                    onChange={(e) =>
                      patchAudioProcessing(
                        { duckingThresholdDb: Number(e.target.value) },
                        'Ajustar umbral auto-ducking'
                      )
                    }
                    className="w-full accent-emerald-500"
                  />
                </div>
                <div>
                  <div className="flex justify-between text-[10px] text-slate-400 tabular-nums">
                    <span>Ratio</span>
                    <span className="font-mono">{dsp.duckingRatio.toFixed(1)}:1</span>
                  </div>
                  <input
                    type="range"
                    aria-label="Ratio auto-ducking"
                    min={1.5}
                    max={20}
                    step={0.5}
                    value={dsp.duckingRatio}
                    onChange={(e) =>
                      patchAudioProcessing(
                        { duckingRatio: Number(e.target.value) },
                        'Ajustar ratio auto-ducking'
                      )
                    }
                    className="w-full accent-emerald-500"
                  />
                </div>
                <div>
                  <div className="flex justify-between text-[10px] text-slate-400 tabular-nums">
                    <span>Ataque</span>
                    <span className="font-mono">{Math.round(dsp.duckingAttackMs)} ms</span>
                  </div>
                  <input
                    type="range"
                    aria-label="Ataque auto-ducking"
                    min={1}
                    max={500}
                    step={5}
                    value={dsp.duckingAttackMs}
                    onChange={(e) =>
                      patchAudioProcessing(
                        { duckingAttackMs: Number(e.target.value) },
                        'Ajustar ataque auto-ducking'
                      )
                    }
                    className="w-full accent-emerald-500"
                  />
                </div>
                <div>
                  <div className="flex justify-between text-[10px] text-slate-400 tabular-nums">
                    <span>Liberación</span>
                    <span className="font-mono">{Math.round(dsp.duckingReleaseMs)} ms</span>
                  </div>
                  <input
                    type="range"
                    aria-label="Liberación auto-ducking"
                    min={20}
                    max={2000}
                    step={10}
                    value={dsp.duckingReleaseMs}
                    onChange={(e) =>
                      patchAudioProcessing(
                        { duckingReleaseMs: Number(e.target.value) },
                        'Ajustar liberación auto-ducking'
                      )
                    }
                    className="w-full accent-emerald-500"
                  />
                </div>
              </div>
            </div>
          )}

          {workMode !== 'simple' && (
            <>
              {/* HPF */}
              <div>
                <div className="flex justify-between text-[10px] text-slate-400 tabular-nums">
                  <span>Filtro paso-alto (HPF)</span>
                  <span className="font-mono">
                    {dsp.highPassHz >= 20 ? `${Math.round(dsp.highPassHz)} Hz` : 'OFF'}
                  </span>
                </div>
                <input
                  type="range"
                  aria-label="Filtro paso-alto"
                  min={0}
                  max={250}
                  step={10}
                  value={dsp.highPassHz}
                  onChange={(e) =>
                    patchAudioProcessing(
                      { highPassHz: Number(e.target.value) },
                      'Ajustar filtro paso-alto'
                    )
                  }
                  className="w-full accent-emerald-500"
                />
              </div>

              {/* Noise Gate */}
              <div className="p-2 rounded bg-[#141821] border border-slate-800/80 space-y-1.5">
                <label className="flex items-center justify-between text-[11px] text-slate-200 cursor-pointer">
                  <span>Puerta de ruido (Noise Gate)</span>
                  <input
                    type="checkbox"
                    checked={dsp.noiseGateEnabled}
                    onChange={(e) =>
                      patchAudioProcessing(
                        { noiseGateEnabled: e.target.checked },
                        'Alternar Noise Gate'
                      )
                    }
                    className="accent-emerald-500"
                  />
                </label>
                {dsp.noiseGateEnabled && (
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <div>
                      <div className="flex justify-between text-[10px] text-slate-400 tabular-nums">
                        <span>Umbral</span>
                        <span className="font-mono">{dsp.noiseGateThresholdDb} dB</span>
                      </div>
                      <input
                        type="range"
                        aria-label="Umbral Noise Gate"
                        min={-80}
                        max={-10}
                        step={1}
                        value={dsp.noiseGateThresholdDb}
                        onChange={(e) =>
                          patchAudioProcessing(
                            { noiseGateThresholdDb: Number(e.target.value) },
                            'Ajustar umbral Noise Gate'
                          )
                        }
                        className="w-full accent-emerald-500"
                      />
                    </div>
                    <div>
                      <div className="flex justify-between text-[10px] text-slate-400 tabular-nums">
                        <span>Rango</span>
                        <span className="font-mono">{dsp.noiseGateRangeDb} dB</span>
                      </div>
                      <input
                        type="range"
                        aria-label="Rango Noise Gate"
                        min={-80}
                        max={-3}
                        step={1}
                        value={dsp.noiseGateRangeDb}
                        onChange={(e) =>
                          patchAudioProcessing(
                            { noiseGateRangeDb: Number(e.target.value) },
                            'Ajustar rango Noise Gate'
                          )
                        }
                        className="w-full accent-emerald-500"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* 3-Band Quick EQ */}
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    ['eqLowDb', 'Graves', dsp.eqLowDb],
                    ['eqMidDb', 'Medios', dsp.eqMidDb],
                    ['eqHighDb', 'Agudos', dsp.eqHighDb],
                  ] as const
                ).map(([field, label, val]) => (
                  <div key={field}>
                    <div className="flex justify-between text-[10px] text-slate-400 tabular-nums">
                      <span>{label}</span>
                      <span className="font-mono">
                        {val > 0 ? `+${val.toFixed(0)}` : val.toFixed(0)}dB
                      </span>
                    </div>
                    <input
                      type="range"
                      aria-label={`EQ ${label}`}
                      min={-12}
                      max={12}
                      step={1}
                      value={val}
                      onChange={(e) =>
                        patchAudioProcessing(
                          { [field]: Number(e.target.value) },
                          `Ajustar EQ ${label}`
                        )
                      }
                      className="w-full accent-emerald-500"
                    />
                  </div>
                ))}
              </div>

              {/* Parametric Multiband EQ (up to 6 bands) */}
              <div className="p-2 rounded bg-[#141821] border border-slate-800/80 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-cyan-300">
                    EQ Paramétrico ({dsp.parametricEqBands.length}/6)
                  </span>
                  <button
                    type="button"
                    disabled={dsp.parametricEqBands.length >= 6}
                    onClick={handleAddParametricBand}
                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/40 text-[10px] text-cyan-200 disabled:opacity-40 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" /> Banda
                  </button>
                </div>

                {dsp.parametricEqBands.map((band, idx) => (
                  <div
                    key={band.id}
                    className="p-1.5 rounded bg-[#0B0D12] border border-slate-800 space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <label className="inline-flex items-center gap-1 text-[10px] text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={band.enabled}
                          onChange={(e) =>
                            handleUpdateParametricBand(band.id, { enabled: e.target.checked })
                          }
                          className="accent-cyan-500"
                        />
                        B{idx + 1}
                      </label>
                      <select
                        aria-label={`Tipo banda EQ ${idx + 1}`}
                        value={band.type}
                        onChange={(e) =>
                          handleUpdateParametricBand(band.id, {
                            type: e.target.value as ParametricEqBandType,
                          })
                        }
                        className="px-1 py-0.5 rounded bg-[#141822] border border-slate-700 text-[10px] text-slate-200"
                      >
                        <option value="peaking">Bell</option>
                        <option value="lowshelf">LowShelf</option>
                        <option value="highshelf">HighShelf</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => handleRemoveParametricBand(band.id)}
                        className="text-slate-500 hover:text-rose-400 p-0.5 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                    <div className="grid grid-cols-3 gap-1 text-[9px] text-slate-400">
                      <div>
                        <span className="block font-mono">{Math.round(band.frequencyHz)}Hz</span>
                        <input
                          type="range"
                          min={20}
                          max={16000}
                          step={10}
                          value={band.frequencyHz}
                          onChange={(e) =>
                            handleUpdateParametricBand(band.id, {
                              frequencyHz: Number(e.target.value),
                            })
                          }
                          className="w-full accent-cyan-500"
                        />
                      </div>
                      <div>
                        <span className="block font-mono">
                          {band.gainDb > 0 ? `+${band.gainDb.toFixed(1)}` : band.gainDb.toFixed(1)}dB
                        </span>
                        <input
                          type="range"
                          min={-18}
                          max={18}
                          step={0.5}
                          value={band.gainDb}
                          onChange={(e) =>
                            handleUpdateParametricBand(band.id, {
                              gainDb: Number(e.target.value),
                            })
                          }
                          className="w-full accent-cyan-500"
                        />
                      </div>
                      <div>
                        <span className="block font-mono">Q {band.q.toFixed(1)}</span>
                        <input
                          type="range"
                          min={0.3}
                          max={8}
                          step={0.1}
                          value={band.q}
                          onChange={(e) =>
                            handleUpdateParametricBand(band.id, { q: Number(e.target.value) })
                          }
                          className="w-full accent-cyan-500"
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              {/* Denoise */}
              <div>
                <div className="flex justify-between text-[10px] text-slate-400 tabular-nums">
                  <span>Reductor de ruido (FFmpeg Denoise)</span>
                  <span className="font-mono">{Math.round(dsp.denoise * 100)}%</span>
                </div>
                <input
                  type="range"
                  aria-label="Reductor de ruido"
                  min={0}
                  max={1}
                  step={0.05}
                  value={dsp.denoise}
                  onChange={(e) =>
                    patchAudioProcessing(
                      { denoise: Number(e.target.value) },
                      'Ajustar reductor de ruido'
                    )
                  }
                  className="w-full accent-emerald-500"
                />
                {dsp.denoise > 0.02 && AUDIO_OPERATOR_REGISTRY.audio_denoise.approximationNote && (
                  <p className="mt-1 text-[10px] leading-snug text-amber-300/90 bg-amber-950/30 border border-amber-800/40 rounded px-1.5 py-1">
                    Aproximación en visor:{' '}
                    {AUDIO_OPERATOR_REGISTRY.audio_denoise.approximationNote}
                  </p>
                )}
              </div>

              {/* Compressor & Limiter */}
              <div className="flex items-center justify-between gap-2">
                <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={dsp.compressorEnabled}
                    onChange={(e) =>
                      patchAudioProcessing(
                        { compressorEnabled: e.target.checked },
                        'Alternar compresor'
                      )
                    }
                    className="accent-emerald-500"
                  />
                  Compresor voz
                </label>
                <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={dsp.limiterEnabled}
                    onChange={(e) =>
                      patchAudioProcessing(
                        { limiterEnabled: e.target.checked },
                        'Alternar limitador'
                      )
                    }
                    className="accent-emerald-500"
                  />
                  Limitador
                </label>
              </div>

              {dsp.compressorEnabled && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <div className="flex justify-between text-[10px] text-slate-400 tabular-nums">
                      <span>Umbral</span>
                      <span className="font-mono">{dsp.compressorThresholdDb} dB</span>
                    </div>
                    <input
                      type="range"
                      aria-label="Umbral del compresor"
                      min={-36}
                      max={-4}
                      step={1}
                      value={dsp.compressorThresholdDb}
                      onChange={(e) =>
                        patchAudioProcessing(
                          { compressorThresholdDb: Number(e.target.value) },
                          'Ajustar umbral compresor'
                        )
                      }
                      className="w-full accent-emerald-500"
                    />
                  </div>
                  <div>
                    <div className="flex justify-between text-[10px] text-slate-400 tabular-nums">
                      <span>Ratio</span>
                      <span className="font-mono">{dsp.compressorRatio}:1</span>
                    </div>
                    <input
                      type="range"
                      aria-label="Ratio del compresor"
                      min={1.5}
                      max={10}
                      step={0.5}
                      value={dsp.compressorRatio}
                      onChange={(e) =>
                        patchAudioProcessing(
                          { compressorRatio: Number(e.target.value) },
                          'Ajustar ratio compresor'
                        )
                      }
                      className="w-full accent-emerald-500"
                    />
                  </div>
                </div>
              )}

              {/* 3-Band Multiband Compressor (Pro / Creator) */}
              <div className="p-2 rounded bg-[#141821] border border-slate-800/80 space-y-1.5">
                <label className="flex items-center justify-between text-[11px] text-slate-200 cursor-pointer">
                  <span>Compresor Multibanda (3 Bandas LR4)</span>
                  <input
                    type="checkbox"
                    checked={dsp.multibandEnabled}
                    onChange={(e) =>
                      patchAudioProcessing(
                        { multibandEnabled: e.target.checked },
                        'Alternar compresor multibanda'
                      )
                    }
                    className="accent-violet-500"
                  />
                </label>
                {dsp.multibandEnabled && (
                  <div className="space-y-1.5 pt-1">
                    <div className="grid grid-cols-2 gap-1.5 text-[10px] text-slate-400">
                      <div>
                        <span>Cruce L/M: {Math.round(dsp.multibandLowCrossHz)}Hz</span>
                        <input
                          type="range"
                          min={80}
                          max={500}
                          step={10}
                          value={dsp.multibandLowCrossHz}
                          onChange={(e) =>
                            patchAudioProcessing(
                              { multibandLowCrossHz: Number(e.target.value) },
                              'Ajustar cruce L/M multibanda'
                            )
                          }
                          className="w-full accent-violet-500"
                        />
                      </div>
                      <div>
                        <span>Cruce M/H: {Math.round(dsp.multibandHighCrossHz)}Hz</span>
                        <input
                          type="range"
                          min={1500}
                          max={8000}
                          step={100}
                          value={dsp.multibandHighCrossHz}
                          onChange={(e) =>
                            patchAudioProcessing(
                              { multibandHighCrossHz: Number(e.target.value) },
                              'Ajustar cruce M/H multibanda'
                            )
                          }
                          className="w-full accent-violet-500"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-3 gap-1 text-[9px] text-slate-400">
                      <div>
                        <span>Low {dsp.multibandLowThresholdDb}dB</span>
                        <input
                          type="range"
                          min={-40}
                          max={-2}
                          step={1}
                          value={dsp.multibandLowThresholdDb}
                          onChange={(e) =>
                            patchAudioProcessing(
                              { multibandLowThresholdDb: Number(e.target.value) },
                              'Umbral graves multibanda'
                            )
                          }
                          className="w-full accent-violet-500"
                        />
                      </div>
                      <div>
                        <span>Mid {dsp.multibandMidThresholdDb}dB</span>
                        <input
                          type="range"
                          min={-40}
                          max={-2}
                          step={1}
                          value={dsp.multibandMidThresholdDb}
                          onChange={(e) =>
                            patchAudioProcessing(
                              { multibandMidThresholdDb: Number(e.target.value) },
                              'Umbral medios multibanda'
                            )
                          }
                          className="w-full accent-violet-500"
                        />
                      </div>
                      <div>
                        <span>High {dsp.multibandHighThresholdDb}dB</span>
                        <input
                          type="range"
                          min={-40}
                          max={-2}
                          step={1}
                          value={dsp.multibandHighThresholdDb}
                          onChange={(e) =>
                            patchAudioProcessing(
                              { multibandHighThresholdDb: Number(e.target.value) },
                              'Umbral agudos multibanda'
                            )
                          }
                          className="w-full accent-violet-500"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Delay & Reverb */}
              <div className="p-2 rounded bg-[#141821] border border-slate-800/80 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={dsp.delayEnabled}
                      onChange={(e) =>
                        patchAudioProcessing({ delayEnabled: e.target.checked }, 'Alternar Delay')
                      }
                      className="accent-cyan-500"
                    />
                    Delay
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={dsp.reverbEnabled}
                      onChange={(e) =>
                        patchAudioProcessing({ reverbEnabled: e.target.checked }, 'Alternar Reverb')
                      }
                      className="accent-cyan-500"
                    />
                    Reverb
                  </label>
                </div>

                {dsp.delayEnabled && (
                  <div className="grid grid-cols-3 gap-1.5 text-[9px] text-slate-400">
                    <div>
                      <span>{Math.round(dsp.delayTimeMs)}ms</span>
                      <input
                        type="range"
                        min={20}
                        max={1000}
                        step={10}
                        value={dsp.delayTimeMs}
                        onChange={(e) =>
                          patchAudioProcessing(
                            { delayTimeMs: Number(e.target.value) },
                            'Ajustar tiempo delay'
                          )
                        }
                        className="w-full accent-cyan-500"
                      />
                    </div>
                    <div>
                      <span>FB {Math.round(dsp.delayFeedback * 100)}%</span>
                      <input
                        type="range"
                        min={0}
                        max={0.75}
                        step={0.05}
                        value={dsp.delayFeedback}
                        onChange={(e) =>
                          patchAudioProcessing(
                            { delayFeedback: Number(e.target.value) },
                            'Ajustar feedback delay'
                          )
                        }
                        className="w-full accent-cyan-500"
                      />
                    </div>
                    <div>
                      <span>Mix {Math.round(dsp.delayMix * 100)}%</span>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={dsp.delayMix}
                        onChange={(e) =>
                          patchAudioProcessing(
                            { delayMix: Number(e.target.value) },
                            'Ajustar mezcla delay'
                          )
                        }
                        className="w-full accent-cyan-500"
                      />
                    </div>
                  </div>
                )}

                {dsp.reverbEnabled && (
                  <div className="grid grid-cols-3 gap-1.5 text-[9px] text-slate-400">
                    <div>
                      <span>Sala {Math.round(dsp.reverbRoomSize * 100)}%</span>
                      <input
                        type="range"
                        min={0.1}
                        max={1}
                        step={0.05}
                        value={dsp.reverbRoomSize}
                        onChange={(e) =>
                          patchAudioProcessing(
                            { reverbRoomSize: Number(e.target.value) },
                            'Ajustar sala reverb'
                          )
                        }
                        className="w-full accent-cyan-500"
                      />
                    </div>
                    <div>
                      <span>Decay {dsp.reverbDecaySec.toFixed(1)}s</span>
                      <input
                        type="range"
                        min={0.2}
                        max={4}
                        step={0.1}
                        value={dsp.reverbDecaySec}
                        onChange={(e) =>
                          patchAudioProcessing(
                            { reverbDecaySec: Number(e.target.value) },
                            'Ajustar decaimiento reverb'
                          )
                        }
                        className="w-full accent-cyan-500"
                      />
                    </div>
                    <div>
                      <span>Mix {Math.round(dsp.reverbMix * 100)}%</span>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={dsp.reverbMix}
                        onChange={(e) =>
                          patchAudioProcessing(
                            { reverbMix: Number(e.target.value) },
                            'Ajustar mezcla reverb'
                          )
                        }
                        className="w-full accent-cyan-500"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Loudness Normalization (LUFS / EBU R128) */}
              <div className="p-2 rounded bg-[#141821] border border-slate-800/80 space-y-2">
                <label className="flex items-center justify-between text-[11px] text-slate-200 cursor-pointer">
                  <span className="inline-flex items-center gap-1">
                    <Gauge className="w-3.5 h-3.5 text-emerald-400" />
                    Normalización LUFS (R128)
                  </span>
                  <input
                    type="checkbox"
                    checked={dsp.normalizeEnabled}
                    onChange={(e) =>
                      patchAudioProcessing(
                        { normalizeEnabled: e.target.checked },
                        'Alternar normalización LUFS'
                      )
                    }
                    className="accent-emerald-500"
                  />
                </label>

                {dsp.normalizeEnabled && (
                  <div className="space-y-2">
                    <div className="grid grid-cols-4 gap-1">
                      {LOUDNESS_TARGET_PRESETS.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() =>
                            patchAudioProcessing(
                              {
                                normalizeTargetLufs: p.targetLufs,
                                normalizeTruePeakDb: p.truePeakDb,
                              },
                              `Preset ${p.targetLufs} LUFS`
                            )
                          }
                          className={`py-1 rounded border text-[10px] font-mono cursor-pointer ${
                            Math.abs(dsp.normalizeTargetLufs - p.targetLufs) < 0.2
                              ? 'border-emerald-500 bg-emerald-500/20 text-emerald-200'
                              : 'border-slate-700 bg-[#0B0D12] text-slate-300'
                          }`}
                        >
                          {p.targetLufs}
                        </button>
                      ))}
                    </div>

                    {projectId && clip.mediaId && (
                      <button
                        type="button"
                        disabled={measuringLufs}
                        onClick={() => void handleMeasureLoudness()}
                        className="w-full py-1 px-2 rounded bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-[10px] font-medium text-emerald-200 disabled:opacity-50 cursor-pointer"
                      >
                        {measuringLufs
                          ? 'Midiendo EBU R128 (FFmpeg)...'
                          : `Medir LUFS real y calibrar (${dsp.normalizeTargetLufs} LUFS)`}
                      </button>
                    )}

                    {loudnessReport && (
                      <div className="grid grid-cols-3 gap-1 p-1.5 rounded bg-[#0B0D12] border border-slate-800 text-[9px] font-mono text-slate-300">
                        <div>I: {loudnessReport.integratedLufs.toFixed(1)}</div>
                        <div>TP: {loudnessReport.truePeakDbtp.toFixed(1)}</div>
                        <div>
                          Δ:{' '}
                          {(loudnessReport.recommendedGainDb ?? 0) >= 0 ? '+' : ''}
                          {(loudnessReport.recommendedGainDb ?? 0).toFixed(1)}dB
                        </div>
                      </div>
                    )}

                    {loudnessError && (
                      <p className="text-[10px] text-rose-300">{loudnessError}</p>
                    )}
                  </div>
                )}
              </div>
            </>
          )}

          <div className="pt-2 border-t border-slate-800/80 space-y-1.5">
            <div className="flex items-center justify-between text-[10px]">
              <span className="text-slate-300 font-medium">Bus maestro anti-clipping</span>
              <span className="font-mono text-emerald-400">
                {(
                  projectSettings?.masterLimiterCeilingDb ??
                  DEFAULT_MASTER_LIMITER_CEILING_DB
                ).toFixed(1)}{' '}
                dBFS
              </span>
            </div>
            {onUpdateProjectSettings && (
              <input
                type="range"
                aria-label="Techo del limitador maestro"
                min={-6}
                max={-0.1}
                step={0.1}
                value={
                  projectSettings?.masterLimiterCeilingDb ??
                  DEFAULT_MASTER_LIMITER_CEILING_DB
                }
                onChange={(e) =>
                  onUpdateProjectSettings(
                    {
                      masterLimiterEnabled: true,
                      masterLimiterCeilingDb: Number(e.target.value),
                    },
                    'Ajustar techo anti-clipping maestro'
                  )
                }
                className="w-full accent-emerald-500"
              />
            )}
          </div>
        </div>
      </div>
    </>
  );
};

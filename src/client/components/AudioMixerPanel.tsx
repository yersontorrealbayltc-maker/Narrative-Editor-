import React, { useEffect, useRef } from 'react';
import {
  Activity,
  Headphones,
  Play,
  Pause,
  Plus,
  Sliders,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  getProjectAudioBuses,
  LOUDNESS_TARGET_PRESETS,
} from '../../core/editing/commands';
import { clamp, isAudioBusAudible, normalizeAudioProcessingConfig } from '../../core/editing/evaluation';
import { DEFAULT_MASTER_LIMITER_CEILING_DB } from '../../core/operators';
import type {
  AudioBusConfig,
  NarrativeProject,
  ProjectSettings,
  TimelineTrack,
} from '../../core/types';
import type { LiveMasterAudioMetrics } from './preview/webAudioPlayer';

interface AudioMixerPanelProps {
  project: NarrativeProject;
  isPlaying: boolean;
  liveMetrics: LiveMasterAudioMetrics;
  onTogglePlay: () => void;
  onAddBus: (name?: string) => void;
  onUpdateBus: (busId: string, patch: Partial<AudioBusConfig>, label: string) => void;
  onRemoveBus: (busId: string) => void;
  onAssignTrackBus: (trackId: string, busId: string | undefined) => void;
  onUpdateTrack: (trackId: string, patch: Partial<TimelineTrack>, label: string) => void;
  onUpdateProjectSettings: (patch: Partial<ProjectSettings>, label: string) => void;
}

const DEFAULT_BUS_IDS = new Set(['bus_dialogue', 'bus_music', 'bus_sfx']);

const INSTALLED_AUDIO_SKILLS = [
  { id: 'willsigmon/audio-expert', scope: 'Arquitectura DSP y flujo de señal' },
  { id: 'audio-engineering-patterns', scope: 'Gain staging, filtros RBJ y dinámica' },
  { id: 'spatial9-immersive-audio', scope: 'Stems, buses y preparación inmersiva' },
  { id: 'livekit-realtime-audio', scope: 'Audio tiempo real sin clicks ni fugas' },
  { id: 'scenario-labs/skills', scope: 'Diseño SFX, capas y loudness multimedia' },
  { id: 'mastering-engineer', scope: 'LUFS BS.1770-4, True Peak y fase mono' },
];

function formatPanLabel(pan: number): string {
  if (Math.abs(pan) < 0.02) return 'C';
  return pan < 0 ? `L${Math.round(-pan * 100)}` : `R${Math.round(pan * 100)}`;
}

function dbToMeterPercent(db: number, floorDb = -60): number {
  return clamp(((db - floorDb) / -floorDb) * 100, 0, 100);
}

export const AudioMixerPanel: React.FC<AudioMixerPanelProps> = ({
  project,
  isPlaying,
  liveMetrics,
  onTogglePlay,
  onAddBus,
  onUpdateBus,
  onRemoveBus,
  onAssignTrackBus,
  onUpdateTrack,
  onUpdateProjectSettings,
}) => {
  const spectrumCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const buses = getProjectAudioBuses(project);
  const audioCapableTracks = project.tracks.filter(
    (t) => t.type === 'audio' || t.type === 'video'
  );

  // Render live 32-band logarithmic spectrum on canvas
  useEffect(() => {
    const canvas = spectrumCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#090C12';
    ctx.fillRect(0, 0, w, h);

    // Subtle dB reference grid
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
    ctx.lineWidth = 1;
    for (let row = 1; row <= 3; row++) {
      const y = Math.round((h * row) / 4) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    const bands = liveMetrics.spectrumBands;
    const count = bands.length || 32;
    const gap = 2;
    const barW = Math.max(2, (w - gap * (count + 1)) / count);

    for (let i = 0; i < count; i++) {
      const mag = clamp(bands[i] ?? 0, 0, 1);
      const barH = Math.max(2, Math.round(mag * (h - 6)));
      const x = gap + i * (barW + gap);
      const y = h - barH;

      const grad = ctx.createLinearGradient(0, h, 0, 0);
      grad.addColorStop(0, '#10B981');
      grad.addColorStop(0.68, '#38BDF8');
      grad.addColorStop(0.9, '#F59E0B');
      grad.addColorStop(1, '#F43F5E');
      ctx.fillStyle = grad;
      ctx.fillRect(x, y, barW, barH);
    }
  }, [liveMetrics.spectrumBands]);

  const masterCeiling =
    project.settings.masterLimiterCeilingDb ?? DEFAULT_MASTER_LIMITER_CEILING_DB;
  const masterLimiterOn = project.settings.masterLimiterEnabled !== false;
  const targetLufs = project.settings.masterTargetLufs ?? -14;

  const phasePosPercent = clamp(((liveMetrics.phaseCorrelation + 1) / 2) * 100, 0, 100);
  const phaseDanger = liveMetrics.phaseCorrelation < 0;
  const truePeakDanger = liveMetrics.truePeakDbtp > -0.3;
  const truePeakWarn = !truePeakDanger && liveMetrics.truePeakDbtp > -1.0;

  return (
    <section
      className="flex-1 min-w-0 min-h-0 bg-[#0B0D12] flex flex-col overflow-hidden"
      aria-label="Mezclador profesional de audio"
    >
      {/* Top Bar */}
      <div className="h-10 px-4 border-b border-slate-800/80 bg-[#10131A] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5">
          <Sliders className="w-4 h-4 text-emerald-400" />
          <h2 className="text-xs font-semibold text-white">
            Consola de Mezcla, Buses y Medición Mastering
          </h2>
          <span className="text-[10px] font-mono text-slate-400 bg-slate-800/80 px-1.5 py-0.5 rounded">
            48 kHz Estéreo · ITU-R BS.1770-4
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onTogglePlay}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-200 text-xs font-medium cursor-pointer"
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            {isPlaying ? 'Pausar mezcla' : 'Escuchar mezcla'}
          </button>
          <button
            type="button"
            onClick={() => onAddBus()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#141822] hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 text-cyan-400" />
            Nuevo bus
          </button>
        </div>
      </div>

      {/* Scrollable Studio Body */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
        {/* Live Mastering Metering Deck */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
          {/* 32-Band Log Spectrum */}
          <div className="lg:col-span-6 p-3 rounded-lg bg-[#10131A] border border-slate-800/90 space-y-2">
            <div className="flex items-center justify-between text-[11px]">
              <span className="font-medium text-slate-200 inline-flex items-center gap-1.5">
                <Activity className="w-3.5 h-3.5 text-cyan-400" />
                Analizador de Espectro (32 bandas · 20 Hz – 20 kHz)
              </span>
              <span className="font-mono text-[10px] text-slate-400">
                {isPlaying ? 'EN VIVO' : 'EN ESPERA'}
              </span>
            </div>
            <canvas
              ref={spectrumCanvasRef}
              width={480}
              height={96}
              className="w-full h-24 rounded border border-slate-800 block"
            />
            <div className="flex justify-between text-[9px] font-mono text-slate-500 px-0.5">
              <span>20 Hz</span>
              <span>100 Hz</span>
              <span>500 Hz</span>
              <span>1 kHz</span>
              <span>4 kHz</span>
              <span>12 kHz</span>
              <span>20 kHz</span>
            </div>
          </div>

          {/* LUFS, True Peak, L/R & Stereo Phase */}
          <div className="lg:col-span-6 p-3 rounded-lg bg-[#10131A] border border-slate-800/90 grid grid-cols-2 gap-3">
            {/* LUFS + True Peak */}
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <div className="p-2 rounded bg-[#0B0D12] border border-slate-800">
                  <span className="block text-[10px] text-slate-400">LUFS Momentáneo</span>
                  <span className="font-mono text-sm font-semibold text-emerald-300 tabular-nums">
                    {liveMetrics.momentaryLufs <= -69
                      ? '-∞'
                      : `${liveMetrics.momentaryLufs.toFixed(1)}`}
                  </span>
                  <span className="block text-[9px] text-slate-500 font-mono">
                    Obj: {targetLufs} LUFS
                  </span>
                </div>
                <div
                  className={`p-2 rounded bg-[#0B0D12] border ${
                    truePeakDanger
                      ? 'border-rose-500/60'
                      : truePeakWarn
                        ? 'border-amber-500/50'
                        : 'border-slate-800'
                  }`}
                >
                  <span className="block text-[10px] text-slate-400">True Peak (4×)</span>
                  <span
                    className={`font-mono text-sm font-semibold tabular-nums ${
                      truePeakDanger
                        ? 'text-rose-400'
                        : truePeakWarn
                          ? 'text-amber-300'
                          : 'text-cyan-300'
                    }`}
                  >
                    {liveMetrics.truePeakDbtp <= -90
                      ? '-∞'
                      : `${liveMetrics.truePeakDbtp.toFixed(1)} dBTP`}
                  </span>
                  <span className="block text-[9px] text-slate-500 font-mono">
                    Techo: {masterCeiling.toFixed(1)} dB
                  </span>
                </div>
              </div>

              {/* L / R RMS bars */}
              <div className="space-y-1.5 pt-0.5">
                {(
                  [
                    ['L', liveMetrics.leftRmsDb],
                    ['R', liveMetrics.rightRmsDb],
                  ] as const
                ).map(([ch, db]) => (
                  <div key={ch} className="flex items-center gap-2">
                    <span className="w-3 text-[10px] font-mono text-slate-400">{ch}</span>
                    <div className="flex-1 h-2 rounded bg-[#090C12] border border-slate-800 overflow-hidden">
                      <div
                        className="h-full bg-gradient-to-r from-emerald-500 via-cyan-400 to-amber-400 transition-all duration-75"
                        style={{ width: `${dbToMeterPercent(db)}%` }}
                      />
                    </div>
                    <span className="w-11 text-right text-[10px] font-mono text-slate-300 tabular-nums">
                      {db <= -59.5 ? '-∞' : `${db.toFixed(1)}`}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Mono Phase Correlation + Master Target */}
            <div className="space-y-2.5 flex flex-col justify-between">
              <div className="p-2 rounded bg-[#0B0D12] border border-slate-800 space-y-1.5">
                <div className="flex items-center justify-between text-[10px]">
                  <span className="text-slate-400">Correlación de Fase (Mono)</span>
                  <span
                    className={`font-mono font-semibold tabular-nums ${
                      phaseDanger ? 'text-rose-400' : 'text-emerald-300'
                    }`}
                  >
                    {liveMetrics.phaseCorrelation >= 0 ? '+' : ''}
                    {liveMetrics.phaseCorrelation.toFixed(2)}
                  </span>
                </div>
                <div className="relative h-2.5 rounded bg-slate-900 border border-slate-800 overflow-hidden">
                  <div className="absolute inset-y-0 left-0 w-1/2 bg-rose-500/15" />
                  <div className="absolute inset-y-0 left-1/2 w-1/2 bg-emerald-500/15" />
                  <div className="absolute inset-y-0 left-1/2 w-px bg-slate-500" />
                  <div
                    className={`absolute top-0 bottom-0 w-1.5 -ml-[3px] rounded-sm ${
                      phaseDanger ? 'bg-rose-400' : 'bg-emerald-400'
                    }`}
                    style={{ left: `${phasePosPercent}%` }}
                  />
                </div>
                <div className="flex justify-between text-[9px] font-mono text-slate-500">
                  <span>-1.0 (Cancela)</span>
                  <span>0.0</span>
                  <span>+1.0 (Mono OK)</span>
                </div>
              </div>

              <div className="space-y-1">
                <span className="text-[10px] text-slate-400 block">
                  Estándar de sonoridad maestro
                </span>
                <select
                  aria-label="Estándar de sonoridad maestro"
                  value={String(targetLufs)}
                  onChange={(e) => {
                    const nextTarget = Number(e.target.value);
                    const preset = LOUDNESS_TARGET_PRESETS.find(
                      (p) => p.targetLufs === nextTarget
                    );
                    onUpdateProjectSettings(
                      {
                        masterTargetLufs: nextTarget,
                        ...(preset ? { masterLimiterCeilingDb: preset.truePeakDb } : {}),
                      },
                      `Objetivo maestro ${nextTarget} LUFS`
                    );
                  }}
                  className="w-full px-2 py-1 rounded bg-[#0B0D12] border border-slate-700 text-[11px] text-slate-100"
                >
                  {LOUDNESS_TARGET_PRESETS.map((p) => (
                    <option key={p.id} value={String(p.targetLufs)}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        </div>

        {/* Submix Audio Buses Console */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-slate-200 inline-flex items-center gap-1.5">
              <Headphones className="w-3.5 h-3.5 text-emerald-400" />
              Buses de Submezcla y Bus Maestro ({buses.length} buses)
            </h3>
            <span className="text-[10px] text-slate-500">
              Pistas → Bus (Volumen · Paneo · DSP) → Bus Maestro (Limitador)
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
            {buses.map((bus) => {
              const audible = isAudioBusAudible(bus, buses);
              const busDsp = normalizeAudioProcessingConfig(bus.audioProcessing);
              const assignedCount = audioCapableTracks.filter(
                (t) => t.busId === bus.id
              ).length;
              const isCustom = !DEFAULT_BUS_IDS.has(bus.id);

              return (
                <div
                  key={bus.id}
                  className={`p-3 rounded-lg bg-[#10131A] border space-y-2.5 ${
                    audible ? 'border-slate-800/90' : 'border-slate-800/50 opacity-65'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: bus.colorTag ?? '#10B981' }}
                      />
                      <input
                        type="text"
                        aria-label={`Nombre del bus ${bus.name}`}
                        value={bus.name}
                        onChange={(e) =>
                          onUpdateBus(bus.id, { name: e.target.value }, `Renombrar bus ${bus.name}`)
                        }
                        className="bg-transparent text-xs font-semibold text-white truncate focus:outline-none focus:bg-[#0B0D12] px-1 rounded"
                      />
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <span className="text-[10px] font-mono text-slate-500">
                        {assignedCount}p
                      </span>
                      {isCustom && (
                        <button
                          type="button"
                          title="Eliminar bus personalizado"
                          onClick={() => onRemoveBus(bus.id)}
                          className="p-1 rounded text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Mute / Solo */}
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateBus(
                          bus.id,
                          { muted: !bus.muted },
                          `${bus.muted ? 'Activar' : 'Silenciar'} bus ${bus.name}`
                        )
                      }
                      className={`py-1 rounded border text-[11px] font-medium cursor-pointer ${
                        bus.muted
                          ? 'border-rose-500/60 bg-rose-500/15 text-rose-300'
                          : 'border-slate-700 bg-[#141822] text-slate-300 hover:bg-slate-800'
                      }`}
                    >
                      {bus.muted ? 'MUTE ON' : 'Mute (M)'}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateBus(
                          bus.id,
                          { solo: !bus.solo },
                          `${bus.solo ? 'Desactivar' : 'Activar'} solo bus ${bus.name}`
                        )
                      }
                      className={`py-1 rounded border text-[11px] font-medium cursor-pointer ${
                        bus.solo
                          ? 'border-amber-500/60 bg-amber-500/15 text-amber-200'
                          : 'border-slate-700 bg-[#141822] text-slate-300 hover:bg-slate-800'
                      }`}
                    >
                      {bus.solo ? 'SOLO ON' : 'Solo (S)'}
                    </button>
                  </div>

                  {/* Bus Volume */}
                  <div>
                    <div className="flex justify-between text-[10px] text-slate-400 tabular-nums">
                      <span>Nivel Bus</span>
                      <span className="font-mono text-slate-200">
                        {Math.round(bus.volume * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      aria-label={`Volumen bus ${bus.name}`}
                      min={0}
                      max={2}
                      step={0.05}
                      value={bus.volume}
                      onChange={(e) =>
                        onUpdateBus(
                          bus.id,
                          { volume: Number(e.target.value) },
                          `Ajustar volumen bus ${bus.name}`
                        )
                      }
                      className="w-full accent-emerald-500"
                    />
                  </div>

                  {/* Bus Pan */}
                  <div>
                    <div className="flex justify-between text-[10px] text-slate-400 tabular-nums">
                      <span>Paneo Bus</span>
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateBus(bus.id, { pan: 0 }, `Centrar paneo bus ${bus.name}`)
                        }
                        className="font-mono text-cyan-300 hover:text-white cursor-pointer"
                      >
                        {formatPanLabel(bus.pan)}
                      </button>
                    </div>
                    <input
                      type="range"
                      aria-label={`Paneo bus ${bus.name}`}
                      min={-1}
                      max={1}
                      step={0.05}
                      value={bus.pan}
                      onChange={(e) =>
                        onUpdateBus(
                          bus.id,
                          { pan: Number(e.target.value) },
                          `Ajustar paneo bus ${bus.name}`
                        )
                      }
                      className="w-full accent-cyan-500"
                    />
                  </div>

                  {/* Bus DSP Quick Insert Toggles */}
                  <div className="pt-2 border-t border-slate-800/70 grid grid-cols-2 gap-1.5 text-[10px]">
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateBus(
                          bus.id,
                          {
                            audioProcessing: {
                              ...(bus.audioProcessing ?? {}),
                              highPassHz: busDsp.highPassHz >= 20 ? 0 : 80,
                            },
                          },
                          `HPF en bus ${bus.name}`
                        )
                      }
                      className={`px-1.5 py-1 rounded border cursor-pointer ${
                        busDsp.highPassHz >= 20
                          ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                          : 'border-slate-800 bg-[#0B0D12] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      HPF {busDsp.highPassHz >= 20 ? `${Math.round(busDsp.highPassHz)}Hz` : 'OFF'}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateBus(
                          bus.id,
                          {
                            audioProcessing: {
                              ...(bus.audioProcessing ?? {}),
                              compressorEnabled: !busDsp.compressorEnabled,
                              compressorThresholdDb: busDsp.compressorThresholdDb ?? -18,
                              compressorRatio: busDsp.compressorRatio ?? 3,
                            },
                          },
                          `Compresor en bus ${bus.name}`
                        )
                      }
                      className={`px-1.5 py-1 rounded border cursor-pointer ${
                        busDsp.compressorEnabled
                          ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                          : 'border-slate-800 bg-[#0B0D12] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Comp {busDsp.compressorEnabled ? 'ON' : 'OFF'}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateBus(
                          bus.id,
                          {
                            audioProcessing: {
                              ...(bus.audioProcessing ?? {}),
                              multibandEnabled: !busDsp.multibandEnabled,
                            },
                          },
                          `Multibanda en bus ${bus.name}`
                        )
                      }
                      className={`px-1.5 py-1 rounded border cursor-pointer ${
                        busDsp.multibandEnabled
                          ? 'border-violet-500/50 bg-violet-500/15 text-violet-200'
                          : 'border-slate-800 bg-[#0B0D12] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Multibanda {busDsp.multibandEnabled ? 'ON' : 'OFF'}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateBus(
                          bus.id,
                          {
                            audioProcessing: {
                              ...(bus.audioProcessing ?? {}),
                              limiterEnabled: !busDsp.limiterEnabled,
                            },
                          },
                          `Limitador en bus ${bus.name}`
                        )
                      }
                      className={`px-1.5 py-1 rounded border cursor-pointer ${
                        busDsp.limiterEnabled
                          ? 'border-amber-500/50 bg-amber-500/15 text-amber-200'
                          : 'border-slate-800 bg-[#0B0D12] text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Limiter {busDsp.limiterEnabled ? 'ON' : 'OFF'}
                    </button>
                  </div>
                </div>
              );
            })}

            {/* Master Bus Strip */}
            <div className="p-3 rounded-lg bg-[#121722] border border-emerald-500/40 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-emerald-300">BUS MAESTRO</span>
                <span className="text-[10px] font-mono text-emerald-400">SALIDA</span>
              </div>

              <label className="flex items-center justify-between text-[11px] text-slate-200 cursor-pointer">
                <span>Limitador anti-clipping</span>
                <input
                  type="checkbox"
                  checked={masterLimiterOn}
                  onChange={(e) =>
                    onUpdateProjectSettings(
                      { masterLimiterEnabled: e.target.checked },
                      'Alternar limitador maestro'
                    )
                  }
                  className="accent-emerald-500"
                />
              </label>

              <div>
                <div className="flex justify-between text-[10px] text-slate-400 tabular-nums">
                  <span>Techo Maestro</span>
                  <span className="font-mono text-emerald-300">
                    {masterCeiling.toFixed(1)} dBFS
                  </span>
                </div>
                <input
                  type="range"
                  aria-label="Techo limitador bus maestro"
                  min={-6}
                  max={-0.1}
                  step={0.1}
                  value={masterCeiling}
                  onChange={(e) =>
                    onUpdateProjectSettings(
                      {
                        masterLimiterEnabled: true,
                        masterLimiterCeilingDb: Number(e.target.value),
                      },
                      'Ajustar techo maestro'
                    )
                  }
                  className="w-full accent-emerald-500"
                />
              </div>

              <div className="p-2 rounded bg-[#0B0D12] border border-slate-800 text-[10px] text-slate-400 space-y-1">
                <div className="flex justify-between">
                  <span>RMS Actual</span>
                  <span className="font-mono text-slate-200">
                    {liveMetrics.rmsDb <= -59.5 ? '-∞' : `${liveMetrics.rmsDb.toFixed(1)} dBFS`}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Buses activos</span>
                  <span className="font-mono text-emerald-300">
                    {buses.filter((b) => isAudioBusAudible(b, buses)).length}/{buses.length}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Track-to-Bus Routing Table */}
        <div className="p-3 rounded-lg bg-[#10131A] border border-slate-800/90 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-slate-200">
              Ruteo de Pistas hacia Buses ({audioCapableTracks.length} pistas)
            </h3>
            <span className="text-[10px] text-slate-500">
              Paridad 1:1 entre previsualización Web Audio y exportación FFmpeg
            </span>
          </div>

          {audioCapableTracks.length === 0 ? (
            <p className="text-xs text-slate-500 py-2">
              No hay pistas de audio o video en el proyecto.
            </p>
          ) : (
            <div className="space-y-1.5">
              {audioCapableTracks.map((track) => (
                <div
                  key={track.id}
                  className="grid grid-cols-12 items-center gap-2 px-2.5 py-2 rounded bg-[#0B0D12] border border-slate-800/80 text-xs"
                >
                  <div className="col-span-3 flex items-center gap-2 min-w-0">
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateTrack(
                          track.id,
                          { muted: !track.muted },
                          `${track.muted ? 'Activar' : 'Silenciar'} pista ${track.name}`
                        )
                      }
                      className={`p-1 rounded cursor-pointer ${
                        track.muted ? 'text-rose-400 bg-rose-500/10' : 'text-slate-300 hover:bg-slate-800'
                      }`}
                    >
                      {track.muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
                    </button>
                    <span className="truncate font-medium text-slate-200">{track.name}</span>
                  </div>

                  <div className="col-span-3 flex items-center gap-2">
                    <span className="text-[10px] text-slate-500 w-7">Vol</span>
                    <input
                      type="range"
                      aria-label={`Volumen pista ${track.name}`}
                      min={0}
                      max={2}
                      step={0.05}
                      value={track.volume}
                      onChange={(e) =>
                        onUpdateTrack(
                          track.id,
                          { volume: Number(e.target.value) },
                          `Ajustar volumen pista ${track.name}`
                        )
                      }
                      className="flex-1 accent-blue-500"
                    />
                    <span className="text-[10px] font-mono text-slate-300 w-9 text-right tabular-nums">
                      {Math.round(track.volume * 100)}%
                    </span>
                  </div>

                  <div className="col-span-3 flex items-center gap-2">
                    <span className="text-[10px] text-slate-500 w-7">Pan</span>
                    <input
                      type="range"
                      aria-label={`Paneo pista ${track.name}`}
                      min={-1}
                      max={1}
                      step={0.05}
                      value={track.pan ?? 0}
                      onChange={(e) =>
                        onUpdateTrack(
                          track.id,
                          { pan: Number(e.target.value) },
                          `Ajustar paneo pista ${track.name}`
                        )
                      }
                      className="flex-1 accent-cyan-500"
                    />
                    <span className="text-[10px] font-mono text-cyan-300 w-8 text-right tabular-nums">
                      {formatPanLabel(track.pan ?? 0)}
                    </span>
                  </div>

                  <div className="col-span-3">
                    <select
                      aria-label={`Bus de destino para ${track.name}`}
                      value={track.busId ?? ''}
                      onChange={(e) =>
                        onAssignTrackBus(track.id, e.target.value || undefined)
                      }
                      className="w-full px-2 py-1 rounded bg-[#141822] border border-slate-700 text-[11px] text-slate-100"
                    >
                      <option value="">Master (directo)</option>
                      {buses.map((b) => (
                        <option key={b.id} value={b.id}>
                          Bus: {b.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Integrated Audio Skills Architecture Reference */}
        <div className="p-3 rounded-lg bg-[#0E121A] border border-slate-800/70 space-y-2">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium text-slate-300">
              Skills de Ingeniería de Audio integradas en el motor (.agents/skills/)
            </span>
            <span className="text-[10px] font-mono text-emerald-400">
              {INSTALLED_AUDIO_SKILLS.length} activas · 15 operadores DSP
            </span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-1.5">
            {INSTALLED_AUDIO_SKILLS.map((sk) => (
              <div
                key={sk.id}
                className="px-2 py-1.5 rounded bg-[#0B0D12] border border-slate-800/80 text-[10px]"
              >
                <div className="font-mono text-cyan-300 truncate">{sk.id}</div>
                <div className="text-slate-400 truncate">{sk.scope}</div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
};

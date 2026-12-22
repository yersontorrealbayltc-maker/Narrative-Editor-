import React from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  SkipBack,
  SkipForward,
} from 'lucide-react';
import type { PlaybackTelemetrySnapshot } from '../../../core/preview/playbackStats';
import { getLowerPreviewQuality, PREVIEW_QUALITY_SPECS } from '../../../core/preview/previewEngine';
import type { PreviewQuality } from '../../../core/types';
import { formatTimecode } from '../../api';

interface PreviewTransportBarProps {
  playheadSec: number;
  totalDurationSec: number;
  fps: number;
  isPlaying: boolean;
  vuDb: number;
  telemetry: PlaybackTelemetrySnapshot;
  previewQuality: PreviewQuality;
  onChangePreviewQuality: (q: PreviewQuality) => void;
  onSeek: (sec: number) => void;
  onStepFrame: (dir: -1 | 1) => void;
  onTogglePlay: () => void;
}

export const PreviewTransportBar: React.FC<PreviewTransportBarProps> = ({
  playheadSec,
  totalDurationSec,
  fps,
  isPlaying,
  vuDb,
  telemetry,
  previewQuality,
  onChangePreviewQuality,
  onSeek,
  onStepFrame,
  onTogglePlay,
}) => {
  const lowerQuality = getLowerPreviewQuality(previewQuality);
  const showDropWarning = telemetry.droppedFrames > 0;

  return (
    <div className="h-11 px-4 border-t border-slate-800/80 bg-[#10131A] flex items-center justify-between gap-3">
      <div className="flex items-center gap-2.5 shrink-0">
        <div className="font-mono text-xs text-blue-400 tabular-nums whitespace-nowrap">
          {formatTimecode(playheadSec, fps)}
        </div>

        {(isPlaying || showDropWarning) && (
          <div
            className={`hidden md:inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[10px] tabular-nums ${
              telemetry.health === 'dropping'
                ? 'bg-red-500/15 border-red-500/40 text-red-300'
                : telemetry.health === 'degraded'
                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-200'
                  : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
            }`}
            title={`FPS objetivo: ${telemetry.targetFps} · Medido: ${telemetry.actualFps} fps · Fotogramas perdidos: ${telemetry.droppedFrames} · Coste medio: ${telemetry.avgRenderMs} ms`}
          >
            {telemetry.health === 'dropping' ? (
              <AlertTriangle className="w-3 h-3 shrink-0" />
            ) : (
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  telemetry.health === 'degraded' ? 'bg-amber-400' : 'bg-emerald-400'
                }`}
              />
            )}
            <span>
              {isPlaying ? `${telemetry.actualFps.toFixed(1)} fps` : `${telemetry.targetFps} fps`}
            </span>
            {showDropWarning && (
              <>
                <span aria-hidden="true">·</span>
                <span>{telemetry.droppedFrames} perdidos</span>
              </>
            )}
            {telemetry.health === 'dropping' && lowerQuality && (
              <button
                type="button"
                onClick={() => onChangePreviewQuality(lowerQuality)}
                className="ml-1 px-1.5 py-0.2 rounded bg-red-500/25 hover:bg-red-500/40 text-red-100 underline cursor-pointer"
                title={`Bajar resolución de previsualización a ${PREVIEW_QUALITY_SPECS[lowerQuality].shortLabel}`}
              >
                Bajar a {PREVIEW_QUALITY_SPECS[lowerQuality].shortLabel}
              </button>
            )}
          </div>
        )}
      </div>

      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => onSeek(0)}
          title="Ir al inicio"
          aria-label="Ir al inicio"
          className="p-1.5 rounded text-slate-300 hover:bg-slate-800 hover:text-white cursor-pointer"
        >
          <SkipBack className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => onStepFrame(-1)}
          title="Fotograma anterior"
          aria-label="Fotograma anterior"
          className="p-1.5 rounded text-slate-300 hover:bg-slate-800 hover:text-white cursor-pointer"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={onTogglePlay}
          title={isPlaying ? 'Pausar (Espacio)' : 'Reproducir (Espacio)'}
          aria-label={isPlaying ? 'Pausar' : 'Reproducir'}
          className="px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white transition-colors cursor-pointer"
        >
          {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
        </button>
        <button
          type="button"
          onClick={() => onStepFrame(1)}
          title="Fotograma siguiente"
          aria-label="Fotograma siguiente"
          className="p-1.5 rounded text-slate-300 hover:bg-slate-800 hover:text-white cursor-pointer"
        >
          <ChevronRight className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => onSeek(totalDurationSec)}
          title="Ir al final"
          aria-label="Ir al final"
          className="p-1.5 rounded text-slate-300 hover:bg-slate-800 hover:text-white cursor-pointer"
        >
          <SkipForward className="w-4 h-4" />
        </button>
      </div>

      <div className="flex items-center gap-3 shrink-0">
        <div
          className="hidden sm:flex items-center gap-1.5 px-2 py-1 rounded bg-[#0A0C10] border border-slate-800/80"
          title="Medidor maestro dBFS en tiempo real"
        >
          <span className="text-[10px] font-semibold text-slate-400">VU</span>
          <div className="w-24 h-2 rounded-sm bg-slate-900 overflow-hidden relative border border-slate-800">
            <div
              className={`h-full transition-[width] duration-75 ${
                vuDb > -3
                  ? 'bg-red-500'
                  : vuDb > -12
                    ? 'bg-amber-400'
                    : 'bg-emerald-500'
              }`}
              style={{ width: `${Math.max(0, Math.min(100, ((vuDb + 60) / 60) * 100))}%` }}
            />
          </div>
          <span className="w-12 text-right font-mono text-[10px] text-slate-400 tabular-nums">
            {vuDb <= -59.5 ? '-∞ dB' : `${vuDb.toFixed(1)}`}
          </span>
        </div>

        <div className="font-mono text-xs text-slate-400 tabular-nums whitespace-nowrap">
          {formatTimecode(totalDurationSec, fps)}
        </div>
      </div>
    </div>
  );
};

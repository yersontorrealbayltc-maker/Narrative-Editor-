import React from 'react';
import {
  Copy,
  Flag,
  Magnet,
  Plus,
  Redo2,
  Scissors,
  Sliders,
  Sparkles,
  Trash2,
  Undo2,
  ZoomIn,
} from 'lucide-react';
import type { TrackType, WorkMode } from '../../../core/types';

interface TrackQuota {
  allowed: boolean;
  current: number;
  max: number | null;
  reason?: string;
}

interface TimelineToolbarProps {
  workMode: WorkMode;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  selectedClipId: string | null;
  snapEnabled: boolean;
  pxPerSec: number;
  videoQuota: TrackQuota;
  audioQuota: TrackQuota;
  onUndo: () => void;
  onRedo: () => void;
  onSplitAtPlayhead: () => void;
  onDuplicateSelected: () => void;
  onDeleteSelected: () => void;
  onAddMarker: () => void;
  onToggleSnap: () => void;
  onAddTrack: (type: TrackType) => void;
  onAddAdjustmentClip: () => void;
  onAddShapeClip?: () => void;
  onChangePxPerSec: (px: number) => void;
}

export const TimelineToolbar: React.FC<TimelineToolbarProps> = ({
  workMode,
  canUndo,
  canRedo,
  undoLabel,
  redoLabel,
  selectedClipId,
  snapEnabled,
  pxPerSec,
  videoQuota,
  audioQuota,
  onUndo,
  onRedo,
  onSplitAtPlayhead,
  onDuplicateSelected,
  onDeleteSelected,
  onAddMarker,
  onToggleSnap,
  onAddTrack,
  onAddAdjustmentClip,
  onAddShapeClip,
  onChangePxPerSec,
}) => {
  return (
    <div className="h-10 px-3 border-b border-slate-800/80 bg-[#12161F] flex items-center justify-between gap-3 overflow-x-auto">
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          disabled={!canUndo}
          onClick={onUndo}
          title={undoLabel ? `Deshacer: ${undoLabel} (Ctrl+Z)` : 'Nada que deshacer'}
          className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-35 cursor-pointer"
        >
          <Undo2 className="w-3.5 h-3.5" />
          Deshacer
        </button>
        <button
          type="button"
          disabled={!canRedo}
          onClick={onRedo}
          title={redoLabel ? `Rehacer: ${redoLabel} (Ctrl+Y)` : 'Nada que rehacer'}
          className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-35 cursor-pointer"
        >
          <Redo2 className="w-3.5 h-3.5" />
          Rehacer
        </button>

        <span className="h-4 w-px bg-slate-800 mx-1" aria-hidden="true" />

        <button
          type="button"
          disabled={!selectedClipId}
          onClick={onSplitAtPlayhead}
          title="Dividir clip seleccionado en el cabezal (S)"
          className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-35 cursor-pointer"
        >
          <Scissors className="w-3.5 h-3.5" />
          Dividir
        </button>
        <button
          type="button"
          disabled={!selectedClipId}
          onClick={onDuplicateSelected}
          title="Duplicar clip seleccionado (Ctrl+D)"
          className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-35 cursor-pointer"
        >
          <Copy className="w-3.5 h-3.5" />
          Duplicar
        </button>
        <button
          type="button"
          disabled={!selectedClipId}
          onClick={onDeleteSelected}
          title="Eliminar clip seleccionado (Supr)"
          className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs text-red-300 hover:bg-red-500/15 disabled:opacity-35 cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" />
          Eliminar
        </button>

        <span className="h-4 w-px bg-slate-800 mx-1" aria-hidden="true" />

        <button
          type="button"
          onClick={onAddMarker}
          title="Añadir marcador en el cabezal (M)"
          className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs text-slate-200 hover:bg-slate-800 cursor-pointer"
        >
          <Flag className="w-3.5 h-3.5 text-amber-400" />
          Marcador
        </button>

        <button
          type="button"
          onClick={onToggleSnap}
          title="Activar/desactivar ajuste magnético"
          className={`inline-flex items-center gap-1 px-2 py-1 rounded text-xs cursor-pointer ${
            snapEnabled
              ? 'bg-blue-600/20 text-blue-300 border border-blue-500/40'
              : 'text-slate-400 hover:bg-slate-800'
          }`}
        >
          <Magnet className="w-3.5 h-3.5" />
          Ajuste
        </button>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {workMode === 'simple' && (
          <span
            className={`text-[11px] font-mono px-2 py-0.5 rounded border tabular-nums ${
              videoQuota.current > 6 || audioQuota.current > 6
                ? 'bg-amber-500/15 border-amber-500/40 text-amber-200'
                : 'bg-[#0B0D12] border-slate-800 text-slate-300'
            }`}
            title={
              videoQuota.current > 6 || audioQuota.current > 6
                ? 'Pistas existentes conservadas sin borrar; solo se bloquea crear nuevas pistas de vídeo/audio en modo Principiante'
                : 'Cuota de pistas en modo Principiante (Texto, Marcadores y Ajuste no consumen cuota)'
            }
          >
            V {videoQuota.current}/6 · A {audioQuota.current}/6
          </span>
        )}

        <button
          type="button"
          disabled={!videoQuota.allowed}
          title={videoQuota.reason ?? 'Añadir pista de vídeo'}
          onClick={() => onAddTrack('video')}
          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 bg-[#161B26] hover:bg-slate-800 disabled:opacity-40 text-[11px] text-slate-200 cursor-pointer"
        >
          <Plus className="w-3 h-3 text-blue-400" /> Vídeo
        </button>
        <button
          type="button"
          disabled={!audioQuota.allowed}
          title={audioQuota.reason ?? 'Añadir pista de audio'}
          onClick={() => onAddTrack('audio')}
          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 bg-[#161B26] hover:bg-slate-800 disabled:opacity-40 text-[11px] text-slate-200 cursor-pointer"
        >
          <Plus className="w-3 h-3 text-emerald-400" /> Audio
        </button>
        <button
          type="button"
          onClick={() => onAddTrack('text')}
          title="Añadir pista de texto (no consume cuota de vídeo ni audio)"
          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 bg-[#161B26] hover:bg-slate-800 text-[11px] text-slate-200 cursor-pointer"
        >
          <Plus className="w-3 h-3 text-violet-400" /> Texto
        </button>
        <button
          type="button"
          onClick={() => onAddTrack('markers')}
          title="Añadir pista de marcadores (no consume cuota de vídeo ni audio)"
          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 bg-[#161B26] hover:bg-slate-800 text-[11px] text-slate-200 cursor-pointer"
        >
          <Plus className="w-3 h-3 text-pink-400" /> Marcadores
        </button>
        <button
          type="button"
          onClick={() => onAddTrack('adjustment')}
          title="Añadir pista dedicada de capas de ajuste (no consume cuota de vídeo ni audio)"
          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 bg-[#161B26] hover:bg-slate-800 text-[11px] text-slate-200 cursor-pointer"
        >
          <Plus className="w-3 h-3 text-amber-400" /> Pista Ajuste
        </button>
        <button
          type="button"
          onClick={onAddAdjustmentClip}
          title="Insertar nueva Capa de Ajuste en el cabezal actual"
          className="inline-flex items-center gap-1 px-2 py-1 rounded border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 text-[11px] text-amber-200 cursor-pointer"
        >
          <Sliders className="w-3 h-3 text-amber-400" /> Capa Ajuste
        </button>
        {onAddShapeClip && (
          <button
            type="button"
            onClick={onAddShapeClip}
            title="Insertar nueva Capa Vectorial (Shape Layer) en el cabezal actual"
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-cyan-500/40 bg-cyan-500/15 hover:bg-cyan-500/25 text-[11px] text-cyan-200 cursor-pointer"
          >
            <Sparkles className="w-3 h-3 text-cyan-400" /> Forma
          </button>
        )}

        <span className="h-4 w-px bg-slate-800 mx-1" aria-hidden="true" />

        <div className="flex items-center gap-1.5 text-xs text-slate-400">
          <ZoomIn className="w-3.5 h-3.5" />
          <input
            type="range"
            aria-label="Zoom de línea de tiempo"
            min={20}
            max={160}
            value={pxPerSec}
            onChange={(e) => onChangePxPerSec(Number(e.target.value))}
            className="w-20 accent-blue-500"
          />
        </div>
      </div>
    </div>
  );
};

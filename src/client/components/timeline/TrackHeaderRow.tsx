import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  Eye,
  EyeOff,
  Film,
  Flag,
  GripVertical,
  Layers,
  Lock,
  Sliders,
  Trash2,
  Type,
  Unlock,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { TimelineTrack } from '../../../core/types';

export type TimelineRow =
  | { kind: 'group_collapsed'; groupId: string; groupName: string; count: number }
  | { kind: 'track'; track: TimelineTrack; index: number; isGroupHead: boolean };

interface CollapsedGroupHeaderRowProps {
  groupId: string;
  groupName: string;
  count: number;
  onToggleGroupCollapsed: (groupId: string) => void;
}

export const CollapsedGroupHeaderRow: React.FC<CollapsedGroupHeaderRowProps> = ({
  groupId,
  groupName,
  count,
  onToggleGroupCollapsed,
}) => (
  <div className="h-9 px-2.5 border-b border-slate-800 bg-slate-900/70 flex items-center justify-between text-[11px] text-slate-300">
    <button
      type="button"
      onClick={() => onToggleGroupCollapsed(groupId)}
      className="inline-flex items-center gap-1.5 font-medium hover:text-white cursor-pointer"
    >
      <ChevronRight className="w-3.5 h-3.5 text-blue-400" />
      <Layers className="w-3 h-3 text-slate-400" />
      <span>{groupName}</span>
      <span className="text-slate-500">({count} colapsadas)</span>
    </button>
  </div>
);

interface TrackHeaderRowProps {
  track: TimelineTrack;
  index: number;
  totalTrackCount: number;
  isGroupHead: boolean;
  isSelected: boolean;
  onSelectTrack: (trackId: string | null) => void;
  onReorderTrack: (trackId: string, targetOrder: number) => void;
  onMoveTrack: (trackId: string, delta: -1 | 1) => void;
  onDuplicateTrack: (trackId: string) => void;
  onToggleGroupCollapsed: (groupId: string) => void;
  onUpdateTrack: (trackId: string, patch: Partial<TimelineTrack>, label: string) => void;
  onRemoveTrack: (trackId: string) => void;
}

export const TrackHeaderRow: React.FC<TrackHeaderRowProps> = ({
  track,
  index,
  totalTrackCount,
  isGroupHead,
  isSelected,
  onSelectTrack,
  onReorderTrack,
  onMoveTrack,
  onDuplicateTrack,
  onToggleGroupCollapsed,
  onUpdateTrack,
  onRemoveTrack,
}) => {
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState(track.name);
  const [isDragOver, setIsDragOver] = useState(false);

  const heightPx = track.heightPx ?? 56;
  const accentColor =
    track.colorTag ||
    (track.type === 'video'
      ? '#3B82F6'
      : track.type === 'audio'
        ? '#10B981'
        : track.type === 'adjustment'
          ? '#F59E0B'
          : track.type === 'markers'
            ? '#EC4899'
            : '#8B5CF6');

  const commitRename = () => {
    const trimmed = renameDraft.trim();
    if (trimmed && trimmed !== track.name) {
      onUpdateTrack(track.id, { name: trimmed }, 'Renombrar pista');
    }
    setRenaming(false);
  };

  const cycleTrackHeight = () => {
    const cur = track.heightPx ?? 56;
    const next = cur <= 46 ? 56 : cur <= 64 ? 84 : cur <= 96 ? 112 : 44;
    onUpdateTrack(track.id, { heightPx: next }, 'Ajustar altura de pista');
  };

  return (
    <div
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('application/x-narrative-track-id', track.id);
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('application/x-narrative-track-id')) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          if (!isDragOver) setIsDragOver(true);
        }
      }}
      onDragLeave={() => {
        if (isDragOver) setIsDragOver(false);
      }}
      onDragEnd={() => {
        if (isDragOver) setIsDragOver(false);
      }}
      onDrop={(e) => {
        setIsDragOver(false);
        const draggedId = e.dataTransfer.getData('application/x-narrative-track-id');
        if (draggedId && draggedId !== track.id) {
          e.preventDefault();
          onReorderTrack(draggedId, track.order);
        }
      }}
      onClick={() => onSelectTrack(track.id)}
      style={{ height: heightPx }}
      className={`relative pl-2.5 pr-2 border-b border-slate-800/80 flex flex-col justify-center gap-1 cursor-pointer transition-colors ${
        isDragOver
          ? 'border-t-2 border-t-blue-400 bg-blue-500/15'
          : isSelected
            ? 'bg-slate-800/55'
            : 'hover:bg-slate-800/25'
      }`}
    >
      <span
        style={{ backgroundColor: accentColor }}
        className="absolute left-0 top-0 bottom-0 w-1"
        aria-hidden="true"
      />

      <div className="flex items-center justify-between gap-1">
        <div className="flex items-center gap-1 min-w-0">
          <GripVertical
            className="w-3 h-3 text-slate-600 hover:text-slate-300 shrink-0 cursor-grab active:cursor-grabbing"
            aria-label="Arrastrar para reordenar pista"
          />

          {isGroupHead && track.groupId && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleGroupCollapsed(track.groupId!);
              }}
              title={`Colapsar grupo ${track.groupName || track.groupId}`}
              className="text-slate-400 hover:text-white cursor-pointer shrink-0"
            >
              <ChevronDown className="w-3 h-3" />
            </button>
          )}

          {track.type === 'video' ? (
            <Film className="w-3.5 h-3.5 text-blue-400 shrink-0" />
          ) : track.type === 'audio' ? (
            <Volume2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          ) : track.type === 'adjustment' ? (
            <Sliders className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          ) : track.type === 'markers' ? (
            <Flag className="w-3.5 h-3.5 text-pink-400 shrink-0" />
          ) : (
            <Type className="w-3.5 h-3.5 text-violet-400 shrink-0" />
          )}

          {renaming ? (
            <input
              type="text"
              autoFocus
              value={renameDraft}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setRenameDraft(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitRename();
                if (e.key === 'Escape') setRenaming(false);
              }}
              className="w-28 px-1 py-0.5 text-xs bg-[#0B0D12] border border-blue-500 rounded text-white"
            />
          ) : (
            <span
              onDoubleClick={(e) => {
                e.stopPropagation();
                setRenameDraft(track.name);
                setRenaming(true);
              }}
              title="Doble clic para renombrar pista"
              className="text-xs font-medium text-slate-200 truncate"
            >
              {track.name}
            </span>
          )}

          {track.groupName && !renaming && (
            <span
              title={`Grupo: ${track.groupName}`}
              className="px-1 py-0.2 rounded bg-slate-800/90 text-[9px] text-slate-400 truncate max-w-[52px] shrink-0"
            >
              {track.groupName}
            </span>
          )}
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            disabled={index === 0}
            onClick={(e) => {
              e.stopPropagation();
              onMoveTrack(track.id, -1);
            }}
            title="Subir pista"
            className="p-0.5 rounded text-slate-500 hover:text-slate-200 disabled:opacity-25"
          >
            <ChevronUp className="w-3 h-3" />
          </button>
          <button
            type="button"
            disabled={index === totalTrackCount - 1}
            onClick={(e) => {
              e.stopPropagation();
              onMoveTrack(track.id, 1);
            }}
            title="Bajar pista"
            className="p-0.5 rounded text-slate-500 hover:text-slate-200 disabled:opacity-25"
          >
            <ChevronDown className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDuplicateTrack(track.id);
            }}
            title="Duplicar pista"
            className="p-0.5 rounded text-slate-500 hover:text-blue-300"
          >
            <Copy className="w-3 h-3" />
          </button>
        </div>
      </div>

      <div className="flex items-center justify-between gap-1 text-[10px]">
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onUpdateTrack(
                track.id,
                { locked: !track.locked },
                track.locked ? 'Desbloquear pista' : 'Bloquear pista'
              );
            }}
            title={track.locked ? 'Desbloquear pista' : 'Bloquear pista'}
            className={`p-1 rounded ${
              track.locked ? 'text-amber-400 bg-amber-500/10' : 'text-slate-500 hover:text-slate-200'
            }`}
          >
            {track.locked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
          </button>

          {(track.type === 'video' || track.type === 'text' || track.type === 'adjustment') && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onUpdateTrack(
                  track.id,
                  { hidden: !track.hidden },
                  track.hidden ? 'Mostrar pista' : 'Ocultar pista'
                );
              }}
              title={track.hidden ? 'Mostrar pista' : 'Ocultar pista'}
              className={`p-1 rounded ${
                track.hidden ? 'text-amber-400 bg-amber-500/10' : 'text-slate-500 hover:text-slate-200'
              }`}
            >
              {track.hidden ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
            </button>
          )}

          {(track.type === 'video' || track.type === 'audio') && (
            <>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onUpdateTrack(
                    track.id,
                    { muted: !track.muted },
                    track.muted ? 'Activar audio de pista' : 'Silenciar pista'
                  );
                }}
                title={track.muted ? 'Activar audio' : 'Silenciar pista'}
                className={`p-1 rounded ${
                  track.muted ? 'text-red-400 bg-red-500/10' : 'text-slate-500 hover:text-slate-200'
                }`}
              >
                {track.muted ? <VolumeX className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onUpdateTrack(
                    track.id,
                    { solo: !track.solo },
                    track.solo ? 'Quitar Solo' : 'Activar Solo'
                  );
                }}
                title="Solo (aislar audio de esta pista)"
                className={`px-1.5 py-0.5 rounded font-bold border ${
                  track.solo
                    ? 'border-amber-400 bg-amber-500/20 text-amber-300'
                    : 'border-slate-800 text-slate-500 hover:text-slate-200'
                }`}
              >
                S
              </button>
            </>
          )}
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              cycleTrackHeight();
            }}
            title={`Alternar altura de pista (${heightPx}px)`}
            className="px-1 py-0.5 rounded border border-slate-800 text-slate-400 hover:text-white"
          >
            {heightPx <= 46 ? 'S' : heightPx <= 64 ? 'M' : heightPx <= 96 ? 'L' : 'XL'}
          </button>

          {totalTrackCount > 1 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onRemoveTrack(track.id);
              }}
              title="Eliminar pista"
              className="p-1 rounded text-slate-600 hover:text-red-400"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

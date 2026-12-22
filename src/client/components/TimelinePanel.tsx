import React, { useRef, useState } from 'react';
import type {
  NarrativeProject,
  TimelineClip,
  TimelineTrack,
  TrackType,
  WorkMode,
} from '../../core/types';
import { getTrackModeQuota, snapTime } from '../../core/editing/commands';
import { formatTimecode } from '../api';
import { TimelineClipItem } from './timeline/TimelineClipItem';
import { TimelineToolbar } from './timeline/TimelineToolbar';
import {
  CollapsedGroupHeaderRow,
  TrackHeaderRow,
  type TimelineRow,
} from './timeline/TrackHeaderRow';

interface TimelinePanelProps {
  project: NarrativeProject;
  workMode: WorkMode;
  playheadSec: number;
  totalDurationSec: number;
  selectedClipId: string | null;
  selectedTrackId: string | null;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  hardwareLoadWarning?: string | null;
  waveformsByMediaId?: Record<string, number[]>;
  onSeek: (sec: number) => void;
  onSelectClip: (clipId: string | null) => void;
  onSelectTrack: (trackId: string | null) => void;
  onUndo: () => void;
  onRedo: () => void;
  onSplitAtPlayhead: () => void;
  onDuplicateSelected: () => void;
  onDeleteSelected: () => void;
  onAddMarker: () => void;
  onRemoveMarker: (markerId: string) => void;
  onAddTrack: (type: TrackType) => void;
  onAddAdjustmentClip: () => void;
  onAddShapeClip?: () => void;
  onDuplicateTrack: (trackId: string) => void;
  onMoveTrack: (trackId: string, delta: -1 | 1) => void;
  onReorderTrack: (trackId: string, targetOrder: number) => void;
  onToggleGroupCollapsed: (groupId: string) => void;
  onUpdateTrack: (trackId: string, patch: Partial<TimelineTrack>, label: string) => void;
  onRemoveTrack: (trackId: string) => void;
  onMoveClipLive: (clipId: string, startSec: number, trackId?: string) => void;
  onCommitClipTransform: (beforeSnapshot: NarrativeProject, label: string) => void;
  onTrimClipLive: (clipId: string, edge: 'start' | 'end', deltaSec: number) => void;
  onDropMediaOnTrack: (mediaId: string, trackId: string, startSec: number) => void;
}

const HEADER_WIDTH = 264;

export const TimelinePanel: React.FC<TimelinePanelProps> = ({
  project,
  workMode,
  playheadSec,
  totalDurationSec,
  selectedClipId,
  selectedTrackId,
  canUndo,
  canRedo,
  undoLabel,
  redoLabel,
  hardwareLoadWarning,
  waveformsByMediaId,
  onSeek,
  onSelectClip,
  onSelectTrack,
  onUndo,
  onRedo,
  onSplitAtPlayhead,
  onDuplicateSelected,
  onDeleteSelected,
  onAddMarker,
  onRemoveMarker,
  onAddTrack,
  onAddAdjustmentClip,
  onAddShapeClip,
  onDuplicateTrack,
  onMoveTrack,
  onReorderTrack,
  onToggleGroupCollapsed,
  onUpdateTrack,
  onRemoveTrack,
  onMoveClipLive,
  onCommitClipTransform,
  onTrimClipLive,
  onDropMediaOnTrack,
}) => {
  const [pxPerSec, setPxPerSec] = useState(50);
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [snapGuideSec, setSnapGuideSec] = useState<number | null>(null);
  const lanesScrollRef = useRef<HTMLDivElement | null>(null);

  const sortedTracks = [...project.tracks].sort((a, b) => a.order - b.order);
  const timelineLengthSec = Math.max(30, totalDurationSec + 12, playheadSec + 8);
  const timelineWidthPx = Math.ceil(timelineLengthSec * pxPerSec);

  const videoQuota = getTrackModeQuota(project, 'video');
  const audioQuota = getTrackModeQuota(project, 'audio');

  const rulerStepSec = pxPerSec >= 90 ? 1 : pxPerSec >= 40 ? 2 : 5;
  const ticks: number[] = [];
  for (let t = 0; t <= timelineLengthSec; t += rulerStepSec) {
    ticks.push(t);
  }

  const visibleRows: TimelineRow[] = [];
  const seenCollapsedGroups = new Set<string>();
  const seenGroups = new Set<string>();
  sortedTracks.forEach((track, idx) => {
    if (track.groupId && track.groupCollapsed) {
      if (!seenCollapsedGroups.has(track.groupId)) {
        seenCollapsedGroups.add(track.groupId);
        const count = sortedTracks.filter((t) => t.groupId === track.groupId).length;
        visibleRows.push({
          kind: 'group_collapsed',
          groupId: track.groupId,
          groupName: track.groupName || track.groupId,
          count,
        });
      }
      return;
    }
    const isGroupHead = Boolean(track.groupId && !seenGroups.has(track.groupId));
    if (track.groupId) seenGroups.add(track.groupId);
    visibleRows.push({ kind: 'track', track, index: idx, isGroupHead });
  });

  const timeFromClientX = (clientX: number): number => {
    const el = lanesScrollRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const xInTracks = clientX - rect.left + el.scrollLeft;
    return Math.max(0, xInTracks / pxPerSec);
  };

  const handleRulerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const update = (ev: PointerEvent | React.PointerEvent) => {
      onSeek(timeFromClientX(ev.clientX));
    };
    update(e);

    const onMove = (ev: PointerEvent) => update(ev);
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
      window.removeEventListener('blur', cleanup);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);
    window.addEventListener('blur', cleanup);
  };

  const handleClipDragStart = (
    e: React.PointerEvent,
    clip: TimelineClip,
    mode: 'move' | 'trim-start' | 'trim-end'
  ) => {
    e.stopPropagation();
    const track = project.tracks.find((t) => t.id === clip.trackId);
    onSelectClip(clip.id);
    if (track?.locked) return;

    const snapshotBefore = structuredClone(project);
    const startX = e.clientX;
    const initialStart = clip.startSec;
    let lastDelta = 0;
    let finished = false;

    const onMove = (ev: PointerEvent) => {
      if (finished) return;
      const dx = ev.clientX - startX;
      const dt = dx / pxPerSec;

      if (mode === 'move') {
        const rawStart = Math.max(0, initialStart + dt);
        if (snapEnabled) {
          const { snappedSec, snappedTo } = snapTime(
            rawStart,
            snapshotBefore,
            playheadSec,
            clip.id,
            10 / pxPerSec
          );
          setSnapGuideSec(snappedTo);
          onMoveClipLive(clip.id, snappedSec);
        } else {
          setSnapGuideSec(null);
          onMoveClipLive(clip.id, rawStart);
        }
      } else {
        const stepDelta = dt - lastDelta;
        lastDelta = dt;
        onTrimClipLive(clip.id, mode === 'trim-start' ? 'start' : 'end', stepDelta);
      }
    };

    const finishDrag = () => {
      if (finished) return;
      finished = true;
      setSnapGuideSec(null);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
      window.removeEventListener('blur', finishDrag);
      onCommitClipTransform(
        snapshotBefore,
        mode === 'move' ? 'Mover clip' : 'Recortar clip'
      );
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
    window.addEventListener('blur', finishDrag);
  };

  return (
    <section
      className="h-76 shrink-0 bg-[#0F1219] border-t border-slate-800/90 flex flex-col select-none"
      aria-label="Línea de tiempo multipista"
    >
      <TimelineToolbar
        workMode={workMode}
        canUndo={canUndo}
        canRedo={canRedo}
        undoLabel={undoLabel}
        redoLabel={redoLabel}
        selectedClipId={selectedClipId}
        snapEnabled={snapEnabled}
        pxPerSec={pxPerSec}
        videoQuota={videoQuota}
        audioQuota={audioQuota}
        onUndo={onUndo}
        onRedo={onRedo}
        onSplitAtPlayhead={onSplitAtPlayhead}
        onDuplicateSelected={onDuplicateSelected}
        onDeleteSelected={onDeleteSelected}
        onAddMarker={onAddMarker}
        onToggleSnap={() => setSnapEnabled((v) => !v)}
        onAddTrack={onAddTrack}
        onAddAdjustmentClip={onAddAdjustmentClip}
        onAddShapeClip={onAddShapeClip}
        onChangePxPerSec={setPxPerSec}
      />

      {hardwareLoadWarning && (
        <div className="px-3 py-1 bg-amber-500/10 border-b border-amber-500/30 text-[11px] text-amber-200">
          {hardwareLoadWarning}
        </div>
      )}

      <div className="flex-1 min-h-0 flex overflow-y-auto overflow-x-hidden">
        <div
          className="shrink-0 bg-[#11141C] border-r border-slate-800"
          style={{ width: HEADER_WIDTH }}
        >
          <div className="h-7 px-3 border-b border-slate-800 bg-[#11141C] flex items-center justify-between text-[11px] text-slate-500 sticky top-0 z-20">
            <span>Pistas ({sortedTracks.length})</span>
            <span className="font-mono tabular-nums">
              {formatTimecode(playheadSec, project.settings.fps)}
            </span>
          </div>

          {visibleRows.map((row) =>
            row.kind === 'group_collapsed' ? (
              <CollapsedGroupHeaderRow
                key={`grp_${row.groupId}`}
                groupId={row.groupId}
                groupName={row.groupName}
                count={row.count}
                onToggleGroupCollapsed={onToggleGroupCollapsed}
              />
            ) : (
              <TrackHeaderRow
                key={row.track.id}
                track={row.track}
                index={row.index}
                totalTrackCount={sortedTracks.length}
                isGroupHead={row.isGroupHead}
                isSelected={row.track.id === selectedTrackId}
                onSelectTrack={onSelectTrack}
                onReorderTrack={onReorderTrack}
                onMoveTrack={onMoveTrack}
                onDuplicateTrack={onDuplicateTrack}
                onToggleGroupCollapsed={onToggleGroupCollapsed}
                onUpdateTrack={onUpdateTrack}
                onRemoveTrack={onRemoveTrack}
              />
            )
          )}
        </div>

        <div ref={lanesScrollRef} className="flex-1 overflow-x-auto relative bg-[#0B0D12]">
          <div style={{ width: timelineWidthPx, minWidth: '100%' }} className="relative min-h-full">
            <div
              onPointerDown={handleRulerPointerDown}
              className="h-7 border-b border-slate-800 bg-[#12161F] relative cursor-pointer sticky top-0 z-20"
            >
              {ticks.map((sec) => (
                <div
                  key={sec}
                  style={{ left: sec * pxPerSec }}
                  className="absolute top-0 bottom-0 border-l border-slate-700/80 pl-1 text-[10px] font-mono text-slate-400 tabular-nums pointer-events-none"
                >
                  {sec}s
                </div>
              ))}

              {project.markers.map((marker) => (
                <button
                  key={marker.id}
                  type="button"
                  title={`${marker.label} (${marker.timeSec.toFixed(2)}s) — Clic derecho para eliminar`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSeek(marker.timeSec);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onRemoveMarker(marker.id);
                  }}
                  style={{ left: marker.timeSec * pxPerSec }}
                  className="absolute top-0.5 -translate-x-1/2 px-1 rounded bg-amber-500 text-black text-[10px] font-semibold cursor-pointer"
                >
                  {marker.label}
                </button>
              ))}
            </div>

            {visibleRows.map((row) => {
              if (row.kind === 'group_collapsed') {
                return (
                  <div
                    key={`grplane_${row.groupId}`}
                    onClick={() => onToggleGroupCollapsed(row.groupId)}
                    title="Clic para expandir grupo de pistas"
                    className="h-9 border-b border-slate-800 bg-slate-900/40 hover:bg-slate-900/65 flex items-center px-3 text-[11px] text-slate-500 cursor-pointer"
                  >
                    Grupo «{row.groupName}» colapsado ({row.count} pistas) — clic para expandir
                  </div>
                );
              }

              const { track } = row;
              const clipsOnTrack = project.clips.filter((c) => c.trackId === track.id);
              const heightPx = track.heightPx ?? 56;

              return (
                <div
                  key={track.id}
                  style={{ height: heightPx }}
                  onDragOver={(e) => {
                    if (
                      track.type !== 'markers' &&
                      e.dataTransfer.types.includes('application/x-narrative-media-id')
                    ) {
                      e.preventDefault();
                    }
                  }}
                  onDrop={(e) => {
                    if (track.type === 'markers') return;
                    const mediaId = e.dataTransfer.getData('application/x-narrative-media-id');
                    if (!mediaId) return;
                    e.preventDefault();
                    const dropSec = timeFromClientX(e.clientX);
                    onDropMediaOnTrack(mediaId, track.id, dropSec);
                  }}
                  onClick={() => {
                    onSelectClip(null);
                    onSelectTrack(track.id);
                  }}
                  className={`border-b border-slate-800/70 relative ${
                    track.locked
                      ? 'bg-slate-900/40'
                      : track.type === 'adjustment'
                        ? 'bg-[#13111C]'
                        : track.type === 'markers'
                          ? 'bg-[#160F17]'
                          : 'bg-[#0D1017]'
                  }`}
                >
                  {track.type === 'markers'
                    ? project.markers.map((marker) => (
                        <button
                          key={`${track.id}_${marker.id}`}
                          type="button"
                          title={`${marker.label} (${marker.timeSec.toFixed(2)}s) — Clic para ir, clic derecho para eliminar`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSeek(marker.timeSec);
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            onRemoveMarker(marker.id);
                          }}
                          style={{ left: marker.timeSec * pxPerSec }}
                          className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded bg-pink-500/85 hover:bg-pink-400 text-white text-[10px] font-medium shadow cursor-pointer"
                        >
                          {marker.label}
                        </button>
                      ))
                    : clipsOnTrack.map((clip) => (
                        <TimelineClipItem
                          key={clip.id}
                          clip={clip}
                          track={track}
                          assetForClip={
                            clip.mediaId
                              ? project.media.find((m) => m.id === clip.mediaId)
                              : undefined
                          }
                          rawPeaks={clip.mediaId ? waveformsByMediaId?.[clip.mediaId] : undefined}
                          pxPerSec={pxPerSec}
                          isSelected={clip.id === selectedClipId}
                          onSelectClip={onSelectClip}
                          onSeek={onSeek}
                          onDragStart={handleClipDragStart}
                        />
                      ))}
                </div>
              );
            })}

            {snapGuideSec !== null && (
              <div
                style={{ left: snapGuideSec * pxPerSec }}
                className="absolute top-0 bottom-0 w-px bg-amber-400 pointer-events-none z-20"
              />
            )}

            <div
              style={{ left: playheadSec * pxPerSec }}
              className="absolute top-0 bottom-0 w-0.5 bg-red-500 pointer-events-none z-30"
            >
              <div className="w-3 h-3 -translate-x-[5px] bg-red-500 rotate-45 -mt-1" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

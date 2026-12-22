import React from 'react';
import { Sliders, VolumeX } from 'lucide-react';
import type { MediaAsset, TimelineClip, TimelineTrack, TrackType } from '../../../core/types';

function isCompatibleTrack(clipKind: TimelineClip['kind'], trackType: TrackType): boolean {
  if (trackType === 'adjustment') return clipKind === 'adjustment';
  if (trackType === 'text') return clipKind === 'text' || clipKind === 'shape';
  if (trackType === 'audio') return clipKind === 'audio';
  if (trackType === 'video') return clipKind === 'video' || clipKind === 'image' || clipKind === 'shape';
  return false;
}

function clipColorClass(clip: TimelineClip, isSelected: boolean): string {
  const ring = isSelected ? 'ring-2 ring-white/90 border-white' : 'border-white/15';
  if (clip.kind === 'adjustment') {
    const disabledCls = clip.adjustment?.enabled === false ? 'opacity-45' : '';
    return `bg-gradient-to-r from-amber-600/70 to-fuchsia-700/70 hover:from-amber-600/90 hover:to-fuchsia-700/90 border-amber-300/60 ${ring} ${disabledCls}`;
  }
  if (clip.kind === 'shape') {
    return `bg-gradient-to-r from-cyan-700/80 to-indigo-700/80 hover:from-cyan-600/90 hover:to-indigo-600/90 border-cyan-300/50 ${ring}`;
  }
  if (clip.kind === 'audio') return `bg-emerald-700/75 hover:bg-emerald-700/90 ${ring}`;
  if (clip.kind === 'text') return `bg-violet-700/75 hover:bg-violet-700/90 ${ring}`;
  if (clip.kind === 'image') return `bg-amber-700/75 hover:bg-amber-700/90 ${ring}`;
  return `bg-blue-700/75 hover:bg-blue-700/90 ${ring}`;
}

interface TimelineClipItemProps {
  clip: TimelineClip;
  track: TimelineTrack;
  assetForClip?: MediaAsset;
  rawPeaks?: number[];
  pxPerSec: number;
  isSelected: boolean;
  onSelectClip: (clipId: string | null) => void;
  onSeek: (sec: number) => void;
  onDragStart: (
    e: React.PointerEvent,
    clip: TimelineClip,
    mode: 'move' | 'trim-start' | 'trim-end'
  ) => void;
}

export const TimelineClipItem: React.FC<TimelineClipItemProps> = ({
  clip,
  track,
  assetForClip,
  rawPeaks,
  pxPerSec,
  isSelected,
  onSelectClip,
  onSeek,
  onDragStart,
}) => {
  const leftPx = clip.startSec * pxPerSec;
  const widthPx = Math.max(18, clip.durationSec * pxPerSec);
  const compatible = isCompatibleTrack(clip.kind, track.type);

  const inVisualDur =
    clip.transitionIn && clip.transitionIn.type !== 'none'
      ? clip.transitionIn.durationSec
      : 0;
  const outVisualDur =
    clip.transitionOut && clip.transitionOut.type !== 'none'
      ? clip.transitionOut.durationSec
      : 0;
  const inFadeDur = Math.max(inVisualDur, clip.audioFadeInSec ?? 0);
  const outFadeDur = Math.max(outVisualDur, clip.audioFadeOutSec ?? 0);
  const inWedgePx =
    inFadeDur > 0 ? Math.max(10, Math.min(widthPx * 0.45, inFadeDur * pxPerSec)) : 0;
  const outWedgePx =
    outFadeDur > 0 ? Math.max(10, Math.min(widthPx * 0.45, outFadeDur * pxPerSec)) : 0;

  const waveformSlice = (() => {
    if (!rawPeaks || rawPeaks.length === 0 || !assetForClip || assetForClip.durationSec <= 0) {
      return null;
    }
    const startIdx = Math.max(
      0,
      Math.floor((clip.sourceInSec / assetForClip.durationSec) * rawPeaks.length)
    );
    const endIdx = Math.min(
      rawPeaks.length,
      Math.max(
        startIdx + 2,
        Math.ceil((clip.sourceOutSec / assetForClip.durationSec) * rawPeaks.length)
      )
    );
    const sliced = rawPeaks.slice(startIdx, endIdx);
    const targetBars = Math.max(12, Math.min(72, Math.round(widthPx / 5)));
    const sampled: number[] = [];
    for (let i = 0; i < targetBars; i++) {
      const idx = Math.min(
        sliced.length - 1,
        Math.floor((i / targetBars) * sliced.length)
      );
      sampled.push(sliced[idx] ?? 0);
    }
    return sampled;
  })();

  return (
    <div
      onPointerDown={(e) => onDragStart(e, clip, 'move')}
      onClick={(e) => {
        e.stopPropagation();
        onSelectClip(clip.id);
      }}
      style={{ left: leftPx, width: widthPx }}
      className={`absolute top-1.5 bottom-1.5 rounded border px-2 flex items-center justify-between overflow-hidden cursor-grab active:cursor-grabbing ${clipColorClass(
        clip,
        isSelected
      )} ${!compatible ? 'opacity-70' : ''}`}
    >
      {waveformSlice && (
        <svg
          viewBox={`0 0 ${waveformSlice.length} 24`}
          preserveAspectRatio="none"
          className="absolute inset-0 w-full h-full pointer-events-none opacity-35"
          aria-hidden="true"
        >
          {waveformSlice.map((amp, idx) => {
            const barH = Math.max(2, amp * 20);
            const y = 24 - barH;
            return (
              <rect
                key={idx}
                x={idx + 0.15}
                y={y}
                width={0.7}
                height={barH}
                fill="currentColor"
              />
            );
          })}
        </svg>
      )}

      {inWedgePx > 0 && (
        <div
          style={{
            width: inWedgePx,
            background:
              'linear-gradient(to bottom right, rgba(255,255,255,0.38) 49%, transparent 51%)',
          }}
          title={`Entrada: ${clip.transitionIn?.type && clip.transitionIn.type !== 'none' ? `${clip.transitionIn.type} (${inVisualDur.toFixed(2)}s)` : ''}${(clip.audioFadeInSec ?? 0) > 0 ? ` Audio +${clip.audioFadeInSec!.toFixed(2)}s` : ''}`}
          className="absolute left-0 top-0 bottom-0 pointer-events-none"
        />
      )}

      {outWedgePx > 0 && (
        <div
          style={{
            width: outWedgePx,
            background:
              'linear-gradient(to bottom left, rgba(255,255,255,0.38) 49%, transparent 51%)',
          }}
          title={`Salida: ${clip.transitionOut?.type && clip.transitionOut.type !== 'none' ? `${clip.transitionOut.type} (${outVisualDur.toFixed(2)}s)` : ''}${(clip.audioFadeOutSec ?? 0) > 0 ? ` Audio -${clip.audioFadeOutSec!.toFixed(2)}s` : ''}`}
          className="absolute right-0 top-0 bottom-0 pointer-events-none"
        />
      )}

      <div
        onPointerDown={(e) => onDragStart(e, clip, 'trim-start')}
        title="Recortar inicio"
        className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-white/30 z-10"
      />

      <div className="min-w-0 flex items-center gap-1.5 px-1 pointer-events-none relative z-10">
        {clip.kind === 'adjustment' && (
          <Sliders className="w-3 h-3 text-amber-200 shrink-0" />
        )}
        <span className="text-[11px] font-medium text-white truncate">
          {clip.kind === 'text' && clip.textStyle ? clip.textStyle.text : clip.name}
        </span>
        {(clip.muted || track.muted) && (
          <VolumeX className="w-3 h-3 text-red-200 shrink-0" />
        )}
      </div>

      <span className="text-[10px] font-mono text-white/75 tabular-nums shrink-0 pl-1 pointer-events-none relative z-10">
        {clip.kind === 'adjustment' && clip.adjustment?.enabled === false ? 'OFF · ' : ''}
        {Math.abs(clip.speed - 1) > 0.01 ? `${clip.speed.toFixed(1)}× · ` : ''}
        {clip.durationSec.toFixed(1)}s
      </span>

      {clip.keyframes.length > 0 &&
        Array.from(
          clip.keyframes.reduce((acc, kf) => {
            const key = kf.timeSec.toFixed(2);
            const list = acc.get(key) ?? [];
            list.push(kf);
            acc.set(key, list);
            return acc;
          }, new Map<string, typeof clip.keyframes>())
        ).map(([timeKey, kfsAtTime]) => {
          const leftOffsetPx = Math.max(
            6,
            Math.min(widthPx - 6, Number(timeKey) * pxPerSec)
          );
          const summary = kfsAtTime.map((k) => `${k.property}: ${k.value}`).join(' · ');
          return (
            <button
              key={timeKey}
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onSelectClip(clip.id);
                onSeek(clip.startSec + Number(timeKey));
              }}
              style={{ left: leftOffsetPx }}
              title={`Keyframe @ ${timeKey}s — ${summary}`}
              className="absolute bottom-0.5 -translate-x-1/2 w-2 h-2 rotate-45 bg-amber-400 border border-black/70 hover:scale-125 transition-transform z-20 cursor-pointer"
            />
          );
        })}

      <div
        onPointerDown={(e) => onDragStart(e, clip, 'trim-end')}
        title="Recortar final"
        className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-white/30 z-10"
      />
    </div>
  );
};

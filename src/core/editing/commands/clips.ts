import type {
  MediaAsset,
  NarrativeProject,
  ProjectSettings,
  SilenceInterval,
  TimelineClip,
  TimelineMarker,
  VideoTransitionType,
} from '../../types';
import { clampClipSpeed, computeTimelineDurationSec } from '../evaluation';
import {
  ADJUSTMENT_PRESETS,
  cloneColorCorrection,
  createId,
  defaultAdjustmentLayerConfig,
  defaultColorCorrection,
  defaultTextStyle,
  defaultTransform,
  findAvailableStartOnTrack,
  MIN_CLIP_DURATION_SEC,
  roundTime,
} from './defaults';

export function addClipFromAssetToProject(
  project: NarrativeProject,
  trackId: string,
  asset: MediaAsset,
  startSec?: number
): { project: NarrativeProject; clip: TimelineClip } {
  const track = project.tracks.find((t) => t.id === trackId);
  if (!track) {
    throw new Error(`La pista ${trackId} no existe.`);
  }
  if (track.locked) {
    throw new Error(`La pista "${track.name}" está bloqueada.`);
  }

  const defaultImageDuration = 5;
  const rawDuration =
    asset.kind === 'image'
      ? defaultImageDuration
      : Math.max(MIN_CLIP_DURATION_SEC, asset.durationSec || 5);

  const chosenStart =
    startSec !== undefined
      ? Math.max(0, roundTime(startSec))
      : findAvailableStartOnTrack(project, trackId, 0);

  const clip: TimelineClip = {
    id: createId('clip'),
    trackId,
    mediaId: asset.id,
    kind: asset.kind,
    name: asset.name,
    startSec: chosenStart,
    durationSec: roundTime(rawDuration),
    sourceInSec: 0,
    sourceOutSec: roundTime(rawDuration),
    volume: 1,
    muted: false,
    speed: 1,
    transform: defaultTransform(),
    effects: [],
    keyframes: [],
  };

  return {
    clip,
    project: {
      ...project,
      updatedAt: new Date().toISOString(),
      clips: [...project.clips, clip],
    },
  };
}

export function addTextClipToProject(
  project: NarrativeProject,
  trackId: string,
  startSec: number,
  durationSec = 4,
  text = 'Título de escena'
): { project: NarrativeProject; clip: TimelineClip } {
  const track = project.tracks.find((t) => t.id === trackId);
  if (!track) {
    throw new Error(`La pista ${trackId} no existe.`);
  }
  if (track.locked) {
    throw new Error(`La pista "${track.name}" está bloqueada.`);
  }

  const safeDur = Math.max(MIN_CLIP_DURATION_SEC, roundTime(durationSec));
  const clip: TimelineClip = {
    id: createId('clip'),
    trackId,
    kind: 'text',
    name: text.slice(0, 32) || 'Texto',
    startSec: Math.max(0, roundTime(startSec)),
    durationSec: safeDur,
    sourceInSec: 0,
    sourceOutSec: safeDur,
    volume: 1,
    muted: false,
    speed: 1,
    transform: defaultTransform(),
    textStyle: defaultTextStyle(text),
    effects: [],
    keyframes: [],
  };

  return {
    clip,
    project: {
      ...project,
      updatedAt: new Date().toISOString(),
      clips: [...project.clips, clip],
    },
  };
}

export function addAdjustmentClipToProject(
  project: NarrativeProject,
  trackId: string,
  startSec: number,
  durationSec = 5,
  name = 'Capa de ajuste',
  presetId?: string
): { project: NarrativeProject; clip: TimelineClip } {
  const track = project.tracks.find((t) => t.id === trackId);
  if (!track) {
    throw new Error(`La pista ${trackId} no existe.`);
  }
  if (track.locked) {
    throw new Error(`La pista "${track.name}" está bloqueada.`);
  }

  const preset = presetId
    ? ADJUSTMENT_PRESETS.find((p) => p.id === presetId)
    : undefined;

  const safeDur = Math.max(MIN_CLIP_DURATION_SEC, roundTime(durationSec));
  const clip: TimelineClip = {
    id: createId('clip'),
    trackId,
    kind: 'adjustment',
    name: preset?.name ?? (name.trim() || 'Capa de ajuste'),
    startSec: Math.max(0, roundTime(startSec)),
    durationSec: safeDur,
    sourceInSec: 0,
    sourceOutSec: safeDur,
    volume: 1,
    muted: false,
    speed: 1,
    transform: defaultTransform(),
    colorCorrection: preset
      ? cloneColorCorrection(preset.colorCorrection)
      : defaultColorCorrection(),
    adjustment: {
      ...defaultAdjustmentLayerConfig(),
      ...(preset?.adjustment ?? {}),
    },
    effects: [],
    keyframes: [],
  };

  return {
    clip,
    project: {
      ...project,
      updatedAt: new Date().toISOString(),
      clips: [...project.clips, clip],
    },
  };
}

export function moveClipInProject(
  project: NarrativeProject,
  clipId: string,
  newStartSec: number,
  newTrackId?: string
): NarrativeProject {
  const targetClip = project.clips.find((c) => c.id === clipId);
  if (!targetClip) return project;

  const currentTrack = project.tracks.find((t) => t.id === targetClip.trackId);
  if (currentTrack?.locked) return project;

  const destinationTrackId = newTrackId ?? targetClip.trackId;
  const destTrack = project.tracks.find((t) => t.id === destinationTrackId);
  if (!destTrack || destTrack.locked) return project;

  const safeStart = Math.max(0, roundTime(newStartSec));
  return {
    ...project,
    updatedAt: new Date().toISOString(),
    clips: project.clips.map((c) =>
      c.id === clipId
        ? { ...c, startSec: safeStart, trackId: destinationTrackId }
        : c
    ),
  };
}

export function trimClipInProject(
  project: NarrativeProject,
  clipId: string,
  edge: 'start' | 'end',
  deltaSec: number
): NarrativeProject {
  const clip = project.clips.find((c) => c.id === clipId);
  if (!clip) return project;

  const track = project.tracks.find((t) => t.id === clip.trackId);
  if (track?.locked) return project;

  const asset = clip.mediaId
    ? project.media.find((m) => m.id === clip.mediaId)
    : undefined;

  const speed = clampClipSpeed(clip.speed);
  const maxSourceEnd =
    clip.kind === 'image' || clip.kind === 'text'
      ? Number.POSITIVE_INFINITY
      : asset?.durationSec ?? clip.sourceOutSec;

  if (edge === 'start') {
    const maxDelta = clip.durationSec - MIN_CLIP_DURATION_SEC;
    const minDelta = -Math.min(clip.startSec, clip.sourceInSec / speed);
    const clampedDelta = Math.max(minDelta, Math.min(maxDelta, deltaSec));
    const nextStart = roundTime(clip.startSec + clampedDelta);
    const nextSourceIn = Math.max(0, roundTime(clip.sourceInSec + clampedDelta * speed));
    const nextDuration = Math.max(
      MIN_CLIP_DURATION_SEC,
      roundTime(clip.durationSec - clampedDelta)
    );
    const rebasedKeyframes = clip.keyframes
      .map((k) => ({ ...k, timeSec: roundTime(k.timeSec - clampedDelta) }))
      .filter((k) => k.timeSec >= 0 && k.timeSec <= nextDuration);

    return {
      ...project,
      updatedAt: new Date().toISOString(),
      clips: project.clips.map((c) =>
        c.id === clipId
          ? {
              ...c,
              startSec: nextStart,
              sourceInSec: nextSourceIn,
              durationSec: nextDuration,
              keyframes: rebasedKeyframes,
            }
          : c
      ),
    };
  }

  // edge === 'end'
  const minDuration = MIN_CLIP_DURATION_SEC;
  const maxDuration = Number.isFinite(maxSourceEnd)
    ? Math.max(minDuration, (maxSourceEnd - clip.sourceInSec) / speed)
    : Number.POSITIVE_INFINITY;

  const proposedDuration = clip.durationSec + deltaSec;
  const nextDuration = roundTime(Math.max(minDuration, Math.min(maxDuration, proposedDuration)));
  const nextSourceOut = roundTime(clip.sourceInSec + nextDuration * speed);

  return {
    ...project,
    updatedAt: new Date().toISOString(),
    clips: project.clips.map((c) =>
      c.id === clipId
        ? {
            ...c,
            durationSec: nextDuration,
            sourceOutSec: nextSourceOut,
          }
        : c
    ),
  };
}

export function setClipSpeedInProject(
  project: NarrativeProject,
  clipId: string,
  rawSpeed: number
): NarrativeProject {
  const clip = project.clips.find((c) => c.id === clipId);
  if (!clip) return project;
  const track = project.tracks.find((t) => t.id === clip.trackId);
  if (track?.locked) return project;

  const nextSpeed = clampClipSpeed(rawSpeed);
  const oldSpeed = clampClipSpeed(clip.speed);
  const sourceSpan =
    clip.sourceOutSec > clip.sourceInSec
      ? clip.sourceOutSec - clip.sourceInSec
      : clip.durationSec * oldSpeed;

  const nextDuration = computeTimelineDurationSec(
    clip.sourceInSec,
    clip.sourceInSec + sourceSpan,
    nextSpeed
  );

  return {
    ...project,
    updatedAt: new Date().toISOString(),
    clips: project.clips.map((c) =>
      c.id === clipId
        ? {
            ...c,
            speed: nextSpeed,
            durationSec: nextDuration,
            sourceOutSec: roundTime(clip.sourceInSec + sourceSpan),
          }
        : c
    ),
  };
}

export function splitClipInProject(
  project: NarrativeProject,
  clipId: string,
  splitTimeSec: number
): { project: NarrativeProject; rightClipId: string | null } {
  const clip = project.clips.find((c) => c.id === clipId);
  if (!clip) return { project, rightClipId: null };

  const track = project.tracks.find((t) => t.id === clip.trackId);
  if (track?.locked) return { project, rightClipId: null };

  const offset = roundTime(splitTimeSec - clip.startSec);
  if (offset < MIN_CLIP_DURATION_SEC || clip.durationSec - offset < MIN_CLIP_DURATION_SEC) {
    return { project, rightClipId: null };
  }

  const splitSourcePoint = roundTime(clip.sourceInSec + offset * clip.speed);

  const leftKeyframes = clip.keyframes
    .filter((k) => k.timeSec <= offset + 0.001)
    .map((k) => ({ ...k, timeSec: roundTime(Math.min(offset, k.timeSec)) }));

  const rightKeyframes = clip.keyframes
    .filter((k) => k.timeSec >= offset - 0.001)
    .map((k) => ({
      ...k,
      id: createId('kf'),
      timeSec: roundTime(Math.max(0, k.timeSec - offset)),
    }));

  const leftClip: TimelineClip = {
    ...clip,
    durationSec: offset,
    sourceOutSec: splitSourcePoint,
    colorCorrection: cloneColorCorrection(clip.colorCorrection),
    transitionOut: undefined,
    audioFadeOutSec: undefined,
    keyframes: leftKeyframes,
  };

  const rightClipId = createId('clip');
  const rightClip: TimelineClip = {
    ...clip,
    id: rightClipId,
    startSec: roundTime(clip.startSec + offset),
    durationSec: roundTime(clip.durationSec - offset),
    sourceInSec: splitSourcePoint,
    sourceOutSec: clip.sourceOutSec,
    transform: { ...clip.transform },
    textStyle: clip.textStyle ? { ...clip.textStyle } : undefined,
    colorCorrection: cloneColorCorrection(clip.colorCorrection),
    audioProcessing: clip.audioProcessing ? { ...clip.audioProcessing } : undefined,
    transitionIn: undefined,
    audioFadeInSec: undefined,
    effects: clip.effects.map((e) => ({ ...e, params: { ...e.params } })),
    keyframes: rightKeyframes,
  };

  return {
    rightClipId,
    project: {
      ...project,
      updatedAt: new Date().toISOString(),
      clips: project.clips.flatMap((c) => (c.id === clipId ? [leftClip, rightClip] : [c])),
    },
  };
}

/**
 * Finds the immediately preceding clip on the same track and creates a smooth
 * audio/video crossfade overlap between them without altering source handles.
 */
export function applyCrossfadeToPreviousClip(
  project: NarrativeProject,
  clipId: string,
  transitionType: VideoTransitionType = 'dissolve',
  durationSec = 0.6
): { project: NarrativeProject; appliedDurationSec: number } {
  const rightClip = project.clips.find((c) => c.id === clipId);
  if (!rightClip) return { project, appliedDurationSec: 0 };
  const track = project.tracks.find((t) => t.id === rightClip.trackId);
  if (!track || track.locked) return { project, appliedDurationSec: 0 };

  const prevCandidates = project.clips
    .filter(
      (c) =>
        c.trackId === rightClip.trackId &&
        c.id !== rightClip.id &&
        c.startSec < rightClip.startSec
    )
    .sort((a, b) => b.startSec + b.durationSec - (a.startSec + a.durationSec));

  const leftClip = prevCandidates[0];
  if (!leftClip) return { project, appliedDurationSec: 0 };

  const maxAllowed = Math.min(
    durationSec,
    leftClip.durationSec * 0.45,
    rightClip.durationSec * 0.45,
    rightClip.startSec
  );
  const safeDur = roundTime(Math.max(0.1, maxAllowed));
  const leftEnd = leftClip.startSec + leftClip.durationSec;
  const currentOverlap = roundTime(leftEnd - rightClip.startSec);

  const shiftBack =
    currentOverlap >= safeDur - 0.02
      ? 0
      : roundTime(safeDur - Math.max(0, currentOverlap));
  const effectiveDur =
    shiftBack > 0 ? safeDur : roundTime(Math.min(currentOverlap, safeDur));

  const nextStart = Math.max(0, roundTime(rightClip.startSec - shiftBack));
  return {
    appliedDurationSec: effectiveDur,
    project: {
      ...project,
      updatedAt: new Date().toISOString(),
      clips: project.clips.map((c) => {
        if (c.id === leftClip.id) {
          return {
            ...c,
            ...(c.kind === 'video' || c.kind === 'image' || c.kind === 'text'
              ? { transitionOut: { type: transitionType, durationSec: effectiveDur } }
              : {}),
            ...(c.kind === 'video' || c.kind === 'audio'
              ? { audioFadeOutSec: effectiveDur }
              : {}),
          };
        }
        if (c.id === rightClip.id) {
          return {
            ...c,
            startSec: nextStart,
            ...(c.kind === 'video' || c.kind === 'image' || c.kind === 'text'
              ? { transitionIn: { type: transitionType, durationSec: effectiveDur } }
              : {}),
            ...(c.kind === 'video' || c.kind === 'audio'
              ? { audioFadeInSec: effectiveDur }
              : {}),
          };
        }
        return c;
      }),
    },
  };
}

export function duplicateClipInProject(
  project: NarrativeProject,
  clipId: string
): { project: NarrativeProject; duplicateId: string | null } {
  const clip = project.clips.find((c) => c.id === clipId);
  if (!clip) return { project, duplicateId: null };

  const track = project.tracks.find((t) => t.id === clip.trackId);
  if (track?.locked) return { project, duplicateId: null };

  const duplicateId = createId('clip');
  const nextStart = findAvailableStartOnTrack(
    project,
    clip.trackId,
    clip.startSec + clip.durationSec
  );

  const copy: TimelineClip = {
    ...clip,
    id: duplicateId,
    name: `${clip.name} (copia)`,
    startSec: nextStart,
    transform: { ...clip.transform },
    textStyle: clip.textStyle ? { ...clip.textStyle } : undefined,
    colorCorrection: cloneColorCorrection(clip.colorCorrection),
    audioProcessing: clip.audioProcessing ? { ...clip.audioProcessing } : undefined,
    effects: clip.effects.map((e) => ({ ...e, params: { ...e.params } })),
    keyframes: clip.keyframes.map((k) => ({ ...k })),
  };

  return {
    duplicateId,
    project: {
      ...project,
      updatedAt: new Date().toISOString(),
      clips: [...project.clips, copy],
    },
  };
}

export function deleteClipFromProject(
  project: NarrativeProject,
  clipId: string
): NarrativeProject {
  const clip = project.clips.find((c) => c.id === clipId);
  if (!clip) return project;
  const track = project.tracks.find((t) => t.id === clip.trackId);
  if (track?.locked) return project;

  return {
    ...project,
    updatedAt: new Date().toISOString(),
    clips: project.clips.filter((c) => c.id !== clipId),
  };
}

export function updateClipInProject(
  project: NarrativeProject,
  clipId: string,
  patch: Partial<Omit<TimelineClip, 'id'>>
): NarrativeProject {
  return {
    ...project,
    updatedAt: new Date().toISOString(),
    clips: project.clips.map((c) => (c.id === clipId ? { ...c, ...patch } : c)),
  };
}

export function addMarkerToProject(
  project: NarrativeProject,
  timeSec: number,
  label: string,
  color = '#F59E0B'
): { project: NarrativeProject; marker: TimelineMarker } {
  const marker: TimelineMarker = {
    id: createId('mrk'),
    timeSec: Math.max(0, roundTime(timeSec)),
    label: label.trim() || 'Marcador',
    color,
  };
  return {
    marker,
    project: {
      ...project,
      updatedAt: new Date().toISOString(),
      markers: [...project.markers, marker].sort((a, b) => a.timeSec - b.timeSec),
    },
  };
}

export function removeMarkerFromProject(
  project: NarrativeProject,
  markerId: string
): NarrativeProject {
  return {
    ...project,
    updatedAt: new Date().toISOString(),
    markers: project.markers.filter((m) => m.id !== markerId),
  };
}

export function updateProjectSettings(
  project: NarrativeProject,
  patch: Partial<ProjectSettings> & { name?: string; description?: string }
): NarrativeProject {
  const { name, description, ...settingsPatch } = patch;
  return {
    ...project,
    name: name !== undefined ? name : project.name,
    description: description !== undefined ? description : project.description,
    updatedAt: new Date().toISOString(),
    settings: {
      ...project.settings,
      ...settingsPatch,
    },
  };
}

export function applySilenceCutsToProject(
  project: NarrativeProject,
  clipId: string,
  silences: SilenceInterval[],
  rippleCloseGaps = true
): { project: NarrativeProject; keptCount: number } {
  const clip = project.clips.find((c) => c.id === clipId);
  if (!clip) return { project, keptCount: 0 };
  const track = project.tracks.find((t) => t.id === clip.trackId);
  if (track?.locked) return { project, keptCount: 0 };

  const clipSourceStart = clip.sourceInSec;
  const clipSourceEnd = clip.sourceOutSec;

  const sortedSilences = silences
    .map((s) => ({
      start: Math.max(clipSourceStart, s.startSec),
      end: Math.min(clipSourceEnd, s.endSec),
    }))
    .filter((s) => s.end - s.start > 0.05)
    .sort((a, b) => a.start - b.start);

  if (sortedSilences.length === 0) {
    return { project, keptCount: 1 };
  }

  const keptSegments: Array<{ sourceIn: number; sourceOut: number }> = [];
  let cursor = clipSourceStart;
  for (const s of sortedSilences) {
    if (s.start - cursor >= MIN_CLIP_DURATION_SEC) {
      keptSegments.push({ sourceIn: cursor, sourceOut: s.start });
    }
    cursor = Math.max(cursor, s.end);
  }
  if (clipSourceEnd - cursor >= MIN_CLIP_DURATION_SEC) {
    keptSegments.push({ sourceIn: cursor, sourceOut: clipSourceEnd });
  }

  if (keptSegments.length === 0) {
    return { project, keptCount: 0 };
  }

  let nextTimelineStart = clip.startSec;
  const replacementClips: TimelineClip[] = keptSegments.map((seg, idx) => {
    const dur = roundTime((seg.sourceOut - seg.sourceIn) / Math.max(0.1, clip.speed));
    const startSec = rippleCloseGaps
      ? roundTime(nextTimelineStart)
      : roundTime(clip.startSec + (seg.sourceIn - clipSourceStart) / Math.max(0.1, clip.speed));
    nextTimelineStart = startSec + dur;
    return {
      ...clip,
      id: idx === 0 ? clip.id : createId('clip'),
      startSec,
      durationSec: Math.max(MIN_CLIP_DURATION_SEC, dur),
      sourceInSec: roundTime(seg.sourceIn),
      sourceOutSec: roundTime(seg.sourceOut),
      transform: { ...clip.transform },
      textStyle: clip.textStyle ? { ...clip.textStyle } : undefined,
      colorCorrection: cloneColorCorrection(clip.colorCorrection),
      audioProcessing: clip.audioProcessing ? { ...clip.audioProcessing } : undefined,
      effects: clip.effects.map((e) => ({ ...e, params: { ...e.params } })),
      keyframes: clip.keyframes.map((k) => ({ ...k })),
    };
  });

  return {
    keptCount: replacementClips.length,
    project: {
      ...project,
      updatedAt: new Date().toISOString(),
      clips: project.clips.flatMap((c) => (c.id === clipId ? replacementClips : [c])),
    },
  };
}

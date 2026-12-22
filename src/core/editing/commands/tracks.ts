import type {
  NarrativeProject,
  TimelineClip,
  TimelineTrack,
  TrackType,
  WorkMode,
} from '../../types';
import {
  createId,
  SIMPLE_MODE_MAX_AUDIO_TRACKS,
  SIMPLE_MODE_MAX_VIDEO_TRACKS,
} from './defaults';

export const MIN_TRACK_HEIGHT_PX = 36;
export const MAX_TRACK_HEIGHT_PX = 160;

export interface WorkModeTransitionResult {
  project: NarrativeProject;
  previousMode: WorkMode;
  nextMode: WorkMode;
  preservedExcessTracks: {
    video: number;
    audio: number;
  };
  warning?: string;
}

function clampTrackHeightPx(heightPx: number): number {
  if (!Number.isFinite(heightPx)) return 56;
  return Math.max(MIN_TRACK_HEIGHT_PX, Math.min(MAX_TRACK_HEIGHT_PX, Math.round(heightPx)));
}

export function getTrackModeQuota(
  project: NarrativeProject,
  type: TrackType
): { allowed: boolean; current: number; max: number | null; reason?: string } {
  const mode = project.workMode ?? 'creator';
  const current = project.tracks.filter((t) => t.type === type).length;

  // Text, markers, and adjustment tracks never consume video/audio quotas in any mode.
  if (mode === 'simple') {
    if (type === 'video') {
      const allowed = current < SIMPLE_MODE_MAX_VIDEO_TRACKS;
      const reason = allowed
        ? undefined
        : current > SIMPLE_MODE_MAX_VIDEO_TRACKS
          ? `Este proyecto conserva sus ${current} pistas de vídeo existentes sin borrarlas, pero en modo Principiante no puedes crear ni duplicar nuevas pistas de vídeo (límite ${SIMPLE_MODE_MAX_VIDEO_TRACKS}). Cambia a Creadores o Profesional para pistas ilimitadas.`
          : `El modo Principiante admite máximo ${SIMPLE_MODE_MAX_VIDEO_TRACKS} pistas de vídeo. Cambia a Creadores o Profesional para pistas ilimitadas.`;
      return {
        allowed,
        current,
        max: SIMPLE_MODE_MAX_VIDEO_TRACKS,
        reason,
      };
    }
    if (type === 'audio') {
      const allowed = current < SIMPLE_MODE_MAX_AUDIO_TRACKS;
      const reason = allowed
        ? undefined
        : current > SIMPLE_MODE_MAX_AUDIO_TRACKS
          ? `Este proyecto conserva sus ${current} pistas de audio existentes sin borrarlas, pero en modo Principiante no puedes crear ni duplicar nuevas pistas de audio (límite ${SIMPLE_MODE_MAX_AUDIO_TRACKS}). Cambia a Creadores o Profesional para pistas ilimitadas.`
          : `El modo Principiante admite máximo ${SIMPLE_MODE_MAX_AUDIO_TRACKS} pistas de audio. Cambia a Creadores o Profesional para pistas ilimitadas.`;
      return {
        allowed,
        current,
        max: SIMPLE_MODE_MAX_AUDIO_TRACKS,
        reason,
      };
    }
  }

  return { allowed: true, current, max: null };
}

/**
 * Transitions the project work mode non-destructively.
 * Switching from Creadores/Profesional to Principiante NEVER deletes existing tracks or clips;
 * it only blocks creating/duplicating new video/audio tracks while over the 6-track quota.
 */
export function setProjectWorkMode(
  project: NarrativeProject,
  nextMode: WorkMode
): WorkModeTransitionResult {
  const previousMode: WorkMode = project.workMode ?? 'creator';
  const videoCount = project.tracks.filter((t) => t.type === 'video').length;
  const audioCount = project.tracks.filter((t) => t.type === 'audio').length;

  const excessVideo =
    nextMode === 'simple' ? Math.max(0, videoCount - SIMPLE_MODE_MAX_VIDEO_TRACKS) : 0;
  const excessAudio =
    nextMode === 'simple' ? Math.max(0, audioCount - SIMPLE_MODE_MAX_AUDIO_TRACKS) : 0;

  let warning: string | undefined;
  if (excessVideo > 0 || excessAudio > 0) {
    const parts: string[] = [];
    if (excessVideo > 0) parts.push(`${videoCount} de vídeo (límite 6)`);
    if (excessAudio > 0) parts.push(`${audioCount} de audio (límite 6)`);
    warning = `Modo Principiante activado sin borrar ninguna pista existente (${parts.join(' y ')}). Se bloquea únicamente la creación o duplicación de nuevas pistas de vídeo/audio hasta bajar del límite o volver a Creadores/Profesional.`;
  }

  return {
    project: {
      ...project,
      workMode: nextMode,
      updatedAt: new Date().toISOString(),
    },
    previousMode,
    nextMode,
    preservedExcessTracks: {
      video: excessVideo,
      audio: excessAudio,
    },
    ...(warning ? { warning } : {}),
  };
}

export function computeHardwareLoadWarning(project: NarrativeProject): string | null {
  const videoCount = project.tracks.filter((t) => t.type === 'video' && !t.hidden).length;
  const audioCount = project.tracks.filter((t) => t.type === 'audio' && !t.muted).length;
  const adjCount = project.clips.filter(
    (c) => c.kind === 'adjustment' && c.adjustment?.enabled !== false
  ).length;
  const nodeCount = project.nodeGraph?.enabled ? project.nodeGraph.nodes.length : 0;

  if (videoCount > 8 || adjCount > 5 || audioCount > 12 || nodeCount > 18) {
    return `Proyecto complejo (${videoCount} vídeo, ${audioCount} audio, ${adjCount} capas de ajuste): activa Proxies o Vista 50%/25% para mantener fluidez en equipos de 4 GB de RAM.`;
  }
  return null;
}

export function addTrackToProject(
  project: NarrativeProject,
  type: TrackType,
  customName?: string,
  options?: { colorTag?: string; heightPx?: number; groupId?: string; groupName?: string }
): { project: NarrativeProject; track: TimelineTrack } {
  const quota = getTrackModeQuota(project, type);
  if (!quota.allowed) {
    throw new Error(quota.reason ?? 'Límite de pistas alcanzado en el modo actual.');
  }

  const countOfType = project.tracks.filter((t) => t.type === type).length + 1;
  const labelMap: Record<TrackType, string> = {
    video: 'Video',
    audio: 'Audio',
    text: 'Texto',
    adjustment: 'Ajuste',
    markers: 'Marcadores',
  };
  const defaultColorMap: Record<TrackType, string> = {
    video: '#3B82F6',
    audio: '#10B981',
    text: '#8B5CF6',
    adjustment: '#F59E0B',
    markers: '#EC4899',
  };

  const ordered = [...project.tracks].sort((a, b) => a.order - b.order);
  const track: TimelineTrack = {
    id: createId('trk'),
    name: customName?.trim() || `${labelMap[type]} ${countOfType}`,
    type,
    order: ordered.length,
    locked: false,
    hidden: false,
    muted: false,
    solo: false,
    volume: 1,
    colorTag: options?.colorTag ?? defaultColorMap[type],
    heightPx:
      options?.heightPx !== undefined ? clampTrackHeightPx(options.heightPx) : 56,
    ...(options?.groupId ? { groupId: options.groupId } : {}),
    ...(options?.groupName ? { groupName: options.groupName } : {}),
  };
  return {
    track,
    project: {
      ...project,
      updatedAt: new Date().toISOString(),
      tracks: [...ordered, track].map((t, idx) => ({ ...t, order: idx })),
    },
  };
}

export function duplicateTrackInProject(
  project: NarrativeProject,
  trackId: string,
  includeClips = true
): { project: NarrativeProject; track: TimelineTrack } {
  const sourceTrack = project.tracks.find((t) => t.id === trackId);
  if (!sourceTrack) {
    throw new Error(`La pista ${trackId} no existe.`);
  }
  const quota = getTrackModeQuota(project, sourceTrack.type);
  if (!quota.allowed) {
    throw new Error(quota.reason ?? 'Límite de pistas alcanzado en el modo actual.');
  }

  const newTrackId = createId('trk');
  const ordered = [...project.tracks].sort((a, b) => a.order - b.order);
  const srcIndex = ordered.findIndex((t) => t.id === trackId);
  const clonedTrack: TimelineTrack = {
    ...sourceTrack,
    id: newTrackId,
    name: `${sourceTrack.name} (Copia)`,
    solo: false,
  };

  const nextTracks = [...ordered];
  nextTracks.splice(srcIndex + 1, 0, clonedTrack);
  const reindexed = nextTracks.map((t, idx) => ({ ...t, order: idx }));

  const clonedClips: TimelineClip[] = includeClips
    ? project.clips
        .filter((c) => c.trackId === trackId)
        .map((c) => ({
          ...structuredClone(c),
          id: createId('clip'),
          trackId: newTrackId,
        }))
    : [];

  return {
    track: reindexed[srcIndex + 1],
    project: {
      ...project,
      updatedAt: new Date().toISOString(),
      tracks: reindexed,
      clips: [...project.clips, ...clonedClips],
    },
  };
}

export function reorderTrackInProject(
  project: NarrativeProject,
  trackId: string,
  targetOrder: number
): NarrativeProject {
  const ordered = [...project.tracks].sort((a, b) => a.order - b.order);
  const fromIdx = ordered.findIndex((t) => t.id === trackId);
  if (fromIdx === -1) return project;
  const clampedTarget = Math.max(0, Math.min(ordered.length - 1, Math.round(targetOrder)));
  if (fromIdx === clampedTarget) return project;

  const [moved] = ordered.splice(fromIdx, 1);
  ordered.splice(clampedTarget, 0, moved);
  return {
    ...project,
    updatedAt: new Date().toISOString(),
    tracks: ordered.map((t, idx) => ({ ...t, order: idx })),
  };
}

export function moveTrackByStep(
  project: NarrativeProject,
  trackId: string,
  delta: -1 | 1
): NarrativeProject {
  const ordered = [...project.tracks].sort((a, b) => a.order - b.order);
  const idx = ordered.findIndex((t) => t.id === trackId);
  if (idx === -1) return project;
  return reorderTrackInProject(project, trackId, idx + delta);
}

export function toggleTrackGroupCollapsed(
  project: NarrativeProject,
  groupId: string
): NarrativeProject {
  const hasGroup = project.tracks.some((t) => t.groupId === groupId);
  if (!hasGroup) return project;
  const anyCollapsed = project.tracks.some((t) => t.groupId === groupId && t.groupCollapsed);
  return {
    ...project,
    updatedAt: new Date().toISOString(),
    tracks: project.tracks.map((t) =>
      t.groupId === groupId ? { ...t, groupCollapsed: !anyCollapsed } : t
    ),
  };
}

export function updateTrackInProject(
  project: NarrativeProject,
  trackId: string,
  patch: Partial<Omit<TimelineTrack, 'id' | 'type'>>
): NarrativeProject {
  return {
    ...project,
    updatedAt: new Date().toISOString(),
    tracks: project.tracks.map((t) => {
      if (t.id !== trackId) return t;
      const sanitized: Partial<Omit<TimelineTrack, 'id' | 'type'>> = { ...patch };
      if (sanitized.name !== undefined) {
        const trimmed = sanitized.name.trim();
        sanitized.name = trimmed.length > 0 ? trimmed.slice(0, 120) : t.name;
      }
      if (sanitized.heightPx !== undefined) {
        sanitized.heightPx = clampTrackHeightPx(sanitized.heightPx);
      }
      if (sanitized.volume !== undefined && Number.isFinite(sanitized.volume)) {
        sanitized.volume = Math.max(0, Math.min(2, sanitized.volume));
      }
      return { ...t, ...sanitized };
    }),
  };
}

export function removeTrackFromProject(
  project: NarrativeProject,
  trackId: string
): NarrativeProject {
  const remaining = project.tracks
    .filter((t) => t.id !== trackId)
    .sort((a, b) => a.order - b.order)
    .map((t, idx) => ({ ...t, order: idx }));

  return {
    ...project,
    updatedAt: new Date().toISOString(),
    tracks: remaining,
    clips: project.clips
      .filter((c) => c.trackId !== trackId)
      .map((c) =>
        c.adjustment
          ? {
              ...c,
              adjustment: {
                ...c.adjustment,
                targetTrackIds: c.adjustment.targetTrackIds.filter((id) => id !== trackId),
              },
            }
          : c
      ),
  };
}

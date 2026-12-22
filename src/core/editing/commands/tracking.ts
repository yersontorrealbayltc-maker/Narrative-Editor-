import type {
  KeyframeEasing,
  LayerMaskConfig,
  MaskBezierPoint,
  MaskKeyframe,
  MotionTrack,
  MotionTrackKeyframe,
  NarrativeProject,
  TrackParentingLink,
} from '../../types';
import { clamp } from '../evaluation';
import { cloneMaskBezierPoints } from '../maskEngine';
import { buildMotionTrackQualityReport, repairTrackDegradedSegments } from '../../tracking/tracker2d';
import { createId, defaultLayerMask, roundTime } from './defaults';

export function defaultTrackParentingLink(
  trackId: string,
  applyPerspective = false
): TrackParentingLink {
  return {
    trackId,
    enabled: true,
    applyPosition: true,
    applyScale: true,
    applyRotation: true,
    applyPerspective,
    offsetX: 0,
    offsetY: 0,
    offsetRotationDeg: 0,
    scaleMultiplier: 1,
  };
}

export function getProjectMotionTracks(project: NarrativeProject): MotionTrack[] {
  return Array.isArray(project.motionTracks) ? project.motionTracks : [];
}

export function upsertMotionTrackInProject(
  project: NarrativeProject,
  track: MotionTrack
): NarrativeProject {
  const existing = getProjectMotionTracks(project);
  const idx = existing.findIndex((t) => t.id === track.id);
  const nextTracks =
    idx >= 0
      ? existing.map((t, i) => (i === idx ? track : t))
      : [...existing, track];
  return {
    ...project,
    motionTracks: nextTracks,
    updatedAt: new Date().toISOString(),
  };
}

export function deleteMotionTrackFromProject(
  project: NarrativeProject,
  trackId: string
): NarrativeProject {
  const existing = getProjectMotionTracks(project);
  const nextTracks = existing.filter((t) => t.id !== trackId);
  // Clean up any dangling trackLink references on clips, masks, and power windows
  const nextClips = project.clips.map((clip) => {
    let changed = false;
    let nextClip = clip;
    if (clip.transformTrackLink?.trackId === trackId) {
      changed = true;
      nextClip = { ...nextClip, transformTrackLink: undefined };
    }
    if (clip.mask?.trackLink?.trackId === trackId) {
      changed = true;
      nextClip = { ...nextClip, mask: { ...clip.mask, trackLink: undefined } };
    }
    if (clip.adjustment?.mask?.trackLink?.trackId === trackId) {
      changed = true;
      nextClip = {
        ...nextClip,
        adjustment: {
          ...clip.adjustment,
          mask: { ...clip.adjustment.mask, trackLink: undefined },
        },
      };
    }
    if (clip.colorCorrection?.proGrading?.powerWindow?.trackLink?.trackId === trackId) {
      changed = true;
      nextClip = {
        ...nextClip,
        colorCorrection: {
          ...clip.colorCorrection,
          proGrading: {
            ...clip.colorCorrection.proGrading,
            powerWindow: {
              ...clip.colorCorrection.proGrading.powerWindow,
              trackLink: undefined,
            },
          },
        },
      };
    }
    return changed ? nextClip : clip;
  });

  return {
    ...project,
    motionTracks: nextTracks,
    clips: nextClips,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Adds or updates a manual ground-truth anchor keyframe at `timeSec` for a MotionTrack,
 * immediately recomputing its quality diagnostics.
 */
export function upsertMotionTrackAnchorInProject(
  project: NarrativeProject,
  trackId: string,
  anchor: Omit<MotionTrackKeyframe, 'confidence' | 'reprojectionErrorPx' | 'status' | 'isManualAnchor'> & {
    timeSec: number;
  }
): NarrativeProject {
  const tracks = getProjectMotionTracks(project);
  const target = tracks.find((t) => t.id === trackId);
  if (!target) return project;

  const tRounded = roundTime(Math.max(0, anchor.timeSec));
  const kf: MotionTrackKeyframe = {
    ...anchor,
    timeSec: tRounded,
    x: clamp(anchor.x, 0, 1),
    y: clamp(anchor.y, 0, 1),
    scale: clamp(anchor.scale, 0.1, 10),
    rotationDeg: clamp(anchor.rotationDeg, -3600, 3600),
    confidence: 1,
    reprojectionErrorPx: 0,
    inlierRatio: target.mode === 'planar' ? 1 : anchor.inlierRatio,
    isManualAnchor: true,
    status: 'ok',
    failureReason: 'none',
  };

  const filtered = target.keyframes.filter((k) => Math.abs(k.timeSec - tRounded) > 0.015);
  const nextKfs = [...filtered, kf].sort((a, b) => a.timeSec - b.timeSec);
  const updatedTrack: MotionTrack = {
    ...target,
    keyframes: nextKfs,
    quality: buildMotionTrackQualityReport(nextKfs),
  };

  return upsertMotionTrackInProject(project, updatedTrack);
}

/**
 * Repairs degraded/lost segments of a MotionTrack by interpolating smoothly between
 * healthy/manual anchor keyframes while preserving verified 'ok' keyframes.
 */
export function repairMotionTrackSegmentInProject(
  project: NarrativeProject,
  trackId: string
): NarrativeProject {
  const tracks = getProjectMotionTracks(project);
  const target = tracks.find((t) => t.id === trackId);
  if (!target) return project;
  const repaired = repairTrackDegradedSegments(target);
  return upsertMotionTrackInProject(project, repaired);
}

/**
 * Upserts a clip-level animated mask keyframe (`clip.mask.keyframes`) at clip-local `timeSec`.
 */
export function upsertClipMaskKeyframeInProject(
  project: NarrativeProject,
  clipId: string,
  localTimeSec: number,
  easing: KeyframeEasing = 'ease-in-out',
  overridePoints?: MaskBezierPoint[]
): NarrativeProject {
  return {
    ...project,
    clips: project.clips.map((clip) => {
      if (clip.id !== clipId) return clip;
      const baseMask: LayerMaskConfig = clip.mask ?? {
        ...defaultLayerMask(),
        enabled: true,
        shape: 'bezier',
      };
      const t = roundTime(clamp(localTimeSec, 0, clip.durationSec));
      const existingKfs = baseMask.keyframes ?? [];
      const existingIdx = existingKfs.findIndex((k) => Math.abs(k.timeSec - t) < 0.02);
      const nextKf: MaskKeyframe = {
        id: existingIdx >= 0 ? existingKfs[existingIdx].id : createId('cmkf'),
        timeSec: t,
        x: baseMask.x,
        y: baseMask.y,
        width: baseMask.width,
        height: baseMask.height,
        ...(typeof baseMask.rotationDeg === 'number' ? { rotationDeg: baseMask.rotationDeg } : {}),
        feather: baseMask.feather,
        ...(baseMask.shape === 'bezier'
          ? { points: cloneMaskBezierPoints(overridePoints ?? baseMask.points) }
          : {}),
        easing,
      };
      const nextKfs =
        existingIdx >= 0
          ? existingKfs.map((k, i) => (i === existingIdx ? nextKf : k))
          : [...existingKfs, nextKf].sort((a, b) => a.timeSec - b.timeSec);
      return {
        ...clip,
        mask: {
          ...baseMask,
          keyframes: nextKfs,
        },
      };
    }),
    updatedAt: new Date().toISOString(),
  };
}

export function removeClipMaskKeyframeInProject(
  project: NarrativeProject,
  clipId: string,
  keyframeId: string
): NarrativeProject {
  return {
    ...project,
    clips: project.clips.map((clip) => {
      if (clip.id !== clipId || !clip.mask?.keyframes) return clip;
      return {
        ...clip,
        mask: {
          ...clip.mask,
          keyframes: clip.mask.keyframes.filter((k) => k.id !== keyframeId),
        },
      };
    }),
    updatedAt: new Date().toISOString(),
  };
}

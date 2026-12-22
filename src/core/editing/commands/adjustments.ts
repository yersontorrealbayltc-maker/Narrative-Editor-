import type {
  EffectInstance,
  KeyframeEasing,
  LayerMaskConfig,
  MaskKeyframe,
  NarrativeProject,
  SavedAdjustmentPreset,
  TimelineClip,
  TimelineTrack,
} from '../../types';
import { clamp } from '../evaluation';
import { cloneMaskBezierPoints } from '../maskEngine';
import {
  ADJUSTMENT_PRESETS,
  createId,
  defaultAdjustmentLayerConfig,
  defaultColorCorrection,
  defaultLayerMask,
  defaultTransform,
  MIN_CLIP_DURATION_SEC,
  roundTime,
} from './defaults';

function cloneEffectsWithFreshIds(effects: EffectInstance[]): EffectInstance[] {
  return effects.map((eff) => ({
    id: createId('eff'),
    type: eff.type,
    enabled: eff.enabled,
    params: { ...eff.params },
  }));
}

function cloneMaskConfig(mask?: LayerMaskConfig): LayerMaskConfig | undefined {
  if (!mask) return undefined;
  return {
    ...mask,
    ...(mask.points ? { points: cloneMaskBezierPoints(mask.points) } : {}),
    ...(mask.keyframes
      ? {
          keyframes: mask.keyframes.map((kf) => ({
            ...kf,
            id: createId('mkf'),
            ...(kf.points ? { points: cloneMaskBezierPoints(kf.points) } : {}),
          })),
        }
      : {}),
  };
}

/**
 * Saves an adjustment clip's full look (color, blendMode, opacity, mask, effects[])
 * as a reusable project preset persisted inside the .narrative file.
 */
export function saveAdjustmentPresetInProject(
  project: NarrativeProject,
  clipId: string,
  presetName: string,
  description?: string
): { project: NarrativeProject; preset: SavedAdjustmentPreset } {
  const clip = project.clips.find((c) => c.id === clipId && c.kind === 'adjustment');
  if (!clip || !clip.adjustment) {
    throw new Error('Selecciona una capa de ajuste válida para guardar el preset.');
  }
  const cleanName = presetName.trim().slice(0, 100);
  if (!cleanName) {
    throw new Error('El nombre del preset de capa de ajuste no puede estar vacío.');
  }

  const preset: SavedAdjustmentPreset = {
    id: createId('adjpreset'),
    name: cleanName,
    description: description?.trim() ? description.trim().slice(0, 200) : undefined,
    createdAt: new Date().toISOString(),
    blendMode: clip.adjustment.blendMode,
    opacity: clamp(clip.transform.opacity, 0, 1),
    colorCorrection: {
      ...defaultColorCorrection(),
      ...(clip.colorCorrection ?? {}),
      ...(clip.colorCorrection?.lut3d ? { lut3d: { ...clip.colorCorrection.lut3d } } : {}),
    },
    mask: cloneMaskConfig(clip.adjustment.mask),
    effects: cloneEffectsWithFreshIds(clip.effects),
  };

  const existing = project.customAdjustmentPresets ?? [];
  return {
    preset,
    project: {
      ...project,
      updatedAt: new Date().toISOString(),
      customAdjustmentPresets: [...existing, preset],
    },
  };
}

export function deleteAdjustmentPresetFromProject(
  project: NarrativeProject,
  presetId: string
): NarrativeProject {
  const existing = project.customAdjustmentPresets ?? [];
  return {
    ...project,
    updatedAt: new Date().toISOString(),
    customAdjustmentPresets: existing.filter((p) => p.id !== presetId),
  };
}

export function applySavedAdjustmentPresetToClip(
  project: NarrativeProject,
  clipId: string,
  presetId: string
): NarrativeProject {
  const preset = (project.customAdjustmentPresets ?? []).find((p) => p.id === presetId);
  if (!preset) {
    throw new Error('El preset de capa de ajuste seleccionado no existe.');
  }
  const target = project.clips.find((c) => c.id === clipId && c.kind === 'adjustment');
  if (!target) {
    throw new Error('Clip de capa de ajuste no encontrado.');
  }

  return {
    ...project,
    updatedAt: new Date().toISOString(),
    clips: project.clips.map((c) => {
      if (c.id !== clipId) return c;
      const baseAdj = c.adjustment ?? defaultAdjustmentLayerConfig();
      return {
        ...c,
        transform: {
          ...c.transform,
          opacity: clamp(preset.opacity, 0, 1),
        },
        colorCorrection: {
          ...defaultColorCorrection(),
          ...preset.colorCorrection,
          ...(preset.colorCorrection.lut3d ? { lut3d: { ...preset.colorCorrection.lut3d } } : {}),
        },
        adjustment: {
          ...baseAdj,
          blendMode: preset.blendMode,
          presetName: preset.name,
          mask: cloneMaskConfig(preset.mask) ?? baseAdj.mask,
        },
        effects: cloneEffectsWithFreshIds(preset.effects),
      };
    }),
  };
}

/**
 * Assigns (or clears) a group on one or more adjustment layer clips so they can be
 * organized and toggled on/off together.
 */
export function setAdjustmentLayerGroupInProject(
  project: NarrativeProject,
  clipIds: string[],
  groupName: string
): { project: NarrativeProject; groupId?: string } {
  const idSet = new Set(clipIds);
  const cleanName = groupName.trim().slice(0, 100);

  if (!cleanName) {
    return {
      groupId: undefined,
      project: {
        ...project,
        updatedAt: new Date().toISOString(),
        clips: project.clips.map((c) => {
          if (!idSet.has(c.id) || c.kind !== 'adjustment' || !c.adjustment) return c;
          const nextAdj = { ...c.adjustment };
          delete nextAdj.groupId;
          delete nextAdj.groupName;
          return { ...c, adjustment: nextAdj };
        }),
      },
    };
  }

  // Reuse existing groupId when a group with the exact same name already exists
  const existingGroupClip = project.clips.find(
    (c) =>
      c.kind === 'adjustment' &&
      c.adjustment?.groupName?.toLowerCase() === cleanName.toLowerCase() &&
      c.adjustment.groupId
  );
  const groupId = existingGroupClip?.adjustment?.groupId ?? createId('adjgrp');

  return {
    groupId,
    project: {
      ...project,
      updatedAt: new Date().toISOString(),
      clips: project.clips.map((c) => {
        if (!idSet.has(c.id) || c.kind !== 'adjustment' || !c.adjustment) return c;
        return {
          ...c,
          adjustment: {
            ...c.adjustment,
            groupId,
            groupName: cleanName,
          },
        };
      }),
    },
  };
}

/**
 * Enables or disables every adjustment layer clip belonging to `groupId`.
 */
export function setAdjustmentGroupEnabledInProject(
  project: NarrativeProject,
  groupId: string,
  enabled: boolean
): NarrativeProject {
  return {
    ...project,
    updatedAt: new Date().toISOString(),
    clips: project.clips.map((c) => {
      if (c.kind !== 'adjustment' || !c.adjustment || c.adjustment.groupId !== groupId) {
        return c;
      }
      return {
        ...c,
        adjustment: {
          ...c.adjustment,
          enabled,
        },
      };
    }),
  };
}

/**
 * Inserts or updates a MaskKeyframe at `timeSec` (clip-local time) capturing
 * the adjustment layer's current mask geometry (and Bézier vertices when active).
 */
export function upsertAdjustmentMaskKeyframeInProject(
  project: NarrativeProject,
  clipId: string,
  timeSec: number,
  easing: KeyframeEasing = 'linear'
): NarrativeProject {
  return {
    ...project,
    updatedAt: new Date().toISOString(),
    clips: project.clips.map((c) => {
      if (c.id !== clipId || c.kind !== 'adjustment' || !c.adjustment) return c;
      const mask = c.adjustment.mask ?? defaultLayerMask();
      const clampedT = roundTime(clamp(timeSec, 0, c.durationSec));
      const existingKfs = mask.keyframes ? [...mask.keyframes] : [];
      const existingIdx = existingKfs.findIndex((k) => Math.abs(k.timeSec - clampedT) < 0.02);

      const snapshot: MaskKeyframe = {
        id: existingIdx >= 0 ? existingKfs[existingIdx].id : createId('mkf'),
        timeSec: clampedT,
        x: clamp(mask.x, 0, 1),
        y: clamp(mask.y, 0, 1),
        width: clamp(mask.width, 0.05, 1),
        height: clamp(mask.height, 0.05, 1),
        feather: clamp(mask.feather, 0, 0.4),
        ...(mask.shape === 'bezier' ? { points: cloneMaskBezierPoints(mask.points) } : {}),
        easing,
      };

      if (existingIdx >= 0) {
        existingKfs[existingIdx] = snapshot;
      } else {
        existingKfs.push(snapshot);
      }
      existingKfs.sort((a, b) => a.timeSec - b.timeSec);

      return {
        ...c,
        adjustment: {
          ...c.adjustment,
          mask: {
            ...mask,
            enabled: true,
            keyframes: existingKfs,
          },
        },
      };
    }),
  };
}

export function removeAdjustmentMaskKeyframeInProject(
  project: NarrativeProject,
  clipId: string,
  keyframeId: string
): NarrativeProject {
  return {
    ...project,
    updatedAt: new Date().toISOString(),
    clips: project.clips.map((c) => {
      if (c.id !== clipId || c.kind !== 'adjustment' || !c.adjustment?.mask) return c;
      const nextKfs = (c.adjustment.mask.keyframes ?? []).filter((k) => k.id !== keyframeId);
      return {
        ...c,
        adjustment: {
          ...c.adjustment,
          mask: {
            ...c.adjustment.mask,
            keyframes: nextKfs.length > 0 ? nextKfs : undefined,
          },
        },
      };
    }),
  };
}

/**
 * Non-destructively applies a single adjustment layer across multiple selected visual clips
 * without modifying any of the original clips. Automatically places the adjustment layer
 * above the highest selected track and targets only the tracks containing those clips.
 */
export function applyAdjustmentLayerToClips(
  project: NarrativeProject,
  clipIds: string[],
  options?: {
    name?: string;
    presetId?: string;
    savedPresetId?: string;
    influenceMode?: 'selected' | 'all_below';
  }
): { project: NarrativeProject; clip: TimelineClip; track: TimelineTrack } {
  const idSet = new Set(clipIds);
  const selectedClips = project.clips.filter(
    (c) => idSet.has(c.id) && (c.kind === 'video' || c.kind === 'image' || c.kind === 'text')
  );
  if (selectedClips.length === 0) {
    throw new Error('Selecciona al menos un clip visual (video, imagen o texto) para aplicar la capa de ajuste.');
  }

  const trackMap = new Map(project.tracks.map((t) => [t.id, t]));
  const targetTrackIds = Array.from(new Set(selectedClips.map((c) => c.trackId)));
  const maxTargetOrder = Math.max(
    ...targetTrackIds.map((tid) => trackMap.get(tid)?.order ?? 0)
  );

  const minStart = roundTime(Math.min(...selectedClips.map((c) => c.startSec)));
  const maxEnd = roundTime(
    Math.max(...selectedClips.map((c) => c.startSec + c.durationSec))
  );
  const spanDuration = Math.max(MIN_CLIP_DURATION_SEC, roundTime(maxEnd - minStart));

  // Find an adjustment track strictly above all target tracks, or create one above them
  let tracks = [...project.tracks];
  let adjTrack = tracks
    .filter((t) => t.type === 'adjustment' && !t.locked && t.order > maxTargetOrder)
    .sort((a, b) => a.order - b.order)[0];

  if (!adjTrack) {
    const existingAdjCount = tracks.filter((t) => t.type === 'adjustment').length;
    const maxOrder = tracks.reduce((acc, t) => Math.max(acc, t.order), 0);
    adjTrack = {
      id: createId('track'),
      name: `Ajustes ${existingAdjCount + 1}`,
      type: 'adjustment',
      order: Math.max(maxOrder + 1, maxTargetOrder + 1),
      locked: false,
      hidden: false,
      muted: false,
      volume: 1,
    };
    tracks = [...tracks, adjTrack];
  }

  const savedPreset = options?.savedPresetId
    ? (project.customAdjustmentPresets ?? []).find((p) => p.id === options.savedPresetId)
    : undefined;
  const builtinPreset =
    !savedPreset && options?.presetId
      ? ADJUSTMENT_PRESETS.find((p) => p.id === options.presetId)
      : undefined;

  const colorCorrection = savedPreset
    ? { ...defaultColorCorrection(), ...savedPreset.colorCorrection }
    : builtinPreset
      ? { ...defaultColorCorrection(), ...builtinPreset.colorCorrection }
      : defaultColorCorrection();

  const blendMode = savedPreset?.blendMode ?? builtinPreset?.adjustment.blendMode ?? 'over';
  const opacity = savedPreset?.opacity ?? 1;
  const presetLabel = savedPreset?.name ?? builtinPreset?.name;
  const clipName =
    options?.name?.trim() ||
    (presetLabel ? `Ajuste · ${presetLabel}` : `Capa de Ajuste (${selectedClips.length} clips)`);

  const influenceMode = options?.influenceMode ?? 'selected';
  const newClip: TimelineClip = {
    id: createId('clip'),
    trackId: adjTrack.id,
    kind: 'adjustment',
    name: clipName,
    startSec: minStart,
    durationSec: spanDuration,
    sourceInSec: 0,
    sourceOutSec: spanDuration,
    volume: 1,
    muted: false,
    speed: 1,
    transform: {
      ...defaultTransform(),
      opacity: clamp(opacity, 0, 1),
    },
    colorCorrection,
    adjustment: {
      ...defaultAdjustmentLayerConfig(),
      ...(builtinPreset ? builtinPreset.adjustment : {}),
      enabled: true,
      blendMode,
      influenceMode,
      targetTrackIds: influenceMode === 'selected' ? targetTrackIds : [],
      presetName: presetLabel,
      mask: cloneMaskConfig(savedPreset?.mask) ?? defaultLayerMask(),
    },
    effects: savedPreset ? cloneEffectsWithFreshIds(savedPreset.effects) : [],
    keyframes: [],
  };

  return {
    clip: newClip,
    track: adjTrack,
    project: {
      ...project,
      updatedAt: new Date().toISOString(),
      tracks,
      clips: [...project.clips, newClip],
    },
  };
}

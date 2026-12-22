/**
 * Public facade for the modularized non-destructive editing command core.
 * Preserves 100% backwards-compatible imports across client, server, and tests.
 */
export {
  ADJUSTMENT_PRESETS,
  cloneProColorGrading,
  createEmptyProject,
  createId,
  defaultAdjustmentLayerConfig,
  defaultAudioProcessing,
  defaultColorCorrection,
  defaultLayerMask,
  defaultProColorGrading,
  defaultScene3DState,
  defaultTextStyle,
  defaultTransform,
  findAvailableStartOnTrack,
  getProjectTotalDuration,
  MIN_CLIP_DURATION_SEC,
  resolutionForAspectRatio,
  roundTime,
  SIMPLE_MODE_MAX_AUDIO_TRACKS,
  SIMPLE_MODE_MAX_VIDEO_TRACKS,
  snapTime,
  type AdjustmentPresetDefinition,
} from './commands/defaults';

export {
  addTrackToProject,
  computeHardwareLoadWarning,
  duplicateTrackInProject,
  getTrackModeQuota,
  MAX_TRACK_HEIGHT_PX,
  MIN_TRACK_HEIGHT_PX,
  moveTrackByStep,
  removeTrackFromProject,
  reorderTrackInProject,
  setProjectWorkMode,
  toggleTrackGroupCollapsed,
  updateTrackInProject,
  type WorkModeTransitionResult,
} from './commands/tracks';

export {
  addAdjustmentClipToProject,
  addClipFromAssetToProject,
  addMarkerToProject,
  addTextClipToProject,
  applyCrossfadeToPreviousClip,
  applySilenceCutsToProject,
  deleteClipFromProject,
  duplicateClipInProject,
  moveClipInProject,
  removeMarkerFromProject,
  setClipSpeedInProject,
  splitClipInProject,
  trimClipInProject,
  updateClipInProject,
  updateProjectSettings,
} from './commands/clips';

export {
  addEffectToClip,
  applyEffectRecipeToClip,
  convertAdjustmentClipToNodeGraph,
  convertClipEffectsToNodeGraph,
  removeClipEffect,
  removeClipKeyframe,
  reorderClipEffect,
  updateClipEffect,
  upsertClipKeyframe,
} from './commands/effectsAndKeyframes';

export {
  applyAdjustmentLayerToClips,
  applySavedAdjustmentPresetToClip,
  deleteAdjustmentPresetFromProject,
  removeAdjustmentMaskKeyframeInProject,
  saveAdjustmentPresetInProject,
  setAdjustmentGroupEnabledInProject,
  setAdjustmentLayerGroupInProject,
  upsertAdjustmentMaskKeyframeInProject,
} from './commands/adjustments';

export {
  addAudioBusToProject,
  assignTrackAudioBus,
  createDefaultAudioBuses,
  ensureAudioBusesInProject,
  getProjectAudioBuses,
  LOUDNESS_TARGET_PRESETS,
  removeAudioBusFromProject,
  updateAudioBusInProject,
  type LoudnessTargetPreset,
} from './commands/audioBuses';

export {
  defaultTrackParentingLink,
  deleteMotionTrackFromProject,
  getProjectMotionTracks,
  removeClipMaskKeyframeInProject,
  repairMotionTrackSegmentInProject,
  upsertClipMaskKeyframeInProject,
  upsertMotionTrackAnchorInProject,
  upsertMotionTrackInProject,
} from './commands/tracking';

export {
  addShapeClipToProject,
  createShapeItem,
  defaultShapeLayerConfig,
  defaultShapeTransform,
  updateShapeLayerInProject,
  upsertBezierKeyframeInProject,
} from './commands/mograph';

export { HistoryManager, type HistoryEntry } from './commands/history';

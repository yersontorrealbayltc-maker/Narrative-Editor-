import { evaluateClipTransformAtTime } from '../compositor/nodeGraph';
import {
  getOperator,
  getOperatorCompatibilityWarning,
  isOperatorFullySupported,
} from '../operators';
import type {
  AudioBusConfig,
  AudioProcessingConfig,
  ClipTransform,
  Keyframe,
  KineticTextPreset,
  Lut3DConfig,
  NarrativeProject,
  ParametricEqBand,
  ProColorGradingConfig,
  TextStyle,
  TimelineClip,
  TimelineTrack,
} from '../types';

export const CLIP_SPEED_MIN = 0.25;
export const CLIP_SPEED_MAX = 4.0;
export const CLIP_VOLUME_MIN = 0;
export const CLIP_VOLUME_MAX = 2.0;

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export function clampClipSpeed(speed: number): number {
  if (!Number.isFinite(speed) || speed <= 0) return 1;
  return clamp(Math.round(speed * 100) / 100, CLIP_SPEED_MIN, CLIP_SPEED_MAX);
}

export function clampClipVolume(volume: number): number {
  if (!Number.isFinite(volume)) return 1;
  return clamp(Math.round(volume * 1000) / 1000, CLIP_VOLUME_MIN, CLIP_VOLUME_MAX);
}

/**
 * Computes how much source time (in seconds) a clip consumes for a given
 * timeline duration and speed, falling back cleanly when sourceOutSec is missing.
 */
export function computeSourceSpanSec(clip: TimelineClip): number {
  const speed = clampClipSpeed(clip.speed);
  const explicitSpan = clip.sourceOutSec - clip.sourceInSec;
  if (Number.isFinite(explicitSpan) && explicitSpan > 0.01) {
    return Math.round(explicitSpan * 1000) / 1000;
  }
  return Math.round(Math.max(0.05, clip.durationSec * speed) * 1000) / 1000;
}

export function computeTimelineDurationSec(
  sourceInSec: number,
  sourceOutSec: number,
  speed: number
): number {
  const safeSpeed = clampClipSpeed(speed);
  const span = Math.max(0.05, sourceOutSec - sourceInSec);
  return Math.max(0.1, Math.round((span / safeSpeed) * 1000) / 1000);
}

/**
 * Maps a timeline offset relative to clip.startSec into the source media timestamp.
 */
export function computeSourceTimeAtLocalSec(
  clip: TimelineClip,
  localTimeSec: number
): number {
  const speed = clampClipSpeed(clip.speed);
  const clampedLocal = clamp(localTimeSec, 0, Math.max(0, clip.durationSec));
  const maxSource =
    clip.sourceOutSec > clip.sourceInSec
      ? clip.sourceOutSec
      : clip.sourceInSec + clip.durationSec * speed;
  return clamp(
    clip.sourceInSec + clampedLocal * speed,
    clip.sourceInSec,
    maxSource
  );
}

export function getTracksInRenderOrder(tracks: TimelineTrack[]): TimelineTrack[] {
  return [...tracks].sort((a, b) => {
    if (a.order !== b.order) return a.order - b.order;
    return a.id.localeCompare(b.id);
  });
}

export function getClipsInRenderOrder(
  project: NarrativeProject
): Array<{ clip: TimelineClip; track: TimelineTrack }> {
  const sortedTracks = getTracksInRenderOrder(project.tracks);
  const result: Array<{ clip: TimelineClip; track: TimelineTrack }> = [];
  for (const track of sortedTracks) {
    const clipsOnTrack = project.clips
      .filter((c) => c.trackId === track.id)
      .sort((a, b) => {
        if (a.startSec !== b.startSec) return a.startSec - b.startSec;
        return a.id.localeCompare(b.id);
      });
    for (const clip of clipsOnTrack) {
      result.push({ clip, track });
    }
  }
  return result;
}

export function getActiveClipsAtTime(
  project: NarrativeProject,
  playheadSec: number
): Array<{ clip: TimelineClip; track: TimelineTrack; localTimeSec: number }> {
  const ordered = getClipsInRenderOrder(project);
  const active: Array<{ clip: TimelineClip; track: TimelineTrack; localTimeSec: number }> = [];
  for (const { clip, track } of ordered) {
    if (playheadSec >= clip.startSec && playheadSec < clip.startSec + clip.durationSec) {
      active.push({
        clip,
        track,
        localTimeSec: Math.max(0, playheadSec - clip.startSec),
      });
    }
  }
  return active;
}

export interface EvaluatedParityColor {
  brightness: number;
  exposure: number;
  contrast: number;
  saturation: number;
  temperature: number;
  effectiveBrightness: number;
  lift: number;
  gamma: number;
  gain: number;
  blur: number;
  sharpen: number;
  vignette: number;
  glow: number;
  halftone: number;
  lut3d?: Lut3DConfig;
  proGrading?: ProColorGradingConfig;
}

export interface EvaluatedParityText {
  text: string;
  visibleText: string;
  fontFamily: TextStyle['fontFamily'];
  fontSize: number;
  color: string;
  backgroundColor: string;
  backgroundOpacity: number;
  effectiveBoxOpacity: number;
  shadow: boolean;
  longShadow: boolean;
  kineticPreset: KineticTextPreset;
  kineticOffsetYNorm: number;
  kineticAlphaFactor: number;
  x: number;
  y: number;
  align: TextStyle['align'];
}

export interface EvaluatedTransitionState {
  inDurationSec: number;
  outDurationSec: number;
  inType: NonNullable<TimelineClip['transitionIn']>['type'];
  outType: NonNullable<TimelineClip['transitionOut']>['type'];
  audioFadeInSec: number;
  audioFadeOutSec: number;
  opacityFactor: number;
  slideShiftXNorm: number;
  slideShiftYNorm: number;
  /** Clip-local normalized visible rectangle [0..1] for wipe transitions */
  wipeRectNorm: { x: number; y: number; w: number; h: number } | null;
  audioGainFactor: number;
}

export interface ClipParityState {
  transform: ClipTransform;
  speed: number;
  effectiveVolume: number;
  effectivePan: number;
  isAudible: boolean;
  isVisuallyVisible: boolean;
  colorCorrection: EvaluatedParityColor | null;
  textStyle: EvaluatedParityText | null;
  transition: EvaluatedTransitionState;
  unsupportedExportFeatures: string[];
}

export function resolveClipTransitionWindows(clip: TimelineClip): {
  inType: NonNullable<TimelineClip['transitionIn']>['type'];
  outType: NonNullable<TimelineClip['transitionOut']>['type'];
  inDur: number;
  outDur: number;
  audioInDur: number;
  audioOutDur: number;
} {
  const maxTotal = Math.max(0, clip.durationSec - 0.02);
  const rawInType = clip.transitionIn?.type ?? 'none';
  const rawOutType = clip.transitionOut?.type ?? 'none';
  let inDur =
    rawInType !== 'none' ? clamp(clip.transitionIn?.durationSec ?? 0, 0, maxTotal) : 0;
  let outDur =
    rawOutType !== 'none' ? clamp(clip.transitionOut?.durationSec ?? 0, 0, maxTotal) : 0;

  if (inDur + outDur > maxTotal && inDur + outDur > 0) {
    const ratio = maxTotal / (inDur + outDur);
    inDur = Math.round(inDur * ratio * 1000) / 1000;
    outDur = Math.round(outDur * ratio * 1000) / 1000;
  }

  let audioInDur = clamp(clip.audioFadeInSec ?? 0, 0, maxTotal);
  let audioOutDur = clamp(clip.audioFadeOutSec ?? 0, 0, maxTotal);
  if (audioInDur + audioOutDur > maxTotal && audioInDur + audioOutDur > 0) {
    const ratio = maxTotal / (audioInDur + audioOutDur);
    audioInDur = Math.round(audioInDur * ratio * 1000) / 1000;
    audioOutDur = Math.round(audioOutDur * ratio * 1000) / 1000;
  }

  return {
    inType: inDur >= 0.04 ? rawInType : 'none',
    outType: outDur >= 0.04 ? rawOutType : 'none',
    inDur: inDur >= 0.04 ? inDur : 0,
    outDur: outDur >= 0.04 ? outDur : 0,
    audioInDur: audioInDur >= 0.02 ? audioInDur : 0,
    audioOutDur: audioOutDur >= 0.02 ? audioOutDur : 0,
  };
}

export function evaluateClipTransitionAtLocalSec(
  clip: TimelineClip,
  localTimeSec?: number
): EvaluatedTransitionState {
  const win = resolveClipTransitionWindows(clip);
  if (localTimeSec === undefined) {
    return {
      inDurationSec: win.inDur,
      outDurationSec: win.outDur,
      inType: win.inType,
      outType: win.outType,
      audioFadeInSec: win.audioInDur,
      audioFadeOutSec: win.audioOutDur,
      opacityFactor: 1,
      slideShiftXNorm: 0,
      slideShiftYNorm: 0,
      wipeRectNorm: null,
      audioGainFactor: 1,
    };
  }

  const t = clamp(localTimeSec, 0, clip.durationSec);
  const pIn = win.inDur > 0 ? clamp(t / win.inDur, 0, 1) : 1;
  const pOut = win.outDur > 0 ? clamp((clip.durationSec - t) / win.outDur, 0, 1) : 1;

  let opacityFactor = 1;
  let slideShiftXNorm = 0;
  let slideShiftYNorm = 0;
  let wipeRectNorm: { x: number; y: number; w: number; h: number } | null = null;

  if (win.inDur > 0 && t < win.inDur) {
    switch (win.inType) {
      case 'fade':
      case 'dissolve':
        opacityFactor *= pIn;
        break;
      case 'slideleft':
        slideShiftXNorm += -(1 - pIn);
        break;
      case 'slideright':
        slideShiftXNorm += 1 - pIn;
        break;
      case 'slideup':
        slideShiftYNorm += 1 - pIn;
        break;
      case 'slidedown':
        slideShiftYNorm += -(1 - pIn);
        break;
      case 'wipeleft':
        wipeRectNorm = { x: 0, y: 0, w: pIn, h: 1 };
        break;
      case 'wiperight':
        wipeRectNorm = { x: 1 - pIn, y: 0, w: pIn, h: 1 };
        break;
      default:
        break;
    }
  }

  if (win.outDur > 0 && t > clip.durationSec - win.outDur) {
    switch (win.outType) {
      case 'fade':
      case 'dissolve':
        opacityFactor *= pOut;
        break;
      case 'slideleft':
        slideShiftXNorm += -(1 - pOut);
        break;
      case 'slideright':
        slideShiftXNorm += 1 - pOut;
        break;
      case 'slideup':
        slideShiftYNorm += -(1 - pOut);
        break;
      case 'slidedown':
        slideShiftYNorm += 1 - pOut;
        break;
      case 'wipeleft': {
        const w = clamp(pOut, 0, 1);
        wipeRectNorm = wipeRectNorm
          ? { x: wipeRectNorm.x, y: 0, w: Math.min(wipeRectNorm.w, w), h: 1 }
          : { x: 0, y: 0, w, h: 1 };
        break;
      }
      case 'wiperight': {
        const w = clamp(pOut, 0, 1);
        wipeRectNorm = wipeRectNorm
          ? { x: Math.max(wipeRectNorm.x, 1 - w), y: 0, w: Math.min(wipeRectNorm.w, w), h: 1 }
          : { x: 1 - w, y: 0, w, h: 1 };
        break;
      }
      default:
        break;
    }
  }

  let audioGainFactor = 1;
  if (win.audioInDur > 0 && t < win.audioInDur) {
    audioGainFactor *= clamp(t / win.audioInDur, 0, 1);
  }
  if (win.audioOutDur > 0 && t > clip.durationSec - win.audioOutDur) {
    audioGainFactor *= clamp((clip.durationSec - t) / win.audioOutDur, 0, 1);
  }

  return {
    inDurationSec: win.inDur,
    outDurationSec: win.outDur,
    inType: win.inType,
    outType: win.outType,
    audioFadeInSec: win.audioInDur,
    audioFadeOutSec: win.audioOutDur,
    opacityFactor: clamp(opacityFactor, 0, 1),
    slideShiftXNorm,
    slideShiftYNorm,
    wipeRectNorm,
    audioGainFactor: clamp(audioGainFactor, 0, 1),
  };
}

export function isTrackAudible(track: TimelineTrack, allTracks?: TimelineTrack[]): boolean {
  if (track.muted) return false;
  if (allTracks && allTracks.some((t) => Boolean(t.solo))) {
    return Boolean(track.solo);
  }
  return true;
}

export function isAudioBusAudible(
  bus: AudioBusConfig | undefined,
  allBuses?: AudioBusConfig[]
): boolean {
  if (!bus) return true;
  if (bus.muted) return false;
  if (allBuses && allBuses.some((b) => Boolean(b.solo))) {
    return Boolean(bus.solo);
  }
  return true;
}

export interface EvaluatedAudioProcessing {
  pan: number;
  highPassHz: number;
  eqLowDb: number;
  eqMidDb: number;
  eqHighDb: number;
  parametricEqBands: ParametricEqBand[];
  noiseGateEnabled: boolean;
  noiseGateThresholdDb: number;
  noiseGateRangeDb: number;
  noiseGateAttackMs: number;
  noiseGateReleaseMs: number;
  denoise: number;
  compressorEnabled: boolean;
  compressorThresholdDb: number;
  compressorRatio: number;
  multibandEnabled: boolean;
  multibandLowCrossHz: number;
  multibandHighCrossHz: number;
  multibandLowThresholdDb: number;
  multibandLowRatio: number;
  multibandMidThresholdDb: number;
  multibandMidRatio: number;
  multibandHighThresholdDb: number;
  multibandHighRatio: number;
  limiterEnabled: boolean;
  delayEnabled: boolean;
  delayTimeMs: number;
  delayFeedback: number;
  delayMix: number;
  reverbEnabled: boolean;
  reverbRoomSize: number;
  reverbDecaySec: number;
  reverbMix: number;
  normalizeEnabled: boolean;
  normalizeTargetLufs: number;
  normalizeTruePeakDb: number;
  normalizeGainDb: number;
  autoDucking: boolean;
  duckingThresholdDb: number;
  duckingRatio: number;
  duckingAttackMs: number;
  duckingReleaseMs: number;
  hasActiveDsp: boolean;
}

export function normalizeAudioProcessingConfig(
  ap?: AudioProcessingConfig
): EvaluatedAudioProcessing {
  const pan = clamp(ap?.pan ?? 0, -1, 1);
  const highPassHz = clamp(ap?.highPassHz ?? 0, 0, 500);
  const eqLowDb = clamp(ap?.eqLowDb ?? 0, -12, 12);
  const eqMidDb = clamp(ap?.eqMidDb ?? 0, -12, 12);
  const eqHighDb = clamp(ap?.eqHighDb ?? 0, -12, 12);
  const parametricEqBands: ParametricEqBand[] = Array.isArray(ap?.parametricEqBands)
    ? ap.parametricEqBands.slice(0, 6).map((b, idx) => ({
        id: b.id || `eqb_${idx + 1}`,
        enabled: b.enabled !== false,
        type:
          b.type === 'lowshelf' || b.type === 'highshelf' ? b.type : 'peaking',
        frequencyHz: clamp(b.frequencyHz ?? 1000, 20, 20000),
        gainDb: clamp(b.gainDb ?? 0, -18, 18),
        q: clamp(b.q ?? 1.0, 0.3, 10),
      }))
    : [];
  const noiseGateEnabled = Boolean(ap?.noiseGateEnabled);
  const noiseGateThresholdDb = clamp(ap?.noiseGateThresholdDb ?? -45, -80, -10);
  const noiseGateRangeDb = clamp(ap?.noiseGateRangeDb ?? -36, -80, -3);
  const noiseGateAttackMs = clamp(ap?.noiseGateAttackMs ?? 5, 1, 100);
  const noiseGateReleaseMs = clamp(ap?.noiseGateReleaseMs ?? 120, 20, 1000);
  const denoise = clamp(ap?.denoise ?? 0, 0, 1);
  const compressorEnabled = Boolean(ap?.compressorEnabled);
  const compressorThresholdDb = clamp(ap?.compressorThresholdDb ?? -18, -40, -2);
  const compressorRatio = clamp(ap?.compressorRatio ?? 4, 1.5, 12);
  const multibandEnabled = Boolean(ap?.multibandEnabled);
  const multibandLowCrossHz = clamp(ap?.multibandLowCrossHz ?? 200, 80, 500);
  const multibandHighCrossHz = clamp(
    Math.max(multibandLowCrossHz + 200, ap?.multibandHighCrossHz ?? 3000),
    1500,
    8000
  );
  const multibandLowThresholdDb = clamp(ap?.multibandLowThresholdDb ?? -20, -40, -2);
  const multibandLowRatio = clamp(ap?.multibandLowRatio ?? 3, 1.5, 12);
  const multibandMidThresholdDb = clamp(ap?.multibandMidThresholdDb ?? -18, -40, -2);
  const multibandMidRatio = clamp(ap?.multibandMidRatio ?? 3, 1.5, 12);
  const multibandHighThresholdDb = clamp(ap?.multibandHighThresholdDb ?? -22, -40, -2);
  const multibandHighRatio = clamp(ap?.multibandHighRatio ?? 3, 1.5, 12);
  const limiterEnabled = Boolean(ap?.limiterEnabled);
  const delayEnabled = Boolean(ap?.delayEnabled);
  const delayTimeMs = clamp(ap?.delayTimeMs ?? 220, 20, 1000);
  const delayFeedback = clamp(ap?.delayFeedback ?? 0.35, 0, 0.75);
  const delayMix = clamp(ap?.delayMix ?? 0.25, 0, 1);
  const reverbEnabled = Boolean(ap?.reverbEnabled);
  const reverbRoomSize = clamp(ap?.reverbRoomSize ?? 0.45, 0.1, 1);
  const reverbDecaySec = clamp(ap?.reverbDecaySec ?? 1.2, 0.2, 4);
  const reverbMix = clamp(ap?.reverbMix ?? 0.25, 0, 1);
  const normalizeEnabled = Boolean(ap?.normalizeEnabled);
  const normalizeTargetLufs = clamp(ap?.normalizeTargetLufs ?? -14, -24, -9);
  const normalizeTruePeakDb = clamp(ap?.normalizeTruePeakDb ?? -1.0, -3, -0.1);
  const normalizeGainDb = clamp(ap?.normalizeGainDb ?? 0, -24, 24);
  const autoDucking = Boolean(ap?.autoDucking);
  const duckingThresholdDb = clamp(ap?.duckingThresholdDb ?? -28, -50, -4);
  const duckingRatio = clamp(ap?.duckingRatio ?? 6, 1.5, 20);
  const duckingAttackMs = clamp(ap?.duckingAttackMs ?? 20, 1, 500);
  const duckingReleaseMs = clamp(ap?.duckingReleaseMs ?? 250, 20, 2000);

  const hasActiveParametricEq = parametricEqBands.some(
    (b) => b.enabled && Math.abs(b.gainDb) >= 0.15
  );
  const hasActiveDsp =
    Math.abs(pan) >= 0.01 ||
    highPassHz >= 20 ||
    Math.abs(eqLowDb) >= 0.2 ||
    Math.abs(eqMidDb) >= 0.2 ||
    Math.abs(eqHighDb) >= 0.2 ||
    hasActiveParametricEq ||
    noiseGateEnabled ||
    denoise > 0.02 ||
    compressorEnabled ||
    multibandEnabled ||
    limiterEnabled ||
    (delayEnabled && delayMix > 0.01) ||
    (reverbEnabled && reverbMix > 0.01) ||
    normalizeEnabled;

  return {
    pan,
    highPassHz,
    eqLowDb,
    eqMidDb,
    eqHighDb,
    parametricEqBands,
    noiseGateEnabled,
    noiseGateThresholdDb,
    noiseGateRangeDb,
    noiseGateAttackMs,
    noiseGateReleaseMs,
    denoise,
    compressorEnabled,
    compressorThresholdDb,
    compressorRatio,
    multibandEnabled,
    multibandLowCrossHz,
    multibandHighCrossHz,
    multibandLowThresholdDb,
    multibandLowRatio,
    multibandMidThresholdDb,
    multibandMidRatio,
    multibandHighThresholdDb,
    multibandHighRatio,
    limiterEnabled,
    delayEnabled,
    delayTimeMs,
    delayFeedback,
    delayMix,
    reverbEnabled,
    reverbRoomSize,
    reverbDecaySec,
    reverbMix,
    normalizeEnabled,
    normalizeTargetLufs,
    normalizeTruePeakDb,
    normalizeGainDb,
    autoDucking,
    duckingThresholdDb,
    duckingRatio,
    duckingAttackMs,
    duckingReleaseMs,
    hasActiveDsp,
  };
}

export function normalizeAudioProcessing(clip: TimelineClip): EvaluatedAudioProcessing {
  return normalizeAudioProcessingConfig(clip.audioProcessing);
}

export function evaluateAutoDuckingGainFactor(
  clip: TimelineClip,
  activeItems: Array<{ clip: TimelineClip; track: TimelineTrack; localTimeSec: number }>,
  allTracks: TimelineTrack[]
): number {
  const dsp = normalizeAudioProcessing(clip);
  if (!dsp.autoDucking) return 1;

  let maxForegroundGain = 0;
  for (const item of activeItems) {
    if (item.clip.id === clip.id || item.track.id === clip.trackId) continue;
    if (item.clip.kind !== 'video' && item.clip.kind !== 'audio') continue;
    if (item.clip.audioProcessing?.autoDucking) continue;
    const trackAudible = isTrackAudible(item.track, allTracks);
    if (!trackAudible || item.clip.muted) continue;
    const effective = item.track.volume * item.clip.volume;
    if (effective > maxForegroundGain) {
      maxForegroundGain = effective;
    }
  }

  if (maxForegroundGain <= 0.01) return 1;

  // Nominal dialogue sidechain RMS reference (-12 dBFS at unity gain)
  const scLevelDb = 20 * Math.log10(clamp(maxForegroundGain * 0.25, 0.001, 2));
  if (scLevelDb <= dsp.duckingThresholdDb) return 1;
  const overDb = scLevelDb - dsp.duckingThresholdDb;
  const gainReductionDb = overDb * (1 - 1 / dsp.duckingRatio);
  return clamp(Math.pow(10, -gainReductionDb / 20), 0.05, 1);
}

export function doesAdjustmentAffectTrack(
  adjClip: TimelineClip,
  adjTrackOrder: number,
  targetTrack: TimelineTrack
): boolean {
  if (adjClip.kind !== 'adjustment' || adjClip.adjustment?.enabled === false) return false;
  if (targetTrack.type === 'audio' || targetTrack.type === 'markers') return false;
  if (targetTrack.order >= adjTrackOrder) return false;
  const mode = adjClip.adjustment?.influenceMode ?? 'all_below';
  const targets = adjClip.adjustment?.targetTrackIds ?? [];
  if (mode === 'selected') return targets.includes(targetTrack.id);
  if (mode === 'exclude') return !targets.includes(targetTrack.id);
  return true;
}

/**
 * Single source of truth for clip property evaluation shared by
 * PreviewMonitor (Canvas 2D + HTMLMediaElement) and ffmpegEngine (FFmpeg filtergraph).
 */
export function evaluateClipParityState(
  clip: TimelineClip,
  track: TimelineTrack,
  allTracks?: TimelineTrack[],
  localTimeSec?: number
): ClipParityState {
  const transition = evaluateClipTransitionAtLocalSec(clip, localTimeSec);
  const animated =
    localTimeSec !== undefined && clip.keyframes.length > 0
      ? evaluateClipTransformAtTime(clip, clamp(localTimeSec, 0, clip.durationSec))
      : null;

  const baseOpacity = animated ? animated.opacity : clip.transform.opacity;
  const opacity = clamp(baseOpacity * transition.opacityFactor, 0, 1);
  const scale = clamp(animated ? animated.scale : clip.transform.scale, 0.05, 10);
  const x = clamp(animated ? animated.x : clip.transform.x, -10, 10);
  const y = clamp(animated ? animated.y : clip.transform.y, -10, 10);
  const rotationDeg = clamp(
    animated ? animated.rotationDeg : clip.transform.rotationDeg,
    -3600,
    3600
  );
  const speed = clampClipSpeed(clip.speed);

  const trackVol = clamp(track.volume, 0, CLIP_VOLUME_MAX);
  const clipVol = clamp(animated ? animated.volume : clip.volume, 0, CLIP_VOLUME_MAX);
  const maxClipVolAcrossKeyframes = Math.max(
    clamp(clip.volume, 0, CLIP_VOLUME_MAX),
    ...clip.keyframes
      .filter((k) => k.property === 'volume')
      .map((k) => clamp(k.value, 0, CLIP_VOLUME_MAX))
  );
  const trackAudible = isTrackAudible(track, allTracks);
  const isMuted = !trackAudible || Boolean(clip.muted);
  const baseVolume = isMuted ? 0 : clamp(trackVol * clipVol, 0, CLIP_VOLUME_MAX);
  const effectiveVolume = clamp(baseVolume * transition.audioGainFactor, 0, CLIP_VOLUME_MAX);
  const trackPan = clamp(track.pan ?? 0, -1, 1);
  const clipPan = clamp(animated ? animated.pan : clip.audioProcessing?.pan ?? 0, -1, 1);
  const effectivePan = clamp(trackPan + clipPan, -1, 1);
  const isAudible = !isMuted && trackVol * maxClipVolAcrossKeyframes > 0.0001;

  const hasAnyOpacity =
    clip.transform.opacity > 0.001 ||
    clip.keyframes.some((k) => k.property === 'opacity' && k.value > 0.001);
  const isVisuallyVisible =
    !track.hidden &&
    hasAnyOpacity &&
    (clip.kind !== 'adjustment' || clip.adjustment?.enabled !== false);

  let colorCorrection: EvaluatedParityColor | null = null;
  if (clip.colorCorrection) {
    const brightness = clamp(clip.colorCorrection.brightness, -0.5, 0.5);
    const exposure = clamp(clip.colorCorrection.exposure, -1, 1);
    const contrast = clamp(clip.colorCorrection.contrast, 0.2, 2.5);
    const saturation = clamp(clip.colorCorrection.saturation, 0, 3.0);
    const temperature = clamp(clip.colorCorrection.temperature, -1, 1);
    const lift = clamp(clip.colorCorrection.lift ?? 0, -0.5, 0.5);
    const gamma = clamp(clip.colorCorrection.gamma ?? 1, 0.3, 3.0);
    const gain = clamp(clip.colorCorrection.gain ?? 1, 0.3, 3.0);
    const blur = clamp(clip.colorCorrection.blur ?? clip.adjustment?.blurAmount ?? 0, 0, 40);
    const sharpen = clamp(clip.colorCorrection.sharpen ?? clip.adjustment?.sharpenAmount ?? 0, 0, 3);
    const vignette = clamp(clip.colorCorrection.vignette ?? clip.adjustment?.vignetteAmount ?? 0, 0, 1);
    const glow = clamp(clip.colorCorrection.glow ?? clip.adjustment?.glowAmount ?? 0, 0, 1);
    const halftone = clamp(clip.colorCorrection.halftone ?? 0, 0, 1);
    const lut3d =
      clip.colorCorrection.lut3d && clip.colorCorrection.lut3d.intensity > 0.01
        ? {
            ...clip.colorCorrection.lut3d,
            intensity: clamp(clip.colorCorrection.lut3d.intensity, 0, 1),
          }
        : undefined;

    const proGrading =
      clip.colorCorrection.proGrading && clip.colorCorrection.proGrading.enabled
        ? clip.colorCorrection.proGrading
        : undefined;

    colorCorrection = {
      brightness,
      exposure,
      contrast,
      saturation,
      temperature,
      effectiveBrightness: clamp(brightness + exposure * 0.25 + lift * 0.5, -0.6, 0.6),
      lift,
      gamma,
      gain,
      blur,
      sharpen,
      vignette,
      glow,
      halftone,
      ...(lut3d ? { lut3d } : {}),
      ...(proGrading ? { proGrading } : {}),
    };
  }

  let textStyle: EvaluatedParityText | null = null;
  if (clip.kind === 'text' && clip.textStyle) {
    const st = clip.textStyle;
    const bgOp = clamp(st.backgroundOpacity, 0, 1);
    const kineticPreset: KineticTextPreset = st.kineticPreset ?? 'none';
    let visibleText = st.text;
    let kineticOffsetYNorm = 0;
    let kineticAlphaFactor = 1;

    if (localTimeSec !== undefined && kineticPreset !== 'none') {
      const tLocal = clamp(localTimeSec, 0, Math.max(0.1, clip.durationSec));
      if (kineticPreset === 'slide-up') {
        const dur = Math.min(0.45, Math.max(0.1, clip.durationSec * 0.5));
        if (tLocal < dur) {
          const u = 1 - tLocal / dur;
          kineticOffsetYNorm = 0.06 * u * u;
          kineticAlphaFactor = clamp(tLocal / dur, 0, 1);
        }
      } else if (kineticPreset === 'bounce') {
        const dur = Math.min(0.55, Math.max(0.12, clip.durationSec * 0.6));
        if (tLocal < dur) {
          const p = tLocal / dur;
          kineticOffsetYNorm = -0.045 * Math.abs(Math.sin(p * Math.PI * 2.2)) * (1 - p);
          kineticAlphaFactor = clamp(tLocal / Math.min(0.14, dur), 0, 1);
        }
      } else if (kineticPreset === 'typewriter' && st.text.length > 0) {
        const revealDur = Math.min(1.5, Math.max(0.25, clip.durationSec * 0.65));
        const count =
          tLocal >= revealDur
            ? st.text.length
            : Math.max(1, Math.round(st.text.length * clamp(tLocal / revealDur, 0, 1)));
        visibleText = st.text.slice(0, count);
      }
    }

    textStyle = {
      text: st.text,
      visibleText,
      fontFamily: st.fontFamily,
      fontSize: clamp(st.fontSize, 8, 400),
      color: /^#[0-9a-fA-F]{6}$/.test(st.color) ? st.color : '#FFFFFF',
      backgroundColor: /^#[0-9a-fA-F]{6}$/.test(st.backgroundColor)
        ? st.backgroundColor
        : '#000000',
      backgroundOpacity: bgOp,
      effectiveBoxOpacity: clamp(bgOp * opacity * kineticAlphaFactor, 0, 1),
      shadow: Boolean(st.shadow),
      longShadow: Boolean(st.longShadow),
      kineticPreset,
      kineticOffsetYNorm,
      kineticAlphaFactor,
      x: clamp(st.x, 0, 1),
      y: clamp(st.y, 0, 1),
      align: st.align,
    };
  }

  const unsupportedExportFeatures: string[] = [];
  for (const eff of clip.effects) {
    if (!eff.enabled) continue;
    const op = getOperator(eff.type);
    if (!op || !op.capabilities.clipEffectSupported || !isOperatorFullySupported(eff.type)) {
      const warn =
        getOperatorCompatibilityWarning(eff.type) ??
        `Efecto sin motor exportable: ${eff.type}`;
      unsupportedExportFeatures.push(warn);
    }
  }

  return {
    transform: { x, y, scale, rotationDeg, opacity },
    speed,
    effectiveVolume,
    effectivePan,
    isAudible,
    isVisuallyVisible,
    colorCorrection,
    textStyle,
    transition,
    unsupportedExportFeatures,
  };
}

/**
 * Computes proportional fit dimensions inside targetW x targetH, scaled by transform.scale.
 * Guarantees exact aspect ratio parity between Canvas 2D and FFmpeg scale filter.
 */
export function computeFitDimensions(
  srcW: number,
  srcH: number,
  targetW: number,
  targetH: number,
  scale: number
): { drawW: number; drawH: number; evenW: number; evenH: number } {
  const safeSrcW = Math.max(1, srcW);
  const safeSrcH = Math.max(1, srcH);
  const fitScale = Math.min(targetW / safeSrcW, targetH / safeSrcH);
  const rawW = safeSrcW * fitScale * Math.max(0.05, scale);
  const rawH = safeSrcH * fitScale * Math.max(0.05, scale);
  const evenW = Math.max(2, Math.round(rawW / 2) * 2);
  const evenH = Math.max(2, Math.round(rawH / 2) * 2);
  return { drawW: rawW, drawH: rawH, evenW, evenH };
}

/**
 * Builds an FFmpeg atempo filter chain for any speed in [0.25, 4.0],
 * since FFmpeg's atempo filter only accepts [0.5, 2.0] per stage.
 */
export function buildAtempoChain(speed: number): string[] {
  let remaining = clampClipSpeed(speed);
  if (Math.abs(remaining - 1) <= 0.005) return [];

  const filters: string[] = [];
  while (remaining > 2.0 + 1e-6) {
    filters.push('atempo=2.0000');
    remaining /= 2.0;
  }
  while (remaining < 0.5 - 1e-6) {
    filters.push('atempo=0.5000');
    remaining /= 0.5;
  }
  if (Math.abs(remaining - 1) > 0.005) {
    filters.push(`atempo=${remaining.toFixed(4)}`);
  }
  return filters;
}

/**
 * Compiles a piecewise FFmpeg expression matching evaluateKeyframeProperty()
 * interpolation & easing across clip-local timestamps.
 * Returns null if no keyframes exist for the property (caller keeps fast static filters).
 */
export function buildPiecewiseKeyframeFfmpegExpr(
  keyframes: Keyframe[],
  property: Keyframe['property'],
  timeVarExpr: string,
  minVal?: number,
  maxVal?: number
): string | null {
  const sorted = keyframes
    .filter((k) => k.property === property)
    .sort((a, b) => a.timeSec - b.timeSec);
  if (sorted.length === 0) return null;

  // Deduplicate identical timestamps keeping the latest entry
  const deduped: Keyframe[] = [];
  for (const k of sorted) {
    const val =
      minVal !== undefined && maxVal !== undefined
        ? clamp(k.value, minVal, maxVal)
        : k.value;
    const prev = deduped[deduped.length - 1];
    if (prev && Math.abs(prev.timeSec - k.timeSec) < 0.001) {
      deduped[deduped.length - 1] = { ...k, value: val };
    } else {
      deduped.push({ ...k, value: val });
    }
  }

  if (deduped.length === 1) {
    return deduped[0].value.toFixed(4);
  }

  const buildSegment = (a: Keyframe, b: Keyframe): string => {
    const span = Math.max(0.0001, b.timeSec - a.timeSec);
    const u = `min(max(((${timeVarExpr})-${a.timeSec.toFixed(4)})/${span.toFixed(4)},0),1)`;
    let eased: string;
    switch (b.easing) {
      case 'ease-in':
        eased = `pow(${u},2)`;
        break;
      case 'ease-out':
        eased = `(1-pow(1-${u},2))`;
        break;
      case 'ease-in-out':
        eased = `if(lt(${u},0.5),2*pow(${u},2),1-pow(-2*${u}+2,2)/2)`;
        break;
      case 'linear':
      default:
        eased = u;
        break;
    }
    const delta = b.value - a.value;
    if (Math.abs(delta) < 1e-6) return a.value.toFixed(4);
    return `(${a.value.toFixed(4)}+(${delta.toFixed(4)})*${eased})`;
  };

  let expr = deduped[deduped.length - 1].value.toFixed(4);
  for (let i = deduped.length - 2; i >= 0; i--) {
    const a = deduped[i];
    const b = deduped[i + 1];
    const seg = buildSegment(a, b);
    expr = `if(lt(${timeVarExpr},${b.timeSec.toFixed(4)}),${seg},${expr})`;
  }
  expr = `if(lte(${timeVarExpr},${deduped[0].timeSec.toFixed(4)}),${deduped[0].value.toFixed(4)},${expr})`;

  if (minVal !== undefined && maxVal !== undefined) {
    return `min(max(${expr},${minVal}),${maxVal})`;
  }
  return expr;
}

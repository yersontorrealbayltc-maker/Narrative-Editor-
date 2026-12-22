import { createDefaultNodeGraph } from '../../compositor/nodeGraph';
import {
  NARRATIVE_FORMAT_VERSION,
  type AdjustmentLayerConfig,
  type AspectRatioPreset,
  type AudioProcessingConfig,
  type ClipTransform,
  type ColorCorrection,
  type LayerMaskConfig,
  type NarrativeProject,
  type ProColorGradingConfig,
  type Scene3DState,
  type TextStyle,
} from '../../types';

export const MIN_CLIP_DURATION_SEC = 0.1;
export const SIMPLE_MODE_MAX_VIDEO_TRACKS = 6;
export const SIMPLE_MODE_MAX_AUDIO_TRACKS = 6;

export function createId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  const time = Date.now().toString(36);
  return `${prefix}_${time}_${rand}`;
}

export function defaultTransform(): ClipTransform {
  return {
    x: 0,
    y: 0,
    scale: 1,
    rotationDeg: 0,
    opacity: 1,
  };
}

export function defaultColorCorrection(): ColorCorrection {
  return {
    brightness: 0,
    contrast: 1,
    saturation: 1,
    temperature: 0,
    exposure: 0,
    halftone: 0,
    glow: 0,
    blur: 0,
    sharpen: 0,
    vignette: 0,
    lift: 0,
    gamma: 1,
    gain: 1,
  };
}

export function defaultProColorGrading(): ProColorGradingConfig {
  const neutralHuePoints = () => [
    { x: 0, y: 0.5 },
    { x: 1 / 6, y: 0.5 },
    { x: 2 / 6, y: 0.5 },
    { x: 3 / 6, y: 0.5 },
    { x: 4 / 6, y: 0.5 },
    { x: 5 / 6, y: 0.5 },
    { x: 1, y: 0.5 },
  ];
  return {
    enabled: false,
    wheels: {
      lift: { r: 0, g: 0, b: 0, master: 0 },
      gamma: { r: 0, g: 0, b: 0, master: 0 },
      gain: { r: 0, g: 0, b: 0, master: 0 },
      offset: { r: 0, g: 0, b: 0, master: 0 },
    },
    hdrZones: {
      enabled: false,
      shadows: { r: 0, g: 0, b: 0, exposure: 0 },
      midtones: { r: 0, g: 0, b: 0, exposure: 0 },
      highlights: { r: 0, g: 0, b: 0, exposure: 0 },
      shadowPivot: 0.25,
      highlightPivot: 0.72,
    },
    curves: {
      enabled: false,
      master: [
        { x: 0, y: 0 },
        { x: 0.5, y: 0.5 },
        { x: 1, y: 1 },
      ],
      red: [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
      ],
      green: [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
      ],
      blue: [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
      ],
      hueVsHue: neutralHuePoints(),
      hueVsSat: neutralHuePoints(),
      hueVsLum: neutralHuePoints(),
      lumVsSat: [
        { x: 0, y: 0.5 },
        { x: 0.25, y: 0.5 },
        { x: 0.5, y: 0.5 },
        { x: 0.75, y: 0.5 },
        { x: 1, y: 0.5 },
      ],
    },
    rgbMixer: {
      enabled: false,
      preserveLuminance: true,
      rr: 1,
      rg: 0,
      rb: 0,
      gr: 0,
      gg: 1,
      gb: 0,
      br: 0,
      bg: 0,
      bb: 1,
    },
    qualifier: {
      enabled: false,
      hueCenter: 22,
      hueWidth: 35,
      satMin: 0.15,
      satMax: 1.0,
      lumMin: 0.1,
      lumMax: 0.9,
      softness: 0.12,
      invert: false,
      showMask: false,
      hueShiftDeg: 0,
      saturation: 1,
      brightness: 0,
      tintR: 0,
      tintG: 0,
      tintB: 0,
    },
    powerWindow: {
      enabled: false,
      shape: 'ellipse',
      x: 0.5,
      y: 0.5,
      width: 0.55,
      height: 0.55,
      rotationDeg: 0,
      feather: 0.12,
      invert: false,
    },
    colorSpace: {
      enabled: false,
      inputSpace: 'rec709',
      outputSpace: 'rec709',
      toneMapMode: 'soft_rolloff',
    },
  };
}

export function cloneProColorGrading(pro: ProColorGradingConfig): ProColorGradingConfig;
export function cloneProColorGrading(
  pro?: ProColorGradingConfig
): ProColorGradingConfig | undefined;
export function cloneProColorGrading(
  pro?: ProColorGradingConfig
): ProColorGradingConfig | undefined {
  if (!pro) return undefined;
  return {
    enabled: pro.enabled,
    wheels: {
      lift: { ...pro.wheels.lift },
      gamma: { ...pro.wheels.gamma },
      gain: { ...pro.wheels.gain },
      offset: { ...pro.wheels.offset },
    },
    hdrZones: {
      enabled: pro.hdrZones.enabled,
      shadows: { ...pro.hdrZones.shadows },
      midtones: { ...pro.hdrZones.midtones },
      highlights: { ...pro.hdrZones.highlights },
      shadowPivot: pro.hdrZones.shadowPivot,
      highlightPivot: pro.hdrZones.highlightPivot,
    },
    curves: {
      enabled: pro.curves.enabled,
      master: pro.curves.master.map((p) => ({ ...p })),
      red: pro.curves.red.map((p) => ({ ...p })),
      green: pro.curves.green.map((p) => ({ ...p })),
      blue: pro.curves.blue.map((p) => ({ ...p })),
      hueVsHue: pro.curves.hueVsHue.map((p) => ({ ...p })),
      hueVsSat: pro.curves.hueVsSat.map((p) => ({ ...p })),
      hueVsLum: pro.curves.hueVsLum.map((p) => ({ ...p })),
      lumVsSat: pro.curves.lumVsSat.map((p) => ({ ...p })),
    },
    rgbMixer: { ...pro.rgbMixer },
    qualifier: { ...pro.qualifier },
    powerWindow: {
      ...pro.powerWindow,
      ...(pro.powerWindow.trackLink ? { trackLink: { ...pro.powerWindow.trackLink } } : {}),
    },
    colorSpace: { ...pro.colorSpace },
  };
}

export function cloneColorCorrection(cc?: ColorCorrection): ColorCorrection | undefined {
  if (!cc) return undefined;
  return {
    ...cc,
    ...(cc.lut3d ? { lut3d: { ...cc.lut3d } } : {}),
    ...(cc.proGrading ? { proGrading: cloneProColorGrading(cc.proGrading) } : {}),
  };
}

export function defaultAudioProcessing(): AudioProcessingConfig {
  return {
    pan: 0,
    highPassHz: 0,
    eqLowDb: 0,
    eqMidDb: 0,
    eqHighDb: 0,
    parametricEqBands: [],
    noiseGateEnabled: false,
    noiseGateThresholdDb: -45,
    noiseGateRangeDb: -36,
    noiseGateAttackMs: 5,
    noiseGateReleaseMs: 120,
    denoise: 0,
    compressorEnabled: false,
    compressorThresholdDb: -18,
    compressorRatio: 4,
    multibandEnabled: false,
    multibandLowCrossHz: 200,
    multibandHighCrossHz: 3000,
    multibandLowThresholdDb: -20,
    multibandLowRatio: 3,
    multibandMidThresholdDb: -18,
    multibandMidRatio: 3,
    multibandHighThresholdDb: -22,
    multibandHighRatio: 3,
    limiterEnabled: false,
    delayEnabled: false,
    delayTimeMs: 220,
    delayFeedback: 0.35,
    delayMix: 0.25,
    reverbEnabled: false,
    reverbRoomSize: 0.45,
    reverbDecaySec: 1.2,
    reverbMix: 0.25,
    normalizeEnabled: false,
    normalizeTargetLufs: -14,
    normalizeTruePeakDb: -1.0,
    normalizeGainDb: 0,
    autoDucking: false,
    duckingThresholdDb: -28,
    duckingRatio: 6,
    duckingAttackMs: 20,
    duckingReleaseMs: 250,
  };
}

export function defaultLayerMask(): LayerMaskConfig {
  return {
    enabled: false,
    shape: 'ellipse',
    x: 0.5,
    y: 0.5,
    width: 0.65,
    height: 0.65,
    feather: 0.08,
    invert: false,
  };
}

export function defaultAdjustmentLayerConfig(): AdjustmentLayerConfig {
  return {
    enabled: true,
    blendMode: 'over',
    influenceMode: 'all_below',
    targetTrackIds: [],
    blurAmount: 0,
    sharpenAmount: 0,
    vignetteAmount: 0,
    glowAmount: 0,
    mask: defaultLayerMask(),
  };
}

export interface AdjustmentPresetDefinition {
  id: string;
  name: string;
  description: string;
  colorCorrection: ColorCorrection;
  adjustment: Partial<AdjustmentLayerConfig>;
}

export const ADJUSTMENT_PRESETS: AdjustmentPresetDefinition[] = [
  {
    id: 'cinematic_warm',
    name: 'Cinematográfico Cálido',
    description: 'Contraste fílmico, calidez suave y viñeta sutil.',
    colorCorrection: {
      ...defaultColorCorrection(),
      contrast: 1.16,
      saturation: 1.08,
      temperature: 0.22,
      exposure: 0.04,
      vignette: 0.35,
      glow: 0.2,
    },
    adjustment: {
      presetName: 'Cinematográfico Cálido',
      vignetteAmount: 0.35,
      glowAmount: 0.2,
      blurAmount: 0,
      sharpenAmount: 0.35,
    },
  },
  {
    id: 'crisp_doc',
    name: 'Documental Nítido',
    description: 'Realce de detalle con contraste limpio y tono neutro.',
    colorCorrection: {
      ...defaultColorCorrection(),
      contrast: 1.12,
      saturation: 1.04,
      sharpen: 0.8,
      vignette: 0.15,
    },
    adjustment: {
      presetName: 'Documental Nítido',
      sharpenAmount: 0.8,
      vignetteAmount: 0.15,
      blurAmount: 0,
      glowAmount: 0,
    },
  },
  {
    id: 'dreamy_glow',
    name: 'Glow & Desenfoque Suave',
    description: 'Atmósfera onírica con resplandor y desenfoque ligero.',
    colorCorrection: {
      ...defaultColorCorrection(),
      brightness: 0.04,
      contrast: 1.06,
      saturation: 1.15,
      glow: 0.45,
      blur: 2.5,
      vignette: 0.3,
    },
    adjustment: {
      presetName: 'Glow & Desenfoque Suave',
      glowAmount: 0.45,
      blurAmount: 2.5,
      vignetteAmount: 0.3,
      sharpenAmount: 0,
    },
  },
  {
    id: 'cool_noir',
    name: 'Noir Frío',
    description: 'Saturación reducida, sombras profundas y viñeta marcada.',
    colorCorrection: {
      ...defaultColorCorrection(),
      contrast: 1.28,
      saturation: 0.35,
      temperature: -0.28,
      lift: -0.05,
      vignette: 0.55,
    },
    adjustment: {
      presetName: 'Noir Frío',
      vignetteAmount: 0.55,
      blurAmount: 0,
      sharpenAmount: 0.25,
      glowAmount: 0,
    },
  },
];

export function defaultScene3DState(): Scene3DState {
  return {
    activeModelSource: 'procedural_vehicle',
    modelName: 'Prototipo Vehículo GT',
    shaderMode: 'pbr',
    rotationY: 0.4,
    scale: 1,
    explodeAmount: 0,
    lightIntensity: 1.4,
    outlineWidth: 0.03,
    backgroundHex: '#0F131C',
    reliefDepth: 0.4,
  };
}

export function defaultTextStyle(text = 'Título de escena'): TextStyle {
  return {
    text,
    fontFamily: 'Sans Bold',
    fontSize: 54,
    color: '#FFFFFF',
    backgroundColor: '#000000',
    backgroundOpacity: 0.45,
    shadow: true,
    longShadow: false,
    kineticPreset: 'none',
    x: 0.5,
    y: 0.82,
    align: 'center',
  };
}

export function resolutionForAspectRatio(
  aspectRatio: AspectRatioPreset
): { width: number; height: number } {
  switch (aspectRatio) {
    case '9:16':
      return { width: 1080, height: 1920 };
    case '1:1':
      return { width: 1080, height: 1080 };
    case '16:9':
    default:
      return { width: 1920, height: 1080 };
  }
}

export function createEmptyProject(params: {
  id?: string;
  name: string;
  description?: string;
  aspectRatio?: AspectRatioPreset;
  width?: number;
  height?: number;
  fps?: number;
}): NarrativeProject {
  const now = new Date().toISOString();
  const aspectRatio = params.aspectRatio ?? '16:9';
  const preset = resolutionForAspectRatio(aspectRatio);
  const width = params.width ?? preset.width;
  const height = params.height ?? preset.height;
  const fps = params.fps ?? 30;

  return {
    formatVersion: NARRATIVE_FORMAT_VERSION,
    id: params.id ?? createId('proj'),
    name: params.name.trim() || 'Proyecto sin título',
    description: params.description?.trim() ?? '',
    createdAt: now,
    updatedAt: now,
    workMode: 'creator',
    settings: {
      width,
      height,
      fps,
      aspectRatio,
      sampleRate: 48000,
      backgroundColor: '#000000',
      proxyResolution: '540p',
      proxyQuality: 'fast',
      useProxiesInPreview: true,
    },
    media: [],
    tracks: [
      {
        id: 'trk_v1',
        name: 'Video 1',
        type: 'video',
        order: 0,
        locked: false,
        hidden: false,
        muted: false,
        volume: 1,
      },
      {
        id: 'trk_t1',
        name: 'Texto 1',
        type: 'text',
        order: 1,
        locked: false,
        hidden: false,
        muted: false,
        volume: 1,
      },
      {
        id: 'trk_a1',
        name: 'Audio 1',
        type: 'audio',
        order: 2,
        locked: false,
        hidden: false,
        muted: false,
        volume: 1,
      },
    ],
    clips: [],
    markers: [],
    scene3d: defaultScene3DState(),
    nodeGraph: createDefaultNodeGraph(),
    metadata: {
      appVersion: '0.3.0',
      lastSavedBy: 'Narrative Editor',
    },
  };
}

export function roundTime(sec: number): number {
  return Math.round(sec * 1000) / 1000;
}

export function getProjectTotalDuration(project: NarrativeProject): number {
  let maxEnd = 0;
  for (const clip of project.clips) {
    const end = clip.startSec + clip.durationSec;
    if (end > maxEnd) maxEnd = end;
  }
  return roundTime(maxEnd);
}

export function snapTime(
  candidateSec: number,
  project: NarrativeProject,
  playheadSec: number,
  excludeClipId?: string,
  thresholdSec = 0.2
): { snappedSec: number; snappedTo: number | null } {
  const targets: number[] = [0, playheadSec];
  for (const c of project.clips) {
    if (c.id === excludeClipId) continue;
    targets.push(c.startSec, c.startSec + c.durationSec);
  }
  for (const m of project.markers) {
    targets.push(m.timeSec);
  }

  let best = candidateSec;
  let bestDist = thresholdSec;
  let snappedTo: number | null = null;

  for (const t of targets) {
    const dist = Math.abs(candidateSec - t);
    if (dist <= bestDist) {
      bestDist = dist;
      best = t;
      snappedTo = t;
    }
  }

  return { snappedSec: Math.max(0, roundTime(best)), snappedTo };
}

export function findAvailableStartOnTrack(
  project: NarrativeProject,
  trackId: string,
  preferredStartSec: number
): number {
  const trackClips = project.clips
    .filter((c) => c.trackId === trackId)
    .sort((a, b) => a.startSec - b.startSec);

  if (trackClips.length === 0) return Math.max(0, roundTime(preferredStartSec));

  const lastEnd = trackClips.reduce(
    (acc, c) => Math.max(acc, c.startSec + c.durationSec),
    0
  );
  const collides = trackClips.some(
    (c) => preferredStartSec >= c.startSec && preferredStartSec < c.startSec + c.durationSec
  );
  return roundTime(collides ? lastEnd : Math.max(0, preferredStartSec));
}

import {
  clamp,
  isAudioBusAudible,
  normalizeAudioProcessingConfig,
  type EvaluatedAudioProcessing,
} from '../editing/evaluation';
import type {
  AudioBusConfig,
  NodePortSpec,
  ParametricEqBand,
  ProjectSettings,
} from '../types';
import {
  applyBiquadHighPassPcm,
  applyBiquadLowPassPcm,
  applyBiquadPeakingEqPcm,
  applyBrickwallLimiterPcm,
  applyCompressorPcm,
  applyGainPcm,
  applySidechainDuckingPcm,
  createSilentPcm,
  dbToLinear,
  DEFAULT_MASTER_LIMITER_CEILING_DB,
  mixMasterBusPcm,
  type AudioBufferPcm,
} from './audioDsp';
import {
  applyLoudnessNormalizationPcm,
  applyMultibandCompressorPcm,
  applyMultiTapEchoPcm,
  applyNoiseGatePcm,
  applyParametricEqPcm,
  applyStereoPanPcm,
  buildDelayTapSchedule,
  buildReverbTapSchedule,
  compileMultiTapEchoFfmpeg,
  computeStereoPanGains,
} from './audioProDsp';
import type { OperatorCapabilities, OperatorParamSchema } from './types';

export type AudioOperatorId =
  | 'audio_gain'
  | 'audio_pan'
  | 'audio_highpass'
  | 'audio_noise_gate'
  | 'audio_eq_3band'
  | 'audio_parametric_eq'
  | 'audio_denoise'
  | 'audio_compressor'
  | 'audio_multiband_compressor'
  | 'audio_limiter'
  | 'audio_delay'
  | 'audio_reverb'
  | 'audio_loudness_norm'
  | 'audio_auto_ducking'
  | 'audio_master_limiter';

export interface AudioOperatorCpuContext {
  input: AudioBufferPcm;
  sidechain?: AudioBufferPcm;
  params: Record<string, number | string | boolean>;
}

export interface AudioOperatorDefinition {
  id: AudioOperatorId;
  version: string;
  label: string;
  category: 'audio';
  description: string;
  inputs: NodePortSpec[];
  outputs: NodePortSpec[];
  params: OperatorParamSchema[];
  defaultParams: Record<string, number | string | boolean>;
  capabilities: OperatorCapabilities;
  /** Discloses transparently when real-time preview uses an approximation vs FFmpeg export */
  previewApproximation?: boolean;
  approximationNote?: string;
  validateParams: (
    params: Record<string, number | string | boolean>,
    ownerLabel?: string
  ) => string[];
  applyCpu: (ctx: AudioOperatorCpuContext) => AudioBufferPcm;
  compileFfmpegFilter: (params: Record<string, number | string | boolean>) => string | null;
}

export interface WebAudioClipDspSpec {
  clipGainLinear: number;
  pan: number;
  panLeftGain: number;
  panRightGain: number;
  highPassHz: number;
  highPassQ: number;
  noiseGateEnabled: boolean;
  noiseGateThresholdDb: number;
  noiseGateRangeDb: number;
  eqLowHz: number;
  eqLowQ: number;
  eqLowDb: number;
  eqMidHz: number;
  eqMidQ: number;
  eqMidDb: number;
  eqHighHz: number;
  eqHighQ: number;
  eqHighDb: number;
  parametricBands: ParametricEqBand[];
  denoiseCutoffHz: number;
  compressorEnabled: boolean;
  compressorThresholdDb: number;
  compressorRatio: number;
  compressorKneeDb: number;
  compressorAttackSec: number;
  compressorReleaseSec: number;
  multibandEnabled: boolean;
  multibandLowCrossHz: number;
  multibandHighCrossHz: number;
  limiterEnabled: boolean;
  limiterThresholdDb: number;
  limiterRatio: number;
  limiterAttackSec: number;
  limiterReleaseSec: number;
  delayEnabled: boolean;
  delayTimeSec: number;
  delayFeedback: number;
  delayMix: number;
  reverbEnabled: boolean;
  reverbRoomSize: number;
  reverbDecaySec: number;
  reverbMix: number;
  normalizeEnabled: boolean;
  normalizeGainLinear: number;
  duckingAttackSec: number;
  duckingReleaseSec: number;
}

export interface WebAudioMasterLimiterSpec {
  enabled: boolean;
  ceilingDb: number;
  thresholdDb: number;
  kneeDb: number;
  ratio: number;
  attackSec: number;
  releaseSec: number;
}

/**
 * Canonical processing order shared by CPU Reference, Web Audio Preview, and FFmpeg Export.
 */
export const AUDIO_OPERATOR_PIPELINE_ORDER: readonly AudioOperatorId[] = [
  'audio_gain',
  'audio_pan',
  'audio_highpass',
  'audio_noise_gate',
  'audio_eq_3band',
  'audio_parametric_eq',
  'audio_denoise',
  'audio_compressor',
  'audio_multiband_compressor',
  'audio_limiter',
  'audio_delay',
  'audio_reverb',
  'audio_loudness_norm',
  'audio_auto_ducking',
  'audio_master_limiter',
] as const;

export const AUDIO_EQ_FREQUENCIES_HZ = {
  low: 120,
  mid: 1000,
  high: 8000,
  q: 1.0,
} as const;

export const CLIP_LIMITER_CEILING_DB = -0.5;

function defaultsFromSchema(
  schema: OperatorParamSchema[]
): Record<string, number | string | boolean> {
  const out: Record<string, number | string | boolean> = {};
  for (const f of schema) {
    out[f.key] = f.defaultValue;
  }
  return out;
}

function validateBySchema(
  schema: OperatorParamSchema[],
  params: Record<string, number | string | boolean>,
  ownerLabel: string
): string[] {
  const errors: string[] = [];
  for (const field of schema) {
    const val = params[field.key];
    if (val === undefined) continue;
    if (field.kind === 'number') {
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        errors.push(`Parámetro "${field.label}" de "${ownerLabel}" debe ser numérico.`);
        continue;
      }
      if (field.min !== undefined && val < field.min) {
        errors.push(`"${field.label}" de "${ownerLabel}" (${val}) es menor que ${field.min}.`);
      }
      if (field.max !== undefined && val > field.max) {
        errors.push(`"${field.label}" de "${ownerLabel}" (${val}) supera ${field.max}.`);
      }
    } else if (field.kind === 'boolean') {
      if (typeof val !== 'boolean') {
        errors.push(`Parámetro "${field.label}" de "${ownerLabel}" debe ser booleano.`);
      }
    }
  }
  return errors;
}

export function compileParametricEqFfmpeg(bands: ParametricEqBand[]): string | null {
  const parts: string[] = [];
  for (const band of bands.slice(0, 6)) {
    if (!band.enabled || Math.abs(band.gainDb) < 0.15) continue;
    const freq = Math.round(clamp(band.frequencyHz, 20, 20000));
    const gain = clamp(band.gainDb, -18, 18).toFixed(2);
    const q = clamp(band.q, 0.3, 10).toFixed(3);
    if (band.type === 'lowshelf') {
      parts.push(`lowshelf=f=${freq}:t=q:w=${q}:g=${gain}`);
    } else if (band.type === 'highshelf') {
      parts.push(`highshelf=f=${freq}:t=q:w=${q}:g=${gain}`);
    } else {
      parts.push(`equalizer=f=${freq}:t=q:w=${q}:g=${gain}`);
    }
  }
  return parts.length > 0 ? parts.join(',') : null;
}

function parseParametricBandsFromParams(
  params: Record<string, number | string | boolean>
): ParametricEqBand[] {
  if (typeof params.bandsJson === 'string' && params.bandsJson.trim().length > 0) {
    try {
      const parsed = JSON.parse(params.bandsJson);
      if (Array.isArray(parsed)) {
        return parsed.slice(0, 6).map((b, idx) => ({
          id: typeof b?.id === 'string' ? b.id : `band_${idx + 1}`,
          enabled: b?.enabled !== false,
          type:
            b?.type === 'lowshelf' || b?.type === 'highshelf' ? b.type : 'peaking',
          frequencyHz: clamp(Number(b?.frequencyHz ?? 1000), 20, 20000),
          gainDb: clamp(Number(b?.gainDb ?? 0), -18, 18),
          q: clamp(Number(b?.q ?? 1.0), 0.3, 10),
        }));
      }
    } catch {
      return [];
    }
  }
  const gainDb = clamp(Number(params.gainDb ?? 0), -18, 18);
  if (Math.abs(gainDb) < 0.15) return [];
  const rawType = String(params.bandType ?? 'peaking');
  return [
    {
      id: 'band_1',
      enabled: true,
      type:
        rawType === 'lowshelf' || rawType === 'highshelf' ? rawType : 'peaking',
      frequencyHz: clamp(Number(params.frequencyHz ?? 1000), 20, 20000),
      gainDb,
      q: clamp(Number(params.q ?? 1.0), 0.3, 10),
    },
  ];
}

const gainSchema: OperatorParamSchema[] = [
  { key: 'gain', label: 'Ganancia lineal', kind: 'number', defaultValue: 1, min: 0, max: 4, step: 0.05, animatable: true, exportAnimatable: true },
];

const panSchema: OperatorParamSchema[] = [
  { key: 'pan', label: 'Paneo estéreo (-1 L .. +1 R)', kind: 'number', defaultValue: 0, min: -1, max: 1, step: 0.05, animatable: true, exportAnimatable: true },
];

const highPassSchema: OperatorParamSchema[] = [
  { key: 'frequencyHz', label: 'Frecuencia corte (Hz)', kind: 'number', defaultValue: 0, min: 0, max: 500, step: 10, animatable: false, exportAnimatable: false },
];

const noiseGateSchema: OperatorParamSchema[] = [
  { key: 'enabled', label: 'Puerta de ruido activa', kind: 'boolean', defaultValue: false, animatable: false, exportAnimatable: false },
  { key: 'thresholdDb', label: 'Umbral (dBFS)', kind: 'number', defaultValue: -45, min: -80, max: -10, step: 1, animatable: false, exportAnimatable: false },
  { key: 'rangeDb', label: 'Atenuación máxima (dB)', kind: 'number', defaultValue: -36, min: -80, max: -3, step: 1, animatable: false, exportAnimatable: false },
  { key: 'attackMs', label: 'Ataque (ms)', kind: 'number', defaultValue: 5, min: 1, max: 100, step: 1, animatable: false, exportAnimatable: false },
  { key: 'releaseMs', label: 'Liberación (ms)', kind: 'number', defaultValue: 120, min: 20, max: 1000, step: 10, animatable: false, exportAnimatable: false },
];

const eq3BandSchema: OperatorParamSchema[] = [
  { key: 'eqLowDb', label: 'Graves 120 Hz (dB)', kind: 'number', defaultValue: 0, min: -12, max: 12, step: 0.5, animatable: false, exportAnimatable: false },
  { key: 'eqMidDb', label: 'Medios 1 kHz (dB)', kind: 'number', defaultValue: 0, min: -12, max: 12, step: 0.5, animatable: false, exportAnimatable: false },
  { key: 'eqHighDb', label: 'Agudos 8 kHz (dB)', kind: 'number', defaultValue: 0, min: -12, max: 12, step: 0.5, animatable: false, exportAnimatable: false },
];

const parametricEqSchema: OperatorParamSchema[] = [
  { key: 'bandType', label: 'Tipo de banda', kind: 'enum', defaultValue: 'peaking', options: [
    { value: 'peaking', label: 'Campana (Peaking)' },
    { value: 'lowshelf', label: 'Low-Shelf' },
    { value: 'highshelf', label: 'High-Shelf' },
  ], animatable: false, exportAnimatable: false },
  { key: 'frequencyHz', label: 'Frecuencia (Hz)', kind: 'number', defaultValue: 1000, min: 20, max: 20000, step: 10, animatable: false, exportAnimatable: false },
  { key: 'gainDb', label: 'Ganancia (dB)', kind: 'number', defaultValue: 0, min: -18, max: 18, step: 0.5, animatable: false, exportAnimatable: false },
  { key: 'q', label: 'Factor Q', kind: 'number', defaultValue: 1.0, min: 0.3, max: 10, step: 0.1, animatable: false, exportAnimatable: false },
];

const denoiseSchema: OperatorParamSchema[] = [
  { key: 'amount', label: 'Reducción de ruido', kind: 'number', defaultValue: 0, min: 0, max: 1, step: 0.05, animatable: false, exportAnimatable: false },
];

const compressorSchema: OperatorParamSchema[] = [
  { key: 'enabled', label: 'Activo', kind: 'boolean', defaultValue: false, animatable: false, exportAnimatable: false },
  { key: 'thresholdDb', label: 'Umbral (dBFS)', kind: 'number', defaultValue: -18, min: -40, max: -2, step: 1, animatable: false, exportAnimatable: false },
  { key: 'ratio', label: 'Ratio', kind: 'number', defaultValue: 4, min: 1.5, max: 12, step: 0.5, animatable: false, exportAnimatable: false },
  { key: 'attackMs', label: 'Ataque (ms)', kind: 'number', defaultValue: 10, min: 1, max: 200, step: 1, animatable: false, exportAnimatable: false },
  { key: 'releaseMs', label: 'Liberación (ms)', kind: 'number', defaultValue: 120, min: 20, max: 1000, step: 10, animatable: false, exportAnimatable: false },
];

const multibandCompressorSchema: OperatorParamSchema[] = [
  { key: 'enabled', label: 'Compresor multibanda activo', kind: 'boolean', defaultValue: false, animatable: false, exportAnimatable: false },
  { key: 'lowCrossHz', label: 'Cruce Graves/Medios (Hz)', kind: 'number', defaultValue: 200, min: 80, max: 500, step: 10, animatable: false, exportAnimatable: false },
  { key: 'highCrossHz', label: 'Cruce Medios/Agudos (Hz)', kind: 'number', defaultValue: 3000, min: 1500, max: 8000, step: 100, animatable: false, exportAnimatable: false },
  { key: 'lowThresholdDb', label: 'Umbral Graves (dBFS)', kind: 'number', defaultValue: -20, min: -40, max: -2, step: 1, animatable: false, exportAnimatable: false },
  { key: 'lowRatio', label: 'Ratio Graves', kind: 'number', defaultValue: 3, min: 1.5, max: 12, step: 0.5, animatable: false, exportAnimatable: false },
  { key: 'midThresholdDb', label: 'Umbral Medios (dBFS)', kind: 'number', defaultValue: -18, min: -40, max: -2, step: 1, animatable: false, exportAnimatable: false },
  { key: 'midRatio', label: 'Ratio Medios', kind: 'number', defaultValue: 3, min: 1.5, max: 12, step: 0.5, animatable: false, exportAnimatable: false },
  { key: 'highThresholdDb', label: 'Umbral Agudos (dBFS)', kind: 'number', defaultValue: -22, min: -40, max: -2, step: 1, animatable: false, exportAnimatable: false },
  { key: 'highRatio', label: 'Ratio Agudos', kind: 'number', defaultValue: 3, min: 1.5, max: 12, step: 0.5, animatable: false, exportAnimatable: false },
];

const limiterSchema: OperatorParamSchema[] = [
  { key: 'enabled', label: 'Activo', kind: 'boolean', defaultValue: false, animatable: false, exportAnimatable: false },
  { key: 'ceilingDb', label: 'Techo (dBFS)', kind: 'number', defaultValue: CLIP_LIMITER_CEILING_DB, min: -6, max: -0.1, step: 0.1, animatable: false, exportAnimatable: false },
];

const delaySchema: OperatorParamSchema[] = [
  { key: 'enabled', label: 'Delay activo', kind: 'boolean', defaultValue: false, animatable: false, exportAnimatable: false },
  { key: 'delayTimeMs', label: 'Tiempo (ms)', kind: 'number', defaultValue: 220, min: 20, max: 1000, step: 10, animatable: false, exportAnimatable: false },
  { key: 'feedback', label: 'Feedback', kind: 'number', defaultValue: 0.35, min: 0, max: 0.75, step: 0.05, animatable: false, exportAnimatable: false },
  { key: 'mix', label: 'Mezcla Wet', kind: 'number', defaultValue: 0.25, min: 0, max: 1, step: 0.05, animatable: false, exportAnimatable: false },
];

const reverbSchema: OperatorParamSchema[] = [
  { key: 'enabled', label: 'Reverb activa', kind: 'boolean', defaultValue: false, animatable: false, exportAnimatable: false },
  { key: 'roomSize', label: 'Tamaño de sala', kind: 'number', defaultValue: 0.45, min: 0.1, max: 1, step: 0.05, animatable: false, exportAnimatable: false },
  { key: 'decaySec', label: 'Decaimiento (s)', kind: 'number', defaultValue: 1.2, min: 0.2, max: 4, step: 0.1, animatable: false, exportAnimatable: false },
  { key: 'mix', label: 'Mezcla Wet', kind: 'number', defaultValue: 0.25, min: 0, max: 1, step: 0.05, animatable: false, exportAnimatable: false },
];

const loudnessNormSchema: OperatorParamSchema[] = [
  { key: 'enabled', label: 'Normalización LUFS activa', kind: 'boolean', defaultValue: false, animatable: false, exportAnimatable: false },
  { key: 'targetLufs', label: 'Objetivo (LUFS)', kind: 'number', defaultValue: -14, min: -24, max: -9, step: 0.5, animatable: false, exportAnimatable: false },
  { key: 'truePeakDb', label: 'Techo True Peak (dBTP)', kind: 'number', defaultValue: -1.0, min: -3, max: -0.1, step: 0.1, animatable: false, exportAnimatable: false },
];

const autoDuckingSchema: OperatorParamSchema[] = [
  { key: 'enabled', label: 'Auto-Ducking activo', kind: 'boolean', defaultValue: false, animatable: false, exportAnimatable: false },
  { key: 'thresholdDb', label: 'Umbral sidechain (dBFS)', kind: 'number', defaultValue: -28, min: -50, max: -4, step: 1, animatable: false, exportAnimatable: false },
  { key: 'ratio', label: 'Ratio ducking', kind: 'number', defaultValue: 6, min: 1.5, max: 20, step: 0.5, animatable: false, exportAnimatable: false },
  { key: 'attackMs', label: 'Ataque (ms)', kind: 'number', defaultValue: 20, min: 1, max: 500, step: 5, animatable: false, exportAnimatable: false },
  { key: 'releaseMs', label: 'Liberación (ms)', kind: 'number', defaultValue: 250, min: 20, max: 2000, step: 10, animatable: false, exportAnimatable: false },
];

const masterLimiterSchema: OperatorParamSchema[] = [
  { key: 'enabled', label: 'Protección anti-clipping', kind: 'boolean', defaultValue: true, animatable: false, exportAnimatable: false },
  { key: 'ceilingDb', label: 'Techo maestro (dBFS)', kind: 'number', defaultValue: DEFAULT_MASTER_LIMITER_CEILING_DB, min: -6, max: -0.1, step: 0.1, animatable: false, exportAnimatable: false },
];

/**
 * Single authoritative Audio Operator Registry (15 pro audio operators)
 * shared by CPU reference, Web Audio preview, and FFmpeg export filtergraph compilation.
 */
export const AUDIO_OPERATOR_REGISTRY: Record<AudioOperatorId, AudioOperatorDefinition> = {
  audio_gain: {
    id: 'audio_gain',
    version: '1.0.0',
    label: 'Ganancia de Audio',
    category: 'audio',
    description: 'Ajusta el nivel lineal de amplitud del clip antes de la cadena DSP.',
    inputs: [{ name: 'in', label: 'Audio In', dataType: 'audio', required: true }],
    outputs: [{ name: 'out', label: 'Audio Out', dataType: 'audio' }],
    params: gainSchema,
    defaultParams: defaultsFromSchema(gainSchema),
    capabilities: {
      gpu: false,
      tiled: true,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, owner = 'Ganancia de Audio') => validateBySchema(gainSchema, params, owner),
    applyCpu: ({ input, params }) => applyGainPcm(input, clamp(Number(params.gain ?? 1), 0, 4)),
    compileFfmpegFilter: (params) => {
      const g = clamp(Number(params.gain ?? 1), 0, 4);
      return `volume=${g.toFixed(4)}`;
    },
  },

  audio_pan: {
    id: 'audio_pan',
    version: '1.0.0',
    label: 'Paneo Estéreo (Equal-Power)',
    category: 'audio',
    description: 'Balance estéreo equal-power con unidad exacta en centro (pan=0) y soporte para automatización por keyframes.',
    inputs: [{ name: 'in', label: 'Audio In', dataType: 'audio', required: true }],
    outputs: [{ name: 'out', label: 'Audio Out', dataType: 'audio' }],
    params: panSchema,
    defaultParams: defaultsFromSchema(panSchema),
    capabilities: {
      gpu: false,
      tiled: true,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, owner = 'Paneo Estéreo') => validateBySchema(panSchema, params, owner),
    applyCpu: ({ input, params }) => applyStereoPanPcm(input, clamp(Number(params.pan ?? 0), -1, 1)),
    compileFfmpegFilter: (params) => {
      const pan = clamp(Number(params.pan ?? 0), -1, 1);
      if (Math.abs(pan) < 0.005) return null;
      const { left, right } = computeStereoPanGains(pan);
      return `pan=stereo|c0=${left.toFixed(5)}*c0|c1=${right.toFixed(5)}*c1`;
    },
  },

  audio_highpass: {
    id: 'audio_highpass',
    version: '1.0.0',
    label: 'Filtro Paso-Alto (HPF)',
    category: 'audio',
    description: 'Filtro Butterworth de 2º orden (Q=0.7071) para eliminar retumbes subgraves.',
    inputs: [{ name: 'in', label: 'Audio In', dataType: 'audio', required: true }],
    outputs: [{ name: 'out', label: 'Audio Out', dataType: 'audio' }],
    params: highPassSchema,
    defaultParams: defaultsFromSchema(highPassSchema),
    capabilities: {
      gpu: false,
      tiled: true,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, owner = 'Filtro Paso-Alto') => validateBySchema(highPassSchema, params, owner),
    applyCpu: ({ input, params }) => {
      const hz = clamp(Number(params.frequencyHz ?? 0), 0, 500);
      return hz >= 20 ? applyBiquadHighPassPcm(input, hz, Math.SQRT1_2) : input;
    },
    compileFfmpegFilter: (params) => {
      const hz = clamp(Number(params.frequencyHz ?? 0), 0, 500);
      return hz >= 20 ? `highpass=f=${Math.round(hz)}:p=2` : null;
    },
  },

  audio_noise_gate: {
    id: 'audio_noise_gate',
    version: '1.0.0',
    label: 'Puerta de Ruido (Noise Gate)',
    category: 'audio',
    description: 'Puerta descendente RMS estéreo (agate) para silenciar piso de ruido entre frases.',
    inputs: [{ name: 'in', label: 'Audio In', dataType: 'audio', required: true }],
    outputs: [{ name: 'out', label: 'Audio Out', dataType: 'audio' }],
    params: noiseGateSchema,
    defaultParams: defaultsFromSchema(noiseGateSchema),
    capabilities: {
      gpu: false,
      tiled: false,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    previewApproximation: true,
    approximationNote:
      'La exportación FFmpeg aplica puerta RMS exacta (agate); la previsualización Web Audio atenúa pasajes bajo umbral mediante detector de nivel.',
    validateParams: (params, owner = 'Puerta de Ruido') => validateBySchema(noiseGateSchema, params, owner),
    applyCpu: ({ input, params }) => {
      if (!params.enabled) return input;
      return applyNoiseGatePcm(input, {
        thresholdDb: clamp(Number(params.thresholdDb ?? -45), -80, -10),
        rangeDb: clamp(Number(params.rangeDb ?? -36), -80, -3),
        attackMs: clamp(Number(params.attackMs ?? 5), 1, 100),
        releaseMs: clamp(Number(params.releaseMs ?? 120), 20, 1000),
      });
    },
    compileFfmpegFilter: (params) => {
      if (!params.enabled) return null;
      const thLin = clamp(dbToLinear(clamp(Number(params.thresholdDb ?? -45), -80, -10)), 0.0001, 1);
      const rangeLin = clamp(dbToLinear(clamp(Number(params.rangeDb ?? -36), -80, -3)), 0.0001, 1);
      const attack = clamp(Number(params.attackMs ?? 5), 1, 100);
      const release = clamp(Number(params.releaseMs ?? 120), 20, 1000);
      return `agate=mode=downward:threshold=${thLin.toFixed(6)}:range=${rangeLin.toFixed(6)}:ratio=9:attack=${attack.toFixed(1)}:release=${release.toFixed(1)}:knee=1:detection=rms:link=average:makeup=1`;
    },
  },

  audio_eq_3band: {
    id: 'audio_eq_3band',
    version: '1.0.0',
    label: 'Ecualizador 3 Bandas (Peaking RBJ)',
    category: 'audio',
    description: 'EQ paramétrico peaking (Q=1.0) en 120 Hz, 1 kHz y 8 kHz compartido entre visor y FFmpeg.',
    inputs: [{ name: 'in', label: 'Audio In', dataType: 'audio', required: true }],
    outputs: [{ name: 'out', label: 'Audio Out', dataType: 'audio' }],
    params: eq3BandSchema,
    defaultParams: defaultsFromSchema(eq3BandSchema),
    capabilities: {
      gpu: false,
      tiled: true,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, owner = 'Ecualizador 3 Bandas') => validateBySchema(eq3BandSchema, params, owner),
    applyCpu: ({ input, params }) => {
      let cur = input;
      const low = clamp(Number(params.eqLowDb ?? 0), -12, 12);
      const mid = clamp(Number(params.eqMidDb ?? 0), -12, 12);
      const high = clamp(Number(params.eqHighDb ?? 0), -12, 12);
      if (Math.abs(low) >= 0.2) {
        cur = applyBiquadPeakingEqPcm(cur, AUDIO_EQ_FREQUENCIES_HZ.low, low, AUDIO_EQ_FREQUENCIES_HZ.q);
      }
      if (Math.abs(mid) >= 0.2) {
        cur = applyBiquadPeakingEqPcm(cur, AUDIO_EQ_FREQUENCIES_HZ.mid, mid, AUDIO_EQ_FREQUENCIES_HZ.q);
      }
      if (Math.abs(high) >= 0.2) {
        cur = applyBiquadPeakingEqPcm(cur, AUDIO_EQ_FREQUENCIES_HZ.high, high, AUDIO_EQ_FREQUENCIES_HZ.q);
      }
      return cur;
    },
    compileFfmpegFilter: (params) => {
      const parts: string[] = [];
      const low = clamp(Number(params.eqLowDb ?? 0), -12, 12);
      const mid = clamp(Number(params.eqMidDb ?? 0), -12, 12);
      const high = clamp(Number(params.eqHighDb ?? 0), -12, 12);
      if (Math.abs(low) >= 0.2) {
        parts.push(`equalizer=f=${AUDIO_EQ_FREQUENCIES_HZ.low}:t=q:w=${AUDIO_EQ_FREQUENCIES_HZ.q}:g=${low.toFixed(2)}`);
      }
      if (Math.abs(mid) >= 0.2) {
        parts.push(`equalizer=f=${AUDIO_EQ_FREQUENCIES_HZ.mid}:t=q:w=${AUDIO_EQ_FREQUENCIES_HZ.q}:g=${mid.toFixed(2)}`);
      }
      if (Math.abs(high) >= 0.2) {
        parts.push(`equalizer=f=${AUDIO_EQ_FREQUENCIES_HZ.high}:t=q:w=${AUDIO_EQ_FREQUENCIES_HZ.q}:g=${high.toFixed(2)}`);
      }
      return parts.length > 0 ? parts.join(',') : null;
    },
  },

  audio_parametric_eq: {
    id: 'audio_parametric_eq',
    version: '1.0.0',
    label: 'EQ Paramétrico Multibanda (6 Bandas)',
    category: 'audio',
    description: 'Hasta 6 bandas configurables (Peaking, Low-Shelf, High-Shelf) con frecuencia, ganancia y Q exactos en CPU, Web Audio y FFmpeg.',
    inputs: [{ name: 'in', label: 'Audio In', dataType: 'audio', required: true }],
    outputs: [{ name: 'out', label: 'Audio Out', dataType: 'audio' }],
    params: parametricEqSchema,
    defaultParams: defaultsFromSchema(parametricEqSchema),
    capabilities: {
      gpu: false,
      tiled: true,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, owner = 'EQ Paramétrico Multibanda') =>
      validateBySchema(parametricEqSchema, params, owner),
    applyCpu: ({ input, params }) => {
      const bands = parseParametricBandsFromParams(params);
      return bands.length > 0 ? applyParametricEqPcm(input, bands) : input;
    },
    compileFfmpegFilter: (params) => {
      const bands = parseParametricBandsFromParams(params);
      return compileParametricEqFfmpeg(bands);
    },
  },

  audio_denoise: {
    id: 'audio_denoise',
    version: '1.0.0',
    label: 'Reducción de Ruido',
    category: 'audio',
    description: 'Reducción espectral FFT (afftdn) en exportación FFmpeg con aproximación paso-bajo en previsualización en vivo.',
    inputs: [{ name: 'in', label: 'Audio In', dataType: 'audio', required: true }],
    outputs: [{ name: 'out', label: 'Audio Out', dataType: 'audio' }],
    params: denoiseSchema,
    defaultParams: defaultsFromSchema(denoiseSchema),
    capabilities: {
      gpu: false,
      tiled: true,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    previewApproximation: true,
    approximationNote:
      'La previsualización Web Audio aplica una atenuación suave de altas frecuencias; la exportación FFmpeg aplica reducción espectral real (afftdn).',
    validateParams: (params, owner = 'Reducción de Ruido') => validateBySchema(denoiseSchema, params, owner),
    applyCpu: ({ input, params }) => {
      const amount = clamp(Number(params.amount ?? 0), 0, 1);
      if (amount <= 0.02) return input;
      const cutoff = Math.max(5500, 18000 - amount * 11500);
      return applyBiquadLowPassPcm(input, cutoff, Math.SQRT1_2);
    },
    compileFfmpegFilter: (params) => {
      const amount = clamp(Number(params.amount ?? 0), 0, 1);
      if (amount <= 0.02) return null;
      const nr = clamp(4 + amount * 20, 4, 24);
      return `afftdn=nr=${nr.toFixed(1)}:nf=-40`;
    },
  },

  audio_compressor: {
    id: 'audio_compressor',
    version: '1.0.0',
    label: 'Compresor Dinámico RMS',
    category: 'audio',
    description: 'Compresor RMS estéreo con hard-knee (knee=1), ataque 10 ms y liberación 120 ms sin makeup oculto.',
    inputs: [{ name: 'in', label: 'Audio In', dataType: 'audio', required: true }],
    outputs: [{ name: 'out', label: 'Audio Out', dataType: 'audio' }],
    params: compressorSchema,
    defaultParams: defaultsFromSchema(compressorSchema),
    capabilities: {
      gpu: false,
      tiled: false,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, owner = 'Compresor Dinámico') => validateBySchema(compressorSchema, params, owner),
    applyCpu: ({ input, params }) => {
      if (!params.enabled) return input;
      return applyCompressorPcm(input, {
        thresholdDb: clamp(Number(params.thresholdDb ?? -18), -40, -2),
        ratio: clamp(Number(params.ratio ?? 4), 1.5, 12),
        attackMs: clamp(Number(params.attackMs ?? 10), 1, 200),
        releaseMs: clamp(Number(params.releaseMs ?? 120), 20, 1000),
      });
    },
    compileFfmpegFilter: (params) => {
      if (!params.enabled) return null;
      const thLin = clamp(dbToLinear(clamp(Number(params.thresholdDb ?? -18), -40, -2)), 0.001, 1);
      const ratio = clamp(Number(params.ratio ?? 4), 1.5, 12);
      const attack = clamp(Number(params.attackMs ?? 10), 1, 200);
      const release = clamp(Number(params.releaseMs ?? 120), 20, 1000);
      return `acompressor=threshold=${thLin.toFixed(6)}:ratio=${ratio.toFixed(2)}:attack=${attack.toFixed(1)}:release=${release.toFixed(1)}:knee=1:detection=rms:link=average:makeup=1`;
    },
  },

  audio_multiband_compressor: {
    id: 'audio_multiband_compressor',
    version: '1.0.0',
    label: 'Compresor Multibanda (3 Bandas LR4)',
    category: 'audio',
    description: 'Crossover Linkwitz-Riley de 4º orden (acrossover) en Graves, Medios y Agudos con compresor RMS independiente por banda.',
    inputs: [{ name: 'in', label: 'Audio In', dataType: 'audio', required: true }],
    outputs: [{ name: 'out', label: 'Audio Out', dataType: 'audio' }],
    params: multibandCompressorSchema,
    defaultParams: defaultsFromSchema(multibandCompressorSchema),
    capabilities: {
      gpu: false,
      tiled: false,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    previewApproximation: true,
    approximationNote:
      'La exportación FFmpeg y el motor CPU aplican crossover LR4 de 3 bandas (acrossover); la previsualización Web Audio utiliza compresión adaptativa de banda media para baja latencia.',
    validateParams: (params, owner = 'Compresor Multibanda') =>
      validateBySchema(multibandCompressorSchema, params, owner),
    applyCpu: ({ input, params }) => {
      if (!params.enabled) return input;
      const lowCrossHz = clamp(Number(params.lowCrossHz ?? 200), 80, 500);
      const highCrossHz = clamp(Math.max(lowCrossHz + 200, Number(params.highCrossHz ?? 3000)), 1500, 8000);
      return applyMultibandCompressorPcm(input, {
        lowCrossHz,
        highCrossHz,
        lowThresholdDb: clamp(Number(params.lowThresholdDb ?? -20), -40, -2),
        lowRatio: clamp(Number(params.lowRatio ?? 3), 1.5, 12),
        midThresholdDb: clamp(Number(params.midThresholdDb ?? -18), -40, -2),
        midRatio: clamp(Number(params.midRatio ?? 3), 1.5, 12),
        highThresholdDb: clamp(Number(params.highThresholdDb ?? -22), -40, -2),
        highRatio: clamp(Number(params.highRatio ?? 3), 1.5, 12),
      });
    },
    compileFfmpegFilter: (params) => {
      if (!params.enabled) return null;
      const lowCrossHz = Math.round(clamp(Number(params.lowCrossHz ?? 200), 80, 500));
      const highCrossHz = Math.round(
        clamp(Math.max(lowCrossHz + 200, Number(params.highCrossHz ?? 3000)), 1500, 8000)
      );
      return `acrossover=split=${lowCrossHz} ${highCrossHz}:order=4th`;
    },
  },

  audio_limiter: {
    id: 'audio_limiter',
    version: '1.0.0',
    label: 'Limitador de Pico',
    category: 'audio',
    description: 'Limitador lookahead sin auto-makeup para controlar picos individuales de clip.',
    inputs: [{ name: 'in', label: 'Audio In', dataType: 'audio', required: true }],
    outputs: [{ name: 'out', label: 'Audio Out', dataType: 'audio' }],
    params: limiterSchema,
    defaultParams: defaultsFromSchema(limiterSchema),
    capabilities: {
      gpu: false,
      tiled: false,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, owner = 'Limitador de Pico') => validateBySchema(limiterSchema, params, owner),
    applyCpu: ({ input, params }) => {
      if (!params.enabled) return input;
      return applyBrickwallLimiterPcm(input, {
        ceilingDb: clamp(Number(params.ceilingDb ?? CLIP_LIMITER_CEILING_DB), -6, -0.1),
        attackMs: 2,
        releaseMs: 50,
      });
    },
    compileFfmpegFilter: (params) => {
      if (!params.enabled) return null;
      const limitLin = clamp(
        dbToLinear(clamp(Number(params.ceilingDb ?? CLIP_LIMITER_CEILING_DB), -6, -0.1)),
        0.0625,
        0.99
      );
      return `alimiter=limit=${limitLin.toFixed(4)}:attack=2:release=50:level=0:asc=0`;
    },
  },

  audio_delay: {
    id: 'audio_delay',
    version: '1.0.0',
    label: 'Delay Multi-Tap',
    category: 'audio',
    description: 'Retardo multi-tap sincronizado entre CPU, Web Audio y FFmpeg aecho con control de tiempo, feedback y mezcla wet/dry.',
    inputs: [{ name: 'in', label: 'Audio In', dataType: 'audio', required: true }],
    outputs: [{ name: 'out', label: 'Audio Out', dataType: 'audio' }],
    params: delaySchema,
    defaultParams: defaultsFromSchema(delaySchema),
    capabilities: {
      gpu: false,
      tiled: false,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, owner = 'Delay Multi-Tap') => validateBySchema(delaySchema, params, owner),
    applyCpu: ({ input, params }) => {
      if (!params.enabled) return input;
      const mix = clamp(Number(params.mix ?? 0.25), 0, 1);
      if (mix <= 0.01) return input;
      const schedule = buildDelayTapSchedule(
        clamp(Number(params.delayTimeMs ?? 220), 20, 1000),
        clamp(Number(params.feedback ?? 0.35), 0, 0.75),
        mix
      );
      return applyMultiTapEchoPcm(input, schedule);
    },
    compileFfmpegFilter: (params) => {
      if (!params.enabled) return null;
      const mix = clamp(Number(params.mix ?? 0.25), 0, 1);
      if (mix <= 0.01) return null;
      const schedule = buildDelayTapSchedule(
        clamp(Number(params.delayTimeMs ?? 220), 20, 1000),
        clamp(Number(params.feedback ?? 0.35), 0, 0.75),
        mix
      );
      return compileMultiTapEchoFfmpeg(schedule);
    },
  },

  audio_reverb: {
    id: 'audio_reverb',
    version: '1.0.0',
    label: 'Reverberación Algorítmica',
    category: 'audio',
    description: 'Reflexiones tempranas y cola de sala con distribución de tiempos primos idéntica en CPU y FFmpeg aecho.',
    inputs: [{ name: 'in', label: 'Audio In', dataType: 'audio', required: true }],
    outputs: [{ name: 'out', label: 'Audio Out', dataType: 'audio' }],
    params: reverbSchema,
    defaultParams: defaultsFromSchema(reverbSchema),
    capabilities: {
      gpu: false,
      tiled: false,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, owner = 'Reverberación Algorítmica') => validateBySchema(reverbSchema, params, owner),
    applyCpu: ({ input, params }) => {
      if (!params.enabled) return input;
      const mix = clamp(Number(params.mix ?? 0.25), 0, 1);
      if (mix <= 0.01) return input;
      const schedule = buildReverbTapSchedule(
        clamp(Number(params.roomSize ?? 0.45), 0.1, 1),
        clamp(Number(params.decaySec ?? 1.2), 0.2, 4),
        mix
      );
      return applyMultiTapEchoPcm(input, schedule);
    },
    compileFfmpegFilter: (params) => {
      if (!params.enabled) return null;
      const mix = clamp(Number(params.mix ?? 0.25), 0, 1);
      if (mix <= 0.01) return null;
      const schedule = buildReverbTapSchedule(
        clamp(Number(params.roomSize ?? 0.45), 0.1, 1),
        clamp(Number(params.decaySec ?? 1.2), 0.2, 4),
        mix
      );
      return compileMultiTapEchoFfmpeg(schedule);
    },
  },

  audio_loudness_norm: {
    id: 'audio_loudness_norm',
    version: '1.0.0',
    label: 'Normalización de Sonoridad (LUFS / EBU R128)',
    category: 'audio',
    description: 'Normalización conforme a ITU-R BS.1770-4 / EBU R128 (loudnorm) con control de techo True Peak (dBTP).',
    inputs: [{ name: 'in', label: 'Audio In', dataType: 'audio', required: true }],
    outputs: [{ name: 'out', label: 'Audio Out', dataType: 'audio' }],
    params: loudnessNormSchema,
    defaultParams: defaultsFromSchema(loudnessNormSchema),
    capabilities: {
      gpu: false,
      tiled: false,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    previewApproximation: true,
    approximationNote:
      'La exportación FFmpeg aplica loudnorm ITU-R BS.1770-4 completo; la previsualización Web Audio aplica la ganancia compensatoria medida (normalizeGainDb).',
    validateParams: (params, owner = 'Normalización de Sonoridad') =>
      validateBySchema(loudnessNormSchema, params, owner),
    applyCpu: ({ input, params }) => {
      if (!params.enabled) return input;
      return applyLoudnessNormalizationPcm(input, {
        targetLufs: clamp(Number(params.targetLufs ?? -14), -24, -9),
        truePeakDb: clamp(Number(params.truePeakDb ?? -1.0), -3, -0.1),
      }).buffer;
    },
    compileFfmpegFilter: (params) => {
      if (!params.enabled) return null;
      const target = clamp(Number(params.targetLufs ?? -14), -24, -9);
      const tp = clamp(Number(params.truePeakDb ?? -1.0), -3, -0.1);
      return `loudnorm=I=${target.toFixed(1)}:TP=${tp.toFixed(1)}:LRA=11:linear=true,aresample=48000`;
    },
  },

  audio_auto_ducking: {
    id: 'audio_auto_ducking',
    version: '1.0.0',
    label: 'Auto-Ducking (Sidechain)',
    category: 'audio',
    description: 'Compresión sidechain controlada por umbral, ratio, ataque y liberación editables en el modelo.',
    inputs: [
      { name: 'in', label: 'Fondo (Audio)', dataType: 'audio', required: true },
      { name: 'sidechain', label: 'Diálogo (Sidechain)', dataType: 'audio', required: true },
    ],
    outputs: [{ name: 'out', label: 'Audio Out', dataType: 'audio' }],
    params: autoDuckingSchema,
    defaultParams: defaultsFromSchema(autoDuckingSchema),
    capabilities: {
      gpu: false,
      tiled: false,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, owner = 'Auto-Ducking') => validateBySchema(autoDuckingSchema, params, owner),
    applyCpu: ({ input, sidechain, params }) => {
      if (!params.enabled || !sidechain) return input;
      return applySidechainDuckingPcm(input, sidechain, {
        thresholdDb: clamp(Number(params.thresholdDb ?? -28), -50, -4),
        ratio: clamp(Number(params.ratio ?? 6), 1.5, 20),
        attackMs: clamp(Number(params.attackMs ?? 20), 1, 500),
        releaseMs: clamp(Number(params.releaseMs ?? 250), 20, 2000),
      });
    },
    compileFfmpegFilter: (params) => {
      if (!params.enabled) return null;
      const thLin = clamp(dbToLinear(clamp(Number(params.thresholdDb ?? -28), -50, -4)), 0.001, 1);
      const ratio = clamp(Number(params.ratio ?? 6), 1.5, 20);
      const attack = clamp(Number(params.attackMs ?? 20), 1, 500);
      const release = clamp(Number(params.releaseMs ?? 250), 20, 2000);
      return `sidechaincompress=threshold=${thLin.toFixed(6)}:ratio=${ratio.toFixed(2)}:attack=${attack.toFixed(1)}:release=${release.toFixed(1)}:knee=1:detection=rms:link=average:makeup=1`;
    },
  },

  audio_master_limiter: {
    id: 'audio_master_limiter',
    version: '1.0.0',
    label: 'Limitador de Bus Maestro',
    category: 'audio',
    description: 'Protección obligatoria anti-clipping en la salida maestra final (-0.5 dBFS por defecto).',
    inputs: [{ name: 'in', label: 'Master In', dataType: 'audio', required: true }],
    outputs: [{ name: 'out', label: 'Master Out', dataType: 'audio' }],
    params: masterLimiterSchema,
    defaultParams: defaultsFromSchema(masterLimiterSchema),
    capabilities: {
      gpu: false,
      tiled: false,
      cacheable: false,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: false,
    },
    validateParams: (params, owner = 'Limitador de Bus Maestro') =>
      validateBySchema(masterLimiterSchema, params, owner),
    applyCpu: ({ input, params }) => {
      if (params.enabled === false) return input;
      return applyBrickwallLimiterPcm(input, {
        ceilingDb: clamp(Number(params.ceilingDb ?? DEFAULT_MASTER_LIMITER_CEILING_DB), -6, -0.1),
        attackMs: 2,
        releaseMs: 50,
      });
    },
    compileFfmpegFilter: (params) => {
      if (params.enabled === false) return null;
      const limitLin = clamp(
        dbToLinear(clamp(Number(params.ceilingDb ?? DEFAULT_MASTER_LIMITER_CEILING_DB), -6, -0.1)),
        0.0625,
        0.99
      );
      return `alimiter=limit=${limitLin.toFixed(4)}:attack=2:release=50:level=0:asc=0`;
    },
  },
};

export function getAudioOperator(id: string): AudioOperatorDefinition | undefined {
  return (AUDIO_OPERATOR_REGISTRY as Record<string, AudioOperatorDefinition | undefined>)[id];
}

export function listAudioOperators(): AudioOperatorDefinition[] {
  return AUDIO_OPERATOR_PIPELINE_ORDER.map((id) => AUDIO_OPERATOR_REGISTRY[id]);
}

function buildPreMultibandLinearFilters(dsp: EvaluatedAudioProcessing): string[] {
  const parts: string[] = ['aformat=sample_rates=48000:channel_layouts=stereo'];

  const hp = AUDIO_OPERATOR_REGISTRY.audio_highpass.compileFfmpegFilter({
    frequencyHz: dsp.highPassHz,
  });
  if (hp) parts.push(hp);

  const gate = AUDIO_OPERATOR_REGISTRY.audio_noise_gate.compileFfmpegFilter({
    enabled: dsp.noiseGateEnabled,
    thresholdDb: dsp.noiseGateThresholdDb,
    rangeDb: dsp.noiseGateRangeDb,
    attackMs: dsp.noiseGateAttackMs,
    releaseMs: dsp.noiseGateReleaseMs,
  });
  if (gate) parts.push(gate);

  const eq = AUDIO_OPERATOR_REGISTRY.audio_eq_3band.compileFfmpegFilter({
    eqLowDb: dsp.eqLowDb,
    eqMidDb: dsp.eqMidDb,
    eqHighDb: dsp.eqHighDb,
  });
  if (eq) parts.push(eq);

  const paramEq = compileParametricEqFfmpeg(dsp.parametricEqBands);
  if (paramEq) parts.push(paramEq);

  const dn = AUDIO_OPERATOR_REGISTRY.audio_denoise.compileFfmpegFilter({
    amount: dsp.denoise,
  });
  if (dn) parts.push(dn);

  const comp = AUDIO_OPERATOR_REGISTRY.audio_compressor.compileFfmpegFilter({
    enabled: dsp.compressorEnabled,
    thresholdDb: dsp.compressorThresholdDb,
    ratio: dsp.compressorRatio,
    attackMs: 10,
    releaseMs: 120,
  });
  if (comp) parts.push(comp);

  return parts;
}

function buildPostMultibandLinearFilters(dsp: EvaluatedAudioProcessing): string[] {
  const parts: string[] = [];

  const lim = AUDIO_OPERATOR_REGISTRY.audio_limiter.compileFfmpegFilter({
    enabled: dsp.limiterEnabled,
    ceilingDb: CLIP_LIMITER_CEILING_DB,
  });
  if (lim) parts.push(lim);

  const delay = AUDIO_OPERATOR_REGISTRY.audio_delay.compileFfmpegFilter({
    enabled: dsp.delayEnabled,
    delayTimeMs: dsp.delayTimeMs,
    feedback: dsp.delayFeedback,
    mix: dsp.delayMix,
  });
  if (delay) parts.push(delay);

  const reverb = AUDIO_OPERATOR_REGISTRY.audio_reverb.compileFfmpegFilter({
    enabled: dsp.reverbEnabled,
    roomSize: dsp.reverbRoomSize,
    decaySec: dsp.reverbDecaySec,
    mix: dsp.reverbMix,
  });
  if (reverb) parts.push(reverb);

  const norm = AUDIO_OPERATOR_REGISTRY.audio_loudness_norm.compileFfmpegFilter({
    enabled: dsp.normalizeEnabled,
    targetLufs: dsp.normalizeTargetLufs,
    truePeakDb: dsp.normalizeTruePeakDb,
  });
  if (norm) {
    parts.push(norm);
    parts.push('aformat=sample_rates=48000:channel_layouts=stereo');
  }

  return parts;
}

/**
 * Compiles a clip or bus linear DSP chain into FFmpeg filter steps from the unified registry.
 * Note: For multiband compression (which branches into 3 bands via acrossover), use
 * `appendClipAudioFfmpegDspGraph`.
 */
export function buildClipAudioFfmpegChain(dsp: EvaluatedAudioProcessing): string[] {
  return [
    ...buildPreMultibandLinearFilters(dsp),
    ...buildPostMultibandLinearFilters(dsp),
  ];
}

/**
 * Appends the complete DSP graph (linear filters + optional 3-band Linkwitz-Riley multiband
 * `acrossover` subgraph) onto `filterSteps`, returning the output pad label (without brackets).
 * Shared identically by individual clips AND submix audio buses.
 */
export function appendClipAudioFfmpegDspGraph(
  filterSteps: string[],
  inLabel: string,
  dsp: EvaluatedAudioProcessing,
  prefix: string
): string {
  const preParts = buildPreMultibandLinearFilters(dsp);
  const postParts = buildPostMultibandLinearFilters(dsp);

  if (!dsp.multibandEnabled) {
    const combined = [...preParts, ...postParts];
    const outLabel = `${prefix}_dsp`;
    filterSteps.push(`[${inLabel}]${combined.join(',')}[${outLabel}]`);
    return outLabel;
  }

  const preLabel = `${prefix}_mbpre`;
  filterSteps.push(`[${inLabel}]${preParts.join(',')}[${preLabel}]`);

  const lowCrossHz = Math.round(clamp(dsp.multibandLowCrossHz, 80, 500));
  const highCrossHz = Math.round(
    clamp(Math.max(lowCrossHz + 200, dsp.multibandHighCrossHz), 1500, 8000)
  );
  const bLow = `${prefix}_mbl`;
  const bMid = `${prefix}_mbm`;
  const bHigh = `${prefix}_mbh`;
  const cLow = `${prefix}_mblc`;
  const cMid = `${prefix}_mbmc`;
  const cHigh = `${prefix}_mbhc`;
  const merged = `${prefix}_mbout`;

  const compLow = AUDIO_OPERATOR_REGISTRY.audio_compressor.compileFfmpegFilter({
    enabled: true,
    thresholdDb: dsp.multibandLowThresholdDb,
    ratio: dsp.multibandLowRatio,
    attackMs: 12,
    releaseMs: 150,
  })!;
  const compMid = AUDIO_OPERATOR_REGISTRY.audio_compressor.compileFfmpegFilter({
    enabled: true,
    thresholdDb: dsp.multibandMidThresholdDb,
    ratio: dsp.multibandMidRatio,
    attackMs: 8,
    releaseMs: 110,
  })!;
  const compHigh = AUDIO_OPERATOR_REGISTRY.audio_compressor.compileFfmpegFilter({
    enabled: true,
    thresholdDb: dsp.multibandHighThresholdDb,
    ratio: dsp.multibandHighRatio,
    attackMs: 5,
    releaseMs: 80,
  })!;

  filterSteps.push(
    `[${preLabel}]acrossover=split=${lowCrossHz} ${highCrossHz}:order=4th[${bLow}][${bMid}][${bHigh}]`
  );
  filterSteps.push(`[${bLow}]${compLow}[${cLow}]`);
  filterSteps.push(`[${bMid}]${compMid}[${cMid}]`);
  filterSteps.push(`[${bHigh}]${compHigh}[${cHigh}]`);

  const postSuffix = postParts.length > 0 ? `,${postParts.join(',')}` : '';
  filterSteps.push(
    `[${cLow}][${cMid}][${cHigh}]amix=inputs=3:duration=longest:normalize=0${postSuffix}[${merged}]`
  );
  return merged;
}

/**
 * Compiles editable Auto-Ducking parameters into the FFmpeg sidechaincompress filter string.
 */
export function buildAutoDuckingFfmpegFilter(dsp: EvaluatedAudioProcessing): string {
  return (
    AUDIO_OPERATOR_REGISTRY.audio_auto_ducking.compileFfmpegFilter({
      enabled: true,
      thresholdDb: dsp.duckingThresholdDb,
      ratio: dsp.duckingRatio,
      attackMs: dsp.duckingAttackMs,
      releaseMs: dsp.duckingReleaseMs,
    }) ?? 'anull'
  );
}

/**
 * Compiles the master bus anti-clipping limiter filter string from project settings.
 */
export function buildMasterBusLimiterFfmpegFilter(
  settings?: Pick<ProjectSettings, 'masterLimiterEnabled' | 'masterLimiterCeilingDb'>
): string | null {
  const enabled = settings?.masterLimiterEnabled !== false;
  const ceilingDb = clamp(
    settings?.masterLimiterCeilingDb ?? DEFAULT_MASTER_LIMITER_CEILING_DB,
    -6,
    -0.1
  );
  return AUDIO_OPERATOR_REGISTRY.audio_master_limiter.compileFfmpegFilter({
    enabled,
    ceilingDb,
  });
}

/**
 * Produces exact Web Audio API node parameters matching the unified Audio Operator Registry.
 */
export function buildClipWebAudioParams(
  dsp: EvaluatedAudioProcessing,
  clipGainLinear: number,
  bypassEffects: boolean,
  effectivePanOverride?: number
): WebAudioClipDspSpec {
  const safeGain = Math.max(0, Number.isFinite(clipGainLinear) ? clipGainLinear : 1);
  const pan = clamp(effectivePanOverride ?? dsp.pan ?? 0, -1, 1);
  const { left: panLeftGain, right: panRightGain } = computeStereoPanGains(pan);

  if (bypassEffects) {
    return {
      clipGainLinear: safeGain,
      pan,
      panLeftGain,
      panRightGain,
      highPassHz: 10,
      highPassQ: Math.SQRT1_2,
      noiseGateEnabled: false,
      noiseGateThresholdDb: -80,
      noiseGateRangeDb: 0,
      eqLowHz: AUDIO_EQ_FREQUENCIES_HZ.low,
      eqLowQ: AUDIO_EQ_FREQUENCIES_HZ.q,
      eqLowDb: 0,
      eqMidHz: AUDIO_EQ_FREQUENCIES_HZ.mid,
      eqMidQ: AUDIO_EQ_FREQUENCIES_HZ.q,
      eqMidDb: 0,
      eqHighHz: AUDIO_EQ_FREQUENCIES_HZ.high,
      eqHighQ: AUDIO_EQ_FREQUENCIES_HZ.q,
      eqHighDb: 0,
      parametricBands: [],
      denoiseCutoffHz: 20000,
      compressorEnabled: false,
      compressorThresholdDb: 0,
      compressorRatio: 1,
      compressorKneeDb: 0,
      compressorAttackSec: 0.01,
      compressorReleaseSec: 0.12,
      multibandEnabled: false,
      multibandLowCrossHz: 200,
      multibandHighCrossHz: 3000,
      limiterEnabled: false,
      limiterThresholdDb: 0,
      limiterRatio: 1,
      limiterAttackSec: 0.002,
      limiterReleaseSec: 0.05,
      delayEnabled: false,
      delayTimeSec: 0.22,
      delayFeedback: 0,
      delayMix: 0,
      reverbEnabled: false,
      reverbRoomSize: 0.45,
      reverbDecaySec: 1.2,
      reverbMix: 0,
      normalizeEnabled: false,
      normalizeGainLinear: 1,
      duckingAttackSec: dsp.duckingAttackMs / 1000,
      duckingReleaseSec: dsp.duckingReleaseMs / 1000,
    };
  }

  const effectiveCompEnabled = dsp.compressorEnabled || dsp.multibandEnabled;
  const effectiveCompThreshold = dsp.compressorEnabled
    ? dsp.compressorThresholdDb
    : dsp.multibandEnabled
      ? dsp.multibandMidThresholdDb
      : 0;
  const effectiveCompRatio = dsp.compressorEnabled
    ? dsp.compressorRatio
    : dsp.multibandEnabled
      ? dsp.multibandMidRatio
      : 1;

  return {
    clipGainLinear: safeGain,
    pan,
    panLeftGain,
    panRightGain,
    highPassHz: dsp.highPassHz >= 20 ? dsp.highPassHz : 10,
    highPassQ: Math.SQRT1_2,
    noiseGateEnabled: dsp.noiseGateEnabled,
    noiseGateThresholdDb: dsp.noiseGateThresholdDb,
    noiseGateRangeDb: dsp.noiseGateRangeDb,
    eqLowHz: AUDIO_EQ_FREQUENCIES_HZ.low,
    eqLowQ: AUDIO_EQ_FREQUENCIES_HZ.q,
    eqLowDb: dsp.eqLowDb,
    eqMidHz: AUDIO_EQ_FREQUENCIES_HZ.mid,
    eqMidQ: AUDIO_EQ_FREQUENCIES_HZ.q,
    eqMidDb: dsp.eqMidDb,
    eqHighHz: AUDIO_EQ_FREQUENCIES_HZ.high,
    eqHighQ: AUDIO_EQ_FREQUENCIES_HZ.q,
    eqHighDb: dsp.eqHighDb,
    parametricBands: dsp.parametricEqBands,
    denoiseCutoffHz: dsp.denoise > 0.02 ? Math.max(5500, 18000 - dsp.denoise * 11500) : 20000,
    compressorEnabled: effectiveCompEnabled,
    compressorThresholdDb: effectiveCompThreshold,
    compressorRatio: effectiveCompRatio,
    compressorKneeDb: 0,
    compressorAttackSec: 0.01,
    compressorReleaseSec: 0.12,
    multibandEnabled: dsp.multibandEnabled,
    multibandLowCrossHz: dsp.multibandLowCrossHz,
    multibandHighCrossHz: dsp.multibandHighCrossHz,
    limiterEnabled: dsp.limiterEnabled,
    limiterThresholdDb: dsp.limiterEnabled ? CLIP_LIMITER_CEILING_DB : 0,
    limiterRatio: dsp.limiterEnabled ? 20 : 1,
    limiterAttackSec: 0.002,
    limiterReleaseSec: 0.05,
    delayEnabled: dsp.delayEnabled && dsp.delayMix > 0.01,
    delayTimeSec: dsp.delayTimeMs / 1000,
    delayFeedback: dsp.delayFeedback,
    delayMix: dsp.delayEnabled ? dsp.delayMix : 0,
    reverbEnabled: dsp.reverbEnabled && dsp.reverbMix > 0.01,
    reverbRoomSize: dsp.reverbRoomSize,
    reverbDecaySec: dsp.reverbDecaySec,
    reverbMix: dsp.reverbEnabled ? dsp.reverbMix : 0,
    normalizeEnabled: dsp.normalizeEnabled,
    normalizeGainLinear: dsp.normalizeEnabled ? dbToLinear(dsp.normalizeGainDb) : 1,
    duckingAttackSec: dsp.duckingAttackMs / 1000,
    duckingReleaseSec: dsp.duckingReleaseMs / 1000,
  };
}

export function buildMasterWebAudioLimiterSpec(
  settings?: Pick<ProjectSettings, 'masterLimiterEnabled' | 'masterLimiterCeilingDb'>
): WebAudioMasterLimiterSpec {
  const enabled = settings?.masterLimiterEnabled !== false;
  const ceilingDb = clamp(
    settings?.masterLimiterCeilingDb ?? DEFAULT_MASTER_LIMITER_CEILING_DB,
    -6,
    -0.1
  );
  return {
    enabled,
    ceilingDb,
    thresholdDb: enabled ? ceilingDb : 0,
    kneeDb: 0,
    ratio: enabled ? 20 : 1,
    attackSec: 0.002,
    releaseSec: 0.05,
  };
}

/**
 * Executes the exact canonical clip DSP chain on CPU reference PCM:
 * Gain -> Pan -> HPF -> Noise Gate -> 3-Band EQ -> Parametric EQ -> Denoise ->
 * Compressor -> Multiband Compressor -> Limiter -> Delay -> Reverb -> Loudness Norm -> Auto-Ducking.
 */
export function processClipAudioReferencePcm(
  input: AudioBufferPcm,
  dsp: EvaluatedAudioProcessing,
  clipGainLinear = 1,
  sidechain?: AudioBufferPcm
): AudioBufferPcm {
  let cur = AUDIO_OPERATOR_REGISTRY.audio_gain.applyCpu({
    input,
    params: { gain: clipGainLinear },
  });
  cur = AUDIO_OPERATOR_REGISTRY.audio_pan.applyCpu({
    input: cur,
    params: { pan: dsp.pan },
  });
  cur = AUDIO_OPERATOR_REGISTRY.audio_highpass.applyCpu({
    input: cur,
    params: { frequencyHz: dsp.highPassHz },
  });
  cur = AUDIO_OPERATOR_REGISTRY.audio_noise_gate.applyCpu({
    input: cur,
    params: {
      enabled: dsp.noiseGateEnabled,
      thresholdDb: dsp.noiseGateThresholdDb,
      rangeDb: dsp.noiseGateRangeDb,
      attackMs: dsp.noiseGateAttackMs,
      releaseMs: dsp.noiseGateReleaseMs,
    },
  });
  cur = AUDIO_OPERATOR_REGISTRY.audio_eq_3band.applyCpu({
    input: cur,
    params: { eqLowDb: dsp.eqLowDb, eqMidDb: dsp.eqMidDb, eqHighDb: dsp.eqHighDb },
  });
  if (dsp.parametricEqBands.length > 0) {
    cur = applyParametricEqPcm(cur, dsp.parametricEqBands);
  }
  cur = AUDIO_OPERATOR_REGISTRY.audio_denoise.applyCpu({
    input: cur,
    params: { amount: dsp.denoise },
  });
  cur = AUDIO_OPERATOR_REGISTRY.audio_compressor.applyCpu({
    input: cur,
    params: {
      enabled: dsp.compressorEnabled,
      thresholdDb: dsp.compressorThresholdDb,
      ratio: dsp.compressorRatio,
      attackMs: 10,
      releaseMs: 120,
    },
  });
  cur = AUDIO_OPERATOR_REGISTRY.audio_multiband_compressor.applyCpu({
    input: cur,
    params: {
      enabled: dsp.multibandEnabled,
      lowCrossHz: dsp.multibandLowCrossHz,
      highCrossHz: dsp.multibandHighCrossHz,
      lowThresholdDb: dsp.multibandLowThresholdDb,
      lowRatio: dsp.multibandLowRatio,
      midThresholdDb: dsp.multibandMidThresholdDb,
      midRatio: dsp.multibandMidRatio,
      highThresholdDb: dsp.multibandHighThresholdDb,
      highRatio: dsp.multibandHighRatio,
    },
  });
  cur = AUDIO_OPERATOR_REGISTRY.audio_limiter.applyCpu({
    input: cur,
    params: {
      enabled: dsp.limiterEnabled,
      ceilingDb: CLIP_LIMITER_CEILING_DB,
    },
  });
  cur = AUDIO_OPERATOR_REGISTRY.audio_delay.applyCpu({
    input: cur,
    params: {
      enabled: dsp.delayEnabled,
      delayTimeMs: dsp.delayTimeMs,
      feedback: dsp.delayFeedback,
      mix: dsp.delayMix,
    },
  });
  cur = AUDIO_OPERATOR_REGISTRY.audio_reverb.applyCpu({
    input: cur,
    params: {
      enabled: dsp.reverbEnabled,
      roomSize: dsp.reverbRoomSize,
      decaySec: dsp.reverbDecaySec,
      mix: dsp.reverbMix,
    },
  });
  cur = AUDIO_OPERATOR_REGISTRY.audio_loudness_norm.applyCpu({
    input: cur,
    params: {
      enabled: dsp.normalizeEnabled,
      targetLufs: dsp.normalizeTargetLufs,
      truePeakDb: dsp.normalizeTruePeakDb,
    },
  });
  if (dsp.autoDucking && sidechain) {
    cur = AUDIO_OPERATOR_REGISTRY.audio_auto_ducking.applyCpu({
      input: cur,
      sidechain,
      params: {
        enabled: true,
        thresholdDb: dsp.duckingThresholdDb,
        ratio: dsp.duckingRatio,
        attackMs: dsp.duckingAttackMs,
        releaseMs: dsp.duckingReleaseMs,
      },
    });
  }
  return cur;
}

/**
 * CPU Reference multi-bus mixer matching FFmpeg `appendMasterAudioMix`:
 * Routes stems into their assigned `audioBuses` (respecting mute/solo, bus volume, bus pan,
 * and bus DSP), mixes all active bus stems + direct-to-master stems, and applies the Master Limiter.
 */
export function mixAudioBusesPcm(
  stems: Array<{ buffer: AudioBufferPcm; busId?: string }>,
  audioBuses: AudioBusConfig[],
  settings?: Pick<ProjectSettings, 'masterLimiterEnabled' | 'masterLimiterCeilingDb'>,
  sampleRate = 48000
): AudioBufferPcm {
  if (stems.length === 0) return createSilentPcm(0, sampleRate);
  const busMap = new Map(audioBuses.map((b) => [b.id, b]));
  const busBuckets = new Map<string, AudioBufferPcm[]>();
  const masterDirect: AudioBufferPcm[] = [];

  for (const stem of stems) {
    if (stem.busId && busMap.has(stem.busId)) {
      const list = busBuckets.get(stem.busId) ?? [];
      list.push(stem.buffer);
      busBuckets.set(stem.busId, list);
    } else {
      masterDirect.push(stem.buffer);
    }
  }

  const masterInputs: AudioBufferPcm[] = [...masterDirect];

  for (const bus of audioBuses) {
    const bucket = busBuckets.get(bus.id);
    if (!bucket || bucket.length === 0) continue;
    if (!isAudioBusAudible(bus, audioBuses)) continue;

    let busMix =
      bucket.length === 1 ? bucket[0] : mixMasterBusPcm(bucket, { masterLimiterEnabled: false });
    const busDsp = normalizeAudioProcessingConfig({
      ...(bus.audioProcessing ?? {}),
      pan: bus.pan,
    });
    busMix = processClipAudioReferencePcm(busMix, busDsp, clamp(bus.volume, 0, 2));
    masterInputs.push(busMix);
  }

  if (masterInputs.length === 0) {
    const maxLen = Math.max(...stems.map((s) => s.buffer.length));
    return createSilentPcm(maxLen, stems[0].buffer.sampleRate);
  }

  const mixed =
    masterInputs.length === 1
      ? masterInputs[0]
      : mixMasterBusPcm(masterInputs, { masterLimiterEnabled: false });
  return AUDIO_OPERATOR_REGISTRY.audio_master_limiter.applyCpu({
    input: mixed,
    params: {
      enabled: settings?.masterLimiterEnabled !== false,
      ceilingDb: clamp(
        settings?.masterLimiterCeilingDb ?? DEFAULT_MASTER_LIMITER_CEILING_DB,
        -6,
        -0.1
      ),
    },
  });
}

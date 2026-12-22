import { evaluateKeyframeProperty } from '../compositor/nodeGraph';
import { clamp, type EvaluatedAudioProcessing } from '../editing/evaluation';
import type { Keyframe, ParametricEqBand } from '../types';
import {
  applyBiquadHighPassPcm,
  applyBiquadLowPassPcm,
  applyBiquadPeakingEqPcm,
  applyBrickwallLimiterPcm,
  applyCompressorPcm,
  applyGainPcm,
  clonePcm,
  createSilentPcm,
  dbToLinear,
  type AudioBufferPcm,
} from './audioDsp';
import { measureAudioLoudness } from './audioMetering';

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function applyBiquadInPlace(buf: AudioBufferPcm, c: BiquadCoeffs): void {
  for (let ch = 0; ch < 2; ch++) {
    const arr = buf.channels[ch];
    let x1 = 0;
    let x2 = 0;
    let y1 = 0;
    let y2 = 0;
    for (let i = 0; i < buf.length; i++) {
      const x0 = arr[i];
      const y0 = c.b0 * x0 + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
      x2 = x1;
      x1 = x0;
      y2 = y1;
      y1 = y0;
      arr[i] = y0;
    }
  }
}

/**
 * RBJ Audio EQ Cookbook Low-Shelf filter with Q width parameter.
 * Matches FFmpeg `lowshelf=f=F:t=q:w=Q:g=G` and Web Audio BiquadFilterNode('lowshelf').
 */
export function applyBiquadLowShelfPcm(
  input: AudioBufferPcm,
  frequencyHz: number,
  gainDb: number,
  q = 0.7071
): AudioBufferPcm {
  const out = clonePcm(input);
  if (Math.abs(gainDb) < 0.05) return out;
  const freq = clamp(frequencyHz, 20, input.sampleRate * 0.45);
  const A = Math.pow(10, clamp(gainDb, -24, 24) / 40);
  const w0 = (2 * Math.PI * freq) / input.sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * clamp(q, 0.3, 10));
  const beta = 2 * Math.sqrt(A) * alpha;
  const a0 = A + 1 + (A - 1) * cosW0 + beta;
  applyBiquadInPlace(out, {
    b0: (A * (A + 1 - (A - 1) * cosW0 + beta)) / a0,
    b1: (2 * A * (A - 1 - (A + 1) * cosW0)) / a0,
    b2: (A * (A + 1 - (A - 1) * cosW0 - beta)) / a0,
    a1: (-2 * (A - 1 + (A + 1) * cosW0)) / a0,
    a2: (A + 1 + (A - 1) * cosW0 - beta) / a0,
  });
  return out;
}

/**
 * RBJ Audio EQ Cookbook High-Shelf filter with Q width parameter.
 * Matches FFmpeg `highshelf=f=F:t=q:w=Q:g=G` and Web Audio BiquadFilterNode('highshelf').
 */
export function applyBiquadHighShelfPcm(
  input: AudioBufferPcm,
  frequencyHz: number,
  gainDb: number,
  q = 0.7071
): AudioBufferPcm {
  const out = clonePcm(input);
  if (Math.abs(gainDb) < 0.05) return out;
  const freq = clamp(frequencyHz, 20, input.sampleRate * 0.45);
  const A = Math.pow(10, clamp(gainDb, -24, 24) / 40);
  const w0 = (2 * Math.PI * freq) / input.sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * clamp(q, 0.3, 10));
  const beta = 2 * Math.sqrt(A) * alpha;
  const a0 = A + 1 - (A - 1) * cosW0 + beta;
  applyBiquadInPlace(out, {
    b0: (A * (A + 1 + (A - 1) * cosW0 + beta)) / a0,
    b1: (-2 * A * (A - 1 + (A + 1) * cosW0)) / a0,
    b2: (A * (A + 1 + (A - 1) * cosW0 - beta)) / a0,
    a1: (2 * (A - 1 - (A + 1) * cosW0)) / a0,
    a2: (A + 1 - (A - 1) * cosW0 - beta) / a0,
  });
  return out;
}

/**
 * Applies up to 6 parametric EQ bands in series (peaking / lowshelf / highshelf).
 */
export function applyParametricEqPcm(
  input: AudioBufferPcm,
  bands: ParametricEqBand[]
): AudioBufferPcm {
  let cur = input;
  for (const band of bands.slice(0, 6)) {
    if (!band.enabled || Math.abs(band.gainDb) < 0.15) continue;
    if (band.type === 'lowshelf') {
      cur = applyBiquadLowShelfPcm(cur, band.frequencyHz, band.gainDb, band.q);
    } else if (band.type === 'highshelf') {
      cur = applyBiquadHighShelfPcm(cur, band.frequencyHz, band.gainDb, band.q);
    } else {
      cur = applyBiquadPeakingEqPcm(cur, band.frequencyHz, band.gainDb, band.q);
    }
  }
  return cur;
}

/**
 * Equal-power stereo balance pan gains (pan in [-1, +1]):
 * - pan = 0  -> L = 1.0, R = 1.0 (exact unity gain, zero center attenuation)
 * - pan = -1 -> L = 1.0, R = 0.0 (full Left)
 * - pan = +1 -> L = 0.0, R = 1.0 (full Right)
 * Shared across CPU PCM, Web Audio preview, and FFmpeg `pan=stereo|c0=L*c0|c1=R*c1`.
 */
export function computeStereoPanGains(pan: number): { left: number; right: number } {
  const p = clamp(pan, -1, 1);
  if (Math.abs(p) < 0.001) return { left: 1, right: 1 };
  if (p < 0) {
    return {
      left: 1,
      right: Math.cos(-p * Math.PI * 0.5),
    };
  }
  return {
    left: Math.cos(p * Math.PI * 0.5),
    right: 1,
  };
}

export function applyStereoPanPcm(input: AudioBufferPcm, pan: number): AudioBufferPcm {
  const { left, right } = computeStereoPanGains(pan);
  if (Math.abs(left - 1) < 1e-4 && Math.abs(right - 1) < 1e-4) return input;
  const out = clonePcm(input);
  const arrL = out.channels[0];
  const arrR = out.channels[1];
  for (let i = 0; i < out.length; i++) {
    arrL[i] *= left;
    arrR[i] *= right;
  }
  return out;
}

/**
 * Time-varying volume and pan envelope automation matching evaluateKeyframeProperty()
 * and FFmpeg eval=frame expressions.
 */
export function applyAudioEnvelopesPcm(
  input: AudioBufferPcm,
  keyframes: Keyframe[],
  baseVolume: number,
  trackVolume: number,
  basePan: number,
  trackPan = 0
): AudioBufferPcm {
  const hasVolKf = keyframes.some((k) => k.property === 'volume');
  const hasPanKf = keyframes.some((k) => k.property === 'pan');
  if (!hasVolKf && !hasPanKf) {
    let cur = applyGainPcm(input, clamp(baseVolume * trackVolume, 0, 4));
    cur = applyStereoPanPcm(cur, clamp(basePan + trackPan, -1, 1));
    return cur;
  }

  const out = clonePcm(input);
  const L = out.channels[0];
  const R = out.channels[1];
  const sr = out.sampleRate;
  const blockSize = 16;

  for (let i = 0; i < out.length; i += blockSize) {
    const t = i / sr;
    const vol = hasVolKf
      ? clamp(evaluateKeyframeProperty(keyframes, 'volume', t, baseVolume) * trackVolume, 0, 4)
      : clamp(baseVolume * trackVolume, 0, 4);
    const pan = hasPanKf
      ? clamp(evaluateKeyframeProperty(keyframes, 'pan', t, basePan) + trackPan, -1, 1)
      : clamp(basePan + trackPan, -1, 1);
    const { left, right } = computeStereoPanGains(pan);
    const gL = vol * left;
    const gR = vol * right;
    const end = Math.min(out.length, i + blockSize);
    for (let j = i; j < end; j++) {
      L[j] *= gL;
      R[j] *= gR;
    }
  }
  return out;
}

/**
 * Stereo-linked RMS downward noise gate matching FFmpeg:
 * `agate=mode=downward:threshold=T:range=R:ratio=9:attack=A:release=Rel:knee=1:detection=rms:link=average:makeup=1`
 */
export function applyNoiseGatePcm(
  input: AudioBufferPcm,
  opts: {
    thresholdDb: number;
    rangeDb: number;
    attackMs?: number;
    releaseMs?: number;
    ratio?: number;
  }
): AudioBufferPcm {
  const out = clonePcm(input);
  const thresholdLin = dbToLinear(clamp(opts.thresholdDb, -80, -10));
  const rangeLin = dbToLinear(clamp(opts.rangeDb, -80, -3));
  const ratio = clamp(opts.ratio ?? 9, 1.5, 20);
  const attackSec = clamp(opts.attackMs ?? 5, 1, 100) / 1000;
  const releaseSec = clamp(opts.releaseMs ?? 120, 20, 1000) / 1000;
  const attackCoeff = Math.exp(-1 / (attackSec * input.sampleRate));
  const releaseCoeff = Math.exp(-1 / (releaseSec * input.sampleRate));
  const rmsCoeff = Math.exp(-1 / (0.005 * input.sampleRate));

  const L = out.channels[0];
  const R = out.channels[1];
  let envSq = 0;
  let gain = 1;

  for (let i = 0; i < out.length; i++) {
    const power = 0.5 * (L[i] * L[i] + R[i] * R[i]);
    envSq = rmsCoeff * envSq + (1 - rmsCoeff) * power;
    const level = Math.sqrt(Math.max(0, envSq));

    let targetGain = 1;
    if (level < thresholdLin) {
      const ratioVal = level <= 1e-9 ? 0 : Math.pow(level / thresholdLin, ratio - 1);
      targetGain = Math.max(rangeLin, ratioVal);
    }

    const gCoeff = targetGain > gain ? attackCoeff : releaseCoeff;
    gain = gCoeff * gain + (1 - gCoeff) * targetGain;
    L[i] *= gain;
    R[i] *= gain;
  }
  return out;
}

/**
 * Shared multi-tap echo schedule used identically by CPU Reference AND FFmpeg `aecho`.
 * FFmpeg `aecho` equation:
 *   y[n] = outGain * (inGain * x[n] + sum_k(decays[k] * x[n - delay_k]))
 */
export interface MultiTapEchoSchedule {
  inGain: number;
  outGain: number;
  delaysMs: number[];
  decays: number[];
}

export function buildDelayTapSchedule(
  delayTimeMs: number,
  feedback: number,
  mix: number
): MultiTapEchoSchedule {
  const t = Math.round(clamp(delayTimeMs, 20, 1000));
  const fb = clamp(feedback, 0, 0.75);
  const wet = clamp(mix, 0, 1);
  const dry = 1 - wet * 0.5;
  const delaysMs: number[] = [];
  const decays: number[] = [];

  for (let tap = 1; tap <= 4; tap++) {
    const dMs = t * tap;
    if (dMs > 4000) break;
    const gain = Math.pow(Math.max(0.05, fb), tap) * wet;
    if (gain < 0.01) break;
    delaysMs.push(dMs);
    decays.push(Math.round(clamp(gain, 0.01, 0.9) * 1000) / 1000);
  }
  if (delaysMs.length === 0) {
    delaysMs.push(t);
    decays.push(Math.round(clamp(wet * 0.25, 0.01, 0.9) * 1000) / 1000);
  }

  return {
    inGain: Math.round(clamp(dry, 0.1, 1) * 1000) / 1000,
    outGain: 1.0,
    delaysMs,
    decays,
  };
}

export function buildReverbTapSchedule(
  roomSize: number,
  decaySec: number,
  mix: number
): MultiTapEchoSchedule {
  const room = clamp(roomSize, 0.1, 1);
  const decay = clamp(decaySec, 0.2, 4);
  const wet = clamp(mix, 0, 1);
  const dry = 1 - wet * 0.45;
  // Prime-spaced reflection times scaled by roomSize (in ms)
  const baseMs = [19, 31, 47, 67, 89, 113, 149, 191];
  const delaysMs: number[] = [];
  const decays: number[] = [];
  let sumWeight = 0;

  for (const ms of baseMs) {
    const dMs = Math.max(10, Math.round(ms * (0.45 + room * 1.15)));
    const env = Math.exp((-2.6 * (dMs / 1000)) / decay);
    delaysMs.push(dMs);
    decays.push(env);
    sumWeight += env;
  }

  // Normalize reverb tail energy cleanly so wet mix never explodes
  const scale = (wet * 0.85) / Math.max(1, sumWeight * 0.45);
  for (let i = 0; i < decays.length; i++) {
    decays[i] = Math.round(clamp(decays[i] * scale, 0.01, 0.65) * 1000) / 1000;
  }

  return {
    inGain: Math.round(clamp(dry, 0.1, 1) * 1000) / 1000,
    outGain: 1.0,
    delaysMs,
    decays,
  };
}

export function applyMultiTapEchoPcm(
  input: AudioBufferPcm,
  schedule: MultiTapEchoSchedule
): AudioBufferPcm {
  const out = createSilentPcm(input.length, input.sampleRate);
  const inL = input.channels[0];
  const inR = input.channels[1];
  const outL = out.channels[0];
  const outR = out.channels[1];
  const tapSamples = schedule.delaysMs.map((ms) =>
    Math.max(1, Math.round((ms / 1000) * input.sampleRate))
  );
  const { inGain, outGain, decays } = schedule;

  for (let i = 0; i < input.length; i++) {
    let accL = inL[i] * inGain;
    let accR = inR[i] * inGain;
    for (let k = 0; k < tapSamples.length; k++) {
      const idx = i - tapSamples[k];
      if (idx >= 0) {
        const g = decays[k];
        accL += inL[idx] * g;
        accR += inR[idx] * g;
      }
    }
    outL[i] = accL * outGain;
    outR[i] = accR * outGain;
  }
  return out;
}

export function compileMultiTapEchoFfmpeg(schedule: MultiTapEchoSchedule): string {
  const delays = schedule.delaysMs.join('|');
  const decays = schedule.decays.map((d) => d.toFixed(3)).join('|');
  return `aecho=${schedule.inGain.toFixed(3)}:${schedule.outGain.toFixed(3)}:${delays}:${decays}`;
}

/**
 * 3-Band Linkwitz-Riley 4th-order (24 dB/oct) Multiband Compressor.
 * Matches FFmpeg `acrossover=split=<low> <high>:order=4th` + per-band `acompressor` + `amix=inputs=3:normalize=0`.
 */
export function applyMultibandCompressorPcm(
  input: AudioBufferPcm,
  opts: {
    lowCrossHz: number;
    highCrossHz: number;
    lowThresholdDb: number;
    lowRatio: number;
    midThresholdDb: number;
    midRatio: number;
    highThresholdDb: number;
    highRatio: number;
  }
): AudioBufferPcm {
  const lowHz = clamp(opts.lowCrossHz, 80, 500);
  const highHz = clamp(Math.max(lowHz + 200, opts.highCrossHz), 1500, 8000);
  const q = Math.SQRT1_2;

  // LR4 = two cascaded 2nd-order Butterworth filters (Q = 1/sqrt(2))
  const lowBand = applyBiquadLowPassPcm(applyBiquadLowPassPcm(input, lowHz, q), lowHz, q);
  const aboveLow = applyBiquadHighPassPcm(applyBiquadHighPassPcm(input, lowHz, q), lowHz, q);
  const midBand = applyBiquadLowPassPcm(applyBiquadLowPassPcm(aboveLow, highHz, q), highHz, q);
  const highBand = applyBiquadHighPassPcm(applyBiquadHighPassPcm(aboveLow, highHz, q), highHz, q);

  const compLow = applyCompressorPcm(lowBand, {
    thresholdDb: opts.lowThresholdDb,
    ratio: opts.lowRatio,
    attackMs: 12,
    releaseMs: 150,
  });
  const compMid = applyCompressorPcm(midBand, {
    thresholdDb: opts.midThresholdDb,
    ratio: opts.midRatio,
    attackMs: 8,
    releaseMs: 110,
  });
  const compHigh = applyCompressorPcm(highBand, {
    thresholdDb: opts.highThresholdDb,
    ratio: opts.highRatio,
    attackMs: 5,
    releaseMs: 80,
  });

  const out = createSilentPcm(input.length, input.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const o = out.channels[ch];
    const bL = compLow.channels[ch];
    const bM = compMid.channels[ch];
    const bH = compHigh.channels[ch];
    for (let i = 0; i < input.length; i++) {
      o[i] = bL[i] + bM[i] + bH[i];
    }
  }
  return out;
}

/**
 * Linear ITU-R BS.1770-4 loudness normalization with true-peak ceiling protection.
 */
export function applyLoudnessNormalizationPcm(
  input: AudioBufferPcm,
  opts: {
    targetLufs: number;
    truePeakDb: number;
  }
): { buffer: AudioBufferPcm; appliedGainDb: number; measuredBeforeLufs: number } {
  const report = measureAudioLoudness(input);
  const targetLufs = clamp(opts.targetLufs, -24, -9);
  const truePeakDb = clamp(opts.truePeakDb, -3, -0.1);
  if (report.integratedLufs <= -69.5) {
    return { buffer: clonePcm(input), appliedGainDb: 0, measuredBeforeLufs: report.integratedLufs };
  }
  const appliedGainDb = clamp(targetLufs - report.integratedLufs, -24, 24);
  const gained = applyGainPcm(input, dbToLinear(appliedGainDb));
  const limited = applyBrickwallLimiterPcm(gained, {
    ceilingDb: truePeakDb,
    attackMs: 2,
    releaseMs: 50,
  });
  return {
    buffer: limited,
    appliedGainDb: Math.round(appliedGainDb * 100) / 100,
    measuredBeforeLufs: report.integratedLufs,
  };
}

/**
 * Helper to check whether a clip/bus has active multiband compression (which requires a
 * branch/merge filter subgraph in FFmpeg rather than a single linear filter).
 */
export function hasActiveMultibandCompression(dsp: EvaluatedAudioProcessing): boolean {
  return Boolean(dsp.multibandEnabled);
}

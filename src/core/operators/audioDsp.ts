import { clamp } from '../editing/evaluation';

export const STANDARD_AUDIO_SAMPLE_RATE = 48000;
export const DEFAULT_MASTER_LIMITER_CEILING_DB = -0.5;

export interface AudioBufferPcm {
  sampleRate: number;
  length: number;
  channels: [Float32Array, Float32Array];
}

export interface AudioParityMetrics {
  rmsLinear: number;
  rmsDb: number;
  peakLinear: number;
  peakDb: number;
  clippedSamples: number;
  durationSec: number;
}

export function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}

export function linearToDb(linear: number): number {
  const abs = Math.abs(linear);
  if (abs <= 1e-7) return -140;
  return 20 * Math.log10(abs);
}

export function createSilentPcm(
  length: number,
  sampleRate = STANDARD_AUDIO_SAMPLE_RATE
): AudioBufferPcm {
  const safeLen = Math.max(0, Math.round(length));
  return {
    sampleRate,
    length: safeLen,
    channels: [new Float32Array(safeLen), new Float32Array(safeLen)],
  };
}

export function clonePcm(src: AudioBufferPcm): AudioBufferPcm {
  return {
    sampleRate: src.sampleRate,
    length: src.length,
    channels: [new Float32Array(src.channels[0]), new Float32Array(src.channels[1])],
  };
}

/**
 * Synthetic signal generators for verifiable audio DSP parity tests.
 */
export function generateSinePcm(
  frequencyHz: number,
  durationSec: number,
  amplitude = 0.5,
  sampleRate = STANDARD_AUDIO_SAMPLE_RATE
): AudioBufferPcm {
  const length = Math.max(1, Math.round(durationSec * sampleRate));
  const out = createSilentPcm(length, sampleRate);
  const w = (2 * Math.PI * frequencyHz) / sampleRate;
  for (let i = 0; i < length; i++) {
    const s = Math.sin(w * i) * amplitude;
    out.channels[0][i] = s;
    out.channels[1][i] = s;
  }
  return out;
}

export function generateMultiTonePcm(
  tones: Array<{ frequencyHz: number; amplitude: number }>,
  durationSec: number,
  sampleRate = STANDARD_AUDIO_SAMPLE_RATE
): AudioBufferPcm {
  const length = Math.max(1, Math.round(durationSec * sampleRate));
  const out = createSilentPcm(length, sampleRate);
  for (let i = 0; i < length; i++) {
    let sample = 0;
    for (const tone of tones) {
      sample += Math.sin((2 * Math.PI * tone.frequencyHz * i) / sampleRate) * tone.amplitude;
    }
    out.channels[0][i] = sample;
    out.channels[1][i] = sample;
  }
  return out;
}

export function generateImpulsePcm(
  impulseAtSec: number,
  durationSec: number,
  amplitude = 0.8,
  sampleRate = STANDARD_AUDIO_SAMPLE_RATE
): AudioBufferPcm {
  const length = Math.max(1, Math.round(durationSec * sampleRate));
  const out = createSilentPcm(length, sampleRate);
  const idx = clamp(Math.round(impulseAtSec * sampleRate), 0, length - 1);
  out.channels[0][idx] = amplitude;
  out.channels[1][idx] = amplitude;
  return out;
}

export function generatePseudoNoisePcm(
  durationSec: number,
  amplitude = 0.25,
  seed = 1337,
  sampleRate = STANDARD_AUDIO_SAMPLE_RATE
): AudioBufferPcm {
  const length = Math.max(1, Math.round(durationSec * sampleRate));
  const out = createSilentPcm(length, sampleRate);
  let state = seed >>> 0;
  const nextRand = () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return (state / 0xffffffff) * 2 - 1;
  };
  for (let i = 0; i < length; i++) {
    const s = nextRand() * amplitude;
    out.channels[0][i] = s;
    out.channels[1][i] = s;
  }
  return out;
}

export function applyGainPcm(input: AudioBufferPcm, gainLinear: number): AudioBufferPcm {
  const g = Math.max(0, Number.isFinite(gainLinear) ? gainLinear : 1);
  const out = clonePcm(input);
  for (let ch = 0; ch < 2; ch++) {
    const arr = out.channels[ch];
    for (let i = 0; i < out.length; i++) {
      arr[i] *= g;
    }
  }
  return out;
}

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
 * RBJ Audio EQ Cookbook 2nd-order Butterworth High-Pass Filter (Q = 1/sqrt(2)).
 * Matches FFmpeg `highpass=f=F:p=2` and Web Audio `BiquadFilterNode(type='highpass', Q=SQRT1_2)`.
 */
export function applyBiquadHighPassPcm(
  input: AudioBufferPcm,
  cutoffHz: number,
  q = Math.SQRT1_2
): AudioBufferPcm {
  const out = clonePcm(input);
  const freq = clamp(cutoffHz, 20, input.sampleRate * 0.45);
  const w0 = (2 * Math.PI * freq) / input.sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * Math.max(0.1, q));
  const a0 = 1 + alpha;
  applyBiquadInPlace(out, {
    b0: (1 + cosW0) / 2 / a0,
    b1: -(1 + cosW0) / a0,
    b2: (1 + cosW0) / 2 / a0,
    a1: (-2 * cosW0) / a0,
    a2: (1 - alpha) / a0,
  });
  return out;
}

/**
 * RBJ Audio EQ Cookbook Peaking EQ Filter (Q = 1.0).
 * Matches FFmpeg `equalizer=f=F:t=q:w=1.0:g=G` and Web Audio `BiquadFilterNode(type='peaking', Q=1.0)`.
 */
export function applyBiquadPeakingEqPcm(
  input: AudioBufferPcm,
  centerHz: number,
  gainDb: number,
  q = 1.0
): AudioBufferPcm {
  const out = clonePcm(input);
  if (Math.abs(gainDb) < 0.05) return out;
  const freq = clamp(centerHz, 20, input.sampleRate * 0.45);
  const A = Math.pow(10, clamp(gainDb, -24, 24) / 40);
  const w0 = (2 * Math.PI * freq) / input.sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * Math.max(0.1, q));
  const a0 = 1 + alpha / A;
  applyBiquadInPlace(out, {
    b0: (1 + alpha * A) / a0,
    b1: (-2 * cosW0) / a0,
    b2: (1 - alpha * A) / a0,
    a1: (-2 * cosW0) / a0,
    a2: (1 - alpha / A) / a0,
  });
  return out;
}

/**
 * RBJ 2nd-order Low-Pass Filter used strictly for real-time preview denoise approximation.
 */
export function applyBiquadLowPassPcm(
  input: AudioBufferPcm,
  cutoffHz: number,
  q = Math.SQRT1_2
): AudioBufferPcm {
  const out = clonePcm(input);
  const freq = clamp(cutoffHz, 200, input.sampleRate * 0.45);
  const w0 = (2 * Math.PI * freq) / input.sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * Math.max(0.1, q));
  const a0 = 1 + alpha;
  applyBiquadInPlace(out, {
    b0: (1 - cosW0) / 2 / a0,
    b1: (1 - cosW0) / a0,
    b2: (1 - cosW0) / 2 / a0,
    a1: (-2 * cosW0) / a0,
    a2: (1 - alpha) / a0,
  });
  return out;
}

/**
 * Stereo linked RMS downward compressor.
 * Matches FFmpeg `acompressor=threshold=T:ratio=R:attack=A:release=Rel:knee=1:detection=rms:link=average:makeup=1`.
 */
export function applyCompressorPcm(
  input: AudioBufferPcm,
  opts: {
    thresholdDb: number;
    ratio: number;
    attackMs?: number;
    releaseMs?: number;
  }
): AudioBufferPcm {
  const out = clonePcm(input);
  const thresholdLin = dbToLinear(clamp(opts.thresholdDb, -60, 0));
  const ratio = clamp(opts.ratio, 1, 20);
  const attackSec = clamp(opts.attackMs ?? 10, 0.5, 2000) / 1000;
  const releaseSec = clamp(opts.releaseMs ?? 120, 5, 9000) / 1000;
  const attackCoeff = Math.exp(-1 / (attackSec * input.sampleRate));
  const releaseCoeff = Math.exp(-1 / (releaseSec * input.sampleRate));

  const left = out.channels[0];
  const right = out.channels[1];
  let envSq = 0;

  for (let i = 0; i < out.length; i++) {
    const power = 0.5 * (left[i] * left[i] + right[i] * right[i]);
    const coeff = power > envSq ? attackCoeff : releaseCoeff;
    envSq = coeff * envSq + (1 - coeff) * power;
    const level = Math.sqrt(Math.max(0, envSq));
    let gain = 1;
    if (level > thresholdLin && ratio > 1) {
      gain = Math.pow(level / thresholdLin, 1 / ratio - 1);
    }
    left[i] *= gain;
    right[i] *= gain;
  }
  return out;
}

/**
 * Stereo sidechain compressor (Auto-Ducking) driven by editable model parameters.
 * Matches FFmpeg `sidechaincompress=threshold=T:ratio=R:attack=A:release=Rel:knee=1:detection=rms:link=average:makeup=1`.
 */
export function applySidechainDuckingPcm(
  background: AudioBufferPcm,
  sidechain: AudioBufferPcm,
  opts: {
    thresholdDb: number;
    ratio: number;
    attackMs: number;
    releaseMs: number;
  }
): AudioBufferPcm {
  const out = clonePcm(background);
  const thresholdLin = dbToLinear(clamp(opts.thresholdDb, -50, -4));
  const ratio = clamp(opts.ratio, 1.5, 20);
  const attackSec = clamp(opts.attackMs, 1, 500) / 1000;
  const releaseSec = clamp(opts.releaseMs, 20, 2000) / 1000;
  const attackCoeff = Math.exp(-1 / (attackSec * background.sampleRate));
  const releaseCoeff = Math.exp(-1 / (releaseSec * background.sampleRate));

  const bgL = out.channels[0];
  const bgR = out.channels[1];
  const scL = sidechain.channels[0];
  const scR = sidechain.channels[1];
  const scLen = sidechain.length;
  let envSq = 0;

  for (let i = 0; i < out.length; i++) {
    const sL = i < scLen ? scL[i] : 0;
    const sR = i < scLen ? scR[i] : 0;
    const power = 0.5 * (sL * sL + sR * sR);
    const coeff = power > envSq ? attackCoeff : releaseCoeff;
    envSq = coeff * envSq + (1 - coeff) * power;
    const level = Math.sqrt(Math.max(0, envSq));
    let gain = 1;
    if (level > thresholdLin && ratio > 1) {
      gain = Math.pow(level / thresholdLin, 1 / ratio - 1);
    }
    bgL[i] *= gain;
    bgR[i] *= gain;
  }
  return out;
}

/**
 * Brickwall peak limiter with lookahead envelope and NO auto-makeup gain.
 * Matches FFmpeg `alimiter=limit=L:attack=2:release=50:level=0:asc=0` and guarantees
 * zero samples exceed ceiling Linear (`|sample| <= limit < 1.0`).
 */
export function applyBrickwallLimiterPcm(
  input: AudioBufferPcm,
  opts?: {
    ceilingDb?: number;
    attackMs?: number;
    releaseMs?: number;
  }
): AudioBufferPcm {
  const ceilingDb = clamp(opts?.ceilingDb ?? DEFAULT_MASTER_LIMITER_CEILING_DB, -6, -0.1);
  const limit = dbToLinear(ceilingDb);
  const attackMs = clamp(opts?.attackMs ?? 2, 0.5, 50);
  const releaseMs = clamp(opts?.releaseMs ?? 50, 5, 1000);
  const lookaheadSamples = Math.max(1, Math.round((attackMs / 1000) * input.sampleRate));
  const releaseCoeff = Math.exp(-1 / ((releaseMs / 1000) * input.sampleRate));

  const out = createSilentPcm(input.length, input.sampleRate);
  const inL = input.channels[0];
  const inR = input.channels[1];
  const outL = out.channels[0];
  const outR = out.channels[1];

  let currentGain = 1;

  for (let i = 0; i < input.length; i++) {
    // Look ahead over the short attack window to prevent overshoot
    const end = Math.min(input.length, i + lookaheadSamples);
    let peak = 0;
    for (let k = i; k < end; k++) {
      const p = Math.max(Math.abs(inL[k]), Math.abs(inR[k]));
      if (p > peak) peak = p;
    }
    const desiredGain = peak > limit ? limit / peak : 1;
    if (desiredGain < currentGain) {
      currentGain = desiredGain;
    } else {
      currentGain = releaseCoeff * currentGain + (1 - releaseCoeff) * desiredGain;
    }
    outL[i] = clamp(inL[i] * currentGain, -limit, limit);
    outR[i] = clamp(inR[i] * currentGain, -limit, limit);
  }
  return out;
}

/**
 * Sums multiple stereo PCM buffers (equivalent to FFmpeg `amix=normalize=0`) and
 * applies master bus clipping protection when enabled.
 */
export function mixMasterBusPcm(
  tracks: AudioBufferPcm[],
  opts?: {
    sampleRate?: number;
    masterLimiterEnabled?: boolean;
    masterLimiterCeilingDb?: number;
  }
): AudioBufferPcm {
  const sampleRate = opts?.sampleRate ?? tracks[0]?.sampleRate ?? STANDARD_AUDIO_SAMPLE_RATE;
  const maxLen = tracks.reduce((acc, t) => Math.max(acc, t.length), 0);
  const summed = createSilentPcm(maxLen, sampleRate);
  for (const track of tracks) {
    const len = Math.min(maxLen, track.length);
    for (let i = 0; i < len; i++) {
      summed.channels[0][i] += track.channels[0][i];
      summed.channels[1][i] += track.channels[1][i];
    }
  }
  if (opts?.masterLimiterEnabled === false) {
    return summed;
  }
  return applyBrickwallLimiterPcm(summed, {
    ceilingDb: opts?.masterLimiterCeilingDb ?? DEFAULT_MASTER_LIMITER_CEILING_DB,
    attackMs: 2,
    releaseMs: 50,
  });
}

/**
 * Computes RMS level (dBFS), sample peak (dBFS / linear), and clipped sample count (|x| >= 0.9999).
 * Optional startSec/endSec slice allows measuring steady-state windows without attack transients.
 */
export function computeAudioParityMetrics(
  buf: AudioBufferPcm,
  window?: { startSec?: number; endSec?: number }
): AudioParityMetrics {
  const startIdx = clamp(
    Math.round((window?.startSec ?? 0) * buf.sampleRate),
    0,
    buf.length
  );
  const endIdx = clamp(
    window?.endSec !== undefined ? Math.round(window.endSec * buf.sampleRate) : buf.length,
    startIdx,
    buf.length
  );
  const count = Math.max(1, endIdx - startIdx);

  let sumSq = 0;
  let peakLinear = 0;
  let clippedSamples = 0;

  for (let ch = 0; ch < 2; ch++) {
    const arr = buf.channels[ch];
    for (let i = startIdx; i < endIdx; i++) {
      const v = arr[i];
      const abs = Math.abs(v);
      sumSq += v * v;
      if (abs > peakLinear) peakLinear = abs;
      if (abs >= 0.9999) clippedSamples++;
    }
  }

  const rmsLinear = Math.sqrt(sumSq / (count * 2));
  return {
    rmsLinear,
    rmsDb: linearToDb(rmsLinear),
    peakLinear,
    peakDb: linearToDb(peakLinear),
    clippedSamples,
    durationSec: buf.length / buf.sampleRate,
  };
}

/**
 * Exact single-bin DFT (Goertzel algorithm) returning the RMS magnitude in dBFS at targetHz.
 * Ideal for verifying exact frequency response parity across HPF and 3-band EQ.
 */
export function measureToneMagnitudeDb(
  buf: AudioBufferPcm,
  targetHz: number,
  window?: { startSec?: number; endSec?: number }
): number {
  const startIdx = clamp(
    Math.round((window?.startSec ?? 0) * buf.sampleRate),
    0,
    buf.length
  );
  const endIdx = clamp(
    window?.endSec !== undefined ? Math.round(window.endSec * buf.sampleRate) : buf.length,
    startIdx,
    buf.length
  );
  const N = Math.max(1, endIdx - startIdx);
  const w = (2 * Math.PI * targetHz) / buf.sampleRate;
  const cosW = Math.cos(w);
  const sinW = Math.sin(w);

  // Average L+R mono projection for symmetric stereo measurements
  let re = 0;
  let im = 0;
  const L = buf.channels[0];
  const R = buf.channels[1];
  // Use Hann window to avoid spectral leakage when N isn't an exact integer number of cycles
  let winSum = 0;
  for (let n = 0; n < N; n++) {
    const win = 0.5 * (1 - Math.cos((2 * Math.PI * n) / Math.max(1, N - 1)));
    winSum += win;
    const sample = 0.5 * (L[startIdx + n] + R[startIdx + n]) * win;
    const angle = w * n;
    re += sample * Math.cos(angle);
    im -= sample * Math.sin(angle);
  }
  void cosW;
  void sinW;
  const amp = (2 * Math.hypot(re, im)) / Math.max(1e-9, winSum);
  const rms = amp / Math.SQRT2;
  return linearToDb(rms);
}

/**
 * Locates the sample index of the highest peak impulse in a buffer for sync/latency verification.
 */
export function measureImpulsePeakSampleIndex(buf: AudioBufferPcm): number {
  let bestIdx = 0;
  let bestVal = -1;
  const L = buf.channels[0];
  const R = buf.channels[1];
  for (let i = 0; i < buf.length; i++) {
    const mag = Math.max(Math.abs(L[i]), Math.abs(R[i]));
    if (mag > bestVal) {
      bestVal = mag;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Decodes interleaved 32-bit float little-endian stereo PCM (FFmpeg `-f f32le -ac 2 -ar 48000`)
 * into an AudioBufferPcm.
 */
export function decodeInterleavedF32Stereo(
  raw: Uint8Array,
  sampleRate = STANDARD_AUDIO_SAMPLE_RATE
): AudioBufferPcm {
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const frameCount = Math.floor(raw.byteLength / 8);
  const out = createSilentPcm(frameCount, sampleRate);
  for (let i = 0; i < frameCount; i++) {
    out.channels[0][i] = view.getFloat32(i * 8, true);
    out.channels[1][i] = view.getFloat32(i * 8 + 4, true);
  }
  return out;
}

/**
 * Encodes an AudioBufferPcm into interleaved 32-bit float little-endian stereo bytes.
 */
export function encodeInterleavedF32Stereo(buf: AudioBufferPcm): Uint8Array {
  const bytes = new Uint8Array(buf.length * 8);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < buf.length; i++) {
    view.setFloat32(i * 8, buf.channels[0][i], true);
    view.setFloat32(i * 8 + 4, buf.channels[1][i], true);
  }
  return bytes;
}

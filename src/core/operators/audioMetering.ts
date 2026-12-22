import { clamp } from '../editing/evaluation';
import type { AudioLoudnessReport } from '../types';
import {
  computeAudioParityMetrics,
  linearToDb,
  type AudioBufferPcm,
} from './audioDsp';

/**
 * Exact ITU-R BS.1770-4 K-weighting biquad stages at 48 kHz
 * (Stage 1: head-acoustics +4 dB high-shelf; Stage 2: RLB ~38 Hz high-pass).
 */
interface Biquad {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

const BS1770_STAGE1_48K: Biquad = {
  b0: 1.53512485958697,
  b1: -2.69169618940638,
  b2: 1.19839281085285,
  a1: -1.69065929318241,
  a2: 0.73248077421585,
};

const BS1770_STAGE2_48K: Biquad = {
  b0: 1.0,
  b1: -2.0,
  b2: 1.0,
  a1: -1.99004745483398,
  a2: 0.99007225036621,
};

function computeKWeightingStages(sampleRate: number): [Biquad, Biquad] {
  if (Math.abs(sampleRate - 48000) < 1) {
    return [BS1770_STAGE1_48K, BS1770_STAGE2_48K];
  }
  // Bilinear transform generalization for non-48 kHz rates
  const f0Shelf = 1681.974450955533;
  const gDb = 3.999843853973347;
  const qShelf = 0.7071752369554196;
  const k1 = Math.tan((Math.PI * f0Shelf) / sampleRate);
  const vh = Math.pow(10, gDb / 20);
  const vb = Math.pow(vh, 0.4996667741545416);
  const a01 = 1 + k1 / qShelf + k1 * k1;
  const stage1: Biquad = {
    b0: (vh + (vb * k1) / qShelf + k1 * k1) / a01,
    b1: (2 * (k1 * k1 - vh)) / a01,
    b2: (vh - (vb * k1) / qShelf + k1 * k1) / a01,
    a1: (2 * (k1 * k1 - 1)) / a01,
    a2: (1 - k1 / qShelf + k1 * k1) / a01,
  };

  const f0Hp = 38.13547087602444;
  const qHp = 0.5003270373238773;
  const k2 = Math.tan((Math.PI * f0Hp) / sampleRate);
  const a02 = 1 + k2 / qHp + k2 * k2;
  const stage2: Biquad = {
    b0: 1 / a02,
    b1: -2 / a02,
    b2: 1 / a02,
    a1: (2 * (k2 * k2 - 1)) / a02,
    a2: (1 - k2 / qHp + k2 * k2) / a02,
  };
  return [stage1, stage2];
}

function filterChannelBiquad(input: Float32Array, c: Biquad): Float32Array {
  const out = new Float32Array(input.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < input.length; i++) {
    const x0 = input[i];
    const y0 = c.b0 * x0 + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
    out[i] = y0;
  }
  return out;
}

/**
 * Computes 4x oversampled True Peak (dBTP) using a 12-tap Hann-windowed sinc
 * polyphase interpolator (ITU-R BS.1770-4 Annex 2).
 */
const TP_HALF = 6;
const TP_TAPS = TP_HALF * 2;
const TP_PHASES: Float32Array[] = [1, 2, 3].map((phase) => {
  const frac = phase / 4;
  const coeffs = new Float32Array(TP_TAPS);
  let sum = 0;
  for (let k = 0; k < TP_TAPS; k++) {
    const n = k - TP_HALF + 1 - frac;
    const sinc = Math.abs(n) < 1e-9 ? 1 : Math.sin(Math.PI * n) / (Math.PI * n);
    const win = 0.5 * (1 - Math.cos((2 * Math.PI * (k + 0.5)) / TP_TAPS));
    const v = sinc * win;
    coeffs[k] = v;
    sum += v;
  }
  for (let k = 0; k < TP_TAPS; k++) {
    coeffs[k] /= sum;
  }
  return coeffs;
});

export function measureTruePeakLinear(buf: AudioBufferPcm): number {
  let maxPeak = 0;
  const n = buf.length;
  for (let ch = 0; ch < 2; ch++) {
    const arr = buf.channels[ch];
    for (let i = 0; i < n; i++) {
      const s0 = Math.abs(arr[i]);
      if (s0 > maxPeak) maxPeak = s0;
      if (i >= TP_HALF && i + TP_HALF < n) {
        for (let p = 0; p < 3; p++) {
          const coeffs = TP_PHASES[p];
          let acc = 0;
          const base = i - TP_HALF + 1;
          for (let k = 0; k < TP_TAPS; k++) {
            acc += arr[base + k] * coeffs[k];
          }
          const absVal = Math.abs(acc);
          if (absVal > maxPeak) maxPeak = absVal;
        }
      }
    }
  }
  return maxPeak;
}

export function measureTruePeakDbtp(buf: AudioBufferPcm): number {
  return linearToDb(measureTruePeakLinear(buf));
}

/**
 * Stereo mono-phase correlation in [-1, +1].
 * +1 = identical mono/in-phase stereo; 0 = uncorrelated stereo; -1 = inverted polarity (mono cancellation).
 */
export function measureStereoPhaseCorrelation(buf: AudioBufferPcm): number {
  const L = buf.channels[0];
  const R = buf.channels[1];
  let sumLR = 0;
  let sumL2 = 0;
  let sumR2 = 0;
  for (let i = 0; i < buf.length; i++) {
    const l = L[i];
    const r = R[i];
    sumLR += l * r;
    sumL2 += l * l;
    sumR2 += r * r;
  }
  const denom = Math.sqrt(sumL2 * sumR2);
  if (denom <= 1e-12) return 1;
  return clamp(sumLR / denom, -1, 1);
}

/**
 * Full ITU-R BS.1770-4 / EBU R128 loudness analysis:
 * - Momentary max (400 ms sliding blocks, 100 ms hop)
 * - Short-term max (3 s blocks, 100 ms hop)
 * - Dual-stage gated Integrated LUFS (-70 LUFS absolute, -10 LU relative)
 * - Loudness Range (LRA, 10th-95th percentile of gated short-term blocks)
 * - 4x oversampled True Peak (dBTP), Sample Peak, RMS, and Stereo Phase Correlation.
 */
export function measureAudioLoudness(buf: AudioBufferPcm): AudioLoudnessReport {
  const basic = computeAudioParityMetrics(buf);
  const truePeakDbtp = measureTruePeakDbtp(buf);
  const phaseCorrelation = measureStereoPhaseCorrelation(buf);

  if (buf.length === 0) {
    return {
      integratedLufs: -70,
      shortTermMaxLufs: -70,
      momentaryMaxLufs: -70,
      loudnessRangeLu: 0,
      truePeakDbtp: -140,
      samplePeakDb: -140,
      rmsDb: -140,
      phaseCorrelation: 1,
      durationSec: 0,
    };
  }

  const [s1, s2] = computeKWeightingStages(buf.sampleRate);
  const kL = filterChannelBiquad(filterChannelBiquad(buf.channels[0], s1), s2);
  const kR = filterChannelBiquad(filterChannelBiquad(buf.channels[1], s1), s2);

  // Build cumulative energy prefix sums for O(1) sliding window queries
  const n = buf.length;
  const prefixEnergy = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    // Stereo weighting: G_L = 1.0, G_R = 1.0 (BS.1770-4 sums weighted channel mean squares)
    prefixEnergy[i + 1] = prefixEnergy[i] + kL[i] * kL[i] + kR[i] * kR[i];
  }

  const hopSamples = Math.max(1, Math.round(0.1 * buf.sampleRate));
  const momSamples = Math.max(1, Math.round(0.4 * buf.sampleRate));
  const stSamples = Math.max(1, Math.round(3.0 * buf.sampleRate));

  const blockMeanSquares: number[] = [];
  let momentaryMaxLufs = -70;

  if (n < momSamples) {
    const ms = prefixEnergy[n] / Math.max(1, n);
    if (ms > 1e-12) {
      const lufs = -0.691 + 10 * Math.log10(ms);
      momentaryMaxLufs = lufs;
      blockMeanSquares.push(ms);
    }
  } else {
    for (let start = 0; start + momSamples <= n; start += hopSamples) {
      const ms = (prefixEnergy[start + momSamples] - prefixEnergy[start]) / momSamples;
      blockMeanSquares.push(ms);
      if (ms > 1e-12) {
        const lufs = -0.691 + 10 * Math.log10(ms);
        if (lufs > momentaryMaxLufs) momentaryMaxLufs = lufs;
      }
    }
  }

  // Stage 1: Absolute gate (-70 LUFS)
  const absGateMs = Math.pow(10, (-70 + 0.691) / 10);
  const absPassed = blockMeanSquares.filter((ms) => ms > absGateMs);
  let integratedLufs = -70;

  if (absPassed.length > 0) {
    const ungatedMean = absPassed.reduce((a, b) => a + b, 0) / absPassed.length;
    const ungatedLufs = -0.691 + 10 * Math.log10(ungatedMean);
    const relGateLufs = ungatedLufs - 10;
    const relGateMs = Math.pow(10, (relGateLufs + 0.691) / 10);
    const relPassed = absPassed.filter((ms) => ms > relGateMs);
    if (relPassed.length > 0) {
      const finalMean = relPassed.reduce((a, b) => a + b, 0) / relPassed.length;
      integratedLufs = -0.691 + 10 * Math.log10(finalMean);
    } else {
      integratedLufs = ungatedLufs;
    }
  }

  // Short-term (3 s) blocks & Loudness Range (LRA)
  const stLufsList: number[] = [];
  let shortTermMaxLufs = momentaryMaxLufs;
  if (n >= stSamples) {
    shortTermMaxLufs = -70;
    for (let start = 0; start + stSamples <= n; start += hopSamples) {
      const ms = (prefixEnergy[start + stSamples] - prefixEnergy[start]) / stSamples;
      if (ms > absGateMs) {
        const lufs = -0.691 + 10 * Math.log10(ms);
        stLufsList.push(lufs);
        if (lufs > shortTermMaxLufs) shortTermMaxLufs = lufs;
      }
    }
  }

  let loudnessRangeLu = 0;
  if (stLufsList.length >= 2) {
    const stPowerMean =
      stLufsList.reduce((acc, v) => acc + Math.pow(10, (v + 0.691) / 10), 0) / stLufsList.length;
    const stRelThreshold = -0.691 + 10 * Math.log10(stPowerMean) - 20;
    const gatedSt = stLufsList.filter((v) => v >= stRelThreshold).sort((a, b) => a - b);
    if (gatedSt.length >= 2) {
      const p10 = gatedSt[Math.floor((gatedSt.length - 1) * 0.1)];
      const p95 = gatedSt[Math.floor((gatedSt.length - 1) * 0.95)];
      loudnessRangeLu = Math.max(0, p95 - p10);
    }
  }

  const round2 = (v: number) => Math.round(v * 100) / 100;
  return {
    integratedLufs: round2(clamp(integratedLufs, -70, 12)),
    shortTermMaxLufs: round2(clamp(shortTermMaxLufs, -70, 12)),
    momentaryMaxLufs: round2(clamp(momentaryMaxLufs, -70, 12)),
    loudnessRangeLu: round2(loudnessRangeLu),
    truePeakDbtp: round2(clamp(truePeakDbtp, -140, 12)),
    samplePeakDb: round2(clamp(basic.peakDb, -140, 12)),
    rmsDb: round2(clamp(basic.rmsDb, -140, 12)),
    phaseCorrelation: Math.round(phaseCorrelation * 1000) / 1000,
    durationSec: round2(basic.durationSec),
  };
}

/**
 * Computes a 32-band logarithmic spectrum (20 Hz to 20 kHz, values in dBFS [-80..0])
 * using an in-place radix-2 Cooley-Tukey FFT on the latest mono-summed window.
 */
export interface SpectrumBandPoint {
  centerHz: number;
  levelDb: number;
}

function radix2Fft(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wLenRe = Math.cos(ang);
    const wLenIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      const half = len >> 1;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
        const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[i + j + half] = uRe - vRe;
        im[i + j + half] = uIm - vIm;
        const nextRe = wRe * wLenRe - wIm * wLenIm;
        wIm = wRe * wLenIm + wIm * wLenRe;
        wRe = nextRe;
      }
    }
  }
}

export function computeLogSpectrumBands(
  buf: AudioBufferPcm,
  bandCount = 32,
  fftSize = 2048
): SpectrumBandPoint[] {
  const n = Math.max(256, Math.min(4096, fftSize));
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  const start = Math.max(0, buf.length - n);
  const available = Math.min(n, buf.length);
  const L = buf.channels[0];
  const R = buf.channels[1];
  for (let i = 0; i < available; i++) {
    const win = 0.5 * (1 - Math.cos((2 * Math.PI * i) / Math.max(1, available - 1)));
    re[i] = 0.5 * (L[start + i] + R[start + i]) * win;
  }
  radix2Fft(re, im);

  const half = n >> 1;
  const binHz = buf.sampleRate / n;
  const minHz = 20;
  const maxHz = Math.min(20000, buf.sampleRate * 0.48);
  const ratio = Math.pow(maxHz / minHz, 1 / bandCount);
  const result: SpectrumBandPoint[] = [];

  for (let b = 0; b < bandCount; b++) {
    const fLow = minHz * Math.pow(ratio, b);
    const fHigh = minHz * Math.pow(ratio, b + 1);
    const centerHz = Math.round(Math.sqrt(fLow * fHigh));
    const binStart = Math.max(1, Math.floor(fLow / binHz));
    const binEnd = Math.min(half - 1, Math.max(binStart, Math.ceil(fHigh / binHz)));
    let maxMag = 0;
    for (let k = binStart; k <= binEnd; k++) {
      const mag = (2 * Math.hypot(re[k], im[k])) / n;
      if (mag > maxMag) maxMag = mag;
    }
    result.push({
      centerHz,
      levelDb: Math.round(clamp(linearToDb(maxMag), -80, 0) * 10) / 10,
    });
  }
  return result;
}

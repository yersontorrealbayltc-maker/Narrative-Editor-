import { clamp } from '../editing/evaluation';
import type { RasterFrame } from './types';

function clampByte(v: number): number {
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return Math.round(v);
}

function buildGaussianKernel1D(sigma: number): Float32Array {
  const half = Math.max(1, Math.min(36, Math.ceil(sigma * 2.5)));
  const len = half * 2 + 1;
  const kernel = new Float32Array(len);
  const twoSigmaSq = 2 * sigma * sigma;
  let sum = 0;
  for (let i = -half; i <= half; i++) {
    const w = Math.exp(-(i * i) / twoSigmaSq);
    kernel[i + half] = w;
    sum += w;
  }
  for (let i = 0; i < len; i++) {
    kernel[i] /= sum;
  }
  return kernel;
}

/**
 * 1D Directional Gaussian Blur (horizontal or vertical) matching FFmpeg gblur
 * with sigma on the active axis and minimal sigmaV/sigma on the orthogonal axis.
 */
export function applyDirectionalBlurRaster(
  input: RasterFrame,
  output: RasterFrame,
  radius: number,
  angle: 'horizontal' | 'vertical'
): void {
  const sigma = clamp(radius, 0, 24);
  if (sigma <= 0.15) {
    output.data.set(input.data);
    return;
  }
  const w = input.width;
  const h = input.height;
  const src = input.data;
  const dst = output.data;
  const kernel = buildGaussianKernel1D(sigma);
  const half = (kernel.length - 1) >> 1;

  if (angle === 'horizontal') {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        for (let k = -half; k <= half; k++) {
          const sx = Math.max(0, Math.min(w - 1, x + k));
          const idx = (row + sx) * 4;
          const kw = kernel[k + half];
          r += src[idx] * kw;
          g += src[idx + 1] * kw;
          b += src[idx + 2] * kw;
          a += src[idx + 3] * kw;
        }
        const outIdx = (row + x) * 4;
        dst[outIdx] = clampByte(r);
        dst[outIdx + 1] = clampByte(g);
        dst[outIdx + 2] = clampByte(b);
        dst[outIdx + 3] = clampByte(a);
      }
    }
    return;
  }

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let k = -half; k <= half; k++) {
        const sy = Math.max(0, Math.min(h - 1, y + k));
        const idx = (sy * w + x) * 4;
        const kw = kernel[k + half];
        r += src[idx] * kw;
        g += src[idx + 1] * kw;
        b += src[idx + 2] * kw;
        a += src[idx + 3] * kw;
      }
      const outIdx = (row + x) * 4;
      dst[outIdx] = clampByte(r);
      dst[outIdx + 1] = clampByte(g);
      dst[outIdx + 2] = clampByte(b);
      dst[outIdx + 3] = clampByte(a);
    }
  }
}

/**
 * RGB Chromatic Aberration splitting R (-shift) and B (+shift) along X or Y,
 * exact match for FFmpeg planar gbrp geq channel shift.
 */
export function applyChromaticAberrationRaster(
  input: RasterFrame,
  output: RasterFrame,
  shiftPx: number,
  angle: 'horizontal' | 'vertical',
  mix = 1
): void {
  const s = Math.round(clamp(shiftPx, 0, 24));
  const k = clamp(mix, 0, 1);
  if (s <= 0 || k <= 0.001) {
    output.data.set(input.data);
    return;
  }
  const w = input.width;
  const h = input.height;
  const src = input.data;
  const dst = output.data;
  const invK = 1 - k;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const rx = angle === 'horizontal' ? Math.max(0, Math.min(w - 1, x - s)) : x;
      const ry = angle === 'vertical' ? Math.max(0, Math.min(h - 1, y - s)) : y;
      const bx = angle === 'horizontal' ? Math.max(0, Math.min(w - 1, x + s)) : x;
      const by = angle === 'vertical' ? Math.max(0, Math.min(h - 1, y + s)) : y;

      const rSample = src[(ry * w + rx) * 4];
      const gSample = src[idx + 1];
      const bSample = src[(by * w + bx) * 4 + 2];

      dst[idx] = clampByte(src[idx] * invK + rSample * k);
      dst[idx + 1] = clampByte(src[idx + 1] * invK + gSample * k);
      dst[idx + 2] = clampByte(src[idx + 2] * invK + bSample * k);
      dst[idx + 3] = src[idx + 3];
    }
  }
}

/**
 * Block Mosaic / Pixelate sampling the center of each blockSize x blockSize cell,
 * matching FFmpeg gbrp geq block quantization pixel-for-pixel.
 */
export function applyPixelateRaster(
  input: RasterFrame,
  output: RasterFrame,
  blockSize: number,
  mix = 1
): void {
  const b = Math.max(2, Math.min(48, Math.round(blockSize)));
  const k = clamp(mix, 0, 1);
  if (k <= 0.001) {
    output.data.set(input.data);
    return;
  }
  const w = input.width;
  const h = input.height;
  const src = input.data;
  const dst = output.data;
  const half = Math.floor(b / 2);
  const invK = 1 - k;

  for (let y = 0; y < h; y++) {
    const sy = Math.min(h - 1, Math.floor(y / b) * b + half);
    for (let x = 0; x < w; x++) {
      const sx = Math.min(w - 1, Math.floor(x / b) * b + half);
      const idx = (y * w + x) * 4;
      const sIdx = (sy * w + sx) * 4;
      dst[idx] = clampByte(src[idx] * invK + src[sIdx] * k);
      dst[idx + 1] = clampByte(src[idx + 1] * invK + src[sIdx + 1] * k);
      dst[idx + 2] = clampByte(src[idx + 2] * invK + src[sIdx + 2] * k);
      dst[idx + 3] = src[idx + 3];
    }
  }
}

/**
 * Deterministic spatial film grain using trigonometric hash identical to FFmpeg gbrp geq.
 * Uses (fract(sin(X*12.9898 + Y*78.233) * 43758.5453) * 2 - 1) * (amount * 72).
 */
export function applyFilmGrainRaster(
  input: RasterFrame,
  output: RasterFrame,
  amount: number,
  monochrome = true
): void {
  const amt = clamp(amount, 0, 1);
  if (amt <= 0.001) {
    output.data.set(input.data);
    return;
  }
  const w = input.width;
  const h = input.height;
  const src = input.data;
  const dst = output.data;
  const amp = amt * 72;

  const hashSigned = (val: number): number => {
    const s = Math.sin(val) * 43758.5453;
    const frac = s - Math.floor(s);
    return frac * 2 - 1;
  };

  for (let y = 0; y < h; y++) {
    const yTerm = y * 78.233;
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const base = x * 12.9898 + yTerm;
      const nr = hashSigned(base) * amp;
      if (monochrome) {
        dst[idx] = clampByte(src[idx] + nr);
        dst[idx + 1] = clampByte(src[idx + 1] + nr);
        dst[idx + 2] = clampByte(src[idx + 2] + nr);
      } else {
        const ng = hashSigned(base + 19.19) * amp;
        const nb = hashSigned(base + 47.73) * amp;
        dst[idx] = clampByte(src[idx] + nr);
        dst[idx + 1] = clampByte(src[idx + 1] + ng);
        dst[idx + 2] = clampByte(src[idx + 2] + nb);
      }
      dst[idx + 3] = src[idx + 3];
    }
  }
}

/**
 * Classic RGB Sepia tone matrix blended with original by intensity [0..1].
 */
export function applySepiaRaster(
  input: RasterFrame,
  output: RasterFrame,
  intensity: number
): void {
  const k = clamp(intensity, 0, 1);
  if (k <= 0.001) {
    output.data.set(input.data);
    return;
  }
  const src = input.data;
  const dst = output.data;
  const invK = 1 - k;

  for (let i = 0; i < src.length; i += 4) {
    const r = src[i];
    const g = src[i + 1];
    const b = src[i + 2];
    const sr = Math.min(255, 0.393 * r + 0.769 * g + 0.189 * b);
    const sg = Math.min(255, 0.349 * r + 0.686 * g + 0.168 * b);
    const sb = Math.min(255, 0.272 * r + 0.534 * g + 0.131 * b);
    dst[i] = clampByte(r * invK + sr * k);
    dst[i + 1] = clampByte(g * invK + sg * k);
    dst[i + 2] = clampByte(b * invK + sb * k);
    dst[i + 3] = src[i + 3];
  }
}

/**
 * RGB Color Invert / Negative blended with original by intensity [0..1].
 */
export function applyInvertRaster(
  input: RasterFrame,
  output: RasterFrame,
  intensity: number
): void {
  const k = clamp(intensity, 0, 1);
  if (k <= 0.001) {
    output.data.set(input.data);
    return;
  }
  const src = input.data;
  const dst = output.data;
  const invK = 1 - k;

  for (let i = 0; i < src.length; i += 4) {
    const r = src[i];
    const g = src[i + 1];
    const b = src[i + 2];
    dst[i] = clampByte(r * invK + (255 - r) * k);
    dst[i + 1] = clampByte(g * invK + (255 - g) * k);
    dst[i + 2] = clampByte(b * invK + (255 - b) * k);
    dst[i + 3] = src[i + 3];
  }
}

/**
 * RGB Posterize (tone level quantization to [2..16] discrete levels per channel).
 */
export function applyPosterizeRaster(
  input: RasterFrame,
  output: RasterFrame,
  levels: number,
  mix = 1
): void {
  const steps = Math.max(1, Math.min(15, Math.round(clamp(levels, 2, 16)) - 1));
  const k = clamp(mix, 0, 1);
  if (k <= 0.001) {
    output.data.set(input.data);
    return;
  }
  const src = input.data;
  const dst = output.data;
  const invK = 1 - k;
  const scale = 255 / steps;

  for (let i = 0; i < src.length; i += 4) {
    const r = src[i];
    const g = src[i + 1];
    const b = src[i + 2];
    const pr = Math.floor((r / 255) * steps + 0.5) * scale;
    const pg = Math.floor((g / 255) * steps + 0.5) * scale;
    const pb = Math.floor((b / 255) * steps + 0.5) * scale;
    dst[i] = clampByte(r * invK + pr * k);
    dst[i + 1] = clampByte(g * invK + pg * k);
    dst[i + 2] = clampByte(b * invK + pb * k);
    dst[i + 3] = src[i + 3];
  }
}

/**
 * High-contrast Luma Threshold (B&W binary cutoff at [0..1], blended by mix).
 */
export function applyThresholdRaster(
  input: RasterFrame,
  output: RasterFrame,
  cutoff: number,
  mix = 1
): void {
  const c255 = clamp(cutoff, 0, 1) * 255;
  const k = clamp(mix, 0, 1);
  if (k <= 0.001) {
    output.data.set(input.data);
    return;
  }
  const src = input.data;
  const dst = output.data;
  const invK = 1 - k;

  for (let i = 0; i < src.length; i += 4) {
    const r = src[i];
    const g = src[i + 1];
    const b = src[i + 2];
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    const bw = luma >= c255 ? 255 : 0;
    dst[i] = clampByte(r * invK + bw * k);
    dst[i + 1] = clampByte(g * invK + bw * k);
    dst[i + 2] = clampByte(b * invK + bw * k);
    dst[i + 3] = src[i + 3];
  }
}

export type MirrorEffectMode =
  | 'flip_h'
  | 'flip_v'
  | 'mirror_left'
  | 'mirror_right'
  | 'mirror_top';

/**
 * Flip & Kaleidoscope Mirror geometry operator matching FFmpeg hflip/vflip/gbrp geq.
 */
export function applyMirrorRaster(
  input: RasterFrame,
  output: RasterFrame,
  mode: MirrorEffectMode
): void {
  const w = input.width;
  const h = input.height;
  const src = input.data;
  const dst = output.data;
  const halfW = w / 2;
  const halfH = h / 2;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sx = x;
      let sy = y;
      switch (mode) {
        case 'flip_h':
          sx = w - 1 - x;
          break;
        case 'flip_v':
          sy = h - 1 - y;
          break;
        case 'mirror_left':
          sx = x < halfW ? x : w - 1 - x;
          break;
        case 'mirror_right':
          sx = x >= halfW ? x : w - 1 - x;
          break;
        case 'mirror_top':
          sy = y < halfH ? y : h - 1 - y;
          break;
      }
      const dstIdx = (y * w + x) * 4;
      const srcIdx = (sy * w + sx) * 4;
      dst[dstIdx] = src[srcIdx];
      dst[dstIdx + 1] = src[srcIdx + 1];
      dst[dstIdx + 2] = src[srcIdx + 2];
      dst[dstIdx + 3] = src[srcIdx + 3];
    }
  }
}

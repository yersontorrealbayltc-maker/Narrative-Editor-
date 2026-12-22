import { clamp, computeFitDimensions } from '../editing/evaluation';
import type { BlendMode2D } from '../types';
import { blendRgbaFrames } from './blendModes';
import { clearRasterFrame, createRasterFrame, type RasterFrame } from './types';

export function sampleBilinearRgba(
  src: RasterFrame,
  sx: number,
  sy: number,
  out: [number, number, number, number]
): boolean {
  if (sx < -0.5 || sy < -0.5 || sx > src.width - 0.5 || sy > src.height - 0.5) {
    return false;
  }
  const cx = Math.max(0, Math.min(src.width - 1, sx));
  const cy = Math.max(0, Math.min(src.height - 1, sy));
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = Math.min(src.width - 1, x0 + 1);
  const y1 = Math.min(src.height - 1, y0 + 1);
  const fx = cx - x0;
  const fy = cy - y0;

  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;

  const i00 = (y0 * src.width + x0) * 4;
  const i10 = (y0 * src.width + x1) * 4;
  const i01 = (y1 * src.width + x0) * 4;
  const i11 = (y1 * src.width + x1) * 4;
  const d = src.data;

  out[0] = Math.round(d[i00] * w00 + d[i10] * w10 + d[i01] * w01 + d[i11] * w11);
  out[1] = Math.round(d[i00 + 1] * w00 + d[i10 + 1] * w10 + d[i01 + 1] * w01 + d[i11 + 1] * w11);
  out[2] = Math.round(d[i00 + 2] * w00 + d[i10 + 2] * w10 + d[i01 + 2] * w01 + d[i11 + 2] * w11);
  out[3] = Math.round(d[i00 + 3] * w00 + d[i10 + 3] * w10 + d[i01 + 3] * w01 + d[i11 + 3] * w11);
  return true;
}

export function fitRasterFrameCentered(src: RasterFrame, dst: RasterFrame): void {
  clearRasterFrame(dst);
  const width = dst.width;
  const height = dst.height;
  const { drawW, drawH } = computeFitDimensions(src.width, src.height, width, height, 1);
  const offX = (width - drawW) / 2;
  const offY = (height - drawH) / 2;
  const px: [number, number, number, number] = [0, 0, 0, 0];

  for (let y = 0; y < height; y++) {
    const sy = ((y - offY) / Math.max(1, drawH)) * src.height;
    if (sy < 0 || sy >= src.height) continue;
    for (let x = 0; x < width; x++) {
      const sx = ((x - offX) / Math.max(1, drawW)) * src.width;
      if (sx < 0 || sx >= src.width) continue;
      if (sampleBilinearRgba(src, sx, sy, px)) {
        const idx = (y * width + x) * 4;
        dst.data[idx] = px[0];
        dst.data[idx + 1] = px[1];
        dst.data[idx + 2] = px[2];
        dst.data[idx + 3] = px[3];
      }
    }
  }
}

export function applyTransform2dRaster(
  src: RasterFrame,
  dst: RasterFrame,
  params: {
    x?: number;
    y?: number;
    scale?: number;
    rotation?: number;
    anchorX?: number;
    anchorY?: number;
    opacity?: number;
  }
): void {
  const w = dst.width;
  const h = dst.height;
  clearRasterFrame(dst);

  const tx = clamp(Number(params.x ?? 0), -5, 5);
  const ty = clamp(Number(params.y ?? 0), -5, 5);
  const scale = clamp(Number(params.scale ?? 1), 0.05, 10);
  const rotDeg = clamp(Number(params.rotation ?? 0), -3600, 3600);
  const ax = clamp(Number(params.anchorX ?? 0.5), -1, 2);
  const ay = clamp(Number(params.anchorY ?? 0.5), -1, 2);
  const opacity = clamp(Number(params.opacity ?? 1), 0, 1);

  if (opacity <= 0.001) return;

  const anchorSrcX = ax * src.width;
  const anchorSrcY = ay * src.height;
  const anchorDstX = ax * w + tx * (w / 2);
  const anchorDstY = ay * h + ty * (h / 2);

  const rad = (rotDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  const invScale = 1 / scale;

  const dstData = dst.data;
  const px: [number, number, number, number] = [0, 0, 0, 0];

  for (let y = 0; y < h; y++) {
    const dy = y - anchorDstY;
    const rowBase = y * w * 4;
    for (let x = 0; x < w; x++) {
      const dx = x - anchorDstX;
      // Inverse transform: un-translate -> un-rotate -> un-scale -> restore anchor
      const rx = (dx * cosA + dy * sinA) * invScale + anchorSrcX;
      const ry = (-dx * sinA + dy * cosA) * invScale + anchorSrcY;
      if (sampleBilinearRgba(src, rx, ry, px)) {
        const idx = rowBase + x * 4;
        dstData[idx] = px[0];
        dstData[idx + 1] = px[1];
        dstData[idx + 2] = px[2];
        dstData[idx + 3] = Math.round(px[3] * opacity);
      }
    }
  }
}

export function applyColorGradeRaster(
  src: RasterFrame,
  dst: RasterFrame,
  params: {
    brightness?: number;
    exposure?: number;
    contrast?: number;
    saturation?: number;
    temperature?: number;
    lift?: number;
    gamma?: number;
    gain?: number;
  }
): void {
  const brightness = clamp(Number(params.brightness ?? 0), -0.5, 0.5);
  const exposure = clamp(Number(params.exposure ?? 0), -1, 1);
  const contrast = clamp(Number(params.contrast ?? 1), 0.2, 2.5);
  const saturation = clamp(Number(params.saturation ?? 1), 0, 3);
  const temperature = clamp(Number(params.temperature ?? 0), -1, 1);
  const lift = clamp(Number(params.lift ?? 0), -0.5, 0.5);
  const gamma = clamp(Number(params.gamma ?? 1), 0.3, 3);
  const gain = clamp(Number(params.gain ?? 1), 0.3, 3);

  const brightOffset = brightness + exposure * 0.25;
  const invGamma = 1 / gamma;
  const hasLgg =
    Math.abs(lift) >= 0.005 || Math.abs(gamma - 1) >= 0.005 || Math.abs(gain - 1) >= 0.005;
  const tempShiftR = temperature * 0.14;
  const tempShiftB = -temperature * 0.14;

  const sData = src.data;
  const dData = dst.data;
  const len = Math.min(sData.length, dData.length);

  for (let i = 0; i < len; i += 4) {
    let r = sData[i] / 255;
    let g = sData[i + 1] / 255;
    let b = sData[i + 2] / 255;

    // Contrast around midpoint 0.5, then brightness + exposure offset (matching FFmpeg eq)
    r = (r - 0.5) * contrast + 0.5 + brightOffset;
    g = (g - 0.5) * contrast + 0.5 + brightOffset;
    b = (b - 0.5) * contrast + 0.5 + brightOffset;

    // Saturation (Rec.601 luma)
    if (Math.abs(saturation - 1) >= 0.002) {
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      r = luma + (r - luma) * saturation;
      g = luma + (g - luma) * saturation;
      b = luma + (b - luma) * saturation;
    }

    // Color temperature (warm/cool channel balance)
    if (Math.abs(temperature) >= 0.005) {
      r += tempShiftR;
      b += tempShiftB;
    }

    r = clamp(r, 0, 1);
    g = clamp(g, 0, 1);
    b = clamp(b, 0, 1);

    // Lift / Gamma / Gain
    if (hasLgg) {
      r = clamp(r * gain + lift, 0, 1);
      g = clamp(g * gain + lift, 0, 1);
      b = clamp(b * gain + lift, 0, 1);
      if (Math.abs(gamma - 1) >= 0.005) {
        r = Math.pow(r, invGamma);
        g = Math.pow(g, invGamma);
        b = Math.pow(b, invGamma);
      }
    }

    dData[i] = Math.round(clamp(r, 0, 1) * 255);
    dData[i + 1] = Math.round(clamp(g, 0, 1) * 255);
    dData[i + 2] = Math.round(clamp(b, 0, 1) * 255);
    dData[i + 3] = sData[i + 3];
  }
}

export function applyMergeRaster(
  bg: RasterFrame | undefined,
  fg: RasterFrame | undefined,
  dst: RasterFrame,
  mode: BlendMode2D = 'over',
  mix = 0.75
): void {
  clearRasterFrame(dst);
  const safeMix = clamp(mix, 0, 1);

  if (!bg && !fg) return;
  if (bg && (!fg || safeMix <= 0.001)) {
    dst.data.set(bg.data);
    return;
  }
  if (!bg && fg) {
    const s = fg.data;
    const d = dst.data;
    for (let i = 0; i < d.length; i += 4) {
      d[i] = s[i];
      d[i + 1] = s[i + 1];
      d[i + 2] = s[i + 2];
      d[i + 3] = Math.round(s[i + 3] * safeMix);
    }
    return;
  }

  blendRgbaFrames(bg!, fg!, dst, mode, safeMix);
}

function buildGaussianKernel1D(sigma: number): Float32Array {
  const safeSigma = clamp(sigma, 0.2, 30);
  const half = Math.max(1, Math.min(48, Math.ceil(safeSigma * 3)));
  const kernel = new Float32Array(half * 2 + 1);
  const denom = 2 * safeSigma * safeSigma;
  let sum = 0;
  for (let i = -half; i <= half; i++) {
    const w = Math.exp(-(i * i) / denom);
    kernel[i + half] = w;
    sum += w;
  }
  for (let i = 0; i < kernel.length; i++) {
    kernel[i] /= sum;
  }
  return kernel;
}

/**
 * Separable Gaussian blur matching FFmpeg `gblur=sigma=...` directly.
 */
export function applyGaussianBlurSigmaRaster(
  src: RasterFrame,
  dst: RasterFrame,
  sigma: number
): void {
  if (sigma < 0.2) {
    dst.data.set(src.data);
    return;
  }
  const w = src.width;
  const h = src.height;
  const kernel = buildGaussianKernel1D(sigma);
  const half = (kernel.length - 1) >> 1;
  const temp = new Float32Array(w * h * 4);
  const s = src.data;
  const d = dst.data;

  // Horizontal pass
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sa = 0;
      for (let k = -half; k <= half; k++) {
        const sx = x + k < 0 ? 0 : x + k >= w ? w - 1 : x + k;
        const wt = kernel[k + half];
        const idx = (row + sx) * 4;
        sr += s[idx] * wt;
        sg += s[idx + 1] * wt;
        sb += s[idx + 2] * wt;
        sa += s[idx + 3] * wt;
      }
      const o = (row + x) * 4;
      temp[o] = sr;
      temp[o + 1] = sg;
      temp[o + 2] = sb;
      temp[o + 3] = sa;
    }
  }

  // Vertical pass
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sa = 0;
      for (let k = -half; k <= half; k++) {
        const sy = y + k < 0 ? 0 : y + k >= h ? h - 1 : y + k;
        const wt = kernel[k + half];
        const idx = (sy * w + x) * 4;
        sr += temp[idx] * wt;
        sg += temp[idx + 1] * wt;
        sb += temp[idx + 2] * wt;
        sa += temp[idx + 3] * wt;
      }
      const o = (row + x) * 4;
      d[o] = Math.round(clamp(sr, 0, 255));
      d[o + 1] = Math.round(clamp(sg, 0, 255));
      d[o + 2] = Math.round(clamp(sb, 0, 255));
      d[o + 3] = Math.round(clamp(sa, 0, 255));
    }
  }
}

export function applyGaussianBlurRaster(
  src: RasterFrame,
  dst: RasterFrame,
  radiusPx: number
): void {
  const safeRadius = clamp(radiusPx, 0, 40);
  if (safeRadius <= 0.1) {
    dst.data.set(src.data);
    return;
  }
  const sigma = clamp(safeRadius * 0.65, 0.2, 25);
  applyGaussianBlurSigmaRaster(src, dst, sigma);
}

/**
 * 5x5 luma unsharp mask matching FFmpeg `unsharp=5:5:strength:5:5:0.0`.
 */
export function applySharpenRaster(src: RasterFrame, dst: RasterFrame, amount: number): void {
  const safeAmt = clamp(amount, 0, 3);
  dst.data.set(src.data);
  if (safeAmt <= 0.02 || src.width < 5 || src.height < 5) return;

  const w = src.width;
  const h = src.height;
  const s = src.data;
  const d = dst.data;
  const strength = clamp(safeAmt * 1.1, 0.1, 2.5);

  // Compute luma plane
  const luma = new Float32Array(w * h);
  for (let i = 0, p = 0; i < s.length; i += 4, p++) {
    luma[p] = 0.299 * s[i] + 0.587 * s[i + 1] + 0.114 * s[i + 2];
  }

  // Separable 5-tap box average on luma (matching FFmpeg 5x5 unsharp matrix)
  const hBlur = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let k = -2; k <= 2; k++) {
        const sx = x + k < 0 ? 0 : x + k >= w ? w - 1 : x + k;
        acc += luma[row + sx];
      }
      hBlur[row + x] = acc * 0.2;
    }
  }

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let k = -2; k <= 2; k++) {
        const sy = y + k < 0 ? 0 : y + k >= h ? h - 1 : y + k;
        acc += hBlur[sy * w + x];
      }
      const p = row + x;
      const deltaY = strength * (luma[p] - acc * 0.2);
      const idx = p * 4;
      d[idx] = Math.round(clamp(s[idx] + deltaY, 0, 255));
      d[idx + 1] = Math.round(clamp(s[idx + 1] + deltaY, 0, 255));
      d[idx + 2] = Math.round(clamp(s[idx + 2] + deltaY, 0, 255));
      d[idx + 3] = s[idx + 3];
    }
  }
}

/**
 * Optical cos^4 vignette matching FFmpeg `vignette=angle=(0.2 + intensity * 0.95)`.
 */
export function applyVignetteRaster(src: RasterFrame, dst: RasterFrame, intensity: number): void {
  const safeInt = clamp(intensity, 0, 1);
  dst.data.set(src.data);
  if (safeInt <= 0.02) return;

  const w = src.width;
  const h = src.height;
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  const maxR = Math.hypot(w / 2, h / 2);
  const angle = 0.2 + safeInt * 0.95;
  const halfPi = Math.PI / 2;
  const d = dst.data;

  for (let y = 0; y < h; y++) {
    const dy = y - cy;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const distNorm = Math.hypot(x - cx, dy) / Math.max(1, maxR);
      const theta = Math.min(distNorm * angle, halfPi);
      const c = Math.cos(theta);
      const factor = c * c * c * c;
      const idx = (row + x) * 4;
      d[idx] = Math.round(d[idx] * factor);
      d[idx + 1] = Math.round(d[idx + 1] * factor);
      d[idx + 2] = Math.round(d[idx + 2] * factor);
    }
  }
}

/**
 * Diffuse HDR Glow: Gaussian blur + brightness boost (+0.10) blended in RGB Screen mode.
 * Matches FFmpeg `gblur=sigma=...` + `eq=brightness=0.10` + RGB `blend=all_mode=screen`.
 */
export function applyGlowRaster(
  src: RasterFrame,
  dst: RasterFrame,
  intensity: number,
  radiusPx = 12
): void {
  const safeInt = clamp(intensity, 0, 1);
  if (safeInt <= 0.02) {
    dst.data.set(src.data);
    return;
  }
  const safeRadius = clamp(radiusPx, 1, 40);
  const sigma = clamp(safeRadius * 0.7, 1, 30);
  const blurred = createRasterFrame(src.width, src.height);
  applyGaussianBlurSigmaRaster(src, blurred, sigma);

  // Match FFmpeg `eq=brightness=0.10` (+25.5 on 0..255 scale)
  const bData = blurred.data;
  for (let i = 0; i < bData.length; i += 4) {
    bData[i] = Math.min(255, Math.round(bData[i] + 25.5));
    bData[i + 1] = Math.min(255, Math.round(bData[i + 1] + 25.5));
    bData[i + 2] = Math.min(255, Math.round(bData[i + 2] + 25.5));
  }

  const opacity = clamp(safeInt * 0.75, 0.05, 0.9);
  applyMergeRaster(src, blurred, dst, 'screen', opacity);
  blurred.data.fill(0);
}

/**
 * Procedural halftone dots matching FFmpeg RGB geq modulation.
 */
export function applyHalftoneRaster(
  src: RasterFrame,
  dst: RasterFrame,
  intensity: number,
  dotSize = 8
): void {
  const safeInt = clamp(intensity, 0, 1);
  dst.data.set(src.data);
  if (safeInt <= 0.01) return;

  const w = src.width;
  const h = src.height;
  const safeDot = clamp(dotSize, 3, 32);
  const freq = (Math.PI * 2) / safeDot;
  const k = safeInt * 0.85;
  const d = dst.data;

  const cosX = new Float32Array(w);
  for (let x = 0; x < w; x++) {
    cosX[x] = Math.cos(x * freq);
  }

  for (let y = 0; y < h; y++) {
    const cy = Math.cos(y * freq);
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const scale = 1 - k * (0.5 - 0.5 * cosX[x] * cy);
      const idx = (row + x) * 4;
      d[idx] = Math.round(d[idx] * scale);
      d[idx + 1] = Math.round(d[idx + 1] * scale);
      d[idx + 2] = Math.round(d[idx + 2] * scale);
    }
  }
}

function blurSingleChannelFloat(
  src: Float32Array,
  w: number,
  h: number,
  sigma: number
): Float32Array {
  if (sigma <= 0.5) return src;
  const kernel = buildGaussianKernel1D(sigma);
  const half = (kernel.length - 1) >> 1;
  const temp = new Float32Array(w * h);
  const out = new Float32Array(w * h);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let k = -half; k <= half; k++) {
        const sx = x + k < 0 ? 0 : x + k >= w ? w - 1 : x + k;
        acc += src[row + sx] * kernel[k + half];
      }
      temp[row + x] = acc;
    }
  }

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let k = -half; k <= half; k++) {
        const sy = y + k < 0 ? 0 : y + k >= h ? h - 1 : y + k;
        acc += temp[sy * w + x] * kernel[k + half];
      }
      out[row + x] = clamp(acc, 0, 1);
    }
  }
  return out;
}

/**
 * 2D geometric mask with Gaussian feather matching FFmpeg `buildMaskSourcePad` (`gblur=sigma=...`).
 */
export function applyMaskRaster(
  src: RasterFrame,
  dst: RasterFrame,
  params: {
    shape: 'rectangle' | 'ellipse';
    x: number;
    y: number;
    width: number;
    height: number;
    feather: number;
    invert: boolean;
  }
): void {
  dst.data.set(src.data);
  const w = dst.width;
  const h = dst.height;
  const cx = clamp(params.x, 0, 1) * w;
  const cy = clamp(params.y, 0, 1) * h;
  const mw = Math.max(4, Math.round(clamp(params.width, 0.05, 1) * w));
  const mh = Math.max(4, Math.round(clamp(params.height, 0.05, 1) * h));
  const rx = Math.max(2, mw / 2);
  const ry = Math.max(2, mh / 2);
  const x0 = Math.round(cx - mw / 2);
  const y0 = Math.round(cy - mh / 2);
  const x1 = x0 + mw;
  const y1 = y0 + mh;
  const featherSigma = clamp(params.feather, 0, 0.4) * Math.min(w, h) * 0.35;

  const rawMask = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let inside = false;
      if (params.shape === 'rectangle') {
        inside = x >= x0 && x < x1 && y >= y0 && y < y1;
      } else {
        const dx = (x - cx) / rx;
        const dy = (y - cy) / ry;
        inside = dx * dx + dy * dy <= 1;
      }
      let m = inside ? 1 : 0;
      if (params.invert) m = 1 - m;
      rawMask[row + x] = m;
    }
  }

  const finalMask =
    featherSigma > 0.5 ? blurSingleChannelFloat(rawMask, w, h, featherSigma) : rawMask;
  const d = dst.data;
  for (let p = 0; p < finalMask.length; p++) {
    const idx = p * 4;
    d[idx + 3] = Math.round(d[idx + 3] * finalMask[p]);
  }
}

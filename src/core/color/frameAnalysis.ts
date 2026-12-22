import { clamp } from '../editing/evaluation';
import type { ColorWheelVector } from '../types';

export interface FrameColorAnalysisReport {
  sampleCount: number;
  /** Mean Rec.709 luminance in [0..1] */
  avgLumaRec709: number;
  /** Mean luminance in IRE [0..100] */
  avgIre: number;
  avgR: number;
  avgG: number;
  avgB: number;
  /** Percentage of pixels crushed in shadows (all channels <= 2/255) */
  clippedBlacksPct: number;
  /** Percentage of pixels clipped in highlights (any channel >= 253/255) */
  clippedWhitesPct: number;
  /** Mean HSV saturation [0..1] */
  meanSaturation: number;
  /** Recommended safe Offset vector to neutralize color cast (Gray-World robust estimator) */
  autoWhiteBalanceOffset: ColorWheelVector;
  /** Recommended exposure offset hint when scene is significantly under/overexposed */
  recommendedMasterOffset: number;
}

/**
 * Technical frame color science analyzer (OpenCV / Color Science skill pattern):
 * computes Rec.709 luminance, shadow/highlight clipping percentages, channel balance,
 * and a robust Gray-World auto white balance Offset vector excluding clipped pixels.
 */
export function analyzeFrameColorTechnical(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  maxSamples = 16000
): FrameColorAnalysisReport {
  const totalPixels = Math.max(0, Math.min(width * height, Math.floor(rgba.length / 4)));
  if (totalPixels === 0) {
    return {
      sampleCount: 0,
      avgLumaRec709: 0,
      avgIre: 0,
      avgR: 0,
      avgG: 0,
      avgB: 0,
      clippedBlacksPct: 0,
      clippedWhitesPct: 0,
      meanSaturation: 0,
      autoWhiteBalanceOffset: { r: 0, g: 0, b: 0, master: 0 },
      recommendedMasterOffset: 0,
    };
  }

  const stride = Math.max(1, Math.floor(totalPixels / Math.max(1, maxSamples)));
  let sampleCount = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumLuma = 0;
  let sumSat = 0;
  let clippedBlacks = 0;
  let clippedWhites = 0;

  // Robust Gray-World accumulators excluding clipped blacks/whites
  let wbCount = 0;
  let wbR = 0;
  let wbG = 0;
  let wbB = 0;

  for (let p = 0; p < totalPixels; p += stride) {
    const idx = p * 4;
    const r8 = rgba[idx];
    const g8 = rgba[idx + 1];
    const b8 = rgba[idx + 2];

    const r = r8 / 255;
    const g = g8 / 255;
    const b = b8 / 255;

    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const sat = maxC > 1e-5 ? (maxC - minC) / maxC : 0;

    sumR += r;
    sumG += g;
    sumB += b;
    sumLuma += luma;
    sumSat += sat;
    sampleCount++;

    const isBlackClip = r8 <= 2 && g8 <= 2 && b8 <= 2;
    const isWhiteClip = r8 >= 253 || g8 >= 253 || b8 >= 253;
    if (isBlackClip) clippedBlacks++;
    if (isWhiteClip) clippedWhites++;

    if (!isBlackClip && !isWhiteClip && luma >= 0.05 && luma <= 0.92) {
      wbR += r;
      wbG += g;
      wbB += b;
      wbCount++;
    }
  }

  const inv = 1 / Math.max(1, sampleCount);
  const avgR = sumR * inv;
  const avgG = sumG * inv;
  const avgB = sumB * inv;
  const avgLumaRec709 = sumLuma * inv;
  const meanSaturation = sumSat * inv;
  const clippedBlacksPct = Math.round(clippedBlacks * inv * 1000) / 10;
  const clippedWhitesPct = Math.round(clippedWhites * inv * 1000) / 10;

  // Gray-World color cast correction mapped into Offset wheel space (scale factor 0.45 in proColorGrading)
  let offR = 0;
  let offG = 0;
  let offB = 0;
  if (wbCount >= 16) {
    const mR = wbR / wbCount;
    const mG = wbG / wbCount;
    const mB = wbB / wbCount;
    const neutral = (mR + mG + mB) / 3;
    // ProColorGrading applies offsetAdd = offC * 0.45, so offC = (neutral - mC) / 0.45
    offR = clamp(Math.round(((neutral - mR) / 0.45) * 1000) / 1000, -0.65, 0.65);
    offG = clamp(Math.round(((neutral - mG) / 0.45) * 1000) / 1000, -0.65, 0.65);
    offB = clamp(Math.round(((neutral - mB) / 0.45) * 1000) / 1000, -0.65, 0.65);
  }

  const targetMidLuma = 0.46;
  const recommendedMasterOffset = clamp(
    Math.round(((targetMidLuma - avgLumaRec709) * 0.5) * 1000) / 1000,
    -0.4,
    0.4
  );

  return {
    sampleCount,
    avgLumaRec709: Math.round(avgLumaRec709 * 1000) / 1000,
    avgIre: Math.round(avgLumaRec709 * 1000) / 10,
    avgR: Math.round(avgR * 1000) / 1000,
    avgG: Math.round(avgG * 1000) / 1000,
    avgB: Math.round(avgB * 1000) / 1000,
    clippedBlacksPct,
    clippedWhitesPct,
    meanSaturation: Math.round(meanSaturation * 1000) / 1000,
    autoWhiteBalanceOffset: {
      r: offR,
      g: offG,
      b: offB,
      master: 0,
    },
    recommendedMasterOffset,
  };
}

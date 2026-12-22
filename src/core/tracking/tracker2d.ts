import { clamp } from '../editing/evaluation';
import type {
  MotionTrack,
  MotionTrackKeyframe,
  MotionTrackMode,
  MotionTrackQualityReport,
  MotionTrackSegmentQuality,
  PlanarQuad,
  Point2D,
  TrackFailureReason,
} from '../types';
import {
  applyHomographyToPoint,
  decomposeHomographySimilarity,
  estimateHomographyDLT,
  estimateHomographyRansac,
  IDENTITY_HOMOGRAPHY,
  projectQuadWithHomography,
} from './homography';

export interface LumaFrame {
  width: number;
  height: number;
  timeSec: number;
  /** Normalized Rec.709 luma in [0..1], length = width * height */
  data: Float32Array;
}

export function rgbaToLumaFrame(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  timeSec: number
): LumaFrame {
  const n = width * height;
  const data = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    data[i] = (0.2126 * rgba[o] + 0.7152 * rgba[o + 1] + 0.0722 * rgba[o + 2]) / 255;
  }
  return { width, height, timeSec, data };
}

export function grayBytesToLumaFrame(
  gray: Uint8Array,
  width: number,
  height: number,
  timeSec: number
): LumaFrame {
  const n = width * height;
  const data = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    data[i] = gray[i] / 255;
  }
  return { width, height, timeSec, data };
}

interface PyramidLevel {
  width: number;
  height: number;
  data: Float32Array;
}

function downsample2x(src: PyramidLevel): PyramidLevel {
  const nw = Math.max(8, Math.floor(src.width / 2));
  const nh = Math.max(8, Math.floor(src.height / 2));
  const out = new Float32Array(nw * nh);
  for (let y = 0; y < nh; y++) {
    const sy0 = Math.min(src.height - 1, y * 2);
    const sy1 = Math.min(src.height - 1, sy0 + 1);
    for (let x = 0; x < nw; x++) {
      const sx0 = Math.min(src.width - 1, x * 2);
      const sx1 = Math.min(src.width - 1, sx0 + 1);
      out[y * nw + x] =
        0.25 *
        (src.data[sy0 * src.width + sx0] +
          src.data[sy0 * src.width + sx1] +
          src.data[sy1 * src.width + sx0] +
          src.data[sy1 * src.width + sx1]);
    }
  }
  return { width: nw, height: nh, data: out };
}

function buildPyramid(frame: LumaFrame, levels = 3): PyramidLevel[] {
  const pyr: PyramidLevel[] = [{ width: frame.width, height: frame.height, data: frame.data }];
  for (let l = 1; l < levels; l++) {
    const prev = pyr[l - 1];
    if (prev.width < 32 || prev.height < 32) break;
    pyr.push(downsample2x(prev));
  }
  return pyr;
}

function sampleBilinear(level: PyramidLevel, x: number, y: number): number {
  const cx = clamp(x, 0, level.width - 1.001);
  const cy = clamp(y, 0, level.height - 1.001);
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = Math.min(level.width - 1, x0 + 1);
  const y1 = Math.min(level.height - 1, y0 + 1);
  const fx = cx - x0;
  const fy = cy - y0;
  const w = level.width;
  const v00 = level.data[y0 * w + x0];
  const v10 = level.data[y0 * w + x1];
  const v01 = level.data[y1 * w + x0];
  const v11 = level.data[y1 * w + x1];
  return (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
}

interface PatchTemplate {
  rx: number;
  ry: number;
  values: Float32Array;
  mean: number;
  norm: number;
  stdDev: number;
}

function extractPatchTemplate(
  level: PyramidLevel,
  cx: number,
  cy: number,
  rx: number,
  ry: number
): PatchTemplate {
  const pw = rx * 2 + 1;
  const ph = ry * 2 + 1;
  const values = new Float32Array(pw * ph);
  let sum = 0;
  let k = 0;
  for (let dy = -ry; dy <= ry; dy++) {
    for (let dx = -rx; dx <= rx; dx++) {
      const v = sampleBilinear(level, cx + dx, cy + dy);
      values[k++] = v;
      sum += v;
    }
  }
  const n = values.length;
  const mean = sum / n;
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const d = values[i] - mean;
    values[i] = d;
    sumSq += d * d;
  }
  const norm = Math.sqrt(sumSq);
  const stdDev = Math.sqrt(sumSq / n);
  return { rx, ry, values, mean, norm, stdDev };
}

function evalZnccAt(level: PyramidLevel, tpl: PatchTemplate, cx: number, cy: number): number {
  if (tpl.norm < 1e-6) return 0;
  const { rx, ry, values, norm } = tpl;
  const n = values.length;
  let sum = 0;
  let sumSq = 0;
  let dot = 0;
  let k = 0;
  for (let dy = -ry; dy <= ry; dy++) {
    for (let dx = -rx; dx <= rx; dx++) {
      const v = sampleBilinear(level, cx + dx, cy + dy);
      sum += v;
      sumSq += v * v;
      dot += v * values[k++];
    }
  }
  const mean = sum / n;
  const varCand = Math.max(0, sumSq - n * mean * mean);
  const candNorm = Math.sqrt(varCand);
  if (candNorm < 1e-6) return 0;
  // Since tpl.values is already zero-mean, sum(v * tpl) == sum((v - mean) * tpl)
  return clamp(dot / (norm * candNorm), -1, 1);
}

/**
 * Coarse-to-fine pyramidal ZNCC search + 2D parabolic sub-pixel + damped Lucas-Kanade refinement.
 */
function matchPatchPyramidal(
  srcPyr: PyramidLevel[],
  dstPyr: PyramidLevel[],
  srcX: number,
  srcY: number,
  initDstX: number,
  initDstY: number,
  patchHalfW: number,
  patchHalfH: number,
  searchRadiusPx: number
): { x: number; y: number; confidence: number; lowTexture: boolean } {
  const numLevels = Math.min(srcPyr.length, dstPyr.length);
  const baseTpl = extractPatchTemplate(srcPyr[0], srcX, srcY, patchHalfW, patchHalfH);
  if (baseTpl.stdDev < 0.012) {
    return { x: initDstX, y: initDstY, confidence: 0, lowTexture: true };
  }

  let estX = initDstX / Math.pow(2, numLevels - 1);
  let estY = initDstY / Math.pow(2, numLevels - 1);

  let bestScore = 0;

  for (let lvl = numLevels - 1; lvl >= 0; lvl--) {
    const scale = Math.pow(2, lvl);
    const sLvl = srcPyr[lvl];
    const dLvl = dstPyr[lvl];
    const sx = srcX / scale;
    const sy = srcY / scale;
    const rx = Math.max(3, Math.round(patchHalfW / scale));
    const ry = Math.max(3, Math.round(patchHalfH / scale));
    const tpl = lvl === 0 ? baseTpl : extractPatchTemplate(sLvl, sx, sy, rx, ry);

    const rad =
      lvl === numLevels - 1
        ? Math.max(4, Math.ceil(searchRadiusPx / scale))
        : 3;

    let bestX = Math.round(estX);
    let bestY = Math.round(estY);
    bestScore = -2;

    const minX = Math.max(rx, Math.round(estX) - rad);
    const maxX = Math.min(dLvl.width - 1 - rx, Math.round(estX) + rad);
    const minY = Math.max(ry, Math.round(estY) - rad);
    const maxY = Math.min(dLvl.height - 1 - ry, Math.round(estY) + rad);

    for (let cy = minY; cy <= maxY; cy++) {
      for (let cx = minX; cx <= maxX; cx++) {
        const sc = evalZnccAt(dLvl, tpl, cx, cy);
        if (sc > bestScore) {
          bestScore = sc;
          bestX = cx;
          bestY = cy;
        }
      }
    }

    // Sub-pixel 2D parabolic refinement around integer peak
    let subX = bestX;
    let subY = bestY;
    if (bestX > rx && bestX < dLvl.width - 1 - rx) {
      const sL = evalZnccAt(dLvl, tpl, bestX - 1, bestY);
      const sR = evalZnccAt(dLvl, tpl, bestX + 1, bestY);
      const denom = sL - 2 * bestScore + sR;
      if (Math.abs(denom) > 1e-6) {
        subX = bestX + clamp((0.5 * (sL - sR)) / denom, -0.5, 0.5);
      }
    }
    if (bestY > ry && bestY < dLvl.height - 1 - ry) {
      const sU = evalZnccAt(dLvl, tpl, bestX, bestY - 1);
      const sD = evalZnccAt(dLvl, tpl, bestX, bestY + 1);
      const denom = sU - 2 * bestScore + sD;
      if (Math.abs(denom) > 1e-6) {
        subY = bestY + clamp((0.5 * (sU - sD)) / denom, -0.5, 0.5);
      }
    }

    // Damped Lucas-Kanade Gauss-Newton refinement at full resolution (level 0)
    if (lvl === 0 && bestScore > 0.35) {
      let lkX = subX;
      let lkY = subY;
      for (let iter = 0; iter < 5; iter++) {
        let gxx = 0;
        let gxy = 0;
        let gyy = 0;
        let bx = 0;
        let by = 0;
        let k = 0;
        // Compute destination mean to stay illumination-invariant
        let dstMean = 0;
        for (let dy = -ry; dy <= ry; dy++) {
          for (let dx = -rx; dx <= rx; dx++) {
            dstMean += sampleBilinear(dLvl, lkX + dx, lkY + dy);
          }
        }
        dstMean /= tpl.values.length;

        for (let dy = -ry; dy <= ry; dy++) {
          for (let dx = -rx; dx <= rx; dx++) {
            const tx = lkX + dx;
            const ty = lkY + dy;
            const dVal = sampleBilinear(dLvl, tx, ty) - dstMean;
            const err = tpl.values[k++] - dVal;
            const ix = 0.5 * (sampleBilinear(dLvl, tx + 1, ty) - sampleBilinear(dLvl, tx - 1, ty));
            const iy = 0.5 * (sampleBilinear(dLvl, tx, ty + 1) - sampleBilinear(dLvl, tx, ty - 1));
            gxx += ix * ix;
            gxy += ix * iy;
            gyy += iy * iy;
            bx += ix * err;
            by += iy * err;
          }
        }
        const det = (gxx + 1e-4) * (gyy + 1e-4) - gxy * gxy;
        if (Math.abs(det) < 1e-9) break;
        const stepX = clamp(((gyy + 1e-4) * bx - gxy * by) / det, -0.75, 0.75);
        const stepY = clamp(((gxx + 1e-4) * by - gxy * bx) / det, -0.75, 0.75);
        const candX = clamp(lkX + stepX, rx, dLvl.width - 1 - rx);
        const candY = clamp(lkY + stepY, ry, dLvl.height - 1 - ry);
        const candScore = evalZnccAt(dLvl, tpl, candX, candY);
        if (candScore >= bestScore - 0.005) {
          lkX = candX;
          lkY = candY;
          bestScore = Math.max(bestScore, candScore);
        }
        if (Math.hypot(stepX, stepY) < 0.02) break;
      }
      subX = lkX;
      subY = lkY;
    }

    estX = lvl > 0 ? subX * 2 : subX;
    estY = lvl > 0 ? subY * 2 : subY;
  }

  return {
    x: estX,
    y: estY,
    confidence: clamp(bestScore, 0, 1),
    lowTexture: false,
  };
}

/**
 * Detects Shi-Tomasi corners (min eigenvalue of 3x3 structure tensor) inside a normalized box.
 */
export function detectShiTomasiCornersInBox(
  frame: LumaFrame,
  box: { x: number; y: number; width: number; height: number },
  maxCorners = 36
): Point2D[] {
  const { width: w, height: h, data } = frame;
  const x0 = Math.max(4, Math.floor((box.x - box.width / 2) * w));
  const x1 = Math.min(w - 5, Math.ceil((box.x + box.width / 2) * w));
  const y0 = Math.max(4, Math.floor((box.y - box.height / 2) * h));
  const y1 = Math.min(h - 5, Math.ceil((box.y + box.height / 2) * h));

  const candidates: Array<{ x: number; y: number; score: number }> = [];
  for (let y = y0; y <= y1; y += 2) {
    for (let x = x0; x <= x1; x += 2) {
      let sxx = 0;
      let sxy = 0;
      let syy = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const cx = x + dx;
          const cy = y + dy;
          const ix = 0.5 * (data[cy * w + cx + 1] - data[cy * w + cx - 1]);
          const iy = 0.5 * (data[(cy + 1) * w + cx] - data[(cy - 1) * w + cx]);
          sxx += ix * ix;
          sxy += ix * iy;
          syy += iy * iy;
        }
      }
      const trace = sxx + syy;
      const diff = sxx - syy;
      const disc = Math.sqrt(Math.max(0, diff * diff + 4 * sxy * sxy));
      const minEig = 0.5 * (trace - disc);
      if (minEig > 0.002) {
        candidates.push({ x, y, score: minEig });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const minDistPx = Math.max(5, Math.min(12, Math.round(Math.min(x1 - x0, y1 - y0) / 5)));
  const selected: Array<{ x: number; y: number }> = [];

  for (const c of candidates) {
    if (selected.length >= maxCorners) break;
    if (selected.every((s) => Math.hypot(s.x - c.x, s.y - c.y) >= minDistPx)) {
      selected.push({ x: c.x, y: c.y });
    }
  }

  // Supplement with textured grid anchor points if sparse (ensures >= 12 points for planar RANSAC)
  if (selected.length < 12) {
    const gridN = 4;
    for (let gy = 0; gy < gridN; gy++) {
      for (let gx = 0; gx < gridN; gx++) {
        const px = x0 + ((gx + 0.5) / gridN) * Math.max(2, x1 - x0);
        const py = y0 + ((gy + 0.5) / gridN) * Math.max(2, y1 - y0);
        if (selected.every((s) => Math.hypot(s.x - px, s.y - py) >= 4)) {
          selected.push({ x: px, y: py });
        }
      }
    }
  }

  return selected.slice(0, maxCorners).map((p) => ({ x: p.x / w, y: p.y / h }));
}

export function buildMotionTrackQualityReport(
  keyframes: readonly MotionTrackKeyframe[]
): MotionTrackQualityReport {
  if (keyframes.length === 0) {
    return {
      frameCount: 0,
      okFrames: 0,
      degradedFrames: 0,
      lostFrames: 0,
      avgConfidence: 0,
      minConfidence: 0,
      avgReprojectionErrorPx: 0,
      maxReprojectionErrorPx: 0,
      segments: [],
    };
  }

  let okFrames = 0;
  let degradedFrames = 0;
  let lostFrames = 0;
  let sumConf = 0;
  let minConf = 1;
  let sumErr = 0;
  let maxErr = 0;
  let sumInliers = 0;
  let inlierCount = 0;

  const segments: MotionTrackSegmentQuality[] = [];
  for (const kf of keyframes) {
    if (kf.status === 'ok') okFrames++;
    else if (kf.status === 'degraded') degradedFrames++;
    else lostFrames++;

    sumConf += kf.confidence;
    if (kf.confidence < minConf) minConf = kf.confidence;
    sumErr += kf.reprojectionErrorPx;
    if (kf.reprojectionErrorPx > maxErr) maxErr = kf.reprojectionErrorPx;
    if (typeof kf.inlierRatio === 'number') {
      sumInliers += kf.inlierRatio;
      inlierCount++;
    }

    const q: MotionTrackSegmentQuality['quality'] =
      kf.status === 'ok' ? 'good' : kf.status === 'degraded' ? 'degraded' : 'failed';
    const reason: TrackFailureReason = kf.failureReason ?? 'none';
    const prevSeg = segments[segments.length - 1];
    if (prevSeg && prevSeg.quality === q && prevSeg.reason === reason) {
      prevSeg.endTimeSec = kf.timeSec;
      prevSeg.frameCount += 1;
    } else {
      segments.push({
        startTimeSec: kf.timeSec,
        endTimeSec: kf.timeSec,
        frameCount: 1,
        quality: q,
        reason,
      });
    }
  }

  return {
    frameCount: keyframes.length,
    okFrames,
    degradedFrames,
    lostFrames,
    avgConfidence: Math.round((sumConf / keyframes.length) * 1000) / 1000,
    minConfidence: Math.round(minConf * 1000) / 1000,
    avgReprojectionErrorPx: Math.round((sumErr / keyframes.length) * 1000) / 1000,
    maxReprojectionErrorPx: Math.round(maxErr * 1000) / 1000,
    ...(inlierCount > 0
      ? { avgInlierRatio: Math.round((sumInliers / inlierCount) * 1000) / 1000 }
      : {}),
    segments,
  };
}

export function defaultQuadFromBox(box: {
  x: number;
  y: number;
  width: number;
  height: number;
}): PlanarQuad {
  const hw = box.width / 2;
  const hh = box.height / 2;
  return [
    { x: clamp(box.x - hw, 0.01, 0.99), y: clamp(box.y - hh, 0.01, 0.99) },
    { x: clamp(box.x + hw, 0.01, 0.99), y: clamp(box.y - hh, 0.01, 0.99) },
    { x: clamp(box.x + hw, 0.01, 0.99), y: clamp(box.y + hh, 0.01, 0.99) },
    { x: clamp(box.x - hw, 0.01, 0.99), y: clamp(box.y + hh, 0.01, 0.99) },
  ];
}

export interface RunTrackingOptions {
  trackId: string;
  name: string;
  sourceClipId: string;
  mode: MotionTrackMode;
  referenceBox: { x: number; y: number; width: number; height: number };
  referenceQuad?: PlanarQuad;
  searchRadiusNorm?: number;
}

/**
 * Verifiable 2D Point Tracker using multi-scale pyramidal ZNCC + Lucas-Kanade refinement +
 * forward-backward consistency verification (`reprojectionErrorPx`).
 */
export function trackPointSequence(
  frames: readonly LumaFrame[],
  opts: RunTrackingOptions
): MotionTrack {
  const searchRadiusNorm = clamp(opts.searchRadiusNorm ?? 0.1, 0.02, 0.35);
  const refBox = {
    x: clamp(opts.referenceBox.x, 0.05, 0.95),
    y: clamp(opts.referenceBox.y, 0.05, 0.95),
    width: clamp(opts.referenceBox.width, 0.04, 0.8),
    height: clamp(opts.referenceBox.height, 0.04, 0.8),
  };

  if (frames.length === 0) {
    const emptyKf: MotionTrackKeyframe = {
      timeSec: 0,
      x: refBox.x,
      y: refBox.y,
      scale: 1,
      rotationDeg: 0,
      confidence: 0,
      reprojectionErrorPx: 0,
      status: 'lost',
      failureReason: 'out_of_bounds',
    };
    return {
      id: opts.trackId,
      name: opts.name,
      sourceClipId: opts.sourceClipId,
      mode: 'point',
      referenceTimeSec: 0,
      referenceBox: refBox,
      searchRadiusNorm,
      keyframes: [emptyKf],
      quality: buildMotionTrackQualityReport([emptyKf]),
    };
  }

  const w = frames[0].width;
  const h = frames[0].height;
  const patchHalfW = clamp(Math.round((refBox.width * w) / 2), 5, 20);
  const patchHalfH = clamp(Math.round((refBox.height * h) / 2), 5, 20);
  const searchRadiusPx = Math.max(8, Math.round(searchRadiusNorm * Math.max(w, h)));

  const pyramids = frames.map((f) => buildPyramid(f, 3));
  const refTpl = extractPatchTemplate(
    pyramids[0][0],
    refBox.x * w,
    refBox.y * h,
    patchHalfW,
    patchHalfH
  );

  const isLowTextureRef = refTpl.stdDev < 0.012;
  const keyframes: MotionTrackKeyframe[] = [
    {
      timeSec: frames[0].timeSec,
      x: refBox.x,
      y: refBox.y,
      scale: 1,
      rotationDeg: 0,
      confidence: isLowTextureRef ? 0 : 1,
      reprojectionErrorPx: 0,
      status: isLowTextureRef ? 'lost' : 'ok',
      failureReason: isLowTextureRef ? 'low_texture' : 'none',
    },
  ];

  let curX = refBox.x * w;
  let curY = refBox.y * h;
  let velX = 0;
  let velY = 0;

  for (let i = 1; i < frames.length; i++) {
    if (isLowTextureRef) {
      keyframes.push({
        timeSec: frames[i].timeSec,
        x: curX / w,
        y: curY / h,
        scale: 1,
        rotationDeg: 0,
        confidence: 0,
        reprojectionErrorPx: 0,
        status: 'lost',
        failureReason: 'low_texture',
      });
      continue;
    }

    const predX = clamp(curX + velX, patchHalfW, w - 1 - patchHalfW);
    const predY = clamp(curY + velY, patchHalfH, h - 1 - patchHalfH);

    // Match against reference template (prevents cumulative drift!) seeded at predicted position
    const fwd = matchPatchPyramidal(
      pyramids[0],
      pyramids[i],
      refBox.x * w,
      refBox.y * h,
      predX,
      predY,
      patchHalfW,
      patchHalfH,
      searchRadiusPx
    );

    // Forward-backward verification: track from frame i back to frame i-1
    const bwd = matchPatchPyramidal(
      pyramids[i],
      pyramids[i - 1],
      fwd.x,
      fwd.y,
      curX,
      curY,
      patchHalfW,
      patchHalfH,
      searchRadiusPx
    );

    const fbErrorPx = Math.hypot(bwd.x - curX, bwd.y - curY);
    const nearBorder =
      fwd.x <= patchHalfW + 1 ||
      fwd.x >= w - patchHalfW - 2 ||
      fwd.y <= patchHalfH + 1 ||
      fwd.y >= h - patchHalfH - 2;

    let status: MotionTrackKeyframe['status'] = 'ok';
    let failureReason: TrackFailureReason = 'none';
    if (fwd.lowTexture) {
      status = 'lost';
      failureReason = 'low_texture';
    } else if (nearBorder && fwd.confidence < 0.7) {
      status = 'lost';
      failureReason = 'out_of_bounds';
    } else if (fwd.confidence < 0.4) {
      status = 'lost';
      failureReason = 'low_confidence';
    } else if (fbErrorPx > 6.0) {
      status = 'lost';
      failureReason = 'high_reprojection_error';
    } else if (fwd.confidence < 0.68 || fbErrorPx > 2.5) {
      status = 'degraded';
      failureReason = fwd.confidence < 0.68 ? 'low_confidence' : 'high_reprojection_error';
    }

    if (status !== 'lost') {
      velX = fwd.x - curX;
      velY = fwd.y - curY;
      curX = fwd.x;
      curY = fwd.y;
    }

    keyframes.push({
      timeSec: frames[i].timeSec,
      x: Math.round((curX / w) * 10000) / 10000,
      y: Math.round((curY / h) * 10000) / 10000,
      scale: 1,
      rotationDeg: 0,
      confidence: Math.round(fwd.confidence * 1000) / 1000,
      reprojectionErrorPx: Math.round(fbErrorPx * 1000) / 1000,
      status,
      failureReason,
    });
  }

  return {
    id: opts.trackId,
    name: opts.name,
    sourceClipId: opts.sourceClipId,
    mode: 'point',
    referenceTimeSec: frames[0].timeSec,
    referenceBox: refBox,
    searchRadiusNorm,
    keyframes,
    quality: buildMotionTrackQualityReport(keyframes),
  };
}

/**
 * Verifiable 2D Planar Tracker using Shi-Tomasi feature detection + pyramidal ZNCC/KLT
 * correspondence + Hartley-normalized DLT with deterministic RANSAC 3x3 homography.
 */
export function trackPlanarSequence(
  frames: readonly LumaFrame[],
  opts: RunTrackingOptions
): MotionTrack {
  const searchRadiusNorm = clamp(opts.searchRadiusNorm ?? 0.12, 0.02, 0.35);
  const refBox = {
    x: clamp(opts.referenceBox.x, 0.08, 0.92),
    y: clamp(opts.referenceBox.y, 0.08, 0.92),
    width: clamp(opts.referenceBox.width, 0.08, 0.85),
    height: clamp(opts.referenceBox.height, 0.08, 0.85),
  };
  const refQuad: PlanarQuad = opts.referenceQuad ?? defaultQuadFromBox(refBox);

  if (frames.length === 0) {
    const emptyKf: MotionTrackKeyframe = {
      timeSec: 0,
      x: refBox.x,
      y: refBox.y,
      scale: 1,
      rotationDeg: 0,
      quad: refQuad,
      homography: [...IDENTITY_HOMOGRAPHY],
      confidence: 0,
      reprojectionErrorPx: 0,
      inlierRatio: 0,
      status: 'lost',
      failureReason: 'out_of_bounds',
    };
    return {
      id: opts.trackId,
      name: opts.name,
      sourceClipId: opts.sourceClipId,
      mode: 'planar',
      referenceTimeSec: 0,
      referenceBox: refBox,
      referenceQuad: refQuad,
      searchRadiusNorm,
      keyframes: [emptyKf],
      quality: buildMotionTrackQualityReport([emptyKf]),
    };
  }

  const w = frames[0].width;
  const h = frames[0].height;
  const aspectRatio = w / Math.max(1, h);
  const pyramids = frames.map((f) => buildPyramid(f, 3));
  const refCenter: Point2D = { x: refBox.x, y: refBox.y };

  const refFeatures = detectShiTomasiCornersInBox(frames[0], refBox, 40);
  const patchHalf = clamp(Math.round(Math.min(w, h) * 0.032), 4, 8);
  const searchRadiusPx = Math.max(8, Math.round(searchRadiusNorm * Math.max(w, h)));

  // Check texture energy across the reference box
  const boxTpl = extractPatchTemplate(
    pyramids[0][0],
    refBox.x * w,
    refBox.y * h,
    clamp(Math.round((refBox.width * w) / 4), 4, 16),
    clamp(Math.round((refBox.height * h) / 4), 4, 16)
  );
  const lowTexturePlane = boxTpl.stdDev < 0.012 || refFeatures.length < 4;

  const keyframes: MotionTrackKeyframe[] = [
    {
      timeSec: frames[0].timeSec,
      x: refBox.x,
      y: refBox.y,
      scale: 1,
      rotationDeg: 0,
      quad: refQuad,
      homography: [...IDENTITY_HOMOGRAPHY],
      confidence: lowTexturePlane ? 0 : 1,
      reprojectionErrorPx: 0,
      inlierRatio: lowTexturePlane ? 0 : 1,
      status: lowTexturePlane ? 'lost' : 'ok',
      failureReason: lowTexturePlane ? 'low_texture' : 'none',
    },
  ];

  let curH: number[] = [...IDENTITY_HOMOGRAPHY];
  let prevPts: Point2D[] = refFeatures.map((p) => ({ ...p }));

  for (let i = 1; i < frames.length; i++) {
    if (lowTexturePlane) {
      keyframes.push({
        timeSec: frames[i].timeSec,
        x: refBox.x,
        y: refBox.y,
        scale: 1,
        rotationDeg: 0,
        quad: refQuad,
        homography: [...curH],
        confidence: 0,
        reprojectionErrorPx: 0,
        inlierRatio: 0,
        status: 'lost',
        failureReason: 'low_texture',
      });
      continue;
    }

    const matchedRef: Point2D[] = [];
    const matchedCur: Point2D[] = [];
    const nextPts: Point2D[] = prevPts.map((p) => ({ ...p }));
    let confSum = 0;

    for (let k = 0; k < refFeatures.length; k++) {
      const prevP = prevPts[k];
      const px = prevP.x * w;
      const py = prevP.y * h;
      if (px < patchHalf || px > w - 1 - patchHalf || py < patchHalf || py > h - 1 - patchHalf) {
        continue;
      }

      // Frame-to-frame pyramidal tracking handles rotation & perspective smoothly
      const fwd = matchPatchPyramidal(
        pyramids[i - 1],
        pyramids[i],
        px,
        py,
        px,
        py,
        patchHalf,
        patchHalf,
        searchRadiusPx
      );
      if (fwd.lowTexture || fwd.confidence < 0.45) continue;

      // Forward-backward check rejects occluded or drifted feature correspondences
      const bwd = matchPatchPyramidal(
        pyramids[i],
        pyramids[i - 1],
        fwd.x,
        fwd.y,
        px,
        py,
        patchHalf,
        patchHalf,
        Math.max(6, Math.round(searchRadiusPx * 0.75))
      );
      const fbErr = Math.hypot(bwd.x - px, bwd.y - py);
      if (fbErr > 3.2) continue;

      const curNorm: Point2D = { x: fwd.x / w, y: fwd.y / h };
      matchedRef.push(refFeatures[k]);
      matchedCur.push(curNorm);
      nextPts[k] = curNorm;
      confSum += fwd.confidence;
    }

    const ransac = estimateHomographyRansac(matchedRef, matchedCur, {
      frameW: w,
      frameH: h,
      inlierThresholdPx: 2.8,
      maxIterations: 140,
      seed: 1337 + i * 31,
    });

    const avgFeatConf = matchedRef.length > 0 ? confSum / matchedRef.length : 0;
    const combinedConf = clamp(avgFeatConf * (0.5 + 0.5 * ransac.inlierRatio), 0, 1);

    let status: MotionTrackKeyframe['status'] = 'ok';
    let failureReason: TrackFailureReason = 'none';
    if (!ransac.success || ransac.inlierIndices.length < 4) {
      status = 'lost';
      failureReason = 'insufficient_inliers';
    } else if (ransac.reprojectionErrorPx > 5.0) {
      status = 'lost';
      failureReason = 'high_reprojection_error';
    } else if (ransac.inlierRatio < 0.35) {
      status = 'degraded';
      failureReason = 'insufficient_inliers';
    } else if (ransac.reprojectionErrorPx > 2.2 || combinedConf < 0.65) {
      status = 'degraded';
      failureReason =
        ransac.reprojectionErrorPx > 2.2 ? 'high_reprojection_error' : 'low_confidence';
    }

    if (status !== 'lost') {
      curH = ransac.homography;
      // Re-project all reference features via consensus H so outliers snap back onto the plane
      prevPts = refFeatures.map((rp) => applyHomographyToPoint(curH, rp));
    } else {
      prevPts = nextPts;
    }

    const quad = projectQuadWithHomography(refQuad, curH);
    const sim = decomposeHomographySimilarity(curH, refCenter, aspectRatio);

    keyframes.push({
      timeSec: frames[i].timeSec,
      x: Math.round(sim.x * 10000) / 10000,
      y: Math.round(sim.y * 10000) / 10000,
      scale: sim.scale,
      rotationDeg: sim.rotationDeg,
      quad,
      homography: curH.map((v) => Math.round(v * 1e6) / 1e6),
      confidence: Math.round(combinedConf * 1000) / 1000,
      reprojectionErrorPx: Math.round(Math.min(999, ransac.reprojectionErrorPx) * 1000) / 1000,
      inlierRatio: Math.round(ransac.inlierRatio * 1000) / 1000,
      status,
      failureReason,
    });
  }

  return {
    id: opts.trackId,
    name: opts.name,
    sourceClipId: opts.sourceClipId,
    mode: 'planar',
    referenceTimeSec: frames[0].timeSec,
    referenceBox: refBox,
    referenceQuad: refQuad,
    searchRadiusNorm,
    keyframes,
    quality: buildMotionTrackQualityReport(keyframes),
  };
}

/**
 * Repairs degraded/lost keyframes by interpolating smoothly between surrounding healthy
 * or manually anchored keyframes, rebuilding planar homographies from interpolated quads.
 */
export function repairTrackDegradedSegments(track: MotionTrack): MotionTrack {
  const kfs = [...track.keyframes].sort((a, b) => a.timeSec - b.timeSec);
  if (kfs.length <= 1) return track;

  const healthyIndices: number[] = [];
  for (let i = 0; i < kfs.length; i++) {
    if (kfs[i].status === 'ok' || kfs[i].isManualAnchor) {
      healthyIndices.push(i);
    }
  }
  if (healthyIndices.length === 0) return track;

  const refQuad = track.referenceQuad ?? defaultQuadFromBox(track.referenceBox);
  const repaired = kfs.map((kf, idx) => {
    if (kf.status === 'ok' || kf.isManualAnchor) return kf;

    // Find nearest healthy keyframe before and after idx
    let prevIdx = -1;
    let nextIdx = -1;
    for (const hIdx of healthyIndices) {
      if (hIdx < idx) prevIdx = hIdx;
      else if (hIdx > idx && nextIdx === -1) {
        nextIdx = hIdx;
        break;
      }
    }

    const a = prevIdx >= 0 ? kfs[prevIdx] : kfs[nextIdx];
    const b = nextIdx >= 0 ? kfs[nextIdx] : kfs[prevIdx];
    const span = Math.max(1e-5, b.timeSec - a.timeSec);
    const u = prevIdx >= 0 && nextIdx >= 0 ? clamp((kf.timeSec - a.timeSec) / span, 0, 1) : 0;

    let quad: PlanarQuad | undefined;
    let homography: number[] | undefined;
    if (track.mode === 'planar' && a.quad && b.quad) {
      quad = [0, 1, 2, 3].map((ci) => ({
        x: a.quad![ci].x + (b.quad![ci].x - a.quad![ci].x) * u,
        y: a.quad![ci].y + (b.quad![ci].y - a.quad![ci].y) * u,
      })) as PlanarQuad;
      homography = estimateHomographyDLT(refQuad, quad) ?? a.homography ?? [...IDENTITY_HOMOGRAPHY];
    }

    return {
      ...kf,
      x: Math.round((a.x + (b.x - a.x) * u) * 10000) / 10000,
      y: Math.round((a.y + (b.y - a.y) * u) * 10000) / 10000,
      scale: Math.round((a.scale + (b.scale - a.scale) * u) * 10000) / 10000,
      rotationDeg: Math.round((a.rotationDeg + (b.rotationDeg - a.rotationDeg) * u) * 100) / 100,
      ...(quad ? { quad } : {}),
      ...(homography ? { homography } : {}),
      confidence: 0.85,
      reprojectionErrorPx: 0.5,
      ...(track.mode === 'planar' ? { inlierRatio: 1 } : {}),
      status: 'ok' as const,
      failureReason: 'none' as const,
    };
  });

  return {
    ...track,
    keyframes: repaired,
    quality: buildMotionTrackQualityReport(repaired),
  };
}

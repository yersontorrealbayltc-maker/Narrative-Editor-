import { clamp } from '../editing/evaluation';
import { resolveTrackedLayerMask } from '../tracking/trackCoupling';
import type {
  KeyframeEasing,
  LayerMaskConfig,
  MaskBezierPoint,
  MaskKeyframe,
  MotionTrack,
} from '../types';
import type { RasterFrame } from '../operators/types';

export interface EvaluatedLayerMask {
  enabled: boolean;
  shape: 'rectangle' | 'ellipse' | 'bezier';
  x: number;
  y: number;
  width: number;
  height: number;
  rotationDeg: number;
  feather: number;
  invert: boolean;
  points: MaskBezierPoint[];
}

/**
 * Default 4-point smooth closed cubic Bézier contour centered in the frame.
 */
export function defaultBezierMaskPoints(): MaskBezierPoint[] {
  const k = 0.16;
  return [
    { x: 0.5, y: 0.18, handleInX: 0.5 - k, handleInY: 0.18, handleOutX: 0.5 + k, handleOutY: 0.18 },
    { x: 0.82, y: 0.5, handleInX: 0.82, handleInY: 0.5 - k, handleOutX: 0.82, handleOutY: 0.5 + k },
    { x: 0.5, y: 0.82, handleInX: 0.5 + k, handleInY: 0.82, handleOutX: 0.5 - k, handleOutY: 0.82 },
    { x: 0.18, y: 0.5, handleInX: 0.18, handleInY: 0.5 + k, handleOutX: 0.18, handleOutY: 0.5 - k },
  ];
}

export function cloneMaskBezierPoints(points?: MaskBezierPoint[]): MaskBezierPoint[] {
  if (!points || points.length < 3) return defaultBezierMaskPoints();
  return points.map((p) => ({
    x: clamp(p.x, -0.5, 1.5),
    y: clamp(p.y, -0.5, 1.5),
    ...(typeof p.handleInX === 'number' ? { handleInX: clamp(p.handleInX, -0.5, 1.5) } : {}),
    ...(typeof p.handleInY === 'number' ? { handleInY: clamp(p.handleInY, -0.5, 1.5) } : {}),
    ...(typeof p.handleOutX === 'number' ? { handleOutX: clamp(p.handleOutX, -0.5, 1.5) } : {}),
    ...(typeof p.handleOutY === 'number' ? { handleOutY: clamp(p.handleOutY, -0.5, 1.5) } : {}),
  }));
}

function applyMaskEasing(u: number, easing: KeyframeEasing): number {
  const t = clamp(u, 0, 1);
  switch (easing) {
    case 'ease-in':
      return t * t;
    case 'ease-out':
      return 1 - (1 - t) * (1 - t);
    case 'ease-in-out':
      return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    case 'linear':
    default:
      return t;
  }
}

function lerpNum(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Resamples a closed cubic Bézier contour to `targetCount` smoothly spaced vertices
 * so keyframes with differing vertex counts still morph smoothly without snapping.
 */
export function resampleClosedBezierPoints(
  points: MaskBezierPoint[],
  targetCount: number
): MaskBezierPoint[] {
  const safe = cloneMaskBezierPoints(points);
  if (safe.length === targetCount || targetCount < 3) return safe;

  const poly = sampleClosedBezierPolygon(safe, 1, 1, 16);
  const m = poly.length;
  const cumLen = new Float64Array(m + 1);
  for (let i = 0; i < m; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % m];
    cumLen[i + 1] = cumLen[i] + Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  const totalLen = Math.max(1e-6, cumLen[m]);

  const sampled: Array<{ x: number; y: number }> = [];
  for (let k = 0; k < targetCount; k++) {
    const dist = (k / targetCount) * totalLen;
    let seg = 0;
    while (seg < m - 1 && cumLen[seg + 1] < dist) seg++;
    const segSpan = Math.max(1e-8, cumLen[seg + 1] - cumLen[seg]);
    const frac = clamp((dist - cumLen[seg]) / segSpan, 0, 1);
    const a = poly[seg];
    const b = poly[(seg + 1) % m];
    sampled.push({
      x: lerpNum(a[0], b[0], frac),
      y: lerpNum(a[1], b[1], frac),
    });
  }

  // Derive smooth Catmull-Rom cubic tangent handles
  return sampled.map((pt, idx) => {
    const prev = sampled[(idx - 1 + targetCount) % targetCount];
    const next = sampled[(idx + 1) % targetCount];
    const tx = (next.x - prev.x) / 6;
    const ty = (next.y - prev.y) / 6;
    return {
      x: pt.x,
      y: pt.y,
      handleInX: pt.x - tx,
      handleInY: pt.y - ty,
      handleOutX: pt.x + tx,
      handleOutY: pt.y + ty,
    };
  });
}

function lerpBezierPoints(
  aPts: MaskBezierPoint[],
  bPts: MaskBezierPoint[],
  t: number
): MaskBezierPoint[] {
  if (aPts.length < 3 || bPts.length < 3) {
    return t < 0.5 ? cloneMaskBezierPoints(aPts) : cloneMaskBezierPoints(bPts);
  }
  let alignedA = aPts;
  let alignedB = bPts;
  if (aPts.length !== bPts.length) {
    const targetN = Math.max(aPts.length, bPts.length);
    alignedA = resampleClosedBezierPoints(aPts, targetN);
    alignedB = resampleClosedBezierPoints(bPts, targetN);
  }
  return alignedA.map((a, idx) => {
    const b = alignedB[idx];
    const inAx = a.handleInX ?? a.x;
    const inAy = a.handleInY ?? a.y;
    const inBx = b.handleInX ?? b.x;
    const inBy = b.handleInY ?? b.y;
    const outAx = a.handleOutX ?? a.x;
    const outAy = a.handleOutY ?? a.y;
    const outBx = b.handleOutX ?? b.x;
    const outBy = b.handleOutY ?? b.y;
    return {
      x: lerpNum(a.x, b.x, t),
      y: lerpNum(a.y, b.y, t),
      handleInX: lerpNum(inAx, inBx, t),
      handleInY: lerpNum(inAy, inBy, t),
      handleOutX: lerpNum(outAx, outBx, t),
      handleOutY: lerpNum(outAy, outBy, t),
    };
  });
}

export function hasAnimatedMaskKeyframes(mask?: LayerMaskConfig): boolean {
  return Boolean(mask?.enabled && mask.keyframes && mask.keyframes.length >= 2);
}

export function isMaskDynamic(
  mask?: LayerMaskConfig,
  motionTracks?: readonly MotionTrack[]
): boolean {
  if (!mask?.enabled) return false;
  if (hasAnimatedMaskKeyframes(mask)) return true;
  if (mask.trackLink?.enabled && motionTracks) {
    const tr = motionTracks.find((t) => t.id === mask.trackLink?.trackId);
    if (tr && tr.keyframes.length >= 2) return true;
  }
  return false;
}

/**
 * Evaluates a LayerMaskConfig at `localTimeSec` (seconds relative to clip start),
 * interpolating position, size, rotation, feather, and Bézier points across MaskKeyframes.
 */
export function evaluateLayerMaskAtTime(
  mask: LayerMaskConfig,
  localTimeSec = 0
): EvaluatedLayerMask {
  const basePoints = cloneMaskBezierPoints(mask.points);
  const baseRot = clamp(mask.rotationDeg ?? 0, -3600, 3600);
  const kfs = mask.keyframes
    ? [...mask.keyframes].sort((a, b) => a.timeSec - b.timeSec)
    : [];

  if (kfs.length === 0) {
    return {
      enabled: mask.enabled,
      shape: mask.shape,
      x: clamp(mask.x, 0, 1),
      y: clamp(mask.y, 0, 1),
      width: clamp(mask.width, 0.05, 1),
      height: clamp(mask.height, 0.05, 1),
      rotationDeg: baseRot,
      feather: clamp(mask.feather, 0, 0.4),
      invert: Boolean(mask.invert),
      points: basePoints,
    };
  }

  const pickSnapshot = (kf: MaskKeyframe): EvaluatedLayerMask => ({
    enabled: mask.enabled,
    shape: mask.shape,
    x: clamp(kf.x, 0, 1),
    y: clamp(kf.y, 0, 1),
    width: clamp(kf.width, 0.05, 1),
    height: clamp(kf.height, 0.05, 1),
    rotationDeg: clamp(kf.rotationDeg ?? baseRot, -3600, 3600),
    feather: clamp(kf.feather, 0, 0.4),
    invert: Boolean(mask.invert),
    points: kf.points && kf.points.length >= 3 ? cloneMaskBezierPoints(kf.points) : basePoints,
  });

  if (localTimeSec <= kfs[0].timeSec) {
    return pickSnapshot(kfs[0]);
  }
  const last = kfs[kfs.length - 1];
  if (localTimeSec >= last.timeSec) {
    return pickSnapshot(last);
  }

  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i];
    const b = kfs[i + 1];
    if (localTimeSec >= a.timeSec && localTimeSec <= b.timeSec) {
      const span = Math.max(0.0001, b.timeSec - a.timeSec);
      const u = (localTimeSec - a.timeSec) / span;
      const eased = applyMaskEasing(u, b.easing);
      const ptsA = a.points && a.points.length >= 3 ? a.points : basePoints;
      const ptsB = b.points && b.points.length >= 3 ? b.points : basePoints;
      const rotA = a.rotationDeg ?? baseRot;
      const rotB = b.rotationDeg ?? baseRot;
      return {
        enabled: mask.enabled,
        shape: mask.shape,
        x: clamp(lerpNum(a.x, b.x, eased), 0, 1),
        y: clamp(lerpNum(a.y, b.y, eased), 0, 1),
        width: clamp(lerpNum(a.width, b.width, eased), 0.05, 1),
        height: clamp(lerpNum(a.height, b.height, eased), 0.05, 1),
        rotationDeg: clamp(lerpNum(rotA, rotB, eased), -3600, 3600),
        feather: clamp(lerpNum(a.feather, b.feather, eased), 0, 0.4),
        invert: Boolean(mask.invert),
        points: lerpBezierPoints(ptsA, ptsB, eased),
      };
    }
  }

  return pickSnapshot(last);
}

/**
 * Unified evaluator combining clip-local mask keyframes AND optional 2D/planar MotionTrack coupling.
 */
export function evaluateAndCoupleLayerMask(
  mask: LayerMaskConfig,
  localTimeSec = 0,
  timelineSec = localTimeSec,
  motionTracks?: readonly MotionTrack[]
): EvaluatedLayerMask {
  const base = evaluateLayerMaskAtTime(mask, localTimeSec);
  if (!mask.trackLink?.enabled || !motionTracks || motionTracks.length === 0) {
    return base;
  }
  return resolveTrackedLayerMask(base, mask.trackLink, motionTracks, timelineSec);
}

/**
 * Flattens a closed cubic Bézier path into pixel-space polygon vertices `[x, y]`.
 */
export function sampleClosedBezierPolygon(
  points: MaskBezierPoint[],
  width: number,
  height: number,
  segmentsPerCurve = 14
): Array<[number, number]> {
  const safePts = points.length >= 3 ? points : defaultBezierMaskPoints();
  const poly: Array<[number, number]> = [];
  const n = safePts.length;
  const steps = Math.max(4, Math.min(32, segmentsPerCurve));

  for (let i = 0; i < n; i++) {
    const p0 = safePts[i];
    const p1 = safePts[(i + 1) % n];
    const x0 = p0.x * width;
    const y0 = p0.y * height;
    const cx0 = (p0.handleOutX ?? p0.x) * width;
    const cy0 = (p0.handleOutY ?? p0.y) * height;
    const cx1 = (p1.handleInX ?? p1.x) * width;
    const cy1 = (p1.handleInY ?? p1.y) * height;
    const x1 = p1.x * width;
    const y1 = p1.y * height;

    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      const omt = 1 - t;
      const omt2 = omt * omt;
      const omt3 = omt2 * omt;
      const t2 = t * t;
      const t3 = t2 * t;
      const px = omt3 * x0 + 3 * omt2 * t * cx0 + 3 * omt * t2 * cx1 + t3 * x1;
      const py = omt3 * y0 + 3 * omt2 * t * cy0 + 3 * omt * t2 * cy1 + t3 * y1;
      poly.push([px, py]);
    }
  }
  return poly;
}

function isPointInPolygon(px: number, py: number, poly: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function minDistanceSqToPolygonEdges(
  px: number,
  py: number,
  poly: Array<[number, number]>
): number {
  let minDistSq = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const ax = poly[j][0];
    const ay = poly[j][1];
    const bx = poly[i][0];
    const by = poly[i][1];
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    let t = 0;
    if (lenSq > 1e-8) {
      t = clamp(((px - ax) * dx + (py - ay) * dy) / lenSq, 0, 1);
    }
    const cx = ax + t * dx;
    const cy = ay + t * dy;
    const ex = px - cx;
    const ey = py - cy;
    const dSq = ex * ex + ey * ey;
    if (dSq < minDistSq) minDistSq = dSq;
  }
  return minDistSq;
}

function applyBoxBlurGray3Pass(buf: Float32Array, width: number, height: number, sigma: number): void {
  if (sigma <= 0.4) return;
  const radius = Math.max(1, Math.min(48, Math.round(sigma * 1.45)));
  const tmp = new Float32Array(buf.length);

  for (let pass = 0; pass < 2; pass++) {
    // Horizontal
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        let sum = 0;
        let cnt = 0;
        const xMin = Math.max(0, x - radius);
        const xMax = Math.min(width - 1, x + radius);
        for (let k = xMin; k <= xMax; k++) {
          sum += buf[row + k];
          cnt++;
        }
        tmp[row + x] = sum / cnt;
      }
    }
    // Vertical
    for (let y = 0; y < height; y++) {
      const yMin = Math.max(0, y - radius);
      const yMax = Math.min(height - 1, y + radius);
      for (let x = 0; x < width; x++) {
        let sum = 0;
        let cnt = 0;
        for (let k = yMin; k <= yMax; k++) {
          sum += tmp[k * width + x];
          cnt++;
        }
        buf[y * width + x] = sum / cnt;
      }
    }
  }
}

/**
 * Rasterizes an evaluated mask (`rectangle`, `ellipse`, or `bezier`, with optional rotation)
 * into an 8-bit grayscale alpha buffer (`Uint8Array` of size `width * height`, 0..255).
 * Used identically by Preview (Canvas) and FFmpeg export (rawvideo grayscale mask stream).
 */
export function rasterizeLayerMaskAlpha(
  mask: EvaluatedLayerMask,
  width: number,
  height: number
): Uint8Array {
  const out = new Uint8Array(width * height);
  if (!mask.enabled) {
    out.fill(255);
    return out;
  }

  const featherSigma = clamp(mask.feather, 0, 0.4) * Math.min(width, height) * 0.35;
  const raw = new Float32Array(width * height);

  if (mask.shape === 'bezier') {
    const poly = sampleClosedBezierPolygon(mask.points, width, height, 14);
    const featherPx = featherSigma * 1.6;
    const useDistanceFeather = featherPx > 0.75;

    let minX = width;
    let maxX = 0;
    let minY = height;
    let maxY = 0;
    for (const [px, py] of poly) {
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    const pad = useDistanceFeather ? featherPx + 2 : 2;
    const bx0 = Math.max(0, Math.floor(minX - pad));
    const bx1 = Math.min(width - 1, Math.ceil(maxX + pad));
    const by0 = Math.max(0, Math.floor(minY - pad));
    const by1 = Math.min(height - 1, Math.ceil(maxY + pad));

    for (let y = by0; y <= by1; y++) {
      const py = y + 0.5;
      const row = y * width;
      for (let x = bx0; x <= bx1; x++) {
        const px = x + 0.5;
        const inside = isPointInPolygon(px, py, poly);
        if (!useDistanceFeather) {
          raw[row + x] = inside ? 255 : 0;
        } else {
          const dist = Math.sqrt(minDistanceSqToPolygonEdges(px, py, poly));
          const signed = inside ? dist : -dist;
          const alpha01 = clamp(0.5 + signed / (2 * featherPx), 0, 1);
          raw[row + x] = alpha01 * 255;
        }
      }
    }

    if (mask.invert) {
      for (let i = 0; i < raw.length; i++) {
        out[i] = Math.round(clamp(255 - raw[i], 0, 255));
      }
    } else {
      for (let i = 0; i < raw.length; i++) {
        out[i] = Math.round(clamp(raw[i], 0, 255));
      }
    }
    return out;
  }

  // Rectangle & Ellipse (supports arbitrary rotationDeg)
  const cx = clamp(mask.x, 0, 1) * width;
  const cy = clamp(mask.y, 0, 1) * height;
  const mw = Math.max(4, Math.round(clamp(mask.width, 0.05, 1) * width));
  const mh = Math.max(4, Math.round(clamp(mask.height, 0.05, 1) * height));
  const rx = Math.max(2, mw / 2);
  const ry = Math.max(2, mh / 2);
  const rad = -((mask.rotationDeg ?? 0) * Math.PI) / 180;
  const hasRot = Math.abs(rad) > 1e-4;
  const cosR = Math.cos(rad);
  const sinR = Math.sin(rad);

  for (let y = 0; y < height; y++) {
    const row = y * width;
    const dy = y - cy;
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      const lx = hasRot ? dx * cosR - dy * sinR : dx;
      const ly = hasRot ? dx * sinR + dy * cosR : dy;
      let inside: boolean;
      if (mask.shape === 'rectangle') {
        inside = Math.abs(lx) <= rx && Math.abs(ly) <= ry;
      } else {
        const nx = lx / rx;
        const ny = ly / ry;
        inside = nx * nx + ny * ny <= 1;
      }
      if (mask.invert) inside = !inside;
      raw[row + x] = inside ? 255 : 0;
    }
  }

  if (featherSigma > 0.5) {
    applyBoxBlurGray3Pass(raw, width, height, featherSigma);
  }

  for (let i = 0; i < raw.length; i++) {
    out[i] = Math.round(clamp(raw[i], 0, 255));
  }
  return out;
}

/**
 * Multiplies the alpha channel of `src` by the rasterized mask and writes to `dst`.
 */
export function applyEvaluatedMaskToRasterFrame(
  src: RasterFrame,
  dst: RasterFrame,
  mask: EvaluatedLayerMask
): void {
  const alphaBuf = rasterizeLayerMaskAlpha(mask, src.width, src.height);
  const sData = src.data;
  const dData = dst.data;
  const totalPixels = src.width * src.height;
  for (let p = 0; p < totalPixels; p++) {
    const idx = p * 4;
    dData[idx] = sData[idx];
    dData[idx + 1] = sData[idx + 1];
    dData[idx + 2] = sData[idx + 2];
    dData[idx + 3] = Math.round((sData[idx + 3] * alphaBuf[p]) / 255);
  }
}

import type { PlanarQuad, Point2D } from '../types';

export const IDENTITY_HOMOGRAPHY: readonly number[] = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function applyHomographyToPoint(h: readonly number[], p: Point2D): Point2D {
  const w = h[6] * p.x + h[7] * p.y + h[8];
  const safeW = Math.abs(w) < 1e-9 ? (w >= 0 ? 1e-9 : -1e-9) : w;
  return {
    x: (h[0] * p.x + h[1] * p.y + h[2]) / safeW,
    y: (h[3] * p.x + h[4] * p.y + h[5]) / safeW,
  };
}

export function multiplyHomography3x3(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] =
        a[r * 3 + 0] * b[0 * 3 + c] +
        a[r * 3 + 1] * b[1 * 3 + c] +
        a[r * 3 + 2] * b[2 * 3 + c];
    }
  }
  const norm = Math.abs(out[8]) > 1e-9 ? out[8] : 1;
  for (let i = 0; i < 9; i++) out[i] /= norm;
  return out;
}

export function invertHomography3x3(h: readonly number[]): number[] | null {
  const [a, b, c, d, e, f, g, i, j] = h;
  const c00 = e * j - f * i;
  const c01 = -(d * j - f * g);
  const c02 = d * i - e * g;
  const det = a * c00 + b * c01 + c * c02;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;

  const inv = [
    c00 / det,
    -(b * j - c * i) / det,
    (b * f - c * e) / det,
    c01 / det,
    (a * j - c * g) / det,
    -(a * f - c * d) / det,
    c02 / det,
    -(a * i - b * g) / det,
    (a * e - b * d) / det,
  ];
  const norm = Math.abs(inv[8]) > 1e-9 ? inv[8] : 1;
  return inv.map((v) => v / norm);
}

/**
 * Solves A * x = b (n x n) using Gaussian elimination with partial pivoting.
 */
function solveLinearSystem(matrix: number[][], rhs: number[]): number[] | null {
  const n = rhs.length;
  const a = matrix.map((row, idx) => [...row, rhs[idx]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(a[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(a[r][col]);
      if (v > maxAbs) {
        maxAbs = v;
        pivotRow = r;
      }
    }
    if (!Number.isFinite(maxAbs) || maxAbs < 1e-12) {
      return null;
    }
    if (pivotRow !== col) {
      const tmp = a[col];
      a[col] = a[pivotRow];
      a[pivotRow] = tmp;
    }

    const pivotVal = a[col][col];
    for (let c = col; c <= n; c++) {
      a[col][c] /= pivotVal;
    }

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = a[r][col];
      if (Math.abs(factor) < 1e-15) continue;
      for (let c = col; c <= n; c++) {
        a[r][c] -= factor * a[col][c];
      }
    }
  }

  const x = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(a[i][n])) return null;
    x[i] = a[i][n];
  }
  return x;
}

/**
 * Hartley isotropic point normalization: translates centroid to origin and scales mean distance to sqrt(2).
 */
function normalizePointsHartley(pts: readonly Point2D[]): {
  normPts: Point2D[];
  T: number[];
  invT: number[];
} {
  const n = pts.length;
  let mx = 0;
  let my = 0;
  for (const p of pts) {
    mx += p.x;
    my += p.y;
  }
  mx /= n;
  my /= n;

  let meanDist = 0;
  for (const p of pts) {
    meanDist += Math.hypot(p.x - mx, p.y - my);
  }
  meanDist /= n;
  const scale = meanDist > 1e-9 ? Math.SQRT2 / meanDist : 1;

  const normPts = pts.map((p) => ({
    x: (p.x - mx) * scale,
    y: (p.y - my) * scale,
  }));

  const T = [scale, 0, -scale * mx, 0, scale, -scale * my, 0, 0, 1];
  const invS = 1 / scale;
  const invT = [invS, 0, mx, 0, invS, my, 0, 0, 1];
  return { normPts, T, invT };
}

/**
 * Estimates a 3x3 projective homography H (mapping srcPts -> dstPts) using Hartley-normalized
 * Direct Linear Transform (least-squares normal equations A^T A h = A^T b with h_33 = 1).
 */
export function estimateHomographyDLT(
  srcPts: readonly Point2D[],
  dstPts: readonly Point2D[]
): number[] | null {
  const n = srcPts.length;
  if (n < 4 || dstPts.length !== n) return null;

  const { normPts: sNorm, T: Ts } = normalizePointsHartley(srcPts);
  const { normPts: dNorm, invT: invTd } = normalizePointsHartley(dstPts);

  // Build normal equations (A^T A) h = A^T b for 8 unknowns [h0..h7], fixing h8 = 1
  const ata: number[][] = Array.from({ length: 8 }, () => new Array<number>(8).fill(0));
  const atb: number[] = new Array<number>(8).fill(0);

  for (let i = 0; i < n; i++) {
    const sx = sNorm[i].x;
    const sy = sNorm[i].y;
    const dx = dNorm[i].x;
    const dy = dNorm[i].y;

    const r1 = [sx, sy, 1, 0, 0, 0, -dx * sx, -dx * sy];
    const b1 = dx;
    const r2 = [0, 0, 0, sx, sy, 1, -dy * sx, -dy * sy];
    const b2 = dy;

    for (let r = 0; r < 8; r++) {
      atb[r] += r1[r] * b1 + r2[r] * b2;
      for (let c = 0; c < 8; c++) {
        ata[r][c] += r1[r] * r1[c] + r2[r] * r2[c];
      }
    }
  }

  // Tiny Tikhonov regularization for numerical robustness on near-degenerate configurations
  for (let i = 0; i < 8; i++) {
    ata[i][i] += 1e-11;
  }

  const sol = solveLinearSystem(ata, atb);
  if (!sol) return null;

  const hNorm = [sol[0], sol[1], sol[2], sol[3], sol[4], sol[5], sol[6], sol[7], 1];
  const H = multiplyHomography3x3(invTd, multiplyHomography3x3(hNorm, Ts));
  if (!H.every((v) => Number.isFinite(v))) return null;
  return H;
}

function isQuadNonDegenerate(pts: readonly Point2D[]): boolean {
  if (pts.length < 4) return false;
  // Check that no 3 of the 4 points are nearly collinear
  const triples: Array<[number, number, number]> = [
    [0, 1, 2],
    [0, 1, 3],
    [0, 2, 3],
    [1, 2, 3],
  ];
  for (const [a, b, c] of triples) {
    const area2 = Math.abs(
      (pts[b].x - pts[a].x) * (pts[c].y - pts[a].y) -
        (pts[b].y - pts[a].y) * (pts[c].x - pts[a].x)
    );
    if (area2 < 1e-6) return false;
  }
  return true;
}

export function computeReprojectionErrorPx(
  H: readonly number[],
  src: Point2D,
  dst: Point2D,
  frameW: number,
  frameH: number
): number {
  const pred = applyHomographyToPoint(H, src);
  const dx = (pred.x - dst.x) * frameW;
  const dy = (pred.y - dst.y) * frameH;
  return Math.hypot(dx, dy);
}

export interface RansacHomographyResult {
  success: boolean;
  homography: number[];
  inlierIndices: number[];
  inlierRatio: number;
  reprojectionErrorPx: number;
}

/**
 * Deterministic RANSAC 3x3 Homography estimator with pixel-space inlier threshold and
 * least-squares DLT refit over all consensus inliers.
 */
export function estimateHomographyRansac(
  srcPts: readonly Point2D[],
  dstPts: readonly Point2D[],
  options: {
    frameW: number;
    frameH: number;
    inlierThresholdPx?: number;
    maxIterations?: number;
    seed?: number;
  }
): RansacHomographyResult {
  const n = srcPts.length;
  const {
    frameW,
    frameH,
    inlierThresholdPx = 2.8,
    maxIterations = 120,
    seed = 1337,
  } = options;

  if (n < 4 || dstPts.length !== n) {
    return {
      success: false,
      homography: [...IDENTITY_HOMOGRAPHY],
      inlierIndices: [],
      inlierRatio: 0,
      reprojectionErrorPx: 999,
    };
  }

  // Exact 4-point case
  if (n === 4) {
    const H = estimateHomographyDLT(srcPts, dstPts);
    if (!H) {
      return {
        success: false,
        homography: [...IDENTITY_HOMOGRAPHY],
        inlierIndices: [],
        inlierRatio: 0,
        reprojectionErrorPx: 999,
      };
    }
    let sumSq = 0;
    for (let i = 0; i < 4; i++) {
      const e = computeReprojectionErrorPx(H, srcPts[i], dstPts[i], frameW, frameH);
      sumSq += e * e;
    }
    const rmse = Math.sqrt(sumSq / 4);
    return {
      success: rmse <= inlierThresholdPx * 2,
      homography: H,
      inlierIndices: [0, 1, 2, 3],
      inlierRatio: 1,
      reprojectionErrorPx: rmse,
    };
  }

  // Deterministic LCG PRNG so tracking results are 100% reproducible across runs
  let rng = seed >>> 0;
  const nextRandInt = (max: number) => {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
    return rng % max;
  };

  let bestInliers: number[] = [];
  let bestScore = Infinity;
  let bestH: number[] | null = null;

  for (let iter = 0; iter < maxIterations; iter++) {
    const picked: number[] = [];
    let guard = 0;
    while (picked.length < 4 && guard < 32) {
      const idx = nextRandInt(n);
      if (!picked.includes(idx)) picked.push(idx);
      guard++;
    }
    if (picked.length < 4) continue;

    const sSub = picked.map((i) => srcPts[i]);
    const dSub = picked.map((i) => dstPts[i]);
    if (!isQuadNonDegenerate(sSub) || !isQuadNonDegenerate(dSub)) continue;

    const H = estimateHomographyDLT(sSub, dSub);
    if (!H) continue;

    const inliers: number[] = [];
    let errSum = 0;
    for (let i = 0; i < n; i++) {
      const e = computeReprojectionErrorPx(H, srcPts[i], dstPts[i], frameW, frameH);
      if (e <= inlierThresholdPx) {
        inliers.push(i);
        errSum += e;
      }
    }

    const meanErr = inliers.length > 0 ? errSum / inliers.length : Infinity;
    if (
      inliers.length > bestInliers.length ||
      (inliers.length === bestInliers.length && meanErr < bestScore)
    ) {
      bestInliers = inliers;
      bestScore = meanErr;
      bestH = H;
      if (inliers.length >= n && meanErr < 0.35) {
        break;
      }
    }
  }

  if (!bestH || bestInliers.length < 4) {
    return {
      success: false,
      homography: [...IDENTITY_HOMOGRAPHY],
      inlierIndices: bestInliers,
      inlierRatio: bestInliers.length / n,
      reprojectionErrorPx: 999,
    };
  }

  // Least-squares DLT refit over all consensus inliers
  const refitSrc = bestInliers.map((i) => srcPts[i]);
  const refitDst = bestInliers.map((i) => dstPts[i]);
  const refinedH = estimateHomographyDLT(refitSrc, refitDst) ?? bestH;

  const finalInliers: number[] = [];
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const e = computeReprojectionErrorPx(refinedH, srcPts[i], dstPts[i], frameW, frameH);
    if (e <= inlierThresholdPx * 1.15) {
      finalInliers.push(i);
      sumSq += e * e;
    }
  }

  const rmse =
    finalInliers.length > 0 ? Math.sqrt(sumSq / finalInliers.length) : bestScore;

  return {
    success: finalInliers.length >= 4,
    homography: refinedH,
    inlierIndices: finalInliers,
    inlierRatio: finalInliers.length / n,
    reprojectionErrorPx: Number.isFinite(rmse) ? rmse : 999,
  };
}

export function projectQuadWithHomography(
  quad: PlanarQuad,
  H: readonly number[]
): PlanarQuad {
  return [
    applyHomographyToPoint(H, quad[0]),
    applyHomographyToPoint(H, quad[1]),
    applyHomographyToPoint(H, quad[2]),
    applyHomographyToPoint(H, quad[3]),
  ];
}

/**
 * Extracts intuitive 2D similarity parameters `(x, y, scale, rotationDeg)` from a 3x3
 * normalized-space homography around `refCenter`, accounting for frame aspect ratio.
 */
export function decomposeHomographySimilarity(
  H: readonly number[],
  refCenter: Point2D,
  aspectRatio = 16 / 9
): { x: number; y: number; scale: number; rotationDeg: number } {
  const c = applyHomographyToPoint(H, refCenter);
  const eps = 0.05;
  const px = applyHomographyToPoint(H, { x: refCenter.x + eps, y: refCenter.y });
  const py = applyHomographyToPoint(H, { x: refCenter.x, y: refCenter.y + eps });

  // Convert local basis vectors to isotropic square-pixel coordinates
  const vxX = ((px.x - c.x) * aspectRatio) / (eps * aspectRatio);
  const vxY = (px.y - c.y) / (eps * aspectRatio);
  const vyX = ((py.x - c.x) * aspectRatio) / eps;
  const vyY = (py.y - c.y) / eps;

  const scaleX = Math.hypot(vxX, vxY);
  const scaleY = Math.hypot(vyX, vyY);
  const scale = Number.isFinite(scaleX) && Number.isFinite(scaleY)
    ? Math.max(0.1, Math.min(10, (scaleX + scaleY) * 0.5))
    : 1;

  const angleRad = Math.atan2(vxY, vxX);
  const rotationDeg = Number.isFinite(angleRad) ? (angleRad * 180) / Math.PI : 0;

  return {
    x: c.x,
    y: c.y,
    scale: Math.round(scale * 10000) / 10000,
    rotationDeg: Math.round(rotationDeg * 100) / 100,
  };
}

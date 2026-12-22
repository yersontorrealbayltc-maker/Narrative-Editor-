import { createRasterFrame, type RasterFrame } from '../operators/types';
import type {
  ShapeFillStyle,
  ShapeItem,
  ShapeLayerConfig,
  ShapeMergePathsMode,
  ShapePathData,
  ShapeRepeaterModifier,
  ShapeRoundCornersModifier,
  ShapeStrokeStyle,
  ShapeTransform2D,
  ShapeTrimPathsModifier,
} from '../types';
import { evaluateBezierKeyframeTrack } from './bezierGraph';

interface Vec2 {
  x: number;
  y: number;
}

interface Polyline {
  points: Vec2[];
  closed: boolean;
}

interface EvaluatedContour {
  polylines: Polyline[];
  opacity: number;
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex.slice(1) : 'FFFFFF';
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function dist2D(a: Vec2, b: Vec2): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

/**
 * Step 1: Build base shape geometry in normalized isotropic local space (origin = center).
 */
function flattenCubicPath(path: ShapePathData, samplesPerSeg = 20): Polyline {
  const verts = path.vertices;
  if (verts.length < 2) {
    return { points: verts.map((v) => ({ x: v.x, y: v.y })), closed: path.closed };
  }
  const segCount = path.closed ? verts.length : verts.length - 1;
  const pts: Vec2[] = [];

  for (let i = 0; i < segCount; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % verts.length];
    const p0x = a.x;
    const p0y = a.y;
    const p1x = a.x + a.outTangentX;
    const p1y = a.y + a.outTangentY;
    const p2x = b.x + b.inTangentX;
    const p2y = b.y + b.inTangentY;
    const p3x = b.x;
    const p3y = b.y;

    const isStraight =
      Math.abs(a.outTangentX) < 1e-6 &&
      Math.abs(a.outTangentY) < 1e-6 &&
      Math.abs(b.inTangentX) < 1e-6 &&
      Math.abs(b.inTangentY) < 1e-6;

    const steps = isStraight ? 1 : samplesPerSeg;
    if (i === 0) {
      pts.push({ x: p0x, y: p0y });
    }
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const inv = 1 - t;
      const x =
        inv * inv * inv * p0x +
        3 * inv * inv * t * p1x +
        3 * inv * t * t * p2x +
        t * t * t * p3x;
      const y =
        inv * inv * inv * p0y +
        3 * inv * inv * t * p1y +
        3 * inv * t * t * p2y +
        t * t * t * p3y;
      pts.push({ x, y });
    }
  }

  if (path.closed && pts.length > 1) {
    const first = pts[0];
    const last = pts[pts.length - 1];
    if (dist2D(first, last) < 1e-6) {
      pts.pop();
    }
  }
  return { points: pts, closed: path.closed };
}

function buildBasePolylines(item: ShapeItem): Polyline[] {
  if (item.kind === 'rect') {
    const rw = clamp(item.rect?.width ?? 0.35, 0.01, 4);
    const rh = clamp(item.rect?.height ?? 0.25, 0.01, 4);
    const hw = rw * 0.5;
    const hh = rh * 0.5;
    const poly: Polyline = {
      closed: true,
      points: [
        { x: -hw, y: -hh },
        { x: hw, y: -hh },
        { x: hw, y: hh },
        { x: -hw, y: hh },
      ],
    };
    const cr = clamp(item.rect?.cornerRadius ?? 0, 0, Math.min(hw, hh));
    return [cr > 1e-4 ? applyRoundCornersToPolyline(poly, cr) : poly];
  }

  if (item.kind === 'ellipse') {
    const rx = clamp(item.ellipse?.radiusX ?? 0.18, 0.005, 4);
    const ry = clamp(item.ellipse?.radiusY ?? 0.18, 0.005, 4);
    const steps = 64;
    const pts: Vec2[] = [];
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      pts.push({ x: Math.cos(a) * rx, y: Math.sin(a) * ry });
    }
    return [{ points: pts, closed: true }];
  }

  if (item.kind === 'polystar') {
    const count = Math.max(3, Math.min(32, Math.round(item.polystar?.points ?? 5)));
    const outerR = clamp(item.polystar?.outerRadius ?? 0.22, 0.01, 4);
    const innerR = clamp(item.polystar?.innerRadius ?? 0.1, 0.005, outerR);
    const isStar = item.polystar?.isStar !== false;
    const pts: Vec2[] = [];
    const total = isStar ? count * 2 : count;
    for (let i = 0; i < total; i++) {
      const angle = -Math.PI / 2 + (i / total) * Math.PI * 2;
      const r = isStar && i % 2 === 1 ? innerR : outerR;
      pts.push({ x: Math.cos(angle) * r, y: Math.sin(angle) * r });
    }
    return [{ points: pts, closed: true }];
  }

  if (item.kind === 'path' && item.path) {
    return [flattenCubicPath(item.path, 20)];
  }

  return [];
}

/**
 * Step 2: Round Corners modifier (deterministic quadratic corner filleting).
 */
export function applyRoundCornersToPolyline(poly: Polyline, radius: number): Polyline {
  const n = poly.points.length;
  if (radius <= 1e-5 || n < 3) return poly;
  const out: Vec2[] = [];
  const arcSteps = 6;

  for (let i = 0; i < n; i++) {
    const isEndpoint = !poly.closed && (i === 0 || i === n - 1);
    if (isEndpoint) {
      out.push({ ...poly.points[i] });
      continue;
    }
    const prev = poly.points[(i - 1 + n) % n];
    const curr = poly.points[i];
    const next = poly.points[(i + 1) % n];
    const v1x = prev.x - curr.x;
    const v1y = prev.y - curr.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 < 1e-6 || l2 < 1e-6) {
      out.push({ ...curr });
      continue;
    }
    const r = Math.min(radius, l1 * 0.45, l2 * 0.45);
    const pA: Vec2 = { x: curr.x + (v1x / l1) * r, y: curr.y + (v1y / l1) * r };
    const pB: Vec2 = { x: curr.x + (v2x / l2) * r, y: curr.y + (v2y / l2) * r };

    for (let s = 0; s <= arcSteps; s++) {
      const t = s / arcSteps;
      const inv = 1 - t;
      out.push({
        x: inv * inv * pA.x + 2 * inv * t * curr.x + t * t * pB.x,
        y: inv * inv * pA.y + 2 * inv * t * curr.y + t * t * pB.y,
      });
    }
  }
  return { points: out, closed: poly.closed };
}

function buildArcLengthTable(poly: Polyline): { cumLen: number[]; totalLen: number; ring: Vec2[] } {
  const ring = poly.closed && poly.points.length > 1 ? [...poly.points, poly.points[0]] : [...poly.points];
  const cumLen: number[] = [0];
  let total = 0;
  for (let i = 1; i < ring.length; i++) {
    total += dist2D(ring[i - 1], ring[i]);
    cumLen.push(total);
  }
  return { cumLen, totalLen: total, ring };
}

function samplePointAtArcLength(ring: Vec2[], cumLen: number[], targetLen: number): Vec2 {
  if (ring.length === 0) return { x: 0, y: 0 };
  if (targetLen <= 0) return { ...ring[0] };
  const total = cumLen[cumLen.length - 1];
  if (targetLen >= total) return { ...ring[ring.length - 1] };

  let lo = 0;
  let hi = cumLen.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (cumLen[mid] <= targetLen) lo = mid;
    else hi = mid;
  }
  const segLen = Math.max(1e-9, cumLen[lo + 1] - cumLen[lo]);
  const f = clamp((targetLen - cumLen[lo]) / segLen, 0, 1);
  return {
    x: ring[lo].x + (ring[lo + 1].x - ring[lo].x) * f,
    y: ring[lo].y + (ring[lo + 1].y - ring[lo].y) * f,
  };
}

function extractArcLengthSlice(
  ring: Vec2[],
  cumLen: number[],
  lenStart: number,
  lenEnd: number
): Polyline | null {
  if (lenEnd - lenStart < 1e-6) return null;
  const pts: Vec2[] = [samplePointAtArcLength(ring, cumLen, lenStart)];
  for (let i = 1; i < ring.length - 1; i++) {
    if (cumLen[i] > lenStart + 1e-6 && cumLen[i] < lenEnd - 1e-6) {
      pts.push({ ...ring[i] });
    }
  }
  pts.push(samplePointAtArcLength(ring, cumLen, lenEnd));
  return { points: pts, closed: false };
}

/**
 * Step 3: Arc-length normalized Trim Paths modifier (eliminates non-linear speed distortion on Bézier segments).
 */
export function evaluateTrimPathsModifier(
  mod: ShapeTrimPathsModifier,
  timeSec: number
): { start: number; end: number; offset: number } {
  if (!mod.keyframes || mod.keyframes.length === 0) {
    return {
      start: clamp(mod.start, 0, 1),
      end: clamp(mod.end, 0, 1),
      offset: mod.offset,
    };
  }
  const start = clamp(
    evaluateBezierKeyframeTrack(
      mod.keyframes.map((k) => ({
        timeSec: k.timeSec,
        value: k.start,
        interpolationOut: k.interpolationOut,
        tangents: k.tangents,
      })),
      timeSec,
      mod.start
    ),
    0,
    1
  );
  const end = clamp(
    evaluateBezierKeyframeTrack(
      mod.keyframes.map((k) => ({
        timeSec: k.timeSec,
        value: k.end,
        interpolationOut: k.interpolationOut,
        tangents: k.tangents,
      })),
      timeSec,
      mod.end
    ),
    0,
    1
  );
  const offset = evaluateBezierKeyframeTrack(
    mod.keyframes.map((k) => ({
      timeSec: k.timeSec,
      value: k.offset,
      interpolationOut: k.interpolationOut,
      tangents: k.tangents,
    })),
    timeSec,
    mod.offset
  );
  return { start, end, offset };
}

export function applyTrimPathsToPolylines(
  polylines: Polyline[],
  startFrac: number,
  endFrac: number,
  offsetCycles: number
): Polyline[] {
  const sMin = Math.min(startFrac, endFrac);
  const sMax = Math.max(startFrac, endFrac);
  const span = sMax - sMin;
  if (span <= 1e-5) return [];
  if (span >= 0.9999 && Math.abs(offsetCycles % 1) < 1e-5) return polylines;

  const result: Polyline[] = [];
  for (const poly of polylines) {
    const { cumLen, totalLen, ring } = buildArcLengthTable(poly);
    if (totalLen <= 1e-6) continue;

    if (poly.closed) {
      const wrapStart = (((sMin + offsetCycles) % 1) + 1) % 1;
      const wrapEnd = wrapStart + span;
      if (wrapEnd <= 1) {
        const sl = extractArcLengthSlice(ring, cumLen, wrapStart * totalLen, wrapEnd * totalLen);
        if (sl) result.push(sl);
      } else {
        const partA = extractArcLengthSlice(ring, cumLen, wrapStart * totalLen, totalLen);
        const partB = extractArcLengthSlice(ring, cumLen, 0, (wrapEnd - 1) * totalLen);
        if (partA && partB) {
          // Join seamlessly across seam
          result.push({
            points: [...partA.points, ...partB.points.slice(1)],
            closed: span >= 0.9999,
          });
        } else {
          if (partA) result.push(partA);
          if (partB) result.push(partB);
        }
      }
    } else {
      const a = clamp(sMin + offsetCycles, 0, 1);
      const b = clamp(sMax + offsetCycles, 0, 1);
      const sl = extractArcLengthSlice(ring, cumLen, Math.min(a, b) * totalLen, Math.max(a, b) * totalLen);
      if (sl) result.push(sl);
    }
  }
  return result;
}

function transformPoint(pt: Vec2, tf: ShapeTransform2D): Vec2 {
  const rad = (tf.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const lx = (pt.x - tf.anchorX) * tf.scaleX;
  const ly = (pt.y - tf.anchorY) * tf.scaleY;
  return {
    x: lx * cos - ly * sin + tf.positionX,
    y: lx * sin + ly * cos + tf.positionY,
  };
}

function transformPolylines(polylines: Polyline[], tf: ShapeTransform2D): Polyline[] {
  return polylines.map((poly) => ({
    closed: poly.closed,
    points: poly.points.map((p) => transformPoint(p, tf)),
  }));
}

function applyRepeaterToContours(
  contours: EvaluatedContour[],
  rep: ShapeRepeaterModifier
): EvaluatedContour[] {
  const copies = Math.max(1, Math.min(64, Math.round(rep.copies)));
  const out: EvaluatedContour[] = [];
  for (let i = 0; i < copies; i++) {
    const frac = copies === 1 ? 0 : i / (copies - 1);
    const opFactor = rep.startOpacity + (rep.endOpacity - rep.startOpacity) * frac;
    const copyTf: ShapeTransform2D = {
      anchorX: 0,
      anchorY: 0,
      positionX: rep.offsetX * i,
      positionY: rep.offsetY * i,
      scaleX: Math.pow(rep.scaleX, i),
      scaleY: Math.pow(rep.scaleY, i),
      rotationDeg: rep.rotationDeg * i,
      opacity: clamp(opFactor, 0, 1),
    };
    for (const c of contours) {
      out.push({
        polylines: transformPolylines(c.polylines, copyTf),
        opacity: clamp(c.opacity * copyTf.opacity, 0, 1),
      });
    }
  }
  return out;
}

/**
 * Evaluates a ShapeItem in fixed phase-b7-mograph-vfx order:
 * base geometry -> roundCorners -> arc-length trimPaths -> repeater -> transform -> (mergePaths handled at raster fill stage).
 */
function evaluateShapeItemContours(
  item: ShapeItem,
  timeSec: number,
  parentTransform?: ShapeTransform2D
): {
  contours: EvaluatedContour[];
  mergeMode: ShapeMergePathsMode | null;
  fill: ShapeFillStyle;
  stroke: ShapeStrokeStyle;
} {
  let contours: EvaluatedContour[] = [];

  if (item.kind === 'group' && item.children && item.children.length > 0) {
    for (const child of item.children) {
      if (!child.enabled) continue;
      const childBase = buildBasePolylines(child);
      let childPolys = childBase;
      for (const mod of child.modifiers) {
        if (!mod.enabled) continue;
        if (mod.type === 'roundCorners') {
          childPolys = childPolys.map((p) => applyRoundCornersToPolyline(p, mod.radius));
        } else if (mod.type === 'trimPaths') {
          const ev = evaluateTrimPathsModifier(mod, timeSec);
          childPolys = applyTrimPathsToPolylines(childPolys, ev.start, ev.end, ev.offset);
        }
      }
      contours.push({
        polylines: transformPolylines(childPolys, child.transform),
        opacity: clamp(child.transform.opacity, 0, 1),
      });
    }
  } else {
    contours = [{ polylines: buildBasePolylines(item), opacity: 1 }];
  }

  let mergeMode: ShapeMergePathsMode | null = null;

  // Apply modifiers in strict deterministic stack order
  for (const mod of item.modifiers) {
    if (!mod.enabled) continue;
    if (mod.type === 'roundCorners') {
      const rMod = mod as ShapeRoundCornersModifier;
      contours = contours.map((c) => ({
        ...c,
        polylines: c.polylines.map((p) => applyRoundCornersToPolyline(p, rMod.radius)),
      }));
    } else if (mod.type === 'trimPaths') {
      const tMod = mod as ShapeTrimPathsModifier;
      const ev = evaluateTrimPathsModifier(tMod, timeSec);
      contours = contours.map((c) => ({
        ...c,
        polylines: applyTrimPathsToPolylines(c.polylines, ev.start, ev.end, ev.offset),
      }));
    } else if (mod.type === 'repeater') {
      contours = applyRepeaterToContours(contours, mod);
    } else if (mod.type === 'mergePaths') {
      mergeMode = mod.mode;
    }
  }

  // Apply item transform (and optional parent transform)
  contours = contours.map((c) => {
    let polys = transformPolylines(c.polylines, item.transform);
    let op = clamp(c.opacity * item.transform.opacity, 0, 1);
    if (parentTransform) {
      polys = transformPolylines(polys, parentTransform);
      op = clamp(op * parentTransform.opacity, 0, 1);
    }
    return { polylines: polys, opacity: op };
  });

  return { contours, mergeMode, fill: item.fill, stroke: item.stroke };
}

function pointInPolylineWinding(px: number, py: number, pts: Vec2[]): number {
  let winding = 0;
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    if (a.y <= py) {
      if (b.y > py) {
        const cross = (b.x - a.x) * (py - a.y) - (px - a.x) * (b.y - a.y);
        if (cross > 0) winding++;
      }
    } else if (b.y <= py) {
      const cross = (b.x - a.x) * (py - a.y) - (px - a.x) * (b.y - a.y);
      if (cross < 0) winding--;
    }
  }
  return winding;
}

function isPointInsideContour(
  px: number,
  py: number,
  polylines: Polyline[],
  fillRule: 'nonzero' | 'evenodd'
): boolean {
  let totalWinding = 0;
  for (const poly of polylines) {
    if (poly.points.length < 3) continue;
    totalWinding += pointInPolylineWinding(px, py, poly.points);
  }
  return fillRule === 'evenodd' ? Math.abs(totalWinding) % 2 === 1 : totalWinding !== 0;
}

function evaluateMergeBoolean(
  insideFlags: boolean[],
  mode: ShapeMergePathsMode
): boolean {
  if (insideFlags.length === 0) return false;
  let acc = insideFlags[0];
  for (let i = 1; i < insideFlags.length; i++) {
    const b = insideFlags[i];
    if (mode === 'add') acc = acc || b;
    else if (mode === 'subtract') acc = acc && !b;
    else if (mode === 'intersect') acc = acc && b;
    else if (mode === 'exclude') acc = acc !== b;
  }
  return acc;
}

function computePixelSpacePolylines(
  polylines: Polyline[],
  width: number,
  height: number
): Polyline[] {
  const unit = Math.min(width, height);
  return polylines.map((poly) => ({
    closed: poly.closed,
    points: poly.points.map((p) => ({
      x: p.x * width + (p.x - p.x) * unit,
      y: p.y * height,
    })),
  }));
}

/**
 * Projects isotropic local coordinates (where item transform positionX/Y is in [0..1] frame space,
 * and geometry dimensions are relative to min(width, height)) into exact pixel coordinates.
 */
function projectContoursToPixels(
  item: ShapeItem,
  timeSec: number,
  width: number,
  height: number
): {
  contoursPx: EvaluatedContour[];
  mergeMode: ShapeMergePathsMode | null;
  fill: ShapeFillStyle;
  stroke: ShapeStrokeStyle;
} {
  const unit = Math.min(width, height);
  // Evaluate geometry in isotropic pixel units before applying frame-normalized position
  const itemLocalOnly: ShapeItem = {
    ...item,
    transform: {
      ...item.transform,
      positionX: 0,
      positionY: 0,
    },
  };
  const evalLocal = evaluateShapeItemContours(itemLocalOnly, timeSec);
  const cx = item.transform.positionX * width;
  const cy = item.transform.positionY * height;

  const contoursPx: EvaluatedContour[] = evalLocal.contours.map((c) => ({
    opacity: c.opacity,
    polylines: c.polylines.map((poly) => ({
      closed: poly.closed,
      points: poly.points.map((p) => ({
        x: cx + p.x * unit,
        y: cy + p.y * unit,
      })),
    })),
  }));

  void computePixelSpacePolylines;
  return {
    contoursPx,
    mergeMode: evalLocal.mergeMode,
    fill: evalLocal.fill,
    stroke: evalLocal.stroke,
  };
}

function blendPixelStraightAlpha(
  dst: Uint8ClampedArray,
  idx: number,
  sr: number,
  sg: number,
  sb: number,
  sa: number
): void {
  if (sa <= 0.0005) return;
  const da = dst[idx + 3] / 255;
  const outA = sa + da * (1 - sa);
  if (outA <= 0.0005) return;
  const invOutA = 1 / outA;
  dst[idx] = Math.round((sr * sa + dst[idx] * da * (1 - sa)) * invOutA);
  dst[idx + 1] = Math.round((sg * sa + dst[idx + 1] * da * (1 - sa)) * invOutA);
  dst[idx + 2] = Math.round((sb * sa + dst[idx + 2] * da * (1 - sa)) * invOutA);
  dst[idx + 3] = Math.round(clamp(outA, 0, 1) * 255);
}

function sampleFillColor(
  fill: ShapeFillStyle,
  x: number,
  y: number,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  startRgb: [number, number, number],
  endRgb: [number, number, number]
): [number, number, number] {
  if (fill.type !== 'gradient') return startRgb;
  const angleRad = ((fill.gradientAngleDeg ?? 45) * Math.PI) / 180;
  const dx = Math.cos(angleRad);
  const dy = Math.sin(angleRad);
  const bw = Math.max(1, maxX - minX);
  const bh = Math.max(1, maxY - minY);
  const nx = (x - minX) / bw - 0.5;
  const ny = (y - minY) / bh - 0.5;
  const t = clamp(nx * dx + ny * dy + 0.5, 0, 1);
  return [
    startRgb[0] + (endRgb[0] - startRgb[0]) * t,
    startRgb[1] + (endRgb[1] - startRgb[1]) * t,
    startRgb[2] + (endRgb[2] - startRgb[2]) * t,
  ];
}

function splitPolylineByDashes(
  poly: Polyline,
  dashes: number[],
  dashOffsetPx: number
): Polyline[] {
  const cleanDashes = dashes.filter((d) => Number.isFinite(d) && d > 0.25);
  if (cleanDashes.length === 0) return [poly];
  const pattern = cleanDashes.length % 2 === 1 ? [...cleanDashes, ...cleanDashes] : cleanDashes;
  const patternLen = pattern.reduce((a, b) => a + b, 0);
  if (patternLen <= 0.5) return [poly];

  const { cumLen, totalLen, ring } = buildArcLengthTable(poly);
  if (totalLen <= 0.1) return [];

  let cursor = -(((dashOffsetPx % patternLen) + patternLen) % patternLen);
  let patIdx = 0;
  const out: Polyline[] = [];

  while (cursor < totalLen) {
    const segLen = pattern[patIdx % pattern.length];
    const isDash = patIdx % 2 === 0;
    const segStart = Math.max(0, cursor);
    const segEnd = Math.min(totalLen, cursor + segLen);
    if (isDash && segEnd - segStart > 0.25) {
      const sl = extractArcLengthSlice(ring, cumLen, segStart, segEnd);
      if (sl) out.push(sl);
    }
    cursor += segLen;
    patIdx++;
  }
  return out;
}

function distancePointToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  extendStart: number,
  extendEnd: number
): number {
  const vx = bx - ax;
  const vy = by - ay;
  const len = Math.hypot(vx, vy);
  if (len < 1e-6) return Math.hypot(px - ax, py - ay);
  const ux = vx / len;
  const uy = vy / len;
  const proj = (px - ax) * ux + (py - ay) * uy;
  if (proj < -extendStart) {
    const ex = ax - ux * extendStart;
    const ey = ay - uy * extendStart;
    return Math.hypot(px - ex, py - ey);
  }
  if (proj > len + extendEnd) {
    const ex = bx + ux * extendEnd;
    const ey = by + uy * extendEnd;
    return Math.hypot(px - ex, py - ey);
  }
  const clamped = clamp(proj, -extendStart, len + extendEnd);
  const cx = ax + ux * clamped;
  const cy = ay + uy * clamped;
  return Math.hypot(px - cx, py - cy);
}

function rasterizeStrokePolyline(
  frame: RasterFrame,
  poly: Polyline,
  stroke: ShapeStrokeStyle,
  strokeWidthPx: number,
  opacity: number
): void {
  const pts = poly.points;
  if (pts.length < 2 || strokeWidthPx <= 0.1 || opacity <= 0.001) return;

  const halfW = strokeWidthPx * 0.5;
  const [sr, sg, sb] = parseHexRgb(stroke.color);
  const segCount = poly.closed ? pts.length : pts.length - 1;
  const capExtend = stroke.lineCap === 'square' ? halfW : 0;

  // Build bounding box across all segments
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }

  const miterPad = stroke.lineJoin === 'miter' ? halfW * Math.min(4, stroke.miterLimit) : halfW;
  const pad = Math.ceil(miterPad + 2);
  const x0 = Math.max(0, Math.floor(minX - pad));
  const y0 = Math.max(0, Math.floor(minY - pad));
  const x1 = Math.min(frame.width - 1, Math.ceil(maxX + pad));
  const y1 = Math.min(frame.height - 1, Math.ceil(maxY + pad));
  if (x1 < x0 || y1 < y0) return;

  // Precompute segment arrays for fast inner loop
  const segAx = new Float64Array(segCount);
  const segAy = new Float64Array(segCount);
  const segBx = new Float64Array(segCount);
  const segBy = new Float64Array(segCount);
  const segExtA = new Float64Array(segCount);
  const segExtB = new Float64Array(segCount);
  for (let i = 0; i < segCount; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    segAx[i] = a.x;
    segAy[i] = a.y;
    segBx[i] = b.x;
    segBy[i] = b.y;
    segExtA[i] = !poly.closed && i === 0 ? capExtend : 0;
    segExtB[i] = !poly.closed && i === segCount - 1 ? capExtend : 0;
  }

  for (let py = y0; py <= y1; py++) {
    const cy = py + 0.5;
    const row = py * frame.width;
    for (let px = x0; px <= x1; px++) {
      const cx = px + 0.5;
      let minDist = Infinity;

      for (let i = 0; i < segCount; i++) {
        // Quick segment bbox reject
        const ax = segAx[i];
        const ay = segAy[i];
        const bx = segBx[i];
        const by = segBy[i];
        const sxMin = (ax < bx ? ax : bx) - halfW - 2;
        const sxMax = (ax > bx ? ax : bx) + halfW + 2;
        if (cx < sxMin || cx > sxMax) continue;
        const syMin = (ay < by ? ay : by) - halfW - 2;
        const syMax = (ay > by ? ay : by) + halfW + 2;
        if (cy < syMin || cy > syMax) continue;

        let d: number;
        if (stroke.lineCap === 'butt' && ((!poly.closed && i === 0) || (!poly.closed && i === segCount - 1))) {
          const vx = bx - ax;
          const vy = by - ay;
          const len = Math.hypot(vx, vy);
          if (len > 1e-6) {
            const ux = vx / len;
            const uy = vy / len;
            const proj = (cx - ax) * ux + (cy - ay) * uy;
            const perp = Math.abs((cx - ax) * -uy + (cy - ay) * ux);
            if ((!poly.closed && i === 0 && proj < 0) || (!poly.closed && i === segCount - 1 && proj > len)) {
              const along = proj < 0 ? -proj : proj - len;
              d = Math.max(perp, along + halfW);
            } else {
              d = perp;
            }
          } else {
            d = Math.hypot(cx - ax, cy - ay);
          }
        } else {
          d = distancePointToSegment(cx, cy, ax, ay, bx, by, segExtA[i], segExtB[i]);
        }

        if (d < minDist) minDist = d;
      }

      if (minDist <= halfW + 0.75) {
        // Smooth subpixel anti-aliased edge
        const cov = clamp(halfW + 0.5 - minDist, 0, 1);
        if (cov > 0.001) {
          blendPixelStraightAlpha(frame.data, (row + px) * 4, sr, sg, sb, opacity * cov);
        }
      }
    }
  }
}

const SUBPIXEL_OFFSETS: ReadonlyArray<[number, number]> = [
  [0.25, 0.25],
  [0.75, 0.25],
  [0.25, 0.75],
  [0.75, 0.75],
];

function rasterizeFillContours(
  frame: RasterFrame,
  contoursPx: EvaluatedContour[],
  mergeMode: ShapeMergePathsMode | null,
  fill: ShapeFillStyle
): void {
  if (!fill.enabled || fill.opacity <= 0.001 || contoursPx.length === 0) return;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of contoursPx) {
    for (const poly of c.polylines) {
      if (poly.points.length < 3) continue;
      for (const p of poly.points) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
    }
  }
  if (!Number.isFinite(minX)) return;

  const x0 = Math.max(0, Math.floor(minX - 1));
  const y0 = Math.max(0, Math.floor(minY - 1));
  const x1 = Math.min(frame.width - 1, Math.ceil(maxX + 1));
  const y1 = Math.min(frame.height - 1, Math.ceil(maxY + 1));
  if (x1 < x0 || y1 < y0) return;

  const startRgb = parseHexRgb(fill.color);
  const endRgb = parseHexRgb(fill.gradientEndColor ?? fill.color);

  if (mergeMode && contoursPx.length >= 2) {
    const flags = new Array<boolean>(contoursPx.length);
    const mergedOpacity = clamp(fill.opacity * contoursPx[0].opacity, 0, 1);

    for (let py = y0; py <= y1; py++) {
      const row = py * frame.width;
      for (let px = x0; px <= x1; px++) {
        let hits = 0;
        for (let s = 0; s < SUBPIXEL_OFFSETS.length; s++) {
          const sx = px + SUBPIXEL_OFFSETS[s][0];
          const sy = py + SUBPIXEL_OFFSETS[s][1];
          for (let ci = 0; ci < contoursPx.length; ci++) {
            flags[ci] = isPointInsideContour(sx, sy, contoursPx[ci].polylines, fill.fillRule);
          }
          if (evaluateMergeBoolean(flags, mergeMode)) hits++;
        }
        if (hits > 0) {
          const cov = hits / SUBPIXEL_OFFSETS.length;
          const [r, g, b] = sampleFillColor(fill, px + 0.5, py + 0.5, minX, minY, maxX, maxY, startRgb, endRgb);
          blendPixelStraightAlpha(frame.data, (row + px) * 4, r, g, b, mergedOpacity * cov);
        }
      }
    }
    return;
  }

  // Paint each contour in deterministic stack order
  for (const contour of contoursPx) {
    const op = clamp(fill.opacity * contour.opacity, 0, 1);
    if (op <= 0.001) continue;
    let cMinX = Infinity;
    let cMinY = Infinity;
    let cMaxX = -Infinity;
    let cMaxY = -Infinity;
    for (const poly of contour.polylines) {
      if (poly.points.length < 3) continue;
      for (const p of poly.points) {
        if (p.x < cMinX) cMinX = p.x;
        if (p.y < cMinY) cMinY = p.y;
        if (p.x > cMaxX) cMaxX = p.x;
        if (p.y > cMaxY) cMaxY = p.y;
      }
    }
    if (!Number.isFinite(cMinX)) continue;
    const cx0 = Math.max(0, Math.floor(cMinX - 1));
    const cy0 = Math.max(0, Math.floor(cMinY - 1));
    const cx1 = Math.min(frame.width - 1, Math.ceil(cMaxX + 1));
    const cy1 = Math.min(frame.height - 1, Math.ceil(cMaxY + 1));

    for (let py = cy0; py <= cy1; py++) {
      const row = py * frame.width;
      for (let px = cx0; px <= cx1; px++) {
        let hits = 0;
        for (let s = 0; s < SUBPIXEL_OFFSETS.length; s++) {
          const sx = px + SUBPIXEL_OFFSETS[s][0];
          const sy = py + SUBPIXEL_OFFSETS[s][1];
          if (isPointInsideContour(sx, sy, contour.polylines, fill.fillRule)) {
            hits++;
          }
        }
        if (hits > 0) {
          const cov = hits / SUBPIXEL_OFFSETS.length;
          const [r, g, b] = sampleFillColor(fill, px + 0.5, py + 0.5, cMinX, cMinY, cMaxX, cMaxY, startRgb, endRgb);
          blendPixelStraightAlpha(frame.data, (row + px) * 4, r, g, b, op * cov);
        }
      }
    }
  }
}

export function isShapeLayerAnimated(config: ShapeLayerConfig): boolean {
  const checkItem = (item: ShapeItem): boolean => {
    if (!item.enabled) return false;
    for (const mod of item.modifiers) {
      if (mod.enabled && mod.type === 'trimPaths' && mod.keyframes && mod.keyframes.length >= 2) {
        return true;
      }
    }
    if (item.children) {
      for (const ch of item.children) {
        if (checkItem(ch)) return true;
      }
    }
    return false;
  };
  return config.shapes.some(checkItem);
}

/**
 * Shared deterministic vector rasterizer invoked identically by Preview and FFmpeg export.
 * Outputs a straight-alpha RGBA8 RasterFrame at the exact target dimensions.
 */
export function renderShapeLayerFrame(
  config: ShapeLayerConfig,
  timeSec: number,
  width: number,
  height: number
): RasterFrame {
  const frame = createRasterFrame(width, height);
  const strokeScale = height / 1080;

  for (const item of config.shapes) {
    if (!item.enabled) continue;
    const { contoursPx, mergeMode, fill, stroke } = projectContoursToPixels(
      item,
      timeSec,
      frame.width,
      frame.height
    );

    // 1. Fill pass
    rasterizeFillContours(frame, contoursPx, mergeMode, fill);

    // 2. Stroke pass
    if (stroke.enabled && stroke.width > 0.05 && stroke.opacity > 0.001) {
      const widthPx = Math.max(0.75, stroke.width * strokeScale);
      const scaledDashes =
        stroke.dashes && stroke.dashes.length > 0
          ? stroke.dashes.map((d) => Math.max(1, d * strokeScale))
          : null;
      const dashOffPx = (stroke.dashOffset ?? 0) * strokeScale;

      for (const contour of contoursPx) {
        const strokeOp = clamp(stroke.opacity * contour.opacity, 0, 1);
        if (strokeOp <= 0.001) continue;
        for (const poly of contour.polylines) {
          const strokePieces = scaledDashes
            ? splitPolylineByDashes(poly, scaledDashes, dashOffPx)
            : [poly];
          for (const piece of strokePieces) {
            rasterizeStrokePolyline(frame, piece, stroke, widthPx, strokeOp);
          }
        }
      }
    }
  }

  return frame;
}

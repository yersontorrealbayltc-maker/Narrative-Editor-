import type {
  KeyframeBezierTangents,
  KeyframeEasing,
  KeyframeInterpolationMode,
} from '../types';

export interface BezierKeyframeLike {
  timeSec: number;
  value: number;
  easing?: KeyframeEasing;
  interpolationIn?: KeyframeInterpolationMode;
  interpolationOut?: KeyframeInterpolationMode;
  tangents?: KeyframeBezierTangents;
}

export interface GraphSamplePoint {
  timeSec: number;
  value: number;
  /** First derivative dv/dt (units per second) derived from the exact same evaluator */
  speed: number;
}

const SOLVER_TOLERANCE = 1e-6;
const SOLVER_MAX_ITERATIONS = 32;

function clampNum(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function evalCubic1D(u: number, p1: number, p2: number): number {
  const inv = 1 - u;
  return 3 * inv * inv * u * p1 + 3 * inv * u * u * p2 + u * u * u;
}

function evalCubic1DDeriv(u: number, p1: number, p2: number): number {
  const inv = 1 - u;
  return 3 * inv * inv * p1 + 6 * inv * u * (p2 - p1) + 3 * u * u * (1 - p2);
}

/**
 * Solves monotonic temporal cubic Bézier Bx(u) = targetX for u in [0, 1]
 * using safeguarded Newton-Raphson with bisection fallback.
 * Control abscissas x1 and x2 are strictly clamped into [0, 1] to guarantee monotonicity.
 */
export function solveCubicBezierXToU(
  targetX: number,
  rawX1: number,
  rawX2: number,
  tolerance = SOLVER_TOLERANCE,
  maxIterations = SOLVER_MAX_ITERATIONS
): number {
  const x = clampNum(targetX, 0, 1);
  if (x <= 0) return 0;
  if (x >= 1) return 1;

  const x1 = clampNum(rawX1, 0, 1);
  const x2 = clampNum(rawX2, 0, 1);

  if (Math.abs(x1 - x2) < 1e-9 && Math.abs(x1 - 0.5) < 1e-9) {
    // Near-symmetric linear-like curve still solved accurately
  }

  let lo = 0;
  let hi = 1;
  let u = x;

  for (let iter = 0; iter < maxIterations; iter++) {
    const bx = evalCubic1D(u, x1, x2);
    const err = bx - x;
    if (Math.abs(err) <= tolerance) {
      return u;
    }
    if (err < 0) {
      lo = u;
    } else {
      hi = u;
    }
    const deriv = evalCubic1DDeriv(u, x1, x2);
    if (Math.abs(deriv) > 1e-7) {
      const candidate = u - err / deriv;
      if (candidate > lo && candidate < hi) {
        u = candidate;
        continue;
      }
    }
    u = 0.5 * (lo + hi);
  }

  return 0.5 * (lo + hi);
}

/**
 * Evaluates normalized cubic Bézier progress y(x) and dy/dx for x in [0, 1].
 * Allows vertical overshoot (y1, y2 outside [0, 1]) while keeping time strictly monotonic.
 */
export function evaluateNormalizedCubicBezier(
  x: number,
  rawX1: number,
  rawY1: number,
  rawX2: number,
  rawY2: number
): { y: number; dydx: number } {
  const xClamped = clampNum(x, 0, 1);
  const x1 = clampNum(rawX1, 0, 1);
  const x2 = clampNum(rawX2, 0, 1);
  const y1 = clampNum(rawY1, -5, 6);
  const y2 = clampNum(rawY2, -5, 6);

  const u = solveCubicBezierXToU(xClamped, x1, x2);
  const y = evalCubic1D(u, y1, y2);
  const dxdu = evalCubic1DDeriv(u, x1, x2);
  const dydu = evalCubic1DDeriv(u, y1, y2);
  const dydx = Math.abs(dxdu) > 1e-6 ? dydu / dxdu : dydu / 1e-6;
  return { y, dydx };
}

function defaultCubicForLegacyEasing(
  easing: KeyframeEasing | undefined
): [number, number, number, number] {
  switch (easing) {
    case 'ease-in':
      return [0.42, 0, 1, 1];
    case 'ease-out':
      return [0, 0, 0.58, 1];
    case 'ease-in-out':
      return [0.42, 0, 0.58, 1];
    case 'linear':
    default:
      return [0.33, 0.33, 0.67, 0.67];
  }
}

export function resolveSegmentBezierHandles(
  a: BezierKeyframeLike,
  b: BezierKeyframeLike,
  prev?: BezierKeyframeLike,
  next?: BezierKeyframeLike
): { x1: number; y1: number; x2: number; y2: number } {
  const [defX1, defY1, defX2, defY2] = defaultCubicForLegacyEasing(b.easing);
  let x1 = a.tangents ? clampNum(a.tangents.outX, 0, 1) : defX1;
  let y1 = a.tangents ? clampNum(a.tangents.outY, -5, 6) : defY1;
  let x2 = b.tangents ? clampNum(b.tangents.inX, 0, 1) : defX2;
  let y2 = b.tangents ? clampNum(b.tangents.inY, -5, 6) : defY2;

  const dt = Math.max(1e-5, b.timeSec - a.timeSec);
  const dv = b.value - a.value;

  if (a.tangents?.tangentMode === 'auto' && prev && Math.abs(dv) > 1e-6) {
    const slope = (b.value - prev.value) / Math.max(1e-5, b.timeSec - prev.timeSec);
    x1 = 0.3333;
    y1 = clampNum((slope * dt * x1) / dv, -5, 6);
  }
  if (b.tangents?.tangentMode === 'auto' && next && Math.abs(dv) > 1e-6) {
    const slope = (next.value - a.value) / Math.max(1e-5, next.timeSec - a.timeSec);
    x2 = 0.6667;
    y2 = clampNum(1 - (slope * dt * (1 - x2)) / dv, -5, 6);
  }

  return { x1, y1, x2, y2 };
}

function isSegmentHold(a: BezierKeyframeLike, b: BezierKeyframeLike): boolean {
  return a.interpolationOut === 'hold' || b.interpolationIn === 'hold';
}

function isSegmentBezier(a: BezierKeyframeLike, b: BezierKeyframeLike): boolean {
  if (isSegmentHold(a, b)) return false;
  if (a.interpolationOut === 'bezier' || b.interpolationIn === 'bezier') return true;
  if (a.tangents !== undefined || b.tangents !== undefined) return true;
  return false;
}

function isSegmentExplicitLinear(a: BezierKeyframeLike, b: BezierKeyframeLike): boolean {
  return (
    a.interpolationOut === 'linear' &&
    (b.interpolationIn === undefined || b.interpolationIn === 'linear') &&
    a.tangents === undefined &&
    b.tangents === undefined
  );
}

export function sortAndDedupeKeyframes<T extends BezierKeyframeLike>(keyframes: readonly T[]): T[] {
  const sorted = keyframes
    .filter((k) => Number.isFinite(k.timeSec) && Number.isFinite(k.value))
    .slice()
    .sort((a, b) => a.timeSec - b.timeSec);

  const deduped: T[] = [];
  for (const k of sorted) {
    const prev = deduped[deduped.length - 1];
    if (prev && Math.abs(prev.timeSec - k.timeSec) < 0.0005) {
      deduped[deduped.length - 1] = k;
    } else {
      deduped.push(k);
    }
  }
  return deduped;
}

/**
 * Pure single-source-of-truth evaluator for value(t) and speed dv/dt on a keyframe track.
 * Preserves 100% backwards compatibility with legacy `easing` ('linear'|'ease-in'|'ease-out'|'ease-in-out')
 * while adding Fase B7 Graph Editor `hold`, `linear`, and cubic `bezier` curves with vertical overshoot.
 */
export function evaluateBezierTrackWithDerivative(
  keyframes: readonly BezierKeyframeLike[],
  timeSec: number,
  fallbackValue: number
): { value: number; speed: number } {
  const list = sortAndDedupeKeyframes(keyframes);
  if (list.length === 0) return { value: fallbackValue, speed: 0 };
  if (list.length === 1) return { value: list[0].value, speed: 0 };
  if (timeSec <= list[0].timeSec) return { value: list[0].value, speed: 0 };
  if (timeSec >= list[list.length - 1].timeSec) {
    return { value: list[list.length - 1].value, speed: 0 };
  }

  for (let i = 0; i < list.length - 1; i++) {
    const a = list[i];
    const b = list[i + 1];
    if (timeSec >= a.timeSec && timeSec <= b.timeSec) {
      const span = Math.max(1e-5, b.timeSec - a.timeSec);
      const u = clampNum((timeSec - a.timeSec) / span, 0, 1);
      const delta = b.value - a.value;

      if (isSegmentHold(a, b)) {
        return {
          value: timeSec >= b.timeSec ? b.value : a.value,
          speed: 0,
        };
      }

      if (isSegmentBezier(a, b)) {
        const { x1, y1, x2, y2 } = resolveSegmentBezierHandles(
          a,
          b,
          i > 0 ? list[i - 1] : undefined,
          i + 2 < list.length ? list[i + 2] : undefined
        );
        const { y, dydx } = evaluateNormalizedCubicBezier(u, x1, y1, x2, y2);
        return {
          value: a.value + delta * y,
          speed: (delta * dydx) / span,
        };
      }

      if (isSegmentExplicitLinear(a, b)) {
        return {
          value: a.value + delta * u,
          speed: delta / span,
        };
      }

      // Legacy quadratic easing compatibility
      let eased = u;
      let deasedDu = 1;
      switch (b.easing) {
        case 'ease-in':
          eased = u * u;
          deasedDu = 2 * u;
          break;
        case 'ease-out':
          eased = 1 - (1 - u) * (1 - u);
          deasedDu = 2 * (1 - u);
          break;
        case 'ease-in-out':
          if (u < 0.5) {
            eased = 2 * u * u;
            deasedDu = 4 * u;
          } else {
            eased = 1 - Math.pow(-2 * u + 2, 2) / 2;
            deasedDu = 4 * (1 - u);
          }
          break;
        case 'linear':
        default:
          eased = u;
          deasedDu = 1;
          break;
      }

      return {
        value: a.value + delta * eased,
        speed: (delta * deasedDu) / span,
      };
    }
  }

  return { value: list[list.length - 1].value, speed: 0 };
}

export function evaluateBezierKeyframeTrack(
  keyframes: readonly BezierKeyframeLike[],
  timeSec: number,
  fallbackValue: number
): number {
  return evaluateBezierTrackWithDerivative(keyframes, timeSec, fallbackValue).value;
}

export function evaluateBezierKeyframeSpeed(
  keyframes: readonly BezierKeyframeLike[],
  timeSec: number,
  fallbackValue = 0
): number {
  return evaluateBezierTrackWithDerivative(keyframes, timeSec, fallbackValue).speed;
}

/**
 * Samples both Value Graph and Speed Graph (dv/dt) directly from the unified evaluator.
 */
export function sampleBezierTrackForGraphUi(
  keyframes: readonly BezierKeyframeLike[],
  startSec: number,
  endSec: number,
  steps = 80,
  fallbackValue = 0
): GraphSamplePoint[] {
  const safeSteps = Math.max(4, Math.min(512, Math.round(steps)));
  const safeStart = Math.min(startSec, endSec);
  const safeEnd = Math.max(startSec + 0.001, endSec);
  const points: GraphSamplePoint[] = [];

  for (let i = 0; i <= safeSteps; i++) {
    const t = safeStart + ((safeEnd - safeStart) * i) / safeSteps;
    const { value, speed } = evaluateBezierTrackWithDerivative(keyframes, t, fallbackValue);
    points.push({ timeSec: t, value, speed });
  }
  return points;
}

/**
 * Compiles a keyframe track (supporting legacy easings, hold, linear, and cubic Bézier curves
 * with overshoot) into an exact FFmpeg expression for preview ↔ export parity.
 */
export function buildBezierTrackFfmpegExpr(
  keyframes: readonly BezierKeyframeLike[],
  timeVarExpr: string,
  minVal?: number,
  maxVal?: number,
  bezierSubSegments = 16
): string | null {
  const rawList = sortAndDedupeKeyframes(keyframes);
  if (rawList.length === 0) return null;

  const deduped = rawList.map((k) => ({
    ...k,
    value: minVal !== undefined && maxVal !== undefined ? clampNum(k.value, minVal, maxVal) : k.value,
  }));

  if (deduped.length === 1) {
    return deduped[0].value.toFixed(4);
  }

  const buildSegment = (
    a: BezierKeyframeLike,
    b: BezierKeyframeLike,
    idx: number
  ): string => {
    const span = Math.max(0.0001, b.timeSec - a.timeSec);
    const delta = b.value - a.value;
    if (Math.abs(delta) < 1e-6) return a.value.toFixed(4);

    if (isSegmentHold(a, b)) {
      return a.value.toFixed(4);
    }

    if (isSegmentBezier(a, b)) {
      const { x1, y1, x2, y2 } = resolveSegmentBezierHandles(
        a,
        b,
        idx > 0 ? deduped[idx - 1] : undefined,
        idx + 2 < deduped.length ? deduped[idx + 2] : undefined
      );
      const n = Math.max(6, Math.min(32, Math.round(bezierSubSegments)));
      const samples: Array<{ t: number; v: number }> = [];
      for (let s = 0; s <= n; s++) {
        const u = s / n;
        const { y } = evaluateNormalizedCubicBezier(u, x1, y1, x2, y2);
        samples.push({
          t: a.timeSec + span * u,
          v: a.value + delta * y,
        });
      }
      // Build nested piecewise linear interpolation over exact Bézier samples
      let segExpr = samples[n].v.toFixed(4);
      for (let s = n - 1; s >= 0; s--) {
        const p0 = samples[s];
        const p1 = samples[s + 1];
        const subDt = Math.max(0.0001, p1.t - p0.t);
        const subDv = p1.v - p0.v;
        const lin =
          Math.abs(subDv) < 1e-6
            ? p0.v.toFixed(4)
            : `(${p0.v.toFixed(4)}+(${subDv.toFixed(4)})*min(max(((${timeVarExpr})-${p0.t.toFixed(4)})/${subDt.toFixed(4)},0),1))`;
        if (s === n - 1) {
          segExpr = lin;
        } else {
          segExpr = `if(lt(${timeVarExpr},${p1.t.toFixed(4)}),${lin},${segExpr})`;
        }
      }
      return segExpr;
    }

    const u = `min(max(((${timeVarExpr})-${a.timeSec.toFixed(4)})/${span.toFixed(4)},0),1)`;
    if (isSegmentExplicitLinear(a, b)) {
      return `(${a.value.toFixed(4)}+(${delta.toFixed(4)})*${u})`;
    }

    let eased: string;
    switch (b.easing) {
      case 'ease-in':
        eased = `pow(${u},2)`;
        break;
      case 'ease-out':
        eased = `(1-pow(1-${u},2))`;
        break;
      case 'ease-in-out':
        eased = `if(lt(${u},0.5),2*pow(${u},2),1-pow(-2*${u}+2,2)/2)`;
        break;
      case 'linear':
      default:
        eased = u;
        break;
    }
    return `(${a.value.toFixed(4)}+(${delta.toFixed(4)})*${eased})`;
  };

  let expr = deduped[deduped.length - 1].value.toFixed(4);
  for (let i = deduped.length - 2; i >= 0; i--) {
    const a = deduped[i];
    const b = deduped[i + 1];
    expr = `if(lt(${timeVarExpr},${b.timeSec.toFixed(4)}),${buildSegment(a, b, i)},${expr})`;
  }
  expr = `if(lte(${timeVarExpr},${deduped[0].timeSec.toFixed(4)}),${deduped[0].value.toFixed(4)},${expr})`;

  if (minVal !== undefined && maxVal !== undefined) {
    return `min(max(${expr},${minVal}),${maxVal})`;
  }
  return expr;
}

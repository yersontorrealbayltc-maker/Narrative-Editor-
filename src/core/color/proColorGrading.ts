import { clamp } from '../editing/evaluation';
import type {
  ColorCurvePoint,
  ColorSpaceId,
  HslQualifierConfig,
  PowerWindowConfig,
  ProColorGradingConfig,
} from '../types';
import type { RasterFrame } from '../operators/types';
import {
  sampleCubeLutTrilinear,
  serializeCubeLut,
  type CubeLut3D,
} from './cubeLut';

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const denom = edge1 - edge0;
  if (Math.abs(denom) < 1e-6) return x >= edge1 ? 1 : 0;
  const t = clamp01((x - edge0) / denom);
  return t * t * (3 - 2 * t);
}

// ============================================================================
// 1. Formal Color Space Transforms (Rec.709, sRGB, Rec.2020, ACEScct)
// ============================================================================

function srgbToLinear(c: number): number {
  const x = clamp01(c);
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

function linearToSrgb(c: number): number {
  const x = Math.max(0, c);
  return x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
}

function rec709ToLinear(c: number): number {
  // Reference display EOTF (BT.1886 / Gamma 2.4 standard for Rec.709 mastering)
  return Math.pow(clamp01(c), 2.4);
}

function linearToRec709(c: number): number {
  return Math.pow(Math.max(0, c), 1 / 2.4);
}

function rec2020ToLinear(c: number): number {
  const x = clamp01(c);
  const alpha = 1.09929682680944;
  const beta = 0.018053968510807;
  return x < beta * 4.5 ? x / 4.5 : Math.pow((x + alpha - 1) / alpha, 1 / 0.45);
}

function linearToRec2020(c: number): number {
  const x = Math.max(0, c);
  const alpha = 1.09929682680944;
  const beta = 0.018053968510807;
  return x < beta ? x * 4.5 : alpha * Math.pow(x, 0.45) - (alpha - 1);
}

function acesCctToLinear(c: number): number {
  const x = clamp01(c);
  const cut = 0.155251141552511;
  if (x <= cut) {
    return Math.max(0, (x - 0.0729055341958355) / 10.5402377416545);
  }
  return Math.pow(2, x * 17.52 - 9.72);
}

function linearToAcesCct(c: number): number {
  const x = Math.max(0, c);
  const cut = 0.0078125;
  if (x <= cut) {
    return 10.5402377416545 * x + 0.0729055341958355;
  }
  return (Math.log2(x) + 9.72) / 17.52;
}

// 3x3 linear RGB gamut conversion matrices (D65 chromaticity)
// Rec.2020 -> Rec.709 (ITU-R BT.2087)
const M_2020_TO_709 = [
  1.660491, -0.587641, -0.07285,
  -0.12455, 1.1329, -0.008349,
  -0.018151, -0.100579, 1.11873,
];
// Rec.709 -> Rec.2020
const M_709_TO_2020 = [
  0.627404, 0.329283, 0.043313,
  0.069097, 0.91954, 0.011362,
  0.016391, 0.088013, 0.895595,
];
// ACEScg (AP1 D60 adapted to D65) -> Rec.709
const M_AP1_TO_709 = [
  1.705051, -0.621792, -0.083259,
  -0.130256, 1.140805, -0.010548,
  -0.024003, -0.128969, 1.152972,
];
// Rec.709 -> ACEScg (AP1)
const M_709_TO_AP1 = [
  0.613097, 0.339523, 0.047379,
  0.070194, 0.916354, 0.013452,
  0.020616, 0.10957, 0.869815,
];

function mat3Mul(m: number[], r: number, g: number, b: number): [number, number, number] {
  return [
    m[0] * r + m[1] * g + m[2] * b,
    m[3] * r + m[4] * g + m[5] * b,
    m[6] * r + m[7] * g + m[8] * b,
  ];
}

function softRollOffChannel(v: number): number {
  if (v <= 0) return 0;
  if (v <= 0.82) return v;
  // Smooth shoulder compression mapping [0.82..+inf) -> [0.82..1.0)
  const excess = v - 0.82;
  return 0.82 + 0.18 * (excess / (excess + 0.18));
}

export function transformColorSpaceToWorkingRec709(
  r: number,
  g: number,
  b: number,
  inputSpace: ColorSpaceId,
  toneMapMode: 'clip' | 'soft_rolloff'
): [number, number, number] {
  if (inputSpace === 'rec709') return [clamp01(r), clamp01(g), clamp01(b)];

  let lr: number;
  let lg: number;
  let lb: number;

  if (inputSpace === 'srgb') {
    lr = srgbToLinear(r);
    lg = srgbToLinear(g);
    lb = srgbToLinear(b);
  } else if (inputSpace === 'rec2020') {
    const [r2, g2, b2] = [rec2020ToLinear(r), rec2020ToLinear(g), rec2020ToLinear(b)];
    [lr, lg, lb] = mat3Mul(M_2020_TO_709, r2, g2, b2);
  } else {
    // aces_cct
    const [ra, ga, ba] = [acesCctToLinear(r), acesCctToLinear(g), acesCctToLinear(b)];
    [lr, lg, lb] = mat3Mul(M_AP1_TO_709, ra, ga, ba);
  }

  if (toneMapMode === 'soft_rolloff') {
    lr = softRollOffChannel(lr);
    lg = softRollOffChannel(lg);
    lb = softRollOffChannel(lb);
  }

  return [
    clamp01(linearToRec709(lr)),
    clamp01(linearToRec709(lg)),
    clamp01(linearToRec709(lb)),
  ];
}

export function transformWorkingRec709ToOutputSpace(
  r: number,
  g: number,
  b: number,
  outputSpace: ColorSpaceId,
  toneMapMode: 'clip' | 'soft_rolloff'
): [number, number, number] {
  if (outputSpace === 'rec709') {
    if (toneMapMode === 'soft_rolloff') {
      return [
        clamp01(softRollOffChannel(r)),
        clamp01(softRollOffChannel(g)),
        clamp01(softRollOffChannel(b)),
      ];
    }
    return [clamp01(r), clamp01(g), clamp01(b)];
  }

  const lr = rec709ToLinear(r);
  const lg = rec709ToLinear(g);
  const lb = rec709ToLinear(b);

  if (outputSpace === 'srgb') {
    return [
      clamp01(linearToSrgb(lr)),
      clamp01(linearToSrgb(lg)),
      clamp01(linearToSrgb(lb)),
    ];
  }
  if (outputSpace === 'rec2020') {
    const [r2, g2, b2] = mat3Mul(M_709_TO_2020, lr, lg, lb);
    return [
      clamp01(linearToRec2020(r2)),
      clamp01(linearToRec2020(g2)),
      clamp01(linearToRec2020(b2)),
    ];
  }
  // aces_cct
  const [ra, ga, ba] = mat3Mul(M_709_TO_AP1, lr, lg, lb);
  return [
    clamp01(linearToAcesCct(ra)),
    clamp01(linearToAcesCct(ga)),
    clamp01(linearToAcesCct(ba)),
  ];
}

// ============================================================================
// 2. Monotone Cubic Spline Curves (Fritsch-Carlson, zero overshoot)
// ============================================================================

interface CompiledSpline {
  xs: number[];
  ys: number[];
  ms: number[];
}

function compileMonotoneCurve(rawPoints: ColorCurvePoint[]): CompiledSpline {
  const sorted = [...rawPoints]
    .map((p) => ({ x: clamp01(p.x), y: clamp01(p.y) }))
    .sort((a, b) => a.x - b.x);

  const dedup: ColorCurvePoint[] = [];
  for (const pt of sorted) {
    const prev = dedup[dedup.length - 1];
    if (prev && Math.abs(pt.x - prev.x) < 1e-4) {
      dedup[dedup.length - 1] = pt;
    } else {
      dedup.push(pt);
    }
  }
  if (dedup.length < 2) {
    return { xs: [0, 1], ys: [0, 1], ms: [1, 1] };
  }

  const n = dedup.length;
  const xs = dedup.map((p) => p.x);
  const ys = dedup.map((p) => p.y);
  const ds: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    ds.push((ys[i + 1] - ys[i]) / Math.max(1e-5, xs[i + 1] - xs[i]));
  }
  const ms = new Array<number>(n).fill(0);
  ms[0] = ds[0];
  ms[n - 1] = ds[n - 2];
  for (let i = 1; i < n - 1; i++) {
    if (ds[i - 1] * ds[i] <= 0) {
      ms[i] = 0;
    } else {
      ms[i] = 0.5 * (ds[i - 1] + ds[i]);
    }
  }
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(ds[i]) < 1e-6) {
      ms[i] = 0;
      ms[i + 1] = 0;
    } else {
      const a = ms[i] / ds[i];
      const b = ms[i + 1] / ds[i];
      const hypot = Math.hypot(a, b);
      if (hypot > 3) {
        const t = 3 / hypot;
        ms[i] = t * a * ds[i];
        ms[i + 1] = t * b * ds[i];
      }
    }
  }
  return { xs, ys, ms };
}

export function evaluateCurveSpline(spline: CompiledSpline, x: number): number {
  const cx = clamp01(x);
  const { xs, ys, ms } = spline;
  const n = xs.length;
  if (cx <= xs[0]) return ys[0];
  if (cx >= xs[n - 1]) return ys[n - 1];

  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= cx) lo = mid;
    else hi = mid;
  }
  const h = Math.max(1e-6, xs[hi] - xs[lo]);
  const t = (cx - xs[lo]) / h;
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;
  return clamp01(h00 * ys[lo] + h10 * h * ms[lo] + h01 * ys[hi] + h11 * h * ms[hi]);
}

export function evaluateMonotoneCurve(points: ColorCurvePoint[], x: number): number {
  return evaluateCurveSpline(compileMonotoneCurve(points), x);
}

function isIdentityCurve(points: ColorCurvePoint[]): boolean {
  return points.every((p) => Math.abs(p.y - p.x) < 0.004);
}

function isNeutralCenterCurve(points: ColorCurvePoint[]): boolean {
  return points.every((p) => Math.abs(p.y - 0.5) < 0.004);
}

// ============================================================================
// 3. RGB <-> HSL Helpers + Secondary Qualifier Matte
// ============================================================================

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = 0.5 * (max + min);
  const d = max - min;
  if (d < 1e-6) return [0, 0, l];
  const s = l > 0.5 ? d / (2 - max - min) : d / Math.max(1e-6, max + min);
  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  else if (max === g) h = ((b - r) / d + 2) / 6;
  else h = ((r - g) / d + 4) / 6;
  return [h * 360, clamp01(s), clamp01(l)];
}

export function hslToRgb(hDeg: number, s: number, l: number): [number, number, number] {
  const h = (((hDeg % 360) + 360) % 360) / 360;
  const cs = clamp01(s);
  const cl = clamp01(l);
  if (cs < 1e-6) return [cl, cl, cl];
  const q = cl < 0.5 ? cl * (1 + cs) : cl + cs - cl * cs;
  const p = 2 * cl - q;
  const hue2rgb = (tIn: number) => {
    let t = tIn;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [clamp01(hue2rgb(h + 1 / 3)), clamp01(hue2rgb(h)), clamp01(hue2rgb(h - 1 / 3))];
}

/**
 * Evaluates soft HSL qualifier matte alpha in [0..1] for an RGB pixel in [0..1].
 */
export function evaluateHslQualifierMatte(
  r: number,
  g: number,
  b: number,
  q: HslQualifierConfig
): number {
  const [h, s, l] = rgbToHsl(r, g, b);
  const soft = clamp(q.softness, 0.01, 0.5);

  // Circular angular distance in degrees [0..180]
  const rawDiff = Math.abs((((h - q.hueCenter) % 360) + 540) % 360 - 180);
  const hueSoftDeg = Math.max(2, soft * 60);
  const hueAlpha = 1 - smoothstep(q.hueWidth, q.hueWidth + hueSoftDeg, rawDiff);

  const satLow = smoothstep(q.satMin - soft, q.satMin + soft * 0.25, s);
  const satHigh = 1 - smoothstep(q.satMax - soft * 0.25, q.satMax + soft, s);
  const satAlpha = clamp01(satLow * satHigh);

  const lumLow = smoothstep(q.lumMin - soft, q.lumMin + soft * 0.25, l);
  const lumHigh = 1 - smoothstep(q.lumMax - soft * 0.25, q.lumMax + soft, l);
  const lumAlpha = clamp01(lumLow * lumHigh);

  const alpha = clamp01(hueAlpha * satAlpha * lumAlpha);
  return q.invert ? 1 - alpha : alpha;
}

// ============================================================================
// 4. Power Window Spatial Matte (Ellipse / Rectangle, Rotation, Feather, Invert)
// ============================================================================

export function evaluatePowerWindowAlpha(
  nx: number,
  ny: number,
  pw: PowerWindowConfig
): number {
  const cx = pw.x;
  const cy = pw.y;
  const rx = Math.max(0.025, pw.width * 0.5);
  const ry = Math.max(0.025, pw.height * 0.5);
  const rad = (-pw.rotationDeg * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);

  const dx = nx - cx;
  const dy = ny - cy;
  const lx = (dx * cosA - dy * sinA) / rx;
  const ly = (dx * sinA + dy * cosA) / ry;

  const dist =
    pw.shape === 'rectangle'
      ? Math.max(Math.abs(lx), Math.abs(ly))
      : Math.hypot(lx, ly);

  const feather = clamp(pw.feather, 0, 0.5) * 2;
  let inside: number;
  if (feather < 0.002) {
    inside = dist <= 1 ? 1 : 0;
  } else {
    inside = 1 - smoothstep(Math.max(0, 1 - feather * 0.5), 1 + feather * 0.5, dist);
  }
  return pw.invert ? 1 - inside : inside;
}

export function rasterizePowerWindowAlpha(
  width: number,
  height: number,
  pw: PowerWindowConfig
): Uint8ClampedArray {
  const w = Math.max(2, Math.round(width));
  const h = Math.max(2, Math.round(height));
  const alpha = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) {
    const ny = (y + 0.5) / h;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const nx = (x + 0.5) / w;
      alpha[row + x] = Math.round(clamp01(evaluatePowerWindowAlpha(nx, ny, pw)) * 255);
    }
  }
  return alpha;
}

// ============================================================================
// 5. Full Canonical Pro Color Grading Pixel Evaluator & 3D LUT Baking
// ============================================================================

export function hasActiveProColorGrading(pro?: ProColorGradingConfig): boolean {
  if (!pro || !pro.enabled) return false;
  const wheelActive = (v: { r: number; g: number; b: number; master: number }) =>
    Math.abs(v.r) >= 0.003 ||
    Math.abs(v.g) >= 0.003 ||
    Math.abs(v.b) >= 0.003 ||
    Math.abs(v.master) >= 0.003;

  const hasWheels =
    wheelActive(pro.wheels.lift) ||
    wheelActive(pro.wheels.gamma) ||
    wheelActive(pro.wheels.gain) ||
    wheelActive(pro.wheels.offset);

  const zoneActive = (z: { r: number; g: number; b: number; exposure: number }) =>
    Math.abs(z.r) >= 0.003 ||
    Math.abs(z.g) >= 0.003 ||
    Math.abs(z.b) >= 0.003 ||
    Math.abs(z.exposure) >= 0.005;

  const hasHdr =
    pro.hdrZones.enabled &&
    (zoneActive(pro.hdrZones.shadows) ||
      zoneActive(pro.hdrZones.midtones) ||
      zoneActive(pro.hdrZones.highlights));

  const hasCurves =
    pro.curves.enabled &&
    (!isIdentityCurve(pro.curves.master) ||
      !isIdentityCurve(pro.curves.red) ||
      !isIdentityCurve(pro.curves.green) ||
      !isIdentityCurve(pro.curves.blue) ||
      !isNeutralCenterCurve(pro.curves.hueVsHue) ||
      !isNeutralCenterCurve(pro.curves.hueVsSat) ||
      !isNeutralCenterCurve(pro.curves.hueVsLum) ||
      !isNeutralCenterCurve(pro.curves.lumVsSat));

  const m = pro.rgbMixer;
  const hasMixer =
    m.enabled &&
    (Math.abs(m.rr - 1) >= 0.003 ||
      Math.abs(m.rg) >= 0.003 ||
      Math.abs(m.rb) >= 0.003 ||
      Math.abs(m.gr) >= 0.003 ||
      Math.abs(m.gg - 1) >= 0.003 ||
      Math.abs(m.gb) >= 0.003 ||
      Math.abs(m.br) >= 0.003 ||
      Math.abs(m.bg) >= 0.003 ||
      Math.abs(m.bb - 1) >= 0.003);

  const q = pro.qualifier;
  const hasQualifier =
    q.enabled &&
    (Boolean(q.showMask) ||
      Math.abs(q.hueShiftDeg) >= 0.2 ||
      Math.abs(q.saturation - 1) >= 0.005 ||
      Math.abs(q.brightness) >= 0.003 ||
      Math.abs(q.tintR) >= 0.003 ||
      Math.abs(q.tintG) >= 0.003 ||
      Math.abs(q.tintB) >= 0.003);

  const hasCst =
    pro.colorSpace.enabled &&
    (pro.colorSpace.inputSpace !== pro.colorSpace.outputSpace ||
      pro.colorSpace.toneMapMode === 'soft_rolloff');

  return hasWheels || hasHdr || hasCurves || hasMixer || hasQualifier || hasCst;
}

interface PreparedProColorPipeline {
  pro: ProColorGradingConfig;
  cMaster?: CompiledSpline;
  cRed?: CompiledSpline;
  cGreen?: CompiledSpline;
  cBlue?: CompiledSpline;
  cHueVsHue?: CompiledSpline;
  cHueVsSat?: CompiledSpline;
  cHueVsLum?: CompiledSpline;
  cLumVsSat?: CompiledSpline;
}

function preparePipeline(pro: ProColorGradingConfig): PreparedProColorPipeline {
  const prep: PreparedProColorPipeline = { pro };
  if (pro.curves.enabled) {
    if (!isIdentityCurve(pro.curves.master)) prep.cMaster = compileMonotoneCurve(pro.curves.master);
    if (!isIdentityCurve(pro.curves.red)) prep.cRed = compileMonotoneCurve(pro.curves.red);
    if (!isIdentityCurve(pro.curves.green)) prep.cGreen = compileMonotoneCurve(pro.curves.green);
    if (!isIdentityCurve(pro.curves.blue)) prep.cBlue = compileMonotoneCurve(pro.curves.blue);
    if (!isNeutralCenterCurve(pro.curves.hueVsHue)) {
      prep.cHueVsHue = compileMonotoneCurve(pro.curves.hueVsHue);
    }
    if (!isNeutralCenterCurve(pro.curves.hueVsSat)) {
      prep.cHueVsSat = compileMonotoneCurve(pro.curves.hueVsSat);
    }
    if (!isNeutralCenterCurve(pro.curves.hueVsLum)) {
      prep.cHueVsLum = compileMonotoneCurve(pro.curves.hueVsLum);
    }
    if (!isNeutralCenterCurve(pro.curves.lumVsSat)) {
      prep.cLumVsSat = compileMonotoneCurve(pro.curves.lumVsSat);
    }
  }
  return prep;
}

function evaluatePreparedPixel(
  rIn: number,
  gIn: number,
  bIn: number,
  prep: PreparedProColorPipeline
): [number, number, number] {
  const { pro } = prep;
  let r = clamp01(rIn);
  let g = clamp01(gIn);
  let b = clamp01(bIn);

  // Stage 1: Formal Input Color Space Transform -> Rec.709 Working Space
  if (pro.colorSpace.enabled && pro.colorSpace.inputSpace !== 'rec709') {
    [r, g, b] = transformColorSpaceToWorkingRec709(
      r,
      g,
      b,
      pro.colorSpace.inputSpace,
      pro.colorSpace.toneMapMode
    );
  }

  // Stage 2: Primary 4-Way Wheels (Lift / Gamma / Gain / Offset)
  const { lift, gamma, gain, offset } = pro.wheels;
  const applyPrimary = (val: number, lC: number, gC: number, gnC: number, offC: number) => {
    const gainMult = Math.max(0.1, 1 + gnC * 0.85 + gain.master * 0.85);
    const liftAdd = lC * 0.35 + lift.master * 0.35;
    const offsetAdd = offC * 0.45 + offset.master * 0.45;
    let out = val * gainMult + liftAdd * (1 - val) + offsetAdd;
    out = clamp01(out);
    const gammaExp = clamp(1 / Math.max(0.25, 1 + gC * 0.8 + gamma.master * 0.8), 0.3, 3.0);
    if (Math.abs(gammaExp - 1) > 1e-4) {
      out = Math.pow(out, gammaExp);
    }
    return clamp01(out);
  };
  r = applyPrimary(r, lift.r, gamma.r, gain.r, offset.r);
  g = applyPrimary(g, lift.g, gamma.g, gain.g, offset.g);
  b = applyPrimary(b, lift.b, gamma.b, gain.b, offset.b);

  // Stage 3: HDR Zone Wheels (Shadows / Midtones / Highlights with smoothstep masks)
  if (pro.hdrZones.enabled) {
    const hz = pro.hdrZones;
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const sp = clamp(hz.shadowPivot, 0.05, 0.5);
    const hp = clamp(Math.max(sp + 0.15, hz.highlightPivot), 0.5, 0.95);
    const wShadow = 1 - smoothstep(sp * 0.4, sp * 1.5, luma);
    const wHigh = smoothstep(hp * 0.75, Math.min(1, hp * 1.15), luma);
    const wMid = clamp01(1 - wShadow - wHigh);

    const expMult =
      Math.pow(2, hz.shadows.exposure * 0.6 * wShadow) *
      Math.pow(2, hz.midtones.exposure * 0.6 * wMid) *
      Math.pow(2, hz.highlights.exposure * 0.6 * wHigh);

    const dr = (hz.shadows.r * wShadow + hz.midtones.r * wMid + hz.highlights.r * wHigh) * 0.28;
    const dg = (hz.shadows.g * wShadow + hz.midtones.g * wMid + hz.highlights.g * wHigh) * 0.28;
    const db = (hz.shadows.b * wShadow + hz.midtones.b * wMid + hz.highlights.b * wHigh) * 0.28;

    r = clamp01(r * expMult + dr);
    g = clamp01(g * expMult + dg);
    b = clamp01(b * expMult + db);
  }

  // Stage 4: RGB & Master Luma Curves (Monotone Cubic)
  if (prep.cMaster) {
    r = evaluateCurveSpline(prep.cMaster, r);
    g = evaluateCurveSpline(prep.cMaster, g);
    b = evaluateCurveSpline(prep.cMaster, b);
  }
  if (prep.cRed) r = evaluateCurveSpline(prep.cRed, r);
  if (prep.cGreen) g = evaluateCurveSpline(prep.cGreen, g);
  if (prep.cBlue) b = evaluateCurveSpline(prep.cBlue, b);

  // Stage 5: RGB Mixer (3x3 Matrix with optional Rec.709 luminance preservation)
  if (pro.rgbMixer.enabled) {
    const m = pro.rgbMixer;
    const origLuma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    let nr = clamp01(m.rr * r + m.rg * g + m.rb * b);
    let ng = clamp01(m.gr * r + m.gg * g + m.gb * b);
    let nb = clamp01(m.br * r + m.bg * g + m.bb * b);
    if (m.preserveLuminance) {
      const newLuma = 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
      if (newLuma > 1e-4) {
        const scale = clamp(origLuma / newLuma, 0.25, 3.0);
        nr = clamp01(nr * scale);
        ng = clamp01(ng * scale);
        nb = clamp01(nb * scale);
      }
    }
    r = nr;
    g = ng;
    b = nb;
  }

  // Stage 6: Hue/Sat/Lum Curves
  if (prep.cHueVsHue || prep.cHueVsSat || prep.cHueVsLum || prep.cLumVsSat) {
    let [h, s, l] = rgbToHsl(r, g, b);
    const hNorm = clamp01(h / 360);
    if (prep.cHueVsHue) {
      const deltaDeg = (evaluateCurveSpline(prep.cHueVsHue, hNorm) - 0.5) * 120;
      h = (h + deltaDeg + 360) % 360;
    }
    if (prep.cHueVsSat) {
      const satMult = evaluateCurveSpline(prep.cHueVsSat, hNorm) * 2;
      s = clamp01(s * satMult);
    }
    if (prep.cHueVsLum) {
      const lumShift = (evaluateCurveSpline(prep.cHueVsLum, hNorm) - 0.5) * 0.7;
      l = clamp01(l + lumShift);
    }
    if (prep.cLumVsSat) {
      const lumaRec = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const satMult = evaluateCurveSpline(prep.cLumVsSat, lumaRec) * 2;
      s = clamp01(s * satMult);
    }
    [r, g, b] = hslToRgb(h, s, l);
  }

  // Stage 7: Secondary HSL Qualifier Grade
  if (pro.qualifier.enabled) {
    const q = pro.qualifier;
    const matte = evaluateHslQualifierMatte(r, g, b, q);
    if (matte > 0.001) {
      const [h, s, l] = rgbToHsl(r, g, b);
      const [qr0, qg0, qb0] = hslToRgb(
        h + q.hueShiftDeg,
        clamp01(s * q.saturation),
        clamp01(l + q.brightness)
      );
      const qr = clamp01(qr0 + q.tintR * 0.5);
      const qg = clamp01(qg0 + q.tintG * 0.5);
      const qb = clamp01(qb0 + q.tintB * 0.5);
      r = r + (qr - r) * matte;
      g = g + (qg - g) * matte;
      b = b + (qb - b) * matte;
    }
  }

  // Stage 8: Formal Output Color Space Transform
  if (pro.colorSpace.enabled) {
    [r, g, b] = transformWorkingRec709ToOutputSpace(
      r,
      g,
      b,
      pro.colorSpace.outputSpace,
      pro.colorSpace.toneMapMode
    );
  }

  return [clamp01(r), clamp01(g), clamp01(b)];
}

export function evaluateProColorPixel(
  r: number,
  g: number,
  b: number,
  pro: ProColorGradingConfig
): [number, number, number] {
  return evaluatePreparedPixel(r, g, b, preparePipeline(pro));
}

/**
 * Deterministic signature for LUT baking & FFmpeg cache lookup (excludes preview-only showMask).
 */
export function computeProColorGradingSignature(pro: ProColorGradingConfig): string {
  const canonical = {
    ...pro,
    qualifier: { ...pro.qualifier, showMask: false },
    powerWindow: undefined, // spatial mask is applied outside the 3D color LUT
  };
  const json = JSON.stringify(canonical);
  let hash = 2166136261;
  for (let i = 0; i < json.length; i++) {
    hash ^= json.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Bakes any ProColorGradingConfig into a standard Adobe .cube 3D LUT (default 33x33x33)
 * shared identically by Preview Canvas and FFmpeg `lut3d=interp=trilinear`.
 */
export function bakeProColorGradingToCubeLut(
  pro: ProColorGradingConfig,
  size = 33,
  title = 'Narrative Pro Grade'
): CubeLut3D {
  const safeSize = Math.max(9, Math.min(65, Math.round(size)));
  const prep = preparePipeline(pro);
  const data = new Float32Array(safeSize * safeSize * safeSize * 3);
  let ptr = 0;
  for (let bi = 0; bi < safeSize; bi++) {
    const bn = bi / (safeSize - 1);
    for (let gi = 0; gi < safeSize; gi++) {
      const gn = gi / (safeSize - 1);
      for (let ri = 0; ri < safeSize; ri++) {
        const rn = ri / (safeSize - 1);
        const [or, og, ob] = evaluatePreparedPixel(rn, gn, bn, prep);
        data[ptr++] = or;
        data[ptr++] = og;
        data[ptr++] = ob;
      }
    }
  }
  return {
    title,
    size: safeSize,
    domainMin: [0, 0, 0],
    domainMax: [1, 1, 1],
    data,
  };
}

export function bakeProColorGradingToCubeText(
  pro: ProColorGradingConfig,
  size = 33,
  title = 'Narrative Pro Grade'
): string {
  return serializeCubeLut(bakeProColorGradingToCubeLut(pro, size, title));
}

// Bounded LRU cache (max 8 baked 33^3 LUTs = ~3.4 MB total RAM)
const MAX_CACHED_PRO_LUTS = 8;
const bakedProLutCache = new Map<string, CubeLut3D>();

export function getCachedProColorCubeLut(
  pro: ProColorGradingConfig,
  size = 33
): CubeLut3D {
  const key = `${size}:${computeProColorGradingSignature(pro)}`;
  const existing = bakedProLutCache.get(key);
  if (existing) {
    bakedProLutCache.delete(key);
    bakedProLutCache.set(key, existing);
    return existing;
  }
  const baked = bakeProColorGradingToCubeLut(pro, size);
  bakedProLutCache.set(key, baked);
  if (bakedProLutCache.size > MAX_CACHED_PRO_LUTS) {
    const oldestKey = bakedProLutCache.keys().next().value;
    if (oldestKey) bakedProLutCache.delete(oldestKey);
  }
  return baked;
}

/**
 * Applies the full Phase B5 Pro Color Grading pipeline (baked 33x33x33 3D LUT +
 * optional rotated Power Window matte + optional Qualifier mask preview) to a RasterFrame.
 */
export function applyProColorGradingToRasterFrame(
  src: RasterFrame,
  dst: RasterFrame,
  pro: ProColorGradingConfig,
  options?: { allowShowQualifierMask?: boolean; lutSize?: number }
): void {
  const w = src.width;
  const h = src.height;
  const sData = src.data;
  const dData = dst.data;

  if (!hasActiveProColorGrading(pro)) {
    if (sData !== dData) dData.set(sData);
    return;
  }

  // Preview-only Qualifier highlight matte visualization (grayscales non-selected pixels)
  if (options?.allowShowQualifierMask && pro.qualifier.enabled && pro.qualifier.showMask) {
    const q = pro.qualifier;
    for (let i = 0; i < sData.length; i += 4) {
      const r = sData[i] / 255;
      const g = sData[i + 1] / 255;
      const b = sData[i + 2] / 255;
      const matte = evaluateHslQualifierMatte(r, g, b, q);
      const gray = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const dim = gray * 0.25;
      dData[i] = Math.round(clamp01(dim + (r - dim) * matte) * 255);
      dData[i + 1] = Math.round(clamp01(dim + (g - dim) * matte) * 255);
      dData[i + 2] = Math.round(clamp01(dim + (b - dim) * matte) * 255);
      dData[i + 3] = sData[i + 3];
    }
    return;
  }

  const lut = getCachedProColorCubeLut(pro, options?.lutSize ?? 33);
  const usePw = Boolean(pro.powerWindow.enabled);
  const pwAlpha = usePw ? rasterizePowerWindowAlpha(w, h, pro.powerWindow) : null;

  const pixelCount = w * h;
  for (let p = 0; p < pixelCount; p++) {
    const idx = p * 4;
    const r0 = sData[idx] / 255;
    const g0 = sData[idx + 1] / 255;
    const b0 = sData[idx + 2] / 255;

    const mix = pwAlpha ? pwAlpha[p] / 255 : 1;
    if (mix <= 0.002) {
      dData[idx] = sData[idx];
      dData[idx + 1] = sData[idx + 1];
      dData[idx + 2] = sData[idx + 2];
      dData[idx + 3] = sData[idx + 3];
      continue;
    }

    const [gr, gg, gb] = sampleCubeLutTrilinear(lut, r0, g0, b0);
    if (mix >= 0.998) {
      dData[idx] = Math.round(gr * 255);
      dData[idx + 1] = Math.round(gg * 255);
      dData[idx + 2] = Math.round(gb * 255);
    } else {
      dData[idx] = Math.round((r0 + (gr - r0) * mix) * 255);
      dData[idx + 1] = Math.round((g0 + (gg - g0) * mix) * 255);
      dData[idx + 2] = Math.round((b0 + (gb - b0) * mix) * 255);
    }
    dData[idx + 3] = sData[idx + 3];
  }
}

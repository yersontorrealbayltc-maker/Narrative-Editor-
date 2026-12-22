import { clamp } from '../editing/evaluation';
import type { BlendMode2D } from '../types';
import type { FfmpegOperatorContext, RasterFrame } from './types';

export interface BlendModeDescriptor {
  id: BlendMode2D;
  label: string;
  group: 'normal' | 'darken' | 'lighten' | 'contrast' | 'comparative' | 'component';
}

export const BLEND_MODE_OPTIONS: BlendModeDescriptor[] = [
  { id: 'over', label: 'Normal (Over)', group: 'normal' },
  { id: 'multiply', label: 'Multiply', group: 'darken' },
  { id: 'screen', label: 'Screen', group: 'lighten' },
  { id: 'add', label: 'Add (Linear Dodge)', group: 'lighten' },
  { id: 'overlay', label: 'Overlay', group: 'contrast' },
  { id: 'soft_light', label: 'Soft Light', group: 'contrast' },
  { id: 'hard_light', label: 'Hard Light', group: 'contrast' },
  { id: 'difference', label: 'Difference', group: 'comparative' },
  { id: 'color', label: 'Color (Croma)', group: 'component' },
  { id: 'luminosity', label: 'Luminosity (Luma)', group: 'component' },
];

export const ALL_BLEND_MODES: BlendMode2D[] = BLEND_MODE_OPTIONS.map((b) => b.id);

export function isValidBlendMode(mode: unknown): mode is BlendMode2D {
  return typeof mode === 'string' && ALL_BLEND_MODES.includes(mode as BlendMode2D);
}

/**
 * Computes RGB Rec.601 YCbCr forward/inverse transfer for `color` and `luminosity`
 * blend modes so CPU/Canvas preview matches FFmpeg `yuv444p` plane transfer bit-for-bit.
 */
function rgbToYcbcr601(r: number, g: number, b: number): [number, number, number] {
  const y = 0.299 * r + 0.587 * g + 0.114 * b;
  const cb = -0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 0.5 * r - 0.418688 * g - 0.081312 * b;
  return [y, cb, cr];
}

function ycbcr601ToRgb(y: number, cb: number, cr: number): [number, number, number] {
  const r = clamp(y + 1.402 * cr, 0, 1);
  const g = clamp(y - 0.344136 * cb - 0.714136 * cr, 0, 1);
  const b = clamp(y + 1.772 * cb, 0, 1);
  return [r, g, b];
}

function blendScalarChannel(a: number, b: number, mode: BlendMode2D): number {
  switch (mode) {
    case 'screen':
      return 1 - (1 - a) * (1 - b);
    case 'multiply':
      return a * b;
    case 'add':
      return Math.min(1, a + b);
    case 'overlay':
      return a < 0.5 ? 2 * a * b : 1 - 2 * (1 - a) * (1 - b);
    case 'hard_light':
      return b < 0.5 ? 2 * a * b : 1 - 2 * (1 - a) * (1 - b);
    case 'soft_light':
      // Pegtop smooth soft-light formula (identical in CPU preview and FFmpeg blend expression)
      return clamp((1 - 2 * b) * a * a + 2 * b * a, 0, 1);
    case 'difference':
      return Math.abs(a - b);
    case 'over':
    default:
      return b;
  }
}

/**
 * Pure RGB pixel blend for all 10 supported Narrative Editor blend modes.
 * Inputs and outputs are normalized [0..1].
 */
export function blendRgbPixel(
  br: number,
  bg: number,
  bb: number,
  fr: number,
  fg: number,
  fb: number,
  mode: BlendMode2D
): [number, number, number] {
  if (mode === 'color') {
    const [by] = rgbToYcbcr601(br, bg, bb);
    const [, fcb, fcr] = rgbToYcbcr601(fr, fg, fb);
    return ycbcr601ToRgb(by, fcb, fcr);
  }
  if (mode === 'luminosity') {
    const [, bcb, bcr] = rgbToYcbcr601(br, bg, bb);
    const [fy] = rgbToYcbcr601(fr, fg, fb);
    return ycbcr601ToRgb(fy, bcb, bcr);
  }
  return [
    blendScalarChannel(br, fr, mode),
    blendScalarChannel(bg, fg, mode),
    blendScalarChannel(bb, fb, mode),
  ];
}

/**
 * Composites `fg` over `bg` into `dst` using the unified 10-mode blend math.
 * Respects per-pixel alpha in both `bg` and `fg` (e.g., masked adjustment layers) and global `mix`.
 */
export function blendRgbaFrames(
  bg: RasterFrame,
  fg: RasterFrame,
  dst: RasterFrame,
  mode: BlendMode2D = 'over',
  mix = 1
): void {
  const safeMix = clamp(mix, 0, 1);
  if (safeMix <= 0.001) {
    dst.data.set(bg.data);
    return;
  }

  const bgData = bg.data;
  const fgData = fg.data;
  const dData = dst.data;
  const len = Math.min(bgData.length, fgData.length, dData.length);

  for (let i = 0; i < len; i += 4) {
    const fa = (fgData[i + 3] / 255) * safeMix;
    if (fa <= 1e-5) {
      dData[i] = bgData[i];
      dData[i + 1] = bgData[i + 1];
      dData[i + 2] = bgData[i + 2];
      dData[i + 3] = bgData[i + 3];
      continue;
    }

    const br = bgData[i] / 255;
    const bgC = bgData[i + 1] / 255;
    const bb = bgData[i + 2] / 255;
    const ba = bgData[i + 3] / 255;

    const fr = fgData[i] / 255;
    const fgC = fgData[i + 1] / 255;
    const fb = fgData[i + 2] / 255;

    const [blendR, blendG, blendB] = blendRgbPixel(br, bgC, bb, fr, fgC, fb, mode);

    const outA = fa + ba * (1 - fa);
    if (outA <= 1e-5) {
      dData[i] = 0;
      dData[i + 1] = 0;
      dData[i + 2] = 0;
      dData[i + 3] = 0;
    } else {
      const invOutA = 1 / outA;
      const keepB = ba * (1 - fa);
      dData[i] = Math.round(clamp((blendR * fa + br * keepB) * invOutA, 0, 1) * 255);
      dData[i + 1] = Math.round(clamp((blendG * fa + bgC * keepB) * invOutA, 0, 1) * 255);
      dData[i + 2] = Math.round(clamp((blendB * fa + bb * keepB) * invOutA, 0, 1) * 255);
      dData[i + 3] = Math.round(clamp(outA, 0, 1) * 255);
    }
  }
}

/**
 * Returns the FFmpeg `blend` expression (on 0..255 planar RGB values A=bg, B=fg)
 * for separable RGB blend modes, matching `blendScalarChannel` identically.
 */
function rgbBlendExpr(mode: BlendMode2D): string {
  switch (mode) {
    case 'screen':
      return '(255-(255-A)*(255-B)/255)';
    case 'multiply':
      return '(A*B/255)';
    case 'add':
      return 'min(255,A+B)';
    case 'overlay':
      return 'if(lt(A,128),2*A*B/255,255-2*(255-A)*(255-B)/255)';
    case 'hard_light':
      return 'if(lt(B,128),2*A*B/255,255-2*(255-A)*(255-B)/255)';
    case 'soft_light':
      return 'clip((1-2*(B/255))*(A/255)*(A/255)*255+2*(B/255)*A,0,255)';
    case 'difference':
      return 'abs(A-B)';
    case 'over':
    default:
      return 'B';
  }
}

/**
 * Compiles any of the 10 supported BlendMode2D modes into an exact-parity FFmpeg filter chain.
 * Supports both static opacity (`mix`) and time-animated opacity expressions (`mixExpr`).
 */
export function compileBlendFfmpeg(
  ctx: FfmpegOperatorContext,
  bgLabel: string,
  fgLabel: string | undefined,
  mode: BlendMode2D,
  mix: number,
  mixExpr?: string | null
): string {
  const op = clamp(mix, 0, 1);
  if (!fgLabel || (!mixExpr && op <= 0.001)) return bgLabel;
  const en = ctx.enableExpr ? `:enable='${ctx.enableExpr}'` : '';

  if (mode === 'over') {
    const fgAlpha = ctx.nextPad('opfga');
    const out = ctx.nextPad('opovo');
    if (mixExpr) {
      ctx.pushFilter(
        `[${fgLabel}]format=yuva420p,geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='clip(alpha(X,Y)*(${mixExpr}),0,255)'[${fgAlpha}]`
      );
    } else {
      const opFilter = op < 0.999 ? `,colorchannelmixer=aa=${op.toFixed(3)}` : '';
      ctx.pushFilter(`[${fgLabel}]format=yuva420p${opFilter}[${fgAlpha}]`);
    }
    ctx.pushFilter(`[${bgLabel}][${fgAlpha}]overlay=0:0:shortest=1${en}[${out}]`);
    return out;
  }

  // Non-separable luma/chroma blend modes (`color` and `luminosity`) in full-res YUV444P
  if (mode === 'color' || mode === 'luminosity') {
    const bgYuv = ctx.nextPad('opbgy');
    const fgYuv = ctx.nextPad('opfgy');
    const out = ctx.nextPad('opbly');
    const opTerm = mixExpr ? `(${mixExpr})` : op.toFixed(4);
    ctx.pushFilter(`[${bgLabel}]format=yuv444p,setsar=1[${bgYuv}]`);
    ctx.pushFilter(`[${fgLabel}]format=yuv444p,setsar=1[${fgYuv}]`);
    if (mode === 'color') {
      // Preserve base Y (c0), transfer top Cb/Cr (c1, c2) with opacity
      ctx.pushFilter(
        `[${bgYuv}][${fgYuv}]blend=c0_expr='A':c1_expr='A*(1-${opTerm})+B*${opTerm}':c2_expr='A*(1-${opTerm})+B*${opTerm}'${en},format=yuv420p[${out}]`
      );
    } else {
      // Transfer top Y (c0) with opacity, preserve base Cb/Cr (c1, c2)
      ctx.pushFilter(
        `[${bgYuv}][${fgYuv}]blend=c0_expr='A*(1-${opTerm})+B*${opTerm}':c1_expr='A':c2_expr='A'${en},format=yuv420p[${out}]`
      );
    }
    return out;
  }

  // Separable RGB modes in planar RGB (gbrp)
  const bgRgb = ctx.nextPad('opbgr');
  const fgRgb = ctx.nextPad('opfgr');
  const out = ctx.nextPad('opbln');
  ctx.pushFilter(`[${bgLabel}]format=gbrp,setsar=1[${bgRgb}]`);
  ctx.pushFilter(`[${fgLabel}]format=gbrp,setsar=1[${fgRgb}]`);

  // Use explicit expression for soft_light (Pegtop parity) or whenever mixExpr is animated
  if (mixExpr || mode === 'soft_light') {
    const expr = rgbBlendExpr(mode);
    const opTerm = mixExpr ? `(${mixExpr})` : op.toFixed(4);
    ctx.pushFilter(
      `[${bgRgb}][${fgRgb}]blend=all_expr='A*(1-${opTerm})+(${expr})*${opTerm}'${en},format=yuv420p[${out}]`
    );
    return out;
  }

  const nativeModeMap: Partial<Record<BlendMode2D, string>> = {
    screen: 'screen',
    multiply: 'multiply',
    add: 'addition',
    overlay: 'overlay',
    hard_light: 'hardlight',
    difference: 'difference',
  };
  const ffMode = nativeModeMap[mode];
  if (ffMode) {
    ctx.pushFilter(
      `[${bgRgb}][${fgRgb}]blend=all_mode=${ffMode}:all_opacity=${op.toFixed(3)}${en},format=yuv420p[${out}]`
    );
    return out;
  }

  const expr = rgbBlendExpr(mode);
  ctx.pushFilter(
    `[${bgRgb}][${fgRgb}]blend=all_expr='A*(1-${op.toFixed(4)})+(${expr})*${op.toFixed(4)}'${en},format=yuv420p[${out}]`
  );
  return out;
}

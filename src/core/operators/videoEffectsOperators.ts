import { clamp } from '../editing/evaluation';
import {
  buildNodeParamTimeExpr,
  defaultsFromSchema,
  validateParamsBySchema,
} from './schemaUtils';
import type { OperatorDefinition, OperatorParamSchema } from './types';
import {
  applyChromaticAberrationRaster,
  applyDirectionalBlurRaster,
  applyFilmGrainRaster,
  applyInvertRaster,
  applyMirrorRaster,
  applyPixelateRaster,
  applyPosterizeRaster,
  applySepiaRaster,
  applyThresholdRaster,
  type MirrorEffectMode,
} from './videoEffectsMath';

export type PhaseB2OperatorId =
  | 'directional_blur'
  | 'chromatic_aberration'
  | 'pixelate'
  | 'film_grain'
  | 'sepia'
  | 'invert'
  | 'posterize'
  | 'threshold'
  | 'mirror';

const directionalBlurSchema: OperatorParamSchema[] = [
  {
    key: 'radius',
    label: 'Radio direccional (px)',
    kind: 'number',
    defaultValue: 8,
    min: 0,
    max: 24,
    step: 0.5,
    animatable: true,
    exportAnimatable: false,
  },
  {
    key: 'angle',
    label: 'Dirección',
    kind: 'enum',
    defaultValue: 'horizontal',
    options: [
      { value: 'horizontal', label: 'Horizontal (X)' },
      { value: 'vertical', label: 'Vertical (Y)' },
    ],
    animatable: false,
  },
];

const chromaticAberrationSchema: OperatorParamSchema[] = [
  {
    key: 'shiftPx',
    label: 'Separación RGB (px)',
    kind: 'number',
    defaultValue: 6,
    min: 0,
    max: 24,
    step: 1,
    animatable: true,
    exportAnimatable: false,
  },
  {
    key: 'angle',
    label: 'Eje',
    kind: 'enum',
    defaultValue: 'horizontal',
    options: [
      { value: 'horizontal', label: 'Horizontal (X)' },
      { value: 'vertical', label: 'Vertical (Y)' },
    ],
    animatable: false,
  },
  {
    key: 'mix',
    label: 'Mezcla',
    kind: 'number',
    defaultValue: 1,
    min: 0,
    max: 1,
    step: 0.05,
    animatable: true,
    exportAnimatable: true,
  },
];

const pixelateSchema: OperatorParamSchema[] = [
  {
    key: 'blockSize',
    label: 'Tamaño de bloque (px)',
    kind: 'number',
    defaultValue: 12,
    min: 2,
    max: 48,
    step: 1,
    animatable: true,
    exportAnimatable: false,
  },
  {
    key: 'mix',
    label: 'Mezcla',
    kind: 'number',
    defaultValue: 1,
    min: 0,
    max: 1,
    step: 0.05,
    animatable: true,
    exportAnimatable: true,
  },
];

const filmGrainSchema: OperatorParamSchema[] = [
  {
    key: 'amount',
    label: 'Cantidad de grano',
    kind: 'number',
    defaultValue: 0.35,
    min: 0,
    max: 1,
    step: 0.02,
    animatable: true,
    exportAnimatable: true,
  },
  {
    key: 'monochrome',
    label: 'Monocromático',
    kind: 'boolean',
    defaultValue: true,
    animatable: false,
  },
];

const sepiaSchema: OperatorParamSchema[] = [
  {
    key: 'intensity',
    label: 'Intensidad',
    kind: 'number',
    defaultValue: 0.85,
    min: 0,
    max: 1,
    step: 0.02,
    animatable: true,
    exportAnimatable: true,
  },
];

const invertSchema: OperatorParamSchema[] = [
  {
    key: 'intensity',
    label: 'Intensidad',
    kind: 'number',
    defaultValue: 1,
    min: 0,
    max: 1,
    step: 0.02,
    animatable: true,
    exportAnimatable: true,
  },
];

const posterizeSchema: OperatorParamSchema[] = [
  {
    key: 'levels',
    label: 'Niveles de color',
    kind: 'number',
    defaultValue: 5,
    min: 2,
    max: 16,
    step: 1,
    animatable: true,
    exportAnimatable: false,
  },
  {
    key: 'mix',
    label: 'Mezcla',
    kind: 'number',
    defaultValue: 1,
    min: 0,
    max: 1,
    step: 0.05,
    animatable: true,
    exportAnimatable: true,
  },
];

const thresholdSchema: OperatorParamSchema[] = [
  {
    key: 'cutoff',
    label: 'Umbral de luminancia',
    kind: 'number',
    defaultValue: 0.5,
    min: 0,
    max: 1,
    step: 0.02,
    animatable: true,
    exportAnimatable: true,
  },
  {
    key: 'mix',
    label: 'Mezcla',
    kind: 'number',
    defaultValue: 1,
    min: 0,
    max: 1,
    step: 0.05,
    animatable: true,
    exportAnimatable: true,
  },
];

const mirrorSchema: OperatorParamSchema[] = [
  {
    key: 'mode',
    label: 'Modo de simetría',
    kind: 'enum',
    defaultValue: 'flip_h',
    options: [
      { value: 'flip_h', label: 'Volteo horizontal' },
      { value: 'flip_v', label: 'Volteo vertical' },
      { value: 'mirror_left', label: 'Espejo izquierdo → derecho' },
      { value: 'mirror_right', label: 'Espejo derecho → izquierdo' },
      { value: 'mirror_top', label: 'Espejo superior → inferior' },
    ],
    animatable: false,
  },
];

export const VIDEO_EFFECT_LIBRARY_OPERATORS: Record<PhaseB2OperatorId, OperatorDefinition> = {
  directional_blur: {
    id: 'directional_blur',
    version: '1.0.0',
    label: 'Desenfoque Direccional',
    category: 'video',
    accent: 'border-cyan-500/60',
    description:
      'Desenfoque gaussiano unidireccional (horizontal o vertical) para sensación de movimiento en preview y FFmpeg.',
    inputs: [{ name: 'in', label: 'In', dataType: 'image', required: true }],
    outputs: [{ name: 'out', label: 'Out', dataType: 'image' }],
    params: directionalBlurSchema,
    defaultParams: defaultsFromSchema(directionalBlurSchema),
    capabilities: {
      gpu: false,
      tiled: true,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, ownerLabel = 'Desenfoque Direccional') =>
      validateParamsBySchema(directionalBlurSchema, params, ownerLabel),
    applyCpu: (ctx) => {
      const src = ctx.inputs.in;
      if (!src) return;
      const radius = Number(ctx.params.radius ?? 8);
      const angle = ctx.params.angle === 'vertical' ? 'vertical' : 'horizontal';
      applyDirectionalBlurRaster(src, ctx.output, radius, angle);
    },
    compileFfmpeg: (ctx) => {
      const inLabel = ctx.inputs.in ?? ctx.baseTimelineLabel;
      const sigma = clamp(Number(ctx.params.radius ?? 8), 0, 24);
      if (sigma <= 0.15) return inLabel;
      const angle = ctx.params.angle === 'vertical' ? 'vertical' : 'horizontal';
      const en = ctx.enableExpr ? `:enable='${ctx.enableExpr}'` : '';
      const out = ctx.nextPad('opdblr');
      const filter =
        angle === 'horizontal'
          ? `format=gbrp,gblur=sigma=${sigma.toFixed(2)}:sigmaV=0.01:steps=3${en},format=yuv420p`
          : `format=gbrp,gblur=sigma=0.01:sigmaV=${sigma.toFixed(2)}:steps=3${en},format=yuv420p`;
      ctx.pushFilter(`[${inLabel}]${filter}[${out}]`);
      return out;
    },
  },

  chromatic_aberration: {
    id: 'chromatic_aberration',
    version: '1.0.0',
    label: 'Aberración Cromática',
    category: 'vfx',
    accent: 'border-fuchsia-500/60',
    description:
      'Separa los canales rojo y azul en ejes horizontal o vertical con paridad exacta en RGB.',
    inputs: [{ name: 'in', label: 'In', dataType: 'image', required: true }],
    outputs: [{ name: 'out', label: 'Out', dataType: 'image' }],
    params: chromaticAberrationSchema,
    defaultParams: defaultsFromSchema(chromaticAberrationSchema),
    capabilities: {
      gpu: false,
      tiled: true,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, ownerLabel = 'Aberración Cromática') =>
      validateParamsBySchema(chromaticAberrationSchema, params, ownerLabel),
    applyCpu: (ctx) => {
      const src = ctx.inputs.in;
      if (!src) return;
      const shiftPx = Number(ctx.params.shiftPx ?? 6);
      const angle = ctx.params.angle === 'vertical' ? 'vertical' : 'horizontal';
      const mix = Number(ctx.params.mix ?? 1);
      applyChromaticAberrationRaster(src, ctx.output, shiftPx, angle, mix);
    },
    compileFfmpeg: (ctx) => {
      const inLabel = ctx.inputs.in ?? ctx.baseTimelineLabel;
      const s = Math.round(clamp(Number(ctx.params.shiftPx ?? 6), 0, 24));
      const mixKf = buildNodeParamTimeExpr(ctx.paramKeyframes, 'mix', 'T', 0, 1);
      const staticMix = clamp(Number(ctx.params.mix ?? 1), 0, 1);
      if (s <= 0 || (!mixKf && staticMix <= 0.001)) return inLabel;
      const k = mixKf ?? staticMix.toFixed(4);
      const angle = ctx.params.angle === 'vertical' ? 'vertical' : 'horizontal';
      const rSample = angle === 'horizontal' ? `r(clip(X-${s},0,W-1),Y)` : `r(X,clip(Y-${s},0,H-1))`;
      const bSample = angle === 'horizontal' ? `b(clip(X+${s},0,W-1),Y)` : `b(X,clip(Y+${s},0,H-1))`;
      const rExpr = `clip(r(X,Y)*(1-(${k}))+(${rSample})*(${k}),0,255)`;
      const bExpr = `clip(b(X,Y)*(1-(${k}))+(${bSample})*(${k}),0,255)`;
      const en = ctx.enableExpr ? `:enable='${ctx.enableExpr}'` : '';
      const out = ctx.nextPad('opca');
      ctx.pushFilter(
        `[${inLabel}]format=gbrp,geq=r='${rExpr}':g='g(X,Y)':b='${bExpr}'${en},format=yuv420p[${out}]`
      );
      return out;
    },
  },

  pixelate: {
    id: 'pixelate',
    version: '1.0.0',
    label: 'Pixelado / Mosaico',
    category: 'vfx',
    accent: 'border-amber-500/60',
    description:
      'Efecto mosaico/pixelado por bloques de tamaño configurable, útil para estilización o censura.',
    inputs: [{ name: 'in', label: 'In', dataType: 'image', required: true }],
    outputs: [{ name: 'out', label: 'Out', dataType: 'image' }],
    params: pixelateSchema,
    defaultParams: defaultsFromSchema(pixelateSchema),
    capabilities: {
      gpu: false,
      tiled: true,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, ownerLabel = 'Pixelado / Mosaico') =>
      validateParamsBySchema(pixelateSchema, params, ownerLabel),
    applyCpu: (ctx) => {
      const src = ctx.inputs.in;
      if (!src) return;
      const blockSize = Number(ctx.params.blockSize ?? 12);
      const mix = Number(ctx.params.mix ?? 1);
      applyPixelateRaster(src, ctx.output, blockSize, mix);
    },
    compileFfmpeg: (ctx) => {
      const inLabel = ctx.inputs.in ?? ctx.baseTimelineLabel;
      const b = Math.max(2, Math.min(48, Math.round(Number(ctx.params.blockSize ?? 12))));
      const half = Math.floor(b / 2);
      const mixKf = buildNodeParamTimeExpr(ctx.paramKeyframes, 'mix', 'T', 0, 1);
      const staticMix = clamp(Number(ctx.params.mix ?? 1), 0, 1);
      if (!mixKf && staticMix <= 0.001) return inLabel;
      const k = mixKf ?? staticMix.toFixed(4);
      const sx = `min(floor(X/${b})*${b}+${half},W-1)`;
      const sy = `min(floor(Y/${b})*${b}+${half},H-1)`;
      const ch = (c: 'r' | 'g' | 'b') =>
        `clip(${c}(X,Y)*(1-(${k}))+${c}(${sx},${sy})*(${k}),0,255)`;
      const en = ctx.enableExpr ? `:enable='${ctx.enableExpr}'` : '';
      const out = ctx.nextPad('oppix');
      ctx.pushFilter(
        `[${inLabel}]format=gbrp,geq=r='${ch('r')}':g='${ch('g')}':b='${ch('b')}'${en},format=yuv420p[${out}]`
      );
      return out;
    },
  },

  film_grain: {
    id: 'film_grain',
    version: '1.0.0',
    label: 'Grano Fílmico',
    category: 'vfx',
    accent: 'border-stone-400/60',
    description:
      'Textura orgánica de grano cinematográfico monocromático o cromático con paridad determinista.',
    inputs: [{ name: 'in', label: 'In', dataType: 'image', required: true }],
    outputs: [{ name: 'out', label: 'Out', dataType: 'image' }],
    params: filmGrainSchema,
    defaultParams: defaultsFromSchema(filmGrainSchema),
    capabilities: {
      gpu: false,
      tiled: true,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, ownerLabel = 'Grano Fílmico') =>
      validateParamsBySchema(filmGrainSchema, params, ownerLabel),
    applyCpu: (ctx) => {
      const src = ctx.inputs.in;
      if (!src) return;
      const amount = Number(ctx.params.amount ?? 0.35);
      const monochrome = ctx.params.monochrome !== false;
      applyFilmGrainRaster(src, ctx.output, amount, monochrome);
    },
    compileFfmpeg: (ctx) => {
      const inLabel = ctx.inputs.in ?? ctx.baseTimelineLabel;
      const amtKf = buildNodeParamTimeExpr(ctx.paramKeyframes, 'amount', 'T', 0, 1);
      const staticAmt = clamp(Number(ctx.params.amount ?? 0.35), 0, 1);
      if (!amtKf && staticAmt <= 0.001) return inLabel;
      const ampExpr = amtKf ? `((${amtKf})*72)` : (staticAmt * 72).toFixed(4);
      const mono = ctx.params.monochrome !== false;
      const hashExpr = (offset: string) => {
        const s = `sin(X*12.9898+Y*78.233${offset})*43758.5453`;
        return `(((${s})-floor(${s}))*2-1)*${ampExpr}`;
      };
      const nr = hashExpr('');
      const ng = mono ? nr : hashExpr('+19.19');
      const nb = mono ? nr : hashExpr('+47.73');
      const en = ctx.enableExpr ? `:enable='${ctx.enableExpr}'` : '';
      const out = ctx.nextPad('opgrn');
      ctx.pushFilter(
        `[${inLabel}]format=gbrp,geq=r='clip(r(X,Y)+${nr},0,255)':g='clip(g(X,Y)+${ng},0,255)':b='clip(b(X,Y)+${nb},0,255)'${en},format=yuv420p[${out}]`
      );
      return out;
    },
  },

  sepia: {
    id: 'sepia',
    version: '1.0.0',
    label: 'Virado Sepia',
    category: 'color',
    accent: 'border-amber-600/60',
    description: 'Virado cálido clásico sepia con intensidad regulable y animable.',
    inputs: [{ name: 'in', label: 'In', dataType: 'image', required: true }],
    outputs: [{ name: 'out', label: 'Out', dataType: 'image' }],
    params: sepiaSchema,
    defaultParams: defaultsFromSchema(sepiaSchema),
    capabilities: {
      gpu: false,
      tiled: true,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, ownerLabel = 'Virado Sepia') =>
      validateParamsBySchema(sepiaSchema, params, ownerLabel),
    applyCpu: (ctx) => {
      const src = ctx.inputs.in;
      if (!src) return;
      applySepiaRaster(src, ctx.output, Number(ctx.params.intensity ?? 0.85));
    },
    compileFfmpeg: (ctx) => {
      const inLabel = ctx.inputs.in ?? ctx.baseTimelineLabel;
      const kKf = buildNodeParamTimeExpr(ctx.paramKeyframes, 'intensity', 'T', 0, 1);
      const staticK = clamp(Number(ctx.params.intensity ?? 0.85), 0, 1);
      if (!kKf && staticK <= 0.001) return inLabel;
      const k = kKf ?? staticK.toFixed(4);
      const sr = 'min(255,0.393*r(X,Y)+0.769*g(X,Y)+0.189*b(X,Y))';
      const sg = 'min(255,0.349*r(X,Y)+0.686*g(X,Y)+0.168*b(X,Y))';
      const sb = 'min(255,0.272*r(X,Y)+0.534*g(X,Y)+0.131*b(X,Y))';
      const en = ctx.enableExpr ? `:enable='${ctx.enableExpr}'` : '';
      const out = ctx.nextPad('opsep');
      ctx.pushFilter(
        `[${inLabel}]format=gbrp,geq=r='clip(r(X,Y)*(1-(${k}))+(${sr})*(${k}),0,255)':g='clip(g(X,Y)*(1-(${k}))+(${sg})*(${k}),0,255)':b='clip(b(X,Y)*(1-(${k}))+(${sb})*(${k}),0,255)'${en},format=yuv420p[${out}]`
      );
      return out;
    },
  },

  invert: {
    id: 'invert',
    version: '1.0.0',
    label: 'Negativo / Invertir',
    category: 'color',
    accent: 'border-indigo-400/60',
    description: 'Invierte los canales RGB con mezcla progresiva entre original y negativo.',
    inputs: [{ name: 'in', label: 'In', dataType: 'image', required: true }],
    outputs: [{ name: 'out', label: 'Out', dataType: 'image' }],
    params: invertSchema,
    defaultParams: defaultsFromSchema(invertSchema),
    capabilities: {
      gpu: false,
      tiled: true,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, ownerLabel = 'Negativo / Invertir') =>
      validateParamsBySchema(invertSchema, params, ownerLabel),
    applyCpu: (ctx) => {
      const src = ctx.inputs.in;
      if (!src) return;
      applyInvertRaster(src, ctx.output, Number(ctx.params.intensity ?? 1));
    },
    compileFfmpeg: (ctx) => {
      const inLabel = ctx.inputs.in ?? ctx.baseTimelineLabel;
      const kKf = buildNodeParamTimeExpr(ctx.paramKeyframes, 'intensity', 'T', 0, 1);
      const staticK = clamp(Number(ctx.params.intensity ?? 1), 0, 1);
      if (!kKf && staticK <= 0.001) return inLabel;
      const k = kKf ?? staticK.toFixed(4);
      const ch = (c: 'r' | 'g' | 'b') =>
        `clip(${c}(X,Y)*(1-(${k}))+(255-${c}(X,Y))*(${k}),0,255)`;
      const en = ctx.enableExpr ? `:enable='${ctx.enableExpr}'` : '';
      const out = ctx.nextPad('opinv');
      ctx.pushFilter(
        `[${inLabel}]format=gbrp,geq=r='${ch('r')}':g='${ch('g')}':b='${ch('b')}'${en},format=yuv420p[${out}]`
      );
      return out;
    },
  },

  posterize: {
    id: 'posterize',
    version: '1.0.0',
    label: 'Posterización',
    category: 'color',
    accent: 'border-rose-500/60',
    description: 'Reduce la paleta tonal a niveles discretos para estilos gráficos o pop-art.',
    inputs: [{ name: 'in', label: 'In', dataType: 'image', required: true }],
    outputs: [{ name: 'out', label: 'Out', dataType: 'image' }],
    params: posterizeSchema,
    defaultParams: defaultsFromSchema(posterizeSchema),
    capabilities: {
      gpu: false,
      tiled: true,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, ownerLabel = 'Posterización') =>
      validateParamsBySchema(posterizeSchema, params, ownerLabel),
    applyCpu: (ctx) => {
      const src = ctx.inputs.in;
      if (!src) return;
      applyPosterizeRaster(
        src,
        ctx.output,
        Number(ctx.params.levels ?? 5),
        Number(ctx.params.mix ?? 1)
      );
    },
    compileFfmpeg: (ctx) => {
      const inLabel = ctx.inputs.in ?? ctx.baseTimelineLabel;
      const steps = Math.max(1, Math.min(15, Math.round(Number(ctx.params.levels ?? 5)) - 1));
      const scale = (255 / steps).toFixed(6);
      const mixKf = buildNodeParamTimeExpr(ctx.paramKeyframes, 'mix', 'T', 0, 1);
      const staticMix = clamp(Number(ctx.params.mix ?? 1), 0, 1);
      if (!mixKf && staticMix <= 0.001) return inLabel;
      const k = mixKf ?? staticMix.toFixed(4);
      const ch = (c: 'r' | 'g' | 'b') =>
        `clip(${c}(X,Y)*(1-(${k}))+(floor((${c}(X,Y)/255)*${steps}+0.5)*${scale})*(${k}),0,255)`;
      const en = ctx.enableExpr ? `:enable='${ctx.enableExpr}'` : '';
      const out = ctx.nextPad('oppos');
      ctx.pushFilter(
        `[${inLabel}]format=gbrp,geq=r='${ch('r')}':g='${ch('g')}':b='${ch('b')}'${en},format=yuv420p[${out}]`
      );
      return out;
    },
  },

  threshold: {
    id: 'threshold',
    version: '1.0.0',
    label: 'Umbral Alto Contraste',
    category: 'color',
    accent: 'border-slate-300/60',
    description:
      'Convierte el fotograma a alto contraste blanco/negro según un umbral de luminancia.',
    inputs: [{ name: 'in', label: 'In', dataType: 'image', required: true }],
    outputs: [{ name: 'out', label: 'Out', dataType: 'image' }],
    params: thresholdSchema,
    defaultParams: defaultsFromSchema(thresholdSchema),
    capabilities: {
      gpu: false,
      tiled: true,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, ownerLabel = 'Umbral Alto Contraste') =>
      validateParamsBySchema(thresholdSchema, params, ownerLabel),
    applyCpu: (ctx) => {
      const src = ctx.inputs.in;
      if (!src) return;
      applyThresholdRaster(
        src,
        ctx.output,
        Number(ctx.params.cutoff ?? 0.5),
        Number(ctx.params.mix ?? 1)
      );
    },
    compileFfmpeg: (ctx) => {
      const inLabel = ctx.inputs.in ?? ctx.baseTimelineLabel;
      const cutoffKf = buildNodeParamTimeExpr(ctx.paramKeyframes, 'cutoff', 'T', 0, 1);
      const mixKf = buildNodeParamTimeExpr(ctx.paramKeyframes, 'mix', 'T', 0, 1);
      const staticMix = clamp(Number(ctx.params.mix ?? 1), 0, 1);
      if (!mixKf && staticMix <= 0.001) return inLabel;
      const c255 = cutoffKf
        ? `((${cutoffKf})*255)`
        : (clamp(Number(ctx.params.cutoff ?? 0.5), 0, 1) * 255).toFixed(4);
      const k = mixKf ?? staticMix.toFixed(4);
      const luma = '(0.299*r(X,Y)+0.587*g(X,Y)+0.114*b(X,Y))';
      const bw = `if(gte(${luma},${c255}),255,0)`;
      const ch = (c: 'r' | 'g' | 'b') => `clip(${c}(X,Y)*(1-(${k}))+(${bw})*(${k}),0,255)`;
      const en = ctx.enableExpr ? `:enable='${ctx.enableExpr}'` : '';
      const out = ctx.nextPad('opthr');
      ctx.pushFilter(
        `[${inLabel}]format=gbrp,geq=r='${ch('r')}':g='${ch('g')}':b='${ch('b')}'${en},format=yuv420p[${out}]`
      );
      return out;
    },
  },

  mirror: {
    id: 'mirror',
    version: '1.0.0',
    label: 'Espejo / Simetría',
    category: 'video',
    accent: 'border-teal-400/60',
    description:
      'Volteo horizontal/vertical y espejado simétrico de mitades con paridad exacta.',
    inputs: [{ name: 'in', label: 'In', dataType: 'image', required: true }],
    outputs: [{ name: 'out', label: 'Out', dataType: 'image' }],
    params: mirrorSchema,
    defaultParams: defaultsFromSchema(mirrorSchema),
    capabilities: {
      gpu: false,
      tiled: false,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, ownerLabel = 'Espejo / Simetría') =>
      validateParamsBySchema(mirrorSchema, params, ownerLabel),
    applyCpu: (ctx) => {
      const src = ctx.inputs.in;
      if (!src) return;
      const mode = String(ctx.params.mode ?? 'flip_h') as MirrorEffectMode;
      applyMirrorRaster(src, ctx.output, mode);
    },
    compileFfmpeg: (ctx) => {
      const inLabel = ctx.inputs.in ?? ctx.baseTimelineLabel;
      const mode = String(ctx.params.mode ?? 'flip_h') as MirrorEffectMode;
      const en = ctx.enableExpr ? `:enable='${ctx.enableExpr}'` : '';
      const out = ctx.nextPad('opmir');

      if (!ctx.enableExpr && mode === 'flip_h') {
        ctx.pushFilter(`[${inLabel}]hflip[${out}]`);
        return out;
      }
      if (!ctx.enableExpr && mode === 'flip_v') {
        ctx.pushFilter(`[${inLabel}]vflip[${out}]`);
        return out;
      }

      let xExpr = 'X';
      let yExpr = 'Y';
      switch (mode) {
        case 'flip_h':
          xExpr = 'W-1-X';
          break;
        case 'flip_v':
          yExpr = 'H-1-Y';
          break;
        case 'mirror_left':
          xExpr = 'if(lt(X,W/2),X,W-1-X)';
          break;
        case 'mirror_right':
          xExpr = 'if(gte(X,W/2),X,W-1-X)';
          break;
        case 'mirror_top':
          yExpr = 'if(lt(Y,H/2),Y,H-1-Y)';
          break;
      }
      ctx.pushFilter(
        `[${inLabel}]format=gbrp,geq=r='r(${xExpr},${yExpr})':g='g(${xExpr},${yExpr})':b='b(${xExpr},${yExpr})'${en},format=yuv420p[${out}]`
      );
      return out;
    },
  },
};

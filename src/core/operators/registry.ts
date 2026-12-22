import { clamp } from '../editing/evaluation';
import {
  evaluateBezierKeyframeTrack,
  renderParticlesFrame,
  renderScene3DFrame,
} from '../mograph';
import type {
  BlendMode2D,
  CompositorEdge,
  CompositorNode,
  CompositorNodeKind,
  EffectInstance,
  NodeGraph,
  NodeParamKeyframe,
  Scene3DState,
  ShaderMode3D,
} from '../types';
import { BLEND_MODE_OPTIONS, compileBlendFfmpeg } from './blendModes';
import {
  applyColorGradeRaster,
  applyGaussianBlurRaster,
  applyGlowRaster,
  applyHalftoneRaster,
  applyMaskRaster,
  applyMergeRaster,
  applySharpenRaster,
  applyTransform2dRaster,
  applyVignetteRaster,
  fitRasterFrameCentered,
} from './pixelMath';
import {
  buildNodeParamTimeExpr,
  defaultsFromSchema,
  validateParamsBySchema,
} from './schemaUtils';
import type {
  FfmpegOperatorContext,
  OperatorDefinition,
  OperatorParamSchema,
} from './types';
import { VIDEO_EFFECT_LIBRARY_OPERATORS } from './videoEffectsOperators';

export { buildNodeParamTimeExpr };

/**
 * Shared FFmpeg filter compiler for RGB-accurate color_grade matching applyColorGradeRaster.
 */
export function compileColorGradeFfmpeg(
  ctx: FfmpegOperatorContext,
  inLabel: string,
  params: {
    brightness: number;
    exposure: number;
    contrast: number;
    saturation: number;
    temperature: number;
    lift: number;
    gamma: number;
    gain: number;
  }
): string {
  const brightness = clamp(params.brightness, -0.5, 0.5);
  const exposure = clamp(params.exposure, -1, 1);
  const contrast = clamp(params.contrast, 0.2, 2.5);
  const saturation = clamp(params.saturation, 0, 3);
  const temperature = clamp(params.temperature, -1, 1);
  const lift = clamp(params.lift, -0.5, 0.5);
  const gamma = clamp(params.gamma, 0.3, 3);
  const gain = clamp(params.gain, 0.3, 3);

  const effectiveBright = clamp(brightness + exposure * 0.25, -0.6, 0.6);
  const hasEq =
    Math.abs(effectiveBright) > 0.005 ||
    Math.abs(contrast - 1) > 0.005 ||
    Math.abs(saturation - 1) > 0.005;
  const hasTemp = Math.abs(temperature) > 0.005;
  const hasLgg =
    Math.abs(lift) > 0.005 || Math.abs(gamma - 1) > 0.005 || Math.abs(gain - 1) > 0.005;

  if (!hasEq && !hasTemp && !hasLgg) {
    return inLabel;
  }

  const en = ctx.enableExpr ? `:enable='${ctx.enableExpr}'` : '';
  const chain: string[] = [];

  if (hasEq) {
    chain.push(
      `eq=brightness=${effectiveBright.toFixed(3)}:contrast=${contrast.toFixed(3)}:saturation=${saturation.toFixed(3)}${en}`
    );
  }

  if (hasTemp || hasLgg) {
    // Exact RGB formula parity with applyColorGradeRaster (temperature shift + gain/lift + gamma)
    const invGamma = (1 / gamma).toFixed(4);
    const shiftR = (temperature * 0.14 * 255).toFixed(2);
    const shiftB = (-temperature * 0.14 * 255).toFixed(2);
    const gainStr = gain.toFixed(4);
    const lift255 = (lift * 255).toFixed(2);
    const buildChanExpr = (chan: 'r' | 'g' | 'b', shift: string) => {
      let expr = shift !== '0.00' ? `clip(${chan}(X,Y)+(${shift}),0,255)` : `${chan}(X,Y)`;
      if (Math.abs(gain - 1) > 0.005 || Math.abs(lift) > 0.005) {
        expr = `clip((${expr})*${gainStr}+(${lift255}),0,255)`;
      }
      if (Math.abs(gamma - 1) > 0.005) {
        expr = `255*pow((${expr})/255,${invGamma})`;
      }
      return expr;
    };
    const rExpr = buildChanExpr('r', shiftR);
    const gExpr = buildChanExpr('g', '0.00');
    const bExpr = buildChanExpr('b', shiftB);
    chain.push(
      `format=gbrp`,
      `geq=r='${rExpr}':g='${gExpr}':b='${bExpr}'${en}`,
      `format=yuv420p`
    );
  }

  const out = ctx.nextPad('opcg');
  ctx.pushFilter(`[${inLabel}]${chain.join(',')}[${out}]`);
  return out;
}

/**
 * Shared FFmpeg filter compiler for all 10 supported BlendMode2D modes.
 */
export function compileMergeFfmpeg(
  ctx: FfmpegOperatorContext,
  bgLabel: string,
  fgLabel: string | undefined,
  mode: BlendMode2D,
  mix: number,
  mixExpr?: string | null
): string {
  return compileBlendFfmpeg(ctx, bgLabel, fgLabel, mode, mix, mixExpr);
}

const mediaInSchema: OperatorParamSchema[] = [
  {
    key: 'source',
    label: 'Fuente',
    kind: 'enum',
    defaultValue: 'timeline',
    options: [
      { value: 'timeline', label: 'Video del Timeline' },
      { value: 'media', label: 'Archivo de Medios' },
    ],
    animatable: false,
  },
  {
    key: 'mediaId',
    label: 'Recurso',
    kind: 'string',
    defaultValue: '',
    animatable: false,
  },
];

const transform2dSchema: OperatorParamSchema[] = [
  { key: 'x', label: 'Posición X', kind: 'number', defaultValue: 0, min: -5, max: 5, step: 0.02, animatable: true, exportAnimatable: true },
  { key: 'y', label: 'Posición Y', kind: 'number', defaultValue: 0, min: -5, max: 5, step: 0.02, animatable: true, exportAnimatable: true },
  { key: 'scale', label: 'Escala', kind: 'number', defaultValue: 1, min: 0.05, max: 10, step: 0.02, animatable: true, exportAnimatable: false },
  { key: 'rotation', label: 'Rotación (°)', kind: 'number', defaultValue: 0, min: -3600, max: 3600, step: 1, animatable: true, exportAnimatable: false },
  { key: 'anchorX', label: 'Anclaje X', kind: 'number', defaultValue: 0.5, min: -1, max: 2, step: 0.02, animatable: true, exportAnimatable: false },
  { key: 'anchorY', label: 'Anclaje Y', kind: 'number', defaultValue: 0.5, min: -1, max: 2, step: 0.02, animatable: true, exportAnimatable: false },
  { key: 'opacity', label: 'Opacidad', kind: 'number', defaultValue: 1, min: 0, max: 1, step: 0.02, animatable: true, exportAnimatable: true },
];

const colorGradeSchema: OperatorParamSchema[] = [
  { key: 'brightness', label: 'Brillo', kind: 'number', defaultValue: 0, min: -0.5, max: 0.5, step: 0.02, animatable: true, exportAnimatable: true },
  { key: 'contrast', label: 'Contraste', kind: 'number', defaultValue: 1.08, min: 0.2, max: 2.5, step: 0.02, animatable: true, exportAnimatable: true },
  { key: 'saturation', label: 'Saturación', kind: 'number', defaultValue: 1.05, min: 0, max: 3, step: 0.02, animatable: true, exportAnimatable: true },
  { key: 'temperature', label: 'Temperatura', kind: 'number', defaultValue: 0, min: -1, max: 1, step: 0.02, animatable: true, exportAnimatable: true },
  { key: 'exposure', label: 'Exposición', kind: 'number', defaultValue: 0, min: -1, max: 1, step: 0.02, animatable: true, exportAnimatable: true },
  { key: 'lift', label: 'Lift (Sombras)', kind: 'number', defaultValue: 0, min: -0.5, max: 0.5, step: 0.02, animatable: true, exportAnimatable: true },
  { key: 'gamma', label: 'Gamma (Medios)', kind: 'number', defaultValue: 1, min: 0.3, max: 3, step: 0.02, animatable: true, exportAnimatable: true },
  { key: 'gain', label: 'Gain (Luces)', kind: 'number', defaultValue: 1, min: 0.3, max: 3, step: 0.02, animatable: true, exportAnimatable: true },
];

const blurSchema: OperatorParamSchema[] = [
  { key: 'radius', label: 'Radio (px)', kind: 'number', defaultValue: 6, min: 0, max: 40, step: 0.5, animatable: true, exportAnimatable: false },
];

const sharpenSchema: OperatorParamSchema[] = [
  { key: 'amount', label: 'Cantidad', kind: 'number', defaultValue: 0.75, min: 0, max: 3, step: 0.05, animatable: true, exportAnimatable: false },
];

const vignetteSchema: OperatorParamSchema[] = [
  { key: 'intensity', label: 'Intensidad', kind: 'number', defaultValue: 0.45, min: 0, max: 1, step: 0.02, animatable: true, exportAnimatable: true },
];

const glowSchema: OperatorParamSchema[] = [
  { key: 'intensity', label: 'Intensidad', kind: 'number', defaultValue: 0.45, min: 0, max: 1, step: 0.02, animatable: true, exportAnimatable: false },
  { key: 'radius', label: 'Radio (px)', kind: 'number', defaultValue: 12, min: 1, max: 40, step: 0.5, animatable: true, exportAnimatable: false },
];

const halftoneSchema: OperatorParamSchema[] = [
  { key: 'dotSize', label: 'Tamaño punto', kind: 'number', defaultValue: 8, min: 3, max: 32, step: 1, animatable: true, exportAnimatable: true },
  { key: 'intensity', label: 'Intensidad', kind: 'number', defaultValue: 0.45, min: 0, max: 1, step: 0.02, animatable: true, exportAnimatable: true },
];

const maskSchema: OperatorParamSchema[] = [
  {
    key: 'shape',
    label: 'Forma',
    kind: 'enum',
    defaultValue: 'ellipse',
    options: [
      { value: 'ellipse', label: 'Elipse' },
      { value: 'rectangle', label: 'Rectángulo' },
    ],
    animatable: false,
  },
  { key: 'x', label: 'Centro X', kind: 'number', defaultValue: 0.5, min: 0, max: 1, step: 0.02, animatable: true, exportAnimatable: false },
  { key: 'y', label: 'Centro Y', kind: 'number', defaultValue: 0.5, min: 0, max: 1, step: 0.02, animatable: true, exportAnimatable: false },
  { key: 'width', label: 'Ancho', kind: 'number', defaultValue: 0.6, min: 0.05, max: 1, step: 0.02, animatable: true, exportAnimatable: false },
  { key: 'height', label: 'Alto', kind: 'number', defaultValue: 0.6, min: 0.05, max: 1, step: 0.02, animatable: true, exportAnimatable: false },
  { key: 'feather', label: 'Suavizado', kind: 'number', defaultValue: 0.08, min: 0, max: 0.4, step: 0.01, animatable: true, exportAnimatable: false },
  { key: 'invert', label: 'Invertir máscara', kind: 'boolean', defaultValue: false, animatable: false },
];

const mergeSchema: OperatorParamSchema[] = [
  {
    key: 'mode',
    label: 'Modo de fusión',
    kind: 'enum',
    defaultValue: 'over',
    options: BLEND_MODE_OPTIONS.map((b) => ({ value: b.id, label: b.label })),
    animatable: false,
  },
  { key: 'mix', label: 'Mezcla (Mix)', kind: 'number', defaultValue: 0.75, min: 0, max: 1, step: 0.02, animatable: true, exportAnimatable: true },
];

const particlesSchema: OperatorParamSchema[] = [
  {
    key: 'preset',
    label: 'Preset',
    kind: 'enum',
    defaultValue: 'sparks',
    options: [
      { value: 'sparks', label: 'Chispas' },
      { value: 'dust', label: 'Polvo' },
      { value: 'snow', label: 'Nieve' },
      { value: 'confetti', label: 'Confeti' },
      { value: 'smoke', label: 'Humo' },
    ],
    animatable: false,
  },
  { key: 'seed', label: 'Semilla PRNG', kind: 'number', defaultValue: 42, min: 0, max: 9999999, step: 1, animatable: false },
  { key: 'density', label: 'Tasa emisión (/s)', kind: 'number', defaultValue: 45, min: 0, max: 400, step: 1, animatable: true, exportAnimatable: true },
  { key: 'bursts', label: 'Ráfaga inicial', kind: 'number', defaultValue: 18, min: 0, max: 200, step: 1, animatable: false },
  { key: 'speed', label: 'Velocidad', kind: 'number', defaultValue: 0.45, min: 0.01, max: 4, step: 0.05, animatable: true, exportAnimatable: true },
  { key: 'spreadDeg', label: 'Apertura (°)', kind: 'number', defaultValue: 140, min: 0, max: 360, step: 5, animatable: false },
  { key: 'gravity', label: 'Gravedad', kind: 'number', defaultValue: 0.65, min: -4, max: 4, step: 0.05, animatable: true, exportAnimatable: true },
  { key: 'drag', label: 'Fricción (Drag)', kind: 'number', defaultValue: 0.45, min: 0, max: 5, step: 0.05, animatable: false },
  { key: 'turbulence', label: 'Turbulencia', kind: 'number', defaultValue: 0.35, min: 0, max: 3, step: 0.05, animatable: true, exportAnimatable: true },
  { key: 'size', label: 'Tamaño (px)', kind: 'number', defaultValue: 8, min: 1, max: 80, step: 1, animatable: true, exportAnimatable: true },
  { key: 'emitterX', label: 'Emisor X', kind: 'number', defaultValue: 0.5, min: 0, max: 1, step: 0.02, animatable: true, exportAnimatable: true },
  { key: 'emitterY', label: 'Emisor Y', kind: 'number', defaultValue: 0.55, min: 0, max: 1, step: 0.02, animatable: true, exportAnimatable: true },
  { key: 'colorHex', label: 'Color', kind: 'string', defaultValue: '#F59E0B', animatable: false },
];

const scene3dSchema: OperatorParamSchema[] = [
  { key: 'opacity', label: 'Opacidad', kind: 'number', defaultValue: 1, min: 0, max: 1, step: 0.02, animatable: true, exportAnimatable: true },
  {
    key: 'blend',
    label: 'Fusión',
    kind: 'enum',
    defaultValue: 'over',
    options: [
      { value: 'over', label: 'Normal (Over)' },
      { value: 'screen', label: 'Screen' },
      { value: 'multiply', label: 'Multiply' },
      { value: 'add', label: 'Add' },
    ],
    animatable: false,
  },
  {
    key: 'shaderMode',
    label: 'Shader 3D',
    kind: 'enum',
    defaultValue: 'pbr',
    options: [
      { value: 'pbr', label: 'PBR' },
      { value: 'cel', label: 'Cel / Toon' },
      { value: 'specular', label: 'Metálico Specular' },
    ],
    animatable: false,
  },
  { key: 'rotationY', label: 'Rotación Y (rad)', kind: 'number', defaultValue: 0.4, min: -100, max: 100, step: 0.05, animatable: true, exportAnimatable: true },
  { key: 'animRotationSpeedRadPerSec', label: 'Giro automático (rad/s)', kind: 'number', defaultValue: 0.6, min: -20, max: 20, step: 0.05, animatable: false },
  { key: 'scale', label: 'Escala 3D', kind: 'number', defaultValue: 1, min: 0.1, max: 8, step: 0.05, animatable: true, exportAnimatable: true },
  { key: 'explodeAmount', label: 'Explosión piezas', kind: 'number', defaultValue: 0, min: 0, max: 5, step: 0.05, animatable: true, exportAnimatable: true },
  { key: 'lightIntensity', label: 'Luz', kind: 'number', defaultValue: 1.2, min: 0.1, max: 10, step: 0.05, animatable: true, exportAnimatable: true },
  { key: 'outlineWidth', label: 'Contorno', kind: 'number', defaultValue: 0.15, min: 0, max: 1, step: 0.05, animatable: false },
  { key: 'transparentBackground', label: 'Fondo transparente', kind: 'boolean', defaultValue: false, animatable: false },
  { key: 'backgroundHex', label: 'Color fondo', kind: 'string', defaultValue: '#0B1120', animatable: false },
];

export const OPERATOR_REGISTRY: Record<CompositorNodeKind, OperatorDefinition> = {
  media_in: {
    id: 'media_in',
    version: '1.0.0',
    label: 'Media In',
    category: 'io',
    accent: 'border-blue-500/60',
    description: 'Lee el fotograma compuesto del timeline o un archivo específico del proyecto.',
    inputs: [],
    outputs: [{ name: 'out', label: 'Out', dataType: 'image' }],
    params: mediaInSchema,
    defaultParams: defaultsFromSchema(mediaInSchema),
    capabilities: {
      gpu: false,
      tiled: true,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: false,
    },
    validateParams: (params, ownerLabel = 'Media In') => {
      const errors = validateParamsBySchema(mediaInSchema, params, ownerLabel);
      if (
        params.source === 'media' &&
        (typeof params.mediaId !== 'string' || params.mediaId.trim() === '')
      ) {
        errors.push(`"${ownerLabel}" usa origen "media" pero no tiene mediaId seleccionado.`);
      }
      return errors;
    },
    applyCpu: (ctx) => {
      if (ctx.params.source === 'media') {
        const mediaId = String(ctx.params.mediaId ?? '');
        const src = ctx.resolveMediaFrame?.(mediaId) ?? null;
        if (!src) {
          throw new Error('El recurso multimedia asignado no está listo o no existe.');
        }
        fitRasterFrameCentered(src, ctx.output);
      } else {
        if (!ctx.renderTimelineFrame) {
          throw new Error('No se proporcionó generador de fotograma de timeline para Media In.');
        }
        const tlFrame = ctx.renderTimelineFrame(ctx.width, ctx.height);
        if (tlFrame.width !== ctx.width || tlFrame.height !== ctx.height) {
          throw new Error(
            `Dimensión inválida del fotograma timeline (${tlFrame.width}x${tlFrame.height} != ${ctx.width}x${ctx.height}).`
          );
        }
        ctx.output.data.set(tlFrame.data);
      }
    },
    compileFfmpeg: (ctx) => {
      if (ctx.params.source === 'media') {
        const mediaId = String(ctx.params.mediaId ?? '');
        const { inputIndex } = ctx.addMediaInput(mediaId);
        const out = ctx.nextPad('nmi');
        ctx.pushFilter(
          `[${inputIndex}:v]scale=${ctx.targetW}:${ctx.targetH}:force_original_aspect_ratio=decrease,pad=${ctx.targetW}:${ctx.targetH}:(ow-iw)/2:(oh-ih)/2:color=black,fps=${ctx.targetFps},setsar=1,format=yuv420p[${out}]`
        );
        return out;
      }
      return ctx.baseTimelineLabel;
    },
  },

  transform_2d: {
    id: 'transform_2d',
    version: '1.0.0',
    label: 'Transform 2D',
    category: 'video',
    accent: 'border-violet-500/60',
    description: 'Desplazamiento, escala, rotación, punto de anclaje y opacidad en espacio 2D.',
    inputs: [{ name: 'in', label: 'In', dataType: 'image', required: true }],
    outputs: [{ name: 'out', label: 'Out', dataType: 'image' }],
    params: transform2dSchema,
    defaultParams: defaultsFromSchema(transform2dSchema),
    capabilities: {
      gpu: false,
      tiled: false,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, ownerLabel = 'Transform 2D') =>
      validateParamsBySchema(transform2dSchema, params, ownerLabel),
    applyCpu: (ctx) => {
      const inFrame = ctx.inputs.in;
      if (!inFrame) return;
      applyTransform2dRaster(inFrame, ctx.output, {
        x: Number(ctx.params.x ?? 0),
        y: Number(ctx.params.y ?? 0),
        scale: Number(ctx.params.scale ?? 1),
        rotation: Number(ctx.params.rotation ?? 0),
        anchorX: Number(ctx.params.anchorX ?? 0.5),
        anchorY: Number(ctx.params.anchorY ?? 0.5),
        opacity: Number(ctx.params.opacity ?? 1),
      });
    },
    compileFfmpeg: (ctx) => {
      const inLbl = ctx.inputs.in;
      if (!inLbl) throw new Error(`Falta entrada "in" en operador "${ctx.nodeLabel}".`);

      const tx = clamp(Number(ctx.params.x ?? 0), -5, 5);
      const ty = clamp(Number(ctx.params.y ?? 0), -5, 5);
      const scale = clamp(Number(ctx.params.scale ?? 1), 0.05, 10);
      const rotDeg = clamp(Number(ctx.params.rotation ?? 0), -3600, 3600);
      const ax = clamp(Number(ctx.params.anchorX ?? 0.5), -1, 2);
      const ay = clamp(Number(ctx.params.anchorY ?? 0.5), -1, 2);
      const opacity = clamp(Number(ctx.params.opacity ?? 1), 0, 1);

      const evenW = Math.max(2, Math.round((ctx.targetW * scale) / 2) * 2);
      const evenH = Math.max(2, Math.round((ctx.targetH * scale) / 2) * 2);
      const radNum = (rotDeg * Math.PI) / 180;
      const dx0 = (ax - 0.5) * evenW;
      const dy0 = (ay - 0.5) * evenH;
      const dxRot = dx0 * Math.cos(radNum) - dy0 * Math.sin(radNum);
      const dyRot = dx0 * Math.sin(radNum) + dy0 * Math.cos(radNum);
      const dstAnchorX = ax * ctx.targetW + tx * (ctx.targetW / 2);
      const dstAnchorY = ay * ctx.targetH + ty * (ctx.targetH / 2);
      const anchorCenterX = Math.round(dstAnchorX - dxRot);
      const anchorCenterY = Math.round(dstAnchorY - dyRot);

      const txExpr = buildNodeParamTimeExpr(ctx.paramKeyframes, 'x', 't', -5, 5);
      const tyExpr = buildNodeParamTimeExpr(ctx.paramKeyframes, 'y', 't', -5, 5);
      const opExpr = buildNodeParamTimeExpr(ctx.paramKeyframes, 'opacity', 'T', 0, 1);

      const chain: string[] = [`scale=${evenW}:${evenH}:flags=bilinear`, 'format=yuva444p'];
      if (opExpr) {
        chain.push(
          `geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='clip(alpha(X,Y)*(${opExpr}),0,255)'`
        );
      } else if (opacity < 0.999) {
        chain.push(`colorchannelmixer=aa=${opacity.toFixed(3)}`);
      }
      if (Math.abs(rotDeg) > 0.05) {
        const rad = radNum.toFixed(6);
        chain.push(`rotate=${rad}:c=black@0:ow=rotw(${rad}):oh=roth(${rad})`);
      }

      const overlayX = txExpr
        ? `${(ax * ctx.targetW - dxRot).toFixed(2)}+(${txExpr})*${(ctx.targetW / 2).toFixed(2)}-w/2`
        : `${anchorCenterX}-w/2`;
      const overlayY = tyExpr
        ? `${(ay * ctx.targetH - dyRot).toFixed(2)}+(${tyExpr})*${(ctx.targetH / 2).toFixed(2)}-h/2`
        : `${anchorCenterY}-h/2`;

      const en = ctx.enableExpr ? `:enable='${ctx.enableExpr}'` : '';
      const fgPad = ctx.nextPad('ntfg');
      const bgPad = ctx.nextPad('ntbg');
      const out = ctx.nextPad('ntout');
      ctx.pushFilter(`[${inLbl}]${chain.join(',')}[${fgPad}]`);
      ctx.pushFilter(
        `color=c=black@0.0:s=${ctx.targetW}x${ctx.targetH}:r=${ctx.targetFps}:d=${ctx.totalDurationSec.toFixed(3)},format=yuva444p[${bgPad}]`
      );
      ctx.pushFilter(
        `[${bgPad}][${fgPad}]overlay=x='${overlayX}':y='${overlayY}':shortest=1:format=yuv444${en},format=yuva444p[${out}]`
      );
      return out;
    },
  },

  color_grade: {
    id: 'color_grade',
    version: '1.0.0',
    label: 'Color Grade',
    category: 'color',
    accent: 'border-amber-500/60',
    description:
      'Corrección primaria real: brillo, contraste, saturación, temperatura, exposición y lift/gamma/gain.',
    inputs: [{ name: 'in', label: 'In', dataType: 'image', required: true }],
    outputs: [{ name: 'out', label: 'Out', dataType: 'image' }],
    params: colorGradeSchema,
    defaultParams: defaultsFromSchema(colorGradeSchema),
    capabilities: {
      gpu: false,
      tiled: true,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, ownerLabel = 'Color Grade') =>
      validateParamsBySchema(colorGradeSchema, params, ownerLabel),
    applyCpu: (ctx) => {
      const inFrame = ctx.inputs.in;
      if (!inFrame) return;
      applyColorGradeRaster(inFrame, ctx.output, {
        brightness: Number(ctx.params.brightness ?? 0),
        exposure: Number(ctx.params.exposure ?? 0),
        contrast: Number(ctx.params.contrast ?? 1),
        saturation: Number(ctx.params.saturation ?? 1),
        temperature: Number(ctx.params.temperature ?? 0),
        lift: Number(ctx.params.lift ?? 0),
        gamma: Number(ctx.params.gamma ?? 1),
        gain: Number(ctx.params.gain ?? 1),
      });
    },
    compileFfmpeg: (ctx) => {
      const inLbl = ctx.inputs.in;
      if (!inLbl) throw new Error(`Falta entrada "in" en operador "${ctx.nodeLabel}".`);

      const kfs = ctx.paramKeyframes;
      const bKf = buildNodeParamTimeExpr(kfs, 'brightness', 'T', -0.5, 0.5);
      const eKf = buildNodeParamTimeExpr(kfs, 'exposure', 'T', -1, 1);
      const cKf = buildNodeParamTimeExpr(kfs, 'contrast', 'T', 0.2, 2.5);
      const sKf = buildNodeParamTimeExpr(kfs, 'saturation', 'T', 0, 3);
      const tKf = buildNodeParamTimeExpr(kfs, 'temperature', 'T', -1, 1);
      const lKf = buildNodeParamTimeExpr(kfs, 'lift', 'T', -0.5, 0.5);
      const gmKf = buildNodeParamTimeExpr(kfs, 'gamma', 'T', 0.3, 3);
      const gnKf = buildNodeParamTimeExpr(kfs, 'gain', 'T', 0.3, 3);

      const hasAnyAnim = Boolean(bKf || eKf || cKf || sKf || tKf || lKf || gmKf || gnKf);
      if (hasAnyAnim) {
        // Exact per-frame RGB formula parity with applyColorGradeRaster using geq in planar RGB (gbrp)
        const bVal = bKf ?? clamp(Number(ctx.params.brightness ?? 0), -0.5, 0.5).toFixed(4);
        const eVal = eKf ?? clamp(Number(ctx.params.exposure ?? 0), -1, 1).toFixed(4);
        const cVal = cKf ?? clamp(Number(ctx.params.contrast ?? 1), 0.2, 2.5).toFixed(4);
        const sVal = sKf ?? clamp(Number(ctx.params.saturation ?? 1), 0, 3).toFixed(4);
        const tVal = tKf ?? clamp(Number(ctx.params.temperature ?? 0), -1, 1).toFixed(4);
        const lVal = lKf ?? clamp(Number(ctx.params.lift ?? 0), -0.5, 0.5).toFixed(4);
        const gmVal = gmKf ?? clamp(Number(ctx.params.gamma ?? 1), 0.3, 3).toFixed(4);
        const gnVal = gnKf ?? clamp(Number(ctx.params.gain ?? 1), 0.3, 3).toFixed(4);

        const brightExpr = `((${bVal})+(${eVal})*0.25)`;
        const normChan = (ch: 'r' | 'g' | 'b') =>
          `clip((${ch}(X,Y)/255-0.5)*(${cVal})+0.5+${brightExpr},0,1)`;
        const nr = normChan('r');
        const ng = normChan('g');
        const nb = normChan('b');
        const needSat = Boolean(sKf) || Math.abs(Number(ctx.params.saturation ?? 1) - 1) > 0.005;
        const needTemp = Boolean(tKf) || Math.abs(Number(ctx.params.temperature ?? 0)) > 0.005;
        const needGainLift =
          Boolean(gnKf || lKf) ||
          Math.abs(Number(ctx.params.gain ?? 1) - 1) > 0.005 ||
          Math.abs(Number(ctx.params.lift ?? 0)) > 0.005;
        const needGamma = Boolean(gmKf) || Math.abs(Number(ctx.params.gamma ?? 1) - 1) > 0.005;

        const buildFinalChan = (ch: 'r' | 'g' | 'b', baseNorm: string) => {
          let expr = baseNorm;
          if (needSat) {
            const lum = `(0.299*(${nr})+0.587*(${ng})+0.114*(${nb}))`;
            expr = `clip(${lum}+((${expr})-${lum})*(${sVal}),0,1)`;
          }
          if (needTemp && ch === 'r') {
            expr = `clip((${expr})+(${tVal})*0.14,0,1)`;
          } else if (needTemp && ch === 'b') {
            expr = `clip((${expr})-(${tVal})*0.14,0,1)`;
          }
          if (needGainLift) {
            expr = `clip((${expr})*(${gnVal})+(${lVal}),0,1)`;
          }
          if (needGamma) {
            expr = `pow(clip(${expr},0,1),1/(${gmVal}))`;
          }
          return `clip(255*(${expr}),0,255)`;
        };

        const rExpr = buildFinalChan('r', nr);
        const gExpr = buildFinalChan('g', ng);
        const bExpr = buildFinalChan('b', nb);
        const en = ctx.enableExpr ? `:enable='${ctx.enableExpr}'` : '';
        const out = ctx.nextPad('opcgk');
        ctx.pushFilter(
          `[${inLbl}]format=gbrp,geq=r='${rExpr}':g='${gExpr}':b='${bExpr}'${en},format=yuv420p[${out}]`
        );
        return out;
      }

      return compileColorGradeFfmpeg(ctx, inLbl, {
        brightness: Number(ctx.params.brightness ?? 0),
        exposure: Number(ctx.params.exposure ?? 0),
        contrast: Number(ctx.params.contrast ?? 1),
        saturation: Number(ctx.params.saturation ?? 1),
        temperature: Number(ctx.params.temperature ?? 0),
        lift: Number(ctx.params.lift ?? 0),
        gamma: Number(ctx.params.gamma ?? 1),
        gain: Number(ctx.params.gain ?? 1),
      });
    },
  },

  blur: {
    id: 'blur',
    version: '1.0.0',
    label: 'Blur Gaussiano',
    category: 'video',
    accent: 'border-sky-500/60',
    description: 'Desenfoque gaussiano separable en previsualización y FFmpeg gblur.',
    inputs: [{ name: 'in', label: 'In', dataType: 'image', required: true }],
    outputs: [{ name: 'out', label: 'Out', dataType: 'image' }],
    params: blurSchema,
    defaultParams: defaultsFromSchema(blurSchema),
    capabilities: {
      gpu: false,
      tiled: true,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, ownerLabel = 'Blur Gaussiano') =>
      validateParamsBySchema(blurSchema, params, ownerLabel),
    applyCpu: (ctx) => {
      const inFrame = ctx.inputs.in;
      if (!inFrame) return;
      applyGaussianBlurRaster(inFrame, ctx.output, Number(ctx.params.radius ?? 6));
    },
    compileFfmpeg: (ctx) => {
      const inLbl = ctx.inputs.in;
      if (!inLbl) throw new Error(`Falta entrada "in" en operador "${ctx.nodeLabel}".`);
      const radius = clamp(Number(ctx.params.radius ?? 6), 0, 40);
      if (radius <= 0.1) return inLbl;
      const sigma = clamp(radius * 0.65, 0.2, 25).toFixed(2);
      const en = ctx.enableExpr ? `:enable='${ctx.enableExpr}'` : '';
      const out = ctx.nextPad('nbl');
      ctx.pushFilter(`[${inLbl}]gblur=sigma=${sigma}${en}[${out}]`);
      return out;
    },
  },

  sharpen: {
    id: 'sharpen',
    version: '1.0.0',
    label: 'Sharpen (Nitidez)',
    category: 'video',
    accent: 'border-teal-500/60',
    description: 'Realce de detalle mediante máscara de enfoque 5×5 sobre luminancia (Unsharp Mask).',
    inputs: [{ name: 'in', label: 'In', dataType: 'image', required: true }],
    outputs: [{ name: 'out', label: 'Out', dataType: 'image' }],
    params: sharpenSchema,
    defaultParams: defaultsFromSchema(sharpenSchema),
    capabilities: {
      gpu: false,
      tiled: true,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, ownerLabel = 'Sharpen (Nitidez)') =>
      validateParamsBySchema(sharpenSchema, params, ownerLabel),
    applyCpu: (ctx) => {
      const inFrame = ctx.inputs.in;
      if (!inFrame) return;
      applySharpenRaster(inFrame, ctx.output, Number(ctx.params.amount ?? 0.75));
    },
    compileFfmpeg: (ctx) => {
      const inLbl = ctx.inputs.in;
      if (!inLbl) throw new Error(`Falta entrada "in" en operador "${ctx.nodeLabel}".`);
      const amount = clamp(Number(ctx.params.amount ?? 0.75), 0, 3);
      if (amount <= 0.02) return inLbl;
      const en = ctx.enableExpr ? `:enable='${ctx.enableExpr}'` : '';
      const out = ctx.nextPad('nsh');
      ctx.pushFilter(
        `[${inLbl}]unsharp=5:5:${clamp(amount * 1.1, 0.1, 2.5).toFixed(2)}:5:5:0.0${en}[${out}]`
      );
      return out;
    },
  },

  vignette: {
    id: 'vignette',
    version: '1.0.0',
    label: 'Viñeta Óptica',
    category: 'video',
    accent: 'border-indigo-500/60',
    description: 'Oscurecimiento radial óptico cos⁴ en bordes.',
    inputs: [{ name: 'in', label: 'In', dataType: 'image', required: true }],
    outputs: [{ name: 'out', label: 'Out', dataType: 'image' }],
    params: vignetteSchema,
    defaultParams: defaultsFromSchema(vignetteSchema),
    capabilities: {
      gpu: false,
      tiled: true,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, ownerLabel = 'Viñeta Óptica') =>
      validateParamsBySchema(vignetteSchema, params, ownerLabel),
    applyCpu: (ctx) => {
      const inFrame = ctx.inputs.in;
      if (!inFrame) return;
      applyVignetteRaster(inFrame, ctx.output, Number(ctx.params.intensity ?? 0.45));
    },
    compileFfmpeg: (ctx) => {
      const inLbl = ctx.inputs.in;
      if (!inLbl) throw new Error(`Falta entrada "in" en operador "${ctx.nodeLabel}".`);
      const intExpr = buildNodeParamTimeExpr(ctx.paramKeyframes, 'intensity', 't', 0, 1);
      const en = ctx.enableExpr ? `:enable='${ctx.enableExpr}'` : '';
      if (intExpr) {
        const out = ctx.nextPad('nvgk');
        ctx.pushFilter(
          `[${inLbl}]format=rgb24,vignette=angle='0.2+(${intExpr})*0.95':eval=frame${en},format=yuv420p[${out}]`
        );
        return out;
      }
      const intensity = clamp(Number(ctx.params.intensity ?? 0.45), 0, 1);
      if (intensity <= 0.02) return inLbl;
      const out = ctx.nextPad('nvg');
      ctx.pushFilter(
        `[${inLbl}]format=rgb24,vignette=angle=${(0.2 + intensity * 0.95).toFixed(3)}${en},format=yuv420p[${out}]`
      );
      return out;
    },
  },

  glow: {
    id: 'glow',
    version: '1.0.0',
    label: 'Glow HDR',
    category: 'video',
    accent: 'border-yellow-500/60',
    description: 'Resplandor difuso gaussiano mezclado en modo Screen RGB.',
    inputs: [{ name: 'in', label: 'In', dataType: 'image', required: true }],
    outputs: [{ name: 'out', label: 'Out', dataType: 'image' }],
    params: glowSchema,
    defaultParams: defaultsFromSchema(glowSchema),
    capabilities: {
      gpu: false,
      tiled: false,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, ownerLabel = 'Glow HDR') =>
      validateParamsBySchema(glowSchema, params, ownerLabel),
    applyCpu: (ctx) => {
      const inFrame = ctx.inputs.in;
      if (!inFrame) return;
      applyGlowRaster(
        inFrame,
        ctx.output,
        Number(ctx.params.intensity ?? 0.45),
        Number(ctx.params.radius ?? 12)
      );
    },
    compileFfmpeg: (ctx) => {
      const inLbl = ctx.inputs.in;
      if (!inLbl) throw new Error(`Falta entrada "in" en operador "${ctx.nodeLabel}".`);
      const intensity = clamp(Number(ctx.params.intensity ?? 0.45), 0, 1);
      const radius = clamp(Number(ctx.params.radius ?? 12), 1, 40);
      if (intensity <= 0.02) return inLbl;

      const gBase = ctx.nextPad('ngb');
      const gGlow = ctx.nextPad('ngg');
      const gBlur = ctx.nextPad('ngbl');
      const gBaseFmt = ctx.nextPad('ngbf');
      const gOut = ctx.nextPad('ngo');
      const opacity = clamp(intensity * 0.75, 0.05, 0.9).toFixed(2);
      const en = ctx.enableExpr ? `:enable='${ctx.enableExpr}'` : '';
      ctx.pushFilter(`[${inLbl}]split=2[${gBase}][${gGlow}]`);
      ctx.pushFilter(
        `[${gGlow}]gblur=sigma=${clamp(radius * 0.7, 1, 30).toFixed(2)},eq=brightness=0.10,format=gbrp,setsar=1[${gBlur}]`
      );
      ctx.pushFilter(`[${gBase}]format=gbrp,setsar=1[${gBaseFmt}]`);
      ctx.pushFilter(
        `[${gBaseFmt}][${gBlur}]blend=all_mode=screen:all_opacity=${opacity}${en},format=yuv420p[${gOut}]`
      );
      return gOut;
    },
  },

  halftone: {
    id: 'halftone',
    version: '1.0.0',
    label: 'Halftone Dots',
    category: 'vfx',
    accent: 'border-pink-500/60',
    description: 'Semitonos procedurales (halftone) en RGB con paridad exacta en preview y FFmpeg.',
    inputs: [{ name: 'in', label: 'In', dataType: 'image', required: true }],
    outputs: [{ name: 'out', label: 'Out', dataType: 'image' }],
    params: halftoneSchema,
    defaultParams: defaultsFromSchema(halftoneSchema),
    capabilities: {
      gpu: false,
      tiled: true,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, ownerLabel = 'Halftone Dots') =>
      validateParamsBySchema(halftoneSchema, params, ownerLabel),
    applyCpu: (ctx) => {
      const inFrame = ctx.inputs.in;
      if (!inFrame) return;
      applyHalftoneRaster(
        inFrame,
        ctx.output,
        Number(ctx.params.intensity ?? 0.45),
        Number(ctx.params.dotSize ?? 8)
      );
    },
    compileFfmpeg: (ctx) => {
      const inLbl = ctx.inputs.in;
      if (!inLbl) throw new Error(`Falta entrada "in" en operador "${ctx.nodeLabel}".`);
      const intExpr = buildNodeParamTimeExpr(ctx.paramKeyframes, 'intensity', 'T', 0, 1);
      const dotExpr = buildNodeParamTimeExpr(ctx.paramKeyframes, 'dotSize', 'T', 3, 32);
      const en = ctx.enableExpr ? `:enable='${ctx.enableExpr}'` : '';

      if (intExpr || dotExpr) {
        const kExpr = `((${intExpr ?? clamp(Number(ctx.params.intensity ?? 0.45), 0, 1).toFixed(4)})*0.85)`;
        const freqExpr = `(6.283185/(${dotExpr ?? clamp(Number(ctx.params.dotSize ?? 8), 3, 32).toFixed(4)}))`;
        const factor = `(1-${kExpr}*(0.5-0.5*cos(X*${freqExpr})*cos(Y*${freqExpr})))`;
        const out = ctx.nextPad('nhfk');
        ctx.pushFilter(
          `[${inLbl}]format=gbrp,geq=r='clip(r(X,Y)*${factor},0,255)':g='clip(g(X,Y)*${factor},0,255)':b='clip(b(X,Y)*${factor},0,255)'${en},format=yuv420p[${out}]`
        );
        return out;
      }

      const intensity = clamp(Number(ctx.params.intensity ?? 0.45), 0, 1);
      if (intensity <= 0.01) return inLbl;
      const dotSize = clamp(Number(ctx.params.dotSize ?? 8), 3, 32);
      const freq = ((Math.PI * 2) / dotSize).toFixed(4);
      const k = (intensity * 0.85).toFixed(3);
      const factor = `(1-${k}*(0.5-0.5*cos(X*${freq})*cos(Y*${freq})))`;
      const out = ctx.nextPad('nhf');
      ctx.pushFilter(
        `[${inLbl}]format=gbrp,geq=r='clip(r(X,Y)*${factor},0,255)':g='clip(g(X,Y)*${factor},0,255)':b='clip(b(X,Y)*${factor},0,255)'${en},format=yuv420p[${out}]`
      );
      return out;
    },
  },

  mask: {
    id: 'mask',
    version: '1.0.0',
    label: 'Máscara 2D',
    category: 'composite',
    accent: 'border-fuchsia-500/60',
    description: 'Aplica una máscara rectangular o elíptica con suavizado gaussiano sobre la señal.',
    inputs: [{ name: 'in', label: 'In', dataType: 'image', required: true }],
    outputs: [{ name: 'out', label: 'Out', dataType: 'image' }],
    params: maskSchema,
    defaultParams: defaultsFromSchema(maskSchema),
    capabilities: {
      gpu: false,
      tiled: false,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, ownerLabel = 'Máscara 2D') =>
      validateParamsBySchema(maskSchema, params, ownerLabel),
    applyCpu: (ctx) => {
      const inFrame = ctx.inputs.in;
      if (!inFrame) return;
      applyMaskRaster(inFrame, ctx.output, {
        shape: ctx.params.shape === 'rectangle' ? 'rectangle' : 'ellipse',
        x: Number(ctx.params.x ?? 0.5),
        y: Number(ctx.params.y ?? 0.5),
        width: Number(ctx.params.width ?? 0.6),
        height: Number(ctx.params.height ?? 0.6),
        feather: Number(ctx.params.feather ?? 0.08),
        invert: Boolean(ctx.params.invert),
      });
    },
    compileFfmpeg: (ctx) => {
      const inLbl = ctx.inputs.in;
      if (!inLbl) throw new Error(`Falta entrada "in" en operador "${ctx.nodeLabel}".`);

      const shape = ctx.params.shape === 'rectangle' ? 'rectangle' : 'ellipse';
      const cx = clamp(Number(ctx.params.x ?? 0.5), 0, 1) * ctx.targetW;
      const cy = clamp(Number(ctx.params.y ?? 0.5), 0, 1) * ctx.targetH;
      const mw = Math.max(4, Math.round(clamp(Number(ctx.params.width ?? 0.6), 0.05, 1) * ctx.targetW));
      const mh = Math.max(4, Math.round(clamp(Number(ctx.params.height ?? 0.6), 0.05, 1) * ctx.targetH));
      const rx = Math.max(2, mw / 2);
      const ry = Math.max(2, mh / 2);
      const featherSigma =
        clamp(Number(ctx.params.feather ?? 0.08), 0, 0.4) * Math.min(ctx.targetW, ctx.targetH) * 0.35;
      const invert = Boolean(ctx.params.invert);

      const shapeChain: string[] = [
        `color=c=black:s=${ctx.targetW}x${ctx.targetH}:r=${ctx.targetFps}`,
        'trim=end_frame=1',
        'format=gray',
      ];
      if (shape === 'rectangle') {
        const x0 = Math.round(cx - mw / 2);
        const y0 = Math.round(cy - mh / 2);
        shapeChain.push(`drawbox=x=${x0}:y=${y0}:w=${mw}:h=${mh}:color=white:t=fill`);
      } else {
        shapeChain.push(
          `geq=lum='if(lte(pow((X-${cx.toFixed(1)})/${rx.toFixed(1)},2)+pow((Y-${cy.toFixed(1)})/${ry.toFixed(1)},2),1),255,0)'`
        );
      }
      if (invert) shapeChain.push('negate');
      if (featherSigma > 0.5) shapeChain.push(`gblur=sigma=${featherSigma.toFixed(2)}`);
      shapeChain.push(
        `loop=-1:size=1:start=0,setpts=N/${ctx.targetFps}/TB,trim=duration=${ctx.totalDurationSec.toFixed(3)},format=gray`
      );

      const maskPad = ctx.nextPad('nmk');
      const bgBlack = ctx.nextPad('nmkb');
      const srcAlpha = ctx.nextPad('nmks');
      const mergedAlpha = ctx.nextPad('nmka');
      const out = ctx.nextPad('nmko');
      const en = ctx.enableExpr ? `:enable='${ctx.enableExpr}'` : '';

      ctx.pushFilter(`${shapeChain.join(',')}[${maskPad}]`);
      ctx.pushFilter(
        `color=c=black:s=${ctx.targetW}x${ctx.targetH}:r=${ctx.targetFps}:d=${ctx.totalDurationSec.toFixed(3)},format=yuv420p[${bgBlack}]`
      );
      ctx.pushFilter(`[${inLbl}]format=yuva420p,setsar=1[${srcAlpha}]`);
      ctx.pushFilter(`[${srcAlpha}][${maskPad}]alphamerge[${mergedAlpha}]`);
      ctx.pushFilter(`[${bgBlack}][${mergedAlpha}]overlay=0:0:shortest=1${en}[${out}]`);
      return out;
    },
  },

  merge: {
    id: 'merge',
    version: '1.0.0',
    label: 'Merge Composite',
    category: 'composite',
    accent: 'border-emerald-500/60',
    description: 'Combina entrada de fondo (Bg) y primer plano (Fg) con modo de fusión y mezcla.',
    inputs: [
      { name: 'bg', label: 'Bg', dataType: 'image', required: true },
      { name: 'fg', label: 'Fg', dataType: 'image', required: false },
    ],
    outputs: [{ name: 'out', label: 'Out', dataType: 'image' }],
    params: mergeSchema,
    defaultParams: defaultsFromSchema(mergeSchema),
    capabilities: {
      gpu: false,
      tiled: true,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: false,
    },
    validateParams: (params, ownerLabel = 'Merge Composite') =>
      validateParamsBySchema(mergeSchema, params, ownerLabel),
    applyCpu: (ctx) => {
      applyMergeRaster(
        ctx.inputs.bg,
        ctx.inputs.fg,
        ctx.output,
        String(ctx.params.mode ?? 'over') as BlendMode2D,
        Number(ctx.params.mix ?? 0.75)
      );
    },
    compileFfmpeg: (ctx) => {
      const bgLbl = ctx.inputs.bg;
      if (!bgLbl) throw new Error(`Falta entrada "bg" en operador "${ctx.nodeLabel}".`);
      const fgLbl = ctx.inputs.fg;
      const mode = String(ctx.params.mode ?? 'over') as BlendMode2D;
      const mixExpr = buildNodeParamTimeExpr(ctx.paramKeyframes, 'mix', 'T', 0, 1);
      const mix = clamp(Number(ctx.params.mix ?? 0.75), 0, 1);
      return compileMergeFfmpeg(ctx, bgLbl, fgLbl, mode, mix, mixExpr);
    },
  },

  output: {
    id: 'output',
    version: '1.0.0',
    label: 'Output Viewer',
    category: 'io',
    accent: 'border-slate-500/60',
    description: 'Salida final hacia el monitor de previsualización y exportación.',
    inputs: [{ name: 'in', label: 'In', dataType: 'image', required: true }],
    outputs: [],
    params: [],
    defaultParams: {},
    capabilities: {
      gpu: false,
      tiled: true,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: false,
    },
    validateParams: () => [],
    applyCpu: (ctx) => {
      const inFrame = ctx.inputs.in;
      if (inFrame) {
        ctx.output.data.set(inFrame.data);
      }
    },
    compileFfmpeg: (ctx) => {
      const inLbl = ctx.inputs.in;
      if (!inLbl) throw new Error(`Falta entrada "in" en nodo Output "${ctx.nodeLabel}".`);
      const bgPad = ctx.nextPad('noutbg');
      const outPad = ctx.nextPad('noutfl');
      if (ctx.preferRgbOutput) {
        ctx.pushFilter(
          `color=c=black:s=${ctx.targetW}x${ctx.targetH}:r=${ctx.targetFps}:d=${ctx.totalDurationSec.toFixed(3)},format=rgba[${bgPad}]`
        );
        ctx.pushFilter(
          `[${bgPad}][${inLbl}]overlay=0:0:shortest=1:format=rgb,format=rgb24[${outPad}]`
        );
        return outPad;
      }
      ctx.pushFilter(
        `color=c=black:s=${ctx.targetW}x${ctx.targetH}:r=${ctx.targetFps}:d=${ctx.totalDurationSec.toFixed(3)},format=yuv420p[${bgPad}]`
      );
      ctx.pushFilter(`[${bgPad}][${inLbl}]overlay=0:0:shortest=1,format=yuv420p[${outPad}]`);
      return outPad;
    },
  },

  particles: {
    id: 'particles',
    version: '1.0.0',
    label: 'Partículas VFX',
    category: 'vfx',
    accent: 'border-orange-500/40',
    description:
      'Simulador de partículas determinista (PRNG Mulberry32, paso fijo 1/120s y caché de snapshots) con paridad exacta Preview ↔ FFmpeg.',
    inputs: [{ name: 'in', label: 'In', dataType: 'image', required: false }],
    outputs: [{ name: 'out', label: 'Out', dataType: 'image' }],
    params: particlesSchema,
    defaultParams: defaultsFromSchema(particlesSchema),
    capabilities: {
      gpu: false,
      tiled: false,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: true,
    },
    validateParams: (params, ownerLabel = 'Partículas VFX') =>
      validateParamsBySchema(particlesSchema, params, ownerLabel),
    applyCpu: (ctx) => {
      const fps = Math.max(1, Math.min(120, Math.round(ctx.fps ?? 30)));
      const frameIndex =
        ctx.frameIndex !== undefined
          ? Math.max(0, Math.round(ctx.frameIndex))
          : Math.max(0, Math.round((ctx.timeSec ?? 0) * fps));
      const seedKey = `${ctx.clipId ?? 'project'}:${ctx.nodeId ?? 'particles'}`;
      const rendered = renderParticlesFrame(
        ctx.params,
        frameIndex,
        ctx.width,
        ctx.height,
        fps,
        seedKey,
        ctx.inputs.in
      );
      ctx.output.data.set(rendered.data);
    },
    compileFfmpeg: (ctx) => {
      if (!ctx.addRawRgbaFrameSequence) {
        throw new Error(
          `El operador "${ctx.nodeLabel}" requiere soporte de secuencia raw RGBA8 en el compilador FFmpeg.`
        );
      }
      const fps = Math.max(1, Math.min(120, Math.round(ctx.targetFps)));
      const durationSec = Math.max(0.05, ctx.clipDurationSec ?? ctx.totalDurationSec);
      const totalFrames = Math.max(1, Math.ceil(durationSec * fps));
      const seedKey = `${ctx.clipId ?? 'project'}:${ctx.nodeId ?? 'particles'}`;
      const baseParams = ctx.params;
      const keyframes = ctx.paramKeyframes ?? [];

      const evalParamsAtFrame = (frameIndex: number): Record<string, number | string | boolean> => {
        if (keyframes.length === 0) return baseParams;
        const t = frameIndex / fps;
        const resolved = { ...baseParams };
        const keys = new Set(keyframes.map((k) => k.paramKey));
        for (const k of keys) {
          const matching = keyframes.filter((item) => item.paramKey === k);
          const fallback = typeof baseParams[k] === 'number' ? (baseParams[k] as number) : 0;
          resolved[k] = evaluateBezierKeyframeTrack(matching, t, fallback);
        }
        return resolved;
      };

      const { padLabel: partRgbaPad } = ctx.addRawRgbaFrameSequence({
        prefix: 'particles',
        width: ctx.targetW,
        height: ctx.targetH,
        fps,
        totalFrames,
        durationSec,
        renderFrame: (fIdx) =>
          renderParticlesFrame(
            evalParamsAtFrame(fIdx),
            fIdx,
            ctx.targetW,
            ctx.targetH,
            fps,
            seedKey
          ),
      });

      const inLabel = ctx.inputs.in;
      if (!inLabel) {
        const bgSolo = ctx.nextPad('part_sbg');
        const outSolo = ctx.nextPad('part_out');
        ctx.pushFilter(
          `color=c=black:s=${ctx.targetW}x${ctx.targetH}:r=${ctx.targetFps}:d=${ctx.totalDurationSec.toFixed(3)},format=rgba[${bgSolo}]`
        );
        ctx.pushFilter(
          `[${bgSolo}][${partRgbaPad}]overlay=0:0:eof_action=pass:shortest=1:format=rgb,format=rgba[${outSolo}]`
        );
        return outSolo;
      }

      const bgFmt = ctx.nextPad('part_bg');
      const fgFmt = ctx.nextPad('part_fg');
      const outPad = ctx.nextPad('part_ov');
      const en = ctx.enableExpr ? `:enable='${ctx.enableExpr}'` : '';
      ctx.pushFilter(`[${inLabel}]format=rgba,setsar=1[${bgFmt}]`);
      ctx.pushFilter(`[${partRgbaPad}]format=rgba,setsar=1[${fgFmt}]`);
      ctx.pushFilter(
        `[${bgFmt}][${fgFmt}]overlay=0:0:eof_action=pass:shortest=0:format=rgb${en},format=rgba[${outPad}]`
      );
      return outPad;
    },
  },

  scene_3d: {
    id: 'scene_3d',
    version: '1.0.0',
    label: 'Scene3D',
    category: 'vfx',
    accent: 'border-cyan-500/40',
    description:
      'Renderizador 3D determinista fotograma a fotograma (RGBA8 Rec.709 straight-alpha) con paridad exacta Preview ↔ FFmpeg.',
    inputs: [],
    outputs: [{ name: 'out', label: 'Out', dataType: 'image' }],
    params: scene3dSchema,
    defaultParams: defaultsFromSchema(scene3dSchema),
    capabilities: {
      gpu: false,
      tiled: false,
      cacheable: true,
      previewSupported: true,
      exportSupported: true,
      clipEffectSupported: false,
    },
    validateParams: (params, ownerLabel = 'Scene3D') =>
      validateParamsBySchema(scene3dSchema, params, ownerLabel),
    applyCpu: (ctx) => {
      const fps = Math.max(1, Math.min(120, Math.round(ctx.fps ?? 30)));
      const frameIndex =
        ctx.frameIndex !== undefined
          ? Math.max(0, Math.round(ctx.frameIndex))
          : Math.max(0, Math.round((ctx.timeSec ?? 0) * fps));

      const base3d: Scene3DState = {
        activeModelSource: ctx.scene3d?.activeModelSource ?? 'procedural_vehicle',
        modelName: ctx.scene3d?.modelName ?? 'Prototipo Vehículo GT',
        shaderMode: (typeof ctx.params.shaderMode === 'string'
          ? ctx.params.shaderMode
          : ctx.scene3d?.shaderMode ?? 'pbr') as ShaderMode3D,
        rotationY:
          typeof ctx.params.rotationY === 'number'
            ? ctx.params.rotationY
            : ctx.scene3d?.rotationY ?? 0.4,
        scale:
          typeof ctx.params.scale === 'number'
            ? ctx.params.scale
            : ctx.scene3d?.scale ?? 1,
        explodeAmount:
          typeof ctx.params.explodeAmount === 'number'
            ? ctx.params.explodeAmount
            : ctx.scene3d?.explodeAmount ?? 0,
        lightIntensity:
          typeof ctx.params.lightIntensity === 'number'
            ? ctx.params.lightIntensity
            : ctx.scene3d?.lightIntensity ?? 1.2,
        outlineWidth:
          typeof ctx.params.outlineWidth === 'number'
            ? ctx.params.outlineWidth
            : ctx.scene3d?.outlineWidth ?? 0.15,
        backgroundHex:
          typeof ctx.params.backgroundHex === 'string' &&
          /^#[0-9a-fA-F]{6}$/.test(ctx.params.backgroundHex)
            ? ctx.params.backgroundHex
            : ctx.scene3d?.backgroundHex ?? '#0B1120',
        reliefDepth: ctx.scene3d?.reliefDepth ?? 0.25,
        transparentBackground:
          typeof ctx.params.transparentBackground === 'boolean'
            ? ctx.params.transparentBackground
            : Boolean(ctx.scene3d?.transparentBackground),
        animRotationSpeedRadPerSec:
          typeof ctx.params.animRotationSpeedRadPerSec === 'number'
            ? ctx.params.animRotationSpeedRadPerSec
            : ctx.scene3d?.animRotationSpeedRadPerSec ?? 0.6,
      };

      const rendered = renderScene3DFrame(base3d, frameIndex, {
        width: ctx.width,
        height: ctx.height,
        fps,
        pixelFormat: 'RGBA8',
        colorSpace: 'rec709',
        alphaMode: 'straight',
      });

      const opacity = clamp(typeof ctx.params.opacity === 'number' ? ctx.params.opacity : 1, 0, 1);
      if (opacity < 0.999) {
        for (let i = 3; i < rendered.data.length; i += 4) {
          rendered.data[i] = Math.round(rendered.data[i] * opacity);
        }
      }
      ctx.output.data.set(rendered.data);
    },
    compileFfmpeg: (ctx) => {
      if (!ctx.addRawRgbaFrameSequence) {
        throw new Error(
          `El operador "${ctx.nodeLabel}" requiere soporte de secuencia raw RGBA8 en el compilador FFmpeg.`
        );
      }
      const fps = Math.max(1, Math.min(120, Math.round(ctx.targetFps)));
      const durationSec = Math.max(0.05, ctx.totalDurationSec);
      const totalFrames = Math.max(1, Math.ceil(durationSec * fps));
      const baseParams = ctx.params;
      const keyframes = ctx.paramKeyframes ?? [];

      const evalNum = (key: string, frameIndex: number, fallback: number): number => {
        const matching = keyframes.filter((k) => k.paramKey === key);
        if (matching.length === 0) {
          return typeof baseParams[key] === 'number' ? (baseParams[key] as number) : fallback;
        }
        return evaluateBezierKeyframeTrack(matching, frameIndex / fps, fallback);
      };

      const { padLabel } = ctx.addRawRgbaFrameSequence({
        prefix: 'scene3d',
        width: ctx.targetW,
        height: ctx.targetH,
        fps,
        totalFrames,
        durationSec,
        renderFrame: (fIdx) => {
          const st: Scene3DState = {
            activeModelSource: ctx.scene3d?.activeModelSource ?? 'procedural_vehicle',
            modelName: ctx.scene3d?.modelName ?? 'Prototipo Vehículo GT',
            shaderMode: (typeof baseParams.shaderMode === 'string'
              ? baseParams.shaderMode
              : ctx.scene3d?.shaderMode ?? 'pbr') as ShaderMode3D,
            rotationY: evalNum('rotationY', fIdx, ctx.scene3d?.rotationY ?? 0.4),
            scale: evalNum('scale', fIdx, ctx.scene3d?.scale ?? 1),
            explodeAmount: evalNum('explodeAmount', fIdx, ctx.scene3d?.explodeAmount ?? 0),
            lightIntensity: evalNum('lightIntensity', fIdx, ctx.scene3d?.lightIntensity ?? 1.2),
            outlineWidth:
              typeof baseParams.outlineWidth === 'number'
                ? baseParams.outlineWidth
                : ctx.scene3d?.outlineWidth ?? 0.15,
            backgroundHex:
              typeof baseParams.backgroundHex === 'string' &&
              /^#[0-9a-fA-F]{6}$/.test(baseParams.backgroundHex)
                ? baseParams.backgroundHex
                : ctx.scene3d?.backgroundHex ?? '#0B1120',
            reliefDepth: ctx.scene3d?.reliefDepth ?? 0.25,
            transparentBackground:
              typeof baseParams.transparentBackground === 'boolean'
                ? baseParams.transparentBackground
                : Boolean(ctx.scene3d?.transparentBackground),
            animRotationSpeedRadPerSec:
              typeof baseParams.animRotationSpeedRadPerSec === 'number'
                ? baseParams.animRotationSpeedRadPerSec
                : ctx.scene3d?.animRotationSpeedRadPerSec ?? 0.6,
          };
          const frame = renderScene3DFrame(st, fIdx, {
            width: ctx.targetW,
            height: ctx.targetH,
            fps,
            pixelFormat: 'RGBA8',
            colorSpace: 'rec709',
            alphaMode: 'straight',
          });
          const op = clamp(evalNum('opacity', fIdx, 1), 0, 1);
          if (op < 0.999) {
            for (let i = 3; i < frame.data.length; i += 4) {
              frame.data[i] = Math.round(frame.data[i] * op);
            }
          }
          return frame;
        },
      });

      const outPad = ctx.nextPad('s3d_out');
      ctx.pushFilter(`[${padLabel}]format=rgba,setsar=1[${outPad}]`);
      return outPad;
    },
  },
  ...VIDEO_EFFECT_LIBRARY_OPERATORS,
};

export function getOperator(id: string): OperatorDefinition | undefined {
  return (OPERATOR_REGISTRY as Record<string, OperatorDefinition | undefined>)[id];
}

export function listOperators(): OperatorDefinition[] {
  return Object.values(OPERATOR_REGISTRY);
}

export function listClipEffectOperators(): OperatorDefinition[] {
  return listOperators().filter(
    (op) =>
      op.capabilities.clipEffectSupported &&
      op.capabilities.previewSupported &&
      op.capabilities.exportSupported
  );
}

/**
 * An operator is considered fully operational only when BOTH preview and export are implemented.
 * Preview-only or export-only operators are explicitly flagged and blocked from silent mismatch.
 */
export function isOperatorFullySupported(id: string): boolean {
  const op = getOperator(id);
  if (!op) return false;
  return Boolean(
    op.capabilities.previewSupported &&
      op.capabilities.exportSupported &&
      op.applyCpu &&
      op.compileFfmpeg
  );
}

/**
 * Returns a human-readable warning whenever an operator lacks preview, export, or both.
 */
export function getOperatorCompatibilityWarning(id: string): string | null {
  const op = getOperator(id);
  if (!op) {
    return `Operador "${id}" no existe en el registro unificado (sin previsualización ni exportación).`;
  }
  const hasPreview = Boolean(op.capabilities.previewSupported && op.applyCpu);
  const hasExport = Boolean(op.capabilities.exportSupported && op.compileFfmpeg);
  if (hasPreview && hasExport) return null;
  if (hasPreview && !hasExport) {
    return `El operador "${op.label}" solo existe en previsualización y no tiene compilador FFmpeg: bloqueado en exportación.`;
  }
  if (!hasPreview && hasExport) {
    return `El operador "${op.label}" solo existe en exportación y no tiene implementación de previsualización: bloqueado.`;
  }
  return op.description;
}

export function validateOperatorParams(
  id: string,
  params: Record<string, number | string | boolean>,
  ownerLabel?: string
): string[] {
  const op = getOperator(id);
  if (!op) return [`Operador desconocido: "${id}".`];
  return op.validateParams(params, ownerLabel ?? op.label);
}

export function buildEffectDefaultParams(
  type: string
): Record<string, number | string | boolean> {
  const op = getOperator(type);
  if (!op) return {};
  return { ...op.defaultParams };
}

/**
 * Expands a clip's conventional EffectInstance[] stack into an equivalent NodeGraph
 * using the exact same operator definitions and parameter values.
 */
export function convertEffectsChainToNodeGraph(
  effects: EffectInstance[],
  inputLabel = 'Entrada Clip'
): NodeGraph {
  const nodes: CompositorNode[] = [
    {
      id: 'fx_in',
      kind: 'media_in',
      label: inputLabel,
      x: 32,
      y: 120,
      enabled: true,
      params: { source: 'timeline', mediaId: '' },
    },
  ];
  const edges: CompositorEdge[] = [];
  let prevId = 'fx_in';
  let nextX = 230;
  let edgeSeq = 0;

  for (let i = 0; i < effects.length; i++) {
    const eff = effects[i];
    const op = getOperator(eff.type);
    if (!op) continue;
    const nodeId = `fx_${i + 1}_${eff.type}`;
    nodes.push({
      id: nodeId,
      kind: op.id,
      label: op.label,
      x: nextX,
      y: 120,
      enabled: eff.enabled,
      params: { ...op.defaultParams, ...eff.params },
    });
    edges.push({
      id: `fx_e_${++edgeSeq}`,
      fromNodeId: prevId,
      fromPort: 'out',
      toNodeId: nodeId,
      toPort: op.inputs[0]?.name ?? 'in',
    });
    prevId = nodeId;
    nextX += 200;
  }

  nodes.push({
    id: 'fx_out',
    kind: 'output',
    label: 'Salida Efectos',
    x: nextX,
    y: 120,
    enabled: true,
    params: {},
  });
  edges.push({
    id: `fx_e_${++edgeSeq}`,
    fromNodeId: prevId,
    fromPort: 'out',
    toNodeId: 'fx_out',
    toPort: 'in',
  });

  return { enabled: true, nodes, edges };
}

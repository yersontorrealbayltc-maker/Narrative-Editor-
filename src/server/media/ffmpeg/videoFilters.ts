import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { getBuiltinCubeLutText } from '../../../core/color/cubeLut';
import {
  bakeProColorGradingToCubeText,
  computeProColorGradingSignature,
  hasActiveProColorGrading,
  rasterizePowerWindowAlpha,
} from '../../../core/color/proColorGrading';
import { compileCompositorGraph } from '../../../core/compositor/nodeGraph';
import {
  buildPiecewiseKeyframeFfmpegExpr,
  clamp,
  computeFitDimensions,
  doesAdjustmentAffectTrack,
  evaluateClipParityState,
  resolveClipTransitionWindows,
  type EvaluatedParityColor,
} from '../../../core/editing/evaluation';
import {
  evaluateAndCoupleLayerMask,
  isMaskDynamic,
  rasterizeLayerMaskAlpha,
} from '../../../core/editing/maskEngine';
import {
  isShapeLayerAnimated,
  renderShapeLayerFrame,
} from '../../../core/mograph';
import {
  buildTrackCoupledTransformFfmpegExprs,
  findMotionTrackById,
  resolveTrackedPowerWindow,
} from '../../../core/tracking';

type EvaluatedClipParityState = ReturnType<typeof evaluateClipParityState>;
import {
  compileColorGradeFfmpeg,
  compileMergeFfmpeg,
  getOperator,
  getOperatorCompatibilityWarning,
  isOperatorFullySupported,
  OPERATOR_REGISTRY,
  validateOperatorParams,
  type FfmpegOperatorContext,
} from '../../../core/operators';
import type {
  BlendMode2D,
  EffectInstance,
  LayerMaskConfig,
  Lut3DConfig,
  MediaAsset,
  MotionTrack,
  NodeGraph,
  NodeParamKeyframe,
  ProColorGradingConfig,
  Scene3DState,
  TimelineClip,
  TimelineTrack,
} from '../../../core/types';
import { resolveWithinRealpathSync } from '../../security/paths';

export interface FfmpegBuilderState {
  inputArgs: string[];
  filterSteps: string[];
  inputIndex: number;
  stepSeq: number;
  videoStepIndex: number;
  projectDir: string;
  assetMap: Map<string, MediaAsset>;
  targetW: number;
  targetH: number;
  targetFps: number;
  totalDurationSec: number;
  motionTracks?: MotionTrack[];
  scene3d?: Scene3DState;
  tempCacheFiles?: string[];
}

export function nextPad(state: FfmpegBuilderState, prefix = 'vf'): string {
  return `${prefix}_${++state.stepSeq}`;
}

function findFontFile(family: 'Sans' | 'Sans Bold' | 'Mono'): string | null {
  const candidates: Record<'Sans' | 'Sans Bold' | 'Mono', string[]> = {
    Sans: [
      '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
      '/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf',
      'C:\\Windows\\Fonts\\arial.ttf',
    ],
    'Sans Bold': [
      '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
      '/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf',
      'C:\\Windows\\Fonts\\arialbd.ttf',
    ],
    Mono: [
      '/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf',
      '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf',
      'C:\\Windows\\Fonts\\consola.ttf',
    ],
  };

  for (const p of candidates[family]) {
    if (existsSync(p)) return p;
  }
  return null;
}

function escapeDrawtext(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/%/g, '\\%')
    .replace(/\n/g, ' ');
}

function hexToFfmpegColor(hex: string, opacity = 1): string {
  const clean = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex : '#FFFFFF';
  return `${clean}@${Math.max(0, Math.min(1, opacity)).toFixed(2)}`;
}

function escapeFfmpegFilterPath(absPath: string): string {
  return absPath.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

function resolveCubeLutFfmpegPath(projectDir: string, lut?: Lut3DConfig): string | null {
  if (!lut || lut.intensity <= 0.01) return null;
  if (lut.source === 'preset') {
    if (!lut.presetId) return null;
    const text = getBuiltinCubeLutText(lut.presetId);
    if (!text) return null;
    const cacheDir = resolveWithinRealpathSync(projectDir, 'cache');
    if (!existsSync(cacheDir)) {
      mkdirSync(cacheDir, { recursive: true });
    }
    const targetPath = resolveWithinRealpathSync(projectDir, 'cache', `lut_${lut.presetId}.cube`);
    if (!existsSync(targetPath)) {
      const tmpPath = `${targetPath}.${process.pid}.tmp`;
      writeFileSync(tmpPath, text, 'utf8');
      renameSync(tmpPath, targetPath);
    }
    return targetPath;
  }
  if (lut.source === 'file' && lut.relativePath) {
    const absPath = resolveWithinRealpathSync(projectDir, lut.relativePath);
    if (!existsSync(absPath)) {
      throw new Error(`No se encontró el archivo LUT .cube: ${lut.relativePath}`);
    }
    return absPath;
  }
  return null;
}

function resolveProGradingCubeFfmpegPath(
  projectDir: string,
  pro: ProColorGradingConfig
): string {
  const sig = computeProColorGradingSignature(pro);
  const cacheDir = resolveWithinRealpathSync(projectDir, 'cache');
  if (!existsSync(cacheDir)) {
    mkdirSync(cacheDir, { recursive: true });
  }
  const targetPath = resolveWithinRealpathSync(projectDir, 'cache', `prograde_${sig}.cube`);
  if (!existsSync(targetPath)) {
    const cubeText = bakeProColorGradingToCubeText(pro, 33, `NarrativeProGrade_${sig}`);
    const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmpPath, cubeText, 'utf8');
    renameSync(tmpPath, targetPath);
  }
  return targetPath;
}

function appendProColorGradingSteps(
  state: FfmpegBuilderState,
  inLabel: string,
  pro: ProColorGradingConfig,
  enableExpr?: string,
  frameW?: number,
  frameH?: number,
  timing?: { clipStartSec: number; clipDurationSec: number; isTimelineTimed?: boolean }
): string {
  if (!hasActiveProColorGrading(pro)) return inLabel;
  const en = enableExpr ? `:enable='${enableExpr}'` : '';
  const cubeAbsPath = resolveProGradingCubeFfmpegPath(state.projectDir, pro);
  const escapedCube = escapeFfmpegFilterPath(cubeAbsPath);

  let curr = inLabel;
  if (pro.powerWindow.enabled) {
    const pwW = Math.max(2, Math.round(frameW ?? state.targetW));
    const pwH = Math.max(2, Math.round(frameH ?? state.targetH));
    const masksDir = resolveWithinRealpathSync(state.projectDir, 'cache', 'masks');
    mkdirSync(masksDir, { recursive: true });
    const pwFileName = `pw_${process.pid}_${Date.now()}_${++state.stepSeq}.gray`;
    const pwAbsPath = resolveWithinRealpathSync(state.projectDir, 'cache', 'masks', pwFileName);
    if (!state.tempCacheFiles) state.tempCacheFiles = [];
    state.tempCacheFiles.push(pwAbsPath);

    const linkedTrack =
      pro.powerWindow.trackLink?.enabled
        ? findMotionTrackById(state.motionTracks, pro.powerWindow.trackLink.trackId)
        : null;
    const isTrackedDynamic = Boolean(linkedTrack && linkedTrack.keyframes.length >= 2);

    const basePad = nextPad(state, 'pwb');
    const gradeSrcPad = nextPad(state, 'pwg');
    const gradedPad = nextPad(state, 'pwgd');
    const baseFmtPad = nextPad(state, 'pwbf');
    const maskPad = nextPad(state, 'pwm');
    const mergedPad = nextPad(state, 'pwma');
    const outPad = nextPad(state, 'pwo');

    if (isTrackedDynamic) {
      const rasterW = pwW > 640 ? 640 : pwW;
      const rasterH =
        pwW > 640
          ? Math.max(2, Math.round((pwH * (rasterW / pwW)) / 2) * 2)
          : pwH;
      const streamDurSec = timing?.isTimelineTimed
        ? state.totalDurationSec
        : Math.max(0.1, timing?.clipDurationSec ?? state.totalDurationSec);
      const startSec = timing?.isTimelineTimed ? 0 : timing?.clipStartSec ?? 0;
      const totalFrames = Math.max(2, Math.ceil(streamDurSec * state.targetFps) + 1);
      const frameBytes = rasterW * rasterH;
      const outBuf = Buffer.allocUnsafe(frameBytes * totalFrames);

      let prevSig = '';
      let prevOffset = -1;
      for (let f = 0; f < totalFrames; f++) {
        const timelineT = startSec + f / state.targetFps;
        const resolvedPw = resolveTrackedPowerWindow(
          pro.powerWindow,
          state.motionTracks,
          timelineT
        );
        const sig = `${resolvedPw.x.toFixed(4)}:${resolvedPw.y.toFixed(4)}:${resolvedPw.width.toFixed(4)}:${resolvedPw.height.toFixed(4)}:${resolvedPw.rotationDeg.toFixed(2)}`;
        const dstOffset = f * frameBytes;
        if (sig === prevSig && prevOffset >= 0) {
          outBuf.copy(outBuf, dstOffset, prevOffset, prevOffset + frameBytes);
        } else {
          const alphaBytes = rasterizePowerWindowAlpha(rasterW, rasterH, resolvedPw);
          outBuf.set(alphaBytes, dstOffset);
          prevSig = sig;
          prevOffset = dstOffset;
        }
      }
      writeFileSync(pwAbsPath, outBuf);

      const mIdx = state.inputIndex++;
      state.inputArgs.push(
        '-f',
        'rawvideo',
        '-pix_fmt',
        'gray',
        '-s',
        `${rasterW}x${rasterH}`,
        '-r',
        String(state.targetFps),
        '-i',
        pwAbsPath
      );

      const scaleStep =
        rasterW !== pwW || rasterH !== pwH ? `scale=${pwW}:${pwH}:flags=bilinear,` : '';
      state.filterSteps.push(`[${curr}]split=2[${basePad}][${gradeSrcPad}]`);
      state.filterSteps.push(`[${basePad}]format=yuv420p,setsar=1[${baseFmtPad}]`);
      state.filterSteps.push(
        `[${gradeSrcPad}]lut3d=file='${escapedCube}':interp=trilinear,format=yuva420p,setsar=1[${gradedPad}]`
      );
      state.filterSteps.push(
        `[${mIdx}:v]${scaleStep}setpts=N/${state.targetFps}/TB,trim=duration=${streamDurSec.toFixed(3)},format=gray[${maskPad}]`
      );
      state.filterSteps.push(
        `[${gradedPad}][${maskPad}]alphamerge=eof_action=repeat:repeatlast=1[${mergedPad}]`
      );
      state.filterSteps.push(
        `[${baseFmtPad}][${mergedPad}]overlay=0:0:eof_action=pass${en},format=yuv420p[${outPad}]`
      );
      curr = outPad;
    } else {
      const resolvedPw = resolveTrackedPowerWindow(
        pro.powerWindow,
        state.motionTracks,
        timing?.clipStartSec ?? 0
      );
      const alphaBytes = rasterizePowerWindowAlpha(pwW, pwH, resolvedPw);
      writeFileSync(pwAbsPath, alphaBytes);

      const mIdx = state.inputIndex++;
      state.inputArgs.push(
        '-f',
        'rawvideo',
        '-pix_fmt',
        'gray',
        '-s',
        `${pwW}x${pwH}`,
        '-r',
        String(state.targetFps),
        '-i',
        pwAbsPath
      );

      state.filterSteps.push(`[${curr}]split=2[${basePad}][${gradeSrcPad}]`);
      state.filterSteps.push(`[${basePad}]format=yuv420p,setsar=1[${baseFmtPad}]`);
      state.filterSteps.push(
        `[${gradeSrcPad}]lut3d=file='${escapedCube}':interp=trilinear,format=yuva420p,setsar=1[${gradedPad}]`
      );
      state.filterSteps.push(`[${mIdx}:v]trim=end_frame=1,format=gray[${maskPad}]`);
      state.filterSteps.push(
        `[${gradedPad}][${maskPad}]alphamerge=eof_action=repeat:repeatlast=1[${mergedPad}]`
      );
      state.filterSteps.push(
        `[${baseFmtPad}][${mergedPad}]overlay=0:0:eof_action=pass${en},format=yuv420p[${outPad}]`
      );
      curr = outPad;
    }
  } else {
    const outPad = nextPad(state, 'pg');
    state.filterSteps.push(
      `[${curr}]lut3d=file='${escapedCube}':interp=trilinear${en},format=yuv420p[${outPad}]`
    );
    curr = outPad;
  }

  if (pro.colorSpace.enabled) {
    let setparamsExpr: string | null = null;
    if (pro.colorSpace.outputSpace === 'rec2020') {
      setparamsExpr = 'setparams=color_primaries=bt2020:color_trc=bt2020-10:colorspace=bt2020nc';
    } else if (pro.colorSpace.outputSpace === 'rec709') {
      setparamsExpr = 'setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709';
    } else if (pro.colorSpace.outputSpace === 'srgb') {
      setparamsExpr = 'setparams=color_primaries=bt709:color_trc=iec61966-2-1:colorspace=bt709';
    }
    if (setparamsExpr) {
      const cstPad = nextPad(state, 'cst');
      state.filterSteps.push(`[${curr}]${setparamsExpr}[${cstPad}]`);
      curr = cstPad;
    }
  }

  return curr;
}

export function createFfmpegOperatorContext(
  state: FfmpegBuilderState,
  opts: {
    nodeId?: string;
    clipId?: string;
    nodeLabel: string;
    params: Record<string, number | string | boolean>;
    paramKeyframes?: NodeParamKeyframe[];
    inputs: Record<string, string | undefined>;
    baseTimelineLabel: string;
    enableExpr?: string;
    frameW?: number;
    frameH?: number;
    clipStartSec?: number;
    clipDurationSec?: number;
    preferRgbOutput?: boolean;
  }
): FfmpegOperatorContext {
  return {
    nodeId: opts.nodeId,
    clipId: opts.clipId,
    nodeLabel: opts.nodeLabel,
    params: opts.params,
    paramKeyframes: opts.paramKeyframes,
    inputs: opts.inputs,
    enableExpr: opts.enableExpr,
    baseTimelineLabel: opts.baseTimelineLabel,
    targetW: opts.frameW ?? state.targetW,
    targetH: opts.frameH ?? state.targetH,
    targetFps: state.targetFps,
    totalDurationSec: state.totalDurationSec,
    clipStartSec: opts.clipStartSec,
    clipDurationSec: opts.clipDurationSec,
    scene3d: state.scene3d,
    preferRgbOutput: opts.preferRgbOutput,
    nextPad: (prefix) => nextPad(state, prefix),
    pushFilter: (filterStep) => state.filterSteps.push(filterStep),
    addMediaInput: (mediaId) => {
      const asset = state.assetMap.get(mediaId);
      if (!asset || !asset.hasVideo) {
        throw new Error(
          `El operador "${opts.nodeLabel}" referencia un recurso multimedia inválido o sin vídeo.`
        );
      }
      const absPath = resolveWithinRealpathSync(state.projectDir, asset.relativePath);
      const inputIndex = state.inputIndex++;
      if (asset.kind === 'image') {
        state.inputArgs.push('-loop', '1', '-t', state.totalDurationSec.toFixed(3), '-i', absPath);
      } else {
        state.inputArgs.push(
          '-stream_loop',
          '-1',
          '-t',
          state.totalDurationSec.toFixed(3),
          '-i',
          absPath
        );
      }
      return { inputIndex, asset };
    },
    addRawRgbaFrameSequence: (req) => {
      const w = Math.max(2, Math.round(req.width));
      const h = Math.max(2, Math.round(req.height));
      const fps = Math.max(1, Math.min(120, Math.round(req.fps)));
      const totalFrames = req.isStaticSingleFrame ? 1 : Math.max(1, Math.round(req.totalFrames));
      const frameBytes = w * h * 4;
      const vfxDir = resolveWithinRealpathSync(state.projectDir, 'cache', 'vfx');
      mkdirSync(vfxDir, { recursive: true });
      const fileName = `${req.prefix}_${process.pid}_${Date.now()}_${++state.stepSeq}.rgba`;
      const absPath = resolveWithinRealpathSync(state.projectDir, 'cache', 'vfx', fileName);
      if (!state.tempCacheFiles) state.tempCacheFiles = [];
      state.tempCacheFiles.push(absPath);

      const outBuf = Buffer.allocUnsafe(frameBytes * totalFrames);
      for (let f = 0; f < totalFrames; f++) {
        const frame = req.renderFrame(f);
        if (frame.data.byteLength !== frameBytes) {
          throw new Error(
            `Tamaño de buffer RGBA8 inesperado en ${req.prefix}: ${frame.data.byteLength} vs ${frameBytes}.`
          );
        }
        outBuf.set(frame.data, f * frameBytes);
      }
      writeFileSync(absPath, outBuf);

      const inputIndex = state.inputIndex++;
      state.inputArgs.push(
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgba',
        '-s',
        `${w}x${h}`,
        '-r',
        String(fps),
        '-i',
        absPath
      );

      const padLabel = nextPad(state, req.prefix.slice(0, 6));
      if (req.isStaticSingleFrame) {
        state.filterSteps.push(
          `[${inputIndex}:v]loop=-1:size=1:start=0,setpts=N/${fps}/TB,trim=duration=${req.durationSec.toFixed(3)},format=rgba,setsar=1[${padLabel}]`
        );
      } else {
        state.filterSteps.push(
          `[${inputIndex}:v]setpts=N/${fps}/TB,trim=duration=${req.durationSec.toFixed(3)},format=rgba,setsar=1[${padLabel}]`
        );
      }
      return { inputIndex, padLabel };
    },
  };
}

export function appendClipEffectsSteps(
  state: FfmpegBuilderState,
  inLabel: string,
  effects: EffectInstance[],
  ownerName: string,
  enableExpr?: string,
  frameW?: number,
  frameH?: number,
  clipMeta?: { clipId?: string; clipStartSec?: number; clipDurationSec?: number }
): string {
  let curr = inLabel;
  for (const eff of effects) {
    if (!eff.enabled) continue;
    const op = getOperator(eff.type);
    const compatWarn = getOperatorCompatibilityWarning(eff.type);
    if (
      !op ||
      !op.capabilities.clipEffectSupported ||
      !isOperatorFullySupported(eff.type) ||
      !op.compileFfmpeg ||
      compatWarn
    ) {
      throw new Error(
        compatWarn ??
          `No se puede exportar el clip "${ownerName}": contiene efectos no soportados como efecto de clip ("${eff.type}").`
      );
    }
    const mergedParams = { ...op.defaultParams, ...eff.params };
    const paramErrs = validateOperatorParams(eff.type, mergedParams, `${ownerName} (${op.label})`);
    if (paramErrs.length > 0) {
      throw new Error(paramErrs[0]);
    }
    const ctx = createFfmpegOperatorContext(state, {
      nodeId: eff.id,
      clipId: clipMeta?.clipId,
      nodeLabel: `${ownerName} · ${op.label}`,
      params: mergedParams,
      inputs: { in: curr },
      baseTimelineLabel: curr,
      enableExpr,
      frameW,
      frameH,
      clipStartSec: clipMeta?.clipStartSec,
      clipDurationSec: clipMeta?.clipDurationSec,
    });
    curr = op.compileFfmpeg(ctx);
  }
  return curr;
}

export function appendColorAndEffectSteps(
  state: FfmpegBuilderState,
  inLabel: string,
  cc: EvaluatedParityColor | null,
  enableExpr?: string,
  frameW?: number,
  frameH?: number,
  timing?: { clipStartSec: number; clipDurationSec: number; isTimelineTimed?: boolean }
): string {
  if (!cc) return inLabel;
  const en = enableExpr ? `:enable='${enableExpr}'` : '';
  let curr = compileColorGradeFfmpeg(
    createFfmpegOperatorContext(state, {
      nodeLabel: 'Color Grade',
      params: {},
      inputs: { in: inLabel },
      baseTimelineLabel: inLabel,
      enableExpr,
    }),
    inLabel,
    {
      brightness: cc.brightness,
      exposure: cc.exposure,
      contrast: cc.contrast,
      saturation: cc.saturation,
      temperature: cc.temperature,
      lift: cc.lift,
      gamma: cc.gamma,
      gain: cc.gain,
    }
  );

  if (cc.proGrading && hasActiveProColorGrading(cc.proGrading)) {
    curr = appendProColorGradingSteps(
      state,
      curr,
      cc.proGrading,
      enableExpr,
      frameW,
      frameH,
      timing
    );
  }

  const lutAbsPath = resolveCubeLutFfmpegPath(state.projectDir, cc.lut3d);
  if (lutAbsPath && cc.lut3d) {
    const escapedLut = escapeFfmpegFilterPath(lutAbsPath);
    const lutMix = clamp(cc.lut3d.intensity, 0, 1);
    if (lutMix >= 0.99) {
      const lOut = nextPad(state, 'lut');
      state.filterSteps.push(
        `[${curr}]lut3d=file='${escapedLut}':interp=trilinear${en},format=yuv420p[${lOut}]`
      );
      curr = lOut;
    } else {
      const lBase = nextPad(state, 'lb');
      const lLut = nextPad(state, 'll');
      const lLutDone = nextPad(state, 'lld');
      const lBaseFmt = nextPad(state, 'lbf');
      const lOut = nextPad(state, 'lout');
      state.filterSteps.push(`[${curr}]split=2[${lBase}][${lLut}]`);
      state.filterSteps.push(
        `[${lLut}]lut3d=file='${escapedLut}':interp=trilinear,format=yuv420p,setsar=1[${lLutDone}]`
      );
      state.filterSteps.push(`[${lBase}]format=yuv420p,setsar=1[${lBaseFmt}]`);
      state.filterSteps.push(
        `[${lBaseFmt}][${lLutDone}]blend=all_mode=normal:all_opacity=${lutMix.toFixed(2)}${en}[${lOut}]`
      );
      curr = lOut;
    }
  }

  if (cc.blur > 0.1) {
    curr = OPERATOR_REGISTRY.blur.compileFfmpeg!(
      createFfmpegOperatorContext(state, {
        nodeLabel: 'Blur',
        params: { radius: cc.blur },
        inputs: { in: curr },
        baseTimelineLabel: curr,
        enableExpr,
      })
    );
  }
  if (cc.sharpen > 0.02) {
    curr = OPERATOR_REGISTRY.sharpen.compileFfmpeg!(
      createFfmpegOperatorContext(state, {
        nodeLabel: 'Sharpen',
        params: { amount: cc.sharpen },
        inputs: { in: curr },
        baseTimelineLabel: curr,
        enableExpr,
      })
    );
  }
  if (cc.vignette > 0.02) {
    curr = OPERATOR_REGISTRY.vignette.compileFfmpeg!(
      createFfmpegOperatorContext(state, {
        nodeLabel: 'Vignette',
        params: { intensity: cc.vignette },
        inputs: { in: curr },
        baseTimelineLabel: curr,
        enableExpr,
      })
    );
  }
  if (cc.glow > 0.02) {
    curr = OPERATOR_REGISTRY.glow.compileFfmpeg!(
      createFfmpegOperatorContext(state, {
        nodeLabel: 'Glow',
        params: { intensity: cc.glow, radius: 12 },
        inputs: { in: curr },
        baseTimelineLabel: curr,
        enableExpr,
      })
    );
  }
  if (cc.halftone > 0.01) {
    curr = OPERATOR_REGISTRY.halftone.compileFfmpeg!(
      createFfmpegOperatorContext(state, {
        nodeLabel: 'Halftone',
        params: { intensity: cc.halftone, dotSize: 8 },
        inputs: { in: curr },
        baseTimelineLabel: curr,
        enableExpr,
      })
    );
  }

  return curr;
}

export interface MaskPadBuildOptions {
  width?: number;
  height?: number;
  clipStartSec?: number;
  clipDurationSec?: number;
}

export function buildMaskSourcePad(
  state: FfmpegBuilderState,
  mask: LayerMaskConfig,
  options?: MaskPadBuildOptions
): string {
  const targetW = options?.width ?? state.targetW;
  const targetH = options?.height ?? state.targetH;
  const { targetFps, totalDurationSec } = state;
  const clipStartSec = options?.clipStartSec ?? 0;
  const clipDurationSec = options?.clipDurationSec ?? totalDurationSec;

  const isDynamic = isMaskDynamic(mask, state.motionTracks);
  const hasRotation = Math.abs(mask.rotationDeg ?? 0) > 0.05;
  const needsRasterStream =
    mask.shape === 'bezier' ||
    hasRotation ||
    isDynamic ||
    Boolean(mask.keyframes && mask.keyframes.length > 0) ||
    Boolean(mask.trackLink?.enabled);

  if (needsRasterStream) {
    const masksDir = resolveWithinRealpathSync(state.projectDir, 'cache', 'masks');
    mkdirSync(masksDir, { recursive: true });
    const maskFileName = `mask_${process.pid}_${Date.now()}_${++state.stepSeq}.gray`;
    const maskAbsPath = resolveWithinRealpathSync(state.projectDir, 'cache', 'masks', maskFileName);
    if (!state.tempCacheFiles) state.tempCacheFiles = [];
    state.tempCacheFiles.push(maskAbsPath);

    if (isDynamic) {
      // Cap raster size for multi-frame keyframed/tracked masks to keep export fast & memory-bounded
      const rasterW = targetW > 640 ? 640 : targetW;
      const rasterH =
        targetW > 640
          ? Math.max(2, Math.round((targetH * (rasterW / targetW)) / 2) * 2)
          : targetH;
      const frameBytes = rasterW * rasterH;
      const totalFrames = Math.max(2, Math.ceil(totalDurationSec * targetFps) + 1);
      const outBuf = Buffer.allocUnsafe(frameBytes * totalFrames);

      let prevSig = '';
      let prevFrameOffset = -1;
      for (let f = 0; f < totalFrames; f++) {
        const timelineT = f / targetFps;
        const localT = clamp(timelineT - clipStartSec, 0, Math.max(0.01, clipDurationSec));
        const evaluated = evaluateAndCoupleLayerMask(
          mask,
          localT,
          timelineT,
          state.motionTracks
        );
        const sig = `${evaluated.shape}:${evaluated.x.toFixed(4)}:${evaluated.y.toFixed(4)}:${evaluated.width.toFixed(4)}:${evaluated.height.toFixed(4)}:${evaluated.rotationDeg.toFixed(2)}:${evaluated.feather.toFixed(4)}:${evaluated.shape === 'bezier' ? evaluated.points.map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)},${(p.handleInX ?? p.x).toFixed(2)},${(p.handleOutX ?? p.x).toFixed(2)}`).join('|') : ''}`;
        const dstOffset = f * frameBytes;
        if (sig === prevSig && prevFrameOffset >= 0) {
          outBuf.copy(outBuf, dstOffset, prevFrameOffset, prevFrameOffset + frameBytes);
        } else {
          const alpha = rasterizeLayerMaskAlpha(evaluated, rasterW, rasterH);
          outBuf.set(alpha, dstOffset);
          prevSig = sig;
          prevFrameOffset = dstOffset;
        }
      }
      writeFileSync(maskAbsPath, outBuf);

      const mIdx = state.inputIndex++;
      state.inputArgs.push(
        '-f',
        'rawvideo',
        '-pix_fmt',
        'gray',
        '-s',
        `${rasterW}x${rasterH}`,
        '-r',
        String(targetFps),
        '-i',
        maskAbsPath
      );
      const maskPad = nextPad(state, 'mska');
      const scaleStep =
        rasterW !== targetW || rasterH !== targetH
          ? `scale=${targetW}:${targetH}:flags=bilinear,`
          : '';
      state.filterSteps.push(
        `[${mIdx}:v]${scaleStep}setpts=N/${targetFps}/TB,trim=duration=${totalDurationSec.toFixed(3)},format=gray[${maskPad}]`
      );
      return maskPad;
    }

    // Static Bézier / rotated / single-keyframe mask: write 1 raster frame and loop in filtergraph
    const evaluated = evaluateAndCoupleLayerMask(mask, 0, clipStartSec, state.motionTracks);
    const alpha = rasterizeLayerMaskAlpha(evaluated, targetW, targetH);
    writeFileSync(maskAbsPath, alpha);

    const mIdx = state.inputIndex++;
    state.inputArgs.push(
      '-f',
      'rawvideo',
      '-pix_fmt',
      'gray',
      '-s',
      `${targetW}x${targetH}`,
      '-r',
      String(targetFps),
      '-i',
      maskAbsPath
    );
    const maskPad = nextPad(state, 'mskb');
    state.filterSteps.push(
      `[${mIdx}:v]loop=-1:size=1:start=0,setpts=N/${targetFps}/TB,trim=duration=${totalDurationSec.toFixed(3)},format=gray[${maskPad}]`
    );
    return maskPad;
  }

  // Static geometric rectangle / ellipse fast path
  const cx = clamp(mask.x, 0, 1) * targetW;
  const cy = clamp(mask.y, 0, 1) * targetH;
  const mw = Math.max(4, Math.round(clamp(mask.width, 0.05, 1) * targetW));
  const mh = Math.max(4, Math.round(clamp(mask.height, 0.05, 1) * targetH));
  const rx = Math.max(2, mw / 2);
  const ry = Math.max(2, mh / 2);
  const featherSigma = clamp(mask.feather, 0, 0.4) * Math.min(targetW, targetH) * 0.35;

  const shapeChain: string[] = [
    `color=c=black:s=${targetW}x${targetH}:r=${targetFps}`,
    'trim=end_frame=1',
    'format=gray',
  ];

  if (mask.shape === 'rectangle') {
    const x0 = Math.round(cx - mw / 2);
    const y0 = Math.round(cy - mh / 2);
    shapeChain.push(`drawbox=x=${x0}:y=${y0}:w=${mw}:h=${mh}:color=white:t=fill`);
  } else {
    shapeChain.push(
      `geq=lum='if(lte(pow((X-${cx.toFixed(1)})/${rx.toFixed(1)},2)+pow((Y-${cy.toFixed(1)})/${ry.toFixed(1)},2),1),255,0)'`
    );
  }

  if (mask.invert) {
    shapeChain.push('negate');
  }
  if (featherSigma > 0.5) {
    shapeChain.push(`gblur=sigma=${featherSigma.toFixed(2)}`);
  }
  shapeChain.push(
    `loop=-1:size=1:start=0,setpts=N/${targetFps}/TB,trim=duration=${totalDurationSec.toFixed(3)},format=gray`
  );

  const maskPad = nextPad(state, 'msk');
  state.filterSteps.push(`${shapeChain.join(',')}[${maskPad}]`);
  return maskPad;
}

export function appendCompositePairSteps(
  state: FfmpegBuilderState,
  bgLabel: string,
  fgLabel: string,
  blendMode: BlendMode2D,
  mixOpacity: number,
  mask?: LayerMaskConfig,
  enableExpr?: string,
  maskOptions?: MaskPadBuildOptions
): string {
  const op = clamp(mixOpacity, 0, 1);
  const en = enableExpr ? `:enable='${enableExpr}'` : '';

  if (mask?.enabled) {
    const bgBase = nextPad(state, 'cbg');
    const bgBlend = nextPad(state, 'cbgb');
    let sourceForAlpha = fgLabel;

    if (blendMode !== 'over') {
      state.filterSteps.push(`[${bgLabel}]split=2[${bgBase}][${bgBlend}]`);
      sourceForAlpha = compileMergeFfmpeg(
        createFfmpegOperatorContext(state, {
          nodeLabel: 'Composite Mask Blend',
          params: {},
          inputs: { bg: bgBlend, fg: fgLabel },
          baseTimelineLabel: bgBlend,
          frameW: maskOptions?.width,
          frameH: maskOptions?.height,
        }),
        bgBlend,
        fgLabel,
        blendMode,
        1
      );
    } else {
      state.filterSteps.push(`[${bgLabel}]format=yuv420p,setsar=1[${bgBase}]`);
    }

    const maskPad = buildMaskSourcePad(state, mask, maskOptions);
    const srcAlphaFmt = nextPad(state, 'sfa');
    const mergedAlpha = nextPad(state, 'mrgA');
    const finalOverlay = nextPad(state, 'ovM');
    state.filterSteps.push(`[${sourceForAlpha}]format=yuva420p,setsar=1[${srcAlphaFmt}]`);
    const postAlphaOp = op < 0.999 ? `,colorchannelmixer=aa=${op.toFixed(3)}` : '';
    state.filterSteps.push(`[${srcAlphaFmt}][${maskPad}]alphamerge${postAlphaOp}[${mergedAlpha}]`);
    state.filterSteps.push(`[${bgBase}][${mergedAlpha}]overlay=0:0:shortest=1${en}[${finalOverlay}]`);
    return finalOverlay;
  }

  return compileMergeFfmpeg(
    createFfmpegOperatorContext(state, {
      nodeLabel: 'Composite Pair',
      params: {},
      inputs: { bg: bgLabel, fg: fgLabel },
      baseTimelineLabel: bgLabel,
      enableExpr,
      frameW: maskOptions?.width,
      frameH: maskOptions?.height,
    }),
    bgLabel,
    fgLabel,
    blendMode,
    op
  );
}

export function buildNodeGraphFilterSteps(
  state: FfmpegBuilderState,
  graph: NodeGraph,
  baseTimelineLabel: string
): string {
  const compiled = compileCompositorGraph(graph);
  if (compiled.hasErrors) {
    throw new Error(`Error en grafo nodal: ${compiled.errors[0]}`);
  }
  if (compiled.hasPendingActiveNodes) {
    const pendingNames = compiled.pendingNodeIds
      .map((id) => graph.nodes.find((n) => n.id === id)?.label ?? id)
      .join(', ');
    throw new Error(
      `No se puede exportar con nodos pendientes sin motor en la ruta activa: ${pendingNames}. Desconéctalos o cámbialos por nodos implementados.`
    );
  }

  const activeIdSet = new Set(compiled.orderedActiveNodes.map((n) => n.id));
  const incomingByNode = new Map<string, Map<string, string>>();
  const consumerCounts = new Map<string, number>();

  for (const edge of graph.edges) {
    if (!activeIdSet.has(edge.fromNodeId) || !activeIdSet.has(edge.toNodeId)) continue;
    let map = incomingByNode.get(edge.toNodeId);
    if (!map) {
      map = new Map<string, string>();
      incomingByNode.set(edge.toNodeId, map);
    }
    map.set(edge.toPort, edge.fromNodeId);
    consumerCounts.set(edge.fromNodeId, (consumerCounts.get(edge.fromNodeId) ?? 0) + 1);
  }

  const nodeOutputQueue = new Map<string, string[]>();
  const registerNodeOutput = (nodeId: string, rawLabel: string) => {
    const consumers = consumerCounts.get(nodeId) ?? 0;
    if (consumers <= 1) {
      nodeOutputQueue.set(nodeId, [rawLabel]);
      return;
    }
    const splitPads: string[] = [];
    for (let i = 0; i < consumers; i++) {
      splitPads.push(nextPad(state, 'ns'));
    }
    state.filterSteps.push(
      `[${rawLabel}]split=${consumers}${splitPads.map((p) => `[${p}]`).join('')}`
    );
    nodeOutputQueue.set(nodeId, splitPads);
  };

  const consumeInput = (fromNodeId: string): string => {
    const queue = nodeOutputQueue.get(fromNodeId);
    if (!queue || queue.length === 0) {
      throw new Error(`Entrada nodal faltante desde ${fromNodeId} durante compilación FFmpeg.`);
    }
    return queue.shift()!;
  };

  const timelineConsumers = compiled.orderedActiveNodes.filter(
    (n) => n.enabled !== false && n.kind === 'media_in' && n.params.source !== 'media'
  ).length;
  const timelinePadQueue: string[] = [];
  if (timelineConsumers === 1) {
    timelinePadQueue.push(baseTimelineLabel);
  } else if (timelineConsumers > 1) {
    for (let i = 0; i < timelineConsumers; i++) {
      timelinePadQueue.push(nextPad(state, 'ntls'));
    }
    state.filterSteps.push(
      `[${baseTimelineLabel}]split=${timelineConsumers}${timelinePadQueue.map((p) => `[${p}]`).join('')}`
    );
  }

  const graphHasRgbVfx = compiled.orderedActiveNodes.some(
    (n) => n.enabled !== false && (n.kind === 'scene_3d' || n.kind === 'particles')
  );

  let finalLabel = baseTimelineLabel;

  for (const node of compiled.orderedActiveNodes) {
    const ports = incomingByNode.get(node.id) ?? new Map<string, string>();

    if (node.enabled === false) {
      const bypassFrom = ports.get('in') ?? ports.get('bg');
      if (bypassFrom) {
        registerNodeOutput(node.id, consumeInput(bypassFrom));
      }
      continue;
    }

    const operator = getOperator(node.kind);
    if (!operator || !isOperatorFullySupported(node.kind) || !operator.compileFfmpeg) {
      throw new Error(
        getOperatorCompatibilityWarning(node.kind) ??
          `El nodo "${node.label}" (${node.kind}) no dispone de compilador FFmpeg.`
      );
    }

    const inputPads: Record<string, string | undefined> = {};
    for (const [portName, fromNodeId] of ports.entries()) {
      inputPads[portName] = consumeInput(fromNodeId);
    }

    const assignedTimelineLabel =
      node.kind === 'media_in' && node.params.source !== 'media'
        ? timelinePadQueue.shift() ?? baseTimelineLabel
        : baseTimelineLabel;

    if (node.keyframes && node.keyframes.length > 0) {
      const animatedKeys = new Set(node.keyframes.map((k) => k.paramKey));
      for (const pKey of animatedKeys) {
        const field = operator.params.find((p) => p.key === pKey);
        if (field && field.exportAnimatable === false) {
          throw new Error(
            `No se puede exportar el grafo: el parámetro "${field.label}" del nodo "${node.label}" tiene keyframes en previsualización, pero FFmpeg no soporta su animación continua por fotograma.`
          );
        }
      }
    }

    const opCtx = createFfmpegOperatorContext(state, {
      nodeId: node.id,
      clipId: 'project',
      nodeLabel: node.label,
      params: { ...operator.defaultParams, ...node.params },
      paramKeyframes: node.keyframes,
      inputs: inputPads,
      baseTimelineLabel: assignedTimelineLabel,
      preferRgbOutput: graphHasRgbVfx,
    });

    const outPad = operator.compileFfmpeg(opCtx);
    if (node.kind === 'output') {
      finalLabel = outPad;
    } else {
      registerNodeOutput(node.id, outPad);
    }
  }

  if (timelineConsumers === 0 && finalLabel !== baseTimelineLabel) {
    state.filterSteps.push(`[${baseTimelineLabel}]nullsink`);
  }

  return finalLabel;
}

export function appendAdjustmentClipVideoSteps(
  state: FfmpegBuilderState,
  currentVideoLabel: string,
  clip: TimelineClip,
  parity: EvaluatedClipParityState
): string {
  if (!parity.isVisuallyVisible || !clip.adjustment?.enabled) return currentVideoLabel;
  if (clip.adjustment.influenceMode !== 'all_below') return currentVideoLabel;

  const clipEndSec = clip.startSec + clip.durationSec;
  const enableExpr = `between(t,${clip.startSec.toFixed(3)},${clipEndSec.toFixed(3)})`;
  const preLabel = nextPad(state, 'apre');
  const rawLabel = nextPad(state, 'araw');
  state.filterSteps.push(`[${currentVideoLabel}]split=2[${preLabel}][${rawLabel}]`);

  let processedLabel = rawLabel;
  if (clip.adjustment.nodeGraph?.enabled) {
    processedLabel = buildNodeGraphFilterSteps(state, clip.adjustment.nodeGraph, rawLabel);
  } else {
    processedLabel = appendColorAndEffectSteps(
      state,
      rawLabel,
      parity.colorCorrection,
      undefined,
      state.targetW,
      state.targetH,
      {
        clipStartSec: clip.startSec,
        clipDurationSec: clip.durationSec,
        isTimelineTimed: true,
      }
    );
    if (clip.effects.length > 0) {
      processedLabel = appendClipEffectsSteps(state, processedLabel, clip.effects, clip.name);
    }
  }

  return appendCompositePairSteps(
    state,
    preLabel,
    processedLabel,
    clip.adjustment.blendMode,
    parity.transform.opacity,
    clip.adjustment.mask,
    enableExpr,
    {
      width: state.targetW,
      height: state.targetH,
      clipStartSec: clip.startSec,
      clipDurationSec: clip.durationSec,
    }
  );
}

export function appendTextClipVideoSteps(
  state: FfmpegBuilderState,
  currentVideoLabel: string,
  clip: TimelineClip,
  parity: EvaluatedClipParityState,
  projectHeight: number
): string {
  if (!parity.isVisuallyVisible || !parity.textStyle) return currentVideoLabel;

  let nextVideoLabel = currentVideoLabel;
  const st = parity.textStyle;
  const fontPath = findFontFile(st.fontFamily);
  const scaleFactor = state.targetH / Math.max(1, projectHeight);
  const fontSizePx = Math.max(10, Math.round(st.fontSize * scaleFactor));
  const transWin = resolveClipTransitionWindows(clip);
  const clipStart = clip.startSec;
  const clipEnd = clip.startSec + clip.durationSec;

  const xSlideParts: string[] = [];
  const ySlideParts: string[] = [];
  const alphaParts: string[] = [];
  const textOpacityKfExpr = buildPiecewiseKeyframeFfmpegExpr(
    clip.keyframes,
    'opacity',
    `t-${clipStart.toFixed(3)}`,
    0,
    1
  );
  if (textOpacityKfExpr) {
    alphaParts.push(textOpacityKfExpr);
  }

  if (transWin.inDur > 0) {
    const pIn = `clip((t-${clipStart.toFixed(3)})/${transWin.inDur.toFixed(3)},0,1)`;
    if (transWin.inType === 'fade' || transWin.inType === 'dissolve') {
      alphaParts.push(`if(lt(t,${(clipStart + transWin.inDur).toFixed(3)}),${pIn},1)`);
    } else if (transWin.inType === 'slideleft') {
      xSlideParts.push(`-w*(1-${pIn})`);
    } else if (transWin.inType === 'slideright') {
      xSlideParts.push(`+w*(1-${pIn})`);
    } else if (transWin.inType === 'slideup') {
      ySlideParts.push(`+h*(1-${pIn})`);
    } else if (transWin.inType === 'slidedown') {
      ySlideParts.push(`-h*(1-${pIn})`);
    }
  }
  if (transWin.outDur > 0) {
    const outStart = clipEnd - transWin.outDur;
    const pOut = `clip((${clipEnd.toFixed(3)}-t)/${transWin.outDur.toFixed(3)},0,1)`;
    if (transWin.outType === 'fade' || transWin.outType === 'dissolve') {
      alphaParts.push(`if(gt(t,${outStart.toFixed(3)}),${pOut},1)`);
    } else if (transWin.outType === 'slideleft') {
      xSlideParts.push(`-w*(1-${pOut})`);
    } else if (transWin.outType === 'slideright') {
      xSlideParts.push(`+w*(1-${pOut})`);
    } else if (transWin.outType === 'slideup') {
      ySlideParts.push(`-h*(1-${pOut})`);
    } else if (transWin.outType === 'slidedown') {
      ySlideParts.push(`+h*(1-${pOut})`);
    }
  }

  const tLocalExpr = `(t-${clipStart.toFixed(3)})`;
  if (st.kineticPreset === 'slide-up') {
    const dur = Math.min(0.45, Math.max(0.1, clip.durationSec * 0.5));
    const u = `clip(1-${tLocalExpr}/${dur.toFixed(3)},0,1)`;
    ySlideParts.push(`+h*(0.06*${u}*${u})`);
    alphaParts.push(
      `if(lt(${tLocalExpr},${dur.toFixed(3)}),clip(${tLocalExpr}/${dur.toFixed(3)},0,1),1)`
    );
  } else if (st.kineticPreset === 'bounce') {
    const dur = Math.min(0.55, Math.max(0.12, clip.durationSec * 0.6));
    const p = `clip(${tLocalExpr}/${dur.toFixed(3)},0,1)`;
    const fadeInDur = Math.min(0.14, dur);
    ySlideParts.push(`+h*(-0.045*abs(sin(${p}*PI*2.2))*(1-${p}))`);
    alphaParts.push(
      `if(lt(${tLocalExpr},${fadeInDur.toFixed(3)}),clip(${tLocalExpr}/${fadeInDur.toFixed(3)},0,1),1)`
    );
  }

  const baseX =
    st.align === 'left'
      ? `w*${st.x.toFixed(3)}`
      : st.align === 'right'
        ? `w*${st.x.toFixed(3)}-text_w`
        : `w*${st.x.toFixed(3)}-text_w/2`;
  const xExpr = `(${baseX}${xSlideParts.join('')})`;
  const yExpr = `(h*${st.y.toFixed(3)}-text_h/2${ySlideParts.join('')})`;
  const shadowOffset = Math.max(1, Math.round(2 * scaleFactor));
  const alphaExpr = alphaParts.length > 0 ? alphaParts.join('*') : null;
  const fontAlpha = textOpacityKfExpr ? 1 : parity.transform.opacity;

  const textSegments: Array<{ text: string; start: number; end: number }> = [];
  const chars = Array.from(st.text);
  if (st.kineticPreset === 'typewriter' && chars.length > 1) {
    const revealDur = Math.min(1.5, Math.max(0.25, clip.durationSec * 0.65));
    const kSteps = Math.min(chars.length, 28);
    let prevEnd = clipStart;
    for (let i = 0; i < kSteps - 1; i++) {
      const frac = (i + 1) / (kSteps - 1);
      const count = Math.max(1, Math.min(chars.length, Math.round(chars.length * frac)));
      const segEnd = clipStart + revealDur * frac;
      const prefix = chars.slice(0, count).join('');
      const lastSeg = textSegments[textSegments.length - 1];
      if (segEnd - prevEnd >= 0.015) {
        if (lastSeg && lastSeg.text === prefix) {
          lastSeg.end = segEnd;
        } else {
          textSegments.push({ text: prefix, start: prevEnd, end: segEnd });
        }
        prevEnd = segEnd;
      }
    }
    if (prevEnd < clipEnd - 0.005) {
      const lastSeg = textSegments[textSegments.length - 1];
      if (lastSeg && lastSeg.text === st.text) {
        lastSeg.end = clipEnd;
      } else {
        textSegments.push({ text: st.text, start: prevEnd, end: clipEnd });
      }
    }
  }
  if (textSegments.length === 0) {
    textSegments.push({ text: st.text, start: clipStart, end: clipEnd });
  }

  const emitDrawtextPass = (
    segText: string,
    segStart: number,
    segEnd: number,
    opts: {
      colorHex: string;
      colorAlpha: number;
      alphaExprStr: string | null;
      xExprStr: string;
      yExprStr: string;
      withShadow: boolean;
      withBox: boolean;
    }
  ) => {
    const outLabel = `vstep_${++state.videoStepIndex}`;
    const parts = [
      fontPath ? `fontfile='${fontPath.replace(/:/g, '\\:')}'` : null,
      `text='${escapeDrawtext(segText)}'`,
      `fontsize=${fontSizePx}`,
      `fontcolor=${hexToFfmpegColor(opts.colorHex, opts.colorAlpha)}`,
      opts.alphaExprStr ? `alpha='${opts.alphaExprStr}'` : null,
      `x='${opts.xExprStr}'`,
      `y='${opts.yExprStr}'`,
      opts.withShadow
        ? `shadowcolor=black@0.85:shadowx=${shadowOffset}:shadowy=${shadowOffset}`
        : null,
      opts.withBox && st.effectiveBoxOpacity > 0
        ? `box=1:boxcolor=${hexToFfmpegColor(st.backgroundColor, st.effectiveBoxOpacity)}:boxborderw=${Math.max(4, Math.round(12 * scaleFactor))}`
        : null,
      `enable='between(t,${segStart.toFixed(3)},${segEnd.toFixed(3)})'`,
    ].filter(Boolean);
    state.filterSteps.push(`[${nextVideoLabel}]drawtext=${parts.join(':')}[${outLabel}]`);
    nextVideoLabel = outLabel;
  };

  for (const seg of textSegments) {
    if (st.longShadow && st.effectiveBoxOpacity > 0) {
      emitDrawtextPass(seg.text, seg.start, seg.end, {
        colorHex: st.color,
        colorAlpha: 0,
        alphaExprStr: null,
        xExprStr: xExpr,
        yExprStr: yExpr,
        withShadow: false,
        withBox: true,
      });
    }
    if (st.longShadow) {
      for (let step = 6; step >= 1; step--) {
        const off = Math.max(1, Math.round(step * 1.8 * scaleFactor));
        emitDrawtextPass(seg.text, seg.start, seg.end, {
          colorHex: '#000000',
          colorAlpha: textOpacityKfExpr ? 0.24 : Math.min(0.28, 0.24 * fontAlpha),
          alphaExprStr: alphaExpr,
          xExprStr: `${xExpr}+${off}`,
          yExprStr: `${yExpr}+${off}`,
          withShadow: false,
          withBox: false,
        });
      }
    }
    emitDrawtextPass(seg.text, seg.start, seg.end, {
      colorHex: st.color,
      colorAlpha: fontAlpha,
      alphaExprStr: alphaExpr,
      xExprStr: xExpr,
      yExprStr: yExpr,
      withShadow: st.shadow,
      withBox: st.effectiveBoxOpacity > 0 && !st.longShadow,
    });
  }

  return nextVideoLabel;
}

export function appendMediaClipVideoSteps(
  state: FfmpegBuilderState,
  currentVideoLabel: string,
  params: {
    clip: TimelineClip;
    track: TimelineTrack;
    asset: MediaAsset;
    mediaAbsPath: string;
    srcSpanSec: number;
    parity: EvaluatedClipParityState;
    selectiveAdjustments: Array<{ clip: TimelineClip; trackOrder: number }>;
    trackMap: Map<string, TimelineTrack>;
    orderedTracks: TimelineTrack[];
  }
): string {
  const {
    clip,
    track,
    asset,
    mediaAbsPath,
    srcSpanSec,
    parity,
    selectiveAdjustments,
    trackMap,
    orderedTracks,
  } = params;
  const { targetW, targetH, targetFps } = state;
  const clipEndSec = clip.startSec + clip.durationSec;
  const speed = parity.speed;

  const idx = state.inputIndex++;
  if (clip.kind === 'image') {
    state.inputArgs.push('-loop', '1', '-t', clip.durationSec.toFixed(3), '-i', mediaAbsPath);
  } else {
    state.inputArgs.push(
      '-ss',
      clip.sourceInSec.toFixed(3),
      '-t',
      srcSpanSec.toFixed(3),
      '-i',
      mediaAbsPath
    );
  }

  const localT = `t-${clip.startSec.toFixed(3)}`;
  const localTGeQ = `T-${clip.startSec.toFixed(3)}`;
  const trackedTfExprs = buildTrackCoupledTransformFfmpegExprs(
    clip,
    parity.transform,
    state.motionTracks,
    localT
  );
  const xKfExpr =
    trackedTfExprs.xExpr ??
    buildPiecewiseKeyframeFfmpegExpr(clip.keyframes, 'x', localT, -10, 10);
  const yKfExpr =
    trackedTfExprs.yExpr ??
    buildPiecewiseKeyframeFfmpegExpr(clip.keyframes, 'y', localT, -10, 10);
  const scaleKfExpr =
    trackedTfExprs.scaleExpr ??
    buildPiecewiseKeyframeFfmpegExpr(clip.keyframes, 'scale', localT, 0.05, 10);
  const rotKfExpr =
    trackedTfExprs.rotExpr ??
    buildPiecewiseKeyframeFfmpegExpr(
      clip.keyframes,
      'rotationDeg',
      localT,
      -3600,
      3600
    );
  const opacityKfExpr = buildPiecewiseKeyframeFfmpegExpr(clip.keyframes, 'opacity', localTGeQ, 0, 1);

  const fit1x = computeFitDimensions(
    asset.width ?? targetW,
    asset.height ?? targetH,
    targetW,
    targetH,
    1
  );
  const maxInitialScale = scaleKfExpr
    ? Math.min(
        2.5,
        Math.max(
          parity.transform.scale,
          ...clip.keyframes
            .filter((k) => k.property === 'scale')
            .map((k) => clamp(k.value, 0.05, 10))
        )
      )
    : parity.transform.scale;

  const { evenW, evenH } = computeFitDimensions(
    asset.width ?? targetW,
    asset.height ?? targetH,
    targetW,
    targetH,
    maxInitialScale
  );
  const rawClipScale = nextPad(state, 'vcs');
  const nextLabel = `vstep_${++state.videoStepIndex}`;

  const shiftX = Math.round(parity.transform.x * (targetW / 2));
  const shiftY = Math.round(parity.transform.y * (targetH / 2));

  state.filterSteps.push(`[${idx}:v]scale=${evenW}:${evenH}:flags=bilinear[${rawClipScale}]`);
  let processedClipLabel = appendColorAndEffectSteps(
    state,
    rawClipScale,
    parity.colorCorrection,
    undefined,
    evenW,
    evenH,
    {
      clipStartSec: clip.startSec,
      clipDurationSec: clip.durationSec,
      isTimelineTimed: false,
    }
  );
  if (clip.effects.length > 0) {
    processedClipLabel = appendClipEffectsSteps(
      state,
      processedClipLabel,
      clip.effects,
      clip.name,
      undefined,
      evenW,
      evenH,
      { clipId: clip.id, clipStartSec: clip.startSec, clipDurationSec: clip.durationSec }
    );
  }

  // Align clip PTS to timeline time before applying selective adjustment layers so
  // `between(t, overlapStart, overlapEnd)` and keyframed masks evaluate in exact timeline seconds.
  const timedLabel = nextPad(state, 'vtm');
  if (clip.kind === 'video') {
    state.filterSteps.push(
      `[${processedClipLabel}]setpts=(PTS-STARTPTS)/${speed.toFixed(4)}+${clip.startSec.toFixed(3)}/TB,fps=${targetFps}[${timedLabel}]`
    );
  } else {
    state.filterSteps.push(
      `[${processedClipLabel}]setpts=PTS-STARTPTS+${clip.startSec.toFixed(3)}/TB,fps=${targetFps}[${timedLabel}]`
    );
  }
  processedClipLabel = timedLabel;

  // Apply any selective adjustment layers targeting this track during overlapping intervals
  for (const { clip: adjClip, trackOrder: adjOrder } of selectiveAdjustments) {
    if (!doesAdjustmentAffectTrack(adjClip, adjOrder, track)) continue;
    const adjTrack = trackMap.get(adjClip.trackId);
    if (!adjTrack || !adjClip.adjustment?.enabled) continue;
    const adjParity = evaluateClipParityState(adjClip, adjTrack, orderedTracks);
    if (!adjParity.isVisuallyVisible) continue;
    const overlapStart = Math.max(clip.startSec, adjClip.startSec);
    const overlapEnd = Math.min(clipEndSec, adjClip.startSec + adjClip.durationSec);
    if (overlapEnd <= overlapStart) continue;
    const overlapExpr = `between(t,${overlapStart.toFixed(3)},${overlapEnd.toFixed(3)})`;

    const selPre = nextPad(state, 'spre');
    const selRaw = nextPad(state, 'sraw');
    state.filterSteps.push(`[${processedClipLabel}]split=2[${selPre}][${selRaw}]`);

    let selProcessed = selRaw;
    if (adjClip.adjustment.nodeGraph?.enabled) {
      selProcessed = buildNodeGraphFilterSteps(state, adjClip.adjustment.nodeGraph, selRaw);
    } else {
      selProcessed = appendColorAndEffectSteps(
        state,
        selRaw,
        adjParity.colorCorrection,
        undefined,
        evenW,
        evenH
      );
      if (adjClip.effects.length > 0) {
        selProcessed = appendClipEffectsSteps(
          state,
          selProcessed,
          adjClip.effects,
          adjClip.name,
          undefined,
          evenW,
          evenH
        );
      }
    }

    processedClipLabel = appendCompositePairSteps(
      state,
      selPre,
      selProcessed,
      adjClip.adjustment.blendMode,
      adjParity.transform.opacity,
      adjClip.adjustment.mask,
      overlapExpr,
      {
        width: evenW,
        height: evenH,
        clipStartSec: adjClip.startSec,
        clipDurationSec: adjClip.durationSec,
      }
    );
  }

  // Apply clip-level animated / tracked Bézier or geometric alpha mask (Fase B6)
  if (clip.mask?.enabled) {
    const clipMaskPad = buildMaskSourcePad(state, clip.mask, {
      width: evenW,
      height: evenH,
      clipStartSec: clip.startSec,
      clipDurationSec: clip.durationSec,
    });
    const maskedFmt = nextPad(state, 'cmf');
    const maskedOut = nextPad(state, 'cmo');
    state.filterSteps.push(`[${processedClipLabel}]format=yuva420p[${maskedFmt}]`);
    state.filterSteps.push(
      `[${maskedFmt}][${clipMaskPad}]alphamerge=eof_action=repeat:repeatlast=1[${maskedOut}]`
    );
    processedClipLabel = maskedOut;
  }

  const transWin = resolveClipTransitionWindows(clip);
  const postEffectsChain: string[] = [];

  if (scaleKfExpr) {
    postEffectsChain.push(
      `scale=w='max(2,trunc(${fit1x.drawW.toFixed(2)}*(${scaleKfExpr})/2)*2)':h='max(2,trunc(${fit1x.drawH.toFixed(2)}*(${scaleKfExpr})/2)*2)':eval=frame`
    );
  }

  postEffectsChain.push('format=yuva420p');
  if (opacityKfExpr) {
    postEffectsChain.push(
      `geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='alpha(X,Y)*(${opacityKfExpr})'`
    );
  } else if (parity.transform.opacity < 0.999) {
    postEffectsChain.push(`colorchannelmixer=aa=${parity.transform.opacity.toFixed(3)}`);
  }

  if (rotKfExpr) {
    postEffectsChain.push(
      `rotate='(${rotKfExpr})*PI/180':c=black@0:ow='hypot(iw,ih)':oh='hypot(iw,ih)'`
    );
  } else if (Math.abs(parity.transform.rotationDeg) > 0.05) {
    const rad = ((parity.transform.rotationDeg * Math.PI) / 180).toFixed(6);
    postEffectsChain.push(`rotate=${rad}:c=black@0:ow=rotw(${rad}):oh=roth(${rad})`);
  }

  const overlaySlideXParts: string[] = [];
  const overlaySlideYParts: string[] = [];

  if (transWin.inDur > 0) {
    const inEnd = clip.startSec + transWin.inDur;
    const pIn = `clip((T-${clip.startSec.toFixed(3)})/${transWin.inDur.toFixed(3)},0,1)`;
    const pInT = `clip((t-${clip.startSec.toFixed(3)})/${transWin.inDur.toFixed(3)},0,1)`;
    if (transWin.inType === 'fade' || transWin.inType === 'dissolve') {
      postEffectsChain.push(
        `fade=t=in:st=${clip.startSec.toFixed(3)}:d=${transWin.inDur.toFixed(3)}:alpha=1`
      );
    } else if (transWin.inType === 'wipeleft') {
      postEffectsChain.push(
        `geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='if(lt(X,W*${pIn}),alpha(X,Y),0)':enable='between(t,${clip.startSec.toFixed(3)},${inEnd.toFixed(3)})'`
      );
    } else if (transWin.inType === 'wiperight') {
      postEffectsChain.push(
        `geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='if(gte(X,W*(1-${pIn})),alpha(X,Y),0)':enable='between(t,${clip.startSec.toFixed(3)},${inEnd.toFixed(3)})'`
      );
    } else if (transWin.inType === 'slideleft') {
      overlaySlideXParts.push(`if(lt(t,${inEnd.toFixed(3)}),-W*(1-${pInT}),0)`);
    } else if (transWin.inType === 'slideright') {
      overlaySlideXParts.push(`if(lt(t,${inEnd.toFixed(3)}),W*(1-${pInT}),0)`);
    } else if (transWin.inType === 'slideup') {
      overlaySlideYParts.push(`if(lt(t,${inEnd.toFixed(3)}),H*(1-${pInT}),0)`);
    } else if (transWin.inType === 'slidedown') {
      overlaySlideYParts.push(`if(lt(t,${inEnd.toFixed(3)}),-H*(1-${pInT}),0)`);
    }
  }

  if (transWin.outDur > 0) {
    const outStart = clipEndSec - transWin.outDur;
    const pOut = `clip((${clipEndSec.toFixed(3)}-T)/${transWin.outDur.toFixed(3)},0,1)`;
    const pOutT = `clip((${clipEndSec.toFixed(3)}-t)/${transWin.outDur.toFixed(3)},0,1)`;
    if (transWin.outType === 'fade' || transWin.outType === 'dissolve') {
      postEffectsChain.push(
        `fade=t=out:st=${outStart.toFixed(3)}:d=${transWin.outDur.toFixed(3)}:alpha=1`
      );
    } else if (transWin.outType === 'wipeleft') {
      postEffectsChain.push(
        `geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='if(lt(X,W*${pOut}),alpha(X,Y),0)':enable='between(t,${outStart.toFixed(3)},${clipEndSec.toFixed(3)})'`
      );
    } else if (transWin.outType === 'wiperight') {
      postEffectsChain.push(
        `geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='if(gte(X,W*(1-${pOut})),alpha(X,Y),0)':enable='between(t,${outStart.toFixed(3)},${clipEndSec.toFixed(3)})'`
      );
    } else if (transWin.outType === 'slideleft') {
      overlaySlideXParts.push(`if(gt(t,${outStart.toFixed(3)}),-W*(1-${pOutT}),0)`);
    } else if (transWin.outType === 'slideright') {
      overlaySlideXParts.push(`if(gt(t,${outStart.toFixed(3)}),W*(1-${pOutT}),0)`);
    } else if (transWin.outType === 'slideup') {
      overlaySlideYParts.push(`if(gt(t,${outStart.toFixed(3)}),-H*(1-${pOutT}),0)`);
    } else if (transWin.outType === 'slidedown') {
      overlaySlideYParts.push(`if(gt(t,${outStart.toFixed(3)}),H*(1-${pOutT}),0)`);
    }
  }

  const baseOverlayX = xKfExpr ? `(${xKfExpr})*${(targetW / 2).toFixed(2)}` : `${shiftX}`;
  const baseOverlayY = yKfExpr ? `(${yKfExpr})*${(targetH / 2).toFixed(2)}` : `${shiftY}`;
  const overlayXExpr =
    xKfExpr || overlaySlideXParts.length > 0
      ? `'(W-w)/2+${baseOverlayX}${overlaySlideXParts.length > 0 ? `+${overlaySlideXParts.join('+')}` : ''}'`
      : `(W-w)/2+${shiftX}`;
  const overlayYExpr =
    yKfExpr || overlaySlideYParts.length > 0
      ? `'(H-h)/2+${baseOverlayY}${overlaySlideYParts.length > 0 ? `+${overlaySlideYParts.join('+')}` : ''}'`
      : `(H-h)/2+${shiftY}`;

  const clipFinalLabel = nextPad(state, 'vc');
  state.filterSteps.push(`[${processedClipLabel}]${postEffectsChain.join(',')}[${clipFinalLabel}]`);
  state.filterSteps.push(
    `[${currentVideoLabel}][${clipFinalLabel}]overlay=x=${overlayXExpr}:y=${overlayYExpr}:eof_action=pass:enable='between(t,${clip.startSec.toFixed(3)},${clipEndSec.toFixed(3)})'[${nextLabel}]`
  );
  return nextLabel;
}

/**
 * Exports a Fase B7 deterministic Shape Layer clip using the exact same `renderShapeLayerFrame`
 * CPU vector rasterizer used by Preview, ensuring subpixel, fillRule, trimPaths, and stroke parity.
 */
export function appendShapeClipVideoSteps(
  state: FfmpegBuilderState,
  currentVideoLabel: string,
  clip: TimelineClip,
  parity: EvaluatedClipParityState
): string {
  if (!parity.isVisuallyVisible || !clip.shapeLayer) return currentVideoLabel;

  const { targetW, targetH, targetFps } = state;
  const clipEndSec = clip.startSec + clip.durationSec;
  const isAnimated = isShapeLayerAnimated(clip.shapeLayer);
  const totalFrames = isAnimated ? Math.max(1, Math.ceil(clip.durationSec * targetFps)) : 1;

  const vfxDir = resolveWithinRealpathSync(state.projectDir, 'cache', 'vfx');
  mkdirSync(vfxDir, { recursive: true });
  const shpFileName = `shape_${process.pid}_${Date.now()}_${++state.stepSeq}.rgba`;
  const shpAbsPath = resolveWithinRealpathSync(state.projectDir, 'cache', 'vfx', shpFileName);
  if (!state.tempCacheFiles) state.tempCacheFiles = [];
  state.tempCacheFiles.push(shpAbsPath);

  const frameBytes = targetW * targetH * 4;
  const outBuf = Buffer.allocUnsafe(frameBytes * totalFrames);
  for (let f = 0; f < totalFrames; f++) {
    const localSec = f / targetFps;
    const frame = renderShapeLayerFrame(clip.shapeLayer, localSec, targetW, targetH);
    outBuf.set(frame.data, f * frameBytes);
  }
  writeFileSync(shpAbsPath, outBuf);

  const idx = state.inputIndex++;
  state.inputArgs.push(
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgba',
    '-s',
    `${targetW}x${targetH}`,
    '-r',
    String(targetFps),
    '-i',
    shpAbsPath
  );

  const rawShapePad = nextPad(state, 'shpr');
  if (isAnimated) {
    state.filterSteps.push(
      `[${idx}:v]setpts=N/${targetFps}/TB,format=rgba,setsar=1[${rawShapePad}]`
    );
  } else {
    state.filterSteps.push(
      `[${idx}:v]loop=-1:size=1:start=0,setpts=N/${targetFps}/TB,trim=duration=${clip.durationSec.toFixed(3)},format=rgba,setsar=1[${rawShapePad}]`
    );
  }

  let processedPad = rawShapePad;
  if (clip.effects && clip.effects.length > 0) {
    processedPad = appendClipEffectsSteps(
      state,
      processedPad,
      clip.effects,
      clip.name,
      undefined,
      targetW,
      targetH,
      {
        clipId: clip.id,
        clipStartSec: clip.startSec,
        clipDurationSec: clip.durationSec,
      }
    );
  }

  const localT = `t-${clip.startSec.toFixed(3)}`;
  const localTGeQ = `T-${clip.startSec.toFixed(3)}`;
  const xKfExpr = buildPiecewiseKeyframeFfmpegExpr(clip.keyframes, 'x', localT, -10, 10);
  const yKfExpr = buildPiecewiseKeyframeFfmpegExpr(clip.keyframes, 'y', localT, -10, 10);
  const scaleKfExpr = buildPiecewiseKeyframeFfmpegExpr(clip.keyframes, 'scale', localT, 0.05, 10);
  const rotKfExpr = buildPiecewiseKeyframeFfmpegExpr(clip.keyframes, 'rotationDeg', localT, -3600, 3600);
  const opacityKfExpr = buildPiecewiseKeyframeFfmpegExpr(clip.keyframes, 'opacity', localTGeQ, 0, 1);

  const postChain: string[] = [];
  if (scaleKfExpr) {
    postChain.push(
      `scale=w='max(2,trunc(${targetW}*(${scaleKfExpr})/2)*2)':h='max(2,trunc(${targetH}*(${scaleKfExpr})/2)*2)':eval=frame`
    );
  } else if (Math.abs(parity.transform.scale - 1) > 0.005) {
    const sw = Math.max(2, Math.round((targetW * parity.transform.scale) / 2) * 2);
    const sh = Math.max(2, Math.round((targetH * parity.transform.scale) / 2) * 2);
    postChain.push(`scale=${sw}:${sh}:flags=bilinear`);
  }

  postChain.push('format=yuva420p');
  if (opacityKfExpr) {
    postChain.push(`geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='alpha(X,Y)*(${opacityKfExpr})'`);
  } else if (parity.transform.opacity < 0.999) {
    postChain.push(`colorchannelmixer=aa=${parity.transform.opacity.toFixed(3)}`);
  }

  if (rotKfExpr) {
    postChain.push(`rotate='(${rotKfExpr})*PI/180':c=black@0:ow='hypot(iw,ih)':oh='hypot(iw,ih)'`);
  } else if (Math.abs(parity.transform.rotationDeg) > 0.05) {
    const rad = ((parity.transform.rotationDeg * Math.PI) / 180).toFixed(6);
    postChain.push(`rotate=${rad}:c=black@0:ow=rotw(${rad}):oh=roth(${rad})`);
  }

  if (clip.startSec > 0.0005) {
    postChain.push(`setpts=PTS+${clip.startSec.toFixed(3)}/TB`);
  }

  const shpReady = nextPad(state, 'shpc');
  state.filterSteps.push(`[${processedPad}]${postChain.join(',')}[${shpReady}]`);
  processedPad = shpReady;

  const shiftX = Math.round(parity.transform.x * (targetW / 2));
  const shiftY = Math.round(parity.transform.y * (targetH / 2));
  const overlayXExpr = xKfExpr
    ? `'(W-w)/2+(${xKfExpr})*${(targetW / 2).toFixed(2)}'`
    : `(W-w)/2+${shiftX}`;
  const overlayYExpr = yKfExpr
    ? `'(H-h)/2+(${yKfExpr})*${(targetH / 2).toFixed(2)}'`
    : `(H-h)/2+${shiftY}`;

  const nextLabel = `vstep_${++state.videoStepIndex}`;
  state.filterSteps.push(
    `[${currentVideoLabel}][${processedPad}]overlay=x=${overlayXExpr}:y=${overlayYExpr}:eof_action=pass:enable='between(t,${clip.startSec.toFixed(3)},${clipEndSec.toFixed(3)})',format=yuv420p[${nextLabel}]`
  );
  return nextLabel;
}

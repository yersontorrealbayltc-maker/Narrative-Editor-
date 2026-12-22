import type {
  CompositorNodeKind,
  MediaAsset,
  NodeParamKeyframe,
  NodePortSpec,
  Scene3DState,
} from '../types';

export type OperatorCategory = 'io' | 'video' | 'color' | 'composite' | 'vfx';

export type OperatorParamKind = 'number' | 'boolean' | 'enum' | 'string';

export interface OperatorParamOption {
  value: string;
  label: string;
}

export interface OperatorParamSchema {
  key: string;
  label: string;
  kind: OperatorParamKind;
  defaultValue: number | string | boolean;
  min?: number;
  max?: number;
  step?: number;
  options?: OperatorParamOption[];
  animatable: boolean;
  /** Whether continuous per-frame keyframe animation is supported in FFmpeg export */
  exportAnimatable?: boolean;
  required?: boolean;
}

export interface OperatorCapabilities {
  /** Whether a GPU shader path exists for this operator */
  gpu: boolean;
  /** Whether the operator supports tiled / block-based processing */
  tiled: boolean;
  /** Whether the output frame can be deterministically cached by signature */
  cacheable: boolean;
  /** Whether a real preview CPU/Canvas reference implementation exists */
  previewSupported: boolean;
  /** Whether a real FFmpeg export compiler exists */
  exportSupported: boolean;
  /** Whether this operator can be applied directly as a clip EffectInstance */
  clipEffectSupported: boolean;
}

export interface RasterFrame {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface FrameParityMetrics {
  psnrDb: number;
  mse: number;
  maxAbsDiff: number;
  meanAbsDiff: number;
  comparedPixels: number;
}

export interface CpuOperatorContext {
  width: number;
  height: number;
  params: Record<string, number | string | boolean>;
  inputs: Record<string, RasterFrame | undefined>;
  output: RasterFrame;
  /** Single composition clock: integer frame index >= 0 */
  frameIndex?: number;
  /** Single composition clock: exact timeSeconds = frameIndex / fps */
  timeSec?: number;
  /** Composition FPS (default 30) */
  fps?: number;
  /** Deterministic node/clip identifiers for PRNG seeding */
  nodeId?: string;
  clipId?: string;
  /** Project Scene3D state for scene_3d operator */
  scene3d?: Scene3DState;
  renderTimelineFrame?: (width: number, height: number) => RasterFrame;
  resolveMediaFrame?: (mediaId: string) => RasterFrame | null;
}

export interface RawRgbaSequenceRequest {
  prefix: string;
  width: number;
  height: number;
  fps: number;
  totalFrames: number;
  durationSec: number;
  isStaticSingleFrame?: boolean;
  renderFrame: (frameIndex: number) => RasterFrame;
}

export interface FfmpegOperatorContext {
  nodeId?: string;
  clipId?: string;
  nodeLabel: string;
  params: Record<string, number | string | boolean>;
  paramKeyframes?: NodeParamKeyframe[];
  inputs: Record<string, string | undefined>;
  enableExpr?: string;
  baseTimelineLabel: string;
  targetW: number;
  targetH: number;
  targetFps: number;
  totalDurationSec: number;
  clipStartSec?: number;
  clipDurationSec?: number;
  scene3d?: Scene3DState;
  preferRgbOutput?: boolean;
  nextPad: (prefix: string) => string;
  pushFilter: (filterStep: string) => void;
  addMediaInput: (mediaId: string) => { inputIndex: number; asset: MediaAsset };
  addRawRgbaFrameSequence?: (req: RawRgbaSequenceRequest) => {
    inputIndex: number;
    padLabel: string;
  };
}

export interface OperatorDefinition {
  id: CompositorNodeKind;
  version: string;
  label: string;
  category: OperatorCategory;
  accent: string;
  description: string;
  inputs: NodePortSpec[];
  outputs: NodePortSpec[];
  params: OperatorParamSchema[];
  defaultParams: Record<string, number | string | boolean>;
  capabilities: OperatorCapabilities;
  validateParams: (
    params: Record<string, number | string | boolean>,
    ownerLabel?: string
  ) => string[];
  applyCpu?: (ctx: CpuOperatorContext) => void;
  compileFfmpeg?: (ctx: FfmpegOperatorContext) => string;
}

export function createRasterFrame(
  width: number,
  height: number,
  fillRgba?: [number, number, number, number]
): RasterFrame {
  const w = Math.max(2, Math.round(width));
  const h = Math.max(2, Math.round(height));
  const data = new Uint8ClampedArray(w * h * 4);
  if (fillRgba) {
    const [r, g, b, a] = fillRgba;
    for (let i = 0; i < data.length; i += 4) {
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = a;
    }
  }
  return { width: w, height: h, data };
}

export function cloneRasterFrame(src: RasterFrame): RasterFrame {
  return {
    width: src.width,
    height: src.height,
    data: new Uint8ClampedArray(src.data),
  };
}

export function clearRasterFrame(frame: RasterFrame): void {
  frame.data.fill(0);
}

export function readRasterPixel(
  frame: RasterFrame,
  x: number,
  y: number
): [number, number, number, number] {
  const cx = Math.max(0, Math.min(frame.width - 1, Math.round(x)));
  const cy = Math.max(0, Math.min(frame.height - 1, Math.round(y)));
  const idx = (cy * frame.width + cx) * 4;
  return [frame.data[idx], frame.data[idx + 1], frame.data[idx + 2], frame.data[idx + 3]];
}

/**
 * Composites an RGBA RasterFrame onto an opaque RGB background (default black)
 * for direct RGB comparison against opaque YUV420P video frames decoded from FFmpeg.
 */
export function flattenRasterFrameOverRgb(
  src: RasterFrame,
  bgRgb: [number, number, number] = [0, 0, 0]
): RasterFrame {
  const out = createRasterFrame(src.width, src.height);
  const s = src.data;
  const d = out.data;
  const [br, bg, bb] = bgRgb;
  for (let i = 0; i < s.length; i += 4) {
    const a = s[i + 3] / 255;
    const invA = 1 - a;
    d[i] = Math.round(s[i] * a + br * invA);
    d[i + 1] = Math.round(s[i + 1] * a + bg * invA);
    d[i + 2] = Math.round(s[i + 2] * a + bb * invA);
    d[i + 3] = 255;
  }
  return out;
}

/**
 * Computes RGB PSNR (dB), MSE, max absolute channel error, and mean absolute error
 * between two RasterFrames of identical dimensions.
 * Optional borderMarginPx excludes edge pixels where resampling filters differ by 1px.
 */
export function computeFrameParityMetrics(
  frameA: RasterFrame,
  frameB: RasterFrame,
  borderMarginPx = 0
): FrameParityMetrics {
  if (frameA.width !== frameB.width || frameA.height !== frameB.height) {
    throw new Error(
      `No se pueden comparar fotogramas de dimensiones distintas (${frameA.width}x${frameA.height} vs ${frameB.width}x${frameB.height}).`
    );
  }
  const w = frameA.width;
  const h = frameA.height;
  const m = Math.max(0, Math.min(Math.floor(Math.min(w, h) / 4), Math.round(borderMarginPx)));
  const a = frameA.data;
  const b = frameB.data;

  let sumSq = 0;
  let sumAbs = 0;
  let maxAbsDiff = 0;
  let comparedPixels = 0;

  for (let y = m; y < h - m; y++) {
    const row = y * w;
    for (let x = m; x < w - m; x++) {
      const idx = (row + x) * 4;
      for (let c = 0; c < 3; c++) {
        const diff = Math.abs(a[idx + c] - b[idx + c]);
        sumSq += diff * diff;
        sumAbs += diff;
        if (diff > maxAbsDiff) maxAbsDiff = diff;
      }
      comparedPixels++;
    }
  }

  const totalChannels = Math.max(1, comparedPixels * 3);
  const mse = sumSq / totalChannels;
  const meanAbsDiff = sumAbs / totalChannels;
  const psnrDb = mse <= 1e-9 ? 99 : 10 * Math.log10((255 * 255) / mse);

  return {
    psnrDb: Math.round(psnrDb * 100) / 100,
    mse: Math.round(mse * 100) / 100,
    maxAbsDiff,
    meanAbsDiff: Math.round(meanAbsDiff * 100) / 100,
    comparedPixels,
  };
}

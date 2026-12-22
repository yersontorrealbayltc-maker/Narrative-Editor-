import { sampleCubeLutTrilinear, type CubeLut3D } from '../../core/color/cubeLut';
import {
  applyProColorGradingToRasterFrame,
  hasActiveProColorGrading,
} from '../../core/color/proColorGrading';
import {
  compileCompositorGraph,
  evaluateNodeParamsAtTime,
} from '../../core/compositor/nodeGraph';
import {
  BoundedSurfaceCache,
  DEFAULT_MAX_CACHE_MEMORY_BYTES,
  DEFAULT_MAX_CACHED_SURFACES,
  type SurfaceFactory,
} from '../../core/compositor/surfaceCache';
import { clamp, computeFitDimensions } from '../../core/editing/evaluation';
import {
  applyEvaluatedMaskToRasterFrame,
  evaluateAndCoupleLayerMask,
} from '../../core/editing/maskEngine';
import { resolveTrackedPowerWindow } from '../../core/tracking';
import {
  applyGlowRaster,
  applyHalftoneRaster,
  applySharpenRaster,
  applyVignetteRaster,
  blendRgbaFrames,
  createRasterFrame,
  getOperator,
  getOperatorCompatibilityWarning,
  isOperatorFullySupported,
  type RasterFrame,
} from '../../core/operators';
import type {
  BlendMode2D,
  CompiledCompositorGraph,
  CompositorNode,
  EffectInstance,
  LayerMaskConfig,
  MediaAsset,
  MotionTrack,
  NodeGraph,
  ProColorGradingConfig,
  Scene3DState,
} from '../../core/types';

export { BoundedSurfaceCache, DEFAULT_MAX_CACHED_SURFACES };
export type { SurfaceFactory };

export type NodeRuntimeStatus =
  | 'executed'
  | 'cached'
  | 'skipped'
  | 'pending'
  | 'error'
  | 'cancelled';

export interface NodeExecutionReport {
  status: NodeRuntimeStatus;
  durationMs: number;
  message?: string;
}

export interface CompositorExecutionResult {
  outputCanvas: HTMLCanvasElement | null;
  compiled: CompiledCompositorGraph;
  nodeReports: Record<string, NodeExecutionReport>;
  cacheHits: number;
  cacheMisses: number;
  cancelled?: boolean;
  error?: string;
}

export interface MediaSourceLookup {
  source: CanvasImageSource;
  width: number;
  height: number;
  asset: MediaAsset;
  frameSignature: string;
}

export function createCanvasSurfaceFactory(): SurfaceFactory<HTMLCanvasElement> {
  return {
    create: (width, height) => {
      const c = document.createElement('canvas');
      c.width = Math.max(2, Math.round(width));
      c.height = Math.max(2, Math.round(height));
      return c;
    },
    dispose: (canvas) => {
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
      canvas.width = 0;
      canvas.height = 0;
    },
  };
}

export function blendModeToCanvasOp(mode: BlendMode2D): GlobalCompositeOperation {
  switch (mode) {
    case 'screen':
      return 'screen';
    case 'multiply':
      return 'multiply';
    case 'add':
      return 'lighter';
    case 'overlay':
      return 'overlay';
    case 'soft_light':
      return 'soft-light';
    case 'hard_light':
      return 'hard-light';
    case 'difference':
      return 'difference';
    case 'color':
      return 'color';
    case 'luminosity':
      return 'luminosity';
    case 'over':
    default:
      return 'source-over';
  }
}

/**
 * Composites `topCanvas` onto `baseCanvas` using the unified 10-mode CPU pixel blend
 * engine (`blendRgbaFrames`), guaranteeing exact parity with FFmpeg export for every
 * blend mode including `soft_light`, `color`, and `luminosity`.
 */
export function applyBlendedLayerToCanvas(
  baseCanvas: HTMLCanvasElement,
  topCanvas: HTMLCanvasElement,
  mode: BlendMode2D,
  opacity: number
): void {
  const safeOp = clamp(opacity, 0, 1);
  if (safeOp <= 0.001) return;
  const bg = readCanvasAsRasterFrame(baseCanvas);
  const fg = readCanvasAsRasterFrame(topCanvas);
  if (!bg || !fg) return;
  const dst = createRasterFrame(bg.width, bg.height);
  blendRgbaFrames(bg, fg, dst, mode, safeOp);
  writeRasterFrameToCanvas(dst, baseCanvas);
}

function readCanvasAsRasterFrame(canvas: HTMLCanvasElement): RasterFrame | null {
  const ctx = canvas.getContext('2d');
  if (!ctx || canvas.width <= 0 || canvas.height <= 0) return null;
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return {
    width: canvas.width,
    height: canvas.height,
    data: imgData.data,
  };
}

function writeRasterFrameToCanvas(frame: RasterFrame, canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext('2d');
  if (!ctx || frame.width <= 0 || frame.height <= 0) return;
  if (canvas.width !== frame.width || canvas.height !== frame.height) {
    canvas.width = frame.width;
    canvas.height = frame.height;
  }
  const outImg = ctx.createImageData(frame.width, frame.height);
  outImg.data.set(frame.data);
  ctx.putImageData(outImg, 0, 0);
}

/**
 * Applies symmetric R/B temperature balance (matching raster & FFmpeg parity).
 */
export function applyTemperatureBalanceToCanvas(
  canvas: HTMLCanvasElement,
  temperature: number
): void {
  const safeTemp = clamp(temperature, -1, 1);
  if (Math.abs(safeTemp) < 0.005) return;
  const ctx = canvas.getContext('2d');
  if (!ctx || canvas.width <= 0 || canvas.height <= 0) return;

  const shiftR = Math.round(safeTemp * 0.14 * 255);
  const shiftB = -shiftR;
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = imgData.data;
  for (let i = 0; i < data.length; i += 4) {
    const nr = data[i] + shiftR;
    const nb = data[i + 2] + shiftB;
    data[i] = nr < 0 ? 0 : nr > 255 ? 255 : nr;
    data[i + 2] = nb < 0 ? 0 : nb > 255 ? 255 : nb;
  }
  ctx.putImageData(imgData, 0, 0);
}

/**
 * Applies Lift / Gamma / Gain tone curves cleanly via a 256-entry RGB lookup table.
 */
export function applyLiftGammaGainToCanvas(
  canvas: HTMLCanvasElement,
  lift: number,
  gamma: number,
  gain: number
): void {
  if (Math.abs(lift) < 0.005 && Math.abs(gamma - 1) < 0.005 && Math.abs(gain - 1) < 0.005) {
    return;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx || canvas.width <= 0 || canvas.height <= 0) return;

  const lut = new Uint8ClampedArray(256);
  const invGamma = 1 / clamp(gamma, 0.3, 3.0);
  for (let i = 0; i < 256; i++) {
    let v = i / 255;
    v = v * gain + lift;
    v = clamp(v, 0, 1);
    if (Math.abs(gamma - 1) >= 0.005) {
      v = Math.pow(v, invGamma);
    }
    lut[i] = Math.round(clamp(v, 0, 1) * 255);
  }

  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = imgData.data;
  for (let i = 0; i < data.length; i += 4) {
    data[i] = lut[data[i]];
    data[i + 1] = lut[data[i + 1]];
    data[i + 2] = lut[data[i + 2]];
  }
  ctx.putImageData(imgData, 0, 0);
}

/**
 * Unified 5x5 luma unsharp mask delegating directly to the operator CPU reference.
 */
export function applySharpenToCanvas(canvas: HTMLCanvasElement, amount: number): void {
  const safeAmt = clamp(amount, 0, 3);
  if (safeAmt <= 0.02) return;
  const src = readCanvasAsRasterFrame(canvas);
  if (!src) return;
  const dst = createRasterFrame(src.width, src.height);
  applySharpenRaster(src, dst, safeAmt);
  writeRasterFrameToCanvas(dst, canvas);
}

/**
 * Unified cos^4 optical vignette delegating directly to the operator CPU reference.
 */
export function applyVignetteToCanvas(canvas: HTMLCanvasElement, intensity: number): void {
  const safeInt = clamp(intensity, 0, 1);
  if (safeInt <= 0.02) return;
  const src = readCanvasAsRasterFrame(canvas);
  if (!src) return;
  const dst = createRasterFrame(src.width, src.height);
  applyVignetteRaster(src, dst, safeInt);
  writeRasterFrameToCanvas(dst, canvas);
}

/**
 * Unified diffuse HDR glow delegating directly to the operator CPU reference.
 */
export function applyGlowToCanvas(
  canvas: HTMLCanvasElement,
  _scratchCanvas: HTMLCanvasElement,
  intensity: number,
  radiusPx: number
): void {
  const safeInt = clamp(intensity, 0, 1);
  if (safeInt <= 0.02) return;
  const src = readCanvasAsRasterFrame(canvas);
  if (!src) return;
  const dst = createRasterFrame(src.width, src.height);
  applyGlowRaster(src, dst, safeInt, radiusPx);
  writeRasterFrameToCanvas(dst, canvas);
}

export function applyCubeLutToCanvas(
  canvas: HTMLCanvasElement,
  lut: CubeLut3D,
  intensity: number
): void {
  const mix = clamp(intensity, 0, 1);
  if (mix <= 0.01) return;
  const ctx = canvas.getContext('2d');
  if (!ctx || canvas.width <= 0 || canvas.height <= 0) return;

  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = imgData.data;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i] / 255;
    const g = data[i + 1] / 255;
    const b = data[i + 2] / 255;
    const [lr, lg, lb] = sampleCubeLutTrilinear(lut, r, g, b);
    data[i] = Math.round(clamp(r + (lr - r) * mix, 0, 1) * 255);
    data[i + 1] = Math.round(clamp(g + (lg - g) * mix, 0, 1) * 255);
    data[i + 2] = Math.round(clamp(b + (lb - b) * mix, 0, 1) * 255);
  }
  ctx.putImageData(imgData, 0, 0);
}

/**
 * Applies Fase B5 Pro Color Grading pipeline (4-way wheels, HDR zones, RGB & HSL curves,
 * RGB mixer, HSL secondary qualifier, Power Window, and Color Space Transform) using the
 * exact same CPU reference engine baked into 33^3 .cube LUTs for FFmpeg export parity.
 */
export function applyProColorGradingToCanvas(
  canvas: HTMLCanvasElement,
  pro: ProColorGradingConfig,
  options?: {
    allowShowQualifierMask?: boolean;
    timelineSec?: number;
    motionTracks?: readonly MotionTrack[];
  }
): void {
  if (!hasActiveProColorGrading(pro)) return;
  const src = readCanvasAsRasterFrame(canvas);
  if (!src) return;
  const effectivePro =
    pro.powerWindow.enabled && pro.powerWindow.trackLink?.enabled && options?.motionTracks
      ? {
          ...pro,
          powerWindow: resolveTrackedPowerWindow(
            pro.powerWindow,
            options.motionTracks,
            options.timelineSec ?? 0
          ),
        }
      : pro;
  const dst = createRasterFrame(src.width, src.height);
  applyProColorGradingToRasterFrame(src, dst, effectivePro, {
    allowShowQualifierMask: options?.allowShowQualifierMask ?? true,
  });
  writeRasterFrameToCanvas(dst, canvas);
}

/**
 * Unified halftone delegating directly to the operator CPU reference.
 */
export function applyHalftoneToCanvas(
  canvas: HTMLCanvasElement,
  intensity: number,
  dotSize = 8
): void {
  const safeInt = clamp(intensity, 0, 1);
  if (safeInt <= 0.01) return;
  const src = readCanvasAsRasterFrame(canvas);
  if (!src) return;
  const dst = createRasterFrame(src.width, src.height);
  applyHalftoneRaster(src, dst, safeInt, dotSize);
  writeRasterFrameToCanvas(dst, canvas);
}

/**
 * Unified 2D mask (rectangle, ellipse, freehand Bézier, and animated keyframes)
 * delegating directly to the shared maskEngine used by Preview and FFmpeg export.
 */
export function applyLayerMaskToCanvas(
  targetCanvas: HTMLCanvasElement,
  _maskCanvas: HTMLCanvasElement,
  mask: LayerMaskConfig,
  localTimeSec = 0,
  timelineSec = localTimeSec,
  motionTracks?: readonly MotionTrack[]
): void {
  if (!mask.enabled) return;
  const src = readCanvasAsRasterFrame(targetCanvas);
  if (!src) return;
  const evaluated = evaluateAndCoupleLayerMask(mask, localTimeSec, timelineSec, motionTracks);
  const dst = createRasterFrame(src.width, src.height);
  applyEvaluatedMaskToRasterFrame(src, dst, evaluated);
  writeRasterFrameToCanvas(dst, targetCanvas);
}

/**
 * Executes a clip's EffectInstance[] chain onto a Canvas 2D surface using the exact
 * same unified operator registry (`src/core/operators/`) used by RasterCompositorEngine and FFmpeg.
 */
export function applyEffectsChainToCanvas(
  canvas: HTMLCanvasElement,
  effects: EffectInstance[],
  clock?: { timeSec?: number; frameIndex?: number; fps?: number; clipId?: string }
): { appliedCount: number; warnings: string[] } {
  const enabledEffects = effects.filter((e) => e.enabled);
  if (enabledEffects.length === 0) return { appliedCount: 0, warnings: [] };

  const initialFrame = readCanvasAsRasterFrame(canvas);
  if (!initialFrame) return { appliedCount: 0, warnings: [] };

  const fps = Math.max(1, Math.min(120, Math.round(clock?.fps ?? 30)));
  const timeSec = clock?.timeSec ?? 0;
  const frameIndex =
    clock?.frameIndex !== undefined
      ? Math.max(0, Math.round(clock.frameIndex))
      : Math.max(0, Math.round(timeSec * fps));

  let current = initialFrame;
  let appliedCount = 0;
  const warnings: string[] = [];

  for (const eff of enabledEffects) {
    const op = getOperator(eff.type);
    if (!op || !op.capabilities.clipEffectSupported || !isOperatorFullySupported(eff.type) || !op.applyCpu) {
      warnings.push(
        getOperatorCompatibilityWarning(eff.type) ??
          `Efecto "${eff.type}" bloqueado: sin operador completo en previsualización/exportación.`
      );
      continue;
    }
    const next = createRasterFrame(current.width, current.height);
    op.applyCpu({
      width: current.width,
      height: current.height,
      params: { ...op.defaultParams, ...eff.params },
      inputs: { in: current },
      output: next,
      timeSec,
      frameIndex,
      fps,
      nodeId: eff.id,
      clipId: clock?.clipId,
    });
    current = next;
    appliedCount++;
  }

  if (appliedCount > 0) {
    writeRasterFrameToCanvas(current, canvas);
  }
  return { appliedCount, warnings };
}

export class CanvasCompositor {
  private readonly cache: BoundedSurfaceCache<HTMLCanvasElement>;
  private readonly scratchCanvas: HTMLCanvasElement;
  private readonly maskCanvas: HTMLCanvasElement;
  private readonly activeRunByNamespace = new Map<string, number>();
  private runSeq = 0;

  constructor(
    maxCachedSurfaces = DEFAULT_MAX_CACHED_SURFACES,
    maxMemoryBytes = DEFAULT_MAX_CACHE_MEMORY_BYTES
  ) {
    const factory = createCanvasSurfaceFactory();
    this.cache = new BoundedSurfaceCache(factory, maxCachedSurfaces, maxMemoryBytes);
    this.scratchCanvas = factory.create(2, 2);
    this.maskCanvas = factory.create(2, 2);
  }

  setCacheLimits(limits: { maxEntries?: number; maxMemoryBytes?: number }): number {
    return this.cache.setLimits(limits);
  }

  setCacheMemoryLimitMb(memoryMb: number): number {
    const safeMb = Math.max(4, Math.min(2048, memoryMb));
    return this.cache.setLimits({ maxMemoryBytes: Math.round(safeMb * 1024 * 1024) });
  }

  getCacheStats() {
    return this.cache.getStats();
  }

  invalidateNamespace(cacheNamespace: string): number {
    return this.cache.invalidatePrefix(`${cacheNamespace}:`);
  }

  invalidateNode(cacheNamespace: string, nodeId: string): boolean {
    return this.cache.invalidate(`${cacheNamespace}:${nodeId}`);
  }

  executeGraph(params: {
    graph: NodeGraph;
    cacheNamespace: string;
    width: number;
    height: number;
    timelineSignature: string;
    evalTimeSec?: number;
    frameIndex?: number;
    fps?: number;
    scene3d?: Scene3DState;
    renderTimelineFrame: (targetCtx: CanvasRenderingContext2D, w: number, h: number) => void;
    resolveMediaSource?: (mediaId: string) => MediaSourceLookup | null;
    signal?: AbortSignal;
  }): CompositorExecutionResult {
    const {
      graph,
      cacheNamespace,
      width,
      height,
      timelineSignature,
      evalTimeSec = 0,
      frameIndex: rawFrameIndex,
      fps: rawFps = 30,
      scene3d,
      renderTimelineFrame,
      resolveMediaSource,
      signal,
    } = params;
    const fps = Math.max(1, Math.min(120, Math.round(rawFps)));
    const frameIndex =
      rawFrameIndex !== undefined
        ? Math.max(0, Math.round(rawFrameIndex))
        : Math.max(0, Math.round(evalTimeSec * fps));
    const exactTimeSec = frameIndex / fps;

    if (typeof graph.cacheMemoryLimitMb === 'number' && Number.isFinite(graph.cacheMemoryLimitMb)) {
      this.setCacheMemoryLimitMb(graph.cacheMemoryLimitMb);
    }

    const runId = ++this.runSeq;
    this.activeRunByNamespace.set(cacheNamespace, runId);
    const isObsolete = () =>
      Boolean(signal?.aborted) || this.activeRunByNamespace.get(cacheNamespace) !== runId;

    const compiled = compileCompositorGraph(graph);
    const nodeReports: Record<string, NodeExecutionReport> = {};

    for (const node of graph.nodes) {
      const diag = compiled.nodeDiagnostics[node.id];
      if (diag?.status === 'skipped') {
        nodeReports[node.id] = { status: 'skipped', durationMs: 0, message: diag.message };
      } else if (diag?.status === 'pending') {
        nodeReports[node.id] = { status: 'pending', durationMs: 0, message: diag.message };
      } else if (diag?.status === 'error') {
        nodeReports[node.id] = { status: 'error', durationMs: 0, message: diag.message };
      }
    }

    if (isObsolete()) {
      return {
        outputCanvas: null,
        compiled,
        nodeReports,
        cacheHits: this.cache.getStats().hits,
        cacheMisses: this.cache.getStats().misses,
        cancelled: true,
        error: 'Ejecución cancelada por proceso más reciente.',
      };
    }

    if (compiled.hasErrors) {
      return {
        outputCanvas: null,
        compiled,
        nodeReports,
        cacheHits: this.cache.getStats().hits,
        cacheMisses: this.cache.getStats().misses,
        cancelled: false,
        error: compiled.errors[0] ?? 'Error de compilación en el grafo de nodos.',
      };
    }

    const incomingEdges = new Map<string, Map<string, string>>();
    for (const edge of graph.edges) {
      let portMap = incomingEdges.get(edge.toNodeId);
      if (!portMap) {
        portMap = new Map<string, string>();
        incomingEdges.set(edge.toNodeId, portMap);
      }
      portMap.set(edge.toPort, edge.fromNodeId);
    }

    const statsBefore = this.cache.getStats();
    const signatures = new Map<string, string>();
    const surfaces = new Map<string, HTMLCanvasElement>();

    const copyCanvas = (src: HTMLCanvasElement, dst: HTMLCanvasElement) => {
      const dCtx = dst.getContext('2d');
      if (!dCtx) return;
      dCtx.save();
      dCtx.setTransform(1, 0, 0, 1, 0, 0);
      dCtx.clearRect(0, 0, width, height);
      dCtx.drawImage(src, 0, 0, width, height);
      dCtx.restore();
    };

    for (const node of compiled.orderedActiveNodes) {
      if (isObsolete()) {
        nodeReports[node.id] = {
          status: 'cancelled',
          durationMs: 0,
          message: 'Cancelado antes de procesar',
        };
        surfaces.clear();
        return {
          outputCanvas: null,
          compiled,
          nodeReports,
          cacheHits: this.cache.getStats().hits - statsBefore.hits,
          cacheMisses: this.cache.getStats().misses - statsBefore.misses,
          cancelled: true,
          error: 'Ejecución cancelada por cambio más reciente.',
        };
      }

      const startMs = performance.now();
      const ports = incomingEdges.get(node.id) ?? new Map<string, string>();
      const operator = getOperator(node.kind);

      if (node.enabled === false) {
        const primaryInId = ports.get('in') ?? ports.get('bg');
        if (primaryInId && surfaces.has(primaryInId)) {
          surfaces.set(node.id, surfaces.get(primaryInId)!);
          signatures.set(node.id, `bypass:${node.id}:${signatures.get(primaryInId) ?? ''}`);
        }
        nodeReports[node.id] = { status: 'skipped', durationMs: 0, message: 'Desactivado (bypass)' };
        continue;
      }

      if (!operator || !isOperatorFullySupported(node.kind) || !operator.applyCpu) {
        const upstreamId = ports.get('in') ?? ports.get('bg');
        const upstreamSurface = upstreamId ? surfaces.get(upstreamId) : undefined;
        if (upstreamId && upstreamSurface) {
          surfaces.set(node.id, upstreamSurface);
          signatures.set(node.id, `pending:${node.id}:${signatures.get(upstreamId) ?? ''}`);
        }
        nodeReports[node.id] = {
          status: 'pending',
          durationMs: 0,
          message:
            getOperatorCompatibilityWarning(node.kind) ??
            'Nodo pendiente de motor en fase futura (no exportable aún).',
        };
        continue;
      }

      const sortedPorts = Array.from(ports.entries()).sort((a, b) => a[0].localeCompare(b[0]));
      let inputSig = '';
      for (const [portName, fromId] of sortedPorts) {
        inputSig += `${portName}=${signatures.get(fromId) ?? 'none'}|`;
      }
      let extraSig = '';
      let externalMedia: MediaSourceLookup | null = null;
      if (node.kind === 'media_in') {
        const sourceType = node.params.source === 'media' ? 'media' : 'timeline';
        if (sourceType === 'media' && typeof node.params.mediaId === 'string') {
          externalMedia = resolveMediaSource?.(node.params.mediaId) ?? null;
          extraSig = `media:${node.params.mediaId}:${externalMedia?.frameSignature ?? 'missing'}`;
        } else {
          extraSig = `timeline:${timelineSignature}`;
        }
      }

      if (node.kind === 'particles' || node.kind === 'scene_3d') {
        extraSig = `f:${frameIndex}@${fps}:${node.kind === 'scene_3d' && scene3d ? JSON.stringify(scene3d) : ''}`;
      }

      const effectiveParams = evaluateNodeParamsAtTime(node, exactTimeSec);
      const nodeVersion = node.version ?? operator.version;
      const fullSig = `${node.kind}@${nodeVersion}:${JSON.stringify(effectiveParams)}:${inputSig}:${extraSig}`;
      const cacheKey = `${cacheNamespace}:${node.id}`;
      const cached = this.cache.getIfMatch(cacheKey, fullSig, width, height);
      if (cached) {
        surfaces.set(node.id, cached);
        signatures.set(node.id, fullSig);
        nodeReports[node.id] = {
          status: 'cached',
          durationMs: Math.round((performance.now() - startMs) * 100) / 100,
        };
        continue;
      }

      const outCanvas = this.cache.acquireWritable(cacheKey, fullSig, width, height);
      const ctx = outCanvas.getContext('2d');
      if (!ctx) {
        this.cache.invalidate(cacheKey);
        nodeReports[node.id] = { status: 'error', durationMs: 0, message: 'Sin contexto 2D' };
        continue;
      }
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, width, height);

      try {
        if (node.kind === 'media_in') {
          if (effectiveParams.source === 'media') {
            if (!externalMedia) {
              throw new Error('El recurso multimedia asignado no está listo o no existe.');
            }
            const { drawW, drawH } = computeFitDimensions(
              externalMedia.width,
              externalMedia.height,
              width,
              height,
              1
            );
            ctx.drawImage(
              externalMedia.source,
              (width - drawW) / 2,
              (height - drawH) / 2,
              drawW,
              drawH
            );
          } else {
            renderTimelineFrame(ctx, width, height);
          }
        } else if (node.kind === 'output') {
          const inSurface = surfaces.get(ports.get('in') ?? '');
          if (inSurface) {
            copyCanvas(inSurface, outCanvas);
          }
        } else {
          // Execute the exact unified CPU reference operator so Canvas preview and Raster engine are bit-identical
          const inputFrames: Record<string, RasterFrame | undefined> = {};
          for (const [portName, fromId] of ports.entries()) {
            const srcSurface = surfaces.get(fromId);
            if (srcSurface) {
              inputFrames[portName] = readCanvasAsRasterFrame(srcSurface) ?? undefined;
            }
          }
          const outFrame = createRasterFrame(width, height);
          operator.applyCpu({
            width,
            height,
            params: effectiveParams,
            inputs: inputFrames,
            output: outFrame,
            frameIndex,
            timeSec: exactTimeSec,
            fps,
            nodeId: node.id,
            clipId: cacheNamespace,
            scene3d,
          });
          writeRasterFrameToCanvas(outFrame, outCanvas);
        }

        nodeReports[node.id] = {
          status: 'executed',
          durationMs: Math.round((performance.now() - startMs) * 100) / 100,
        };
      } catch (err) {
        this.cache.invalidate(cacheKey);
        const msg = err instanceof Error ? err.message : 'Error ejecutando nodo';
        nodeReports[node.id] = { status: 'error', durationMs: 0, message: msg };
        surfaces.clear();
        return {
          outputCanvas: null,
          compiled,
          nodeReports,
          cacheHits: this.cache.getStats().hits - statsBefore.hits,
          cacheMisses: this.cache.getStats().misses - statsBefore.misses,
          cancelled: false,
          error: `Error en nodo "${node.label}": ${msg}`,
        };
      } finally {
        ctx.restore();
      }

      surfaces.set(node.id, outCanvas);
      signatures.set(node.id, fullSig);
    }

    const outputNode = compiled.orderedActiveNodes.find((n) => n.kind === 'output');
    const finalCanvas = outputNode ? surfaces.get(outputNode.id) ?? null : null;
    const statsAfter = this.cache.getStats();

    return {
      outputCanvas: finalCanvas,
      compiled,
      nodeReports,
      cacheHits: statsAfter.hits - statsBefore.hits,
      cacheMisses: statsAfter.misses - statsBefore.misses,
      cancelled: false,
      error: compiled.hasPendingActiveNodes
        ? `Nodos pendientes sin motor en ruta activa: ${compiled.pendingNodeIds
            .map((id) => graph.nodes.find((n) => n.id === id)?.label ?? id)
            .join(', ')}`
        : undefined,
    };
  }

  getScratchCanvas(width: number, height: number): HTMLCanvasElement {
    if (this.scratchCanvas.width !== width || this.scratchCanvas.height !== height) {
      this.scratchCanvas.width = Math.max(2, width);
      this.scratchCanvas.height = Math.max(2, height);
    }
    return this.scratchCanvas;
  }

  getMaskCanvas(width: number, height: number): HTMLCanvasElement {
    if (this.maskCanvas.width !== width || this.maskCanvas.height !== height) {
      this.maskCanvas.width = Math.max(2, width);
      this.maskCanvas.height = Math.max(2, height);
    }
    return this.maskCanvas;
  }

  dispose(): void {
    this.activeRunByNamespace.clear();
    this.cache.dispose();
    this.scratchCanvas.width = 0;
    this.scratchCanvas.height = 0;
    this.maskCanvas.width = 0;
    this.maskCanvas.height = 0;
  }
}

export type { CompositorNode };

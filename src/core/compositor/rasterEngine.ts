import {
  applyColorGradeRaster,
  applyMergeRaster,
  applyTransform2dRaster,
  clearRasterFrame,
  cloneRasterFrame,
  createRasterFrame,
  getOperator,
  getOperatorCompatibilityWarning,
  isOperatorFullySupported,
  readRasterPixel,
  type RasterFrame,
} from '../operators';
import type {
  CompiledCompositorGraph,
  EffectInstance,
  MediaAsset,
  NodeGraph,
  Scene3DState,
} from '../types';
import {
  compileCompositorGraph,
  evaluateNodeParamsAtTime,
} from './nodeGraph';
import {
  BoundedSurfaceCache,
  DEFAULT_MAX_CACHE_MEMORY_BYTES,
  DEFAULT_MAX_CACHED_SURFACES,
} from './surfaceCache';

export {
  applyColorGradeRaster,
  applyMergeRaster,
  applyTransform2dRaster,
  clearRasterFrame,
  cloneRasterFrame,
  createRasterFrame,
  readRasterPixel,
};
export type { RasterFrame };

export interface RasterMediaLookup {
  frame: RasterFrame;
  asset: MediaAsset;
  frameSignature: string;
}

export type RasterNodeRuntimeStatus =
  | 'executed'
  | 'cached'
  | 'skipped'
  | 'pending'
  | 'error'
  | 'cancelled';

export interface RasterNodeExecutionReport {
  status: RasterNodeRuntimeStatus;
  durationMs: number;
  message?: string;
}

export interface RasterExecutionResult {
  outputFrame: RasterFrame | null;
  compiled: CompiledCompositorGraph;
  nodeReports: Record<string, RasterNodeExecutionReport>;
  cacheHits: number;
  cacheMisses: number;
  cancelled: boolean;
  error?: string;
}

/**
 * Executes a clip's EffectInstance[] chain sequentially using the unified operator registry.
 * Throws if an enabled effect has no preview/export operator implementation.
 */
export function executeEffectChainRaster(
  src: RasterFrame,
  effects: EffectInstance[],
  clock?: { timeSec?: number; frameIndex?: number; fps?: number; clipId?: string }
): RasterFrame {
  let current = cloneRasterFrame(src);
  const fps = Math.max(1, Math.min(120, Math.round(clock?.fps ?? 30)));
  const timeSec = clock?.timeSec ?? 0;
  const frameIndex =
    clock?.frameIndex !== undefined
      ? Math.max(0, Math.round(clock.frameIndex))
      : Math.max(0, Math.round(timeSec * fps));
  for (const eff of effects) {
    if (!eff.enabled) continue;
    const op = getOperator(eff.type);
    if (!op || !op.capabilities.clipEffectSupported || !isOperatorFullySupported(eff.type) || !op.applyCpu) {
      const warn =
        getOperatorCompatibilityWarning(eff.type) ??
        `El efecto "${eff.type}" no dispone de operador ejecutable en el registro unificado.`;
      throw new Error(warn);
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
    current.data.fill(0);
    current = next;
  }
  return current;
}

export class RasterCompositorEngine {
  private readonly cache: BoundedSurfaceCache<RasterFrame>;
  private readonly activeRunByNamespace = new Map<string, number>();
  private runSeq = 0;

  constructor(
    maxCachedSurfaces = DEFAULT_MAX_CACHED_SURFACES,
    maxMemoryBytes = DEFAULT_MAX_CACHE_MEMORY_BYTES
  ) {
    this.cache = new BoundedSurfaceCache<RasterFrame>(
      {
        create: (w, h) => createRasterFrame(w, h),
        dispose: (frame) => {
          frame.data.fill(0);
          frame.width = 0;
          frame.height = 0;
        },
        estimateBytes: (w, h) => Math.max(2, Math.round(w)) * Math.max(2, Math.round(h)) * 4,
      },
      maxCachedSurfaces,
      maxMemoryBytes
    );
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
    renderTimelineFrame: (width: number, height: number) => RasterFrame;
    resolveMediaSource?: (mediaId: string) => RasterMediaLookup | null;
    signal?: AbortSignal;
  }): RasterExecutionResult {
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
    const nodeReports: Record<string, RasterNodeExecutionReport> = {};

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
        outputFrame: null,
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
        outputFrame: null,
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
    const frames = new Map<string, RasterFrame>();

    for (const node of compiled.orderedActiveNodes) {
      if (isObsolete()) {
        nodeReports[node.id] = {
          status: 'cancelled',
          durationMs: 0,
          message: 'Cancelado antes de procesar',
        };
        frames.clear();
        return {
          outputFrame: null,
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
        if (primaryInId && frames.has(primaryInId)) {
          frames.set(node.id, frames.get(primaryInId)!);
          signatures.set(node.id, `bypass:${node.id}:${signatures.get(primaryInId) ?? ''}`);
        }
        nodeReports[node.id] = {
          status: 'skipped',
          durationMs: 0,
          message: 'Desactivado (bypass)',
        };
        continue;
      }

      if (!operator || !isOperatorFullySupported(node.kind) || !operator.applyCpu) {
        const upstreamId = ports.get('in') ?? ports.get('bg');
        const upstreamFrame = upstreamId ? frames.get(upstreamId) : undefined;
        if (upstreamId && upstreamFrame) {
          frames.set(node.id, upstreamFrame);
          signatures.set(node.id, `pending:${node.id}:${signatures.get(upstreamId) ?? ''}`);
        }
        nodeReports[node.id] = {
          status: 'pending',
          durationMs: 0,
          message:
            getOperatorCompatibilityWarning(node.kind) ??
            'Nodo pendiente de motor en fase futura (no exportable).',
        };
        continue;
      }

      const sortedPorts = Array.from(ports.entries()).sort((a, b) => a[0].localeCompare(b[0]));
      let inputSig = '';
      for (const [portName, fromId] of sortedPorts) {
        inputSig += `${portName}=${signatures.get(fromId) ?? 'none'}|`;
      }

      let extraSig = '';
      let externalMedia: RasterMediaLookup | null = null;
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
        frames.set(node.id, cached);
        signatures.set(node.id, fullSig);
        nodeReports[node.id] = {
          status: 'cached',
          durationMs: Math.round((performance.now() - startMs) * 100) / 100,
        };
        continue;
      }

      const outFrame = this.cache.acquireWritable(cacheKey, fullSig, width, height);
      clearRasterFrame(outFrame);

      try {
        const inputFrames: Record<string, RasterFrame | undefined> = {};
        for (const [portName, fromId] of ports.entries()) {
          inputFrames[portName] = frames.get(fromId);
        }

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
          renderTimelineFrame,
          resolveMediaFrame: (mediaId) =>
            externalMedia && externalMedia.asset.id === mediaId
              ? externalMedia.frame
              : resolveMediaSource?.(mediaId)?.frame ?? null,
        });

        nodeReports[node.id] = {
          status: 'executed',
          durationMs: Math.round((performance.now() - startMs) * 100) / 100,
        };
      } catch (err) {
        this.cache.invalidate(cacheKey);
        const msg = err instanceof Error ? err.message : 'Error ejecutando nodo raster';
        nodeReports[node.id] = { status: 'error', durationMs: 0, message: msg };
        frames.clear();
        return {
          outputFrame: null,
          compiled,
          nodeReports,
          cacheHits: this.cache.getStats().hits - statsBefore.hits,
          cacheMisses: this.cache.getStats().misses - statsBefore.misses,
          cancelled: false,
          error: `Error en nodo "${node.label}": ${msg}`,
        };
      }

      frames.set(node.id, outFrame);
      signatures.set(node.id, fullSig);
    }

    const outputNode = compiled.orderedActiveNodes.find((n) => n.kind === 'output');
    const finalFrame = outputNode ? frames.get(outputNode.id) ?? null : null;
    const statsAfter = this.cache.getStats();

    return {
      outputFrame: finalFrame,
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

  dispose(): void {
    this.activeRunByNamespace.clear();
    this.cache.dispose();
  }
}

import {
  computeSourceTimeAtLocalSec,
  evaluateClipParityState,
  getActiveClipsAtTime,
} from '../editing/evaluation';
import { evaluateLayerMaskAtTime } from '../editing/maskEngine';
import type {
  NarrativeProject,
  PreviewComparisonMode,
  PreviewQuality,
} from '../types';

export interface PreviewQualitySpec {
  id: PreviewQuality;
  scale: number;
  percent: 25 | 50 | 75 | 100;
  label: string;
  shortLabel: string;
  description: string;
}

export const PREVIEW_QUALITY_SPECS: Record<PreviewQuality, PreviewQualitySpec> = {
  quarter: {
    id: 'quarter',
    scale: 0.25,
    percent: 25,
    label: 'Vista 25% (4 GB RAM)',
    shortLabel: '25%',
    description: 'Máxima fluidez en equipos con 4 GB de RAM y múltiples capas.',
  },
  half: {
    id: 'half',
    scale: 0.5,
    percent: 50,
    label: 'Vista 50% (Ligera)',
    shortLabel: '50%',
    description: 'Equilibrio recomendado para edición diaria.',
  },
  threeQuarter: {
    id: 'threeQuarter',
    scale: 0.75,
    percent: 75,
    label: 'Vista 75% (Equilibrada)',
    shortLabel: '75%',
    description: 'Mayor nitidez con carga moderada en color y máscaras.',
  },
  full: {
    id: 'full',
    scale: 1,
    percent: 100,
    label: 'Vista 100% (Nativa)',
    shortLabel: '100%',
    description: 'Resolución completa idéntica a la exportación final.',
  },
};

export const PREVIEW_QUALITY_ORDER: readonly PreviewQuality[] = [
  'quarter',
  'half',
  'threeQuarter',
  'full',
];

export const DEFAULT_PREVIEW_MEMORY_CACHE_MB = 32;
export const DEFAULT_PREVIEW_DISK_CACHE_MB = 128;

export function getPreviewScaleFactor(quality: PreviewQuality): number {
  return PREVIEW_QUALITY_SPECS[quality]?.scale ?? 0.5;
}

export function getLowerPreviewQuality(quality: PreviewQuality): PreviewQuality | null {
  const idx = PREVIEW_QUALITY_ORDER.indexOf(quality);
  if (idx <= 0) return null;
  return PREVIEW_QUALITY_ORDER[idx - 1];
}

/**
 * Computes deterministic even-pixel dimensions for the requested preview quality
 * (minimum 160x90, never exceeding project native dimensions).
 */
export function computePreviewDimensions(
  projectWidth: number,
  projectHeight: number,
  quality: PreviewQuality
): { width: number; height: number; scale: number } {
  const scale = getPreviewScaleFactor(quality);
  const safeW = Math.max(160, Math.round(projectWidth));
  const safeH = Math.max(90, Math.round(projectHeight));

  const scaledW = Math.min(safeW, Math.max(160, Math.round((safeW * scale) / 2) * 2));
  const scaledH = Math.min(safeH, Math.max(90, Math.round((safeH * scale) / 2) * 2));

  return {
    width: scaledW % 2 === 0 ? scaledW : scaledW + 1,
    height: scaledH % 2 === 0 ? scaledH : scaledH + 1,
    scale,
  };
}

export function estimateRgbaFrameBytes(width: number, height: number): number {
  return Math.max(1, Math.round(width)) * Math.max(1, Math.round(height)) * 4;
}

export function quantizeTimelineFrameIndex(timeSec: number, fps: number): number {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  return Math.max(0, Math.round(Math.max(0, timeSec) * safeFps));
}

export function frameIndexToTimeSec(frameIndex: number, fps: number): number {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  return Math.max(0, frameIndex) / safeFps;
}

/**
 * Deterministic 128-bit hex fingerprint (four independent 32-bit FNV-1a lanes)
 * with zero Node crypto / WebCrypto async overhead — identical in browser, Node, and tests.
 */
export function hashStringHex32(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let h3 = 0x85ebca6b;
  let h4 = 0xc2b2ae35;

  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ ((c + i) & 0xffff), 0x01000193);
    h3 = Math.imul(h3 ^ ((c * 31 + i * 7) & 0xffff), 0x85ebca6b);
    h4 = Math.imul(h4 ^ ((c * 17 + i * 13) & 0xffff), 0xc2b2ae35);
  }

  const toHex = (n: number) => (n >>> 0).toString(16).padStart(8, '0');
  return `${toHex(h1)}${toHex(h2)}${toHex(h3)}${toHex(h4)}`;
}

/**
 * Computes a deterministic content-addressed fingerprint for a timeline frame.
 * Any change to an active clip, color grade, adjustment layer, mask keyframe,
 * active effect, track visibility, or project nodeGraph changes this hash —
 * while edits to unrelated parts of the timeline preserve cached frames!
 */
export function computePreviewFrameSignature(
  project: NarrativeProject,
  timeSec: number,
  quality: PreviewQuality,
  options?: {
    comparisonMode?: PreviewComparisonMode;
    splitPosition?: number;
    useProxies?: boolean;
  }
): {
  frameIndex: number;
  frameTimeSec: number;
  width: number;
  height: number;
  signature: string;
  cacheKey: string;
} {
  const fps = project.settings.fps > 0 ? project.settings.fps : 30;
  const frameIndex = quantizeTimelineFrameIndex(timeSec, fps);
  const frameTimeSec = frameIndexToTimeSec(frameIndex, fps);
  const dims = computePreviewDimensions(project.settings.width, project.settings.height, quality);
  const activeItems = getActiveClipsAtTime(project, frameTimeSec);
  const assetMap = new Map(project.media.map((m) => [m.id, m]));
  const compMode = options?.comparisonMode ?? 'off';
  const splitBucket =
    compMode === 'split_vertical' || compMode === 'split_horizontal'
      ? Math.round((options?.splitPosition ?? 0.5) * 200)
      : 0;
  const useProxies = options?.useProxies ?? project.settings.useProxiesInPreview ?? true;

  const visualActive = activeItems
    .filter((item) => item.clip.kind !== 'audio' && !item.track.hidden)
    .map((item) => {
      const { clip, track, localTimeSec } = item;
      const asset = clip.mediaId ? assetMap.get(clip.mediaId) : undefined;
      const evaluatedTransform = evaluateClipParityState(
        clip,
        track,
        project.tracks,
        localTimeSec
      ).transform;
      const srcTime =
        clip.kind === 'video'
          ? computeSourceTimeAtLocalSec(clip, localTimeSec).toFixed(4)
          : 'static';
      const evaluatedMask =
        clip.adjustment?.mask?.enabled
          ? evaluateLayerMaskAtTime(clip.adjustment.mask, localTimeSec)
          : null;

      return {
        id: clip.id,
        kind: clip.kind,
        trackId: track.id,
        trackOrder: track.order,
        mediaId: clip.mediaId ?? null,
        mediaPath: asset
          ? useProxies && asset.proxyRelativePath && asset.proxyStatus !== 'invalid'
            ? asset.proxyRelativePath
            : asset.relativePath
          : null,
        srcTime,
        localTime:
          clip.textStyle?.kineticPreset && clip.textStyle.kineticPreset !== 'none'
            ? localTimeSec.toFixed(3)
            : clip.transitionIn || clip.transitionOut
              ? localTimeSec.toFixed(3)
              : '0',
        transform: {
          x: Number(evaluatedTransform.x.toFixed(4)),
          y: Number(evaluatedTransform.y.toFixed(4)),
          scale: Number(evaluatedTransform.scale.toFixed(4)),
          rotationDeg: Number(evaluatedTransform.rotationDeg.toFixed(3)),
          opacity: Number(evaluatedTransform.opacity.toFixed(4)),
        },
        colorCorrection: clip.colorCorrection ?? null,
        effects: clip.effects.filter((fx) => fx.enabled),
        adjustment: clip.adjustment
          ? {
              enabled: clip.adjustment.enabled,
              blendMode: clip.adjustment.blendMode,
              influenceMode: clip.adjustment.influenceMode,
              targetTrackIds: clip.adjustment.targetTrackIds,
              blurAmount: clip.adjustment.blurAmount ?? 0,
              sharpenAmount: clip.adjustment.sharpenAmount ?? 0,
              vignetteAmount: clip.adjustment.vignetteAmount ?? 0,
              glowAmount: clip.adjustment.glowAmount ?? 0,
              mask: evaluatedMask,
              nodeGraph: clip.adjustment.nodeGraph?.enabled ? clip.adjustment.nodeGraph : null,
            }
          : null,
        textStyle: clip.textStyle ?? null,
        transitionIn: clip.transitionIn ?? null,
        transitionOut: clip.transitionOut ?? null,
      };
    });

  const payload = JSON.stringify({
    v: 'b3-1',
    w: dims.width,
    h: dims.height,
    fps,
    bg: project.settings.backgroundColor,
    compMode,
    splitBucket,
    nodeGraph:
      compMode !== 'bypass' && project.nodeGraph?.enabled
        ? {
            nodes: project.nodeGraph.nodes,
            edges: project.nodeGraph.edges,
            t: project.nodeGraph.nodes.some((n) => (n.keyframes?.length ?? 0) > 0)
              ? frameTimeSec.toFixed(3)
              : '0',
          }
        : null,
    items: visualActive,
  });

  const signature = hashStringHex32(payload);
  const cacheKey = `${quality}:${frameIndex}:${compMode}:${splitBucket}`;

  return {
    frameIndex,
    frameTimeSec,
    width: dims.width,
    height: dims.height,
    signature,
    cacheKey,
  };
}

export interface PreviewMemoryPlan {
  quality: PreviewQuality;
  width: number;
  height: number;
  bytesPerFrame: number;
  memoryBudgetBytes: number;
  estimatedCapacityFrames: number;
}

export function computePreviewMemoryPlan(
  project: NarrativeProject,
  quality: PreviewQuality
): PreviewMemoryPlan {
  const dims = computePreviewDimensions(project.settings.width, project.settings.height, quality);
  const bytesPerFrame = estimateRgbaFrameBytes(dims.width, dims.height);
  const mb = project.settings.previewMemoryCacheMb ?? DEFAULT_PREVIEW_MEMORY_CACHE_MB;
  const memoryBudgetBytes = Math.max(4, mb) * 1024 * 1024;
  const estimatedCapacityFrames = Math.max(1, Math.floor(memoryBudgetBytes / bytesPerFrame));
  return {
    quality,
    width: dims.width,
    height: dims.height,
    bytesPerFrame,
    memoryBudgetBytes,
    estimatedCapacityFrames,
  };
}

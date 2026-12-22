import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getBuiltinCubeLut,
  parseCubeLut,
  type CubeLut3D,
} from '../../core/color/cubeLut';
import {
  analyzeFrameColorTechnical,
  type FrameColorAnalysisReport,
} from '../../core/color/frameAnalysis';
import {
  computeSourceTimeAtLocalSec,
  evaluateAutoDuckingGainFactor,
  evaluateClipParityState,
  getActiveClipsAtTime,
  normalizeAudioProcessing,
} from '../../core/editing/evaluation';
import type { SurfaceCacheStats } from '../../core/compositor/surfaceCache';
import {
  clampSplitPosition,
  comparisonModeNeedsAfterPass,
  comparisonModeNeedsBeforePass,
  composeAbComparisonCanvas,
} from '../../core/preview/abComparison';
import { PreviewFrameMemoryCache } from '../../core/preview/frameCache';
import {
  PlaybackPerformanceTracker,
  type PlaybackTelemetrySnapshot,
} from '../../core/preview/playbackStats';
import {
  computePreviewDimensions,
  computePreviewFrameSignature,
  DEFAULT_PREVIEW_MEMORY_CACHE_MB,
  estimateRgbaFrameBytes,
  frameIndexToTimeSec,
} from '../../core/preview/previewEngine';
import {
  PreviewRenderScheduler,
  type BackgroundRenderProgress,
  type BackgroundRenderTask,
} from '../../core/preview/renderScheduler';
import type {
  Lut3DConfig,
  MediaAsset,
  NarrativeProject,
  PreviewComparisonMode,
  PreviewDiskCacheStats,
  PreviewMemoryCacheStats,
  PreviewQuality,
  TimelineClip,
  TimelineTrack,
  WorkMode,
} from '../../core/types';
import {
  clearProjectPreviewDiskCache,
  fetchDiskPreviewFrameBlob,
  fetchPreviewDiskCacheStats,
  getProjectFileUrl,
  renderServerPreviewFrameBlob,
  storeDiskPreviewFrameBlob,
} from '../api';
import {
  CanvasCompositor,
  type MediaSourceLookup,
  type NodeExecutionReport,
} from '../compositor/canvasCompositor';
import { renderColorScope, type ColorScopeMode } from './preview/colorScopes';
import {
  ComparisonBypassBadge,
  PreviewComparisonToolbar,
} from './preview/PreviewComparisonToolbar';
import { PreviewTransportBar } from './preview/PreviewTransportBar';
import {
  drawSafeZonesOverlay,
  renderTimelineFrameToCanvas,
} from './preview/timelineFrameRenderer';
import { VideoScopesPanel } from './preview/VideoScopesPanel';
import {
  applyMasterLimiterToNode,
  createClipAudioDspChain,
  createLiveAudioMeterScratch,
  createWebAudioMasterGraph,
  disconnectClipAudioDspChain,
  disposeWebAudioMasterGraph,
  sampleLiveMasterAudioMetrics,
  syncWebAudioBuses,
  updateClipAudioDspChain,
  type AudioDspChain,
  type LiveMasterAudioMetrics,
  type WebAudioMasterGraph,
} from './preview/webAudioPlayer';

interface PreviewMonitorProps {
  project: NarrativeProject;
  workMode: WorkMode;
  playheadSec: number;
  totalDurationSec: number;
  isPlaying: boolean;
  previewQuality: PreviewQuality;
  useProxiesInPreview: boolean;
  onChangePreviewQuality: (q: PreviewQuality) => void;
  onToggleUseProxies: (enabled: boolean) => void;
  onProxyLoadFallback?: (mediaId: string) => void;
  onTogglePlay: () => void;
  onSeek: (sec: number) => void;
  onStepFrame: (dir: -1 | 1) => void;
  onNodeReportsChange?: (
    reports: Record<string, NodeExecutionReport>,
    error: string | null,
    cacheStats?: SurfaceCacheStats
  ) => void;
  onAudioMetricsChange?: (metrics: LiveMasterAudioMetrics) => void;
  enableLiveColorAnalysis?: boolean;
  onFrameAnalysisChange?: (stats: FrameColorAnalysisReport) => void;
}

interface PooledMedia<T extends HTMLMediaElement> {
  el: T;
  url: string;
  mediaId: string;
  isProxy: boolean;
  audioChain?: AudioDspChain;
  cleanupListeners?: () => void;
}

const MAX_ACTIVE_CLIP_ELEMENTS = 24;
const PRELOAD_WINDOW_BEFORE_SEC = 1.5;
const PRELOAD_WINDOW_AFTER_SEC = 2.5;
const BG_PRERENDER_WINDOW_FRAMES = 18;

function disposeCachedCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}

function cloneCanvasForCache(src: HTMLCanvasElement): HTMLCanvasElement {
  const copy = document.createElement('canvas');
  copy.width = src.width;
  copy.height = src.height;
  const cctx = copy.getContext('2d');
  if (cctx) {
    cctx.drawImage(src, 0, 0);
  }
  return copy;
}

function blobToCanvas(blob: Blob, width: number, height: number): Promise<HTMLCanvasElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const cctx = canvas.getContext('2d');
      if (cctx) {
        cctx.drawImage(img, 0, 0, width, height);
      }
      resolve(canvas);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('No se pudo decodificar el fotograma desde la caché de disco.'));
    };
    img.src = url;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
          return;
        }
        canvas.toBlob((pngBlob) => resolve(pngBlob), 'image/png');
      },
      'image/webp',
      0.88
    );
  });
}

export const PreviewMonitor: React.FC<PreviewMonitorProps> = ({
  project,
  workMode,
  playheadSec,
  totalDurationSec,
  isPlaying,
  previewQuality,
  useProxiesInPreview,
  onChangePreviewQuality,
  onToggleUseProxies,
  onProxyLoadFallback,
  onTogglePlay,
  onSeek,
  onStepFrame,
  onNodeReportsChange,
  onAudioMetricsChange,
  enableLiveColorAnalysis = false,
  onFrameAnalysisChange,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const scopeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const videoPoolRef = useRef<Map<string, PooledMedia<HTMLVideoElement>>>(new Map());
  const audioPoolRef = useRef<Map<string, PooledMedia<HTMLAudioElement>>>(new Map());
  const imagePoolRef = useRef<Map<string, { el: HTMLImageElement; url: string }>>(new Map());
  const customLutCacheRef = useRef<Map<string, CubeLut3D | 'loading' | 'error'>>(new Map());
  const failedProxyIdsRef = useRef<Set<string>>(new Set());
  const audioGraphRef = useRef<WebAudioMasterGraph | null>(null);

  const compositorRef = useRef<CanvasCompositor | null>(null);
  const clipScratchRef = useRef<HTMLCanvasElement | null>(null);
  const adjScratchRef = useRef<HTMLCanvasElement | null>(null);
  const beforeScratchRef = useRef<HTMLCanvasElement | null>(null);
  const afterScratchRef = useRef<HTMLCanvasElement | null>(null);
  const lastReportSigRef = useRef<string>('');
  const lastTelemetryEmitRef = useRef<number>(0);

  // Phase B3: Bounded RAM frame cache, cooperative background scheduler, and real playback tracker
  const memoryFrameCacheRef = useRef<PreviewFrameMemoryCache<HTMLCanvasElement> | null>(null);
  const schedulerRef = useRef<PreviewRenderScheduler>(new PreviewRenderScheduler());
  const trackerRef = useRef<PlaybackPerformanceTracker>(
    new PlaybackPerformanceTracker(project.settings.fps)
  );
  const diskUploadAbortRef = useRef<AbortController | null>(null);
  const diskLookupInFlightRef = useRef<Set<string>>(new Set());

  const [showSafeZones, setShowSafeZones] = useState(false);
  const [showScopes, setShowScopes] = useState(false);
  const [scopeMode, setScopeMode] = useState<ColorScopeMode>('histogram');
  const [technicalStats, setTechnicalStats] = useState<FrameColorAnalysisReport | null>(null);
  const [comparisonMode, setComparisonMode] = useState<PreviewComparisonMode>('off');
  const [splitPosition, setSplitPosition] = useState<number>(0.5);
  const [draggingSplit, setDraggingSplit] = useState(false);
  const [nodeWarning, setNodeWarning] = useState<string | null>(null);
  const [frameBump, setFrameBump] = useState(0);
  const [vuDb, setVuDb] = useState<number>(-60);
  const [telemetry, setTelemetry] = useState<PlaybackTelemetrySnapshot>(() =>
    trackerRef.current.getSnapshot()
  );
  const [bgRenderProgress, setBgRenderProgress] = useState<BackgroundRenderProgress>(() =>
    schedulerRef.current.getProgress()
  );
  const [memoryCacheStats, setMemoryCacheStats] = useState<PreviewMemoryCacheStats>({
    entries: 0,
    maxEntries: 64,
    memoryBytesUsed: 0,
    maxMemoryBytes: DEFAULT_PREVIEW_MEMORY_CACHE_MB * 1024 * 1024,
    hits: 0,
    misses: 0,
    evictions: 0,
  });
  const [diskCacheStats, setDiskCacheStats] = useState<PreviewDiskCacheStats | null>(null);

  const previewDims = useMemo(
    () =>
      computePreviewDimensions(project.settings.width, project.settings.height, previewQuality),
    [project.settings.width, project.settings.height, previewQuality]
  );
  const { width: renderWidth, height: renderHeight, scale: scaleFactor } = previewDims;

  const assetMap = useMemo(
    () => new Map<string, MediaAsset>(project.media.map((m) => [m.id, m])),
    [project.media]
  );

  const hasAnyProxy = useMemo(
    () => project.media.some((m) => m.kind === 'video' && Boolean(m.proxyRelativePath)),
    [project.media]
  );

  const activeProxyCount = useMemo(
    () =>
      project.media.filter(
        (m) =>
          m.kind === 'video' &&
          Boolean(m.proxyRelativePath) &&
          m.proxyStatus !== 'invalid' &&
          !failedProxyIdsRef.current.has(m.id)
      ).length,
    [project.media, frameBump]
  );

  const ensureMemoryCache = useCallback(() => {
    const budgetMb = project.settings.previewMemoryCacheMb ?? DEFAULT_PREVIEW_MEMORY_CACHE_MB;
    const budgetBytes = Math.max(4, budgetMb) * 1024 * 1024;
    if (!memoryFrameCacheRef.current) {
      memoryFrameCacheRef.current = new PreviewFrameMemoryCache<HTMLCanvasElement>({
        maxEntries: 96,
        maxMemoryBytes: budgetBytes,
        disposeValue: disposeCachedCanvas,
      });
    } else {
      memoryFrameCacheRef.current.setLimits({ maxMemoryBytes: budgetBytes });
    }
    return memoryFrameCacheRef.current;
  }, [project.settings.previewMemoryCacheMb]);

  const refreshDiskCacheStats = useCallback(async () => {
    try {
      const stats = await fetchPreviewDiskCacheStats(project.id);
      setDiskCacheStats(stats);
    } catch {
      // Non-fatal if server unavailable during rapid project switching
    }
  }, [project.id]);

  // Load disk cache stats when opening or switching project
  useEffect(() => {
    void refreshDiskCacheStats();
  }, [refreshDiskCacheStats]);

  // Keep tracker target FPS & play state synced with real transport
  useEffect(() => {
    trackerRef.current.setTargetFps(project.settings.fps);
  }, [project.settings.fps]);

  useEffect(() => {
    if (isPlaying) {
      schedulerRef.current.cancelBackground();
      trackerRef.current.startPlayback(performance.now());
      setTelemetry(trackerRef.current.getSnapshot());
    } else {
      trackerRef.current.stopPlayback();
      setTelemetry(trackerRef.current.getSnapshot());
    }
  }, [isPlaying]);

  // Cancel any in-flight background pre-render if project structure or preview quality changes
  useEffect(() => {
    schedulerRef.current.cancelBackground();
    setBgRenderProgress(schedulerRef.current.getProgress());
  }, [project.id, project.clips, project.tracks, project.nodeGraph, previewQuality]);

  // Clear proxy failure marker when an asset gets regenerated/updated
  useEffect(() => {
    for (const m of project.media) {
      if (m.proxyStatus === 'ready') {
        failedProxyIdsRef.current.delete(m.id);
      }
    }
  }, [project.media]);

  // Resume AudioContext & drive live master VU + LUFS/TruePeak/Spectrum/Phase metering
  useEffect(() => {
    if (!isPlaying) {
      setVuDb(-60);
      onAudioMetricsChange?.({
        rmsDb: -60,
        leftRmsDb: -60,
        rightRmsDb: -60,
        momentaryLufs: -70,
        truePeakDbtp: -96,
        phaseCorrelation: 1,
        spectrumBands: new Array(32).fill(0),
      });
      return;
    }
    const audioCtx = audioGraphRef.current?.ctx;
    if (audioCtx && audioCtx.state === 'suspended') {
      void audioCtx.resume().catch(() => undefined);
    }

    let rafId = 0;
    const scratch = createLiveAudioMeterScratch(2048);
    let lastEmitMs = 0;

    const tickVu = () => {
      const graph = audioGraphRef.current;
      if (graph) {
        const metrics = sampleLiveMasterAudioMetrics(graph, scratch);
        setVuDb((prev) => (Math.abs(prev - metrics.rmsDb) > 0.25 ? metrics.rmsDb : prev));
        const nowMs = performance.now();
        if (onAudioMetricsChange && nowMs - lastEmitMs >= 55) {
          lastEmitMs = nowMs;
          onAudioMetricsChange(metrics);
        }
      }
      rafId = requestAnimationFrame(tickVu);
    };
    rafId = requestAnimationFrame(tickVu);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, onAudioMetricsChange]);

  useEffect(() => {
    if (audioGraphRef.current?.masterLimiter) {
      applyMasterLimiterToNode(audioGraphRef.current.masterLimiter, project.settings);
    }
  }, [project.settings.masterLimiterEnabled, project.settings.masterLimiterCeilingDb]);

  useEffect(() => {
    if (audioGraphRef.current) {
      syncWebAudioBuses(
        audioGraphRef.current,
        project.audioBuses,
        comparisonMode === 'bypass'
      );
    }
  }, [project.audioBuses, comparisonMode]);

  // Interactive pointer dragging for split A/B divider
  const updateSplitFromPointer = useCallback(
    (clientX: number, clientY: number) => {
      const el = viewportRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      if (comparisonMode === 'split_vertical') {
        setSplitPosition(clampSplitPosition((clientX - rect.left) / rect.width));
      } else if (comparisonMode === 'split_horizontal') {
        setSplitPosition(clampSplitPosition((clientY - rect.top) / rect.height));
      }
    },
    [comparisonMode]
  );

  useEffect(() => {
    if (!draggingSplit) return;
    const onMove = (e: PointerEvent) => updateSplitFromPointer(e.clientX, e.clientY);
    const onUp = () => setDraggingSplit(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [draggingSplit, updateSplitFromPointer]);

  const handleStartBackgroundPrerender = useCallback(() => {
    if (project.clips.length === 0 || isPlaying) return;
    const fps = Math.max(1, project.settings.fps || 30);
    const stepFrames = Math.max(1, Math.round(fps / 4)); // 4 reference frames per second across window
    const startFrame = Math.max(0, Math.round(playheadSec * fps));
    const maxFrame = Math.max(startFrame, Math.floor(totalDurationSec * fps));
    const memCache = ensureMemoryCache();

    const tasks: BackgroundRenderTask[] = [];
    for (let i = 0; i < BG_PRERENDER_WINDOW_FRAMES; i++) {
      const frameIndex = startFrame + i * stepFrames;
      if (frameIndex > maxFrame) break;
      const timeSec = frameIndexToTimeSec(frameIndex, fps);
      const sigInfo = computePreviewFrameSignature(project, timeSec, previewQuality, {
        comparisonMode: 'off',
        useProxies: false,
      });

      tasks.push({
        id: `bg_${frameIndex}_${sigInfo.signature}`,
        frameIndex,
        timeSec,
        signature: sigInfo.signature,
        run: async (signal) => {
          const { blob } = await renderServerPreviewFrameBlob(
            project.id,
            timeSec,
            previewQuality,
            signal
          );
          if (signal.aborted) return;
          const decoded = await blobToCanvas(blob, sigInfo.width, sigInfo.height);
          if (signal.aborted) {
            disposeCachedCanvas(decoded);
            return;
          }
          memCache.set(
            sigInfo.cacheKey,
            sigInfo.signature,
            decoded,
            sigInfo.width,
            sigInfo.height,
            estimateRgbaFrameBytes(sigInfo.width, sigInfo.height)
          );
          setMemoryCacheStats(memCache.getStats());
        },
      });
    }

    void schedulerRef.current
      .startBackgroundBatch(tasks, {
        yieldDelayMs: 8,
        shouldSkip: (task) => {
          const key = `${previewQuality}:${task.frameIndex}:off:0`;
          return memCache.hasMatching(key, task.signature);
        },
        onProgress: (prog) => {
          setBgRenderProgress(prog);
        },
      })
      .finally(() => {
        void refreshDiskCacheStats();
      });
  }, [
    project,
    isPlaying,
    playheadSec,
    totalDurationSec,
    previewQuality,
    ensureMemoryCache,
    refreshDiskCacheStats,
  ]);

  const handleCancelBackgroundPrerender = useCallback(() => {
    schedulerRef.current.cancelBackground();
    setBgRenderProgress(schedulerRef.current.getProgress());
  }, []);

  const handleClearPreviewCache = useCallback(() => {
    schedulerRef.current.cancelBackground();
    const memCache = ensureMemoryCache();
    memCache.clear();
    setMemoryCacheStats(memCache.getStats());
    void clearProjectPreviewDiskCache(project.id)
      .then((res) => setDiskCacheStats(res.stats))
      .catch(() => undefined);
  }, [ensureMemoryCache, project.id]);

  const ensureAudioDspChain = (el: HTMLMediaElement): AudioDspChain | undefined => {
    if (!audioGraphRef.current) {
      audioGraphRef.current = createWebAudioMasterGraph(project.settings);
    }
    if (!audioGraphRef.current) return undefined;
    return createClipAudioDspChain(audioGraphRef.current, el);
  };

  const resolveMediaUrlForAsset = (
    asset: MediaAsset
  ): { url: string; isProxy: boolean } => {
    const canUseProxy =
      useProxiesInPreview &&
      asset.kind === 'video' &&
      Boolean(asset.proxyRelativePath) &&
      asset.proxyStatus !== 'invalid' &&
      !failedProxyIdsRef.current.has(asset.id);

    if (canUseProxy && asset.proxyRelativePath) {
      return {
        url: getProjectFileUrl(project.id, asset.proxyRelativePath),
        isProxy: true,
      };
    }
    return {
      url: getProjectFileUrl(project.id, asset.relativePath),
      isProxy: false,
    };
  };

  const disposePooled = <T extends HTMLMediaElement>(entry: PooledMedia<T>) => {
    entry.cleanupListeners?.();
    entry.el.pause();
    if (entry.audioChain) {
      disconnectClipAudioDspChain(entry.audioChain);
    }
    entry.el.removeAttribute('src');
    entry.el.load();
  };

  // Quantize pool updates during active playback to avoid recalculating the pool 60 times/sec
  const poolTimeBucket = isPlaying ? Math.floor(playheadSec * 2) / 2 : playheadSec;

  // Windowed, clip-instance-isolated media element management (keyed strictly by clip.id)
  useEffect(() => {
    const windowStart = Math.max(0, poolTimeBucket - PRELOAD_WINDOW_BEFORE_SEC);
    const windowEnd = poolTimeBucket + PRELOAD_WINDOW_AFTER_SEC;

    const candidateClips = project.clips
      .filter(
        (c) =>
          (c.kind === 'video' || c.kind === 'audio') &&
          Boolean(c.mediaId) &&
          c.startSec + c.durationSec >= windowStart &&
          c.startSec <= windowEnd
      )
      .sort((a, b) => {
        const aActive =
          poolTimeBucket >= a.startSec && poolTimeBucket < a.startSec + a.durationSec ? 0 : 1;
        const bActive =
          poolTimeBucket >= b.startSec && poolTimeBucket < b.startSec + b.durationSec ? 0 : 1;
        if (aActive !== bActive) return aActive - bActive;
        const distA = Math.abs(poolTimeBucket - (a.startSec + a.durationSec / 2));
        const distB = Math.abs(poolTimeBucket - (b.startSec + b.durationSec / 2));
        return distA - distB;
      })
      .slice(0, MAX_ACTIVE_CLIP_ELEMENTS);

    const desiredVideoClips = new Map<string, { clip: TimelineClip; asset: MediaAsset }>();
    const desiredAudioClips = new Map<string, { clip: TimelineClip; asset: MediaAsset }>();

    for (const clip of candidateClips) {
      if (!clip.mediaId) continue;
      const asset = assetMap.get(clip.mediaId);
      if (!asset) continue;
      if (clip.kind === 'video') desiredVideoClips.set(clip.id, { clip, asset });
      else if (clip.kind === 'audio') desiredAudioClips.set(clip.id, { clip, asset });
    }

    for (const [clipId, entry] of videoPoolRef.current.entries()) {
      const wanted = desiredVideoClips.get(clipId);
      if (!wanted) {
        disposePooled(entry);
        videoPoolRef.current.delete(clipId);
      } else {
        const nextSrc = resolveMediaUrlForAsset(wanted.asset);
        if (entry.url !== nextSrc.url || entry.mediaId !== wanted.asset.id) {
          disposePooled(entry);
          videoPoolRef.current.delete(clipId);
        }
      }
    }

    for (const [clipId, entry] of audioPoolRef.current.entries()) {
      const wanted = desiredAudioClips.get(clipId);
      if (!wanted) {
        disposePooled(entry);
        audioPoolRef.current.delete(clipId);
      } else {
        const nextSrc = resolveMediaUrlForAsset(wanted.asset);
        if (entry.url !== nextSrc.url || entry.mediaId !== wanted.asset.id) {
          disposePooled(entry);
          audioPoolRef.current.delete(clipId);
        }
      }
    }

    for (const [clipId, { asset }] of desiredVideoClips.entries()) {
      if (videoPoolRef.current.has(clipId)) continue;
      const { url, isProxy } = resolveMediaUrlForAsset(asset);
      const video = document.createElement('video');
      video.preload = 'auto';
      video.playsInline = true;
      video.crossOrigin = 'anonymous';
      video.src = url;
      const onReady = () => setFrameBump((v) => (v + 1) % 1_000_000);
      const onError = () => {
        if (isProxy) {
          failedProxyIdsRef.current.add(asset.id);
          onProxyLoadFallback?.(asset.id);
          setFrameBump((v) => (v + 1) % 1_000_000);
        }
      };
      video.addEventListener('loadeddata', onReady);
      video.addEventListener('seeked', onReady);
      video.addEventListener('error', onError);
      videoPoolRef.current.set(clipId, {
        el: video,
        url,
        mediaId: asset.id,
        isProxy,
        cleanupListeners: () => {
          video.removeEventListener('loadeddata', onReady);
          video.removeEventListener('seeked', onReady);
          video.removeEventListener('error', onError);
        },
      });
    }

    for (const [clipId, { asset }] of desiredAudioClips.entries()) {
      if (audioPoolRef.current.has(clipId)) continue;
      const { url, isProxy } = resolveMediaUrlForAsset(asset);
      const audio = document.createElement('audio');
      audio.preload = 'auto';
      audio.crossOrigin = 'anonymous';
      audio.src = url;
      const onAudioReady = () => setFrameBump((v) => (v + 1) % 1_000_000);
      const onAudioError = () => {
        audio.pause();
        if (isProxy) {
          failedProxyIdsRef.current.add(asset.id);
          onProxyLoadFallback?.(asset.id);
        }
        setFrameBump((v) => (v + 1) % 1_000_000);
      };
      audio.addEventListener('loadeddata', onAudioReady);
      audio.addEventListener('error', onAudioError);
      audioPoolRef.current.set(clipId, {
        el: audio,
        url,
        mediaId: asset.id,
        isProxy,
        cleanupListeners: () => {
          audio.removeEventListener('loadeddata', onAudioReady);
          audio.removeEventListener('error', onAudioError);
        },
      });
    }

    const activeImageAssetIds = new Set(
      project.media.filter((m) => m.kind === 'image').map((m) => m.id)
    );
    for (const id of imagePoolRef.current.keys()) {
      if (!activeImageAssetIds.has(id)) {
        imagePoolRef.current.delete(id);
      }
    }
    for (const asset of project.media) {
      if (asset.kind !== 'image') continue;
      const url = getProjectFileUrl(project.id, asset.relativePath);
      const existing = imagePoolRef.current.get(asset.id);
      if (!existing || existing.url !== url) {
        const img = new Image();
        img.onload = () => setFrameBump((v) => (v + 1) % 1_000_000);
        img.onerror = () => setFrameBump((v) => (v + 1) % 1_000_000);
        img.src = url;
        imagePoolRef.current.set(asset.id, { el: img, url });
      }
    }
  }, [
    project.id,
    project.media,
    project.clips,
    assetMap,
    poolTimeBucket,
    useProxiesInPreview,
    frameBump,
    onProxyLoadFallback,
  ]);

  // Full cleanup on unmount
  useEffect(() => {
    const videos = videoPoolRef.current;
    const audios = audioPoolRef.current;
    const images = imagePoolRef.current;
    const scheduler = schedulerRef.current;
    return () => {
      scheduler.cancelAll();
      diskUploadAbortRef.current?.abort();
      for (const entry of videos.values()) disposePooled(entry);
      for (const entry of audios.values()) disposePooled(entry);
      videos.clear();
      audios.clear();
      images.clear();
      compositorRef.current?.dispose();
      compositorRef.current = null;
      memoryFrameCacheRef.current?.dispose();
      memoryFrameCacheRef.current = null;
      for (const ref of [clipScratchRef, adjScratchRef, beforeScratchRef, afterScratchRef]) {
        if (ref.current) {
          ref.current.width = 0;
          ref.current.height = 0;
          ref.current = null;
        }
      }
      disposeWebAudioMasterGraph(audioGraphRef.current);
      audioGraphRef.current = null;
    };
  }, []);

  // Composite current frame using shared evaluation parity rules + CanvasCompositor + Unified A/B + RAM/Disk Cache
  useEffect(() => {
    const renderStartMs = performance.now();
    const abortController = new AbortController();
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (!compositorRef.current) {
      compositorRef.current = new CanvasCompositor();
    }
    if (!clipScratchRef.current) clipScratchRef.current = document.createElement('canvas');
    if (!adjScratchRef.current) adjScratchRef.current = document.createElement('canvas');
    if (!beforeScratchRef.current) beforeScratchRef.current = document.createElement('canvas');
    if (!afterScratchRef.current) afterScratchRef.current = document.createElement('canvas');

    const compositor = compositorRef.current;
    const configuredCacheMb =
      project.nodeGraph?.cacheMemoryLimitMb ?? project.settings.nodeCacheMemoryLimitMb ?? 64;
    compositor.setCacheMemoryLimitMb(configuredCacheMb);
    const clipScratch = clipScratchRef.current;
    const adjScratch = adjScratchRef.current;
    const beforeScratch = beforeScratchRef.current;
    const afterScratch = afterScratchRef.current;
    const memCache = ensureMemoryCache();

    const activeClipIds = new Set<string>();
    const activeItems = getActiveClipsAtTime(project, playheadSec);
    const bypassAudio = comparisonMode === 'bypass';

    const syncAudioForElement = (
      entry: PooledMedia<HTMLMediaElement>,
      parity: ReturnType<typeof evaluateClipParityState>,
      clip: TimelineClip,
      track: TimelineTrack,
      localTimeSec: number
    ) => {
      const el = entry.el;
      const mediaTargetTime = computeSourceTimeAtLocalSec(clip, localTimeSec);

      if (Math.abs(el.playbackRate - parity.speed) > 0.01) {
        el.playbackRate = parity.speed;
      }

      const dsp = normalizeAudioProcessing(clip);
      const duckFactor = bypassAudio
        ? 1
        : evaluateAutoDuckingGainFactor(clip, activeItems, project.tracks);
      const targetGain = parity.effectiveVolume * duckFactor;

      if (isPlaying && !entry.audioChain) {
        entry.audioChain = ensureAudioDspChain(el);
      }

      const audioGraph = audioGraphRef.current;
      if (audioGraph) {
        syncWebAudioBuses(audioGraph, project.audioBuses, bypassAudio);
      }

      if (entry.audioChain && audioGraph?.ctx.state === 'running') {
        el.volume = 1;
        el.muted = !parity.isAudible;
        updateClipAudioDspChain(
          entry.audioChain,
          audioGraph.ctx,
          dsp,
          parity.effectiveVolume,
          duckFactor,
          bypassAudio,
          parity.effectivePan,
          audioGraph,
          track.busId
        );
        applyMasterLimiterToNode(audioGraph.masterLimiter, project.settings);
      } else {
        el.volume = Math.min(1, targetGain);
        el.muted = !parity.isAudible;
      }

      const drift = Math.abs(el.currentTime - mediaTargetTime);
      if (!isPlaying || drift > 0.18) {
        if (Number.isFinite(mediaTargetTime) && el.readyState >= 1) {
          el.currentTime = mediaTargetTime;
        }
      }

      if (isPlaying && el.paused && el.readyState >= 2) {
        void el.play().catch(() => undefined);
      } else if (!isPlaying && !el.paused) {
        el.pause();
      }
    };

    for (const { clip, track, localTimeSec } of activeItems) {
      if (clip.kind !== 'video' && clip.kind !== 'audio') continue;
      if (!clip.mediaId || !assetMap.has(clip.mediaId)) continue;
      const parity = evaluateClipParityState(clip, track, project.tracks, localTimeSec);
      const entry =
        clip.kind === 'video'
          ? videoPoolRef.current.get(clip.id)
          : audioPoolRef.current.get(clip.id);
      if (entry) {
        activeClipIds.add(clip.id);
        syncAudioForElement(entry, parity, clip, track, localTimeSec);
      }
    }

    for (const [clipId, entry] of videoPoolRef.current.entries()) {
      if (!activeClipIds.has(clipId) && !entry.el.paused) {
        entry.el.pause();
      }
    }
    for (const [clipId, entry] of audioPoolRef.current.entries()) {
      if (!activeClipIds.has(clipId) && !entry.el.paused) {
        entry.el.pause();
      }
    }

    // Check whether all active visual media elements are ready (so we don't cache blank loading frames)
    const allVisualMediaReady = activeItems.every((item) => {
      if (item.track.hidden || item.clip.kind === 'audio' || item.clip.kind === 'text' || item.clip.kind === 'adjustment') {
        return true;
      }
      if (!item.clip.mediaId) return true;
      if (item.clip.kind === 'image') {
        const img = imagePoolRef.current.get(item.clip.mediaId)?.el;
        return Boolean(img && img.complete && img.naturalWidth > 0);
      }
      const vid = videoPoolRef.current.get(item.clip.id)?.el;
      return Boolean(vid && vid.readyState >= 2 && vid.videoWidth > 0);
    });

    const frameSig = computePreviewFrameSignature(project, playheadSec, previewQuality, {
      comparisonMode,
      splitPosition,
      useProxies: useProxiesInPreview,
    });

    // 1) Fast path: RAM frame cache hit (instant draw for cached/pre-rendered frames!)
    const cachedFrame =
      comparisonMode === 'off' ? memCache.get(frameSig.cacheKey, frameSig.signature) : null;

    const finalizeDecorationsAndTelemetry = () => {
      if (showSafeZones) {
        drawSafeZonesOverlay(ctx, renderWidth, renderHeight, scaleFactor);
      }
      const needScopePixels =
        (showScopes && (workMode === 'pro' || enableLiveColorAnalysis) && scopeCanvasRef.current) ||
        enableLiveColorAnalysis;
      const renderEndMs = performance.now();
      const shouldEmitTelemetry = renderEndMs - lastTelemetryEmitRef.current > 220 || !isPlaying;

      if (needScopePixels) {
        const imgData = ctx.getImageData(0, 0, renderWidth, renderHeight).data;
        if (showScopes && (workMode === 'pro' || enableLiveColorAnalysis) && scopeCanvasRef.current) {
          renderColorScope(scopeCanvasRef.current, imgData, renderWidth, renderHeight, scopeMode);
        }
        if (shouldEmitTelemetry) {
          const stats = analyzeFrameColorTechnical(imgData, renderWidth, renderHeight);
          setTechnicalStats(stats);
          onFrameAnalysisChange?.(stats);
        }
      }
      const snap = trackerRef.current.recordFrame(renderEndMs, renderEndMs - renderStartMs);
      if (shouldEmitTelemetry) {
        lastTelemetryEmitRef.current = renderEndMs;
        setTelemetry(snap);
        setMemoryCacheStats(memCache.getStats());
      }
    };

    if (cachedFrame && allVisualMediaReady) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, renderWidth, renderHeight);
      ctx.drawImage(cachedFrame, 0, 0, renderWidth, renderHeight);
      ctx.restore();
      finalizeDecorationsAndTelemetry();
      return () => {
        abortController.abort();
      };
    }

    const resolveMediaSource = (mediaId: string): MediaSourceLookup | null => {
      const asset = assetMap.get(mediaId);
      if (!asset) return null;
      if (asset.kind === 'image') {
        const imgEntry = imagePoolRef.current.get(asset.id);
        if (imgEntry && imgEntry.el.complete && imgEntry.el.naturalWidth > 0) {
          return {
            source: imgEntry.el,
            width: imgEntry.el.naturalWidth,
            height: imgEntry.el.naturalHeight,
            asset,
            frameSignature: `img:${asset.id}:${imgEntry.url}`,
          };
        }
        return null;
      }
      for (const [clipId, entry] of videoPoolRef.current.entries()) {
        if (entry.mediaId === asset.id && entry.el.readyState >= 2) {
          return {
            source: entry.el,
            width: entry.el.videoWidth,
            height: entry.el.videoHeight,
            asset,
            frameSignature: `vid:${clipId}:${entry.el.currentTime.toFixed(2)}`,
          };
        }
      }
      return null;
    };

    const resolveCubeLut = (lut?: Lut3DConfig): CubeLut3D | null => {
      if (!lut) return null;
      if (lut.source === 'preset') {
        return getBuiltinCubeLut(lut.presetId ?? '');
      }
      if (lut.source === 'file' && lut.relativePath) {
        const key = `${project.id}:${lut.relativePath}`;
        const cached = customLutCacheRef.current.get(key);
        if (cached === 'loading' || cached === 'error') return null;
        if (cached) return cached;
        customLutCacheRef.current.set(key, 'loading');
        fetch(getProjectFileUrl(project.id, lut.relativePath))
          .then((r) => {
            if (!r.ok) throw new Error('HTTP error');
            return r.text();
          })
          .then((txt) => {
            customLutCacheRef.current.set(key, parseCubeLut(txt));
            setFrameBump((v) => (v + 1) % 1_000_000);
          })
          .catch(() => {
            customLutCacheRef.current.set(key, 'error');
          });
      }
      return null;
    };

    const selectiveAdjustments: Array<{ clip: TimelineClip; track: TimelineTrack }> = [];
    for (const item of activeItems) {
      if (
        item.clip.kind === 'adjustment' &&
        item.clip.adjustment?.enabled !== false &&
        !item.track.hidden &&
        item.clip.transform.opacity > 0.001 &&
        item.clip.adjustment?.influenceMode !== 'all_below'
      ) {
        selectiveAdjustments.push({ clip: item.clip, track: item.track });
      }
    }

    const renderTimelineScene = (
      targetCtx: CanvasRenderingContext2D,
      w: number,
      h: number,
      bypass: boolean
    ) => {
      renderTimelineFrameToCanvas(targetCtx, w, h, {
        project,
        playheadSec,
        scaleFactor,
        bypassEffects: bypass,
        activeItems,
        selectiveAdjustments: bypass ? [] : selectiveAdjustments,
        assetMap,
        compositor,
        clipScratch,
        adjScratch,
        getVideoElement: (clipId) => videoPoolRef.current.get(clipId)?.el,
        getImageElement: (assetId) => imagePoolRef.current.get(assetId)?.el,
        resolveMediaSource,
        resolveCubeLut,
        signal: abortController.signal,
      });
    };

    const renderAfterPass = (targetCtx: CanvasRenderingContext2D): boolean => {
      if (project.nodeGraph?.enabled) {
        const timelineSignature = [
          playheadSec.toFixed(2),
          frameBump,
          project.settings.backgroundColor,
          ...activeItems.map((i) => {
            const vTime =
              i.clip.kind === 'video'
                ? videoPoolRef.current.get(i.clip.id)?.el.currentTime.toFixed(2) ?? '0'
                : '0';
            return `${i.clip.id}:${vTime}:${i.clip.keyframes.length > 0 || i.clip.textStyle?.kineticPreset || i.clip.kind === 'shape' ? i.localTimeSec.toFixed(2) : 's'}:${JSON.stringify(i.clip.transform)}:${JSON.stringify(i.clip.colorCorrection ?? null)}:${JSON.stringify(i.clip.effects)}:${JSON.stringify(i.clip.adjustment ?? null)}:${JSON.stringify(i.clip.textStyle ?? null)}:${JSON.stringify(i.clip.shapeLayer ?? null)}:${i.track.hidden}`;
          }),
        ].join('|');

        const result = compositor.executeGraph({
          graph: project.nodeGraph,
          cacheNamespace: `proj_${project.id}`,
          width: renderWidth,
          height: renderHeight,
          evalTimeSec: playheadSec,
          fps: project.settings.fps,
          scene3d: project.scene3d,
          timelineSignature,
          renderTimelineFrame: (tCtx, w, h) => renderTimelineScene(tCtx, w, h, false),
          resolveMediaSource,
          signal: abortController.signal,
        });

        if (result.cancelled) return false;

        if (result.outputCanvas) {
          targetCtx.save();
          targetCtx.setTransform(1, 0, 0, 1, 0, 0);
          targetCtx.clearRect(0, 0, renderWidth, renderHeight);
          targetCtx.drawImage(result.outputCanvas, 0, 0, renderWidth, renderHeight);
          targetCtx.restore();
        } else {
          renderTimelineScene(targetCtx, renderWidth, renderHeight, false);
        }

        const warnMsg = result.error ?? null;
        setNodeWarning((prev) => (prev === warnMsg ? prev : warnMsg));

        if (onNodeReportsChange) {
          const cacheStats = compositor.getCacheStats();
          const sig = JSON.stringify({
            reports: result.nodeReports,
            err: warnMsg,
            cache: {
              size: cacheStats.size,
              bytes: cacheStats.memoryBytesUsed,
              maxBytes: cacheStats.maxMemoryBytes,
              hits: cacheStats.hits,
              misses: cacheStats.misses,
              evicted: cacheStats.evicted,
            },
          });
          if (sig !== lastReportSigRef.current) {
            lastReportSigRef.current = sig;
            onNodeReportsChange(result.nodeReports, warnMsg, cacheStats);
          }
        }
        return true;
      }

      renderTimelineScene(targetCtx, renderWidth, renderHeight, false);
      setNodeWarning((prev) => (prev === null ? prev : null));
      if (onNodeReportsChange && lastReportSigRef.current !== 'disabled') {
        lastReportSigRef.current = 'disabled';
        onNodeReportsChange({}, null, compositor.getCacheStats());
      }
      return true;
    };

    // 2) Render required pass(es) and compose via unified A/B engine
    const needBefore = comparisonModeNeedsBeforePass(comparisonMode);
    const needAfter = comparisonModeNeedsAfterPass(comparisonMode);

    if (comparisonMode === 'off') {
      const ok = renderAfterPass(ctx);
      if (!ok) {
        return () => abortController.abort();
      }
    } else if (comparisonMode === 'bypass') {
      renderTimelineScene(ctx, renderWidth, renderHeight, true);
      setNodeWarning((prev) => (prev === null ? prev : null));
    } else {
      if (beforeScratch.width !== renderWidth || beforeScratch.height !== renderHeight) {
        beforeScratch.width = renderWidth;
        beforeScratch.height = renderHeight;
      }
      if (afterScratch.width !== renderWidth || afterScratch.height !== renderHeight) {
        afterScratch.width = renderWidth;
        afterScratch.height = renderHeight;
      }
      const bCtx = beforeScratch.getContext('2d');
      const aCtx = afterScratch.getContext('2d');
      if (needBefore && bCtx) {
        renderTimelineScene(bCtx, renderWidth, renderHeight, true);
      }
      if (needAfter && aCtx) {
        const ok = renderAfterPass(aCtx);
        if (!ok) {
          return () => abortController.abort();
        }
      }
      composeAbComparisonCanvas(
        ctx,
        beforeScratch,
        afterScratch,
        renderWidth,
        renderHeight,
        comparisonMode,
        splitPosition,
        true
      );
    }

    // 3) Populate RAM + optional Disk cache when all visual media is ready & viewing final output
    if (allVisualMediaReady && comparisonMode === 'off' && project.clips.length > 0) {
      const snapshot = cloneCanvasForCache(canvas);
      memCache.set(
        frameSig.cacheKey,
        frameSig.signature,
        snapshot,
        renderWidth,
        renderHeight,
        estimateRgbaFrameBytes(renderWidth, renderHeight)
      );

      // Persist asynchronously to bounded disk cache when paused/scrubbing (never blocking playback)
      if (!isPlaying && project.settings.previewDiskCacheEnabled !== false) {
        const diskKey = `${previewQuality}:${frameSig.signature}`;
        if (!diskLookupInFlightRef.current.has(diskKey)) {
          diskLookupInFlightRef.current.add(diskKey);
          diskUploadAbortRef.current?.abort();
          const uploadCtrl = new AbortController();
          diskUploadAbortRef.current = uploadCtrl;

          void (async () => {
            try {
              // Check if disk already has it; if not, upload compressed WebP/PNG
              const existing = await fetchDiskPreviewFrameBlob(
                project.id,
                previewQuality,
                frameSig.signature,
                uploadCtrl.signal
              );
              if (existing || uploadCtrl.signal.aborted) return;
              const blob = await canvasToBlob(snapshot);
              if (!blob || uploadCtrl.signal.aborted) return;
              await storeDiskPreviewFrameBlob(
                project.id,
                previewQuality,
                frameSig.signature,
                blob,
                uploadCtrl.signal
              );
              if (!uploadCtrl.signal.aborted) {
                void refreshDiskCacheStats();
              }
            } catch {
              // Aborted or offline — safe to ignore
            } finally {
              diskLookupInFlightRef.current.delete(diskKey);
            }
          })();
        }
      }
    }

    finalizeDecorationsAndTelemetry();

    return () => {
      abortController.abort();
    };
  }, [
    project,
    workMode,
    playheadSec,
    isPlaying,
    renderWidth,
    renderHeight,
    scaleFactor,
    previewQuality,
    useProxiesInPreview,
    assetMap,
    showSafeZones,
    showScopes,
    scopeMode,
    comparisonMode,
    splitPosition,
    frameBump,
    ensureMemoryCache,
    refreshDiskCacheStats,
    onNodeReportsChange,
    enableLiveColorAnalysis,
    onFrameAnalysisChange,
  ]);

  const isSplitInteractive =
    comparisonMode === 'split_vertical' || comparisonMode === 'split_horizontal';

  return (
    <section
      className="flex-1 min-w-0 bg-[#0D1017] flex flex-col justify-between border-b border-slate-800/80"
      aria-label="Monitor de previsualización"
    >
      <PreviewComparisonToolbar
        width={project.settings.width}
        height={project.settings.height}
        renderWidth={renderWidth}
        renderHeight={renderHeight}
        fps={project.settings.fps}
        workMode={workMode}
        nodeGraphEnabled={Boolean(project.nodeGraph?.enabled)}
        comparisonMode={comparisonMode}
        onChangeComparisonMode={setComparisonMode}
        useProxiesInPreview={useProxiesInPreview}
        hasAnyProxy={hasAnyProxy}
        activeProxyCount={activeProxyCount}
        onToggleUseProxies={onToggleUseProxies}
        showScopes={showScopes}
        onToggleShowScopes={() => setShowScopes((v) => !v)}
        showSafeZones={showSafeZones}
        onToggleShowSafeZones={() => setShowSafeZones((v) => !v)}
        previewQuality={previewQuality}
        onChangePreviewQuality={onChangePreviewQuality}
        bgRenderProgress={bgRenderProgress}
        canBackgroundPrerender={project.clips.length > 0 && !isPlaying}
        onStartBackgroundPrerender={handleStartBackgroundPrerender}
        onCancelBackgroundPrerender={handleCancelBackgroundPrerender}
        memoryCacheStats={memoryCacheStats}
        diskCacheStats={diskCacheStats}
        onClearPreviewCache={handleClearPreviewCache}
      />

      {nodeWarning && (
        <div className="px-3 py-1 bg-amber-500/15 border-b border-amber-500/30 text-[11px] text-amber-200">
          {nodeWarning}
        </div>
      )}

      <div className="flex-1 min-h-0 p-3 flex items-center justify-center gap-3 bg-[#080A0E] overflow-hidden">
        <div
          ref={viewportRef}
          onPointerDown={
            isSplitInteractive
              ? (e) => {
                  setDraggingSplit(true);
                  updateSplitFromPointer(e.clientX, e.clientY);
                }
              : undefined
          }
          className={`relative max-w-full max-h-full flex items-center justify-center border border-slate-800/90 bg-black shadow-lg select-none ${
            comparisonMode === 'split_vertical'
              ? 'cursor-ew-resize'
              : comparisonMode === 'split_horizontal'
                ? 'cursor-ns-resize'
                : ''
          }`}
          style={{
            aspectRatio: `${project.settings.width} / ${project.settings.height}`,
            height: '100%',
            maxHeight: '100%',
            width: 'auto',
          }}
        >
          <canvas
            ref={canvasRef}
            width={renderWidth}
            height={renderHeight}
            className="w-full h-full object-contain block"
          />
          <ComparisonBypassBadge mode={comparisonMode} />
          {isSplitInteractive && (
            <div
              className="absolute pointer-events-none px-1.5 py-0.5 rounded bg-white/90 text-black text-[9px] font-bold shadow"
              style={
                comparisonMode === 'split_vertical'
                  ? { left: `${splitPosition * 100}%`, bottom: '8px', transform: 'translateX(-50%)' }
                  : { top: `${splitPosition * 100}%`, right: '8px', transform: 'translateY(-50%)' }
              }
            >
              {Math.round(splitPosition * 100)}%
            </div>
          )}
          {project.clips.length === 0 && (
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              <p className="text-xs text-slate-500 px-4 py-2 rounded bg-black/70 border border-slate-800">
                Añade un clip desde la biblioteca de medios para previsualizar
              </p>
            </div>
          )}
        </div>

        {showScopes && (workMode === 'pro' || enableLiveColorAnalysis) && (
          <VideoScopesPanel
            scopeMode={scopeMode}
            onChangeScopeMode={setScopeMode}
            scopeCanvasRef={scopeCanvasRef}
            technicalStats={technicalStats}
          />
        )}
      </div>

      <PreviewTransportBar
        playheadSec={playheadSec}
        totalDurationSec={totalDurationSec}
        fps={project.settings.fps}
        isPlaying={isPlaying}
        vuDb={vuDb}
        telemetry={telemetry}
        previewQuality={previewQuality}
        onChangePreviewQuality={onChangePreviewQuality}
        onSeek={onSeek}
        onStepFrame={onStepFrame}
        onTogglePlay={onTogglePlay}
      />
    </section>
  );
};

import { describe, expect, it } from 'vitest';
import {
  addAdjustmentClipToProject,
  addClipFromAssetToProject,
  addTrackToProject,
  createEmptyProject,
  defaultColorCorrection,
  updateClipInProject,
  upsertAdjustmentMaskKeyframeInProject,
} from '../../src/core/editing/commands';
import { createRasterFrame } from '../../src/core/compositor/rasterEngine';
import {
  composeAbComparisonRaster,
  computePreviewDimensions,
  computePreviewFrameSignature,
  computePreviewMemoryPlan,
  getLowerPreviewQuality,
  PlaybackPerformanceTracker,
  PreviewFrameMemoryCache,
  PreviewRenderScheduler,
} from '../../src/core/preview';
import type { MediaAsset, PreviewQuality } from '../../src/core/types';
import { validateNarrativeProject } from '../../src/core/validation';

function fillSolidRgba(
  w: number,
  h: number,
  r: number,
  g: number,
  b: number,
  a = 255
) {
  const frame = createRasterFrame(w, h);
  for (let i = 0; i < frame.data.length; i += 4) {
    frame.data[i] = r;
    frame.data[i + 1] = g;
    frame.data[i + 2] = b;
    frame.data[i + 3] = a;
  }
  return frame;
}

function samplePixel(frame: ReturnType<typeof createRasterFrame>, x: number, y: number) {
  const idx = (y * frame.width + x) * 4;
  return [frame.data[idx], frame.data[idx + 1], frame.data[idx + 2], frame.data[idx + 3]];
}

describe('Fase B3 — Motor de previsualización confiable (calidad, A/B, scheduler, drops y caché RAM)', () => {
  it('calcula dimensiones pares controladas para 25/50/75/100 % y plan de memoria acotado', () => {
    const expected: Record<PreviewQuality, { width: number; height: number; scale: number }> = {
      quarter: { width: 480, height: 270, scale: 0.25 },
      half: { width: 960, height: 540, scale: 0.5 },
      threeQuarter: { width: 1440, height: 810, scale: 0.75 },
      full: { width: 1920, height: 1080, scale: 1 },
    };

    for (const [q, exp] of Object.entries(expected) as Array<
      [PreviewQuality, { width: number; height: number; scale: number }]
    >) {
      const dims = computePreviewDimensions(1920, 1080, q);
      expect(dims).toEqual(exp);
      expect(dims.width % 2).toBe(0);
      expect(dims.height % 2).toBe(0);
    }

    // Minimum bounds & never exceeding native
    const tiny = computePreviewDimensions(200, 120, 'quarter');
    expect(tiny.width).toBe(160);
    expect(tiny.height).toBe(90);

    // Fallback quality chain
    expect(getLowerPreviewQuality('full')).toBe('threeQuarter');
    expect(getLowerPreviewQuality('threeQuarter')).toBe('half');
    expect(getLowerPreviewQuality('half')).toBe('quarter');
    expect(getLowerPreviewQuality('quarter')).toBeNull();

    // Memory plan respects configured budget
    const proj = createEmptyProject({ name: 'Mem Plan', width: 1920, height: 1080, fps: 30 });
    const plan50 = computePreviewMemoryPlan(proj, 'half');
    expect(plan50.bytesPerFrame).toBe(960 * 540 * 4);
    expect(plan50.estimatedCapacityFrames).toBeGreaterThanOrEqual(10);
  });

  it('genera firmas por contenido deterministas con invalidación selectiva por tramo', () => {
    const asset: MediaAsset = {
      id: 'med_sig_1',
      name: 'Clip 1',
      originalName: 'clip1.mp4',
      kind: 'video',
      relativePath: 'media/clip1.mp4',
      sizeBytes: 10000,
      mimeType: 'video/mp4',
      durationSec: 4,
      width: 1280,
      height: 720,
      fps: 30,
      hasVideo: true,
      hasAudio: false,
      createdAt: new Date().toISOString(),
    };
    let proj = createEmptyProject({ name: 'Sig Test', width: 1280, height: 720, fps: 30 });
    proj = { ...proj, media: [asset] };
    const vTrack = proj.tracks.find((t) => t.type === 'video')!;
    const c1 = addClipFromAssetToProject(proj, vTrack.id, asset, 0);
    proj = updateClipInProject(c1.project, c1.clip.id, { durationSec: 2, sourceOutSec: 2 });
    const c2 = addClipFromAssetToProject(proj, vTrack.id, asset, 3);
    proj = updateClipInProject(c2.project, c2.clip.id, { durationSec: 2, sourceOutSec: 2 });

    const sigBeforeClip1 = computePreviewFrameSignature(proj, 0.5, 'half');
    const sigBeforeClip2 = computePreviewFrameSignature(proj, 3.5, 'half');

    // Edit ONLY clip 2 color correction -> clip 1 signature MUST stay identical, clip 2 MUST change
    const editedProj = updateClipInProject(proj, c2.clip.id, {
      colorCorrection: { ...defaultColorCorrection(), brightness: 0.25 },
    });
    const sigAfterClip1 = computePreviewFrameSignature(editedProj, 0.5, 'half');
    const sigAfterClip2 = computePreviewFrameSignature(editedProj, 3.5, 'half');

    expect(sigAfterClip1.signature).toBe(sigBeforeClip1.signature);
    expect(sigAfterClip2.signature).not.toBe(sigBeforeClip2.signature);

    // Animated adjustment mask keyframe changes signature across time
    const { project: pAdj, track: adjTrack } = addTrackToProject(editedProj, 'adjustment', 'Adj');
    const { project: pAdj2, clip: adjClip } = addAdjustmentClipToProject(pAdj, adjTrack.id, 0, 2);
    let pMask = updateClipInProject(pAdj2, adjClip.id, {
      adjustment: {
        ...adjClip.adjustment!,
        mask: {
          enabled: true,
          shape: 'ellipse',
          x: 0.2,
          y: 0.5,
          width: 0.4,
          height: 0.4,
          feather: 0.05,
          invert: false,
        },
      },
    });
    pMask = upsertAdjustmentMaskKeyframeInProject(pMask, adjClip.id, 0, 'linear');
    pMask = updateClipInProject(pMask, adjClip.id, {
      adjustment: {
        ...pMask.clips.find((c) => c.id === adjClip.id)!.adjustment!,
        mask: {
          ...pMask.clips.find((c) => c.id === adjClip.id)!.adjustment!.mask!,
          x: 0.8,
        },
      },
    });
    pMask = upsertAdjustmentMaskKeyframeInProject(pMask, adjClip.id, 2, 'linear');

    const maskSigA = computePreviewFrameSignature(pMask, 0.2, 'half');
    const maskSigB = computePreviewFrameSignature(pMask, 1.8, 'half');
    expect(maskSigA.signature).not.toBe(maskSigB.signature);
  });

  it('compone con exactitud geométrica los 5 modos de comparación A/B unificada', () => {
    const w = 100;
    const h = 60;
    const before = fillSolidRgba(w, h, 200, 30, 30); // Red = Antes
    const after = fillSolidRgba(w, h, 30, 100, 220); // Blue = Después
    const out = createRasterFrame(w, h);

    // off -> 100% after
    composeAbComparisonRaster(before, after, out, 'off', 0.5);
    expect(samplePixel(out, 10, 10)).toEqual([30, 100, 220, 255]);
    expect(samplePixel(out, 90, 50)).toEqual([30, 100, 220, 255]);

    // bypass -> 100% before
    composeAbComparisonRaster(before, after, out, 'bypass', 0.5);
    expect(samplePixel(out, 10, 10)).toEqual([200, 30, 30, 255]);
    expect(samplePixel(out, 90, 50)).toEqual([200, 30, 30, 255]);

    // split_vertical at 0.30 -> x < 30 before, x >= 30 after
    composeAbComparisonRaster(before, after, out, 'split_vertical', 0.3);
    expect(samplePixel(out, 15, 30)).toEqual([200, 30, 30, 255]);
    expect(samplePixel(out, 29, 30)).toEqual([200, 30, 30, 255]);
    expect(samplePixel(out, 30, 30)).toEqual([30, 100, 220, 255]);
    expect(samplePixel(out, 85, 30)).toEqual([30, 100, 220, 255]);

    // split_horizontal at 0.40 -> y < 24 before, y >= 24 after
    composeAbComparisonRaster(before, after, out, 'split_horizontal', 0.4);
    expect(samplePixel(out, 50, 10)).toEqual([200, 30, 30, 255]);
    expect(samplePixel(out, 50, 23)).toEqual([200, 30, 30, 255]);
    expect(samplePixel(out, 50, 24)).toEqual([30, 100, 220, 255]);
    expect(samplePixel(out, 50, 55)).toEqual([30, 100, 220, 255]);

    // side_by_side -> left half before (center row), right half after, top/bottom letterbox black
    composeAbComparisonRaster(before, after, out, 'side_by_side', 0.5);
    expect(samplePixel(out, 25, 30)).toEqual([200, 30, 30, 255]);
    expect(samplePixel(out, 75, 30)).toEqual([30, 100, 220, 255]);
    expect(samplePixel(out, 25, 0)).toEqual([0, 0, 0, 255]);
  });

  it('respeta cuota de bytes, expulsión LRU, disposición y desajuste de firma en PreviewFrameMemoryCache', () => {
    const disposed: string[] = [];
    const cache = new PreviewFrameMemoryCache<string>({
      maxEntries: 10,
      maxMemoryBytes: 3000,
      disposeValue: (v) => disposed.push(v),
    });

    // 3 frames of 1000 bytes each fit exactly
    expect(cache.set('k1', 'sig1', 'frame1', 10, 25, 1000)).toBe(true);
    expect(cache.set('k2', 'sig2', 'frame2', 10, 25, 1000)).toBe(true);
    expect(cache.set('k3', 'sig3', 'frame3', 10, 25, 1000)).toBe(true);

    // Touch k1 so k2 becomes least-recently-used
    expect(cache.get('k1', 'sig1')).toBe('frame1');

    // Adding k4 (1000 bytes) MUST evict k2 (oldest), keeping k1 & k3
    expect(cache.set('k4', 'sig4', 'frame4', 10, 25, 1000)).toBe(true);
    expect(disposed).toEqual(['frame2']);
    expect(cache.get('k2', 'sig2')).toBeNull();
    expect(cache.get('k1', 'sig1')).toBe('frame1');

    // Signature mismatch triggers selective invalidation and disposal
    expect(cache.get('k3', 'sig3_edited')).toBeNull();
    expect(disposed).toContain('frame3');

    // Oversized frame larger than entire budget is rejected cleanly
    expect(cache.set('huge', 'sigHuge', 'frameHuge', 100, 100, 5000)).toBe(false);
    expect(disposed).toContain('frameHuge');

    const stats = cache.getStats();
    expect(stats.memoryBytesUsed).toBeLessThanOrEqual(3000);
    expect(stats.evictions).toBe(1);
    expect(stats.hits).toBe(2);
  });

  it('cancela tareas en segundo plano y reemplaza renders inmediatos obsoletos en PreviewRenderScheduler', async () => {
    const scheduler = new PreviewRenderScheduler();
    const executedIds: string[] = [];
    let abortedCount = 0;

    // 1) Immediate preemption
    const p1 = scheduler.scheduleImmediate(
      (signal) =>
        new Promise<string>((resolve) => {
          const t = setTimeout(() => resolve('first'), 40);
          signal.addEventListener('abort', () => {
            clearTimeout(t);
            abortedCount++;
            resolve('aborted');
          });
        })
    );
    const p2 = scheduler.scheduleImmediate(async () => 'second');

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.cancelled).toBe(true);
    expect(abortedCount).toBe(1);
    expect(r2).toEqual({ cancelled: false, value: 'second' });

    // 2) Cooperative background batch with skip + mid-flight cancellation
    const tasks = Array.from({ length: 8 }, (_, idx) => ({
      id: `t_${idx}`,
      frameIndex: idx,
      timeSec: idx / 30,
      signature: `sig_${idx}`,
      run: async (signal: AbortSignal) => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        if (signal.aborted) return;
        executedIds.push(`t_${idx}`);
        if (idx === 2) {
          scheduler.cancelBackground();
        }
      },
    }));

    const finalProgress = await scheduler.startBackgroundBatch(tasks, {
      yieldDelayMs: 2,
      shouldSkip: (task) => task.frameIndex === 0,
    });

    expect(finalProgress.cancelled).toBe(true);
    expect(finalProgress.running).toBe(false);
    expect(finalProgress.skipped).toBe(1);
    expect(executedIds).toEqual(['t_1', 't_2']);
  });

  it('mide con precisión FPS reales y fotogramas perdidos sin falsos positivos al pausar pestaña', () => {
    const tracker = new PlaybackPerformanceTracker(30); // budget = 33.33 ms
    tracker.startPlayback(1000);

    // 10 smooth frames at 33ms spacing
    let t = 1000;
    for (let i = 0; i < 10; i++) {
      t += 33.3;
      tracker.recordFrame(t, 8);
    }
    const smooth = tracker.getSnapshot();
    expect(smooth.droppedFrames).toBe(0);
    expect(smooth.health).toBe('smooth');
    expect(smooth.actualFps).toBeGreaterThanOrEqual(28);

    // Simulate a heavy stall of 170ms (~4 dropped frames at 30fps)
    t += 170;
    tracker.recordFrame(t, 45);
    const dropping = tracker.getSnapshot();
    expect(dropping.droppedFrames).toBeGreaterThanOrEqual(4);
    expect(dropping.health).toBe('dropping');

    // Simulate background tab pause > 2000ms -> should NOT inflate droppedFrames
    const prevDrops = dropping.droppedFrames;
    t += 3500;
    tracker.recordFrame(t, 6);
    expect(tracker.getSnapshot().droppedFrames).toBe(prevDrops);
  });

  it('valida los campos opcionales de calidad y caché de previsualización manteniendo retrocompatibilidad .narrative 1.1.0', () => {
    const proj = createEmptyProject({ name: 'Validation B3' });
    const withSettings = {
      ...proj,
      settings: {
        ...proj.settings,
        previewQuality: 'threeQuarter' as const,
        previewMemoryCacheMb: 48,
        previewDiskCacheMb: 256,
        previewDiskCacheEnabled: true,
      },
    };
    const okRes = validateNarrativeProject(withSettings);
    expect(okRes.ok).toBe(true);

    const badQuality = validateNarrativeProject({
      ...proj,
      settings: { ...proj.settings, previewQuality: 'ultra_8k' },
    });
    expect(badQuality.ok).toBe(false);

    const badMem = validateNarrativeProject({
      ...proj,
      settings: { ...proj.settings, previewMemoryCacheMb: 1 },
    });
    expect(badMem.ok).toBe(false);
  });
});

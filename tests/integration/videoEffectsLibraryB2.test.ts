import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inspectProjectExportCompatibility } from '../../src/core/compositor/nodeGraph';
import {
  createRasterFrame,
  executeEffectChainRaster,
  RasterCompositorEngine,
} from '../../src/core/compositor/rasterEngine';
import {
  addClipFromAssetToProject,
  addEffectToClip,
  applyEffectRecipeToClip,
  convertClipEffectsToNodeGraph,
  createEmptyProject,
  reorderClipEffect,
  updateTrackInProject,
} from '../../src/core/editing/commands';
import {
  computeFrameParityMetrics,
  flattenRasterFrameOverRgb,
  getVideoEffectRecipe,
  listClipEffectOperators,
  listVideoEffectsLibrary,
  queryVideoEffectsLibrary,
  validateOperatorParams,
  VIDEO_EFFECT_CATEGORIES,
  VIDEO_EFFECT_RECIPES,
  type FrameParityMetrics,
  type RasterFrame,
} from '../../src/core/operators';
import type {
  ExportSettings,
  MediaAsset,
  NarrativeProject,
} from '../../src/core/types';
import { validateNarrativeProject } from '../../src/core/validation';
import {
  buildFfmpegArgsForProject,
  probeMediaFile,
} from '../../src/server/media/ffmpegEngine';
import { resolveProjectDir, resolveWithin } from '../../src/server/security/paths';
import {
  createStoredProject,
  loadStoredProject,
  saveStoredProject,
} from '../../src/server/storage/projectStorage';

const execFileAsync = promisify(execFile);

const W = 160;
const H = 120;

const B2_PARITY_THRESHOLDS_DB = {
  directional_blur_h: 32,
  directional_blur_v: 32,
  chromatic_aberration: 28,
  pixelate: 29,
  film_grain_mono: 28,
  film_grain_color: 26,
  sepia: 34,
  invert: 34,
  posterize: 28,
  threshold: 25,
  mirror_flip_h: 34,
  mirror_flip_v: 34,
  mirror_left: 33,
  mirror_top: 33,
  recipe_cine_retro_35mm: 28,
} as const;

function createSyntheticVideoFrame(): RasterFrame {
  const frame = createRasterFrame(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const idx = (y * W + x) * 4;
      const gx = x / (W - 1);
      const gy = y / (H - 1);
      let r = Math.round(35 + gx * 185);
      let g = Math.round(45 + gy * 165);
      let b = Math.round(190 - gx * 115 + gy * 35);
      if (x >= 20 && x < 68 && y >= 18 && y < 58) {
        r = 220;
        g = 68;
        b = 52;
      } else if (x >= 94 && x < 142 && y >= 64 && y < 104) {
        r = 48;
        g = 185;
        b = 145;
      } else if (x >= 68 && x < 92 && y >= 42 && y < 74) {
        r = 232;
        g = 212;
        b = 88;
      }
      frame.data[idx] = r;
      frame.data[idx + 1] = g;
      frame.data[idx + 2] = b;
      frame.data[idx + 3] = 255;
    }
  }
  return frame;
}

async function writeFrameAsPng(frame: RasterFrame, pngPath: string): Promise<void> {
  const rawPath = `${pngPath}.raw`;
  await fs.writeFile(rawPath, Buffer.from(frame.data));
  try {
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-s',
      `${frame.width}x${frame.height}`,
      '-i',
      rawPath,
      '-frames:v',
      '1',
      pngPath,
    ]);
  } finally {
    await fs.rm(rawPath, { force: true });
  }
}

async function exportProjectAndDecodeFrame(
  project: NarrativeProject,
  projectDir: string,
  name: string
): Promise<{ frame: RasterFrame; outputPath: string }> {
  const settings: ExportSettings = {
    filename: name,
    container: 'mp4',
    videoCodec: 'libx264',
    width: W,
    height: H,
    fps: 24,
    quality: 'high',
    audioBitrateKbps: 128,
  };
  const outPath = resolveWithin(projectDir, 'exports', `${name}.mp4`);
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  const { args } = buildFfmpegArgsForProject(project, projectDir, settings, outPath);
  await execFileAsync('ffmpeg', args, { maxBuffer: 8 * 1024 * 1024 });

  const decoded = await execFileAsync(
    'ffmpeg',
    ['-i', outPath, '-ss', '0.25', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'],
    { encoding: 'buffer', maxBuffer: 4 * 1024 * 1024 }
  );
  return {
    outputPath: outPath,
    frame: {
      width: W,
      height: H,
      data: new Uint8ClampedArray(decoded.stdout),
    },
  };
}

describe('Fase B2 — Biblioteca de Efectos de Vídeo (Catálogo, Comandos y Paridad Real CPU ↔ FFmpeg)', () => {
  let tempRoot = '';
  let projectDir = '';
  let baseProject: NarrativeProject;
  let sourceFrame: RasterFrame;
  const parityLog: Array<{ name: string; metrics: FrameParityMetrics; thresholdDb: number }> = [];

  beforeAll(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'narrative-b2-effects-'));
    const proj = createEmptyProject({
      id: 'proj_b2_effects',
      name: 'B2 Video Effects Library Suite',
      aspectRatio: '16:9',
      width: W,
      height: H,
      fps: 24,
    });
    await createStoredProject(proj, tempRoot);
    projectDir = resolveProjectDir(proj.id, tempRoot);

    sourceFrame = createSyntheticVideoFrame();
    const imgPath = resolveWithin(projectDir, 'media', 'source.png');
    await writeFrameAsPng(sourceFrame, imgPath);

    const asset: MediaAsset = {
      id: 'med_b2_src',
      name: 'source.png',
      originalName: 'source.png',
      kind: 'image',
      relativePath: 'media/source.png',
      sizeBytes: (await fs.stat(imgPath)).size,
      mimeType: 'image/png',
      durationSec: 1,
      width: W,
      height: H,
      hasVideo: true,
      hasAudio: false,
      createdAt: new Date().toISOString(),
    };
    const vTrack = proj.tracks.find((t) => t.type === 'video')!;
    baseProject = addClipFromAssetToProject(
      { ...proj, media: [asset] },
      vTrack.id,
      asset,
      0
    ).project;
  });

  afterAll(async () => {
    if (parityLog.length > 0) {
      const summary = parityLog
        .map(
          (entry) =>
            `  - ${entry.name}: PSNR=${entry.metrics.psnrDb.toFixed(2)} dB (min ${entry.thresholdDb} dB), MAE=${entry.metrics.meanAbsDiff.toFixed(2)}, MaxErr=${entry.metrics.maxAbsDiff}`
        )
        .join('\n');
      console.log(`\n[Fase B2 Parity Report CPU vs FFmpeg]\n${summary}\n`);
    }
    if (tempRoot) {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });

  async function verifySingleClipEffectParity(
    testName: string,
    effectType: string,
    params: Record<string, number | string | boolean>,
    thresholdDb: number,
    borderMarginPx = 2
  ): Promise<FrameParityMetrics> {
    const clipId = baseProject.clips[0].id;
    const { project: state, effect } = addEffectToClip(baseProject, clipId, effectType, params);
    expect(effect).not.toBeNull();
    expect(validateNarrativeProject(state).ok).toBe(true);
    expect(inspectProjectExportCompatibility(state).canExport).toBe(true);

    const clip = state.clips[0];
    const cpuFrame = flattenRasterFrameOverRgb(
      executeEffectChainRaster(sourceFrame, clip.effects),
      [0, 0, 0]
    );
    const { frame: ffFrame } = await exportProjectAndDecodeFrame(
      state,
      projectDir,
      `b2_${testName}`
    );

    const metrics = computeFrameParityMetrics(cpuFrame, ffFrame, borderMarginPx);
    parityLog.push({ name: testName, metrics, thresholdDb });
    expect(metrics.psnrDb).toBeGreaterThanOrEqual(thresholdDb);
    return metrics;
  }

  it('1. Catalog covers all 18 clipEffectSupported operators, supports category/search/workMode filters, and validates all recipes', () => {
    const allCatalog = listVideoEffectsLibrary();
    const allClipOps = listClipEffectOperators();
    expect(allCatalog).toHaveLength(18);
    expect(allCatalog.map((e) => e.operator.id).sort()).toEqual(
      allClipOps.map((o) => o.id).sort()
    );

    // Every non-'all' category has at least 1 effect
    for (const cat of VIDEO_EFFECT_CATEGORIES) {
      if (cat.id === 'all') continue;
      const entries = queryVideoEffectsLibrary({ category: cat.id });
      expect(entries.length).toBeGreaterThan(0);
    }

    // Simple mode hides advanced effects by default unless toggled or searched
    const simpleDefault = queryVideoEffectsLibrary({ workMode: 'simple' });
    expect(simpleDefault.every((e) => e.tier === 'basic')).toBe(true);
    expect(simpleDefault.length).toBeLessThan(allCatalog.length);

    const simpleWithAdvanced = queryVideoEffectsLibrary({
      workMode: 'simple',
      includeAdvancedInSimple: true,
    });
    expect(simpleWithAdvanced).toHaveLength(18);

    // Search by Spanish tag finds advanced effects even in simple mode
    const glitchSearch = queryVideoEffectsLibrary({ workMode: 'simple', query: 'glitch' });
    expect(glitchSearch.some((e) => e.operator.id === 'chromatic_aberration')).toBe(true);

    // Every recipe references valid clip-effect operators with valid parameter schemas
    expect(VIDEO_EFFECT_RECIPES.length).toBeGreaterThanOrEqual(8);
    for (const recipe of VIDEO_EFFECT_RECIPES) {
      expect(getVideoEffectRecipe(recipe.id)).toBeDefined();
      expect(recipe.steps.length).toBeGreaterThan(0);
      for (const step of recipe.steps) {
        const errors = validateOperatorParams(step.operatorId, step.params);
        expect(errors).toEqual([]);
      }
    }
  });

  it('2. Commands reorderClipEffect & applyEffectRecipeToClip work cleanly, respect locked tracks, and survive .narrative round-trip', async () => {
    const clipId = baseProject.clips[0].id;
    const applied = applyEffectRecipeToClip(baseProject, clipId, 'cine_retro_35mm', 'replace');
    expect(applied.addedEffects).toHaveLength(3);
    expect(applied.addedEffects.map((e) => e.type)).toEqual(['sepia', 'film_grain', 'vignette']);

    // Reorder: move film_grain up to index 0
    const grainId = applied.addedEffects[1].id;
    const reorderedUp = reorderClipEffect(applied.project, clipId, grainId, -1);
    expect(reorderedUp.clips[0].effects.map((e) => e.type)).toEqual([
      'film_grain',
      'sepia',
      'vignette',
    ]);

    // Out of bounds reorder is a no-op
    const outOfBounds = reorderClipEffect(reorderedUp, clipId, grainId, -1);
    expect(outOfBounds).toBe(reorderedUp);

    // Locked track blocks reorder and recipe apply
    const trackId = reorderedUp.clips[0].trackId;
    const lockedProj = updateTrackInProject(reorderedUp, trackId, { locked: true });
    expect(reorderClipEffect(lockedProj, clipId, grainId, 1)).toBe(lockedProj);
    expect(
      applyEffectRecipeToClip(lockedProj, clipId, 'glitch_rgb', 'append').addedEffects
    ).toEqual([]);

    // Save and reload .narrative round-trip
    expect(validateNarrativeProject(reorderedUp).ok).toBe(true);
    await saveStoredProject(reorderedUp, tempRoot);
    const loaded = await loadStoredProject(reorderedUp.id, { rootDir: tempRoot });
    expect(loaded.clips[0].effects.map((e) => e.type)).toEqual([
      'film_grain',
      'sepia',
      'vignette',
    ]);

    // Invalid enum on mirror must fail validation
    const invalidMirror = addEffectToClip(baseProject, clipId, 'mirror', {
      mode: 'diagonal_warp',
    }).project;
    expect(validateNarrativeProject(invalidMirror).ok).toBe(false);
  });

  it('3. directional_blur (horizontal & vertical) achieves CPU ↔ FFmpeg PSNR parity', async () => {
    await verifySingleClipEffectParity(
      'directional_blur_h',
      'directional_blur',
      { radius: 8, angle: 'horizontal' },
      B2_PARITY_THRESHOLDS_DB.directional_blur_h,
      6
    );
    await verifySingleClipEffectParity(
      'directional_blur_v',
      'directional_blur',
      { radius: 8, angle: 'vertical' },
      B2_PARITY_THRESHOLDS_DB.directional_blur_v,
      6
    );
  }, 35_000);

  it('4. chromatic_aberration & pixelate achieve CPU ↔ FFmpeg PSNR parity', async () => {
    await verifySingleClipEffectParity(
      'chromatic_aberration',
      'chromatic_aberration',
      { shiftPx: 6, angle: 'horizontal', mix: 0.9 },
      B2_PARITY_THRESHOLDS_DB.chromatic_aberration,
      8
    );
    await verifySingleClipEffectParity(
      'pixelate',
      'pixelate',
      { blockSize: 10, mix: 1 },
      B2_PARITY_THRESHOLDS_DB.pixelate,
      2
    );
  }, 35_000);

  it('5. film_grain (monochrome & color) achieves deterministic CPU ↔ FFmpeg PSNR parity', async () => {
    await verifySingleClipEffectParity(
      'film_grain_mono',
      'film_grain',
      { amount: 0.25, monochrome: true },
      B2_PARITY_THRESHOLDS_DB.film_grain_mono,
      2
    );
    await verifySingleClipEffectParity(
      'film_grain_color',
      'film_grain',
      { amount: 0.25, monochrome: false },
      B2_PARITY_THRESHOLDS_DB.film_grain_color,
      2
    );
  }, 35_000);

  it('6. sepia, invert, posterize & threshold achieve CPU ↔ FFmpeg PSNR parity', async () => {
    await verifySingleClipEffectParity(
      'sepia',
      'sepia',
      { intensity: 0.75 },
      B2_PARITY_THRESHOLDS_DB.sepia,
      0
    );
    await verifySingleClipEffectParity(
      'invert',
      'invert',
      { mix: 0.85 },
      B2_PARITY_THRESHOLDS_DB.invert,
      0
    );
    await verifySingleClipEffectParity(
      'posterize',
      'posterize',
      { levels: 5, mix: 1 },
      B2_PARITY_THRESHOLDS_DB.posterize,
      2
    );
    await verifySingleClipEffectParity(
      'threshold',
      'threshold',
      { cutoff: 0.5, mix: 0.9 },
      B2_PARITY_THRESHOLDS_DB.threshold,
      2
    );
  }, 55_000);

  it('7. mirror (flip_h, flip_v, mirror_left, mirror_top) achieves CPU ↔ FFmpeg PSNR parity', async () => {
    await verifySingleClipEffectParity(
      'mirror_flip_h',
      'mirror',
      { mode: 'flip_h' },
      B2_PARITY_THRESHOLDS_DB.mirror_flip_h,
      0
    );
    await verifySingleClipEffectParity(
      'mirror_flip_v',
      'mirror',
      { mode: 'flip_v' },
      B2_PARITY_THRESHOLDS_DB.mirror_flip_v,
      0
    );
    await verifySingleClipEffectParity(
      'mirror_left',
      'mirror',
      { mode: 'mirror_left' },
      B2_PARITY_THRESHOLDS_DB.mirror_left,
      2
    );
    await verifySingleClipEffectParity(
      'mirror_top',
      'mirror',
      { mode: 'mirror_top' },
      B2_PARITY_THRESHOLDS_DB.mirror_top,
      2
    );
  }, 55_000);

  it('8. Multi-step recipe (cine_retro_35mm) maintains bit-exact folded-vs-DAG parity and real FFmpeg export parity', async () => {
    const clipId = baseProject.clips[0].id;
    const { project: state } = applyEffectRecipeToClip(
      baseProject,
      clipId,
      'cine_retro_35mm',
      'replace'
    );
    const clip = state.clips[0];

    // 1. Folded clip effects chain CPU render
    const foldedCpu = flattenRasterFrameOverRgb(
      executeEffectChainRaster(sourceFrame, clip.effects),
      [0, 0, 0]
    );

    // 2. Unfolded NodeGraph CPU render MUST be bit-exact against folded chain
    const graph = convertClipEffectsToNodeGraph(clip);
    expect(graph.nodes.map((n) => n.kind)).toEqual([
      'media_in',
      'sepia',
      'film_grain',
      'vignette',
      'output',
    ]);
    const engine = new RasterCompositorEngine(8);
    const dagRes = engine.executeGraph({
      graph,
      cacheNamespace: 'b2_recipe_dag',
      width: W,
      height: H,
      timelineSignature: 'f0',
      renderTimelineFrame: () => sourceFrame,
    });
    expect(dagRes.outputFrame).not.toBeNull();
    const dagCpu = flattenRasterFrameOverRgb(dagRes.outputFrame!, [0, 0, 0]);
    engine.dispose();

    const cpuVsDag = computeFrameParityMetrics(foldedCpu, dagCpu, 0);
    expect(cpuVsDag.maxAbsDiff).toBe(0);
    expect(cpuVsDag.psnrDb).toBe(99);

    // 3. Real FFmpeg export of the multi-step recipe clip matches CPU preview
    const { frame: ffFrame, outputPath } = await exportProjectAndDecodeFrame(
      state,
      projectDir,
      'b2_recipe_cine_retro_35mm'
    );
    const probed = await probeMediaFile(outputPath);
    expect(probed.hasVideo).toBe(true);
    expect(probed.width).toBe(W);
    expect(probed.height).toBe(H);

    const metrics = computeFrameParityMetrics(foldedCpu, ffFrame, 2);
    parityLog.push({
      name: 'recipe_cine_retro_35mm',
      metrics,
      thresholdDb: B2_PARITY_THRESHOLDS_DB.recipe_cine_retro_35mm,
    });
    expect(metrics.psnrDb).toBeGreaterThanOrEqual(
      B2_PARITY_THRESHOLDS_DB.recipe_cine_retro_35mm
    );
  }, 30_000);
});

import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createNodeTemplate,
  inspectProjectExportCompatibility,
} from '../../src/core/compositor/nodeGraph';
import {
  createRasterFrame,
  executeEffectChainRaster,
  RasterCompositorEngine,
} from '../../src/core/compositor/rasterEngine';
import {
  addClipFromAssetToProject,
  addEffectToClip,
  createEmptyProject,
} from '../../src/core/editing/commands';
import {
  computeFrameParityMetrics,
  flattenRasterFrameOverRgb,
  type FrameParityMetrics,
  type RasterFrame,
} from '../../src/core/operators';
import type {
  BlendMode2D,
  CompositorNodeKind,
  ExportSettings,
  MediaAsset,
  NarrativeProject,
  NodeGraph,
} from '../../src/core/types';
import {
  buildFfmpegArgsForProject,
  probeMediaFile,
} from '../../src/server/media/ffmpegEngine';
import { resolveProjectDir, resolveWithin } from '../../src/server/security/paths';
import { createStoredProject } from '../../src/server/storage/projectStorage';

const execFileAsync = promisify(execFile);

/**
 * Documented numerical PSNR parity thresholds (CPU Preview Reference vs Real FFmpeg MP4 Export).
 *
 * Rationale for thresholds (measured on 160x120 synthetic RGBA pattern encoded via libx264 CRF 18
 * YUV420P -> decoded back to RGBA):
 * - Baseline RGB <-> YUV420P chroma subsampling + H.264 quantization introduces ~35-44 dB ceiling
 *   on high-contrast patterns.
 * - Spatial resampling / sharpening / halftone introduce bounded 1-pixel edge/frequency differences
 *   amplified slightly by 4:2:0 chroma subsampling, so borderMarginPx=4 is used where noted.
 * - Any operator dropping below its threshold fails this suite and blocks the phase.
 */
const PARITY_THRESHOLDS_DB = {
  passthrough: 34,
  media_in_file: 34,
  transform_2d: 26,
  color_grade: 28,
  blur: 32,
  sharpen: 27,
  vignette: 34,
  glow: 30,
  halftone: 26,
  mask: 29,
  merge_over: 31,
  merge_screen: 31,
  merge_multiply: 31,
  merge_add: 30,
  clip_effects_chain: 30,
} as const;

const W = 160;
const H = 120;

function createSyntheticPatternFrame(variant: 'primary' | 'secondary'): RasterFrame {
  const frame = createRasterFrame(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const idx = (y * W + x) * 4;
      if (variant === 'primary') {
        // Smooth gradients + color blocks (realistic low/mid-frequency content + crisp quadrant borders)
        const gx = x / (W - 1);
        const gy = y / (H - 1);
        let r = Math.round(45 + gx * 165);
        let g = Math.round(50 + gy * 155);
        let b = Math.round(180 - gx * 110 + gy * 40);
        if (x >= 24 && x < 72 && y >= 20 && y < 60) {
          r = 215;
          g = 75;
          b = 55;
        } else if (x >= 92 && x < 140 && y >= 62 && y < 102) {
          r = 55;
          g = 175;
          b = 140;
        }
        frame.data[idx] = r;
        frame.data[idx + 1] = g;
        frame.data[idx + 2] = b;
        frame.data[idx + 3] = 255;
      } else {
        // Secondary pattern for Merge Fg & Media In external source
        const gx = x / (W - 1);
        const gy = y / (H - 1);
        let r = Math.round(185 - gy * 120);
        let g = Math.round(70 + gx * 120);
        let b = Math.round(90 + gy * 120);
        if (x >= 50 && x < 110 && y >= 32 && y < 88) {
          r = 220;
          g = 195;
          b = 65;
        }
        frame.data[idx] = r;
        frame.data[idx + 1] = g;
        frame.data[idx + 2] = b;
        frame.data[idx + 3] = 255;
      }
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

describe('Fase A2 & A3 — Preview CPU Reference vs Real FFmpeg Pixel Parity (All 11 Operators + EffectInstance)', () => {
  let tempRoot = '';
  let projectDir = '';
  let baseProject: NarrativeProject;
  let primaryFrame: RasterFrame;
  let secondaryFrame: RasterFrame;
  let primaryAsset: MediaAsset;
  let secondaryAsset: MediaAsset;
  const parityLog: Array<{ name: string; metrics: FrameParityMetrics; thresholdDb: number }> = [];

  beforeAll(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'narrative-op-parity-'));
    const proj = createEmptyProject({
      id: 'proj_parity_all',
      name: 'Operator Parity Suite',
      aspectRatio: '16:9',
      width: W,
      height: H,
      fps: 24,
    });
    await createStoredProject(proj, tempRoot);
    projectDir = resolveProjectDir(proj.id, tempRoot);

    primaryFrame = createSyntheticPatternFrame('primary');
    secondaryFrame = createSyntheticPatternFrame('secondary');

    const primaryPng = resolveWithin(projectDir, 'media', 'primary.png');
    const secondaryPng = resolveWithin(projectDir, 'media', 'secondary.png');
    await writeFrameAsPng(primaryFrame, primaryPng);
    await writeFrameAsPng(secondaryFrame, secondaryPng);

    primaryAsset = {
      id: 'med_primary',
      name: 'primary.png',
      originalName: 'primary.png',
      kind: 'image',
      relativePath: 'media/primary.png',
      sizeBytes: (await fs.stat(primaryPng)).size,
      mimeType: 'image/png',
      durationSec: 1,
      width: W,
      height: H,
      hasVideo: true,
      hasAudio: false,
      createdAt: new Date().toISOString(),
    };

    secondaryAsset = {
      id: 'med_secondary',
      name: 'secondary.png',
      originalName: 'secondary.png',
      kind: 'image',
      relativePath: 'media/secondary.png',
      sizeBytes: (await fs.stat(secondaryPng)).size,
      mimeType: 'image/png',
      durationSec: 1,
      width: W,
      height: H,
      hasVideo: true,
      hasAudio: false,
      createdAt: new Date().toISOString(),
    };

    const vTrack = proj.tracks.find((t) => t.type === 'video')!;
    const withClip = addClipFromAssetToProject(
      { ...proj, media: [primaryAsset, secondaryAsset] },
      vTrack.id,
      primaryAsset,
      0
    ).project;
    baseProject = withClip;
  });

  afterAll(async () => {
    if (parityLog.length > 0) {
      const summary = parityLog
        .map(
          (entry) =>
            `  - ${entry.name}: PSNR=${entry.metrics.psnrDb.toFixed(2)} dB (min ${entry.thresholdDb} dB), MAE=${entry.metrics.meanAbsDiff.toFixed(2)}, MaxErr=${entry.metrics.maxAbsDiff}`
        )
        .join('\n');
      console.log(`\n[Parity Report CPU vs FFmpeg]\n${summary}\n`);
    }
    if (tempRoot) {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });

  async function verifyGraphParity(
    testName: string,
    graph: NodeGraph,
    thresholdDb: number,
    borderMarginPx = 2
  ): Promise<FrameParityMetrics> {
    const engine = new RasterCompositorEngine(16);
    const cpuResult = engine.executeGraph({
      graph,
      cacheNamespace: `parity_${testName}`,
      width: W,
      height: H,
      timelineSignature: 'f0',
      renderTimelineFrame: () => primaryFrame,
      resolveMediaSource: (mediaId) =>
        mediaId === secondaryAsset.id
          ? { asset: secondaryAsset, frame: secondaryFrame, frameSignature: 'sec_0' }
          : mediaId === primaryAsset.id
            ? { asset: primaryAsset, frame: primaryFrame, frameSignature: 'pri_0' }
            : null,
    });
    expect(cpuResult.compiled.hasErrors).toBe(false);
    expect(cpuResult.error).toBeUndefined();
    expect(cpuResult.outputFrame).not.toBeNull();

    const cpuOpaque = flattenRasterFrameOverRgb(cpuResult.outputFrame!, [0, 0, 0]);
    engine.dispose();
    const projWithGraph: NarrativeProject = { ...baseProject, nodeGraph: graph };
    const { frame: ffFrame } = await exportProjectAndDecodeFrame(
      projWithGraph,
      projectDir,
      `parity_${testName}`
    );

    const metrics = computeFrameParityMetrics(cpuOpaque, ffFrame, borderMarginPx);
    parityLog.push({ name: testName, metrics, thresholdDb });
    expect(metrics.psnrDb).toBeGreaterThanOrEqual(thresholdDb);
    return metrics;
  }

  function makeSingleOpGraph(
    kind: CompositorNodeKind,
    params: Record<string, number | string | boolean>
  ): NodeGraph {
    const nIn = createNodeTemplate('media_in', 'n_in');
    const nOp = createNodeTemplate(kind, 'n_op');
    nOp.params = { ...nOp.params, ...params };
    const nOut = createNodeTemplate('output', 'n_out');
    return {
      enabled: true,
      nodes: [nIn, nOp, nOut],
      edges: [
        { id: 'e1', fromNodeId: 'n_in', fromPort: 'out', toNodeId: 'n_op', toPort: 'in' },
        { id: 'e2', fromNodeId: 'n_op', fromPort: 'out', toNodeId: 'n_out', toPort: 'in' },
      ],
    };
  }

  it('1-2. media_in (timeline & external media) + output achieve baseline parity', async () => {
    const passthroughGraph: NodeGraph = {
      enabled: true,
      nodes: [createNodeTemplate('media_in', 'n_in'), createNodeTemplate('output', 'n_out')],
      edges: [{ id: 'e1', fromNodeId: 'n_in', fromPort: 'out', toNodeId: 'n_out', toPort: 'in' }],
    };
    await verifyGraphParity('media_in_timeline_output', passthroughGraph, PARITY_THRESHOLDS_DB.passthrough, 0);

    const mediaInFile = createNodeTemplate('media_in', 'n_in_file');
    mediaInFile.params = { source: 'media', mediaId: secondaryAsset.id };
    const externalGraph: NodeGraph = {
      enabled: true,
      nodes: [mediaInFile, createNodeTemplate('output', 'n_out')],
      edges: [{ id: 'e1', fromNodeId: 'n_in_file', fromPort: 'out', toNodeId: 'n_out', toPort: 'in' }],
    };
    await verifyGraphParity('media_in_file_output', externalGraph, PARITY_THRESHOLDS_DB.media_in_file, 0);
  }, 30_000);

  it('3. transform_2d achieves pixel parity for scale, offset, anchor, and opacity', async () => {
    const graph = makeSingleOpGraph('transform_2d', {
      x: 0.12,
      y: -0.08,
      scale: 0.75,
      rotation: 0,
      anchorX: 0.5,
      anchorY: 0.5,
      opacity: 0.9,
    });
    await verifyGraphParity('transform_2d', graph, PARITY_THRESHOLDS_DB.transform_2d, 4);
  }, 20_000);

  it('4. color_grade achieves pixel parity for brightness, contrast, saturation, temperature, and gamma', async () => {
    const graph = makeSingleOpGraph('color_grade', {
      brightness: 0.05,
      exposure: 0.08,
      contrast: 1.15,
      saturation: 1.2,
      temperature: 0.35,
      lift: 0.02,
      gamma: 1.12,
      gain: 1.04,
    });
    await verifyGraphParity('color_grade', graph, PARITY_THRESHOLDS_DB.color_grade, 0);
  }, 20_000);

  it('5. blur achieves pixel parity (CPU separable Gaussian vs FFmpeg gblur)', async () => {
    const graph = makeSingleOpGraph('blur', { radius: 6 });
    await verifyGraphParity('blur', graph, PARITY_THRESHOLDS_DB.blur, 4);
  }, 20_000);

  it('6. sharpen achieves pixel parity (CPU 5x5 luma unsharp vs FFmpeg unsharp)', async () => {
    const graph = makeSingleOpGraph('sharpen', { amount: 0.85 });
    await verifyGraphParity('sharpen', graph, PARITY_THRESHOLDS_DB.sharpen, 4);
  }, 20_000);

  it('7. vignette achieves pixel parity (CPU cos^4 vs FFmpeg vignette)', async () => {
    const graph = makeSingleOpGraph('vignette', { intensity: 0.6 });
    await verifyGraphParity('vignette', graph, PARITY_THRESHOLDS_DB.vignette, 0);
  }, 20_000);

  it('8. glow achieves pixel parity (CPU Gaussian screen RGB vs FFmpeg gblur+gbrp screen)', async () => {
    const graph = makeSingleOpGraph('glow', { intensity: 0.55, radius: 10 });
    await verifyGraphParity('glow', graph, PARITY_THRESHOLDS_DB.glow, 4);
  }, 20_000);

  it('9. halftone achieves pixel parity (CPU RGB halftone vs FFmpeg gbrp geq)', async () => {
    const graph = makeSingleOpGraph('halftone', { dotSize: 8, intensity: 0.55 });
    await verifyGraphParity('halftone', graph, PARITY_THRESHOLDS_DB.halftone, 2);
  }, 20_000);

  it('10. mask achieves pixel parity (ellipse + feather + alphamerge)', async () => {
    const graph = makeSingleOpGraph('mask', {
      shape: 'ellipse',
      x: 0.5,
      y: 0.5,
      width: 0.65,
      height: 0.65,
      feather: 0.08,
      invert: false,
    });
    await verifyGraphParity('mask_ellipse', graph, PARITY_THRESHOLDS_DB.mask, 4);
  }, 20_000);

  it('11. merge achieves pixel parity across over, screen, multiply, and add modes', async () => {
    const modes: Array<{ mode: BlendMode2D; threshold: number }> = [
      { mode: 'over', threshold: PARITY_THRESHOLDS_DB.merge_over },
      { mode: 'screen', threshold: PARITY_THRESHOLDS_DB.merge_screen },
      { mode: 'multiply', threshold: PARITY_THRESHOLDS_DB.merge_multiply },
      { mode: 'add', threshold: PARITY_THRESHOLDS_DB.merge_add },
    ];

    for (const { mode, threshold } of modes) {
      const nBg = createNodeTemplate('media_in', 'n_bg');
      const nFg = createNodeTemplate('media_in', 'n_fg');
      nFg.params = { source: 'media', mediaId: secondaryAsset.id };
      const nMerge = createNodeTemplate('merge', 'n_merge');
      nMerge.params = { mode, mix: 0.6 };
      const nOut = createNodeTemplate('output', 'n_out');
      const graph: NodeGraph = {
        enabled: true,
        nodes: [nBg, nFg, nMerge, nOut],
        edges: [
          { id: 'e1', fromNodeId: 'n_bg', fromPort: 'out', toNodeId: 'n_merge', toPort: 'bg' },
          { id: 'e2', fromNodeId: 'n_fg', fromPort: 'out', toNodeId: 'n_merge', toPort: 'fg' },
          { id: 'e3', fromNodeId: 'n_merge', fromPort: 'out', toNodeId: 'n_out', toPort: 'in' },
        ],
      };
      await verifyGraphParity(`merge_${mode}`, graph, threshold, 0);
    }
  }, 45_000);

  it('A3. Clip EffectInstance[] chain executes identically in preview and FFmpeg export, and rejects unsupported effects', async () => {
    const clipId = baseProject.clips[0].id;
    let state = addEffectToClip(baseProject, clipId, 'vignette', { intensity: 0.5 }).project;
    state = addEffectToClip(state, clipId, 'blur', { radius: 4 }).project;

    const clip = state.clips[0];
    expect(inspectProjectExportCompatibility(state).canExport).toBe(true);

    const cpuEffectsFrame = flattenRasterFrameOverRgb(
      executeEffectChainRaster(primaryFrame, clip.effects),
      [0, 0, 0]
    );

    const { frame: ffFrame, outputPath } = await exportProjectAndDecodeFrame(
      state,
      projectDir,
      'a3_clip_effects_chain'
    );
    const probed = await probeMediaFile(outputPath);
    expect(probed.hasVideo).toBe(true);
    expect(probed.width).toBe(W);
    expect(probed.height).toBe(H);

    const metrics = computeFrameParityMetrics(cpuEffectsFrame, ffFrame, 4);
    parityLog.push({
      name: 'a3_clip_effects_chain',
      metrics,
      thresholdDb: PARITY_THRESHOLDS_DB.clip_effects_chain,
    });
    expect(metrics.psnrDb).toBeGreaterThanOrEqual(PARITY_THRESHOLDS_DB.clip_effects_chain);

    // Negative check: unsupported EffectInstance MUST throw cleanly before running FFmpeg
    const invalidState: NarrativeProject = {
      ...state,
      clips: state.clips.map((c) =>
        c.id === clipId
          ? {
              ...c,
              effects: [
                ...c.effects,
                { id: 'fx_unsup', type: 'scene_3d', enabled: true, params: {} },
              ],
            }
          : c
      ),
    };
    const dummyOut = resolveWithin(projectDir, 'exports', 'should_fail.mp4');
    expect(() =>
      buildFfmpegArgsForProject(
        invalidState,
        projectDir,
        {
          filename: 'should_fail',
          container: 'mp4',
          videoCodec: 'libx264',
          width: W,
          height: H,
          fps: 24,
          quality: 'fast',
          audioBitrateKbps: 128,
        },
        dummyOut
      )
    ).toThrow(/pendiente|no compatibles|no soportados|scene3d/i);
  }, 30_000);
});

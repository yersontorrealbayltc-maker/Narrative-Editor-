import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createNodeTemplate,
  inspectProjectExportCompatibility,
  upsertNodeParamKeyframe,
} from '../../src/core/compositor/nodeGraph';
import {
  createRasterFrame,
  RasterCompositorEngine,
} from '../../src/core/compositor/rasterEngine';
import {
  addClipFromAssetToProject,
  createEmptyProject,
} from '../../src/core/editing/commands';
import {
  computeFrameParityMetrics,
  flattenRasterFrameOverRgb,
  type FrameParityMetrics,
  type RasterFrame,
} from '../../src/core/operators';
import type {
  ExportSettings,
  MediaAsset,
  NarrativeProject,
  NodeGraph,
} from '../../src/core/types';
import { buildFfmpegArgsForProject } from '../../src/server/media/ffmpegEngine';
import { resolveProjectDir, resolveWithin } from '../../src/server/security/paths';
import { createStoredProject } from '../../src/server/storage/projectStorage';

const execFileAsync = promisify(execFile);

const W = 160;
const H = 120;
const FPS = 24;
const CLIP_DURATION_SEC = 1.5;

// Exact frame boundaries at 24 fps: frame 6 = 0.25s, frame 30 = 1.25s
const T_EARLY = 0.25;
const FRAME_EARLY = 6;
const T_LATE = 1.25;
const FRAME_LATE = 30;

/**
 * Documented PSNR thresholds for animated node parameter keyframes (CPU Preview vs FFmpeg MP4 Export).
 */
const ANIMATED_PARITY_THRESHOLDS_DB = {
  color_grade: 32,
  vignette: 33,
  halftone: 26,
  merge_screen: 31,
  transform_2d: 25,
} as const;

function createPatternFrame(variant: 'primary' | 'secondary'): RasterFrame {
  const frame = createRasterFrame(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const idx = (y * W + x) * 4;
      const gx = x / (W - 1);
      const gy = y / (H - 1);
      if (variant === 'primary') {
        let r = Math.round(50 + gx * 155);
        let g = Math.round(55 + gy * 145);
        let b = Math.round(175 - gx * 100 + gy * 35);
        if (x >= 26 && x < 74 && y >= 22 && y < 62) {
          r = 210;
          g = 80;
          b = 60;
        } else if (x >= 90 && x < 138 && y >= 60 && y < 100) {
          r = 60;
          g = 175;
          b = 140;
        }
        frame.data[idx] = r;
        frame.data[idx + 1] = g;
        frame.data[idx + 2] = b;
        frame.data[idx + 3] = 255;
      } else {
        let r = Math.round(180 - gy * 110);
        let g = Math.round(75 + gx * 115);
        let b = Math.round(95 + gy * 115);
        if (x >= 48 && x < 112 && y >= 30 && y < 90) {
          r = 225;
          g = 190;
          b = 70;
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

async function exportAndDecodeAtFrames(
  project: NarrativeProject,
  projectDir: string,
  name: string,
  frameIndices: number[]
): Promise<RasterFrame[]> {
  const settings: ExportSettings = {
    filename: name,
    container: 'mp4',
    videoCodec: 'libx264',
    width: W,
    height: H,
    fps: FPS,
    quality: 'high',
    audioBitrateKbps: 128,
  };
  const outputPath = resolveWithin(projectDir, 'exports', `${name}.mp4`);
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  const { args } = buildFfmpegArgsForProject(project, projectDir, settings, outputPath);
  await execFileAsync('ffmpeg', args, { maxBuffer: 8 * 1024 * 1024 });

  const decoded: RasterFrame[] = [];
  for (const frameIdx of frameIndices) {
    const res = await execFileAsync(
      'ffmpeg',
      [
        '-i',
        outputPath,
        '-vf',
        `select='eq(n\\,${frameIdx})'`,
        '-vsync',
        '0',
        '-frames:v',
        '1',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgba',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 4 * 1024 * 1024 }
    );
    decoded.push({
      width: W,
      height: H,
      data: new Uint8ClampedArray(res.stdout),
    });
  }
  return decoded;
}

describe('Fase A4 — Real FFmpeg vs CPU Preview Parity for Animated Node Keyframes', () => {
  let tmpRoot = '';
  let projectDir = '';
  let baseProject: NarrativeProject;
  let primaryFrame: RasterFrame;
  let secondaryFrame: RasterFrame;
  let secondaryAsset: MediaAsset;
  const parityLog: Array<{
    name: string;
    early: FrameParityMetrics;
    late: FrameParityMetrics;
    thresholdDb: number;
  }> = [];

  beforeAll(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'narrative-a4-parity-'));
    const rawProj = createEmptyProject({
      id: 'proj_a4_parity',
      name: 'Animated Node Keyframes Parity',
      aspectRatio: '16:9',
      width: W,
      height: H,
      fps: FPS,
    });
    rawProj.settings.backgroundColor = '#000000';
    await createStoredProject(rawProj, tmpRoot);
    projectDir = resolveProjectDir(rawProj.id, tmpRoot);

    primaryFrame = createPatternFrame('primary');
    secondaryFrame = createPatternFrame('secondary');

    const primaryPath = resolveWithin(projectDir, 'media', 'primary.png');
    const secondaryPath = resolveWithin(projectDir, 'media', 'secondary.png');
    await writeFrameAsPng(primaryFrame, primaryPath);
    await writeFrameAsPng(secondaryFrame, secondaryPath);

    const primaryAsset: MediaAsset = {
      id: 'asset_primary',
      name: 'primary.png',
      originalName: 'primary.png',
      kind: 'image',
      relativePath: 'media/primary.png',
      mimeType: 'image/png',
      durationSec: CLIP_DURATION_SEC,
      width: W,
      height: H,
      hasVideo: true,
      hasAudio: false,
      sizeBytes: (await fs.stat(primaryPath)).size,
      createdAt: new Date().toISOString(),
    };
    secondaryAsset = {
      id: 'asset_secondary',
      name: 'secondary.png',
      originalName: 'secondary.png',
      kind: 'image',
      relativePath: 'media/secondary.png',
      mimeType: 'image/png',
      durationSec: CLIP_DURATION_SEC,
      width: W,
      height: H,
      hasVideo: true,
      hasAudio: false,
      sizeBytes: (await fs.stat(secondaryPath)).size,
      createdAt: new Date().toISOString(),
    };

    const vTrack = rawProj.tracks.find((t) => t.type === 'video')!;
    const added = addClipFromAssetToProject(
      { ...rawProj, media: [primaryAsset, secondaryAsset] },
      vTrack.id,
      primaryAsset,
      0
    );
    baseProject = {
      ...added.project,
      clips: added.project.clips.map((c) => ({ ...c, durationSec: CLIP_DURATION_SEC })),
    };
  }, 30000);

  afterAll(async () => {
    if (parityLog.length > 0) {
      console.log(
        '[Animated Node Keyframes Parity Summary]\n' +
          parityLog
            .map(
              (r) =>
                `  ${r.name.padEnd(20)} t=0.25s PSNR=${r.early.psnrDb.toFixed(2)} dB | t=1.25s PSNR=${r.late.psnrDb.toFixed(2)} dB (min ${r.thresholdDb} dB)`
            )
            .join('\n')
      );
    }
    if (tmpRoot) {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  function renderCpuAtTime(graph: NodeGraph, evalTimeSec: number): RasterFrame {
    const engine = new RasterCompositorEngine();
    const res = engine.executeGraph({
      graph,
      cacheNamespace: `cpu_${evalTimeSec}`,
      width: W,
      height: H,
      evalTimeSec,
      timelineSignature: `t-${evalTimeSec.toFixed(3)}`,
      renderTimelineFrame: () => ({
        width: W,
        height: H,
        data: new Uint8ClampedArray(primaryFrame.data),
      }),
      resolveMediaSource: (mediaId) => {
        if (mediaId === secondaryAsset.id) {
          return {
            frame: {
              width: W,
              height: H,
              data: new Uint8ClampedArray(secondaryFrame.data),
            },
            asset: secondaryAsset,
            frameSignature: 'secondary',
          };
        }
        return null;
      },
    });
    expect(res.error).toBeUndefined();
    expect(res.outputFrame).not.toBeNull();
    const flattened = flattenRasterFrameOverRgb(res.outputFrame!, [0, 0, 0]);
    engine.dispose();
    return flattened;
  }

  async function verifyAnimatedParity(
    name: string,
    graph: NodeGraph,
    thresholdDb: number,
    borderMarginPx = 2
  ) {
    const proj: NarrativeProject = { ...baseProject, nodeGraph: graph };
    const compat = inspectProjectExportCompatibility(proj);
    expect(compat.canExport).toBe(true);

    const cpuEarly = renderCpuAtTime(graph, T_EARLY);
    const cpuLate = renderCpuAtTime(graph, T_LATE);

    // Ensure the animation genuinely changes pixels over time!
    const temporalDelta = computeFrameParityMetrics(cpuEarly, cpuLate, borderMarginPx);
    expect(temporalDelta.mse).toBeGreaterThan(16.0);

    const [ffEarly, ffLate] = await exportAndDecodeAtFrames(
      proj,
      projectDir,
      name,
      [FRAME_EARLY, FRAME_LATE]
    );

    const mEarly = computeFrameParityMetrics(cpuEarly, ffEarly, borderMarginPx);
    const mLate = computeFrameParityMetrics(cpuLate, ffLate, borderMarginPx);
    parityLog.push({ name, early: mEarly, late: mLate, thresholdDb });

    expect(mEarly.psnrDb).toBeGreaterThanOrEqual(thresholdDb);
    expect(mLate.psnrDb).toBeGreaterThanOrEqual(thresholdDb);
    return { mEarly, mLate };
  }

  it('matches CPU preview and FFmpeg export for animated color_grade (brightness + temperature)', async () => {
    let graph: NodeGraph = {
      enabled: true,
      nodes: [
        createNodeTemplate('media_in', 'n_in'),
        createNodeTemplate('color_grade', 'n_cg'),
        createNodeTemplate('output', 'n_out'),
      ],
      edges: [
        { id: 'e1', fromNodeId: 'n_in', fromPort: 'out', toNodeId: 'n_cg', toPort: 'in' },
        { id: 'e2', fromNodeId: 'n_cg', fromPort: 'out', toNodeId: 'n_out', toPort: 'in' },
      ],
    };
    graph = upsertNodeParamKeyframe(graph, 'n_cg', 'brightness', 0.0, -0.25, 'linear');
    graph = upsertNodeParamKeyframe(graph, 'n_cg', 'brightness', 1.5, 0.25, 'linear');
    graph = upsertNodeParamKeyframe(graph, 'n_cg', 'temperature', 0.0, -0.35, 'linear');
    graph = upsertNodeParamKeyframe(graph, 'n_cg', 'temperature', 1.5, 0.4, 'linear');

    await verifyAnimatedParity('anim_color_grade', graph, ANIMATED_PARITY_THRESHOLDS_DB.color_grade);
  }, 30000);

  it('matches CPU preview and FFmpeg export for animated vignette (intensity)', async () => {
    let graph: NodeGraph = {
      enabled: true,
      nodes: [
        createNodeTemplate('media_in', 'n_in'),
        createNodeTemplate('vignette', 'n_vig'),
        createNodeTemplate('output', 'n_out'),
      ],
      edges: [
        { id: 'e1', fromNodeId: 'n_in', fromPort: 'out', toNodeId: 'n_vig', toPort: 'in' },
        { id: 'e2', fromNodeId: 'n_vig', fromPort: 'out', toNodeId: 'n_out', toPort: 'in' },
      ],
    };
    graph = upsertNodeParamKeyframe(graph, 'n_vig', 'intensity', 0.0, 0.1, 'linear');
    graph = upsertNodeParamKeyframe(graph, 'n_vig', 'intensity', 1.5, 0.85, 'linear');

    await verifyAnimatedParity('anim_vignette', graph, ANIMATED_PARITY_THRESHOLDS_DB.vignette);
  }, 30000);

  it('matches CPU preview and FFmpeg export for animated halftone (intensity)', async () => {
    let graph: NodeGraph = {
      enabled: true,
      nodes: [
        createNodeTemplate('media_in', 'n_in'),
        createNodeTemplate('halftone', 'n_ht'),
        createNodeTemplate('output', 'n_out'),
      ],
      edges: [
        { id: 'e1', fromNodeId: 'n_in', fromPort: 'out', toNodeId: 'n_ht', toPort: 'in' },
        { id: 'e2', fromNodeId: 'n_ht', fromPort: 'out', toNodeId: 'n_out', toPort: 'in' },
      ],
    };
    graph = upsertNodeParamKeyframe(graph, 'n_ht', 'intensity', 0.0, 0.1, 'linear');
    graph = upsertNodeParamKeyframe(graph, 'n_ht', 'intensity', 1.5, 0.75, 'linear');

    await verifyAnimatedParity('anim_halftone', graph, ANIMATED_PARITY_THRESHOLDS_DB.halftone, 4);
  }, 30000);

  it('matches CPU preview and FFmpeg export for animated merge (screen mix)', async () => {
    const fgIn = createNodeTemplate('media_in', 'n_fg');
    fgIn.params = { source: 'media', mediaId: secondaryAsset.id };

    const merge = createNodeTemplate('merge', 'n_merge');
    merge.params = { mode: 'screen', mix: 0.5 };

    let graph: NodeGraph = {
      enabled: true,
      nodes: [
        createNodeTemplate('media_in', 'n_bg'),
        fgIn,
        merge,
        createNodeTemplate('output', 'n_out'),
      ],
      edges: [
        { id: 'e1', fromNodeId: 'n_bg', fromPort: 'out', toNodeId: 'n_merge', toPort: 'bg' },
        { id: 'e2', fromNodeId: 'n_fg', fromPort: 'out', toNodeId: 'n_merge', toPort: 'fg' },
        { id: 'e3', fromNodeId: 'n_merge', fromPort: 'out', toNodeId: 'n_out', toPort: 'in' },
      ],
    };
    graph = upsertNodeParamKeyframe(graph, 'n_merge', 'mix', 0.0, 0.1, 'linear');
    graph = upsertNodeParamKeyframe(graph, 'n_merge', 'mix', 1.5, 0.9, 'linear');

    await verifyAnimatedParity('anim_merge_screen', graph, ANIMATED_PARITY_THRESHOLDS_DB.merge_screen);
  }, 30000);

  it('matches CPU preview and FFmpeg export for animated transform_2d (x + opacity)', async () => {
    const tf = createNodeTemplate('transform_2d', 'n_tf');
    tf.params = { x: 0, y: 0, scale: 0.85, rotation: 0, anchorX: 0.5, anchorY: 0.5, opacity: 1 };

    let graph: NodeGraph = {
      enabled: true,
      nodes: [
        createNodeTemplate('media_in', 'n_in'),
        tf,
        createNodeTemplate('output', 'n_out'),
      ],
      edges: [
        { id: 'e1', fromNodeId: 'n_in', fromPort: 'out', toNodeId: 'n_tf', toPort: 'in' },
        { id: 'e2', fromNodeId: 'n_tf', fromPort: 'out', toNodeId: 'n_out', toPort: 'in' },
      ],
    };
    graph = upsertNodeParamKeyframe(graph, 'n_tf', 'x', 0.0, -0.2, 'linear');
    graph = upsertNodeParamKeyframe(graph, 'n_tf', 'x', 1.5, 0.25, 'linear');
    graph = upsertNodeParamKeyframe(graph, 'n_tf', 'opacity', 0.0, 0.4, 'linear');
    graph = upsertNodeParamKeyframe(graph, 'n_tf', 'opacity', 1.5, 0.95, 'linear');

    await verifyAnimatedParity(
      'anim_transform_2d',
      graph,
      ANIMATED_PARITY_THRESHOLDS_DB.transform_2d,
      4
    );
  }, 30000);

  it('explicitly blocks non-export-animatable node keyframes (blur.radius) before FFmpeg invocation', () => {
    let graph: NodeGraph = {
      enabled: true,
      nodes: [
        createNodeTemplate('media_in', 'n_in'),
        createNodeTemplate('blur', 'n_blur'),
        createNodeTemplate('output', 'n_out'),
      ],
      edges: [
        { id: 'e1', fromNodeId: 'n_in', fromPort: 'out', toNodeId: 'n_blur', toPort: 'in' },
        { id: 'e2', fromNodeId: 'n_blur', fromPort: 'out', toNodeId: 'n_out', toPort: 'in' },
      ],
    };
    graph = upsertNodeParamKeyframe(graph, 'n_blur', 'radius', 0.0, 2, 'linear');
    graph = upsertNodeParamKeyframe(graph, 'n_blur', 'radius', 1.5, 10, 'linear');

    const proj: NarrativeProject = { ...baseProject, nodeGraph: graph };
    const compat = inspectProjectExportCompatibility(proj);
    expect(compat.canExport).toBe(false);
    expect(compat.errors.some((e) => e.toLowerCase().includes('radio') || e.includes('radius'))).toBe(
      true
    );

    const settings: ExportSettings = {
      filename: 'blocked_blur_kf',
      container: 'mp4',
      videoCodec: 'libx264',
      width: W,
      height: H,
      fps: FPS,
      quality: 'high',
      audioBitrateKbps: 128,
    };
    expect(() =>
      buildFfmpegArgsForProject(
        proj,
        projectDir,
        settings,
        resolveWithin(projectDir, 'exports', 'blocked.mp4')
      )
    ).toThrow(/radio|radius/i);
  });
});

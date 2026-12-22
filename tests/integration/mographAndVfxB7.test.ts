import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createNodeTemplate } from '../../src/core/compositor/nodeGraph';
import {
  createRasterFrame,
  executeEffectChainRaster,
  RasterCompositorEngine,
} from '../../src/core/compositor/rasterEngine';
import {
  addEffectToClip,
  addShapeClipToProject,
  createEmptyProject,
  createShapeItem,
  defaultScene3DState,
  defaultShapeTransform,
  upsertBezierKeyframeInProject,
} from '../../src/core/editing/commands';
import {
  evaluateBezierKeyframeTrack,
  renderParticlesFrame,
  renderScene3DFrame,
  renderShapeLayerFrame,
} from '../../src/core/mograph';
import {
  computeFrameParityMetrics,
  flattenRasterFrameOverRgb,
  type RasterFrame,
} from '../../src/core/operators';
import type { ExportSettings, NarrativeProject } from '../../src/core/types';
import {
  probeMediaFile,
  startExportJob,
  type ActiveExportJob,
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
const FPS = 24;

async function waitForExport(job: ActiveExportJob, timeoutMs = 45_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (
    (job.status.state === 'running' || job.status.state === 'verifying') &&
    Date.now() < deadline
  ) {
    await new Promise((r) => setTimeout(r, 120));
  }
}

async function decodeFrameAtIndex(
  videoPath: string,
  frameIndex: number,
  width: number,
  height: number
): Promise<RasterFrame> {
  const { stdout } = await execFileAsync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-i',
      videoPath,
      '-vf',
      `select=eq(n\\,${frameIndex})`,
      '-vframes',
      '1',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-',
    ],
    { encoding: 'buffer', maxBuffer: width * height * 4 * 4 }
  );
  const frame = createRasterFrame(width, height);
  const bytes = Math.min(frame.data.length, stdout.length);
  for (let i = 0; i < bytes; i++) {
    frame.data[i] = stdout[i];
  }
  return frame;
}

function computeMae(a: RasterFrame, b: RasterFrame): number {
  let sum = 0;
  let count = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    sum +=
      Math.abs(a.data[i] - b.data[i]) +
      Math.abs(a.data[i + 1] - b.data[i + 1]) +
      Math.abs(a.data[i + 2] - b.data[i + 2]);
    count += 3;
  }
  return count > 0 ? sum / count : 0;
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16) || 0,
    parseInt(clean.slice(2, 4), 16) || 0,
    parseInt(clean.slice(4, 6), 16) || 0,
  ];
}

function findBrightCentroidX(frame: RasterFrame, lumaThreshold = 150): number {
  let sumX = 0;
  let count = 0;
  for (let y = 0; y < frame.height; y++) {
    for (let x = 0; x < frame.width; x++) {
      const idx = (y * frame.width + x) * 4;
      const luma = 0.299 * frame.data[idx] + 0.587 * frame.data[idx + 1] + 0.114 * frame.data[idx + 2];
      if (luma >= lumaThreshold) {
        sumX += x;
        count++;
      }
    }
  }
  return count > 0 ? sumX / count : frame.width / 2;
}

describe('Fase B7 — Real FFmpeg 4.4.2 Parity Suite (Shape Layers, Bézier Graph, Particles, Scene3D Golden Frames)', () => {
  let tmpRoot = '';
  const prevRoot = process.env.NARRATIVE_PROJECTS_ROOT;
  const baseSettings: ExportSettings = {
    filename: 'b7_export',
    container: 'mp4',
    videoCodec: 'libx264',
    width: W,
    height: H,
    fps: FPS,
    quality: 'high',
    audioBitrateKbps: 128,
  };

  beforeAll(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'narrative-b7-'));
    process.env.NARRATIVE_PROJECTS_ROOT = tmpRoot;
  });

  afterAll(async () => {
    if (prevRoot === undefined) {
      delete process.env.NARRATIVE_PROJECTS_ROOT;
    } else {
      process.env.NARRATIVE_PROJECTS_ROOT = prevRoot;
    }
    if (tmpRoot) {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('1. Shape Layer parity: animated trimPaths + polystar + repeater matches Preview CPU vs real FFmpeg MP4', async () => {
    const project = await createStoredProject(createEmptyProject({ name: 'B7 Shape Parity' }));
    project.settings.width = W;
    project.settings.height = H;
    project.settings.fps = FPS;
    project.settings.backgroundColor = '#0F172A';

    const shapeLayer = {
      shapes: [
        createShapeItem('polystar', {
          name: 'Estrella Animada',
          transform: { ...defaultShapeTransform(), positionX: 0.35, positionY: 0.5 },
          polystar: { points: 5, outerRadius: 0.22, innerRadius: 0.1, isStar: true },
          fill: {
            enabled: true,
            type: 'solid' as const,
            color: '#38BDF8',
            opacity: 1,
            fillRule: 'nonzero' as const,
          },
          stroke: {
            enabled: true,
            color: '#F8FAFC',
            width: 4,
            opacity: 1,
            lineCap: 'round' as const,
            lineJoin: 'round' as const,
            miterLimit: 4,
            dashes: [10, 6],
          },
          modifiers: [
            {
              type: 'trimPaths' as const,
              enabled: true,
              start: 0,
              end: 1,
              offset: 0,
              keyframes: [
                { timeSec: 0, start: 0, end: 0.2, offset: 0, interpolationOut: 'bezier' as const },
                { timeSec: 1.0, start: 0, end: 1.0, offset: 0 },
              ],
            },
            {
              type: 'repeater' as const,
              enabled: true,
              copies: 2,
              offsetX: 0.3,
              offsetY: 0,
              rotationDeg: 25,
              scaleX: 0.9,
              scaleY: 0.9,
              startOpacity: 1,
              endOpacity: 0.85,
            },
          ],
        }),
      ],
      blendMode: 'over' as const,
    };

    const added = addShapeClipToProject(project, {
      name: 'Vector Hero',
      startSec: 0,
      durationSec: 1.0,
      shapeLayer,
    });
    const saved = await saveStoredProject(added.project);
    const projectDir = resolveProjectDir(saved.id);

    const jobsMap = new Map<string, ActiveExportJob>();
    const job = startExportJob(
      saved,
      projectDir,
      { ...baseSettings, filename: 'b7_shape_parity' },
      'exp_b7_shape',
      jobsMap
    );
    await waitForExport(job);
    expect(job.status.state).toBe('completed');

    const outPath = resolveWithin(projectDir, 'exports', 'b7_shape_parity.mp4');
    const bgRgb = parseHexRgb(saved.settings.backgroundColor);

    const testFrames = [0, 12, 22];
    const metricsSummary: string[] = [];
    for (const f of testFrames) {
      const cpuRaw = renderShapeLayerFrame(shapeLayer, f / FPS, W, H);
      const cpuFlat = flattenRasterFrameOverRgb(cpuRaw, bgRgb);
      const ffFrame = await decodeFrameAtIndex(outPath, f, W, H);
      const metrics = computeFrameParityMetrics(cpuFlat, ffFrame);
      const mae = computeMae(cpuFlat, ffFrame);
      metricsSummary.push(`f=${f}: MAE=${mae.toFixed(2)} PSNR=${metrics.psnrDb.toFixed(2)}dB`);
      expect(metrics.psnrDb).toBeGreaterThanOrEqual(28);
    }
    console.log('[B7 SHAPE PARITY]', metricsSummary.join(' | '));

    // Verify zero temp files left behind in cache/vfx/
    const vfxDir = resolveWithin(projectDir, 'cache', 'vfx');
    const leftover = await fs.readdir(vfxDir).catch(() => []);
    expect(leftover).toEqual([]);
  }, 45_000);

  it('2. Graph Editor Bézier parity: cubic Bézier curve on clip X matches Graph evaluator and FFmpeg frames', async () => {
    const project = await createStoredProject(createEmptyProject({ name: 'B7 Bezier Parity' }));
    project.settings.width = W;
    project.settings.height = H;
    project.settings.fps = FPS;
    project.settings.backgroundColor = '#000000';

    const dotShape = {
      shapes: [
        createShapeItem('ellipse', {
          ellipse: { radiusX: 0.08, radiusY: 0.08 },
          transform: { ...defaultShapeTransform(), positionX: 0.5, positionY: 0.5 },
          fill: {
            enabled: true,
            type: 'solid' as const,
            color: '#FFFFFF',
            opacity: 1,
            fillRule: 'nonzero' as const,
          },
          stroke: {
            enabled: false,
            color: '#FFFFFF',
            width: 0,
            opacity: 1,
            lineCap: 'butt' as const,
            lineJoin: 'miter' as const,
            miterLimit: 4,
          },
        }),
      ],
      blendMode: 'over' as const,
    };

    const added = addShapeClipToProject(project, {
      name: 'Bezier Dot',
      startSec: 0,
      durationSec: 1.0,
      shapeLayer: dotShape,
    });
    // Strong ease-in-out Bézier curve from normalized x = -0.6 (-48px) to x = +0.6 (+48px) over 1.0s
    let p = upsertBezierKeyframeInProject(added.project, added.clip.id, {
      property: 'x',
      timeSec: 0,
      value: -0.6,
      interpolationOut: 'bezier',
      tangents: { inX: 0.65, inY: 1, outX: 0.85, outY: 0.0, tangentMode: 'broken' },
    });
    p = upsertBezierKeyframeInProject(p, added.clip.id, {
      property: 'x',
      timeSec: 1.0,
      value: 0.6,
      interpolationIn: 'bezier',
      tangents: { inX: 0.15, inY: 1.0, outX: 0.35, outY: 0, tangentMode: 'broken' },
    });

    const saved = await saveStoredProject(p);
    const projectDir = resolveProjectDir(saved.id);
    const clip = saved.clips.find((c) => c.id === added.clip.id)!;

    const jobsMap = new Map<string, ActiveExportJob>();
    const job = startExportJob(
      saved,
      projectDir,
      { ...baseSettings, filename: 'b7_bezier_parity' },
      'exp_b7_bezier',
      jobsMap
    );
    await waitForExport(job);
    expect(job.status.state).toBe('completed');

    const outPath = resolveWithin(projectDir, 'exports', 'b7_bezier_parity.mp4');
    const errs: string[] = [];
    for (const f of [0, 6, 12, 18, 23]) {
      const t = f / FPS;
      const expectedNormX = evaluateBezierKeyframeTrack(clip.keyframes, t, 0);
      const expectedCentroidX = W / 2 + expectedNormX * (W / 2);
      const ffFrame = await decodeFrameAtIndex(outPath, f, W, H);
      const actualCentroidX = findBrightCentroidX(ffFrame);
      const errPx = Math.abs(actualCentroidX - expectedCentroidX);
      errs.push(`f=${f}: exp=${expectedCentroidX.toFixed(1)}px act=${actualCentroidX.toFixed(1)}px err=${errPx.toFixed(2)}px`);
      expect(errPx).toBeLessThanOrEqual(2.5);
    }
    console.log('[B7 BEZIER PARITY]', errs.join(' | '));
  }, 45_000);

  it('3. Unlocked particles operator parity: clip effect matches deterministic Preview CPU vs real FFmpeg MP4', async () => {
    const project = await createStoredProject(createEmptyProject({ name: 'B7 Particles Parity' }));
    project.settings.width = W;
    project.settings.height = H;
    project.settings.fps = FPS;
    project.settings.backgroundColor = '#0A0F1A';

    const bgRect = {
      shapes: [
        createShapeItem('rect', {
          rect: { width: 1.0, height: 1.0, cornerRadius: 0 },
          fill: {
            enabled: true,
            type: 'solid' as const,
            color: '#111827',
            opacity: 1,
            fillRule: 'nonzero' as const,
          },
          stroke: {
            enabled: false,
            color: '#FFFFFF',
            width: 0,
            opacity: 1,
            lineCap: 'butt' as const,
            lineJoin: 'miter' as const,
            miterLimit: 4,
          },
        }),
      ],
      blendMode: 'over' as const,
    };

    const added = addShapeClipToProject(project, {
      name: 'Particles Base',
      startSec: 0,
      durationSec: 1.0,
      shapeLayer: bgRect,
    });
    const partParams = {
      preset: 'confetti',
      seed: 777,
      density: 55,
      bursts: 10,
      speed: 1.2,
      gravity: 0.35,
      turbulence: 0.4,
      size: 1.4,
      emitterX: 0.5,
      emitterY: 0.5,
    };
    const withFx = addEffectToClip(added.project, added.clip.id, 'particles', partParams);
    expect(withFx.effect).not.toBeNull();

    const saved = await saveStoredProject(withFx.project);
    const projectDir = resolveProjectDir(saved.id);
    const savedClip = saved.clips.find((c) => c.id === added.clip.id)!;

    const jobsMap = new Map<string, ActiveExportJob>();
    const job = startExportJob(
      saved,
      projectDir,
      { ...baseSettings, filename: 'b7_particles_parity' },
      'exp_b7_particles',
      jobsMap
    );
    await waitForExport(job);
    expect(job.status.state).toBe('completed');

    const outPath = resolveWithin(projectDir, 'exports', 'b7_particles_parity.mp4');
    const summary: string[] = [];
    for (const f of [0, 12, 22]) {
      const baseFrame = renderShapeLayerFrame(bgRect, f / FPS, W, H);
      const composed = executeEffectChainRaster(baseFrame, savedClip.effects, {
        frameIndex: f,
        timeSec: f / FPS,
        fps: FPS,
        clipId: savedClip.id,
      });
      const ffFrame = await decodeFrameAtIndex(outPath, f, W, H);
      const metrics = computeFrameParityMetrics(composed, ffFrame);
      const mae = computeMae(composed, ffFrame);
      summary.push(`f=${f}: MAE=${mae.toFixed(2)} PSNR=${metrics.psnrDb.toFixed(2)}dB`);
      expect(metrics.psnrDb).toBeGreaterThanOrEqual(27);
    }
    console.log('[B7 PARTICLES PARITY]', summary.join(' | '));

    const vfxDir = resolveWithin(projectDir, 'cache', 'vfx');
    const leftover = await fs.readdir(vfxDir).catch(() => []);
    expect(leftover).toEqual([]);
  }, 45_000);

  it('4. Scene3D + Particles 4 Golden Frames parity (Preview CPU vs Real FFmpeg MP4 + CFR + .narrative round-trip)', async () => {
    const project = await createStoredProject(createEmptyProject({ name: 'B7 Scene3D Golden Frames' }));
    project.settings.width = W;
    project.settings.height = H;
    project.settings.fps = FPS;
    project.scene3d = {
      ...defaultScene3DState(),
      shaderMode: 'pbr',
      rotationY: 0.2,
      animRotationSpeedRadPerSec: 1.4,
      explodeAmount: 0.35,
      transparentBackground: false,
    };

    // Add a 2.0s shape clip to set timeline duration to 2.0s (48 frames @ 24fps)
    const withDur = addShapeClipToProject(project, {
      name: 'Timeline Span',
      startSec: 0,
      durationSec: 2.0,
      initialKind: 'rect',
    });

    const n3d = createNodeTemplate('scene_3d', 'node_b7_3d');
    const nPart = {
      ...createNodeTemplate('particles', 'node_b7_part'),
      params: {
        preset: 'sparks',
        seed: 2026,
        density: 45,
        bursts: 8,
        speed: 1.1,
        gravity: 0.3,
        turbulence: 0.35,
        size: 1.3,
        emitterX: 0.5,
        emitterY: 0.5,
      },
    };
    const nOut = createNodeTemplate('output', 'node_b7_out');

    const fullProj: NarrativeProject = {
      ...withDur.project,
      nodeGraph: {
        enabled: true,
        nodes: [n3d, nPart, nOut],
        edges: [
          { id: 'e1', fromNodeId: n3d.id, fromPort: 'out', toNodeId: nPart.id, toPort: 'in' },
          { id: 'e2', fromNodeId: nPart.id, fromPort: 'out', toNodeId: nOut.id, toPort: 'in' },
        ],
      },
    };

    // Save and reload .narrative 1.1.0 round-trip
    await saveStoredProject(fullProj);
    const reloaded = await loadStoredProject(fullProj.id);
    expect(reloaded.scene3d?.animRotationSpeedRadPerSec).toBe(1.4);
    expect(reloaded.nodeGraph?.enabled).toBe(true);

    const projectDir = resolveProjectDir(reloaded.id);
    const jobsMap = new Map<string, ActiveExportJob>();
    const job = startExportJob(
      reloaded,
      projectDir,
      { ...baseSettings, filename: 'b7_scene3d_golden' },
      'exp_b7_golden',
      jobsMap
    );
    await waitForExport(job);
    expect(job.status.state).toBe('completed');

    const outPath = resolveWithin(projectDir, 'exports', 'b7_scene3d_golden.mp4');
    const probe = await probeMediaFile(outPath);
    expect(probe.hasVideo).toBe(true);
    expect(probe.width).toBe(W);
    expect(probe.height).toBe(H);
    expect(probe.fps).toBeDefined();
    expect(Math.round(probe.fps ?? 0)).toBe(FPS);

    // 4 Golden Frames: start (0), mid-transition (16), peak motion/particles (30), end (44)
    const goldenIndices = [0, 16, 30, 44];
    const engine = new RasterCompositorEngine(16);
    const goldenReport: string[] = [];

    for (const f of goldenIndices) {
      const cpuRes = engine.executeGraph({
        graph: reloaded.nodeGraph!,
        cacheNamespace: 'b7_golden',
        width: W,
        height: H,
        evalTimeSec: f / FPS,
        fps: FPS,
        scene3d: reloaded.scene3d,
        timelineSignature: `f_${f}`,
        renderTimelineFrame: () =>
          renderScene3DFrame(reloaded.scene3d!, f, {
            width: W,
            height: H,
            fps: FPS,
            pixelFormat: 'RGBA8',
            colorSpace: 'rec709',
            alphaMode: 'straight',
          }),
      });
      expect(cpuRes.outputFrame).not.toBeNull();
      const ffFrame = await decodeFrameAtIndex(outPath, f, W, H);
      const metrics = computeFrameParityMetrics(cpuRes.outputFrame!, ffFrame);
      const mae = computeMae(cpuRes.outputFrame!, ffFrame);
      goldenReport.push(`f=${f}: MAE=${mae.toFixed(2)} PSNR=${metrics.psnrDb.toFixed(2)}dB`);
      expect(metrics.psnrDb).toBeGreaterThanOrEqual(29);
    }
    engine.dispose();
    console.log('[B7 4 GOLDEN FRAMES SCENE3D+PARTICLES]', goldenReport.join(' | '));

    // Verify zero temp files left behind in cache/vfx/
    const vfxDir = resolveWithin(projectDir, 'cache', 'vfx');
    const leftover = await fs.readdir(vfxDir).catch(() => []);
    expect(leftover).toEqual([]);
  }, 60_000);
});

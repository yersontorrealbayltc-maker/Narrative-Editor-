import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileCompositorGraph } from '../../src/core/compositor/nodeGraph';
import {
  addAdjustmentClipToProject,
  addClipFromAssetToProject,
  addEffectToClip,
  addTrackToProject,
  applyAdjustmentLayerToClips,
  applySavedAdjustmentPresetToClip,
  convertAdjustmentClipToNodeGraph,
  createEmptyProject,
  defaultColorCorrection,
  deleteAdjustmentPresetFromProject,
  removeAdjustmentMaskKeyframeInProject,
  saveAdjustmentPresetInProject,
  setAdjustmentGroupEnabledInProject,
  setAdjustmentLayerGroupInProject,
  updateClipInProject,
  upsertAdjustmentMaskKeyframeInProject,
} from '../../src/core/editing/commands';
import {
  applyEvaluatedMaskToRasterFrame,
  defaultBezierMaskPoints,
  evaluateLayerMaskAtTime,
  rasterizeLayerMaskAlpha,
} from '../../src/core/editing/maskEngine';
import {
  applyColorGradeRaster,
  blendRgbaFrames,
  createRasterFrame,
  type RasterFrame,
} from '../../src/core/operators';
import type {
  BlendMode2D,
  ExportSettings,
  MediaAsset,
  NarrativeProject,
} from '../../src/core/types';
import { validateNarrativeProject } from '../../src/core/validation';
import {
  startExportJob,
  type ActiveExportJob,
} from '../../src/server/media/ffmpeg/exportJobs';
import {
  ensureProjectDirectoryTree,
  loadStoredProject,
  saveStoredProject,
} from '../../src/server/storage/projectStorage';

const execFileAsync = promisify(execFile);

const TEST_W = 160;
const TEST_H = 120;
const TEST_FPS = 12;

async function extractRgbaFrameAt(
  videoPath: string,
  timeSec: number,
  width = TEST_W,
  height = TEST_H
): Promise<RasterFrame> {
  const { stdout } = await execFileAsync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-ss',
      timeSec.toFixed(3),
      '-i',
      videoPath,
      '-frames:v',
      '1',
      '-vf',
      `scale=${width}:${height}:flags=neighbor`,
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      'pipe:1',
    ],
    { encoding: 'buffer', maxBuffer: width * height * 4 * 4 }
  );
  const frame = createRasterFrame(width, height);
  frame.data.set(new Uint8Array(stdout.buffer, stdout.byteOffset, Math.min(stdout.length, frame.data.length)));
  return frame;
}

function sampleAvgRgb(
  frame: RasterFrame,
  cx: number,
  cy: number,
  radius = 4
): [number, number, number] {
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let cnt = 0;
  const x0 = Math.max(0, Math.round(cx) - radius);
  const x1 = Math.min(frame.width - 1, Math.round(cx) + radius);
  const y0 = Math.max(0, Math.round(cy) - radius);
  const y1 = Math.min(frame.height - 1, Math.round(cy) + radius);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const idx = (y * frame.width + x) * 4;
      sr += frame.data[idx];
      sg += frame.data[idx + 1];
      sb += frame.data[idx + 2];
      cnt++;
    }
  }
  return [sr / cnt, sg / cnt, sb / cnt];
}

function rgbDistance(a: [number, number, number], b: [number, number, number]): number {
  return Math.sqrt(
    Math.pow(a[0] - b[0], 2) + Math.pow(a[1] - b[1], 2) + Math.pow(a[2] - b[2], 2)
  );
}

function computePsnrRgb(a: RasterFrame, b: RasterFrame): number {
  const len = Math.min(a.data.length, b.data.length);
  let sse = 0;
  let channels = 0;
  for (let i = 0; i < len; i += 4) {
    const dr = a.data[i] - b.data[i];
    const dg = a.data[i + 1] - b.data[i + 1];
    const db = a.data[i + 2] - b.data[i + 2];
    sse += dr * dr + dg * dg + db * db;
    channels += 3;
  }
  const mse = sse / Math.max(1, channels);
  if (mse < 1e-6) return 99;
  return 10 * Math.log10((255 * 255) / mse);
}

async function runProjectExport(
  project: NarrativeProject,
  projectDir: string,
  projectsRoot: string,
  filename: string
): Promise<string> {
  const jobsMap = new Map<string, ActiveExportJob>();
  const settings: ExportSettings = {
    filename,
    container: 'mp4',
    videoCodec: 'libx264',
    width: TEST_W,
    height: TEST_H,
    fps: TEST_FPS,
    quality: 'high',
    audioBitrateKbps: 128,
  };
  const job = startExportJob(
    project,
    projectDir,
    settings,
    `job_${filename}_${Date.now()}`,
    jobsMap,
    { projectsRoot }
  );
  const finalStatus = await job.completionPromise!;
  if (finalStatus.state !== 'completed') {
    throw new Error(
      `Exportación fallida (${filename}): ${finalStatus.error ?? 'sin detalle'} | logs: ${finalStatus.logs.join(' / ')}`
    );
  }
  return path.join(projectDir, 'exports', finalStatus.outputFilename!);
}

describe('Fase B1 — Capas de ajuste completas (intervalos, pistas, máscaras Bézier/keyframes, 10 modos de fusión, presets, grupos y paridad FFmpeg)', () => {
  let tmpRoot = '';
  let projectDir = '';
  const projectId = 'b1_adj_test';
  let solidGreenAsset: MediaAsset;
  let solidBlueAsset: MediaAsset;
  let quadColorAsset: MediaAsset;

  beforeAll(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'narrative-b1-'));
    projectDir = path.join(tmpRoot, projectId);
    await ensureProjectDirectoryTree(projectDir);
    const mediaDir = path.join(projectDir, 'media');

    // Generate 3s solid green video
    const greenPath = path.join(mediaDir, 'green_3s.mp4');
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=0x289040:s=${TEST_W}x${TEST_H}:r=${TEST_FPS}:d=3`,
      '-c:v',
      'libx264',
      '-crf',
      '10',
      '-pix_fmt',
      'yuv420p',
      greenPath,
    ]);

    // Generate 2s solid blue video
    const bluePath = path.join(mediaDir, 'blue_2s.mp4');
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=0x2048B8:s=${TEST_W}x${TEST_H}:r=${TEST_FPS}:d=2`,
      '-c:v',
      'libx264',
      '-crf',
      '10',
      '-pix_fmt',
      'yuv420p',
      bluePath,
    ]);

    // Generate 2s 4-quadrant rich color test video for blend-mode parity
    const quadPath = path.join(mediaDir, 'quad_2s.mp4');
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=0xB84838:s=${TEST_W / 2}x${TEST_H / 2}:r=${TEST_FPS}:d=2`,
      '-f',
      'lavfi',
      '-i',
      `color=c=0x389858:s=${TEST_W / 2}x${TEST_H / 2}:r=${TEST_FPS}:d=2`,
      '-f',
      'lavfi',
      '-i',
      `color=c=0x3868B8:s=${TEST_W / 2}x${TEST_H / 2}:r=${TEST_FPS}:d=2`,
      '-f',
      'lavfi',
      '-i',
      `color=c=0xC8A040:s=${TEST_W / 2}x${TEST_H / 2}:r=${TEST_FPS}:d=2`,
      '-filter_complex',
      '[0:v][1:v]hstack=inputs=2[top];[2:v][3:v]hstack=inputs=2[bot];[top][bot]vstack=inputs=2[v]',
      '-map',
      '[v]',
      '-c:v',
      'libx264',
      '-crf',
      '10',
      '-pix_fmt',
      'yuv420p',
      quadPath,
    ]);

    const now = new Date().toISOString();
    const statGreen = await fs.stat(greenPath);
    const statBlue = await fs.stat(bluePath);
    const statQuad = await fs.stat(quadPath);

    solidGreenAsset = {
      id: 'media_green',
      name: 'green_3s.mp4',
      originalName: 'green_3s.mp4',
      kind: 'video',
      relativePath: 'media/green_3s.mp4',
      sizeBytes: statGreen.size,
      mimeType: 'video/mp4',
      durationSec: 3,
      width: TEST_W,
      height: TEST_H,
      fps: TEST_FPS,
      hasVideo: true,
      hasAudio: false,
      createdAt: now,
    };
    solidBlueAsset = {
      id: 'media_blue',
      name: 'blue_2s.mp4',
      originalName: 'blue_2s.mp4',
      kind: 'video',
      relativePath: 'media/blue_2s.mp4',
      sizeBytes: statBlue.size,
      mimeType: 'video/mp4',
      durationSec: 2,
      width: TEST_W,
      height: TEST_H,
      fps: TEST_FPS,
      hasVideo: true,
      hasAudio: false,
      createdAt: now,
    };
    quadColorAsset = {
      id: 'media_quad',
      name: 'quad_2s.mp4',
      originalName: 'quad_2s.mp4',
      kind: 'video',
      relativePath: 'media/quad_2s.mp4',
      sizeBytes: statQuad.size,
      mimeType: 'video/mp4',
      durationSec: 2,
      width: TEST_W,
      height: TEST_H,
      fps: TEST_FPS,
      hasVideo: true,
      hasAudio: false,
      createdAt: now,
    };
  }, 30000);

  afterAll(async () => {
    if (tmpRoot) {
      await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  function makeBaseProject(assets: MediaAsset[]): NarrativeProject {
    const p = createEmptyProject({ name: 'B1 Test Project', width: TEST_W, height: TEST_H, fps: TEST_FPS });
    return {
      ...p,
      id: projectId,
      workMode: 'pro',
      media: assets,
    };
  }

  it('respeta exactamente el intervalo temporal de la capa de ajuste (antes, durante y después) en FFmpeg real', async () => {
    let proj = makeBaseProject([solidGreenAsset]);
    const vTrack = proj.tracks.find((t) => t.type === 'video')!;
    proj = addClipFromAssetToProject(proj, vTrack.id, solidGreenAsset, 0).project;

    const { project: pWithAdjTrack, track: adjTrack } = addTrackToProject(proj, 'adjustment', 'Ajustes');
    proj = pWithAdjTrack;
    const { project: pWithAdj, clip: adjClip } = addAdjustmentClipToProject(
      proj,
      adjTrack.id,
      1.0,
      1.0
    );
    proj = updateClipInProject(pWithAdj, adjClip.id, {
      colorCorrection: {
        ...defaultColorCorrection(),
        brightness: 0.35,
        temperature: 0.75,
      },
    });

    const outPath = await runProjectExport(proj, projectDir, tmpRoot, 'b1_interval');
    const frameBefore = await extractRgbaFrameAt(outPath, 0.4);
    const frameDuring = await extractRgbaFrameAt(outPath, 1.5);
    const frameAfter = await extractRgbaFrameAt(outPath, 2.6);

    const rgbBefore = sampleAvgRgb(frameBefore, TEST_W / 2, TEST_H / 2);
    const rgbDuring = sampleAvgRgb(frameDuring, TEST_W / 2, TEST_H / 2);
    const rgbAfter = sampleAvgRgb(frameAfter, TEST_W / 2, TEST_H / 2);

    // Before and after intervals must remain identical to untouched original
    expect(rgbDistance(rgbBefore, rgbAfter)).toBeLessThan(4);
    // Inside [1.0, 2.0] must exhibit a dramatic brightness + warm shift
    expect(rgbDistance(rgbDuring, rgbBefore)).toBeGreaterThan(60);
    expect(rgbDuring[0]).toBeGreaterThan(rgbBefore[0] + 60);
  }, 30000);

  it('aplica correctamente los modos de alcance all_below, selected y exclude en exportación FFmpeg real', async () => {
    // Track 1 (order 1): full green base (0..2s)
    // Track 2 (order 2): blue clip scaled & placed on the RIGHT half (x = +0.5, scale = 0.5) so both tracks are visible simultaneously
    const buildTwoTrackProject = (
      influenceMode: 'all_below' | 'selected' | 'exclude',
      useTrack1AsTarget: boolean
    ) => {
      let proj = makeBaseProject([solidGreenAsset, solidBlueAsset]);
      const t1 = proj.tracks.find((t) => t.type === 'video')!;
      const { project: p2, track: t2 } = addTrackToProject(proj, 'video', 'Video 2');
      proj = p2;

      const c1 = addClipFromAssetToProject(proj, t1.id, solidGreenAsset, 0);
      proj = updateClipInProject(c1.project, c1.clip.id, { durationSec: 2, sourceOutSec: 2 });

      const c2 = addClipFromAssetToProject(proj, t2.id, solidBlueAsset, 0);
      proj = updateClipInProject(c2.project, c2.clip.id, {
        transform: { x: 0.5, y: 0, scale: 0.5, rotationDeg: 0, opacity: 1 },
      });

      const { project: p3, track: adjTrack } = addTrackToProject(proj, 'adjustment', 'Ajuste Alcance');
      proj = p3;
      const { project: p4, clip: adjClip } = addAdjustmentClipToProject(proj, adjTrack.id, 0, 2);
      proj = updateClipInProject(p4, adjClip.id, {
        colorCorrection: { ...defaultColorCorrection(), brightness: 0.35, temperature: 0.8 },
        adjustment: {
          ...adjClip.adjustment!,
          influenceMode,
          targetTrackIds: useTrack1AsTarget ? [t1.id] : [],
        },
      });
      return proj;
    };

    // Baseline without adjustment enabled
    let baseProj = buildTwoTrackProject('all_below', false);
    const baseAdj = baseProj.clips.find((c) => c.kind === 'adjustment')!;
    baseProj = updateClipInProject(baseProj, baseAdj.id, {
      adjustment: { ...baseAdj.adjustment!, enabled: false },
    });
    const baseOut = await runProjectExport(baseProj, projectDir, tmpRoot, 'b1_scope_base');
    const baseFrame = await extractRgbaFrameAt(baseOut, 1.0);
    const baseLeft = sampleAvgRgb(baseFrame, TEST_W * 0.2, TEST_H * 0.5);
    const baseRight = sampleAvgRgb(baseFrame, TEST_W * 0.75, TEST_H * 0.5);

    // all_below -> both left (Track 1) and right (Track 2) change
    const allOut = await runProjectExport(
      buildTwoTrackProject('all_below', false),
      projectDir,
      tmpRoot,
      'b1_scope_all'
    );
    const allFrame = await extractRgbaFrameAt(allOut, 1.0);
    expect(rgbDistance(sampleAvgRgb(allFrame, TEST_W * 0.2, TEST_H * 0.5), baseLeft)).toBeGreaterThan(50);
    expect(rgbDistance(sampleAvgRgb(allFrame, TEST_W * 0.75, TEST_H * 0.5), baseRight)).toBeGreaterThan(50);

    // selected [Track 1] -> ONLY left (Track 1) changes, right (Track 2) stays untouched
    const selOut = await runProjectExport(
      buildTwoTrackProject('selected', true),
      projectDir,
      tmpRoot,
      'b1_scope_selected'
    );
    const selFrame = await extractRgbaFrameAt(selOut, 1.0);
    expect(rgbDistance(sampleAvgRgb(selFrame, TEST_W * 0.2, TEST_H * 0.5), baseLeft)).toBeGreaterThan(50);
    expect(rgbDistance(sampleAvgRgb(selFrame, TEST_W * 0.75, TEST_H * 0.5), baseRight)).toBeLessThan(6);

    // exclude [Track 1] -> left (Track 1) stays untouched, ONLY right (Track 2) changes
    const excOut = await runProjectExport(
      buildTwoTrackProject('exclude', true),
      projectDir,
      tmpRoot,
      'b1_scope_exclude'
    );
    const excFrame = await extractRgbaFrameAt(excOut, 1.0);
    expect(rgbDistance(sampleAvgRgb(excFrame, TEST_W * 0.2, TEST_H * 0.5), baseLeft)).toBeLessThan(6);
    expect(rgbDistance(sampleAvgRgb(excFrame, TEST_W * 0.75, TEST_H * 0.5), baseRight)).toBeGreaterThan(50);
  }, 45000);

  it('verifica paridad CPU/Preview ↔ FFmpeg (PSNR >= 28 dB) en los 6 nuevos modos de fusión', async () => {
    const newModes: BlendMode2D[] = [
      'overlay',
      'soft_light',
      'hard_light',
      'difference',
      'color',
      'luminosity',
    ];

    const gradeParams = {
      brightness: 0,
      contrast: 1,
      saturation: 1,
      temperature: 0.65,
      exposure: 0,
      lift: 0.1,
      gamma: 0.9,
      gain: 1.25,
    };

    const baseFrame = await extractRgbaFrameAt(
      path.join(projectDir, quadColorAsset.relativePath),
      0.5
    );
    const gradedCpu = createRasterFrame(TEST_W, TEST_H);
    applyColorGradeRaster(baseFrame, gradedCpu, gradeParams);

    for (const mode of newModes) {
      let proj = makeBaseProject([quadColorAsset]);
      const vTrack = proj.tracks.find((t) => t.type === 'video')!;
      proj = addClipFromAssetToProject(proj, vTrack.id, quadColorAsset, 0).project;
      const { project: p2, track: adjTrack } = addTrackToProject(proj, 'adjustment', `Adj ${mode}`);
      const { project: p3, clip: adjClip } = addAdjustmentClipToProject(p2, adjTrack.id, 0, 2);
      proj = updateClipInProject(p3, adjClip.id, {
        transform: { ...adjClip.transform, opacity: 0.8 },
        colorCorrection: { ...defaultColorCorrection(), ...gradeParams },
        adjustment: {
          ...adjClip.adjustment!,
          blendMode: mode,
          influenceMode: 'all_below',
        },
      });

      const outPath = await runProjectExport(proj, projectDir, tmpRoot, `b1_blend_${mode}`);
      const exportedFrame = await extractRgbaFrameAt(outPath, 0.8);

      const expectedCpu = createRasterFrame(TEST_W, TEST_H);
      blendRgbaFrames(baseFrame, gradedCpu, expectedCpu, mode, 0.8);

      const psnr = computePsnrRgb(expectedCpu, exportedFrame);
      expect(psnr, `PSNR insuficiente para modo de fusión "${mode}": ${psnr.toFixed(2)} dB`).toBeGreaterThan(28);
    }
  }, 60000);

  it('exporta máscaras Bézier libres, máscaras con keyframes y opacidad con paridad CPU ↔ FFmpeg y limpia archivos temporales', async () => {
    const baseFrame = await extractRgbaFrameAt(
      path.join(projectDir, solidGreenAsset.relativePath),
      0.5
    );
    const gradeParams = {
      brightness: 0.35,
      contrast: 1.0,
      saturation: 1.0,
      temperature: 0.75,
      exposure: 0,
      lift: 0,
      gamma: 1,
      gain: 1,
    };

    // 1) Static Freehand Bézier diamond mask + opacity 0.75
    let bezProj = makeBaseProject([solidGreenAsset]);
    const vTrack = bezProj.tracks.find((t) => t.type === 'video')!;
    const vAdded = addClipFromAssetToProject(bezProj, vTrack.id, solidGreenAsset, 0);
    bezProj = updateClipInProject(vAdded.project, vAdded.clip.id, { durationSec: 2, sourceOutSec: 2 });
    const { project: p2, track: adjTrack } = addTrackToProject(bezProj, 'adjustment', 'Ajuste Bézier');
    const { project: p3, clip: adjClip } = addAdjustmentClipToProject(p2, adjTrack.id, 0, 2);
    const bezierPoints = defaultBezierMaskPoints();
    bezProj = updateClipInProject(p3, adjClip.id, {
      transform: { ...adjClip.transform, opacity: 0.75 },
      colorCorrection: { ...defaultColorCorrection(), ...gradeParams },
      adjustment: {
        ...adjClip.adjustment!,
        mask: {
          enabled: true,
          shape: 'bezier',
          x: 0.5,
          y: 0.5,
          width: 0.6,
          height: 0.6,
          feather: 0.02,
          invert: false,
          points: bezierPoints,
        },
      },
    });

    const bezOut = await runProjectExport(bezProj, projectDir, tmpRoot, 'b1_bezier_mask');
    const bezExported = await extractRgbaFrameAt(bezOut, 1.0);

    // Center inside Bézier contour must be altered; corner (6,6) outside contour must stay untouched
    const baseCenter = sampleAvgRgb(baseFrame, TEST_W / 2, TEST_H / 2);
    const baseCorner = sampleAvgRgb(baseFrame, 8, 8);
    expect(rgbDistance(sampleAvgRgb(bezExported, TEST_W / 2, TEST_H / 2), baseCenter)).toBeGreaterThan(45);
    expect(rgbDistance(sampleAvgRgb(bezExported, 8, 8), baseCorner)).toBeLessThan(5);

    // Full-frame PSNR parity vs CPU maskEngine + blendRgbaFrames
    const gradedCpu = createRasterFrame(TEST_W, TEST_H);
    applyColorGradeRaster(baseFrame, gradedCpu, gradeParams);
    const maskedCpu = createRasterFrame(TEST_W, TEST_H);
    applyEvaluatedMaskToRasterFrame(
      gradedCpu,
      maskedCpu,
      evaluateLayerMaskAtTime(bezProj.clips.find((c) => c.id === adjClip.id)!.adjustment!.mask!, 1.0)
    );
    const expectedBezCpu = createRasterFrame(TEST_W, TEST_H);
    blendRgbaFrames(baseFrame, maskedCpu, expectedBezCpu, 'over', 0.75);
    expect(computePsnrRgb(expectedBezCpu, bezExported)).toBeGreaterThan(28);

    // 2) Animated keyframed mask moving from left (x=0.25) at t=0s to right (x=0.75) at t=2s
    let animProj = makeBaseProject([solidGreenAsset]);
    const avTrack = animProj.tracks.find((t) => t.type === 'video')!;
    const avAdded = addClipFromAssetToProject(animProj, avTrack.id, solidGreenAsset, 0);
    animProj = updateClipInProject(avAdded.project, avAdded.clip.id, { durationSec: 2, sourceOutSec: 2 });
    const { project: ap2, track: aAdjTrack } = addTrackToProject(animProj, 'adjustment', 'Ajuste Anim');
    const { project: ap3, clip: aAdjClip } = addAdjustmentClipToProject(ap2, aAdjTrack.id, 0, 2);
    animProj = updateClipInProject(ap3, aAdjClip.id, {
      colorCorrection: { ...defaultColorCorrection(), ...gradeParams },
      adjustment: {
        ...aAdjClip.adjustment!,
        mask: {
          enabled: true,
          shape: 'rectangle',
          x: 0.25,
          y: 0.5,
          width: 0.34,
          height: 0.8,
          feather: 0.01,
          invert: false,
        },
      },
    });
    animProj = upsertAdjustmentMaskKeyframeInProject(animProj, aAdjClip.id, 0, 'linear');
    animProj = updateClipInProject(animProj, aAdjClip.id, {
      adjustment: {
        ...animProj.clips.find((c) => c.id === aAdjClip.id)!.adjustment!,
        mask: {
          ...animProj.clips.find((c) => c.id === aAdjClip.id)!.adjustment!.mask!,
          x: 0.75,
        },
      },
    });
    animProj = upsertAdjustmentMaskKeyframeInProject(animProj, aAdjClip.id, 2.0, 'linear');

    const animOut = await runProjectExport(animProj, projectDir, tmpRoot, 'b1_keyframed_mask');
    const fStart = await extractRgbaFrameAt(animOut, 0.15);
    const fEnd = await extractRgbaFrameAt(animOut, 1.85);

    // At t=0.15s: left is affected, right is untouched
    expect(rgbDistance(sampleAvgRgb(fStart, TEST_W * 0.25, TEST_H * 0.5), baseCenter)).toBeGreaterThan(55);
    expect(rgbDistance(sampleAvgRgb(fStart, TEST_W * 0.78, TEST_H * 0.5), baseCenter)).toBeLessThan(6);
    // At t=1.85s: left is untouched, right is affected
    expect(rgbDistance(sampleAvgRgb(fEnd, TEST_W * 0.22, TEST_H * 0.5), baseCenter)).toBeLessThan(6);
    expect(rgbDistance(sampleAvgRgb(fEnd, TEST_W * 0.75, TEST_H * 0.5), baseCenter)).toBeGreaterThan(55);

    // Confirm temporary mask files under cache/masks/ were cleaned up automatically
    const maskCacheDir = path.join(projectDir, 'cache', 'masks');
    const remainingFiles = await fs.readdir(maskCacheDir).catch(() => []);
    expect(remainingFiles).toEqual([]);
  }, 45000);

  it('soporta cadena de efectos propia convertible a nodos, presets guardables, agrupación, aplicación multi-clip sin alterar originales y round-trip .narrative', async () => {
    let proj = makeBaseProject([solidGreenAsset, solidBlueAsset]);
    const t1 = proj.tracks.find((t) => t.type === 'video')!;
    const { project: p2, track: t2 } = addTrackToProject(proj, 'video', 'Video 2');
    proj = p2;

    const c1 = addClipFromAssetToProject(proj, t1.id, solidGreenAsset, 0);
    proj = updateClipInProject(c1.project, c1.clip.id, { durationSec: 1.5, sourceOutSec: 1.5 });
    const c2 = addClipFromAssetToProject(proj, t2.id, solidBlueAsset, 1.0);
    proj = updateClipInProject(c2.project, c2.clip.id, { durationSec: 1.5, sourceOutSec: 1.5 });

    const origC1Snapshot = structuredClone(proj.clips.find((c) => c.id === c1.clip.id)!);
    const origC2Snapshot = structuredClone(proj.clips.find((c) => c.id === c2.clip.id)!);

    // 1) Apply adjustment layer across multiple clips without modifying originals
    const multiRes = applyAdjustmentLayerToClips(proj, [c1.clip.id, c2.clip.id], {
      presetId: 'cinematic_warm',
    });
    proj = multiRes.project;
    const adj1 = multiRes.clip;

    expect(adj1.startSec).toBe(0);
    expect(adj1.durationSec).toBe(2.5);
    expect(adj1.adjustment?.influenceMode).toBe('selected');
    expect(adj1.adjustment?.targetTrackIds.sort()).toEqual([t1.id, t2.id].sort());
    // Original clips are 100% untouched
    expect(proj.clips.find((c) => c.id === c1.clip.id)).toEqual(origC1Snapshot);
    expect(proj.clips.find((c) => c.id === c2.clip.id)).toEqual(origC2Snapshot);

    // 2) Add own effects chain (vignette + halftone) + Bézier mask + keyframe + luminosity blend mode
    const fx1 = addEffectToClip(proj, adj1.id, 'vignette', { intensity: 0.65 });
    proj = fx1.project;
    const fx2 = addEffectToClip(proj, adj1.id, 'halftone', { intensity: 0.4, dotSize: 8 });
    proj = fx2.project;
    proj = updateClipInProject(proj, adj1.id, {
      transform: { ...adj1.transform, opacity: 0.85 },
      adjustment: {
        ...proj.clips.find((c) => c.id === adj1.id)!.adjustment!,
        blendMode: 'luminosity',
        mask: {
          enabled: true,
          shape: 'bezier',
          x: 0.5,
          y: 0.5,
          width: 0.6,
          height: 0.6,
          feather: 0.05,
          invert: false,
          points: defaultBezierMaskPoints(),
        },
      },
    });
    proj = upsertAdjustmentMaskKeyframeInProject(proj, adj1.id, 0.25, 'ease-in-out');
    const adjAfterKf = proj.clips.find((c) => c.id === adj1.id)!;
    expect(adjAfterKf.adjustment?.mask?.keyframes?.length).toBe(1);

    // Convert adjustment layer (color + mask + effects[]) into valid executable NodeGraph
    const convertedGraph = convertAdjustmentClipToNodeGraph(adjAfterKf);
    const compiled = compileCompositorGraph(convertedGraph);
    expect(compiled.hasErrors).toBe(false);
    expect(convertedGraph.nodes.some((n) => n.kind === 'vignette')).toBe(true);
    expect(convertedGraph.nodes.some((n) => n.kind === 'halftone')).toBe(true);
    expect(convertedGraph.nodes.some((n) => n.kind === 'mask')).toBe(true);

    // 3) Save custom preset, apply it to a second adjustment layer, and group both layers
    const savedRes = saveAdjustmentPresetInProject(proj, adj1.id, 'Look B1 Maestro', 'Preset completo');
    proj = savedRes.project;
    expect(proj.customAdjustmentPresets?.length).toBe(1);

    const { project: pWithSecond, clip: adj2 } = addAdjustmentClipToProject(
      proj,
      multiRes.track.id,
      3.0,
      1.0
    );
    proj = applySavedAdjustmentPresetToClip(pWithSecond, adj2.id, savedRes.preset.id);
    const adj2Applied = proj.clips.find((c) => c.id === adj2.id)!;
    expect(adj2Applied.adjustment?.blendMode).toBe('luminosity');
    expect(adj2Applied.transform.opacity).toBe(0.85);
    expect(adj2Applied.effects.length).toBe(2);
    expect(adj2Applied.adjustment?.mask?.shape).toBe('bezier');

    // Group both adjustment layers and toggle batch enabled/disabled
    const grpRes = setAdjustmentLayerGroupInProject(proj, [adj1.id, adj2.id], 'Escena Principal');
    proj = grpRes.project;
    expect(grpRes.groupId).toBeTruthy();

    proj = setAdjustmentGroupEnabledInProject(proj, grpRes.groupId!, false);
    expect(proj.clips.find((c) => c.id === adj1.id)?.adjustment?.enabled).toBe(false);
    expect(proj.clips.find((c) => c.id === adj2.id)?.adjustment?.enabled).toBe(false);

    proj = setAdjustmentGroupEnabledInProject(proj, grpRes.groupId!, true);
    expect(proj.clips.find((c) => c.id === adj1.id)?.adjustment?.enabled).toBe(true);
    expect(proj.clips.find((c) => c.id === adj2.id)?.adjustment?.enabled).toBe(true);

    // 4) Real .narrative disk save + reload + strict schema validation round-trip
    await saveStoredProject(proj, tmpRoot);
    const reloaded = await loadStoredProject(proj.id, { rootDir: tmpRoot });
    const revalidated = validateNarrativeProject(reloaded);
    expect(revalidated.ok).toBe(true);
    if (!revalidated.ok) return;

    expect(revalidated.project.customAdjustmentPresets?.length).toBe(1);
    expect(revalidated.project.customAdjustmentPresets?.[0].name).toBe('Look B1 Maestro');
    const reloadedAdj1 = revalidated.project.clips.find((c) => c.id === adj1.id)!;
    expect(reloadedAdj1.adjustment?.blendMode).toBe('luminosity');
    expect(reloadedAdj1.adjustment?.groupName).toBe('Escena Principal');
    expect(reloadedAdj1.adjustment?.mask?.shape).toBe('bezier');
    expect(reloadedAdj1.adjustment?.mask?.points?.length).toBe(4);
    expect(reloadedAdj1.adjustment?.mask?.keyframes?.length).toBe(1);
    expect(reloadedAdj1.effects.length).toBe(2);

    // Remove mask keyframe & delete preset commands work cleanly
    const kfId = reloadedAdj1.adjustment!.mask!.keyframes![0].id;
    const afterKfDel = removeAdjustmentMaskKeyframeInProject(revalidated.project, adj1.id, kfId);
    expect(afterKfDel.clips.find((c) => c.id === adj1.id)?.adjustment?.mask?.keyframes).toBeUndefined();

    const afterPresetDel = deleteAdjustmentPresetFromProject(afterKfDel, savedRes.preset.id);
    expect(afterPresetDel.customAdjustmentPresets?.length).toBe(0);

    // Verify mask rasterizer produces non-empty alpha for Bézier
    const alpha = rasterizeLayerMaskAlpha(
      evaluateLayerMaskAtTime(reloadedAdj1.adjustment!.mask!, 0),
      64,
      64
    );
    expect(alpha[32 * 64 + 32]).toBeGreaterThan(200);
    expect(alpha[0]).toBeLessThan(10);
  });
});

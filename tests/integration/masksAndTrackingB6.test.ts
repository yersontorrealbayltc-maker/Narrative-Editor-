import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../server';
import { applyProColorGradingToRasterFrame } from '../../src/core/color/proColorGrading';
import {
  addAdjustmentClipToProject,
  addClipFromAssetToProject,
  addTrackToProject,
  createEmptyProject,
  defaultColorCorrection,
  defaultLayerMask,
  defaultProColorGrading,
  defaultTrackParentingLink,
  updateClipInProject,
  upsertMotionTrackInProject,
} from '../../src/core/editing/commands';
import {
  evaluateAndCoupleLayerMask,
  rasterizeLayerMaskAlpha,
} from '../../src/core/editing/maskEngine';
import {
  computeFrameParityMetrics,
  createRasterFrame,
  type FrameParityMetrics,
  type RasterFrame,
} from '../../src/core/operators';
import {
  estimateHomographyDLT,
  resolveTrackedPowerWindow,
} from '../../src/core/tracking';
import type {
  ExportSettings,
  MediaAsset,
  MotionTrack,
  NarrativeProject,
  PlanarQuad,
} from '../../src/core/types';
import { validateNarrativeProject } from '../../src/core/validation';
import { buildFfmpegArgsForProject, probeMediaFile } from '../../src/server/media/ffmpegEngine';
import { resolveProjectDir, resolveWithin } from '../../src/server/security/paths';
import {
  createStoredProject,
  loadStoredProject,
  saveStoredProject,
} from '../../src/server/storage/projectStorage';

const execFileAsync = promisify(execFile);

const W = 160;
const H = 120;
const FPS = 12;

/**
 * Generates a real MP4 video with a high-contrast textured target smoothly translating
 * from (44, 40) to (116, 76) over 1.5 seconds (18 frames at 12 fps).
 */
async function generateMovingTargetVideoMp4(mp4Path: string): Promise<{
  frames: number;
  startCenter: { x: number; y: number };
  endCenter: { x: number; y: number };
}> {
  const frameCount = 18;
  const startCenter = { x: 44, y: 40 };
  const endCenter = { x: 116, y: 76 };
  const rawPath = `${mp4Path}.rgba`;
  const allBytes = Buffer.alloc(W * H * 4 * frameCount);

  for (let f = 0; f < frameCount; f++) {
    const u = f / (frameCount - 1);
    const cx = startCenter.x + (endCenter.x - startCenter.x) * u;
    const cy = startCenter.y + (endCenter.y - startCenter.y) * u;
    const frameOffset = f * W * H * 4;

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        let r = 28;
        let g = 34;
        let b = 46;

        const lx = x - cx;
        const ly = y - cy;
        if (Math.abs(lx) <= 22 && Math.abs(ly) <= 20) {
          const c1 = Math.sin(lx * 0.55) * Math.cos(ly * 0.5);
          const c2 = Math.sin((lx + ly) * 0.38) * Math.cos((lx - ly) * 0.42);
          const ring = Math.cos(Math.hypot(lx * 0.45, ly * 0.45));
          const border = Math.abs(lx) > 19 || Math.abs(ly) > 17 ? 75 : 0;
          const lum = Math.max(
            20,
            Math.min(245, Math.round(130 + 55 * c1 + 42 * c2 + 34 * ring + border))
          );
          r = lum;
          g = Math.max(15, Math.min(245, Math.round(lum * 0.92 + lx * 0.6)));
          b = Math.max(15, Math.min(245, Math.round(lum * 0.85 - ly * 0.7)));
        }
        const o = frameOffset + (y * W + x) * 4;
        allBytes[o] = r;
        allBytes[o + 1] = g;
        allBytes[o + 2] = b;
        allBytes[o + 3] = 255;
      }
    }
  }

  await fs.writeFile(rawPath, allBytes);
  try {
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgba',
      '-s',
      `${W}x${H}`,
      '-r',
      String(FPS),
      '-i',
      rawPath,
      '-c:v',
      'libx264',
      '-crf',
      '14',
      '-pix_fmt',
      'yuv420p',
      mp4Path,
    ]);
  } finally {
    await fs.rm(rawPath, { force: true });
  }
  return { frames: frameCount, startCenter, endCenter };
}

async function writeSolidPng(
  pngPath: string,
  r: number,
  g: number,
  b: number
): Promise<RasterFrame> {
  const frame = createRasterFrame(W, H);
  for (let i = 0; i < W * H; i++) {
    const o = i * 4;
    frame.data[o] = r;
    frame.data[o + 1] = g;
    frame.data[o + 2] = b;
    frame.data[o + 3] = 255;
  }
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
      `${W}x${H}`,
      '-i',
      rawPath,
      '-frames:v',
      '1',
      pngPath,
    ]);
  } finally {
    await fs.rm(rawPath, { force: true });
  }
  return frame;
}

async function exportAndDecodeAtSec(
  project: NarrativeProject,
  projectDir: string,
  name: string,
  sampleSec: number
): Promise<{ frame: RasterFrame; tempCacheFiles: string[] }> {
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
  const outPath = resolveWithin(projectDir, 'exports', `${name}.mp4`);
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  const built = buildFfmpegArgsForProject(project, projectDir, settings, outPath);
  try {
    await execFileAsync('ffmpeg', built.args, { maxBuffer: 8 * 1024 * 1024 });
  } finally {
    for (const f of built.tempCacheFiles) {
      await fs.rm(f, { force: true }).catch(() => undefined);
    }
  }

  const decoded = await execFileAsync(
    'ffmpeg',
    [
      '-ss',
      sampleSec.toFixed(3),
      '-i',
      outPath,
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
  return {
    tempCacheFiles: built.tempCacheFiles,
    frame: {
      width: W,
      height: H,
      data: new Uint8ClampedArray(decoded.stdout),
    },
  };
}

describe('Fase B6 — Integración Real: Endpoint Tracking 2D/Planar + Paridad Exportación FFmpeg 4.4.2', () => {
  let tempRoot = '';
  let server: http.Server;
  let baseUrl = '';
  let projectDir = '';
  let projectId = '';
  let videoAsset: MediaAsset;
  let redAsset: MediaAsset;
  let blueAsset: MediaAsset;
  let redFrame: RasterFrame;
  let blueFrame: RasterFrame;
  let targetStart = { x: 44, y: 40 };
  let targetEnd = { x: 116, y: 76 };
  const parityResults: Array<{ name: string; metrics: FrameParityMetrics }> = [];

  beforeAll(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'narrative-b6-'));
    const app = await createApp({ projectsRoot: tempRoot });
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    baseUrl = `http://127.0.0.1:${port}`;

    let proj = await createStoredProject(
      createEmptyProject({ name: 'Integracion B6', aspectRatio: '16:9', fps: FPS }),
      tempRoot
    );
    projectId = proj.id;
    projectDir = resolveProjectDir(projectId, tempRoot);

    const mp4Rel = 'media/moving_target.mp4';
    const mp4Abs = resolveWithin(projectDir, mp4Rel);
    const gen = await generateMovingTargetVideoMp4(mp4Abs);
    targetStart = gen.startCenter;
    targetEnd = gen.endCenter;
    const probed = await probeMediaFile(mp4Abs);
    const stat = await fs.stat(mp4Abs);
    videoAsset = {
      id: 'med_moving',
      name: 'moving_target.mp4',
      originalName: 'moving_target.mp4',
      kind: 'video',
      relativePath: mp4Rel,
      sizeBytes: stat.size,
      mimeType: 'video/mp4',
      durationSec: probed.durationSec,
      width: probed.width,
      height: probed.height,
      fps: probed.fps,
      hasVideo: true,
      hasAudio: false,
      createdAt: new Date().toISOString(),
    };

    const redRel = 'media/solid_red.png';
    const blueRel = 'media/solid_blue.png';
    redFrame = await writeSolidPng(resolveWithin(projectDir, redRel), 220, 44, 44);
    blueFrame = await writeSolidPng(resolveWithin(projectDir, blueRel), 40, 82, 224);

    const makeImgAsset = (id: string, name: string, rel: string): MediaAsset => ({
      id,
      name,
      originalName: name,
      kind: 'image',
      relativePath: rel,
      sizeBytes: 1024,
      mimeType: 'image/png',
      durationSec: 2,
      width: W,
      height: H,
      hasVideo: true,
      hasAudio: false,
      createdAt: new Date().toISOString(),
    });
    redAsset = makeImgAsset('med_red', 'solid_red.png', redRel);
    blueAsset = makeImgAsset('med_blue', 'solid_blue.png', blueRel);

    proj = {
      ...proj,
      media: [videoAsset, redAsset, blueAsset],
    };
    const vTrack = proj.tracks.find((t) => t.type === 'video')!;
    const added = addClipFromAssetToProject(proj, vTrack.id, videoAsset, 0);
    proj = added.project;
    await saveStoredProject(proj, tempRoot);
  }, 45000);

  afterAll(async () => {
    if (parityResults.length > 0) {
      console.log(
        '[Fase B6 Parity]',
        parityResults.map((r) => `${r.name}: PSNR=${r.metrics.psnrDb.toFixed(2)}dB`).join(' | ')
      );
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  it('ejecuta POST /api/projects/:id/tracking/run real en modo point y planar sobre vídeo MP4 y rechaza entradas inválidas', async () => {
    const stored = await loadStoredProject(projectId, { rootDir: tempRoot });
    const clip = stored.clips[0];

    // 1. Security & validation rejection for nonexistent clip
    const badRes = await fetch(`${baseUrl}/api/projects/${projectId}/tracking/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clipId: '../etc/passwd', mode: 'point' }),
    });
    expect(badRes.status).toBe(400);

    // 2. Real 2D Point Tracking via FFmpeg frame extraction + saveToProject
    const ptRes = await fetch(`${baseUrl}/api/projects/${projectId}/tracking/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clipId: clip.id,
        mode: 'point',
        name: 'Target Punto HTTP',
        referenceBox: {
          x: targetStart.x / W,
          y: targetStart.y / H,
          width: 40 / W,
          height: 36 / H,
        },
        searchRadiusNorm: 0.16,
        sampleFps: FPS,
        analysisWidth: W,
        saveToProject: true,
      }),
    });
    expect(ptRes.status).toBe(200);
    const ptJson = (await ptRes.json()) as {
      track: MotionTrack;
      analyzedFrames: number;
      project?: NarrativeProject;
    };
    expect(ptJson.analyzedFrames).toBeGreaterThanOrEqual(12);
    expect(ptJson.track.mode).toBe('point');
    expect(ptJson.track.quality?.avgConfidence ?? 0).toBeGreaterThan(0.85);
    expect(ptJson.track.quality?.avgReprojectionErrorPx ?? 99).toBeLessThan(2.0);
    expect(ptJson.track.quality?.lostFrames).toBe(0);

    const lastPt = ptJson.track.keyframes[ptJson.track.keyframes.length - 1];
    expect(Math.abs(lastPt.x * W - targetEnd.x)).toBeLessThan(6.5);
    expect(Math.abs(lastPt.y * H - targetEnd.y)).toBeLessThan(6.5);

    // 3. Real 2D Planar Tracking via FFmpeg frame extraction + RANSAC homography
    const plRes = await fetch(`${baseUrl}/api/projects/${projectId}/tracking/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clipId: clip.id,
        mode: 'planar',
        name: 'Target Planar HTTP',
        referenceBox: {
          x: targetStart.x / W,
          y: targetStart.y / H,
          width: 44 / W,
          height: 40 / H,
        },
        searchRadiusNorm: 0.16,
        sampleFps: FPS,
        analysisWidth: W,
        saveToProject: true,
      }),
    });
    expect(plRes.status).toBe(200);
    const plJson = (await plRes.json()) as { track: MotionTrack; analyzedFrames: number };
    expect(plJson.track.mode).toBe('planar');
    expect(plJson.track.quality?.avgReprojectionErrorPx ?? 99).toBeLessThan(2.5);
    expect(plJson.track.quality?.avgInlierRatio ?? 0).toBeGreaterThan(0.5);
    const lastPl = plJson.track.keyframes[plJson.track.keyframes.length - 1];
    expect(Math.abs(lastPl.x * W - targetEnd.x)).toBeLessThan(7.5);
    expect(Math.abs(lastPl.y * H - targetEnd.y)).toBeLessThan(7.5);
    expect(lastPl.homography).toHaveLength(9);

    // Verify persistence round-trip in project.narrative
    const reloaded = await loadStoredProject(projectId, { rootDir: tempRoot });
    expect(reloaded.motionTracks).toHaveLength(2);
    expect(validateNarrativeProject(reloaded).ok).toBe(true);
  }, 45000);

  it('exporta con paridad real Preview CPU ↔ FFmpeg 4.4.2: máscara Bézier animada de clip, Power Window acoplada a track, Clip Transform acoplado y máscara planar 3×3 en capa de ajuste', async () => {
    const stored = await loadStoredProject(projectId, { rootDir: tempRoot });
    const baseProj: NarrativeProject = {
      ...stored,
      tracks: stored.tracks.filter((t) => t.type === 'video').slice(0, 1),
      clips: [],
      motionTracks: [],
    };
    const v1 = baseProj.tracks[0];

    // Create a clean deterministic planar motion track moving from left (0.3,0.4) -> right (0.7,0.6)
    const refQuad: PlanarQuad = [
      { x: 0.15, y: 0.25 },
      { x: 0.45, y: 0.25 },
      { x: 0.45, y: 0.55 },
      { x: 0.15, y: 0.55 },
    ];
    const endQuad: PlanarQuad = [
      { x: 0.55, y: 0.45 },
      { x: 0.85, y: 0.45 },
      { x: 0.85, y: 0.75 },
      { x: 0.55, y: 0.75 },
    ];
    const endH = estimateHomographyDLT(refQuad, endQuad)!;
    const syntheticTrack: MotionTrack = {
      id: 'trk_parity',
      name: 'Track Paridad B6',
      sourceClipId: 'clip_bg',
      mode: 'planar',
      referenceTimeSec: 0,
      referenceBox: { x: 0.3, y: 0.4, width: 0.3, height: 0.3 },
      referenceQuad: refQuad,
      searchRadiusNorm: 0.15,
      keyframes: [
        {
          timeSec: 0,
          x: 0.3,
          y: 0.4,
          scale: 1,
          rotationDeg: 0,
          quad: refQuad,
          homography: [1, 0, 0, 0, 1, 0, 0, 0, 1],
          confidence: 1,
          reprojectionErrorPx: 0,
          inlierRatio: 1,
          status: 'ok',
        },
        {
          timeSec: 1.0,
          x: 0.7,
          y: 0.6,
          scale: 1,
          rotationDeg: 0,
          quad: endQuad,
          homography: endH,
          confidence: 0.99,
          reprojectionErrorPx: 0.2,
          inlierRatio: 1,
          status: 'ok',
        },
      ],
    };

    // --- Case 1: Animated Bézier Clip Mask on top red clip over blue background ---
    let p1 = upsertMotionTrackInProject(baseProj, syntheticTrack);
    const v2Added = addTrackToProject(p1, 'video', 'Video 2');
    p1 = v2Added.project;
    const bgAdded = addClipFromAssetToProject(p1, v1.id, blueAsset, 0);
    p1 = bgAdded.project;
    const fgAdded = addClipFromAssetToProject(p1, v2Added.track.id, redAsset, 0);
    p1 = fgAdded.project;
    p1 = updateClipInProject(p1, fgAdded.clip.id, {
      durationSec: 1.0,
      sourceOutSec: 1.0,
      mask: {
        ...defaultLayerMask(),
        enabled: true,
        shape: 'bezier',
        feather: 0.01,
        points: refQuad.map((q) => ({ x: q.x, y: q.y })),
        trackLink: { ...defaultTrackParentingLink(syntheticTrack.id), applyPerspective: true },
      },
    });
    p1 = updateClipInProject(p1, bgAdded.clip.id, { durationSec: 1.0, sourceOutSec: 1.0 });

    const sampleT = 0.75;
    const exp1 = await exportAndDecodeAtSec(p1, projectDir, 'b6_clip_bezier_tracked', sampleT);
    // Build exact CPU reference frame at sampleT
    const evalMask1 = evaluateAndCoupleLayerMask(
      p1.clips.find((c) => c.id === fgAdded.clip.id)!.mask!,
      sampleT,
      sampleT,
      p1.motionTracks
    );
    const alphaBuf1 = rasterizeLayerMaskAlpha(evalMask1, W, H);
    const ref1 = createRasterFrame(W, H);
    for (let i = 0; i < W * H; i++) {
      const a = alphaBuf1[i] / 255;
      const o = i * 4;
      ref1.data[o] = Math.round(blueFrame.data[o] * (1 - a) + redFrame.data[o] * a);
      ref1.data[o + 1] = Math.round(blueFrame.data[o + 1] * (1 - a) + redFrame.data[o + 1] * a);
      ref1.data[o + 2] = Math.round(blueFrame.data[o + 2] * (1 - a) + redFrame.data[o + 2] * a);
      ref1.data[o + 3] = 255;
    }
    const m1 = computeFrameParityMetrics(ref1, exp1.frame);
    parityResults.push({ name: 'clip_bezier_planar_tracked', metrics: m1 });
    expect(m1.psnrDb).toBeGreaterThanOrEqual(27);
    // Confirm temp .gray mask file was cleaned up
    for (const f of exp1.tempCacheFiles) {
      expect(existsSync(f)).toBe(false);
    }

    // --- Case 2: Tracked Power Window in Pro Color Grading ---
    let p2 = upsertMotionTrackInProject(baseProj, syntheticTrack);
    const c2Added = addClipFromAssetToProject(p2, v1.id, blueAsset, 0);
    p2 = c2Added.project;
    const pwPro = defaultProColorGrading();
    pwPro.enabled = true;
    pwPro.wheels.gain = { r: 0.45, g: 0.2, b: -0.45, master: 0.1 };
    pwPro.powerWindow = {
      enabled: true,
      shape: 'ellipse',
      x: 0.3,
      y: 0.4,
      width: 0.32,
      height: 0.32,
      rotationDeg: 0,
      feather: 0.04,
      invert: false,
      trackLink: defaultTrackParentingLink(syntheticTrack.id),
    };
    p2 = updateClipInProject(p2, c2Added.clip.id, {
      durationSec: 1.0,
      sourceOutSec: 1.0,
      colorCorrection: { ...defaultColorCorrection(), proGrading: pwPro },
    });

    const exp2 = await exportAndDecodeAtSec(p2, projectDir, 'b6_tracked_power_window', sampleT);
    const resolvedPw = resolveTrackedPowerWindow(pwPro.powerWindow, p2.motionTracks, sampleT);
    const ref2 = createRasterFrame(W, H);
    applyProColorGradingToRasterFrame(blueFrame, ref2, {
      ...pwPro,
      powerWindow: resolvedPw,
    });
    const m2 = computeFrameParityMetrics(ref2, exp2.frame);
    parityResults.push({ name: 'tracked_power_window', metrics: m2 });
    expect(m2.psnrDb).toBeGreaterThanOrEqual(30);

    // --- Case 3: Tracked Clip Transform (red clip scaled & translated along MotionTrack) ---
    let p3 = upsertMotionTrackInProject(baseProj, syntheticTrack);
    const v2p3 = addTrackToProject(p3, 'video', 'Overlay');
    p3 = v2p3.project;
    const bg3 = addClipFromAssetToProject(p3, v1.id, blueAsset, 0);
    p3 = bg3.project;
    const fg3 = addClipFromAssetToProject(p3, v2p3.track.id, redAsset, 0);
    p3 = fg3.project;
    p3 = updateClipInProject(p3, bg3.clip.id, { durationSec: 1.0, sourceOutSec: 1.0 });
    p3 = updateClipInProject(p3, fg3.clip.id, {
      durationSec: 1.0,
      sourceOutSec: 1.0,
      transform: { x: -0.4, y: -0.2, scale: 0.25, rotationDeg: 0, opacity: 1 },
      transformTrackLink: defaultTrackParentingLink(syntheticTrack.id),
    });

    const early3 = await exportAndDecodeAtSec(p3, projectDir, 'b6_tracked_tx_early', 0.08);
    const late3 = await exportAndDecodeAtSec(p3, projectDir, 'b6_tracked_tx_late', 0.80);
    // At t=0.08 red square is near top-left (x~48, y~48); at t=0.80 it moved to bottom-right (x~100, y~67)
    const samplePixelRed = (fr: RasterFrame, px: number, py: number) =>
      fr.data[(py * W + px) * 4];
    expect(samplePixelRed(early3.frame, 48, 48)).toBeGreaterThan(170);
    expect(samplePixelRed(early3.frame, 100, 67)).toBeLessThan(80);
    expect(samplePixelRed(late3.frame, 100, 67)).toBeGreaterThan(170);
    expect(samplePixelRed(late3.frame, 48, 48)).toBeLessThan(80);

    // --- Case 4: Adjustment Layer with Planar-Tracked Bézier Mask ---
    let p4 = upsertMotionTrackInProject(baseProj, syntheticTrack);
    const adjTrack = addTrackToProject(p4, 'adjustment', 'Ajuste B6');
    p4 = adjTrack.project;
    const bg4 = addClipFromAssetToProject(p4, v1.id, blueAsset, 0);
    p4 = bg4.project;
    const adjClip = addAdjustmentClipToProject(p4, adjTrack.track.id, 0, 1.0, 'Grade Planar');
    p4 = adjClip.project;
    p4 = updateClipInProject(p4, bg4.clip.id, { durationSec: 1.0, sourceOutSec: 1.0 });
    p4 = updateClipInProject(p4, adjClip.clip.id, {
      colorCorrection: { ...defaultColorCorrection(), brightness: 0.3, saturation: 0.1 },
      adjustment: {
        ...adjClip.clip.adjustment!,
        mask: {
          ...defaultLayerMask(),
          enabled: true,
          shape: 'bezier',
          feather: 0.01,
          points: refQuad.map((q) => ({ x: q.x, y: q.y })),
          trackLink: { ...defaultTrackParentingLink(syntheticTrack.id), applyPerspective: true },
        },
      },
    });

    const exp4 = await exportAndDecodeAtSec(p4, projectDir, 'b6_adj_planar_mask', 0.80);
    // Inside moved quad (100, 67) is brightened & desaturated (R jumps up); outside (24, 24) stays deep blue
    expect(samplePixelRed(exp4.frame, 100, 67)).toBeGreaterThan(
      samplePixelRed(exp4.frame, 24, 24) + 55
    );
  }, 60000);
});

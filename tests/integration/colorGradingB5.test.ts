import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyProColorGradingToRasterFrame,
  computeProColorGradingSignature,
} from '../../src/core/color/proColorGrading';
import {
  addClipFromAssetToProject,
  createEmptyProject,
  defaultColorCorrection,
  defaultProColorGrading,
  updateClipInProject,
} from '../../src/core/editing/commands';
import {
  computeFrameParityMetrics,
  createRasterFrame,
  type FrameParityMetrics,
  type RasterFrame,
} from '../../src/core/operators';
import type {
  ExportSettings,
  MediaAsset,
  NarrativeProject,
  ProColorGradingConfig,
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

const B5_PARITY_THRESHOLDS_DB = {
  primary_4way_wheels_offset: 34,
  hdr_zones_exposure_pivots: 34,
  rgb_and_hsl_curves: 33,
  rgb_mixer_preserve_luma: 34,
  hsl_secondary_qualifier: 33,
  power_window_rotated_ellipse: 31,
  cst_rec2020_to_rec709: 34,
} as const;

function createColorTestChartFrame(): RasterFrame {
  const frame = createRasterFrame(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const idx = (y * W + x) * 4;
      const gx = x / (W - 1);
      const gy = y / (H - 1);
      // Smooth tonal ramp background (shadows -> midtones -> highlights)
      let r = Math.round(24 + gx * 205);
      let g = Math.round(28 + gy * 185);
      let b = Math.round(185 - gx * 120 + gy * 30);

      // Pure saturated color patches for Qualifier / HSL curve verification
      if (x >= 16 && x < 56 && y >= 16 && y < 56) {
        // Pure red swatch
        r = 228;
        g = 36;
        b = 36;
      } else if (x >= 104 && x < 144 && y >= 16 && y < 56) {
        // Pure blue swatch
        r = 38;
        g = 68;
        b = 224;
      } else if (x >= 60 && x < 100 && y >= 68 && y < 108) {
        // Skin-tone swatch
        r = 212;
        g = 152;
        b = 118;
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

async function exportAndDecodeFrame(
  project: NarrativeProject,
  projectDir: string,
  name: string
): Promise<{ frame: RasterFrame; outputPath: string; tempCacheFiles: string[] }> {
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
  const built = buildFfmpegArgsForProject(project, projectDir, settings, outPath);
  await execFileAsync('ffmpeg', built.args, { maxBuffer: 8 * 1024 * 1024 });

  const decoded = await execFileAsync(
    'ffmpeg',
    ['-i', outPath, '-ss', '0.25', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'],
    { encoding: 'buffer', maxBuffer: 4 * 1024 * 1024 }
  );
  return {
    outputPath: outPath,
    tempCacheFiles: built.tempCacheFiles,
    frame: {
      width: W,
      height: H,
      data: new Uint8ClampedArray(decoded.stdout),
    },
  };
}

describe('Fase B5 — Corrección de Color Profesional (Paridad Real Preview CPU ↔ FFmpeg 4.4.2)', () => {
  let tempRoot = '';
  let projectDir = '';
  let baseProject: NarrativeProject;
  let sourceFrame: RasterFrame;
  const parityLog: Array<{ name: string; metrics: FrameParityMetrics; thresholdDb: number }> = [];

  beforeAll(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'narrative-b5-color-'));
    const proj = createEmptyProject({
      id: 'proj_b5_color',
      name: 'B5 Pro Color Parity Suite',
      aspectRatio: '16:9',
      width: W,
      height: H,
      fps: 24,
    });
    await createStoredProject(proj, tempRoot);
    projectDir = resolveProjectDir(proj.id, tempRoot);

    sourceFrame = createColorTestChartFrame();
    const imgPath = resolveWithin(projectDir, 'media', 'chart.png');
    await writeFrameAsPng(sourceFrame, imgPath);

    const asset: MediaAsset = {
      id: 'med_b5_chart',
      name: 'chart.png',
      originalName: 'chart.png',
      kind: 'image',
      relativePath: 'media/chart.png',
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
          (e) =>
            `  - ${e.name}: PSNR=${e.metrics.psnrDb.toFixed(2)} dB (min ${e.thresholdDb} dB), MAE=${e.metrics.meanAbsDiff.toFixed(2)}, MaxErr=${e.metrics.maxAbsDiff}`
        )
        .join('\n');
      console.log(`\n[Fase B5 Pro Color Parity Report CPU vs FFmpeg]\n${summary}\n`);
    }
    if (tempRoot) {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });

  async function verifyProGradingParity(
    testName: keyof typeof B5_PARITY_THRESHOLDS_DB,
    mutate: (pro: ProColorGradingConfig) => void
  ): Promise<{
    cpuFrame: RasterFrame;
    ffFrame: RasterFrame;
    metrics: FrameParityMetrics;
    project: NarrativeProject;
    pro: ProColorGradingConfig;
    outputPath: string;
    tempCacheFiles: string[];
  }> {
    const pro = defaultProColorGrading();
    pro.enabled = true;
    mutate(pro);

    const clipId = baseProject.clips[0].id;
    const nextProj = updateClipInProject(baseProject, clipId, {
      colorCorrection: {
        ...defaultColorCorrection(),
        proGrading: pro,
      },
    });
    expect(validateNarrativeProject(nextProj).ok).toBe(true);

    const cpuFrame = createRasterFrame(W, H);
    applyProColorGradingToRasterFrame(sourceFrame, cpuFrame, pro, {
      allowShowQualifierMask: false,
    });

    const { frame: ffFrame, outputPath, tempCacheFiles } = await exportAndDecodeFrame(
      nextProj,
      projectDir,
      `b5_${testName}`
    );

    const thresholdDb = B5_PARITY_THRESHOLDS_DB[testName];
    const metrics = computeFrameParityMetrics(cpuFrame, ffFrame, 2);
    parityLog.push({ name: testName, metrics, thresholdDb });
    expect(metrics.psnrDb).toBeGreaterThanOrEqual(thresholdDb);
    return { cpuFrame, ffFrame, metrics, project: nextProj, pro, outputPath, tempCacheFiles };
  }

  it('1. Primary 4-Way Wheels (Lift/Gamma/Gain/Offset) achieve high PSNR parity CPU ↔ FFmpeg', async () => {
    await verifyProGradingParity('primary_4way_wheels_offset', (p) => {
      p.wheels.lift = { r: -0.05, g: 0.0, b: 0.1, master: 0.03 };
      p.wheels.gamma = { r: 0.06, g: -0.02, b: -0.05, master: 0.08 };
      p.wheels.gain = { r: 0.16, g: 0.04, b: -0.08, master: 0.05 };
      p.wheels.offset = { r: 0.04, g: 0.0, b: -0.04, master: 0.02 };
    });
  }, 30_000);

  it('2. HDR Zone Wheels (Shadows / Midtones / Highlights) achieve high PSNR parity CPU ↔ FFmpeg', async () => {
    await verifyProGradingParity('hdr_zones_exposure_pivots', (p) => {
      p.hdrZones.enabled = true;
      p.hdrZones.shadowPivot = 0.3;
      p.hdrZones.highlightPivot = 0.7;
      p.hdrZones.shadows = { r: 0, g: 0.05, b: 0.14, exposure: 0.45 };
      p.hdrZones.midtones = { r: 0.08, g: 0.02, b: -0.04, exposure: 0.1 };
      p.hdrZones.highlights = { r: 0.12, g: 0.06, b: -0.08, exposure: -0.3 };
    });
  }, 30_000);

  it('3. RGB Curves (S-Curve) + Hue vs Sat / Hue vs Hue Curves achieve high PSNR parity CPU ↔ FFmpeg', async () => {
    await verifyProGradingParity('rgb_and_hsl_curves', (p) => {
      p.curves.enabled = true;
      p.curves.master = [
        { x: 0, y: 0.03 },
        { x: 0.25, y: 0.19 },
        { x: 0.5, y: 0.5 },
        { x: 0.75, y: 0.83 },
        { x: 1, y: 0.97 },
      ];
      p.curves.hueVsSat = [
        { x: 0, y: 0.65 },
        { x: 0.33, y: 0.35 },
        { x: 0.67, y: 0.7 },
        { x: 1, y: 0.65 },
      ];
      p.curves.hueVsHue = [
        { x: 0, y: 0.55 },
        { x: 0.5, y: 0.5 },
        { x: 1, y: 0.55 },
      ];
    });
  }, 30_000);

  it('4. RGB Mixer 3x3 (preserveLuminance) achieves high PSNR parity CPU ↔ FFmpeg', async () => {
    await verifyProGradingParity('rgb_mixer_preserve_luma', (p) => {
      p.rgbMixer.enabled = true;
      p.rgbMixer.preserveLuminance = true;
      p.rgbMixer.rr = 1.18;
      p.rgbMixer.rg = -0.12;
      p.rgbMixer.rb = -0.06;
      p.rgbMixer.br = -0.14;
      p.rgbMixer.bg = 0.22;
      p.rgbMixer.bb = 0.92;
    });
  }, 30_000);

  it('5. HSL Secondary Qualifier shifts red swatch while leaving blue swatch untouched in real FFmpeg export', async () => {
    const { ffFrame } = await verifyProGradingParity('hsl_secondary_qualifier', (p) => {
      p.qualifier.enabled = true;
      p.qualifier.hueCenter = 0;
      p.qualifier.hueWidth = 28;
      p.qualifier.satMin = 0.35;
      p.qualifier.satMax = 1.0;
      p.qualifier.lumMin = 0.15;
      p.qualifier.lumMax = 0.85;
      p.qualifier.softness = 0.08;
      p.qualifier.hueShiftDeg = 120; // Red swatch -> Green
      p.qualifier.saturation = 1.0;
    });

    // Verify red swatch center (36, 36) became green in exported MP4
    const redIdx = (36 * W + 36) * 4;
    expect(ffFrame.data[redIdx + 1]).toBeGreaterThan(ffFrame.data[redIdx] + 60);

    // Verify blue swatch center (124, 36) stayed strongly blue in exported MP4
    const blueIdx = (36 * W + 124) * 4;
    expect(ffFrame.data[blueIdx + 2]).toBeGreaterThan(180);
    expect(ffFrame.data[blueIdx]).toBeLessThan(80);
  }, 30_000);

  it('6. Rotated Power Window (ellipse + feather) grades inside and preserves outside with CPU ↔ FFmpeg parity', async () => {
    const { ffFrame, tempCacheFiles } = await verifyProGradingParity(
      'power_window_rotated_ellipse',
      (p) => {
        p.wheels.offset = { r: 0.22, g: 0.06, b: -0.18, master: 0.15 };
        p.powerWindow.enabled = true;
        p.powerWindow.shape = 'ellipse';
        p.powerWindow.x = 0.5;
        p.powerWindow.y = 0.5;
        p.powerWindow.width = 0.45;
        p.powerWindow.height = 0.55;
        p.powerWindow.rotationDeg = 20;
        p.powerWindow.feather = 0.08;
      }
    );

    // Temp grayscale mask file was registered for post-export cleanup
    expect(tempCacheFiles.some((f) => f.endsWith('.gray'))).toBe(true);

    // Top-left corner (4,4) outside Power Window stays close to ungraded source
    const cornerIdx = (4 * W + 4) * 4;
    expect(Math.abs(ffFrame.data[cornerIdx] - sourceFrame.data[cornerIdx])).toBeLessThan(18);
  }, 30_000);

  it('7. Formal Color Space Transform (Rec.2020 -> Rec.709) bakes cached .cube LUT, exports valid MP4, and survives .narrative round-trip', async () => {
    const { project, pro, outputPath } = await verifyProGradingParity(
      'cst_rec2020_to_rec709',
      (p) => {
        p.colorSpace.enabled = true;
        p.colorSpace.inputSpace = 'rec2020';
        p.colorSpace.outputSpace = 'rec709';
        p.colorSpace.toneMapMode = 'soft_rolloff';
        p.wheels.gamma.master = 0.05;
      }
    );

    const sig = computeProColorGradingSignature(pro);
    const cachedCubePath = resolveWithin(projectDir, 'cache', `prograde_${sig}.cube`);
    expect(existsSync(cachedCubePath)).toBe(true);

    const probed = await probeMediaFile(outputPath);
    expect(probed.hasVideo).toBe(true);
    expect(probed.width).toBe(W);
    expect(probed.height).toBe(H);

    // .narrative v1.1.0 save/reload round-trip preserves full proGrading state
    await saveStoredProject(project, tempRoot);
    const reloaded = await loadStoredProject(project.id, { rootDir: tempRoot });
    expect(reloaded.formatVersion).toBe('1.1.0');
    expect(reloaded.clips[0].colorCorrection?.proGrading?.enabled).toBe(true);
    expect(reloaded.clips[0].colorCorrection?.proGrading?.colorSpace.inputSpace).toBe('rec2020');
    expect(reloaded.clips[0].colorCorrection?.proGrading?.colorSpace.outputSpace).toBe('rec709');
  }, 30_000);
});

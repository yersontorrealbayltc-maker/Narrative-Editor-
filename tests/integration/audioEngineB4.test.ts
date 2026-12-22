import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../server';
import {
  addClipFromAssetToProject,
  addTrackToProject,
  assignTrackAudioBus,
  createDefaultAudioBuses,
  createEmptyProject,
  defaultAudioProcessing,
  updateAudioBusInProject,
  updateClipInProject,
  upsertClipKeyframe,
} from '../../src/core/editing/commands';
import {
  normalizeAudioProcessing,
  type EvaluatedAudioProcessing,
} from '../../src/core/editing/evaluation';
import {
  appendClipAudioFfmpegDspGraph,
  applyAudioEnvelopesPcm,
  AUDIO_OPERATOR_REGISTRY,
  buildClipAudioFfmpegChain,
  computeAudioParityMetrics,
  createSilentPcm,
  dbToLinear,
  decodeInterleavedF32Stereo,
  encodeInterleavedF32Stereo,
  generateImpulsePcm,
  generateMultiTonePcm,
  generateSinePcm,
  measureAudioLoudness,
  measureToneMagnitudeDb,
  mixAudioBusesPcm,
  processClipAudioReferencePcm,
  type AudioBufferPcm,
} from '../../src/core/operators';
import type {
  AudioProcessingConfig,
  ExportSettings,
  MediaAsset,
  TimelineClip,
} from '../../src/core/types';
import { validateNarrativeProject } from '../../src/core/validation';
import {
  analyzeAudioLoudnessWithFfmpeg,
  buildFfmpegArgsForProject,
} from '../../src/server/media/ffmpegEngine';
import { resolveProjectDir, resolveWithin } from '../../src/server/security/paths';
import {
  createStoredProject,
  loadStoredProject,
  saveStoredProject,
} from '../../src/server/storage/projectStorage';

const execFileAsync = promisify(execFile);
const SR = 48000;

function evalDsp(cfg: Partial<AudioProcessingConfig>): EvaluatedAudioProcessing {
  return normalizeAudioProcessing({
    audioProcessing: {
      ...defaultAudioProcessing(),
      ...cfg,
    },
  } as TimelineClip);
}

async function writePcmAsFloatWav(pcm: AudioBufferPcm, wavPath: string): Promise<void> {
  const rawPath = `${wavPath}.f32`;
  await fs.writeFile(rawPath, encodeInterleavedF32Stereo(pcm));
  await execFileAsync('ffmpeg', [
    '-y',
    '-f',
    'f32le',
    '-ar',
    String(pcm.sampleRate),
    '-ac',
    '2',
    '-i',
    rawPath,
    '-c:a',
    'pcm_f32le',
    wavPath,
  ]);
  await fs.rm(rawPath, { force: true });
}

async function runFfmpegFilterGraphToPcm(
  inputWavPaths: string[],
  filterComplex: string,
  outPad: string,
  tmpDir: string,
  tag: string
): Promise<AudioBufferPcm> {
  const rawOut = path.join(tmpDir, `${tag}_out.f32`);
  const inputArgs = inputWavPaths.flatMap((p) => ['-i', p]);
  await execFileAsync('ffmpeg', [
    '-y',
    ...inputArgs,
    '-filter_complex',
    filterComplex,
    '-map',
    outPad,
    '-f',
    'f32le',
    '-ar',
    String(SR),
    '-ac',
    '2',
    rawOut,
  ]);
  const bytes = await fs.readFile(rawOut);
  return decodeInterleavedF32Stereo(bytes, SR);
}

async function decodeMediaAudioToPcm(
  mediaPath: string,
  tmpDir: string,
  tag: string
): Promise<AudioBufferPcm> {
  const rawOut = path.join(tmpDir, `${tag}_dec.f32`);
  await execFileAsync('ffmpeg', [
    '-y',
    '-i',
    mediaPath,
    '-vn',
    '-f',
    'f32le',
    '-ar',
    String(SR),
    '-ac',
    '2',
    rawOut,
  ]);
  const bytes = await fs.readFile(rawOut);
  return decodeInterleavedF32Stereo(bytes, SR);
}

function channelRmsDb(
  pcm: AudioBufferPcm,
  channel: 0 | 1,
  startSec = 0,
  endSec?: number
): number {
  const s = Math.max(0, Math.floor(startSec * pcm.sampleRate));
  const e = Math.min(pcm.length, endSec !== undefined ? Math.floor(endSec * pcm.sampleRate) : pcm.length);
  const arr = pcm.channels[channel];
  let sumSq = 0;
  for (let i = s; i < e; i++) {
    sumSq += arr[i] * arr[i];
  }
  const rms = Math.sqrt(sumSq / Math.max(1, e - s));
  return rms > 1e-9 ? 20 * Math.log10(rms) : -120;
}

describe('Fase B4 — Motor Profesional de Audio (Paridad Real CPU ↔ FFmpeg)', () => {
  let tmpRoot = '';
  const summaryRows: string[] = [];

  beforeAll(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'narrative-audio-b4-'));
  });

  afterAll(async () => {
    if (summaryRows.length > 0) {
      console.log('\n[B4 Pro Audio Parity Summary]\n' + summaryRows.join('\n'));
    }
    if (tmpRoot) {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('1. EQ paramétrico multibanda (lowshelf + peaking + highshelf): paridad frecuencial CPU ↔ FFmpeg < 0.8 dB', async () => {
    const input = generateMultiTonePcm(
      [
        { frequencyHz: 100, amplitude: 0.16 },
        { frequencyHz: 1000, amplitude: 0.16 },
        { frequencyHz: 6000, amplitude: 0.16 },
      ],
      1.2,
      SR
    );
    const wavIn = path.join(tmpRoot, 'param_eq_in.wav');
    await writePcmAsFloatWav(input, wavIn);

    const dsp = evalDsp({
      parametricEqBands: [
        { id: 'b1', enabled: true, type: 'lowshelf', frequencyHz: 160, gainDb: 6, q: 0.707 },
        { id: 'b2', enabled: true, type: 'peaking', frequencyHz: 1000, gainDb: -6, q: 1.5 },
        { id: 'b3', enabled: true, type: 'highshelf', frequencyHz: 4500, gainDb: 5, q: 0.707 },
      ],
    });

    const cpuOut = processClipAudioReferencePcm(input, dsp, 1);
    const chain = buildClipAudioFfmpegChain(dsp).join(',');
    const ffOut = await runFfmpegFilterGraphToPcm(
      [wavIn],
      `[0:a]${chain}[aout]`,
      '[aout]',
      tmpRoot,
      'param_eq'
    );

    const f100Diff = Math.abs(
      measureToneMagnitudeDb(cpuOut, 100, { startSec: 0.2, endSec: 1.0 }) -
        measureToneMagnitudeDb(ffOut, 100, { startSec: 0.2, endSec: 1.0 })
    );
    const f1kDiff = Math.abs(
      measureToneMagnitudeDb(cpuOut, 1000, { startSec: 0.2, endSec: 1.0 }) -
        measureToneMagnitudeDb(ffOut, 1000, { startSec: 0.2, endSec: 1.0 })
    );
    const f6kDiff = Math.abs(
      measureToneMagnitudeDb(cpuOut, 6000, { startSec: 0.2, endSec: 1.0 }) -
        measureToneMagnitudeDb(ffOut, 6000, { startSec: 0.2, endSec: 1.0 })
    );
    const rmsDiff = Math.abs(
      computeAudioParityMetrics(cpuOut, { startSec: 0.2, endSec: 1.0 }).rmsDb -
        computeAudioParityMetrics(ffOut, { startSec: 0.2, endSec: 1.0 }).rmsDb
    );

    summaryRows.push(
      `Parametric EQ (3 bands): Δ100Hz=${f100Diff.toFixed(2)} dB, Δ1kHz=${f1kDiff.toFixed(2)} dB, Δ6kHz=${f6kDiff.toFixed(2)} dB, ΔRMS=${rmsDiff.toFixed(2)} dB`
    );

    expect(f100Diff).toBeLessThan(0.8);
    expect(f1kDiff).toBeLessThan(0.8);
    expect(f6kDiff).toBeLessThan(0.8);
    expect(rmsDiff).toBeLessThan(0.8);
  });

  it('2. Puerta de ruido (Noise Gate agate): atenúa piso silencioso y preserva pasaje de voz con paridad CPU ↔ FFmpeg', async () => {
    const durSec = 2.0;
    const pcm = createSilentPcm(Math.round(durSec * SR), SR);
    const loudAmp = dbToLinear(-12);
    const floorAmp = dbToLinear(-50);
    for (let i = 0; i < pcm.length; i++) {
      const t = i / SR;
      const amp = t < 1.0 ? loudAmp : floorAmp;
      const v = Math.sin(2 * Math.PI * 600 * t) * amp;
      pcm.channels[0][i] = v;
      pcm.channels[1][i] = v;
    }
    const wavIn = path.join(tmpRoot, 'gate_in.wav');
    await writePcmAsFloatWav(pcm, wavIn);

    const dsp = evalDsp({
      noiseGateEnabled: true,
      noiseGateThresholdDb: -32,
      noiseGateRangeDb: -40,
      noiseGateAttackMs: 5,
      noiseGateReleaseMs: 80,
    });

    const cpuOut = processClipAudioReferencePcm(pcm, dsp, 1);
    const chain = buildClipAudioFfmpegChain(dsp).join(',');
    const ffOut = await runFfmpegFilterGraphToPcm(
      [wavIn],
      `[0:a]${chain}[aout]`,
      '[aout]',
      tmpRoot,
      'gate'
    );

    const cpuLoud = computeAudioParityMetrics(cpuOut, { startSec: 0.2, endSec: 0.85 }).rmsDb;
    const ffLoud = computeAudioParityMetrics(ffOut, { startSec: 0.2, endSec: 0.85 }).rmsDb;
    const cpuQuiet = computeAudioParityMetrics(cpuOut, { startSec: 1.4, endSec: 1.9 }).rmsDb;
    const ffQuiet = computeAudioParityMetrics(ffOut, { startSec: 1.4, endSec: 1.9 }).rmsDb;
    const origQuiet = computeAudioParityMetrics(pcm, { startSec: 1.4, endSec: 1.9 }).rmsDb;

    summaryRows.push(
      `Noise Gate (agate): Loud Δ=${Math.abs(cpuLoud - ffLoud).toFixed(2)} dB | Quiet orig=${origQuiet.toFixed(1)} dB -> CPU=${cpuQuiet.toFixed(1)} dB, FFmpeg=${ffQuiet.toFixed(1)} dB`
    );

    expect(Math.abs(cpuLoud - ffLoud)).toBeLessThan(0.5);
    expect(cpuQuiet).toBeLessThan(origQuiet - 15);
    expect(ffQuiet).toBeLessThan(origQuiet - 15);
  });

  it('3. Paneo estéreo equal-power: paridad exacta L/R CPU ↔ FFmpeg (< 0.25 dB)', async () => {
    const input = generateSinePcm(440, 1.0, 0.5, SR);
    const wavIn = path.join(tmpRoot, 'pan_in.wav');
    await writePcmAsFloatWav(input, wavIn);

    const dsp = evalDsp({ pan: -0.75 });
    const cpuOut = processClipAudioReferencePcm(input, dsp, 1);
    const panFilter = AUDIO_OPERATOR_REGISTRY.audio_pan.compileFfmpegFilter({ pan: -0.75 })!;
    const ffOut = await runFfmpegFilterGraphToPcm(
      [wavIn],
      `[0:a]aformat=sample_rates=48000:channel_layouts=stereo,${panFilter}[aout]`,
      '[aout]',
      tmpRoot,
      'pan'
    );

    const cpuL = channelRmsDb(cpuOut, 0, 0.1, 0.9);
    const cpuR = channelRmsDb(cpuOut, 1, 0.1, 0.9);
    const ffL = channelRmsDb(ffOut, 0, 0.1, 0.9);
    const ffR = channelRmsDb(ffOut, 1, 0.1, 0.9);

    summaryRows.push(
      `Stereo Pan (-0.75): ΔL=${Math.abs(cpuL - ffL).toFixed(3)} dB, ΔR=${Math.abs(cpuR - ffR).toFixed(3)} dB (L=${ffL.toFixed(1)} dB vs R=${ffR.toFixed(1)} dB)`
    );

    expect(Math.abs(cpuL - ffL)).toBeLessThan(0.25);
    expect(Math.abs(cpuR - ffR)).toBeLessThan(0.25);
    expect(ffL).toBeGreaterThan(ffR + 6);
  });

  it('4. Delay multi-tap y Reverberación algorítmica (aecho): paridad de cola y RMS CPU ↔ FFmpeg (< 0.5 dB)', async () => {
    const impulse = generateImpulsePcm(0.1, 1.2, 0.8, SR);
    // Add short 0.15s tone burst at t=0.1..0.25s so tail energy after 0.3s is purely Delay/Reverb
    for (let i = Math.round(0.1 * SR); i < Math.round(0.25 * SR); i++) {
      const v = Math.sin(2 * Math.PI * 800 * (i / SR)) * 0.45;
      impulse.channels[0][i] = v;
      impulse.channels[1][i] = v;
    }
    const wavIn = path.join(tmpRoot, 'echo_in.wav');
    await writePcmAsFloatWav(impulse, wavIn);

    const dsp = evalDsp({
      delayEnabled: true,
      delayTimeMs: 180,
      delayFeedback: 0.45,
      delayMix: 0.4,
      reverbEnabled: true,
      reverbRoomSize: 0.5,
      reverbDecaySec: 1.0,
      reverbMix: 0.35,
    });

    const cpuOut = processClipAudioReferencePcm(impulse, dsp, 1);
    const chain = buildClipAudioFfmpegChain(dsp).join(',');
    const ffOut = await runFfmpegFilterGraphToPcm(
      [wavIn],
      `[0:a]${chain}[aout]`,
      '[aout]',
      tmpRoot,
      'delay_reverb'
    );

    const cpuTail = computeAudioParityMetrics(cpuOut, { startSec: 0.3, endSec: 1.0 }).rmsDb;
    const ffTail = computeAudioParityMetrics(ffOut, { startSec: 0.3, endSec: 1.0 }).rmsDb;
    const deltaTail = Math.abs(cpuTail - ffTail);

    summaryRows.push(
      `Delay + Reverb (aecho): Tail RMS CPU=${cpuTail.toFixed(2)} dB, FFmpeg=${ffTail.toFixed(2)} dB (Δ=${deltaTail.toFixed(2)} dB)`
    );

    expect(cpuTail).toBeGreaterThan(-38);
    expect(ffTail).toBeGreaterThan(-38);
    expect(deltaTail).toBeLessThan(0.5);
  });

  it('5. Compresor Multibanda 3 Bandas LR4 (acrossover): comprime graves saturados sin aplastar agudos limpios', async () => {
    const input = generateMultiTonePcm(
      [
        { frequencyHz: 100, amplitude: 0.65 }, // Loud bass well above -24 dB threshold
        { frequencyHz: 6000, amplitude: 0.04 }, // Clean treble well below -10 dB threshold
      ],
      1.5,
      SR
    );
    const wavIn = path.join(tmpRoot, 'multiband_in.wav');
    await writePcmAsFloatWav(input, wavIn);

    const dsp = evalDsp({
      multibandEnabled: true,
      multibandLowCrossHz: 250,
      multibandHighCrossHz: 2800,
      multibandLowThresholdDb: -24,
      multibandLowRatio: 6,
      multibandMidThresholdDb: -10,
      multibandMidRatio: 2,
      multibandHighThresholdDb: -8,
      multibandHighRatio: 2,
    });

    const cpuOut = processClipAudioReferencePcm(input, dsp, 1);
    const steps: string[] = [];
    const outLabel = appendClipAudioFfmpegDspGraph(steps, '0:a', dsp, 'mbtest');
    const ffOut = await runFfmpegFilterGraphToPcm(
      [wavIn],
      steps.join(';'),
      `[${outLabel}]`,
      tmpRoot,
      'multiband'
    );

    const origLow = measureToneMagnitudeDb(input, 100, { startSec: 0.3, endSec: 1.3 });
    const origHigh = measureToneMagnitudeDb(input, 6000, { startSec: 0.3, endSec: 1.3 });
    const cpuLow = measureToneMagnitudeDb(cpuOut, 100, { startSec: 0.3, endSec: 1.3 });
    const ffLow = measureToneMagnitudeDb(ffOut, 100, { startSec: 0.3, endSec: 1.3 });
    const cpuHigh = measureToneMagnitudeDb(cpuOut, 6000, { startSec: 0.3, endSec: 1.3 });
    const ffHigh = measureToneMagnitudeDb(ffOut, 6000, { startSec: 0.3, endSec: 1.3 });

    summaryRows.push(
      `Multiband LR4 (acrossover): Bass ${origLow.toFixed(1)} -> CPU ${cpuLow.toFixed(1)} / FF ${ffLow.toFixed(1)} dB (Δ=${Math.abs(cpuLow - ffLow).toFixed(2)} dB) | Treble ${origHigh.toFixed(1)} -> CPU ${cpuHigh.toFixed(1)} / FF ${ffHigh.toFixed(1)} dB`
    );

    // Bass strongly compressed (> 6 dB reduction), treble virtually untouched (< 1.2 dB change)
    expect(origLow - cpuLow).toBeGreaterThan(6);
    expect(origLow - ffLow).toBeGreaterThan(6);
    expect(Math.abs(cpuLow - ffLow)).toBeLessThan(1.5);
    expect(Math.abs(origHigh - ffHigh)).toBeLessThan(1.2);
    expect(Math.abs(cpuHigh - ffHigh)).toBeLessThan(1.2);
  });

  it('6. Medición LUFS/TruePeak (CPU BS.1770-4 ↔ FFmpeg ebur128), normalización loudnorm y API /loudness', async () => {
    const quietTone = generateSinePcm(1000, 3.0, dbToLinear(-24), SR);
    const wavIn = path.join(tmpRoot, 'loud_in.wav');
    await writePcmAsFloatWav(quietTone, wavIn);

    const cpuReport = measureAudioLoudness(quietTone);
    const ffReport = await analyzeAudioLoudnessWithFfmpeg(wavIn);

    const lufsDiff = Math.abs(cpuReport.integratedLufs - ffReport.integratedLufs);
    const tpDiff = Math.abs(cpuReport.truePeakDbtp - ffReport.truePeakDbtp);

    // Apply loudness normalization to -14 LUFS, -1.0 dBTP via FFmpeg loudnorm
    const normDsp = evalDsp({
      normalizeEnabled: true,
      normalizeTargetLufs: -14,
      normalizeTruePeakDb: -1.0,
    });
    const normChain = buildClipAudioFfmpegChain(normDsp).join(',');
    const normWav = path.join(tmpRoot, 'loud_norm_out.wav');
    await execFileAsync('ffmpeg', [
      '-y',
      '-i',
      wavIn,
      '-af',
      normChain,
      '-c:a',
      'pcm_f32le',
      normWav,
    ]);
    const afterNorm = await analyzeAudioLoudnessWithFfmpeg(normWav);

    // Verify Express POST /api/projects/:id/media/:mediaId/loudness route
    const apiRoot = path.join(tmpRoot, 'api_projects');
    await fs.mkdir(apiRoot, { recursive: true });
    let proj = createEmptyProject({
      id: 'b4_api_loud',
      name: 'Loudness API',
      aspectRatio: '16:9',
      width: 320,
      height: 180,
      fps: 24,
    });
    const asset: MediaAsset = {
      id: 'm_loud',
      name: 'tone.wav',
      originalName: 'tone.wav',
      relativePath: 'media/tone.wav',
      kind: 'audio',
      mimeType: 'audio/wav',
      sizeBytes: 1024,
      durationSec: 3.0,
      hasVideo: false,
      hasAudio: true,
      sampleRate: SR,
      channels: 2,
      createdAt: new Date().toISOString(),
    };
    proj = { ...proj, media: [asset] };
    await createStoredProject(proj, apiRoot);
    const projDir = resolveProjectDir(proj.id, apiRoot);
    await fs.copyFile(wavIn, resolveWithin(projDir, 'media', 'tone.wav'));

    const app = await createApp({ projectsRoot: apiRoot });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as AddressInfo).port;
    let status = 0;
    let body: { report: { integratedLufs: number }; recommendedGainDb: number } = {
      report: { integratedLufs: -70 },
      recommendedGainDb: 0,
    };
    try {
      const resp = await fetch(
        `http://127.0.0.1:${port}/api/projects/${proj.id}/media/${asset.id}/loudness`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ targetLufs: -14 }),
        }
      );
      status = resp.status;
      body = (await resp.json()) as typeof body;
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    summaryRows.push(
      `Loudness BS.1770-4: CPU=${cpuReport.integratedLufs.toFixed(2)} vs FF ebur128=${ffReport.integratedLufs.toFixed(2)} LUFS (Δ=${lufsDiff.toFixed(2)} LU, ΔTP=${tpDiff.toFixed(2)} dBTP) | loudnorm -> ${afterNorm.integratedLufs.toFixed(2)} LUFS, TP=${afterNorm.truePeakDbtp.toFixed(2)} dBTP`
    );

    expect(lufsDiff).toBeLessThan(1.0);
    expect(tpDiff).toBeLessThan(0.8);
    expect(Math.abs(afterNorm.integratedLufs - -14)).toBeLessThan(1.5);
    expect(afterNorm.truePeakDbtp).toBeLessThanOrEqual(-0.8);

    expect(status).toBe(200);
    expect(body.report.integratedLufs).toBeCloseTo(ffReport.integratedLufs, 1);
    expect(body.recommendedGainDb).toBeGreaterThan(7);
  });

  it('7. Automatización por envolventes (volume + pan keyframes) y ruteo multipista por buses en exportación MP4 real + .narrative', async () => {
    const projRoot = path.join(tmpRoot, 'bus_export_projects');
    await fs.mkdir(projRoot, { recursive: true });

    let proj = createEmptyProject({
      id: 'b4_bus_env_proj',
      name: 'B4 Bus & Envelope Export',
      aspectRatio: '16:9',
      width: 320,
      height: 180,
      fps: 24,
    });
    proj = { ...proj, audioBuses: createDefaultAudioBuses() };

    const t1Asset: MediaAsset = {
      id: 'm_dlg',
      name: 'dialogue.wav',
      originalName: 'dialogue.wav',
      relativePath: 'media/dialogue.wav',
      kind: 'audio',
      mimeType: 'audio/wav',
      sizeBytes: 1024,
      durationSec: 2.0,
      hasVideo: false,
      hasAudio: true,
      sampleRate: SR,
      channels: 2,
      createdAt: new Date().toISOString(),
    };
    const t2Asset: MediaAsset = {
      ...t1Asset,
      id: 'm_mus',
      name: 'music.wav',
      originalName: 'music.wav',
      relativePath: 'media/music.wav',
    };
    const t3Asset: MediaAsset = {
      ...t1Asset,
      id: 'm_sfx',
      name: 'sfx.wav',
      originalName: 'sfx.wav',
      relativePath: 'media/sfx.wav',
    };
    proj = { ...proj, media: [t1Asset, t2Asset, t3Asset] };

    // 3 Audio tracks assigned to Dialogue, Music, SFX buses
    const a1 = proj.tracks.find((t) => t.type === 'audio')!;
    const a2Res = addTrackToProject(proj, 'audio', 'Música');
    proj = a2Res.project;
    const a2 = a2Res.track!;
    const a3Res = addTrackToProject(proj, 'audio', 'SFX');
    proj = a3Res.project;
    const a3 = a3Res.track!;

    proj = assignTrackAudioBus(proj, a1.id, 'bus_dialogue');
    proj = assignTrackAudioBus(proj, a2.id, 'bus_music');
    proj = assignTrackAudioBus(proj, a3.id, 'bus_sfx');

    // Configure buses: Dialogue pan Left (-1.0), Music vol 0.5 pan Right (+1.0), SFX MUTED
    proj = updateAudioBusInProject(proj, 'bus_dialogue', { volume: 1.0, pan: -1.0 });
    proj = updateAudioBusInProject(proj, 'bus_music', { volume: 0.5, pan: 1.0 });
    proj = updateAudioBusInProject(proj, 'bus_sfx', { muted: true });

    const c1Res = addClipFromAssetToProject(proj, a1.id, t1Asset, 0);
    proj = c1Res.project;
    // Animate volume envelope on dialogue clip: 1.0 at t=0s -> 0.25 at t=1.8s
    proj = upsertClipKeyframe(proj, c1Res.clip.id, 'volume', 0, 1.0, 'linear');
    proj = upsertClipKeyframe(proj, c1Res.clip.id, 'volume', 1.8, 0.25, 'linear');

    const c2Res = addClipFromAssetToProject(proj, a2.id, t2Asset, 0);
    proj = c2Res.project;
    const c3Res = addClipFromAssetToProject(proj, a3.id, t3Asset, 0);
    proj = c3Res.project;

    // Validate & round-trip persist .narrative
    expect(validateNarrativeProject(proj).ok).toBe(true);
    await createStoredProject(proj, projRoot);
    await saveStoredProject(proj, projRoot);
    const reloaded = await loadStoredProject(proj.id, { rootDir: projRoot });
    expect(reloaded.audioBuses?.length).toBe(3);
    expect(reloaded.tracks.find((t) => t.id === a1.id)?.busId).toBe('bus_dialogue');

    const projDir = resolveProjectDir(proj.id, projRoot);
    const pcmDlg = generateSinePcm(440, 2.0, 0.45, SR);
    const pcmMus = generateSinePcm(1500, 2.0, 0.45, SR);
    const pcmSfx = generateSinePcm(3200, 2.0, 0.5, SR);
    await writePcmAsFloatWav(pcmDlg, resolveWithin(projDir, 'media', 'dialogue.wav'));
    await writePcmAsFloatWav(pcmMus, resolveWithin(projDir, 'media', 'music.wav'));
    await writePcmAsFloatWav(pcmSfx, resolveWithin(projDir, 'media', 'sfx.wav'));

    const mp4Path = path.join(tmpRoot, 'b4_bus_mix.mp4');
    const exportSettings: ExportSettings = {
      filename: 'b4_bus_mix.mp4',
      container: 'mp4',
      videoCodec: 'libx264',
      width: 320,
      height: 180,
      fps: 24,
      quality: 'fast',
      audioBitrateKbps: 256,
    };
    const { args } = buildFfmpegArgsForProject(reloaded, projDir, exportSettings, mp4Path);
    await execFileAsync('ffmpeg', args);

    const exportedPcm = await decodeMediaAudioToPcm(mp4Path, tmpRoot, 'b4_bus_mix');

    // CPU reference multi-bus mix with envelope automation
    const c1 = reloaded.clips.find((c) => c.id === c1Res.clip.id)!;
    const dlgEnv = applyAudioEnvelopesPcm(pcmDlg, c1.keyframes, c1.volume, 1, 0, 0);
    const cpuMix = mixAudioBusesPcm(
      [
        { buffer: dlgEnv, busId: 'bus_dialogue' },
        { buffer: pcmMus, busId: 'bus_music' },
        { buffer: pcmSfx, busId: 'bus_sfx' },
      ],
      reloaded.audioBuses!,
      reloaded.settings
    );

    // 1. Muted SFX bus (3200 Hz) must be completely absent (< -50 dB)
    const ffSfx3200 = measureToneMagnitudeDb(exportedPcm, 3200, { startSec: 0.3, endSec: 1.5 });
    const cpuSfx3200 = measureToneMagnitudeDb(cpuMix, 3200, { startSec: 0.3, endSec: 1.5 });
    expect(ffSfx3200).toBeLessThan(-48);
    expect(cpuSfx3200).toBeLessThan(-60);

    // 2. Dialogue bus panned hard Left (440 Hz strong on Left, silent on Right)
    //    and volume envelope decays from early window [0.15..0.45s] to late window [1.45..1.85s]
    const ffLeftEarly = channelRmsDb(exportedPcm, 0, 0.15, 0.45);
    const ffLeftLate = channelRmsDb(exportedPcm, 0, 1.45, 1.85);
    const cpuLeftEarly = channelRmsDb(cpuMix, 0, 0.15, 0.45);
    const cpuLeftLate = channelRmsDb(cpuMix, 0, 1.45, 1.85);
    const ffRightMid = channelRmsDb(exportedPcm, 1, 0.4, 1.4);
    const cpuRightMid = channelRmsDb(cpuMix, 1, 0.4, 1.4);

    // Verify 440 Hz only on Left and 1500 Hz only on Right
    const leftOnlyBuf: AudioBufferPcm = {
      sampleRate: SR,
      length: exportedPcm.length,
      channels: [exportedPcm.channels[0], exportedPcm.channels[0]],
    };
    const rightOnlyBuf: AudioBufferPcm = {
      sampleRate: SR,
      length: exportedPcm.length,
      channels: [exportedPcm.channels[1], exportedPcm.channels[1]],
    };
    expect(measureToneMagnitudeDb(leftOnlyBuf, 440, { startSec: 0.2, endSec: 0.6 })).toBeGreaterThan(-15);
    expect(measureToneMagnitudeDb(rightOnlyBuf, 440, { startSec: 0.2, endSec: 0.6 })).toBeLessThan(-42);
    expect(measureToneMagnitudeDb(rightOnlyBuf, 1500, { startSec: 0.2, endSec: 1.2 })).toBeGreaterThan(-22);
    expect(measureToneMagnitudeDb(leftOnlyBuf, 1500, { startSec: 0.2, endSec: 1.2 })).toBeLessThan(-42);

    // Envelope decay parity (early louder than late by > 6 dB in both CPU & FFmpeg)
    expect(ffLeftEarly - ffLeftLate).toBeGreaterThan(6);
    expect(Math.abs(ffLeftEarly - cpuLeftEarly)).toBeLessThan(1.2);
    expect(Math.abs(ffLeftLate - cpuLeftLate)).toBeLessThan(1.5);
    expect(Math.abs(ffRightMid - cpuRightMid)).toBeLessThan(1.2);

    // 3. Also verify animated PAN keyframe (-1 Left at t=0s -> +1 Right at t=1.6s) in real MP4 export
    let panProj = createEmptyProject({
      id: 'b4_pan_kf_proj',
      name: 'B4 Pan Keyframes',
      aspectRatio: '16:9',
      width: 320,
      height: 180,
      fps: 24,
    });
    panProj = { ...panProj, media: [t1Asset] };
    const pTrack = panProj.tracks.find((t) => t.type === 'audio')!;
    const pClipRes = addClipFromAssetToProject(panProj, pTrack.id, t1Asset, 0);
    panProj = pClipRes.project;
    panProj = upsertClipKeyframe(panProj, pClipRes.clip.id, 'pan', 0, -1, 'linear');
    panProj = upsertClipKeyframe(panProj, pClipRes.clip.id, 'pan', 1.6, 1, 'linear');
    panProj = updateClipInProject(panProj, pClipRes.clip.id, { volume: 1 });
    await createStoredProject(panProj, projRoot);
    const panProjDir = resolveProjectDir(panProj.id, projRoot);
    await writePcmAsFloatWav(pcmDlg, resolveWithin(panProjDir, 'media', 'dialogue.wav'));

    const panMp4 = path.join(tmpRoot, 'b4_pan_kf.mp4');
    const panBuild = buildFfmpegArgsForProject(panProj, panProjDir, exportSettings, panMp4);
    await execFileAsync('ffmpeg', panBuild.args);
    const panOut = await decodeMediaAudioToPcm(panMp4, tmpRoot, 'b4_pan_kf');

    const earlyL = channelRmsDb(panOut, 0, 0.05, 0.25);
    const earlyR = channelRmsDb(panOut, 1, 0.05, 0.25);
    const lateL = channelRmsDb(panOut, 0, 1.55, 1.85);
    const lateR = channelRmsDb(panOut, 1, 1.55, 1.85);

    summaryRows.push(
      `Bus Routing + Envelopes MP4: L_early=${ffLeftEarly.toFixed(1)}->L_late=${ffLeftLate.toFixed(1)} dB (CPU ${cpuLeftEarly.toFixed(1)}->${cpuLeftLate.toFixed(1)}), R=${ffRightMid.toFixed(1)} dB (CPU ${cpuRightMid.toFixed(1)}), MutedSFX=${ffSfx3200.toFixed(1)} dB | PanKF Early(L/R)=${earlyL.toFixed(1)}/${earlyR.toFixed(1)} -> Late(L/R)=${lateL.toFixed(1)}/${lateR.toFixed(1)} dB`
    );

    expect(earlyL).toBeGreaterThan(earlyR + 8);
    expect(lateR).toBeGreaterThan(lateL + 8);
  });
});

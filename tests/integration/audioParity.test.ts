import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addClipFromAssetToProject,
  addTrackToProject,
  createEmptyProject,
  defaultAudioProcessing,
  updateClipInProject,
  updateTrackInProject,
} from '../../src/core/editing/commands';
import {
  normalizeAudioProcessing,
  type EvaluatedAudioProcessing,
} from '../../src/core/editing/evaluation';
import {
  AUDIO_OPERATOR_REGISTRY,
  buildAutoDuckingFfmpegFilter,
  buildClipAudioFfmpegChain,
  buildMasterBusLimiterFfmpegFilter,
  computeAudioParityMetrics,
  dbToLinear,
  decodeInterleavedF32Stereo,
  encodeInterleavedF32Stereo,
  generateImpulsePcm,
  generateMultiTonePcm,
  generateSinePcm,
  measureImpulsePeakSampleIndex,
  measureToneMagnitudeDb,
  mixMasterBusPcm,
  processClipAudioReferencePcm,
  type AudioBufferPcm,
} from '../../src/core/operators';
import type {
  AudioProcessingConfig,
  ExportSettings,
  MediaAsset,
  NarrativeProject,
  TimelineClip,
} from '../../src/core/types';
import { buildFfmpegArgsForProject } from '../../src/server/media/ffmpegEngine';
import { resolveProjectDir, resolveWithin } from '../../src/server/security/paths';
import { createStoredProject } from '../../src/server/storage/projectStorage';

const execFileAsync = promisify(execFile);

const SR = 48000;

/**
 * Documented numerical tolerances for CPU/Web-Audio reference vs real FFmpeg 4.4.2 audio parity.
 */
const AUDIO_PARITY_MARGINS = {
  eqRmsDb: 0.8,
  eqPeakDb: 1.0,
  eqFreqBinDb: 0.8,
  compressorRmsDb: 1.2,
  compressorPeakDb: 1.2,
  limiterRmsDb: 1.0,
  limiterPeakDb: 1.0,
  duckingRmsDb: 1.5,
  /** Two causal alimiter stages in series (clip + master, 2 ms lookahead each = ~4 ms theoretical) */
  rawFilterLatencyMs: 5.0,
  mp4SyncLatencyMs: 30,
} as const;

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

async function runFfmpegAudioFilterToPcm(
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
  const rawOut = path.join(tmpDir, `${tag}_decoded.f32`);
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

describe('Fase A5 — Paridad de Audio CPU/Web Audio ↔ FFmpeg Real (señales sintéticas)', () => {
  let tmpRoot = '';
  const summaryRows: string[] = [];

  beforeAll(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'narrative-audio-parity-'));
  });

  afterAll(async () => {
    if (summaryRows.length > 0) {
      console.log('\n[A5 Audio Parity Summary]\n' + summaryRows.join('\n'));
    }
    if (tmpRoot) {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('HPF + EQ de 3 bandas (120 Hz / 1 kHz / 8 kHz): paridad de RMS, pico y respuesta en frecuencia', async () => {
    const multiTone = generateMultiTonePcm(
      [
        { frequencyHz: 60, amplitude: 0.18 },
        { frequencyHz: 120, amplitude: 0.18 },
        { frequencyHz: 1000, amplitude: 0.18 },
        { frequencyHz: 8000, amplitude: 0.18 },
      ],
      2.0,
      SR
    );
    const inWav = path.join(tmpRoot, 'multitone.wav');
    await writePcmAsFloatWav(multiTone, inWav);

    const dsp = evalDsp({
      highPassHz: 180,
      eqLowDb: 6,
      eqMidDb: -6,
      eqHighDb: 5,
    });

    const cpuOut = processClipAudioReferencePcm(multiTone, dsp, 1.0);
    const ffChain = buildClipAudioFfmpegChain(dsp).join(',');
    const ffOut = await runFfmpegAudioFilterToPcm(
      [inWav],
      `[0:a]${ffChain}[out]`,
      '[out]',
      tmpRoot,
      'eq_hpf'
    );

    const mCpu = computeAudioParityMetrics(cpuOut, { startSec: 0.3, endSec: 1.7 });
    const mFf = computeAudioParityMetrics(ffOut, { startSec: 0.3, endSec: 1.7 });
    const rmsDiff = Math.abs(mCpu.rmsDb - mFf.rmsDb);
    const peakDiff = Math.abs(mCpu.peakDb - mFf.peakDb);

    expect(rmsDiff).toBeLessThanOrEqual(AUDIO_PARITY_MARGINS.eqRmsDb);
    expect(peakDiff).toBeLessThanOrEqual(AUDIO_PARITY_MARGINS.eqPeakDb);

    // Check frequency response at each synthetic tone (steady state 0.4s..1.4s)
    const freqDiffs: string[] = [];
    for (const freq of [60, 120, 1000, 8000]) {
      const cpuMag = measureToneMagnitudeDb(cpuOut, freq, { startSec: 0.4, endSec: 1.4 });
      const ffMag = measureToneMagnitudeDb(ffOut, freq, { startSec: 0.4, endSec: 1.4 });
      const d = Math.abs(cpuMag - ffMag);
      freqDiffs.push(`${freq}Hz:${d.toFixed(2)}dB`);
      expect(d).toBeLessThanOrEqual(AUDIO_PARITY_MARGINS.eqFreqBinDb);
    }

    // Confirm HPF @ 180 Hz actually attenuated 60 Hz strongly relative to 8 kHz boost
    const ff60 = measureToneMagnitudeDb(ffOut, 60, { startSec: 0.4, endSec: 1.4 });
    const ff8k = measureToneMagnitudeDb(ffOut, 8000, { startSec: 0.4, endSec: 1.4 });
    expect(ff8k - ff60).toBeGreaterThan(20);

    summaryRows.push(
      `HPF+EQ3: ΔRMS=${rmsDiff.toFixed(3)}dB ΔPeak=${peakDiff.toFixed(3)}dB [${freqDiffs.join(', ')}]`
    );
  });

  it('Compresor RMS (-18 dBFS, 4:1): paridad de nivel RMS y pico entre CPU y FFmpeg', async () => {
    const hotTone = generateSinePcm(1000, 2.0, dbToLinear(-6), SR);
    const inWav = path.join(tmpRoot, 'comp_in.wav');
    await writePcmAsFloatWav(hotTone, inWav);

    const dsp = evalDsp({
      compressorEnabled: true,
      compressorThresholdDb: -18,
      compressorRatio: 4,
    });

    const cpuOut = processClipAudioReferencePcm(hotTone, dsp, 1.0);
    const ffChain = buildClipAudioFfmpegChain(dsp).join(',');
    const ffOut = await runFfmpegAudioFilterToPcm(
      [inWav],
      `[0:a]${ffChain}[out]`,
      '[out]',
      tmpRoot,
      'comp'
    );

    const mIn = computeAudioParityMetrics(hotTone, { startSec: 0.4, endSec: 1.6 });
    const mCpu = computeAudioParityMetrics(cpuOut, { startSec: 0.4, endSec: 1.6 });
    const mFf = computeAudioParityMetrics(ffOut, { startSec: 0.4, endSec: 1.6 });
    const rmsDiff = Math.abs(mCpu.rmsDb - mFf.rmsDb);
    const peakDiff = Math.abs(mCpu.peakDb - mFf.peakDb);

    // Both must compress by > 6 dB
    expect(mIn.rmsDb - mCpu.rmsDb).toBeGreaterThan(6);
    expect(mIn.rmsDb - mFf.rmsDb).toBeGreaterThan(6);
    expect(rmsDiff).toBeLessThanOrEqual(AUDIO_PARITY_MARGINS.compressorRmsDb);
    expect(peakDiff).toBeLessThanOrEqual(AUDIO_PARITY_MARGINS.compressorPeakDb);

    summaryRows.push(
      `Compressor(-18dB/4:1): CPU=${mCpu.rmsDb.toFixed(2)}dB FFmpeg=${mFf.rmsDb.toFixed(2)}dB ΔRMS=${rmsDiff.toFixed(3)}dB ΔPeak=${peakDiff.toFixed(3)}dB`
    );
  });

  it('Limitador de clip (-0.5 dBFS, level=0): evita clipping en sobrecarga y no aplica auto-makeup oculto en señal suave', async () => {
    const overdrive = generateSinePcm(1000, 1.2, 1.5, SR);
    const quiet = generateSinePcm(1000, 1.2, dbToLinear(-18), SR);
    const hotWav = path.join(tmpRoot, 'lim_hot.wav');
    const quietWav = path.join(tmpRoot, 'lim_quiet.wav');
    await writePcmAsFloatWav(overdrive, hotWav);
    await writePcmAsFloatWav(quiet, quietWav);

    const dsp = evalDsp({ limiterEnabled: true });
    const ffChain = buildClipAudioFfmpegChain(dsp).join(',');

    // 1. Overdrive test
    const cpuHot = processClipAudioReferencePcm(overdrive, dsp, 1.0);
    const ffHot = await runFfmpegAudioFilterToPcm(
      [hotWav],
      `[0:a]${ffChain}[out]`,
      '[out]',
      tmpRoot,
      'lim_hot'
    );
    const mCpuHot = computeAudioParityMetrics(cpuHot, { startSec: 0.2, endSec: 1.0 });
    const mFfHot = computeAudioParityMetrics(ffHot, { startSec: 0.2, endSec: 1.0 });
    const rmsDiff = Math.abs(mCpuHot.rmsDb - mFfHot.rmsDb);
    const peakDiff = Math.abs(mCpuHot.peakDb - mFfHot.peakDb);

    expect(mCpuHot.clippedSamples).toBe(0);
    expect(mFfHot.clippedSamples).toBe(0);
    expect(mFfHot.peakLinear).toBeLessThanOrEqual(0.96);
    expect(rmsDiff).toBeLessThanOrEqual(AUDIO_PARITY_MARGINS.limiterRmsDb);
    expect(peakDiff).toBeLessThanOrEqual(AUDIO_PARITY_MARGINS.limiterPeakDb);

    // 2. Quiet signal must NOT be boosted (proves level=0 disables FFmpeg alimiter auto-makeup)
    const ffQuiet = await runFfmpegAudioFilterToPcm(
      [quietWav],
      `[0:a]${ffChain}[out]`,
      '[out]',
      tmpRoot,
      'lim_quiet'
    );
    const mQuietIn = computeAudioParityMetrics(quiet, { startSec: 0.2, endSec: 1.0 });
    const mQuietOut = computeAudioParityMetrics(ffQuiet, { startSec: 0.2, endSec: 1.0 });
    const quietDelta = Math.abs(mQuietIn.rmsDb - mQuietOut.rmsDb);
    expect(quietDelta).toBeLessThanOrEqual(0.2);

    summaryRows.push(
      `Limiter(-0.5dBFS): ΔRMS=${rmsDiff.toFixed(3)}dB ΔPeak=${peakDiff.toFixed(3)}dB FFPeak=${mFfHot.peakLinear.toFixed(4)} QuietΔ=${quietDelta.toFixed(3)}dB`
    );
  });

  it('Auto-Ducking editable (umbral, ratio, ataque, liberación): paridad CPU ↔ FFmpeg y efecto real en exportación de proyecto', async () => {
    const bgTone = generateSinePcm(300, 2.0, dbToLinear(-8), SR);
    const fgTone = generateSinePcm(1000, 2.0, dbToLinear(-6), SR);
    // Gate foreground tone so dialogue occurs strictly in [0.5s, 1.5s]
    for (let i = 0; i < fgTone.length; i++) {
      const t = i / SR;
      if (t < 0.5 || t > 1.5) {
        fgTone.channels[0][i] = 0;
        fgTone.channels[1][i] = 0;
      }
    }

    const bgWav = path.join(tmpRoot, 'duck_bg.wav');
    const fgWav = path.join(tmpRoot, 'duck_fg.wav');
    await writePcmAsFloatWav(bgTone, bgWav);
    await writePcmAsFloatWav(fgTone, fgWav);

    const gentleCfg: AudioProcessingConfig = {
      ...defaultAudioProcessing(),
      autoDucking: true,
      duckingThresholdDb: -16,
      duckingRatio: 2,
      duckingAttackMs: 40,
      duckingReleaseMs: 300,
    };
    const aggressiveCfg: AudioProcessingConfig = {
      ...defaultAudioProcessing(),
      autoDucking: true,
      duckingThresholdDb: -34,
      duckingRatio: 10,
      duckingAttackMs: 10,
      duckingReleaseMs: 150,
    };

    const aggEval = evalDsp(aggressiveCfg);

    // A. Direct sidechain parity CPU vs FFmpeg for aggressive settings
    const cpuDucked = processClipAudioReferencePcm(bgTone, aggEval, 1.0, fgTone);
    const ffDucked = await runFfmpegAudioFilterToPcm(
      [bgWav, fgWav],
      `[0:a][1:a]${buildAutoDuckingFfmpegFilter(aggEval)}[out]`,
      '[out]',
      tmpRoot,
      'duck_direct'
    );
    const mCpuDuck = computeAudioParityMetrics(cpuDucked, { startSec: 0.7, endSec: 1.3 });
    const mFfDuck = computeAudioParityMetrics(ffDucked, { startSec: 0.7, endSec: 1.3 });
    const duckDiff = Math.abs(mCpuDuck.rmsDb - mFfDuck.rmsDb);
    expect(duckDiff).toBeLessThanOrEqual(AUDIO_PARITY_MARGINS.duckingRmsDb);

    // B. Full project export via buildFfmpegArgsForProject comparing gentle vs aggressive configs
    const baseProject = createEmptyProject({
      id: 'duck_exp_01',
      name: 'DuckExport',
      aspectRatio: '16:9',
      width: 160,
      height: 120,
      fps: 24,
    });
    await createStoredProject(baseProject, tmpRoot);
    const projectDir = resolveProjectDir(baseProject.id, tmpRoot);
    await fs.copyFile(bgWav, resolveWithin(projectDir, 'media', 'bg.wav'));
    await fs.copyFile(fgWav, resolveWithin(projectDir, 'media', 'fg.wav'));

    const bgAsset: MediaAsset = {
      id: 'm_bg',
      name: 'bg.wav',
      originalName: 'bg.wav',
      relativePath: 'media/bg.wav',
      kind: 'audio',
      mimeType: 'audio/wav',
      sizeBytes: 1000,
      durationSec: 2.0,
      hasVideo: false,
      hasAudio: true,
      sampleRate: SR,
      channels: 2,
      createdAt: new Date().toISOString(),
    };
    const fgAsset: MediaAsset = {
      ...bgAsset,
      id: 'm_fg',
      name: 'fg.wav',
      originalName: 'fg.wav',
      relativePath: 'media/fg.wav',
    };

    const runProjectExport = async (
      dspCfg: AudioProcessingConfig,
      tag: string
    ): Promise<{ filterComplex: string; bg300HzDbDuringDialogue: number }> => {
      let proj: NarrativeProject = { ...baseProject, media: [bgAsset, fgAsset] };
      const a1 = proj.tracks.find((t) => t.type === 'audio')!;
      const addedTrack = addTrackToProject(proj, 'audio', 'Audio 2');
      proj = addedTrack.project;
      const a2 = addedTrack.track;

      const c1 = addClipFromAssetToProject(proj, a1.id, bgAsset, 0);
      proj = c1.project;
      const c2 = addClipFromAssetToProject(proj, a2.id, fgAsset, 0);
      proj = c2.project;
      proj = updateClipInProject(proj, c1.clip.id, {
        audioProcessing: dspCfg,
      });

      const outMp4 = path.join(tmpRoot, `${tag}.mp4`);
      const exportSettings: ExportSettings = {
        filename: `${tag}.mp4`,
        container: 'mp4',
        videoCodec: 'libx264',
        width: 160,
        height: 120,
        fps: 24,
        quality: 'fast',
        audioBitrateKbps: 192,
      };
      const { args } = buildFfmpegArgsForProject(proj, projectDir, exportSettings, outMp4);
      const fcIdx = args.indexOf('-filter_complex');
      const filterComplex = args[fcIdx + 1] ?? '';

      await execFileAsync('ffmpeg', args);
      const decoded = await decodeMediaAudioToPcm(outMp4, tmpRoot, tag);
      const bg300HzDbDuringDialogue = measureToneMagnitudeDb(decoded, 300, {
        startSec: 0.75,
        endSec: 1.35,
      });
      return { filterComplex, bg300HzDbDuringDialogue };
    };

    const resGentle = await runProjectExport(gentleCfg, 'duck_gentle');
    const resAgg = await runProjectExport(aggressiveCfg, 'duck_agg');

    expect(resGentle.filterComplex).toContain('ratio=2.00:attack=40.0:release=300.0');
    expect(resAgg.filterComplex).toContain('ratio=10.00:attack=10.0:release=150.0');
    // Aggressive editable ducking must attenuate the 300 Hz music track significantly more than gentle
    const editableDiffDb = resGentle.bg300HzDbDuringDialogue - resAgg.bg300HzDbDuringDialogue;
    expect(editableDiffDb).toBeGreaterThan(4);

    summaryRows.push(
      `AutoDucking: CPUvsFFmpeg ΔRMS=${duckDiff.toFixed(3)}dB | MP4 Gentle=${resGentle.bg300HzDbDuringDialogue.toFixed(2)}dB vs Aggr=${resAgg.bg300HzDbDuringDialogue.toFixed(2)}dB (Δ=${editableDiffDb.toFixed(2)}dB)`
    );
  }, 30000);

  it('Prevención de clipping en bus maestro: ninguna suma multipista ni EQ extremo rompe el techo maestro', async () => {
    const rawTone = generateSinePcm(440, 1.5, 0.85, SR);
    const toneWav = path.join(tmpRoot, 'hot_master_src.wav');
    await writePcmAsFloatWav(rawTone, toneWav);

    const baseProject = createEmptyProject({
      id: 'master_clip_01',
      name: 'MasterClipTest',
      aspectRatio: '16:9',
      width: 160,
      height: 120,
      fps: 24,
    });
    await createStoredProject(baseProject, tmpRoot);
    const projectDir = resolveProjectDir(baseProject.id, tmpRoot);
    await fs.copyFile(toneWav, resolveWithin(projectDir, 'media', 'hot.wav'));

    const hotAsset: MediaAsset = {
      id: 'm_hot',
      name: 'hot.wav',
      originalName: 'hot.wav',
      relativePath: 'media/hot.wav',
      kind: 'audio',
      mimeType: 'audio/wav',
      sizeBytes: 1000,
      durationSec: 1.5,
      hasVideo: false,
      hasAudio: true,
      sampleRate: SR,
      channels: 2,
      createdAt: new Date().toISOString(),
    };

    let proj: NarrativeProject = {
      ...baseProject,
      media: [hotAsset],
      settings: {
        ...baseProject.settings,
        masterLimiterEnabled: true,
        masterLimiterCeilingDb: -0.5,
      },
    };

    // Create 3 simultaneous audio tracks, each boosted to 2.0x track volume, 2.0x clip volume, +12 dB EQ, NO clip limiter
    proj = addTrackToProject(proj, 'audio', 'Audio 2').project;
    proj = addTrackToProject(proj, 'audio', 'Audio 3').project;
    const audioTracks = proj.tracks.filter((t) => t.type === 'audio');
    for (const tr of audioTracks) {
      proj = updateTrackInProject(proj, tr.id, { volume: 2.0 });
      const added = addClipFromAssetToProject(proj, tr.id, hotAsset, 0);
      proj = added.project;
      proj = updateClipInProject(proj, added.clip.id, {
        volume: 2.0,
        audioProcessing: {
          ...defaultAudioProcessing(),
          eqLowDb: 12,
          eqMidDb: 12,
          eqHighDb: 12,
          limiterEnabled: false,
        },
      });
    }

    const outMp4 = path.join(tmpRoot, 'master_protected.mp4');
    const exportSettings: ExportSettings = {
      filename: 'master_protected.mp4',
      container: 'mp4',
      videoCodec: 'libx264',
      width: 160,
      height: 120,
      fps: 24,
      quality: 'fast',
      audioBitrateKbps: 192,
    };

    const { args } = buildFfmpegArgsForProject(proj, projectDir, exportSettings, outMp4);
    const fcIdx = args.indexOf('-filter_complex');
    const filterComplex = args[fcIdx + 1] ?? '';

    const expectedMasterLim = buildMasterBusLimiterFfmpegFilter(proj.settings)!;
    expect(filterComplex).toContain(`${expectedMasterLim}[aout]`);

    // 1. Verify raw PCM output directly from the exact filtergraph (zero clipping, peak <= -0.5 dBFS)
    const rawClipWav = resolveWithin(projectDir, 'media', 'hot.wav');
    const rawMasterPcm = await runFfmpegAudioFilterToPcm(
      [rawClipWav, rawClipWav, rawClipWav],
      `[0:a]volume=4.0,equalizer=f=120:t=q:w=1:g=12,equalizer=f=1000:t=q:w=1:g=12[a0];` +
        `[1:a]volume=4.0,equalizer=f=120:t=q:w=1:g=12,equalizer=f=1000:t=q:w=1:g=12[a1];` +
        `[2:a]volume=4.0,equalizer=f=120:t=q:w=1:g=12,equalizer=f=1000:t=q:w=1:g=12[a2];` +
        `[a0][a1][a2]amix=inputs=3:duration=longest:normalize=0,${expectedMasterLim}[out]`,
      '[out]',
      tmpRoot,
      'master_raw'
    );
    const mRawMaster = computeAudioParityMetrics(rawMasterPcm, { startSec: 0.1, endSec: 1.4 });
    expect(mRawMaster.clippedSamples).toBe(0);
    expect(mRawMaster.peakLinear).toBeLessThanOrEqual(dbToLinear(-0.5) + 0.01);

    // 2. Verify full MP4 export decoded audio never clips
    await execFileAsync('ffmpeg', args);
    const mp4Pcm = await decodeMediaAudioToPcm(outMp4, tmpRoot, 'master_mp4');
    const mMp4 = computeAudioParityMetrics(mp4Pcm, { startSec: 0.1, endSec: 1.4 });
    expect(mMp4.clippedSamples).toBe(0);
    expect(mMp4.peakLinear).toBeLessThan(0.995);

    // 3. Verify CPU reference mixMasterBusPcm matches protection invariant
    const hotEval = evalDsp({ eqLowDb: 12, eqMidDb: 12, eqHighDb: 12 });
    const cpuTracks = [rawTone, rawTone, rawTone].map((t) =>
      processClipAudioReferencePcm(t, hotEval, 4.0)
    );
    const cpuMaster = mixMasterBusPcm(cpuTracks, proj.settings);
    const mCpuMaster = computeAudioParityMetrics(cpuMaster, { startSec: 0.1, endSec: 1.4 });
    expect(mCpuMaster.clippedSamples).toBe(0);
    expect(mCpuMaster.peakLinear).toBeLessThanOrEqual(dbToLinear(-0.5) + 1e-4);

    summaryRows.push(
      `MasterBusAntiClip(3x4x+12dB): RawFFPeak=${mRawMaster.peakLinear.toFixed(4)} MP4Peak=${mMp4.peakLinear.toFixed(4)} CPUPeak=${mCpuMaster.peakLinear.toFixed(4)} clipped=0`
    );
  }, 30000);

  it('Sincronización y latencia sobre impulso sintético conocido (t = 0.500s)', async () => {
    const impulse = generateImpulsePcm(0.5, 1.2, 0.75, SR);
    const impWav = path.join(tmpRoot, 'impulse.wav');
    await writePcmAsFloatWav(impulse, impWav);

    const dsp = evalDsp({
      highPassHz: 80,
      eqMidDb: 2,
      compressorEnabled: true,
      compressorThresholdDb: -18,
      compressorRatio: 3,
      limiterEnabled: true,
    });

    const cpuOut = mixMasterBusPcm([processClipAudioReferencePcm(impulse, dsp, 1.0)], {
      masterLimiterEnabled: true,
      masterLimiterCeilingDb: -0.5,
    });
    const ffChain = [
      ...buildClipAudioFfmpegChain(dsp),
      buildMasterBusLimiterFfmpegFilter({
        masterLimiterEnabled: true,
        masterLimiterCeilingDb: -0.5,
      })!,
    ].join(',');
    const ffOut = await runFfmpegAudioFilterToPcm(
      [impWav],
      `[0:a]${ffChain}[out]`,
      '[out]',
      tmpRoot,
      'impulse_raw'
    );

    const expectedIdx = Math.round(0.5 * SR);
    const cpuIdx = measureImpulsePeakSampleIndex(cpuOut);
    const ffIdx = measureImpulsePeakSampleIndex(ffOut);

    const cpuLatencyMs = (Math.abs(cpuIdx - expectedIdx) / SR) * 1000;
    const ffLatencyMs = (Math.abs(ffIdx - expectedIdx) / SR) * 1000;
    const diffLatencyMs = (Math.abs(ffIdx - cpuIdx) / SR) * 1000;

    expect(cpuLatencyMs).toBeLessThanOrEqual(AUDIO_PARITY_MARGINS.rawFilterLatencyMs);
    expect(ffLatencyMs).toBeLessThanOrEqual(AUDIO_PARITY_MARGINS.rawFilterLatencyMs);
    expect(diffLatencyMs).toBeLessThanOrEqual(AUDIO_PARITY_MARGINS.rawFilterLatencyMs);

    // Verify full MP4 export timeline synchronization for a clip delayed to startSec = 0.500s
    const startImpulse = generateImpulsePcm(0.05, 0.5, 0.75, SR);
    const startImpWav = path.join(tmpRoot, 'start_imp.wav');
    await writePcmAsFloatWav(startImpulse, startImpWav);

    const syncProj = createEmptyProject({
      id: 'audio_sync_01',
      name: 'AudioSync',
      aspectRatio: '16:9',
      width: 160,
      height: 120,
      fps: 24,
    });
    await createStoredProject(syncProj, tmpRoot);
    const projectDir = resolveProjectDir(syncProj.id, tmpRoot);
    await fs.copyFile(startImpWav, resolveWithin(projectDir, 'media', 'imp.wav'));

    const impAsset: MediaAsset = {
      id: 'm_imp',
      name: 'imp.wav',
      originalName: 'imp.wav',
      relativePath: 'media/imp.wav',
      kind: 'audio',
      mimeType: 'audio/wav',
      sizeBytes: 1000,
      durationSec: 0.5,
      hasVideo: false,
      hasAudio: true,
      sampleRate: SR,
      channels: 2,
      createdAt: new Date().toISOString(),
    };
    let proj: NarrativeProject = { ...syncProj, media: [impAsset] };
    const aTrack = proj.tracks.find((t) => t.type === 'audio')!;
    proj = addClipFromAssetToProject(proj, aTrack.id, impAsset, 0.5).project;

    const outMp4 = path.join(tmpRoot, 'sync_test.mp4');
    const { args } = buildFfmpegArgsForProject(
      proj,
      projectDir,
      {
        filename: 'sync_test.mp4',
        container: 'mp4',
        videoCodec: 'libx264',
        width: 160,
        height: 120,
        fps: 24,
        quality: 'fast',
        audioBitrateKbps: 192,
      },
      outMp4
    );
    await execFileAsync('ffmpeg', args);
    const decoded = await decodeMediaAudioToPcm(outMp4, tmpRoot, 'sync_mp4');
    const mp4PeakIdx = measureImpulsePeakSampleIndex(decoded);
    const expectedMp4Sec = 0.55; // clip.startSec (0.50) + impulse offset (0.05)
    const actualMp4Sec = mp4PeakIdx / SR;
    const mp4LatencyMs = Math.abs(actualMp4Sec - expectedMp4Sec) * 1000;
    expect(mp4LatencyMs).toBeLessThanOrEqual(AUDIO_PARITY_MARGINS.mp4SyncLatencyMs);

    summaryRows.push(
      `ImpulseSync: RawCPU=${cpuLatencyMs.toFixed(2)}ms RawFF=${ffLatencyMs.toFixed(2)}ms Δ=${diffLatencyMs.toFixed(2)}ms | MP4StartSync=${mp4LatencyMs.toFixed(2)}ms`
    );

    // Ensure registry metadata remains consistent for denoise disclosure
    expect(AUDIO_OPERATOR_REGISTRY.audio_denoise.previewApproximation).toBe(true);
  }, 30000);
});

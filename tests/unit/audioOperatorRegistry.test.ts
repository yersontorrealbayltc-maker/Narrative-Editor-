import { describe, expect, it } from 'vitest';
import {
  addAudioBusToProject,
  addClipFromAssetToProject,
  assignTrackAudioBus,
  createEmptyProject,
  defaultAudioProcessing,
  getProjectAudioBuses,
  removeAudioBusFromProject,
  updateAudioBusInProject,
  updateClipInProject,
} from '../../src/core/editing/commands';
import {
  evaluateAutoDuckingGainFactor,
  isAudioBusAudible,
  normalizeAudioProcessing,
  type EvaluatedAudioProcessing,
} from '../../src/core/editing/evaluation';
import {
  applyBrickwallLimiterPcm,
  applySidechainDuckingPcm,
  AUDIO_EQ_FREQUENCIES_HZ,
  AUDIO_OPERATOR_PIPELINE_ORDER,
  AUDIO_OPERATOR_REGISTRY,
  buildAutoDuckingFfmpegFilter,
  buildClipAudioFfmpegChain,
  buildClipWebAudioParams,
  buildMasterBusLimiterFfmpegFilter,
  buildMasterWebAudioLimiterSpec,
  computeAudioParityMetrics,
  computeLogSpectrumBands,
  computeStereoPanGains,
  dbToLinear,
  DEFAULT_MASTER_LIMITER_CEILING_DB,
  generateSinePcm,
  getAudioOperator,
  listAudioOperators,
  measureAudioLoudness,
  measureStereoPhaseCorrelation,
  measureTruePeakDbtp,
  mixMasterBusPcm,
  processClipAudioReferencePcm,
} from '../../src/core/operators';
import type { AudioProcessingConfig, MediaAsset, TimelineClip } from '../../src/core/types';
import { validateNarrativeProject } from '../../src/core/validation';

function evalDsp(cfg: Partial<AudioProcessingConfig>): EvaluatedAudioProcessing {
  return normalizeAudioProcessing({
    audioProcessing: {
      ...defaultAudioProcessing(),
      ...cfg,
    },
  } as TimelineClip);
}

describe('Fases A5 y B4 — Registro Unificado de Operadores de Audio y Modelo', () => {
  it('declara los 15 operadores canónicos de audio con puertos tipados, validadores y compiladores FFmpeg', () => {
    const ops = listAudioOperators();
    expect(ops.map((o) => o.id)).toEqual([...AUDIO_OPERATOR_PIPELINE_ORDER]);
    expect(ops.length).toBe(15);

    for (const op of ops) {
      expect(op.category).toBe('audio');
      expect(op.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(op.inputs.length).toBeGreaterThanOrEqual(1);
      expect(op.inputs.every((p) => p.dataType === 'audio')).toBe(true);
      expect(op.outputs.length).toBe(1);
      expect(op.outputs[0].dataType).toBe('audio');
      expect(op.validateParams(op.defaultParams)).toEqual([]);
      expect(getAudioOperator(op.id)).toBe(op);
    }

    // Auto-ducking must expose explicit foreground sidechain input port
    const duckOp = AUDIO_OPERATOR_REGISTRY.audio_auto_ducking;
    expect(duckOp.inputs.map((p) => p.name)).toEqual(['in', 'sidechain']);

    // Denoise must transparently disclose preview approximation
    const denoiseOp = AUDIO_OPERATOR_REGISTRY.audio_denoise;
    expect(denoiseOp.previewApproximation).toBe(true);
    expect(denoiseOp.approximationNote).toBeTruthy();
  });

  it('valida rangos de parámetros en el registro de audio y rechaza valores inválidos', () => {
    expect(
      AUDIO_OPERATOR_REGISTRY.audio_auto_ducking.validateParams({
        enabled: true,
        thresholdDb: -80,
        ratio: 50,
        attackMs: 0,
        releaseMs: 5000,
      }).length
    ).toBe(4);

    expect(
      AUDIO_OPERATOR_REGISTRY.audio_master_limiter.validateParams({
        enabled: true,
        ceilingDb: 2,
      }).length
    ).toBe(1);
  });

  it('unifica Web Audio y FFmpeg: EQ peaking 120/1000/8000 Hz, alimiter sin auto-makeup y bus maestro -0.5 dBFS', () => {
    const dsp = evalDsp({
      highPassHz: 120,
      eqLowDb: 4,
      eqMidDb: -3,
      eqHighDb: 2.5,
      compressorEnabled: true,
      compressorThresholdDb: -18,
      compressorRatio: 4,
      limiterEnabled: true,
      autoDucking: true,
      duckingThresholdDb: -32,
      duckingRatio: 8,
      duckingAttackMs: 15,
      duckingReleaseMs: 320,
    });

    const webSpec = buildClipWebAudioParams(dsp, 1.25, false);
    expect(webSpec.clipGainLinear).toBeCloseTo(1.25, 5);
    expect(webSpec.eqLowHz).toBe(AUDIO_EQ_FREQUENCIES_HZ.low);
    expect(webSpec.eqMidHz).toBe(AUDIO_EQ_FREQUENCIES_HZ.mid);
    expect(webSpec.eqHighHz).toBe(AUDIO_EQ_FREQUENCIES_HZ.high);
    expect(webSpec.eqLowQ).toBe(1.0);
    expect(webSpec.eqHighQ).toBe(1.0);
    expect(webSpec.highPassQ).toBeCloseTo(Math.SQRT1_2, 5);
    expect(webSpec.duckingAttackSec).toBeCloseTo(0.015, 5);
    expect(webSpec.duckingReleaseSec).toBeCloseTo(0.32, 5);

    const bypassSpec = buildClipWebAudioParams(dsp, 0.8, true);
    expect(bypassSpec.clipGainLinear).toBeCloseTo(0.8, 5);
    expect(bypassSpec.eqLowDb).toBe(0);
    expect(bypassSpec.compressorRatio).toBe(1);
    expect(bypassSpec.limiterRatio).toBe(1);

    const ffChain = buildClipAudioFfmpegChain(dsp);
    expect(ffChain.join(',')).toContain('highpass=f=120:p=2');
    expect(ffChain.join(',')).toContain('equalizer=f=120:t=q:w=1:g=4.00');
    expect(ffChain.join(',')).toContain('equalizer=f=1000:t=q:w=1:g=-3.00');
    expect(ffChain.join(',')).toContain('equalizer=f=8000:t=q:w=1:g=2.50');
    expect(ffChain.join(',')).toContain('acompressor=');
    expect(ffChain.join(',')).toContain('alimiter=limit=');
    expect(ffChain.join(',')).toContain(':level=0:asc=0');

    const duckFilter = buildAutoDuckingFfmpegFilter(dsp);
    expect(duckFilter).toContain('sidechaincompress=');
    expect(duckFilter).toContain('ratio=8.00');
    expect(duckFilter).toContain('attack=15.0');
    expect(duckFilter).toContain('release=320.0');

    const masterFilter = buildMasterBusLimiterFfmpegFilter();
    expect(masterFilter).toContain('alimiter=limit=');
    expect(masterFilter).toContain(':level=0:asc=0');

    const masterWeb = buildMasterWebAudioLimiterSpec();
    expect(masterWeb.enabled).toBe(true);
    expect(masterWeb.ceilingDb).toBe(DEFAULT_MASTER_LIMITER_CEILING_DB);
    expect(masterWeb.ratio).toBe(20);
  });

  it('auto-ducking en evaluateAutoDuckingGainFactor responde dinámicamente a umbral y ratio del modelo (sin valor fijo 0.25)', () => {
    let project = createEmptyProject({
      id: 'duck_model_01',
      name: 'DuckModel',
      aspectRatio: '16:9',
      width: 320,
      height: 180,
      fps: 24,
    });
    const bgAsset: MediaAsset = {
      id: 'm_bg',
      name: 'bg.wav',
      originalName: 'bg.wav',
      relativePath: 'media/bg.wav',
      kind: 'audio',
      mimeType: 'audio/wav',
      sizeBytes: 1024,
      durationSec: 4,
      hasVideo: false,
      hasAudio: true,
      sampleRate: 48000,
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
    project = { ...project, media: [bgAsset, fgAsset] };
    const audioTrack = project.tracks.find((t) => t.type === 'audio')!;
    const vTrack = project.tracks.find((t) => t.type === 'video')!;

    const r1 = addClipFromAssetToProject(project, audioTrack.id, bgAsset, 0);
    project = r1.project;
    const bgClip = r1.clip;

    const r2 = addClipFromAssetToProject(project, vTrack.id, fgAsset, 0);
    project = r2.project;
    const fgClip = r2.clip;

    const gentleClip: TimelineClip = {
      ...bgClip,
      audioProcessing: {
        ...defaultAudioProcessing(),
        autoDucking: true,
        duckingThresholdDb: -18,
        duckingRatio: 2,
        duckingAttackMs: 40,
        duckingReleaseMs: 300,
      },
    };
    const aggressiveClip: TimelineClip = {
      ...bgClip,
      audioProcessing: {
        ...defaultAudioProcessing(),
        autoDucking: true,
        duckingThresholdDb: -36,
        duckingRatio: 10,
        duckingAttackMs: 10,
        duckingReleaseMs: 120,
      },
    };
    const highThresholdClip: TimelineClip = {
      ...bgClip,
      audioProcessing: {
        ...defaultAudioProcessing(),
        autoDucking: true,
        duckingThresholdDb: -4,
        duckingRatio: 8,
      },
    };

    const active = [
      { clip: fgClip, track: vTrack, localTimeSec: 1 },
      { clip: bgClip, track: audioTrack, localTimeSec: 1 },
    ];

    const gGentle = evaluateAutoDuckingGainFactor(gentleClip, active, project.tracks);
    const gAgg = evaluateAutoDuckingGainFactor(aggressiveClip, active, project.tracks);
    const gHighTh = evaluateAutoDuckingGainFactor(highThresholdClip, active, project.tracks);

    expect(gGentle).toBeLessThan(1);
    expect(gAgg).toBeLessThan(gGentle - 0.15);
    expect(gHighTh).toBe(1);
  });

  it('valida parámetros de auto-ducking y bus maestro en .narrative preservando retrocompatibilidad con proyectos antiguos', () => {
    let project = createEmptyProject({
      id: 'compat_aud_01',
      name: 'CompatAudio',
      aspectRatio: '16:9',
      width: 320,
      height: 180,
      fps: 24,
    });
    const asset: MediaAsset = {
      id: 'm1',
      name: 'voice.wav',
      originalName: 'voice.wav',
      relativePath: 'media/voice.wav',
      kind: 'audio',
      mimeType: 'audio/wav',
      sizeBytes: 512,
      durationSec: 2,
      hasVideo: false,
      hasAudio: true,
      createdAt: new Date().toISOString(),
    };
    project = { ...project, media: [asset] };
    const aTrack = project.tracks.find((t) => t.type === 'audio')!;
    const added = addClipFromAssetToProject(project, aTrack.id, asset, 0);
    project = added.project;
    const clipId = added.clip.id;

    // 1. Valid custom editable ducking & master ceiling
    const updated = {
      ...updateClipInProject(project, clipId, {
        audioProcessing: {
          ...defaultAudioProcessing(),
          autoDucking: true,
          duckingThresholdDb: -34,
          duckingRatio: 9,
          duckingAttackMs: 12,
          duckingReleaseMs: 420,
        },
      }),
      settings: {
        ...project.settings,
        masterLimiterEnabled: true,
        masterLimiterCeilingDb: -1.0,
      },
    };
    expect(validateNarrativeProject(updated).ok).toBe(true);

    // 2. Legacy project without ducking* or masterLimiter* fields remains 100% valid
    const legacy = JSON.parse(JSON.stringify(project));
    delete legacy.settings.masterLimiterEnabled;
    delete legacy.settings.masterLimiterCeilingDb;
    delete legacy.clips[0].audioProcessing;
    const legacyRes = validateNarrativeProject(legacy);
    expect(legacyRes.ok).toBe(true);
    expect(normalizeAudioProcessing(legacy.clips[0]).duckingThresholdDb).toBe(-28);

    // 3. Invalid out-of-range ducking / ceiling values are rejected cleanly
    const badDuck = JSON.parse(JSON.stringify(updated));
    badDuck.clips[0].audioProcessing.duckingRatio = 99;
    const badDuckRes = validateNarrativeProject(badDuck);
    expect(badDuckRes.ok).toBe(false);
    if (!badDuckRes.ok) {
      expect(badDuckRes.error).toContain('audioProcessing');
    }

    const badMaster = JSON.parse(JSON.stringify(updated));
    badMaster.settings.masterLimiterCeilingDb = 3.0;
    const badMasterRes = validateNarrativeProject(badMaster);
    expect(badMasterRes.ok).toBe(false);
    if (!badMasterRes.ok) {
      expect(badMasterRes.error).toContain('masterLimiterCeilingDb');
    }
  });

  it('el bus maestro CPU evita clipping incluso sumando 4 pistas saturadas con +12 dB de EQ y volumen 2.0×', () => {
    const dspHot = evalDsp({
      eqLowDb: 12,
      eqMidDb: 12,
      eqHighDb: 12,
      limiterEnabled: false,
    });
    const hotInputs = [120, 440, 1000, 3000].map((freq) => {
      const raw = generateSinePcm(freq, 0.5, 0.9, 48000);
      return processClipAudioReferencePcm(raw, dspHot, 2.0);
    });

    const mixed = mixMasterBusPcm(hotInputs, {
      masterLimiterEnabled: true,
      masterLimiterCeilingDb: -0.5,
    });
    const metrics = computeAudioParityMetrics(mixed);
    const ceilingLin = dbToLinear(-0.5);

    expect(metrics.clippedSamples).toBe(0);
    expect(metrics.peakLinear).toBeLessThanOrEqual(ceilingLin + 1e-4);
    expect(metrics.rmsLinear).toBeGreaterThan(0.2);
  });

  it('el limitador CPU no altera señales silenciosas y el sidechain responde a los parámetros editables', () => {
    const quiet = generateSinePcm(1000, 0.5, dbToLinear(-18), 48000);
    const limitedQuiet = applyBrickwallLimiterPcm(quiet, { ceilingDb: -0.5 });
    const mIn = computeAudioParityMetrics(quiet);
    const mOut = computeAudioParityMetrics(limitedQuiet);
    expect(Math.abs(mIn.rmsDb - mOut.rmsDb)).toBeLessThan(0.05);

    const bg = generateSinePcm(300, 1.0, 0.4, 48000);
    const sc = generateSinePcm(1000, 1.0, 0.5, 48000);
    const mild = applySidechainDuckingPcm(bg, sc, {
      thresholdDb: -16,
      ratio: 2,
      attackMs: 30,
      releaseMs: 250,
    });
    const strong = applySidechainDuckingPcm(bg, sc, {
      thresholdDb: -34,
      ratio: 10,
      attackMs: 10,
      releaseMs: 150,
    });
    const mMild = computeAudioParityMetrics(mild, { startSec: 0.3, endSec: 0.9 });
    const mStrong = computeAudioParityMetrics(strong, { startSec: 0.3, endSec: 0.9 });
    expect(mStrong.rmsDb).toBeLessThan(mMild.rmsDb - 6);
  });

  it('Fase B4: comandos y validación de buses de audio, paneo equal-power y medición LUFS/TruePeak/Fase/Espectro', () => {
    let project = createEmptyProject({
      id: 'b4_buses_unit',
      name: 'B4 Buses',
      aspectRatio: '16:9',
      width: 640,
      height: 360,
      fps: 24,
    });
    expect(getProjectAudioBuses(project).map((b) => b.id)).toEqual([
      'bus_dialogue',
      'bus_music',
      'bus_sfx',
    ]);

    const added = addAudioBusToProject(project, 'Foley');
    project = added.project;
    expect(project.audioBuses?.length).toBe(4);

    const aTrack = project.tracks.find((t) => t.type === 'audio')!;
    project = assignTrackAudioBus(project, aTrack.id, added.bus.id);
    expect(project.tracks.find((t) => t.id === aTrack.id)?.busId).toBe(added.bus.id);

    project = updateAudioBusInProject(project, added.bus.id, {
      volume: 1.25,
      pan: -0.5,
      solo: true,
      audioProcessing: { highPassHz: 90, compressorEnabled: true },
    });
    expect(validateNarrativeProject(project).ok).toBe(true);

    const buses = project.audioBuses!;
    const foleyBus = buses.find((b) => b.id === added.bus.id)!;
    const musicBus = buses.find((b) => b.id === 'bus_music')!;
    expect(isAudioBusAudible(foleyBus, buses)).toBe(true);
    expect(isAudioBusAudible(musicBus, buses)).toBe(false);

    // Removing bus cleans up track.busId automatically
    project = removeAudioBusFromProject(project, added.bus.id);
    expect(project.tracks.find((t) => t.id === aTrack.id)?.busId).toBeUndefined();
    expect(validateNarrativeProject(project).ok).toBe(true);

    // Equal-power pan law check
    expect(computeStereoPanGains(0)).toEqual({ left: 1, right: 1 });
    expect(computeStereoPanGains(-1).left).toBe(1);
    expect(computeStereoPanGains(-1).right).toBeCloseTo(0, 5);
    expect(computeStereoPanGains(1).left).toBeCloseTo(0, 5);
    expect(computeStereoPanGains(1).right).toBe(1);

    // Loudness, True Peak, Phase Correlation & 32-band Spectrum checks
    const sine = generateSinePcm(1000, 1.5, dbToLinear(-14), 48000);
    const loud = measureAudioLoudness(sine);
    expect(loud.integratedLufs).toBeGreaterThan(-16);
    expect(loud.integratedLufs).toBeLessThan(-12);
    expect(loud.phaseCorrelation).toBeCloseTo(1, 2);

    // Out-of-phase stereo signal must report phaseCorrelation = -1
    const inverted = {
      sampleRate: sine.sampleRate,
      length: sine.length,
      channels: [
        new Float32Array(sine.channels[0]),
        new Float32Array(sine.channels[1].map((v) => -v)),
      ] as [Float32Array, Float32Array],
    };
    expect(measureStereoPhaseCorrelation(inverted)).toBeCloseTo(-1, 2);

    // 4x oversampled True Peak catches inter-sample peaks
    const hot = generateSinePcm(12000, 0.2, 0.99, 48000);
    expect(measureTruePeakDbtp(hot)).toBeGreaterThan(-0.5);

    // 32-band log spectrum peaks near 1 kHz bin
    const spectrum = computeLogSpectrumBands(sine, 32, 2048);
    expect(spectrum.length).toBe(32);
    const peakBand = spectrum.reduce((best, cur) => (cur.levelDb > best.levelDb ? cur : best), spectrum[0]);
    expect(peakBand.centerHz).toBeGreaterThanOrEqual(700);
    expect(peakBand.centerHz).toBeLessThanOrEqual(1400);
    expect(peakBand.levelDb).toBeGreaterThan(-25);
  });
});

import {
  clamp,
  isAudioBusAudible,
  normalizeAudioProcessingConfig,
  type EvaluatedAudioProcessing,
} from '../../../core/editing/evaluation';
import {
  buildClipWebAudioParams,
  buildMasterWebAudioLimiterSpec,
  buildReverbTapSchedule,
  computeLogSpectrumBands,
  computeStereoPanGains,
  measureStereoPhaseCorrelation,
  measureTruePeakDbtp,
} from '../../../core/operators';
import type { AudioBusConfig, ProjectSettings } from '../../../core/types';

export const MAX_PARAMETRIC_EQ_WEB_AUDIO_BANDS = 6;

export interface AudioDspChain {
  clipGain: GainNode;
  panSplitter: ChannelSplitterNode;
  panGainL: GainNode;
  panGainR: GainNode;
  panMerger: ChannelMergerNode;
  highPass: BiquadFilterNode;
  lowEq: BiquadFilterNode;
  midEq: BiquadFilterNode;
  highEq: BiquadFilterNode;
  parametricFilters: BiquadFilterNode[];
  denoiseTame: BiquadFilterNode;
  compressor: DynamicsCompressorNode;
  limiter: DynamicsCompressorNode;
  delayDryGain: GainNode;
  delayNode: DelayNode;
  delayFeedbackGain: GainNode;
  delayWetGain: GainNode;
  delayMerge: GainNode;
  reverbDryGain: GainNode;
  reverbConvolver: ConvolverNode;
  reverbWetGain: GainNode;
  reverbMerge: GainNode;
  reverbSignature: string;
  normalizeGain: GainNode;
  duckGain: GainNode;
  lastDuckGain: number;
  connectedBusId: string | null;
}

export interface WebAudioBusChain {
  busId: string;
  input: GainNode;
  gain: GainNode;
  panSplitter: ChannelSplitterNode;
  panGainL: GainNode;
  panGainR: GainNode;
  panMerger: ChannelMergerNode;
  highPass: BiquadFilterNode;
  compressor: DynamicsCompressorNode;
}

export interface WebAudioMasterGraph {
  ctx: AudioContext;
  masterGain: GainNode;
  masterLimiter: DynamicsCompressorNode;
  masterAnalyser: AnalyserNode;
  channelSplitter: ChannelSplitterNode;
  analyserL: AnalyserNode;
  analyserR: AnalyserNode;
  buses: Map<string, WebAudioBusChain>;
}

export interface LiveMasterAudioMetrics {
  rmsDb: number;
  leftRmsDb: number;
  rightRmsDb: number;
  momentaryLufs: number;
  truePeakDbtp: number;
  phaseCorrelation: number;
  spectrumBands: number[];
}

export interface LiveAudioMeterScratch {
  timeL: Float32Array<ArrayBuffer>;
  timeR: Float32Array<ArrayBuffer>;
  mono: Float32Array<ArrayBuffer>;
  smoothedSpectrum: Float32Array<ArrayBuffer>;
  peakHoldDbtp: number;
  peakHoldAtMs: number;
}

export function createLiveAudioMeterScratch(fftSize = 2048): LiveAudioMeterScratch {
  return {
    timeL: new Float32Array(fftSize),
    timeR: new Float32Array(fftSize),
    mono: new Float32Array(fftSize),
    smoothedSpectrum: new Float32Array(32),
    peakHoldDbtp: -96,
    peakHoldAtMs: 0,
  };
}

function buildProceduralReverbImpulseBuffer(
  ctx: AudioContext,
  roomSize: number,
  decaySec: number
): AudioBuffer {
  const sr = ctx.sampleRate || 48000;
  const schedule = buildReverbTapSchedule(roomSize, decaySec, 1);
  const maxDelayMs = Math.max(250, ...schedule.delaysMs);
  const length = Math.max(
    Math.round(sr * Math.min(2.5, Math.max(0.35, decaySec * 0.65))),
    Math.round((maxDelayMs / 1000) * sr) + 128
  );
  const buf = ctx.createBuffer(2, length, sr);
  const chL = buf.getChannelData(0);
  const chR = buf.getChannelData(1);

  for (let i = 0; i < schedule.delaysMs.length; i++) {
    const idxL = Math.min(length - 1, Math.round((schedule.delaysMs[i] / 1000) * sr));
    const idxR = Math.min(length - 1, idxL + (i % 2 === 0 ? 7 : 13));
    chL[idxL] += schedule.decays[i];
    chR[idxR] += schedule.decays[i];
  }

  // Deterministic diffused tail (xorshift32 PRNG — zero Math.random jitter)
  let seed = 0x51a3f291;
  const nextRand = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return ((seed >>> 0) / 0xffffffff) * 2 - 1;
  };
  const tailDecay = Math.max(0.2, decaySec);
  const tailStart = Math.min(length - 1, Math.round(sr * 0.02));
  for (let i = tailStart; i < length; i++) {
    const t = i / sr;
    const env = Math.exp((-4.5 * t) / tailDecay) * 0.06;
    chL[i] += nextRand() * env;
    chR[i] += nextRand() * env;
  }

  return buf;
}

export function applyMasterLimiterToNode(
  node: DynamicsCompressorNode,
  settings: Pick<ProjectSettings, 'masterLimiterEnabled' | 'masterLimiterCeilingDb'>
): void {
  const spec = buildMasterWebAudioLimiterSpec(settings);
  node.threshold.value = spec.thresholdDb;
  node.knee.value = spec.kneeDb;
  node.ratio.value = spec.ratio;
  node.attack.value = spec.attackSec;
  node.release.value = spec.releaseSec;
}

export function createWebAudioMasterGraph(
  settings: Pick<ProjectSettings, 'masterLimiterEnabled' | 'masterLimiterCeilingDb'>
): WebAudioMasterGraph | null {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    const ctx = new AudioCtx();
    const masterGain = ctx.createGain();
    const masterLimiter = ctx.createDynamicsCompressor();
    applyMasterLimiterToNode(masterLimiter, settings);

    const masterAnalyser = ctx.createAnalyser();
    masterAnalyser.fftSize = 2048;
    masterAnalyser.smoothingTimeConstant = 0.72;

    const channelSplitter = ctx.createChannelSplitter(2);
    const analyserL = ctx.createAnalyser();
    analyserL.fftSize = 2048;
    analyserL.smoothingTimeConstant = 0.65;
    const analyserR = ctx.createAnalyser();
    analyserR.fftSize = 2048;
    analyserR.smoothingTimeConstant = 0.65;

    masterGain.connect(masterLimiter);
    masterLimiter.connect(masterAnalyser);
    masterAnalyser.connect(ctx.destination);

    // Parallel stereo split tap for True Peak, LUFS, and Mono Phase Correlation metering
    masterLimiter.connect(channelSplitter);
    channelSplitter.connect(analyserL, 0);
    channelSplitter.connect(analyserR, 1);

    return {
      ctx,
      masterGain,
      masterLimiter,
      masterAnalyser,
      channelSplitter,
      analyserL,
      analyserR,
      buses: new Map(),
    };
  } catch {
    return null;
  }
}

function createWebAudioBusChain(
  graph: WebAudioMasterGraph,
  busId: string
): WebAudioBusChain {
  const { ctx, masterGain } = graph;
  const input = ctx.createGain();
  const gain = ctx.createGain();
  const panSplitter = ctx.createChannelSplitter(2);
  const panGainL = ctx.createGain();
  const panGainR = ctx.createGain();
  const panMerger = ctx.createChannelMerger(2);

  const highPass = ctx.createBiquadFilter();
  highPass.type = 'highpass';
  highPass.frequency.value = 10;
  highPass.Q.value = Math.SQRT1_2;

  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = 0;
  compressor.knee.value = 0;
  compressor.ratio.value = 1;
  compressor.attack.value = 0.01;
  compressor.release.value = 0.12;

  input.connect(gain);
  gain.connect(panSplitter);
  panSplitter.connect(panGainL, 0);
  panSplitter.connect(panGainR, 1);
  panGainL.connect(panMerger, 0, 0);
  panGainR.connect(panMerger, 0, 1);
  panMerger.connect(highPass);
  highPass.connect(compressor);
  compressor.connect(masterGain);

  return {
    busId,
    input,
    gain,
    panSplitter,
    panGainL,
    panGainR,
    panMerger,
    highPass,
    compressor,
  };
}

function disconnectWebAudioBusChain(busChain: WebAudioBusChain): void {
  try {
    busChain.input.disconnect();
    busChain.gain.disconnect();
    busChain.panSplitter.disconnect();
    busChain.panGainL.disconnect();
    busChain.panGainR.disconnect();
    busChain.panMerger.disconnect();
    busChain.highPass.disconnect();
    busChain.compressor.disconnect();
  } catch {
    // ignore
  }
}

export function syncWebAudioBuses(
  graph: WebAudioMasterGraph,
  audioBuses: AudioBusConfig[] | undefined,
  bypassEffects: boolean
): void {
  const buses = Array.isArray(audioBuses) ? audioBuses : [];
  const activeIds = new Set(buses.map((b) => b.id));
  const now = graph.ctx.currentTime;

  for (const [id, chain] of graph.buses.entries()) {
    if (!activeIds.has(id)) {
      disconnectWebAudioBusChain(chain);
      graph.buses.delete(id);
    }
  }

  for (const bus of buses) {
    let chain = graph.buses.get(bus.id);
    if (!chain) {
      chain = createWebAudioBusChain(graph, bus.id);
      graph.buses.set(bus.id, chain);
    }
    const audible = isAudioBusAudible(bus, buses);
    const targetGain = audible ? clamp(bus.volume, 0, 2) : 0;
    const { left, right } = computeStereoPanGains(bus.pan);
    const busDsp = normalizeAudioProcessingConfig(bus.audioProcessing);

    chain.gain.gain.setTargetAtTime(targetGain, now, 0.015);
    chain.panGainL.gain.setTargetAtTime(left, now, 0.015);
    chain.panGainR.gain.setTargetAtTime(right, now, 0.015);

    if (bypassEffects) {
      chain.highPass.frequency.setTargetAtTime(10, now, 0.015);
      chain.compressor.threshold.setTargetAtTime(0, now, 0.015);
      chain.compressor.ratio.setTargetAtTime(1, now, 0.015);
    } else {
      chain.highPass.frequency.setTargetAtTime(
        busDsp.highPassHz >= 20 ? busDsp.highPassHz : 10,
        now,
        0.015
      );
      chain.compressor.threshold.setTargetAtTime(
        busDsp.compressorEnabled ? busDsp.compressorThresholdDb : 0,
        now,
        0.015
      );
      chain.compressor.ratio.setTargetAtTime(
        busDsp.compressorEnabled ? busDsp.compressorRatio : 1,
        now,
        0.015
      );
    }
  }
}

export function routeClipChainToBus(
  chain: AudioDspChain,
  masterGraph: WebAudioMasterGraph,
  busId?: string
): void {
  const targetBusId = busId && masterGraph.buses.has(busId) ? busId : null;
  if (chain.connectedBusId === targetBusId) return;
  try {
    chain.duckGain.disconnect();
  } catch {
    // ignore
  }
  const dest: AudioNode =
    targetBusId && masterGraph.buses.has(targetBusId)
      ? masterGraph.buses.get(targetBusId)!.input
      : masterGraph.masterGain;
  chain.duckGain.connect(dest);
  chain.connectedBusId = targetBusId;
}

export function createClipAudioDspChain(
  masterGraph: WebAudioMasterGraph,
  el: HTMLMediaElement
): AudioDspChain | undefined {
  try {
    const { ctx, masterGain } = masterGraph;
    const src = ctx.createMediaElementSource(el);
    const clipGain = ctx.createGain();
    clipGain.gain.value = 1;

    const panSplitter = ctx.createChannelSplitter(2);
    const panGainL = ctx.createGain();
    const panGainR = ctx.createGain();
    const panMerger = ctx.createChannelMerger(2);

    const highPass = ctx.createBiquadFilter();
    highPass.type = 'highpass';
    highPass.frequency.value = 10;
    highPass.Q.value = Math.SQRT1_2;

    const lowEq = ctx.createBiquadFilter();
    lowEq.type = 'peaking';
    lowEq.frequency.value = 120;
    lowEq.Q.value = 1.0;
    lowEq.gain.value = 0;

    const midEq = ctx.createBiquadFilter();
    midEq.type = 'peaking';
    midEq.frequency.value = 1000;
    midEq.Q.value = 1.0;
    midEq.gain.value = 0;

    const highEq = ctx.createBiquadFilter();
    highEq.type = 'peaking';
    highEq.frequency.value = 8000;
    highEq.Q.value = 1.0;
    highEq.gain.value = 0;

    const parametricFilters: BiquadFilterNode[] = [];
    for (let i = 0; i < MAX_PARAMETRIC_EQ_WEB_AUDIO_BANDS; i++) {
      const f = ctx.createBiquadFilter();
      f.type = 'peaking';
      f.frequency.value = 1000;
      f.Q.value = 1.0;
      f.gain.value = 0;
      parametricFilters.push(f);
    }

    const denoiseTame = ctx.createBiquadFilter();
    denoiseTame.type = 'lowpass';
    denoiseTame.frequency.value = 20000;
    denoiseTame.Q.value = Math.SQRT1_2;

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = 0;
    compressor.knee.value = 0;
    compressor.ratio.value = 1;
    compressor.attack.value = 0.01;
    compressor.release.value = 0.12;

    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = 0;
    limiter.knee.value = 0;
    limiter.ratio.value = 1;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.05;

    // Delay wet/dry parallel branch
    const delayDryGain = ctx.createGain();
    delayDryGain.gain.value = 1;
    const delayNode = ctx.createDelay(1.1);
    delayNode.delayTime.value = 0.22;
    const delayFeedbackGain = ctx.createGain();
    delayFeedbackGain.gain.value = 0;
    const delayWetGain = ctx.createGain();
    delayWetGain.gain.value = 0;
    const delayMerge = ctx.createGain();

    // Reverb wet/dry parallel branch
    const reverbDryGain = ctx.createGain();
    reverbDryGain.gain.value = 1;
    const reverbConvolver = ctx.createConvolver();
    const initReverbSig = '0.45:1.20';
    reverbConvolver.buffer = buildProceduralReverbImpulseBuffer(ctx, 0.45, 1.2);
    const reverbWetGain = ctx.createGain();
    reverbWetGain.gain.value = 0;
    const reverbMerge = ctx.createGain();

    const normalizeGain = ctx.createGain();
    normalizeGain.gain.value = 1;

    const duckGain = ctx.createGain();
    duckGain.gain.value = 1;

    // Canonical signal chain:
    // src -> clipGain -> pan(L/R) -> highPass -> 3-band EQ -> 6x parametric EQ -> denoise ->
    // compressor -> limiter -> delay -> reverb -> normalizeGain -> duckGain -> (bus | masterGain)
    src.connect(clipGain);
    clipGain.connect(panSplitter);
    panSplitter.connect(panGainL, 0);
    panSplitter.connect(panGainR, 1);
    panGainL.connect(panMerger, 0, 0);
    panGainR.connect(panMerger, 0, 1);
    panMerger.connect(highPass);
    highPass.connect(lowEq);
    lowEq.connect(midEq);
    midEq.connect(highEq);

    let eqTail: AudioNode = highEq;
    for (const pf of parametricFilters) {
      eqTail.connect(pf);
      eqTail = pf;
    }

    eqTail.connect(denoiseTame);
    denoiseTame.connect(compressor);
    compressor.connect(limiter);

    // Delay routing
    limiter.connect(delayDryGain);
    delayDryGain.connect(delayMerge);
    limiter.connect(delayNode);
    delayNode.connect(delayFeedbackGain);
    delayFeedbackGain.connect(delayNode);
    delayNode.connect(delayWetGain);
    delayWetGain.connect(delayMerge);

    // Reverb routing
    delayMerge.connect(reverbDryGain);
    reverbDryGain.connect(reverbMerge);
    delayMerge.connect(reverbConvolver);
    reverbConvolver.connect(reverbWetGain);
    reverbWetGain.connect(reverbMerge);

    reverbMerge.connect(normalizeGain);
    normalizeGain.connect(duckGain);
    duckGain.connect(masterGain);

    return {
      clipGain,
      panSplitter,
      panGainL,
      panGainR,
      panMerger,
      highPass,
      lowEq,
      midEq,
      highEq,
      parametricFilters,
      denoiseTame,
      compressor,
      limiter,
      delayDryGain,
      delayNode,
      delayFeedbackGain,
      delayWetGain,
      delayMerge,
      reverbDryGain,
      reverbConvolver,
      reverbWetGain,
      reverbMerge,
      reverbSignature: initReverbSig,
      normalizeGain,
      duckGain,
      lastDuckGain: 1,
      connectedBusId: null,
    };
  } catch {
    return undefined;
  }
}

export function updateClipAudioDspChain(
  ch: AudioDspChain,
  audioCtx: AudioContext,
  dsp: EvaluatedAudioProcessing,
  effectiveVolume: number,
  duckFactor: number,
  bypassEffects: boolean,
  effectivePan?: number,
  masterGraph?: WebAudioMasterGraph | null,
  busId?: string
): void {
  const spec = buildClipWebAudioParams(dsp, effectiveVolume, bypassEffects, effectivePan);
  const now = audioCtx.currentTime;

  ch.clipGain.gain.setTargetAtTime(spec.clipGainLinear, now, 0.01);
  ch.panGainL.gain.setTargetAtTime(spec.panLeftGain, now, 0.01);
  ch.panGainR.gain.setTargetAtTime(spec.panRightGain, now, 0.01);

  ch.highPass.frequency.setTargetAtTime(spec.highPassHz, now, 0.015);
  ch.highPass.Q.value = spec.highPassQ;
  ch.lowEq.frequency.value = spec.eqLowHz;
  ch.lowEq.Q.value = spec.eqLowQ;
  ch.lowEq.gain.setTargetAtTime(spec.eqLowDb, now, 0.015);
  ch.midEq.frequency.value = spec.eqMidHz;
  ch.midEq.Q.value = spec.eqMidQ;
  ch.midEq.gain.setTargetAtTime(spec.eqMidDb, now, 0.015);
  ch.highEq.frequency.value = spec.eqHighHz;
  ch.highEq.Q.value = spec.eqHighQ;
  ch.highEq.gain.setTargetAtTime(spec.eqHighDb, now, 0.015);

  for (let i = 0; i < ch.parametricFilters.length; i++) {
    const node = ch.parametricFilters[i];
    const band = spec.parametricBands[i];
    if (band && band.enabled && Math.abs(band.gainDb) >= 0.15) {
      if (node.type !== band.type) {
        node.type = band.type;
      }
      node.frequency.setTargetAtTime(clamp(band.frequencyHz, 20, 20000), now, 0.015);
      node.Q.setTargetAtTime(clamp(band.q, 0.3, 10), now, 0.015);
      node.gain.setTargetAtTime(clamp(band.gainDb, -18, 18), now, 0.015);
    } else {
      node.gain.setTargetAtTime(0, now, 0.015);
    }
  }

  ch.denoiseTame.frequency.setTargetAtTime(spec.denoiseCutoffHz, now, 0.015);
  ch.compressor.threshold.setTargetAtTime(spec.compressorThresholdDb, now, 0.015);
  ch.compressor.knee.value = spec.compressorKneeDb;
  ch.compressor.ratio.setTargetAtTime(spec.compressorRatio, now, 0.015);
  ch.compressor.attack.value = spec.compressorAttackSec;
  ch.compressor.release.value = spec.compressorReleaseSec;

  ch.limiter.threshold.setTargetAtTime(spec.limiterThresholdDb, now, 0.015);
  ch.limiter.knee.value = 0;
  ch.limiter.ratio.setTargetAtTime(spec.limiterRatio, now, 0.015);
  ch.limiter.attack.value = spec.limiterAttackSec;
  ch.limiter.release.value = spec.limiterReleaseSec;

  // Delay update
  if (spec.delayEnabled && spec.delayMix > 0.01) {
    ch.delayNode.delayTime.setTargetAtTime(clamp(spec.delayTimeSec, 0.02, 1.0), now, 0.02);
    ch.delayFeedbackGain.gain.setTargetAtTime(clamp(spec.delayFeedback, 0, 0.75), now, 0.02);
    ch.delayDryGain.gain.setTargetAtTime(1 - spec.delayMix * 0.5, now, 0.02);
    ch.delayWetGain.gain.setTargetAtTime(spec.delayMix, now, 0.02);
  } else {
    ch.delayFeedbackGain.gain.setTargetAtTime(0, now, 0.02);
    ch.delayDryGain.gain.setTargetAtTime(1, now, 0.02);
    ch.delayWetGain.gain.setTargetAtTime(0, now, 0.02);
  }

  // Reverb update
  if (spec.reverbEnabled && spec.reverbMix > 0.01) {
    const sig = `${spec.reverbRoomSize.toFixed(2)}:${spec.reverbDecaySec.toFixed(2)}`;
    if (sig !== ch.reverbSignature) {
      ch.reverbConvolver.buffer = buildProceduralReverbImpulseBuffer(
        audioCtx,
        spec.reverbRoomSize,
        spec.reverbDecaySec
      );
      ch.reverbSignature = sig;
    }
    ch.reverbDryGain.gain.setTargetAtTime(1 - spec.reverbMix * 0.45, now, 0.02);
    ch.reverbWetGain.gain.setTargetAtTime(spec.reverbMix * 0.85, now, 0.02);
  } else {
    ch.reverbDryGain.gain.setTargetAtTime(1, now, 0.02);
    ch.reverbWetGain.gain.setTargetAtTime(0, now, 0.02);
  }

  ch.normalizeGain.gain.setTargetAtTime(spec.normalizeGainLinear, now, 0.015);

  if (Math.abs(duckFactor - ch.lastDuckGain) > 0.002) {
    const tc = Math.max(
      0.002,
      duckFactor < ch.lastDuckGain ? spec.duckingAttackSec : spec.duckingReleaseSec
    );
    ch.duckGain.gain.setTargetAtTime(duckFactor, now, tc);
    ch.lastDuckGain = duckFactor;
  }

  if (masterGraph) {
    routeClipChainToBus(ch, masterGraph, busId);
  }
}

/**
 * Zero-allocation real-time mastering meter sampler (RMS L/R, Momentary LUFS estimate,
 * 4x oversampled True Peak dBTP, Stereo Phase Correlation [-1..+1], and 32-band Log Spectrum).
 */
export function sampleLiveMasterAudioMetrics(
  graph: WebAudioMasterGraph,
  scratch: LiveAudioMeterScratch
): LiveMasterAudioMetrics {
  const n = Math.min(scratch.timeL.length, graph.analyserL.fftSize);
  graph.analyserL.getFloatTimeDomainData(scratch.timeL);
  graph.analyserR.getFloatTimeDomainData(scratch.timeR);

  let sumL = 0;
  let sumR = 0;
  for (let i = 0; i < n; i++) {
    const l = scratch.timeL[i];
    const r = scratch.timeR[i];
    sumL += l * l;
    sumR += r * r;
    scratch.mono[i] = 0.5 * (l + r);
  }
  const rmsL = Math.sqrt(sumL / Math.max(1, n));
  const rmsR = Math.sqrt(sumR / Math.max(1, n));
  const meanPower = 0.5 * (sumL + sumR) / Math.max(1, n);
  const rms = Math.sqrt(meanPower);

  const leftRmsDb = rmsL > 1e-6 ? Math.max(-60, 20 * Math.log10(rmsL)) : -60;
  const rightRmsDb = rmsR > 1e-6 ? Math.max(-60, 20 * Math.log10(rmsR)) : -60;
  const rmsDb = rms > 1e-6 ? Math.max(-60, 20 * Math.log10(rms)) : -60;
  // ITU-R BS.1770-4 momentary estimate (-0.691 + 10*log10(sum_ch power))
  const stereoSumPower = (sumL + sumR) / Math.max(1, n);
  const momentaryLufs =
    stereoSumPower > 1e-9
      ? clamp(-0.691 + 10 * Math.log10(stereoSumPower), -70, 0)
      : -70;

  const pcmView = {
    sampleRate: graph.ctx.sampleRate || 48000,
    length: n,
    channels: [scratch.timeL, scratch.timeR] as [Float32Array, Float32Array],
  };

  const frameTp = measureTruePeakDbtp(pcmView);
  const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (frameTp >= scratch.peakHoldDbtp || nowMs - scratch.peakHoldAtMs > 1800) {
    scratch.peakHoldDbtp = frameTp;
    scratch.peakHoldAtMs = nowMs;
  }

  const phaseCorrelation = measureStereoPhaseCorrelation(pcmView);
  const rawBands = computeLogSpectrumBands(pcmView, 32, 2048);
  const spectrumBands: number[] = new Array(32);
  for (let i = 0; i < 32; i++) {
    const prev = scratch.smoothedSpectrum[i];
    const norm = clamp(((rawBands[i]?.levelDb ?? -80) + 72) / 72, 0, 1);
    const next = norm > prev ? norm : prev * 0.82 + norm * 0.18;
    scratch.smoothedSpectrum[i] = next;
    spectrumBands[i] = Math.round(next * 1000) / 1000;
  }

  return {
    rmsDb: Math.round(rmsDb * 10) / 10,
    leftRmsDb: Math.round(leftRmsDb * 10) / 10,
    rightRmsDb: Math.round(rightRmsDb * 10) / 10,
    momentaryLufs: Math.round(momentaryLufs * 10) / 10,
    truePeakDbtp: Math.round(scratch.peakHoldDbtp * 10) / 10,
    phaseCorrelation: Math.round(phaseCorrelation * 100) / 100,
    spectrumBands,
  };
}

export function disconnectClipAudioDspChain(chain: AudioDspChain): void {
  const nodes: AudioNode[] = [
    chain.clipGain,
    chain.panSplitter,
    chain.panGainL,
    chain.panGainR,
    chain.panMerger,
    chain.highPass,
    chain.lowEq,
    chain.midEq,
    chain.highEq,
    ...chain.parametricFilters,
    chain.denoiseTame,
    chain.compressor,
    chain.limiter,
    chain.delayDryGain,
    chain.delayNode,
    chain.delayFeedbackGain,
    chain.delayWetGain,
    chain.delayMerge,
    chain.reverbDryGain,
    chain.reverbConvolver,
    chain.reverbWetGain,
    chain.reverbMerge,
    chain.normalizeGain,
    chain.duckGain,
  ];
  for (const node of nodes) {
    try {
      node.disconnect();
    } catch {
      // ignore
    }
  }
}

export function disposeWebAudioMasterGraph(graph: WebAudioMasterGraph | null): void {
  if (!graph) return;
  for (const busChain of graph.buses.values()) {
    disconnectWebAudioBusChain(busChain);
  }
  graph.buses.clear();
  for (const node of [
    graph.masterGain,
    graph.masterLimiter,
    graph.masterAnalyser,
    graph.channelSplitter,
    graph.analyserL,
    graph.analyserR,
  ]) {
    try {
      node.disconnect();
    } catch {
      // ignore
    }
  }
  void graph.ctx.close().catch(() => undefined);
}

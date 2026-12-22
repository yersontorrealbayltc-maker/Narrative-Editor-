import {
  buildAtempoChain,
  buildPiecewiseKeyframeFfmpegExpr,
  clamp,
  isAudioBusAudible,
  normalizeAudioProcessing,
  normalizeAudioProcessingConfig,
  resolveClipTransitionWindows,
  type EvaluatedAudioProcessing,
} from '../../../core/editing/evaluation';
import {
  appendClipAudioFfmpegDspGraph,
  buildAutoDuckingFfmpegFilter,
  buildMasterBusLimiterFfmpegFilter,
  computeStereoPanGains,
} from '../../../core/operators';
import type {
  AudioBusConfig,
  ProjectSettings,
  TimelineClip,
  TimelineTrack,
} from '../../../core/types';
import type { FfmpegBuilderState } from './videoFilters';

export interface CollectedAudioBranch {
  label: string;
  busId?: string;
}

export interface CollectedDuckedAudioBranch extends CollectedAudioBranch {
  dsp: EvaluatedAudioProcessing;
}

export interface AudioMixCollector {
  foregroundAudioBranches: CollectedAudioBranch[];
  duckedAudioBranches: CollectedDuckedAudioBranch[];
  audioBranchSeq: number;
}

export function createAudioMixCollector(): AudioMixCollector {
  return {
    foregroundAudioBranches: [],
    duckedAudioBranches: [],
    audioBranchSeq: 0,
  };
}

function buildStaticOrAnimatedPanFilter(
  clip: TimelineClip,
  track: TimelineTrack,
  effectivePan: number
): string | null {
  const trackPan = clamp(track.pan ?? 0, -1, 1);
  const panKfExpr = buildPiecewiseKeyframeFfmpegExpr(clip.keyframes, 'pan', 't', -1, 1);
  if (panKfExpr) {
    const pExpr =
      Math.abs(trackPan) >= 0.005
        ? `min(max((${panKfExpr})+(${trackPan.toFixed(4)}),-1),1)`
        : `(${panKfExpr})`;
    // Exact equal-power balance matching computeStereoPanGains(pan):
    // L = p <= 0 ? 1 : cos(p * PI / 2), R = p >= 0 ? 1 : cos(-p * PI / 2)
    return `aeval='val(0)*if(lte(${pExpr},0),1,cos((${pExpr})*PI/2))|val(1)*if(gte(${pExpr},0),1,cos(-(${pExpr})*PI/2))':c=stereo`;
  }
  const clampedPan = clamp(effectivePan, -1, 1);
  if (Math.abs(clampedPan) < 0.005) return null;
  const { left, right } = computeStereoPanGains(clampedPan);
  return `pan=stereo|c0=${left.toFixed(5)}*c0|c1=${right.toFixed(5)}*c1`;
}

export function appendClipAudioBranch(
  state: FfmpegBuilderState,
  collector: AudioMixCollector,
  params: {
    clip: TimelineClip;
    track: TimelineTrack;
    mediaAbsPath: string;
    srcSpanSec: number;
    speed: number;
    effectiveVolume: number;
    effectivePan?: number;
  }
): void {
  const { clip, track, mediaAbsPath, srcSpanSec, speed, effectiveVolume } = params;
  const idx = state.inputIndex++;
  state.inputArgs.push(
    '-ss',
    clip.sourceInSec.toFixed(3),
    '-t',
    srcSpanSec.toFixed(3),
    '-i',
    mediaAbsPath
  );

  const branchIdx = collector.audioBranchSeq++;
  const atempoFilters = buildAtempoChain(speed);
  const atempoSuffix = atempoFilters.length > 0 ? `,${atempoFilters.join(',')}` : '';
  const delayMs = Math.max(0, Math.round(clip.startSec * 1000));
  const { audioInDur, audioOutDur } = resolveClipTransitionWindows(clip);

  const audioFadeParts: string[] = [];
  if (audioInDur > 0) {
    audioFadeParts.push(`afade=t=in:st=0:d=${audioInDur.toFixed(3)}`);
  }
  if (audioOutDur > 0) {
    const outStart = Math.max(0, clip.durationSec - audioOutDur);
    audioFadeParts.push(`afade=t=out:st=${outStart.toFixed(3)}:d=${audioOutDur.toFixed(3)}`);
  }
  const audioFadeSuffix = audioFadeParts.length > 0 ? `,${audioFadeParts.join(',')}` : '';

  const trackVol = clamp(track.volume, 0, 2);
  const volKfExpr = buildPiecewiseKeyframeFfmpegExpr(clip.keyframes, 'volume', 't', 0, 2);
  const volumeFilter = volKfExpr
    ? `volume='(${volKfExpr})*${trackVol.toFixed(3)}':eval=frame`
    : `volume=${effectiveVolume.toFixed(4)}`;

  const dsp = normalizeAudioProcessing(clip);
  const effectivePan = params.effectivePan ?? clamp(dsp.pan + (track.pan ?? 0), -1, 1);
  const panFilter = buildStaticOrAnimatedPanFilter(clip, track, effectivePan);
  const panSuffix = panFilter ? `,${panFilter}` : '';

  const preDspLabel = `ac_pre_${branchIdx}`;
  state.filterSteps.push(
    `[${idx}:a]atrim=duration=${srcSpanSec.toFixed(3)},asetpts=PTS-STARTPTS${atempoSuffix}${audioFadeSuffix},aformat=sample_rates=48000:channel_layouts=stereo,${volumeFilter}${panSuffix}[${preDspLabel}]`
  );

  const postDspLabel = appendClipAudioFfmpegDspGraph(
    state.filterSteps,
    preDspLabel,
    dsp,
    `ac_${branchIdx}`
  );

  const aLabel = `ac_${branchIdx}`;
  state.filterSteps.push(
    `[${postDspLabel}]adelay=${delayMs}|${delayMs}[${aLabel}]`
  );

  const branch: CollectedAudioBranch = {
    label: `[${aLabel}]`,
    busId: track.busId,
  };

  if (dsp.autoDucking) {
    collector.duckedAudioBranches.push({ ...branch, dsp });
  } else {
    collector.foregroundAudioBranches.push(branch);
  }
}

function applyBusSubmixToGroup(
  state: FfmpegBuilderState,
  inputLabels: string[],
  bus: AudioBusConfig,
  prefix: string
): string {
  const mixLabel = `${prefix}_mix`;
  const vol = clamp(bus.volume, 0, 2);
  const pan = clamp(bus.pan, -1, 1);
  const { left, right } = computeStereoPanGains(pan);
  const panSuffix =
    Math.abs(pan) >= 0.005
      ? `,pan=stereo|c0=${left.toFixed(5)}*c0|c1=${right.toFixed(5)}*c1`
      : '';

  if (inputLabels.length === 1) {
    state.filterSteps.push(
      `${inputLabels[0]}aformat=sample_rates=48000:channel_layouts=stereo,volume=${vol.toFixed(4)}${panSuffix}[${mixLabel}]`
    );
  } else {
    state.filterSteps.push(
      `${inputLabels.join('')}amix=inputs=${inputLabels.length}:duration=longest:normalize=0,aformat=sample_rates=48000:channel_layouts=stereo,volume=${vol.toFixed(4)}${panSuffix}[${mixLabel}]`
    );
  }

  const busDsp = normalizeAudioProcessingConfig(bus.audioProcessing);
  if (!busDsp.hasActiveDsp) {
    return `[${mixLabel}]`;
  }
  const outLabel = appendClipAudioFfmpegDspGraph(
    state.filterSteps,
    mixLabel,
    busDsp,
    `${prefix}_dsp`
  );
  return `[${outLabel}]`;
}

export function appendMasterAudioMix(
  state: FfmpegBuilderState,
  collector: AudioMixCollector,
  projectSettings: ProjectSettings,
  audioBuses?: AudioBusConfig[]
): void {
  const { totalDurationSec } = state;
  const buses = Array.isArray(audioBuses) ? audioBuses : [];
  const busMap = new Map(buses.map((b) => [b.id, b]));

  // Resolve foreground stems grouped through submix audio buses (with mute/solo/volume/pan/DSP)
  const resolvedForeground: string[] = [];
  const busFgGroups = new Map<string, string[]>();

  for (const branch of collector.foregroundAudioBranches) {
    if (branch.busId && busMap.has(branch.busId)) {
      const bus = busMap.get(branch.busId)!;
      if (!isAudioBusAudible(bus, buses)) continue;
      const list = busFgGroups.get(bus.id) ?? [];
      list.push(branch.label);
      busFgGroups.set(bus.id, list);
    } else {
      resolvedForeground.push(branch.label);
    }
  }

  let busSeq = 0;
  for (const bus of buses) {
    const group = busFgGroups.get(bus.id);
    if (!group || group.length === 0) continue;
    resolvedForeground.push(applyBusSubmixToGroup(state, group, bus, `abus_${busSeq++}`));
  }

  // Resolve ducked stems (also honoring bus mute/solo, volume, pan, and bus DSP)
  const resolvedDucked: Array<{ label: string; dsp: EvaluatedAudioProcessing }> = [];
  for (const branch of collector.duckedAudioBranches) {
    if (branch.busId && busMap.has(branch.busId)) {
      const bus = busMap.get(branch.busId)!;
      if (!isAudioBusAudible(bus, buses)) continue;
      const processedLabel = applyBusSubmixToGroup(
        state,
        [branch.label],
        bus,
        `abus_dk_${busSeq++}`
      );
      resolvedDucked.push({ label: processedLabel, dsp: branch.dsp });
    } else {
      resolvedDucked.push({ label: branch.label, dsp: branch.dsp });
    }
  }

  // Mix foreground and auto-ducked audio streams using unified Audio Operator Registry
  // and enforce master bus anti-clipping protection right before [aout].
  const masterLimiterFilter = buildMasterBusLimiterFfmpegFilter(projectSettings);
  const masterLimiterSuffix = masterLimiterFilter ? `,${masterLimiterFilter}` : '';
  const totalAudioCount = resolvedForeground.length + resolvedDucked.length;

  if (totalAudioCount === 0) {
    state.filterSteps.push(
      `anullsrc=r=48000:cl=stereo,atrim=duration=${totalDurationSec.toFixed(3)}[aout]`
    );
  } else if (resolvedForeground.length > 0 && resolvedDucked.length > 0) {
    const fgMixInput =
      resolvedForeground.length === 1
        ? resolvedForeground[0]
        : `${resolvedForeground.join('')}amix=inputs=${resolvedForeground.length}:duration=longest:normalize=0`;
    const splitCount = 1 + resolvedDucked.length;
    const scPads = resolvedDucked.map((_, i) => `[afg_sc_${i}]`);
    state.filterSteps.push(
      `${fgMixInput}${resolvedForeground.length === 1 ? '' : ','}apad=whole_dur=${totalDurationSec.toFixed(3)},atrim=duration=${totalDurationSec.toFixed(3)},aformat=sample_rates=48000:channel_layouts=stereo,asplit=${splitCount}[afg_main]${scPads.join('')}`
    );

    const duckedOutPads: string[] = [];
    for (let i = 0; i < resolvedDucked.length; i++) {
      const branch = resolvedDucked[i];
      const prePad = `abg_pre_${i}`;
      const outPad = `abg_ducked_${i}`;
      state.filterSteps.push(
        `${branch.label}apad=whole_dur=${totalDurationSec.toFixed(3)},atrim=duration=${totalDurationSec.toFixed(3)},aformat=sample_rates=48000:channel_layouts=stereo[${prePad}]`
      );
      const duckFilter = buildAutoDuckingFfmpegFilter(branch.dsp);
      state.filterSteps.push(`[${prePad}][afg_sc_${i}]${duckFilter}[${outPad}]`);
      duckedOutPads.push(`[${outPad}]`);
    }

    const mixInputs = 1 + duckedOutPads.length;
    state.filterSteps.push(
      `[afg_main]${duckedOutPads.join('')}amix=inputs=${mixInputs}:duration=longest:normalize=0,apad=whole_dur=${totalDurationSec.toFixed(3)},atrim=duration=${totalDurationSec.toFixed(3)},aformat=sample_rates=48000:channel_layouts=stereo${masterLimiterSuffix}[aout]`
    );
  } else {
    const allBranches = [
      ...resolvedForeground,
      ...resolvedDucked.map((b) => b.label),
    ];
    if (allBranches.length === 1) {
      state.filterSteps.push(
        `${allBranches[0]}apad=whole_dur=${totalDurationSec.toFixed(3)},atrim=duration=${totalDurationSec.toFixed(3)},aformat=sample_rates=48000:channel_layouts=stereo${masterLimiterSuffix}[aout]`
      );
    } else {
      state.filterSteps.push(
        `${allBranches.join('')}amix=inputs=${allBranches.length}:duration=longest:normalize=0,apad=whole_dur=${totalDurationSec.toFixed(3)},atrim=duration=${totalDurationSec.toFixed(3)},aformat=sample_rates=48000:channel_layouts=stereo${masterLimiterSuffix}[aout]`
      );
    }
  }
}

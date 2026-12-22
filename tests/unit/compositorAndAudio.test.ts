import { describe, expect, it } from 'vitest';
import {
  createDefaultNodeGraph,
  evaluateKeyframeProperty,
  topologicalSortNodes,
  wouldCreateCycle,
} from '../../src/core/compositor/nodeGraph';
import {
  addClipFromAssetToProject,
  applySilenceCutsToProject,
  createEmptyProject,
} from '../../src/core/editing/commands';
import type { Keyframe, MediaAsset } from '../../src/core/types';

describe('Node Graph DAG, Keyframe Interpolation, and Silence Cuts', () => {
  it('validates acyclic DAG edges and returns topological execution order', () => {
    const graph = createDefaultNodeGraph();
    const order = topologicalSortNodes(graph.nodes, graph.edges);
    expect(order.length).toBe(graph.nodes.length);
    expect(order[order.length - 1].kind).toBe('output');

    // Adding an edge from Output back to MediaIn creates a cycle -> must be rejected
    expect(wouldCreateCycle(graph.edges, 'node_out_1', 'node_media_1')).toBe(true);
    expect(wouldCreateCycle(graph.edges, 'node_media_1', 'node_media_1')).toBe(true);
    expect(wouldCreateCycle(graph.edges, 'node_color_1', 'node_particles_1')).toBe(false);
  });

  it('evaluates eased keyframe curves accurately across time', () => {
    const keyframes: Keyframe[] = [
      { id: 'k1', property: 'scale', timeSec: 0, value: 1, easing: 'linear' },
      { id: 'k2', property: 'scale', timeSec: 2, value: 2, easing: 'ease-in-out' },
    ];
    expect(evaluateKeyframeProperty(keyframes, 'scale', 0, 1)).toBe(1);
    expect(evaluateKeyframeProperty(keyframes, 'scale', 1, 1)).toBeCloseTo(1.5, 4);
    expect(evaluateKeyframeProperty(keyframes, 'scale', 2, 1)).toBe(2);
    expect(evaluateKeyframeProperty(keyframes, 'scale', 5, 1)).toBe(2);
  });

  it('splits and removes silent intervals non-destructively while closing gaps', () => {
    const p0 = createEmptyProject({ name: 'Silence Cut Test' });
    const asset: MediaAsset = {
      id: 'med_audio_1',
      name: 'voz.wav',
      originalName: 'voz.wav',
      kind: 'audio',
      relativePath: 'media/voz.wav',
      sizeBytes: 100_000,
      mimeType: 'audio/wav',
      durationSec: 10,
      hasVideo: false,
      hasAudio: true,
      createdAt: new Date().toISOString(),
    };
    const withMedia = { ...p0, media: [asset] };
    const audioTrackId = withMedia.tracks.find((t) => t.type === 'audio')!.id;
    const added = addClipFromAssetToProject(withMedia, audioTrackId, asset, 0);

    // Silence from 2s to 4s and from 7s to 8s -> keeps [0..2], [4..7], [8..10]
    const cut = applySilenceCutsToProject(
      added.project,
      added.clip.id,
      [
        { startSec: 2, endSec: 4, durationSec: 2 },
        { startSec: 7, endSec: 8, durationSec: 1 },
      ],
      true
    );

    expect(cut.keptCount).toBe(3);
    expect(cut.project.clips).toHaveLength(3);
    expect(cut.project.clips[0].startSec).toBe(0);
    expect(cut.project.clips[0].durationSec).toBe(2);
    expect(cut.project.clips[1].startSec).toBe(2);
    expect(cut.project.clips[1].durationSec).toBe(3);
    expect(cut.project.clips[1].sourceInSec).toBe(4);
    expect(cut.project.clips[2].startSec).toBe(5);
    expect(cut.project.clips[2].durationSec).toBe(2);
    expect(cut.project.clips[2].sourceInSec).toBe(8);
  });

  it('compiles 5-node base graph selectively, flags orphan branches as skipped, and rejects duplicate/pending active inputs', async () => {
    const {
      compileCompositorGraph,
      createBase5NodeGraph,
      createNodeTemplate,
    } = await import('../../src/core/compositor/nodeGraph');

    const base5 = createBase5NodeGraph(true);
    const orphanBlur = createNodeTemplate('blur', 'node_orphan_blur');
    const graphWithOrphan = {
      ...base5,
      nodes: [...base5.nodes, orphanBlur],
    };

    const compiled = compileCompositorGraph(graphWithOrphan);
    expect(compiled.hasErrors).toBe(false);
    expect(compiled.hasPendingActiveNodes).toBe(false);
    expect(compiled.requiredNodeIds).toHaveLength(5);
    expect(compiled.orderedActiveNodes[compiled.orderedActiveNodes.length - 1].kind).toBe('output');
    expect(compiled.nodeDiagnostics['node_orphan_blur'].status).toBe('skipped');

    // Duplicate connection to the same input port must fail validation
    const dupPortGraph = {
      ...base5,
      edges: [
        ...base5.edges,
        {
          id: 'dup_edge',
          fromNodeId: 'node_media_base',
          fromPort: 'out',
          toNodeId: 'node_out_base',
          toPort: 'in',
        },
      ],
    };
    expect(compileCompositorGraph(dupPortGraph).hasErrors).toBe(true);

    // Connecting unlocked particles into active path compiles cleanly in Fase B7
    const particles = createNodeTemplate('particles', 'node_part_active');
    const withParticles = {
      ...base5,
      nodes: [...base5.nodes, particles],
      edges: [
        ...base5.edges.filter((e) => e.toNodeId !== 'node_out_base'),
        {
          id: 'e_p1',
          fromNodeId: 'node_merge_base',
          fromPort: 'out',
          toNodeId: 'node_part_active',
          toPort: 'in',
        },
        {
          id: 'e_p2',
          fromNodeId: 'node_part_active',
          fromPort: 'out',
          toNodeId: 'node_out_base',
          toPort: 'in',
        },
      ],
    };
    const unlockedRes = compileCompositorGraph(withParticles);
    expect(unlockedRes.hasErrors).toBe(false);
    expect(unlockedRes.hasPendingActiveNodes).toBe(false);

    // Guardrail check: connecting a non-implemented node kind triggers hasPendingActiveNodes
    const withUnknown = {
      ...base5,
      nodes: [
        ...base5.nodes,
        { ...particles, id: 'node_unknown_op', kind: 'unimplemented_fx' as unknown as typeof particles.kind },
      ],
      edges: [
        ...base5.edges.filter((e) => e.toNodeId !== 'node_out_base'),
        { id: 'e_u1', fromNodeId: 'node_merge_base', fromPort: 'out', toNodeId: 'node_unknown_op', toPort: 'in' },
        { id: 'e_u2', fromNodeId: 'node_unknown_op', fromPort: 'out', toNodeId: 'node_out_base', toPort: 'in' },
      ],
    };
    const pendingRes = compileCompositorGraph(withUnknown);
    expect(pendingRes.hasPendingActiveNodes).toBe(true);
    expect(pendingRes.pendingNodeIds).toContain('node_unknown_op');
  });

  it('bounds GPU/2D surfaces in LRU BoundedSurfaceCache and explicitly disposes evicted entries', async () => {
    const { BoundedSurfaceCache } = await import('../../src/client/compositor/canvasCompositor');
    const disposed: number[] = [];
    let seq = 0;

    const cache = new BoundedSurfaceCache<{ id: number; w: number; h: number }>(
      {
        create: (w, h) => ({ id: ++seq, w, h }),
        dispose: (s) => {
          disposed.push(s.id);
        },
      },
      3
    );

    const s1 = cache.acquireWritable('k1', 'sig1', 320, 180);
    const s2 = cache.acquireWritable('k2', 'sig2', 320, 180);
    const s3 = cache.acquireWritable('k3', 'sig3', 320, 180);

    // Hit k1 so k2 becomes oldest LRU
    expect(cache.getIfMatch('k1', 'sig1', 320, 180)).toBe(s1);
    expect(cache.getIfMatch('k1', 'wrong', 320, 180)).toBeNull();

    // Acquire k4 -> evicts k2 cleanly
    const s4 = cache.acquireWritable('k4', 'sig4', 320, 180);
    expect(s4.id).toBe(4);
    expect(disposed).toEqual([s2.id]);
    expect(cache.getStats().evicted).toBe(1);
    expect(cache.getStats().size).toBe(3);

    cache.dispose();
    expect(disposed).toContain(s1.id);
    expect(disposed).toContain(s3.id);
    expect(disposed).toContain(s4.id);
    expect(cache.getStats().size).toBe(0);
  });

  it('evaluates video/audio transitions accurately, splits cleanly, and creates overlapping crossfades', async () => {
    const { evaluateClipTransitionAtLocalSec, evaluateClipParityState } = await import(
      '../../src/core/editing/evaluation'
    );
    const { applyCrossfadeToPreviousClip, splitClipInProject, updateClipInProject } = await import(
      '../../src/core/editing/commands'
    );

    const p0 = createEmptyProject({ name: 'Transitions Unit' });
    const asset: MediaAsset = {
      id: 'med_v_tr',
      name: 'scene.mp4',
      originalName: 'scene.mp4',
      kind: 'video',
      relativePath: 'media/scene.mp4',
      sizeBytes: 100_000,
      mimeType: 'video/mp4',
      durationSec: 4,
      hasVideo: true,
      hasAudio: true,
      createdAt: new Date().toISOString(),
    };
    const vTrack = p0.tracks.find((t) => t.type === 'video')!;
    let state = addClipFromAssetToProject({ ...p0, media: [asset] }, vTrack.id, asset, 0).project;
    const clipAId = state.clips[0].id;

    // Configure fade-in (1s), wipeleft-out (1s), and audio fades (0.8s)
    state = updateClipInProject(state, clipAId, {
      transitionIn: { type: 'fade', durationSec: 1 },
      transitionOut: { type: 'wipeleft', durationSec: 1 },
      audioFadeInSec: 0.8,
      audioFadeOutSec: 0.8,
    });
    const clipA = state.clips[0];

    const atStart = evaluateClipTransitionAtLocalSec(clipA, 0);
    expect(atStart.opacityFactor).toBeCloseTo(0, 3);
    expect(atStart.audioGainFactor).toBeCloseTo(0, 3);

    // Clip still marked isVisuallyVisible so stream generation stays intact even at opacity=0 fade start
    const parityStart = evaluateClipParityState(clipA, vTrack, state.tracks, 0);
    expect(parityStart.isVisuallyVisible).toBe(true);
    expect(parityStart.transform.opacity).toBeCloseTo(0, 3);

    const atMid = evaluateClipTransitionAtLocalSec(clipA, 2);
    expect(atMid.opacityFactor).toBeCloseTo(1, 3);
    expect(atMid.audioGainFactor).toBeCloseTo(1, 3);
    expect(atMid.wipeRectNorm).toBeNull();

    const atExitMid = evaluateClipTransitionAtLocalSec(clipA, 3.5);
    expect(atExitMid.wipeRectNorm).not.toBeNull();
    expect(atExitMid.wipeRectNorm!.w).toBeCloseTo(0.5, 2);

    // Slide & duration clamping check
    const slideState = evaluateClipTransitionAtLocalSec(
      {
        ...clipA,
        durationSec: 1,
        transitionIn: { type: 'slideleft', durationSec: 2 },
        transitionOut: { type: 'slideup', durationSec: 2 },
      },
      0
    );
    expect(slideState.inDurationSec + slideState.outDurationSec).toBeLessThanOrEqual(1);
    expect(slideState.slideShiftXNorm).toBeCloseTo(-1, 3);

    // Split preserves entry on left and exit on right
    const splitRes = splitClipInProject(state, clipAId, 2);
    expect(splitRes.rightClipId).toBeTruthy();
    const leftClip = splitRes.project.clips.find((c) => c.id === clipAId)!;
    const rightClip = splitRes.project.clips.find((c) => c.id === splitRes.rightClipId)!;
    expect(leftClip.transitionIn?.type).toBe('fade');
    expect(leftClip.transitionOut).toBeUndefined();
    expect(rightClip.transitionIn).toBeUndefined();
    expect(rightClip.transitionOut?.type).toBe('wipeleft');

    // Crossfade pulls rightClip back to overlap leftClip smoothly
    const xfade = applyCrossfadeToPreviousClip(splitRes.project, rightClip.id, 'dissolve', 0.6);
    expect(xfade.appliedDurationSec).toBeCloseTo(0.6, 2);
    const xfLeft = xfade.project.clips.find((c) => c.id === leftClip.id)!;
    const xfRight = xfade.project.clips.find((c) => c.id === rightClip.id)!;
    expect(xfRight.startSec).toBeCloseTo(1.4, 2);
    expect(xfLeft.transitionOut?.type).toBe('dissolve');
    expect(xfRight.transitionIn?.type).toBe('dissolve');
    expect(xfLeft.audioFadeOutSec).toBeCloseTo(0.6, 2);
    expect(xfRight.audioFadeInSec).toBeCloseTo(0.6, 2);
  });

  it('evaluates animated keyframes in parity state, compiles piecewise FFmpeg expressions, and rebases keyframes on split/trim', async () => {
    const { buildPiecewiseKeyframeFfmpegExpr, evaluateClipParityState } = await import(
      '../../src/core/editing/evaluation'
    );
    const {
      removeClipKeyframe,
      splitClipInProject,
      trimClipInProject,
      upsertClipKeyframe,
    } = await import('../../src/core/editing/commands');

    const p0 = createEmptyProject({ name: 'Keyframes Unit' });
    const asset: MediaAsset = {
      id: 'med_kf_1',
      name: 'motion.mp4',
      originalName: 'motion.mp4',
      kind: 'video',
      relativePath: 'media/motion.mp4',
      sizeBytes: 100_000,
      mimeType: 'video/mp4',
      durationSec: 4,
      hasVideo: true,
      hasAudio: true,
      createdAt: new Date().toISOString(),
    };
    const vTrack = p0.tracks.find((t) => t.type === 'video')!;
    let state = addClipFromAssetToProject({ ...p0, media: [asset] }, vTrack.id, asset, 0).project;
    const clipId = state.clips[0].id;

    state = upsertClipKeyframe(state, clipId, 'opacity', 0, 0, 'linear');
    state = upsertClipKeyframe(state, clipId, 'opacity', 2, 1, 'ease-in-out');
    state = upsertClipKeyframe(state, clipId, 'scale', 0, 1, 'linear');
    state = upsertClipKeyframe(state, clipId, 'scale', 2, 1.5, 'linear');
    state = upsertClipKeyframe(state, clipId, 'volume', 0, 0.2, 'linear');
    state = upsertClipKeyframe(state, clipId, 'volume', 2, 1.4, 'linear');

    // Update existing keyframe in-place at ~0s
    state = upsertClipKeyframe(state, clipId, 'x', 0, -0.5, 'linear');
    state = upsertClipKeyframe(state, clipId, 'x', 0.01, -0.4, 'linear');
    expect(state.clips[0].keyframes.filter((k) => k.property === 'x')).toHaveLength(1);

    const clip = state.clips[0];
    // At t=0: opacity is 0, yet isVisuallyVisible MUST stay true because opacity rises later
    const pStart = evaluateClipParityState(clip, vTrack, state.tracks, 0);
    expect(pStart.isVisuallyVisible).toBe(true);
    expect(pStart.transform.opacity).toBeCloseTo(0, 3);
    expect(pStart.transform.scale).toBeCloseTo(1, 3);
    expect(pStart.effectiveVolume).toBeCloseTo(0.2, 3);
    expect(pStart.unsupportedExportFeatures).not.toContain('Keyframes animados');

    const pMid = evaluateClipParityState(clip, vTrack, state.tracks, 1);
    expect(pMid.transform.opacity).toBeCloseTo(0.5, 3);
    expect(pMid.transform.scale).toBeCloseTo(1.25, 3);
    expect(pMid.effectiveVolume).toBeCloseTo(0.8, 3);

    const expr = buildPiecewiseKeyframeFfmpegExpr(clip.keyframes, 'opacity', 't-0.000', 0, 1);
    expect(expr).toContain('if(lt(');
    expect(expr).toContain('pow(');

    // Split at 1s keeps [0s..1s] on left and rebases 2s keyframe to 1s on right
    const splitRes = splitClipInProject(state, clipId, 1);
    const left = splitRes.project.clips.find((c) => c.id === clipId)!;
    const right = splitRes.project.clips.find((c) => c.id === splitRes.rightClipId)!;
    expect(left.keyframes.some((k) => k.property === 'scale' && k.timeSec === 0)).toBe(true);
    expect(right.keyframes.some((k) => k.property === 'scale' && k.timeSec === 1)).toBe(true);

    // Trim right clip start by +0.4s -> 1s keyframe shifts to 0.6s
    const trimmed = trimClipInProject(splitRes.project, right.id, 'start', 0.4);
    const trimmedRight = trimmed.clips.find((c) => c.id === right.id)!;
    expect(trimmedRight.keyframes.find((k) => k.property === 'scale')?.timeSec).toBeCloseTo(0.6, 2);

    // Remove a keyframe cleanly
    const kfToRemove = trimmedRight.keyframes[0].id;
    const afterRemove = removeClipKeyframe(trimmed, right.id, kfToRemove);
    expect(afterRemove.clips.find((c) => c.id === right.id)!.keyframes.some((k) => k.id === kfToRemove)).toBe(false);
  });

  it('normalizes audio DSP params, evaluates auto-ducking attenuation, and validates audioProcessing bounds', async () => {
    const {
      evaluateAutoDuckingGainFactor,
      getActiveClipsAtTime,
      normalizeAudioProcessing,
    } = await import('../../src/core/editing/evaluation');
    const {
      addTrackToProject,
      updateClipInProject,
    } = await import('../../src/core/editing/commands');
    const { validateNarrativeProject } = await import('../../src/core/validation');

    const p0 = createEmptyProject({ name: 'Audio DSP Unit' });
    const voiceAsset: MediaAsset = {
      id: 'med_voice_1',
      name: 'voice.wav',
      originalName: 'voice.wav',
      kind: 'audio',
      relativePath: 'media/voice.wav',
      sizeBytes: 50_000,
      mimeType: 'audio/wav',
      durationSec: 4,
      hasVideo: false,
      hasAudio: true,
      createdAt: new Date().toISOString(),
    };
    const musicAsset: MediaAsset = {
      ...voiceAsset,
      id: 'med_music_1',
      name: 'music.wav',
      originalName: 'music.wav',
    };

    const aTrack1 = p0.tracks.find((t) => t.type === 'audio')!;
    const a2Res = addTrackToProject({ ...p0, media: [voiceAsset, musicAsset] }, 'audio', 'Música');
    const vAdded = addClipFromAssetToProject(a2Res.project, aTrack1.id, voiceAsset, 1);
    let state = addClipFromAssetToProject(vAdded.project, a2Res.track.id, musicAsset, 0).project;
    const musicClipId = state.clips[1].id;

    state = updateClipInProject(state, musicClipId, {
      audioProcessing: {
        highPassHz: 90,
        eqLowDb: 4,
        eqMidDb: -3,
        eqHighDb: 2,
        denoise: 0.5,
        compressorEnabled: true,
        compressorThresholdDb: -18,
        compressorRatio: 4,
        limiterEnabled: true,
        autoDucking: true,
      },
    });

    const musicClip = state.clips.find((c) => c.id === musicClipId)!;
    const dsp = normalizeAudioProcessing(musicClip);
    expect(dsp.hasActiveDsp).toBe(true);
    expect(dsp.autoDucking).toBe(true);
    expect(dsp.highPassHz).toBe(90);

    // At t=0.5 only music plays -> no ducking attenuation
    const activeBefore = getActiveClipsAtTime(state, 0.5);
    expect(evaluateAutoDuckingGainFactor(musicClip, activeBefore, state.tracks)).toBe(1);

    // At t=1.5 voice plays on aTrack1 -> music gets attenuated dynamically from model threshold/ratio
    const activeDuringVoice = getActiveClipsAtTime(state, 1.5);
    const defaultDuckGain = evaluateAutoDuckingGainFactor(
      musicClip,
      activeDuringVoice,
      state.tracks
    );
    expect(defaultDuckGain).toBeGreaterThan(0.1);
    expect(defaultDuckGain).toBeLessThan(0.35);

    // Schema validation accepts valid audioProcessing and rejects out-of-range values
    expect(validateNarrativeProject(state).ok).toBe(true);
    const badState = updateClipInProject(state, musicClipId, {
      audioProcessing: { eqLowDb: 42 },
    });
    expect(validateNarrativeProject(badState).ok).toBe(false);
  });

  it('parses and samples Adobe .cube 3D LUTs accurately and rejects malformed LUT files', async () => {
    const {
      getBuiltinCubeLutText,
      parseCubeLut,
      sampleCubeLutTrilinear,
    } = await import('../../src/core/color/cubeLut');

    const text = getBuiltinCubeLutText('teal_orange');
    expect(text).toBeTruthy();
    const parsed = parseCubeLut(text!);
    expect(parsed.size).toBe(17);
    expect(parsed.title).toBe('Teal & Orange Cine');
    expect(parsed.data.length).toBe(17 * 17 * 17 * 3);

    // Shadow neutral pushes slightly toward teal (blue > red), highlights stay warm
    const shadowSample = sampleCubeLutTrilinear(parsed, 0.15, 0.15, 0.15);
    expect(shadowSample[2]).toBeGreaterThan(shadowSample[0]);
    const highlightSample = sampleCubeLutTrilinear(parsed, 0.85, 0.85, 0.85);
    expect(highlightSample[0]).toBeGreaterThan(highlightSample[2]);

    // Rejects empty, 1D LUTs, and wrong entry counts
    expect(() => parseCubeLut('')).toThrow();
    expect(() => parseCubeLut('LUT_1D_SIZE 16\n0 0 0\n')).toThrow(/LUT 3D/i);
    expect(() => parseCubeLut('LUT_3D_SIZE 4\n0 0 0\n1 1 1\n')).toThrow(/entradas/i);
  });

  it('compiles halftone nodes without pending flags, converts adjustment halftone to DAG, evaluates kinetic text & LUT parity, and validates lut3d paths', async () => {
    const { compileCompositorGraph, createNodeTemplate } = await import(
      '../../src/core/compositor/nodeGraph'
    );
    const {
      addAdjustmentClipToProject,
      addTextClipToProject,
      addTrackToProject,
      convertAdjustmentClipToNodeGraph,
      updateClipInProject,
    } = await import('../../src/core/editing/commands');
    const { evaluateClipParityState } = await import('../../src/core/editing/evaluation');
    const { validateNarrativeProject } = await import('../../src/core/validation');

    // 1. Standalone DAG with halftone must compile cleanly (no pending nodes, no errors)
    const mediaIn = createNodeTemplate('media_in', 'n_in');
    const halftone = createNodeTemplate('halftone', 'n_hf');
    halftone.params = { dotSize: 10, intensity: 0.6 };
    const output = createNodeTemplate('output', 'n_out');
    const hfGraph = {
      enabled: true,
      nodes: [mediaIn, halftone, output],
      edges: [
        { id: 'e1', fromNodeId: 'n_in', fromPort: 'out', toNodeId: 'n_hf', toPort: 'in' },
        { id: 'e2', fromNodeId: 'n_hf', fromPort: 'out', toNodeId: 'n_out', toPort: 'in' },
      ],
    };
    const compiled = compileCompositorGraph(hfGraph);
    expect(compiled.hasErrors).toBe(false);
    expect(compiled.hasPendingActiveNodes).toBe(false);
    expect(compiled.orderedActiveNodes.map((n) => n.kind)).toEqual(['media_in', 'halftone', 'output']);

    // 2. Adjustment layer with halftone > 0.02 converts to DAG including a halftone node
    const p0 = createEmptyProject({ name: 'Phase D Unit' });
    const adjTrack = addTrackToProject(p0, 'adjustment', 'Ajustes VFX');
    const adjAdded = addAdjustmentClipToProject(adjTrack.project, adjTrack.track.id, 0, 3, 'Cómic', 'none');
    let state = updateClipInProject(adjAdded.project, adjAdded.clip.id, {
      colorCorrection: {
        ...adjAdded.clip.colorCorrection!,
        halftone: 0.5,
        lut3d: { name: 'Teal & Orange Cine', source: 'preset', presetId: 'teal_orange', intensity: 0.7 },
      },
    });
    const adjClip = state.clips.find((c) => c.id === adjAdded.clip.id)!;
    const convertedGraph = convertAdjustmentClipToNodeGraph(adjClip);
    expect(convertedGraph.nodes.some((n) => n.kind === 'halftone')).toBe(true);

    // 3. Parity evaluation on adjustment + kinetic text presets + long shadow
    const parityAdj = evaluateClipParityState(adjClip, adjTrack.track, state.tracks, 1.0);
    expect(parityAdj.colorCorrection?.halftone).toBe(0.5);
    expect(parityAdj.colorCorrection?.lut3d?.presetId).toBe('teal_orange');
    expect(parityAdj.unsupportedExportFeatures).toHaveLength(0);

    const tTrack = state.tracks.find((t) => t.type === 'text')!;
    const txtType = addTextClipToProject(state, tTrack.id, 0, 3, 'Hola Mundo');
    state = updateClipInProject(txtType.project, txtType.clip.id, {
      textStyle: {
        ...txtType.clip.textStyle!,
        longShadow: true,
        kineticPreset: 'typewriter',
      },
    });
    const twClip = state.clips.find((c) => c.id === txtType.clip.id)!;
    const twEarly = evaluateClipParityState(twClip, tTrack, state.tracks, 0.15);
    const twEnd = evaluateClipParityState(twClip, tTrack, state.tracks, 2.5);
    expect(twEarly.textStyle!.visibleText.length).toBeLessThan(twEnd.textStyle!.visibleText.length);
    expect(twEnd.textStyle!.visibleText).toBe('Hola Mundo');
    expect(twEnd.textStyle!.longShadow).toBe(true);
    expect(twEnd.unsupportedExportFeatures).toHaveLength(0);

    const bounceClip = {
      ...twClip,
      textStyle: { ...twClip.textStyle!, kineticPreset: 'bounce' as const },
    };
    const bStart = evaluateClipParityState(bounceClip, tTrack, state.tracks, 0.08);
    expect(bStart.textStyle!.kineticOffsetYNorm).not.toBe(0);
    expect(bStart.textStyle!.kineticAlphaFactor).toBeLessThan(1);

    const slideClip = {
      ...twClip,
      textStyle: { ...twClip.textStyle!, kineticPreset: 'slide-up' as const },
    };
    const sStart = evaluateClipParityState(slideClip, tTrack, state.tracks, 0.05);
    const sEnd = evaluateClipParityState(slideClip, tTrack, state.tracks, 1.0);
    expect(sStart.textStyle!.kineticOffsetYNorm).toBeGreaterThan(0);
    expect(sEnd.textStyle!.kineticOffsetYNorm).toBe(0);
    expect(sEnd.textStyle!.kineticAlphaFactor).toBe(1);

    // 4. Schema validation for lut3d presets & safe vs unsafe .cube paths
    expect(validateNarrativeProject(state).ok).toBe(true);
    const customValid = updateClipInProject(state, adjClip.id, {
      colorCorrection: {
        ...adjClip.colorCorrection!,
        lut3d: { name: 'Custom', source: 'file', relativePath: 'luts/grade_01.cube', intensity: 0.8 },
      },
    });
    expect(validateNarrativeProject(customValid).ok).toBe(true);

    const badPreset = updateClipInProject(state, adjClip.id, {
      colorCorrection: {
        ...adjClip.colorCorrection!,
        lut3d: { name: 'Bad', source: 'preset', presetId: 'non_existent', intensity: 0.8 },
      },
    });
    expect(validateNarrativeProject(badPreset).ok).toBe(false);

    const badTraversal = updateClipInProject(state, adjClip.id, {
      colorCorrection: {
        ...adjClip.colorCorrection!,
        lut3d: { name: 'Evil', source: 'file', relativePath: 'luts/../secret.cube', intensity: 0.8 },
      },
    });
    expect(validateNarrativeProject(badTraversal).ok).toBe(false);
  });
});

describe('Phase 2 Decoupled Raster Compositor, Formal Ports, Cache & Cancellation', () => {
  it('processes all 5 core nodes with verifiable RGBA pixel math (media_in, transform_2d with anchor, color_grade, merge, output)', async () => {
    const {
      createBase5NodeGraph,
      createNodeTemplate,
    } = await import('../../src/core/compositor/nodeGraph');
    const {
      RasterCompositorEngine,
      createRasterFrame,
      readRasterPixel,
    } = await import('../../src/core/compositor/rasterEngine');

    const engine = new RasterCompositorEngine(12);
    const W = 40;
    const H = 40;

    // 1. Transform 2D with top-left anchor (anchorX: 0, anchorY: 0, scale: 0.5) pins (0,0) and leaves bottom-right transparent
    const baseSrc = createRasterFrame(W, H, [200, 60, 40, 255]);
    const nIn = createNodeTemplate('media_in', 'n_in');
    const nTr = createNodeTemplate('transform_2d', 'n_tr');
    nTr.params = { x: 0, y: 0, scale: 0.5, rotation: 0, anchorX: 0, anchorY: 0, opacity: 0.5 };
    const nOut = createNodeTemplate('output', 'n_out');

    const trRes = engine.executeGraph({
      graph: {
        enabled: true,
        nodes: [nIn, nTr, nOut],
        edges: [
          { id: 'e1', fromNodeId: 'n_in', fromPort: 'out', toNodeId: 'n_tr', toPort: 'in' },
          { id: 'e2', fromNodeId: 'n_tr', fromPort: 'out', toNodeId: 'n_out', toPort: 'in' },
        ],
      },
      cacheNamespace: 'unit_tr',
      width: W,
      height: H,
      timelineSignature: 'f0',
      renderTimelineFrame: () => baseSrc,
    });

    expect(trRes.error).toBeUndefined();
    expect(trRes.outputFrame).not.toBeNull();
    const topLeftPx = readRasterPixel(trRes.outputFrame!, 5, 5);
    expect(topLeftPx[0]).toBe(200);
    expect(topLeftPx[3]).toBeCloseTo(128, -1); // 0.5 opacity
    const bottomRightPx = readRasterPixel(trRes.outputFrame!, 30, 30);
    expect(bottomRightPx[3]).toBe(0); // scaled to 0.5 anchored top-left

    // 2. Color Grade on neutral gray (temperature & brightness) and chromatic input (saturation = 0)
    const nCg = createNodeTemplate('color_grade', 'n_cg');
    nCg.params = {
      brightness: 0.1,
      exposure: 0,
      contrast: 1.0,
      saturation: 1.0,
      temperature: 0.6,
      lift: 0,
      gamma: 1,
      gain: 1,
    };
    const neutralSrc = createRasterFrame(W, H, [120, 120, 120, 255]);
    const warmRes = engine.executeGraph({
      graph: {
        enabled: true,
        nodes: [nIn, nCg, nOut],
        edges: [
          { id: 'e1', fromNodeId: 'n_in', fromPort: 'out', toNodeId: 'n_cg', toPort: 'in' },
          { id: 'e2', fromNodeId: 'n_cg', fromPort: 'out', toNodeId: 'n_out', toPort: 'in' },
        ],
      },
      cacheNamespace: 'unit_cg_warm',
      width: W,
      height: H,
      timelineSignature: 'gray',
      renderTimelineFrame: () => neutralSrc,
    });
    const warmPx = readRasterPixel(warmRes.outputFrame!, 10, 10);
    expect(warmPx[0]).toBeGreaterThan(warmPx[1]); // R boosted by warm temperature + brightness
    expect(warmPx[1]).toBeGreaterThan(warmPx[2]); // B cooled

    nCg.params = { brightness: 0, exposure: 0, contrast: 1, saturation: 0, temperature: 0 };
    const chromaSrc = createRasterFrame(W, H, [200, 100, 50, 255]);
    const desatRes = engine.executeGraph({
      graph: {
        enabled: true,
        nodes: [nIn, nCg, nOut],
        edges: [
          { id: 'e1', fromNodeId: 'n_in', fromPort: 'out', toNodeId: 'n_cg', toPort: 'in' },
          { id: 'e2', fromNodeId: 'n_cg', fromPort: 'out', toNodeId: 'n_out', toPort: 'in' },
        ],
      },
      cacheNamespace: 'unit_cg_desat',
      width: W,
      height: H,
      timelineSignature: 'chroma',
      renderTimelineFrame: () => chromaSrc,
    });
    const grayPx = readRasterPixel(desatRes.outputFrame!, 10, 10);
    expect(grayPx[0]).toBe(grayPx[1]);
    expect(grayPx[1]).toBe(grayPx[2]);

    // 3. Merge modes (over, screen, multiply, add) on base_5 graph + external media asset
    const greenAsset: MediaAsset = {
      id: 'med_green',
      name: 'green.png',
      originalName: 'green.png',
      kind: 'image',
      relativePath: 'media/green.png',
      sizeBytes: 100,
      mimeType: 'image/png',
      durationSec: 5,
      hasVideo: true,
      hasAudio: false,
      createdAt: new Date().toISOString(),
    };
    const greenFrame = createRasterFrame(W, H, [0, 200, 0, 255]);
    const blueFrame = createRasterFrame(W, H, [0, 0, 200, 255]);

    const gMerge = createBase5NodeGraph(true);
    const mediaNode = gMerge.nodes.find((n) => n.kind === 'media_in')!;
    const colorNode = gMerge.nodes.find((n) => n.kind === 'color_grade')!;
    const trNode = gMerge.nodes.find((n) => n.kind === 'transform_2d')!;
    const mergeNode = gMerge.nodes.find((n) => n.kind === 'merge')!;

    // Use a second media_in node for fg green, keep bg blue via neutral color grade
    const fgMediaNode = createNodeTemplate('media_in', 'node_fg_media');
    fgMediaNode.params = { source: 'media', mediaId: 'med_green' };
    gMerge.nodes.push(fgMediaNode);
    colorNode.params = { brightness: 0, exposure: 0, contrast: 1, saturation: 1, temperature: 0 };
    trNode.params = { x: 0, y: 0, scale: 1, rotation: 0, anchorX: 0.5, anchorY: 0.5, opacity: 1 };
    gMerge.edges = gMerge.edges.map((e) =>
      e.toNodeId === trNode.id ? { ...e, fromNodeId: fgMediaNode.id } : e
    );

    const resolveGreen = (id: string) =>
      id === 'med_green' ? { frame: greenFrame, asset: greenAsset, frameSignature: 'green_v1' } : null;

    mergeNode.params = { mode: 'over', mix: 0.5 };
    const overRes = engine.executeGraph({
      graph: gMerge,
      cacheNamespace: 'unit_merge',
      width: W,
      height: H,
      timelineSignature: 'blue',
      renderTimelineFrame: () => blueFrame,
      resolveMediaSource: resolveGreen,
    });
    const overPx = readRasterPixel(overRes.outputFrame!, 20, 20);
    expect(overPx[1]).toBeGreaterThan(95);
    expect(overPx[1]).toBeLessThan(110);
    expect(overPx[2]).toBeGreaterThan(95);
    expect(overPx[2]).toBeLessThan(110);

    mergeNode.params = { mode: 'screen', mix: 1 };
    const screenRes = engine.executeGraph({
      graph: gMerge,
      cacheNamespace: 'unit_merge',
      width: W,
      height: H,
      timelineSignature: 'blue',
      renderTimelineFrame: () => blueFrame,
      resolveMediaSource: resolveGreen,
    });
    const screenPx = readRasterPixel(screenRes.outputFrame!, 20, 20);
    expect(screenPx).toEqual([0, 200, 200, 255]);

    mergeNode.params = { mode: 'multiply', mix: 1 };
    const multRes = engine.executeGraph({
      graph: gMerge,
      cacheNamespace: 'unit_merge',
      width: W,
      height: H,
      timelineSignature: 'blue',
      renderTimelineFrame: () => blueFrame,
      resolveMediaSource: resolveGreen,
    });
    expect(readRasterPixel(multRes.outputFrame!, 20, 20)).toEqual([0, 0, 0, 255]);

    // Missing media asset raises clean node error without poisoning cache
    const brokenGraph = {
      ...gMerge,
      nodes: gMerge.nodes.map((n) =>
        n.id === mediaNode.id ? { ...n, params: { source: 'media', mediaId: 'missing_id' } } : n
      ),
    };
    const errRes = engine.executeGraph({
      graph: brokenGraph,
      cacheNamespace: 'unit_err',
      width: W,
      height: H,
      timelineSignature: 'blue',
      renderTimelineFrame: () => blueFrame,
      resolveMediaSource: resolveGreen,
    });
    expect(errRes.outputFrame).toBeNull();
    expect(errRes.error).toBeTruthy();
    expect(errRes.nodeReports[mediaNode.id].status).toBe('error');

    engine.dispose();
  });

  it('enforces formal port data types, Merge bg/fg validation, cycles, and selective execution', async () => {
    const {
      compileCompositorGraph,
      createBase5NodeGraph,
      createNodeTemplate,
      NODE_DEFINITIONS,
      validateEdgeConnection,
    } = await import('../../src/core/compositor/nodeGraph');

    const base5 = createBase5NodeGraph(true);

    // Reject nonexistent target port
    expect(
      validateEdgeConnection(base5, 'node_media_base', 'out', 'node_merge_base', 'in').ok
    ).toBe(false);

    // Merge must reject identical source:port on both bg and fg
    const dupMergeSource = validateEdgeConnection(
      base5,
      'node_color_base',
      'out',
      'node_merge_base',
      'fg'
    );
    expect(dupMergeSource.ok).toBe(false);
    expect(dupMergeSource.error).toMatch(/misma salida/i);

    // Replacing an existing target slot with a valid non-cyclic node succeeds
    const replaceFgOk = validateEdgeConnection(
      base5,
      'node_media_base',
      'out',
      'node_merge_base',
      'fg'
    );
    expect(replaceFgOk.ok).toBe(true);
    expect(replaceFgOk.replacesExistingOnPort).toBe(true);

    // Cycle check: connecting output downstream back to transform_2d fails
    const cyclicAttempt = validateEdgeConnection(
      base5,
      'node_out_base',
      'out', // even before checking outSpec, or node_merge_base -> node_transform_base
      'node_transform_base',
      'in'
    );
    expect(cyclicAttempt.ok).toBe(false);
    expect(
      validateEdgeConnection(base5, 'node_merge_base', 'out', 'node_transform_base', 'in').ok
    ).toBe(false);

    // Type mismatch check with typed mask port
    const customDefs = {
      ...NODE_DEFINITIONS,
      mask: {
        ...NODE_DEFINITIONS.mask,
        outputs: [{ name: 'out', label: 'Mask', dataType: 'mask' as const }],
      },
    };
    const maskNode = createNodeTemplate('mask', 'n_mask_typed');
    const typedGraph = { ...base5, nodes: [...base5.nodes, maskNode] };
    const typeMismatch = validateEdgeConnection(
      typedGraph,
      'n_mask_typed',
      'out',
      'node_out_base',
      'in',
      customDefs
    );
    expect(typeMismatch.ok).toBe(false);
    expect(typeMismatch.error).toMatch(/incompatibles/i);

    // Merge with fg connected and no bg fails compilation cleanly
    const noBgGraph = {
      ...base5,
      edges: base5.edges.filter((e) => !(e.toNodeId === 'node_merge_base' && e.toPort === 'bg')),
    };
    const noBgCompiled = compileCompositorGraph(noBgGraph);
    expect(noBgCompiled.hasErrors).toBe(true);
    expect(noBgCompiled.nodeDiagnostics['node_merge_base'].status).toBe('error');
  });

  it('caches unchanged nodes, invalidates selectively on changes, evicts LRU safely, and aborts obsolete runs via AbortSignal', async () => {
    const {
      createBase5NodeGraph,
      createNodeTemplate,
      inspectProjectExportCompatibility,
    } = await import('../../src/core/compositor/nodeGraph');
    const {
      RasterCompositorEngine,
      createRasterFrame,
    } = await import('../../src/core/compositor/rasterEngine');

    const engine = new RasterCompositorEngine(4); // Intentionally small LRU cap (4 < 5 nodes) to verify eviction
    const srcFrame = createRasterFrame(32, 32, [100, 140, 180, 255]);
    const graph = createBase5NodeGraph(true);

    // Run 1: executes active 5 nodes; evicts oldest during 5th node insertion
    const r1 = engine.executeGraph({
      graph,
      cacheNamespace: 'cache_test',
      width: 32,
      height: 32,
      timelineSignature: 't0',
      renderTimelineFrame: () => srcFrame,
    });
    expect(r1.cancelled).toBe(false);
    expect(r1.outputFrame).not.toBeNull();
    expect(r1.nodeReports['node_out_base'].status).toBe('executed');
    expect(engine.getCacheStats().size).toBe(4);
    expect(engine.getCacheStats().evicted).toBeGreaterThanOrEqual(1);

    // Larger cache to test pure hit + downstream selective invalidation
    const largeEngine = new RasterCompositorEngine(12);
    const orphanBlur = createNodeTemplate('blur', 'node_orphan_b');
    const gLarge = { ...createBase5NodeGraph(true), nodes: [...graph.nodes, orphanBlur] };

    const first = largeEngine.executeGraph({
      graph: gLarge,
      cacheNamespace: 'inv',
      width: 32,
      height: 32,
      timelineSignature: 't0',
      renderTimelineFrame: () => srcFrame,
    });
    expect(first.nodeReports['node_orphan_b'].status).toBe('skipped');
    expect(first.nodeReports['node_color_base'].status).toBe('executed');

    const second = largeEngine.executeGraph({
      graph: gLarge,
      cacheNamespace: 'inv',
      width: 32,
      height: 32,
      timelineSignature: 't0',
      renderTimelineFrame: () => srcFrame,
    });
    expect(second.cacheHits).toBe(5);
    expect(second.nodeReports['node_out_base'].status).toBe('cached');

    // Mutate only transform_2d -> media_in & color_grade stay cached, downstream re-executes!
    const mutated = {
      ...gLarge,
      nodes: gLarge.nodes.map((n) =>
        n.id === 'node_transform_base' ? { ...n, params: { ...n.params, x: 0.25 } } : n
      ),
    };
    const third = largeEngine.executeGraph({
      graph: mutated,
      cacheNamespace: 'inv',
      width: 32,
      height: 32,
      timelineSignature: 't0',
      renderTimelineFrame: () => srcFrame,
    });
    expect(third.nodeReports['node_media_base'].status).toBe('cached');
    expect(third.nodeReports['node_color_base'].status).toBe('cached');
    expect(third.nodeReports['node_transform_base'].status).toBe('executed');
    expect(third.nodeReports['node_merge_base'].status).toBe('executed');
    expect(third.nodeReports['node_out_base'].status).toBe('executed');

    // AbortController cancellation avoids executing or polluting output
    const ac = new AbortController();
    ac.abort();
    const abortedRes = largeEngine.executeGraph({
      graph: mutated,
      cacheNamespace: 'inv',
      width: 32,
      height: 32,
      timelineSignature: 't1',
      renderTimelineFrame: () => srcFrame,
      signal: ac.signal,
    });
    expect(abortedRes.cancelled).toBe(true);
    expect(abortedRes.outputFrame).toBeNull();

    // Compatibility inspection allows unlocked scene_3d and still blocks unknown/unimplemented nodes
    const projOk = { ...createEmptyProject({ name: 'Compat' }), nodeGraph: gLarge };
    expect(inspectProjectExportCompatibility(projOk).canExport).toBe(true);

    const unlockedScene3dProj = {
      ...projOk,
      nodeGraph: {
        ...gLarge,
        nodes: [...gLarge.nodes, createNodeTemplate('scene_3d', 'n_s3d')],
        edges: [
          ...gLarge.edges.filter((e) => e.toNodeId !== 'node_out_base'),
          { id: 'ep1', fromNodeId: 'n_s3d', fromPort: 'out', toNodeId: 'node_out_base', toPort: 'in' },
        ],
      },
    };
    expect(inspectProjectExportCompatibility(unlockedScene3dProj).canExport).toBe(true);

    const pendingProj = {
      ...projOk,
      nodeGraph: {
        ...gLarge,
        nodes: [
          ...gLarge.nodes,
          {
            ...createNodeTemplate('scene_3d', 'n_unknown_pending'),
            kind: 'future_vfx_op' as unknown as 'scene_3d',
          },
        ],
        edges: [
          ...gLarge.edges.filter((e) => e.toNodeId !== 'node_out_base'),
          {
            id: 'ep1',
            fromNodeId: 'n_unknown_pending',
            fromPort: 'out',
            toNodeId: 'node_out_base',
            toPort: 'in',
          },
        ],
      },
    };
    const compatFail = inspectProjectExportCompatibility(pendingProj);
    expect(compatFail.canExport).toBe(false);
    expect(compatFail.pendingNodes.some((p) => p.nodeId === 'n_unknown_pending')).toBe(true);

    expect(largeEngine.invalidateNamespace('inv')).toBe(5);
    largeEngine.dispose();
    engine.dispose();
  });
});




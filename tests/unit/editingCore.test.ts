import { describe, expect, it } from 'vitest';
import {
  addClipFromAssetToProject,
  addTextClipToProject,
  addTrackToProject,
  createEmptyProject,
  deleteClipFromProject,
  duplicateClipInProject,
  HistoryManager,
  moveClipInProject,
  snapTime,
  splitClipInProject,
  trimClipInProject,
  updateTrackInProject,
} from '../../src/core/editing/commands';
import type { MediaAsset } from '../../src/core/types';

function makeVideoAsset(durationSec = 10): MediaAsset {
  return {
    id: 'med_test_1',
    name: 'entrevista.mp4',
    originalName: 'entrevista.mp4',
    kind: 'video',
    relativePath: 'media/entrevista.mp4',
    sizeBytes: 2_500_000,
    mimeType: 'video/mp4',
    durationSec,
    width: 1920,
    height: 1080,
    fps: 30,
    videoCodec: 'h264',
    audioCodec: 'aac',
    sampleRate: 48000,
    channels: 2,
    hasVideo: true,
    hasAudio: true,
    createdAt: new Date().toISOString(),
  };
}

describe('Editing Core (Non-Destructive Timeline & Command History)', () => {
  it('creates clips, splits accurately at playhead, and trims without exceeding source duration', () => {
    const base = createEmptyProject({ name: 'Test Core', aspectRatio: '16:9', fps: 30 });
    const asset = makeVideoAsset(10);
    const withMedia = { ...base, media: [asset] };
    const videoTrackId = withMedia.tracks.find((t) => t.type === 'video')!.id;

    const added = addClipFromAssetToProject(withMedia, videoTrackId, asset, 2);
    expect(added.project.clips).toHaveLength(1);
    expect(added.clip.startSec).toBe(2);
    expect(added.clip.durationSec).toBe(10);

    // Split at t = 6s (4s into the clip)
    const split = splitClipInProject(added.project, added.clip.id, 6);
    expect(split.rightClipId).toBeTruthy();
    expect(split.project.clips).toHaveLength(2);

    const [left, right] = split.project.clips;
    expect(left.startSec).toBe(2);
    expect(left.durationSec).toBe(4);
    expect(left.sourceInSec).toBe(0);
    expect(left.sourceOutSec).toBe(4);

    expect(right.startSec).toBe(6);
    expect(right.durationSec).toBe(6);
    expect(right.sourceInSec).toBe(4);
    expect(right.sourceOutSec).toBe(10);

    // Try trimming right clip beyond source end (10s) -> clamped to max available 6s
    const trimmedPastEnd = trimClipInProject(split.project, right.id, 'end', 5);
    const updatedRight = trimmedPastEnd.clips.find((c) => c.id === right.id)!;
    expect(updatedRight.durationSec).toBe(6);

    // Trim start of right clip forward by 2s
    const trimmedStart = trimClipInProject(trimmedPastEnd, right.id, 'start', 2);
    const trimmedRight = trimmedStart.clips.find((c) => c.id === right.id)!;
    expect(trimmedRight.startSec).toBe(8);
    expect(trimmedRight.sourceInSec).toBe(6);
    expect(trimmedRight.durationSec).toBe(4);
  });

  it('supports multi-step undo and redo via HistoryManager', () => {
    const history = new HistoryManager(20);
    const p0 = createEmptyProject({ name: 'Undo Test' });
    const textTrackId = p0.tracks.find((t) => t.type === 'text')!.id;

    const r1 = addTextClipToProject(p0, textTrackId, 0, 3, 'Escena 1');
    history.record(p0, 'Añadir texto 1');

    const r2 = duplicateClipInProject(r1.project, r1.clip.id);
    history.record(r1.project, 'Duplicar texto');

    const p3 = deleteClipFromProject(r2.project, r1.clip.id);
    history.record(r2.project, 'Eliminar texto 1');

    expect(p3.clips).toHaveLength(1);
    expect(history.canUndo()).toBe(true);

    const u1 = history.undo(p3)!;
    expect(u1.clips).toHaveLength(2);

    const u2 = history.undo(u1)!;
    expect(u2.clips).toHaveLength(1);

    const u3 = history.undo(u2)!;
    expect(u3.clips).toHaveLength(0);
    expect(history.canUndo()).toBe(false);

    const re1 = history.redo(u3)!;
    expect(re1.clips).toHaveLength(1);
    const re2 = history.redo(re1)!;
    expect(re2.clips).toHaveLength(2);
  });

  it('prevents modifications on locked tracks and performs magnetic snapping', () => {
    const p0 = createEmptyProject({ name: 'Lock & Snap' });
    const asset = makeVideoAsset(5);
    const pMedia = { ...p0, media: [asset] };
    const vTrackId = pMedia.tracks.find((t) => t.type === 'video')!.id;

    const c1 = addClipFromAssetToProject(pMedia, vTrackId, asset, 0);
    const c2 = addClipFromAssetToProject(c1.project, vTrackId, asset, 7);

    // Snap near c1 end (5.0s)
    const snap = snapTime(5.12, c2.project, 10, c2.clip.id, 0.2);
    expect(snap.snappedSec).toBe(5);

    // Lock track -> moveClipInProject should be a no-op
    const locked = updateTrackInProject(c2.project, vTrackId, { locked: true });
    const attemptedMove = moveClipInProject(locked, c2.clip.id, 12);
    expect(attemptedMove.clips.find((c) => c.id === c2.clip.id)!.startSec).toBe(7);

    // Add extra track works
    const withNewTrack = addTrackToProject(locked, 'audio', 'Música');
    expect(withNewTrack.track.name).toBe('Música');
    expect(withNewTrack.project.tracks).toHaveLength(4);
  });

  it('maintains speed-aware duration, trim bounds, parity evaluation, and multiclip render order', async () => {
    const {
      setClipSpeedInProject,
    } = await import('../../src/core/editing/commands');
    const {
      buildAtempoChain,
      computeFitDimensions,
      computeSourceTimeAtLocalSec,
      evaluateClipParityState,
      getActiveClipsAtTime,
    } = await import('../../src/core/editing/evaluation');

    const p0 = createEmptyProject({ name: 'Parity Test', width: 1920, height: 1080 });
    const asset = makeVideoAsset(8);
    const vTrack1 = p0.tracks.find((t) => t.type === 'video')!;
    const vTrack2Res = addTrackToProject(p0, 'video', 'Video 2');
    const pWithTrack = { ...vTrack2Res.project, media: [asset] };

    // Insert two instances of the same video on separate tracks
    const ins1 = addClipFromAssetToProject(pWithTrack, vTrack1.id, asset, 0);
    const ins2 = addClipFromAssetToProject(ins1.project, vTrack2Res.track.id, asset, 1);

    // Set instance 1 to 2x speed -> 8s source becomes 4s on timeline
    const sped = setClipSpeedInProject(ins2.project, ins1.clip.id, 2);
    const c1 = sped.clips.find((c) => c.id === ins1.clip.id)!;
    expect(c1.speed).toBe(2);
    expect(c1.durationSec).toBe(4);
    expect(computeSourceTimeAtLocalSec(c1, 1.5)).toBeCloseTo(3.0, 3);

    // Trim end by -1s on 2x clip -> duration 3s, sourceOutSec = 6s
    const trimmed = trimClipInProject(sped, c1.id, 'end', -1);
    const c1Trimmed = trimmed.clips.find((c) => c.id === c1.id)!;
    expect(c1Trimmed.durationSec).toBe(3);
    expect(c1Trimmed.sourceOutSec).toBe(6);

    // Active clips at t=1.5s preserves track order (v1 under v2)
    const active = getActiveClipsAtTime(trimmed, 1.5);
    expect(active.map((a) => a.clip.id)).toEqual([ins1.clip.id, ins2.clip.id]);

    // Parity evaluation for muted/hidden states & atempo chain
    const hiddenTrack = { ...vTrack1, hidden: true, muted: false, volume: 1.5 };
    const parity = evaluateClipParityState(
      {
        ...c1Trimmed,
        volume: 1.0,
        transform: { x: 0.2, y: -0.1, scale: 0.5, rotationDeg: 45, opacity: 0.7 },
      },
      hiddenTrack
    );
    expect(parity.isVisuallyVisible).toBe(false);
    expect(parity.isAudible).toBe(true);
    expect(parity.effectiveVolume).toBe(1.5);
    expect(parity.transform.rotationDeg).toBe(45);

    expect(buildAtempoChain(0.25)).toEqual(['atempo=0.5000', 'atempo=0.5000']);
    expect(buildAtempoChain(4.0)).toEqual(['atempo=2.0000', 'atempo=2.0000']);
    expect(buildAtempoChain(1.5)).toEqual(['atempo=1.5000']);

    const fit = computeFitDimensions(1280, 720, 1920, 1080, 0.5);
    expect(fit.evenW).toBe(960);
    expect(fit.evenH).toBe(540);
  });

  it('enforces Simple mode 6-video/6-audio quota while allowing unlimited tracks in Creator/Pro plus track duplicate/reorder/solo', async () => {
    const {
      addAdjustmentClipToProject,
      computeHardwareLoadWarning,
      convertAdjustmentClipToNodeGraph,
      duplicateTrackInProject,
      getTrackModeQuota,
      reorderTrackInProject,
      SIMPLE_MODE_MAX_AUDIO_TRACKS,
      SIMPLE_MODE_MAX_VIDEO_TRACKS,
    } = await import('../../src/core/editing/commands');
    const { doesAdjustmentAffectTrack, isTrackAudible } = await import(
      '../../src/core/editing/evaluation'
    );

    let simpleProj = createEmptyProject({ name: 'Simple Quota' });
    simpleProj = { ...simpleProj, workMode: 'simple' };

    // Starts with 1 video, 1 audio -> add up to 6 video and 6 audio
    for (let i = 1; i < SIMPLE_MODE_MAX_VIDEO_TRACKS; i++) {
      simpleProj = addTrackToProject(simpleProj, 'video').project;
    }
    for (let i = 1; i < SIMPLE_MODE_MAX_AUDIO_TRACKS; i++) {
      simpleProj = addTrackToProject(simpleProj, 'audio').project;
    }
    expect(getTrackModeQuota(simpleProj, 'video').allowed).toBe(false);
    expect(getTrackModeQuota(simpleProj, 'audio').allowed).toBe(false);
    expect(() => addTrackToProject(simpleProj, 'video')).toThrow();
    expect(() => addTrackToProject(simpleProj, 'audio')).toThrow();

    // Text & Adjustment tracks are still permitted independently of video/audio quota
    const adjTrackRes = addTrackToProject(simpleProj, 'adjustment');
    expect(adjTrackRes.track.type).toBe('adjustment');

    // Creator & Pro allow unlimited dynamic tracks and fire hardware warning above threshold
    let proProj: ReturnType<typeof createEmptyProject> = {
      ...adjTrackRes.project,
      workMode: 'pro',
    };
    for (let i = 0; i < 4; i++) {
      proProj = addTrackToProject(proProj, 'video').project;
    }
    expect(proProj.tracks.filter((t) => t.type === 'video')).toHaveLength(10);
    expect(computeHardwareLoadWarning(proProj)).toBeTruthy();

    // Track duplicate & reorder preserve clips
    const v1 = proProj.tracks.find((t) => t.type === 'video')!;
    const asset = makeVideoAsset(5);
    const withClip = addClipFromAssetToProject({ ...proProj, media: [asset] }, v1.id, asset, 1);
    const dupTrack = duplicateTrackInProject(withClip.project, v1.id, true);
    expect(dupTrack.project.clips.filter((c) => c.trackId === dupTrack.track.id)).toHaveLength(1);

    const reordered = reorderTrackInProject(dupTrack.project, dupTrack.track.id, 0);
    expect(reordered.tracks.find((t) => t.id === dupTrack.track.id)?.order).toBe(0);

    // Solo rules isolate audible tracks
    const audioTracks = reordered.tracks.filter((t) => t.type === 'audio');
    const soloedTracks = reordered.tracks.map((t) =>
      t.id === audioTracks[0].id ? { ...t, solo: true } : t
    );
    expect(isTrackAudible(soloedTracks.find((t) => t.id === audioTracks[0].id)!, soloedTracks)).toBe(true);
    expect(isTrackAudible(soloedTracks.find((t) => t.id === audioTracks[1].id)!, soloedTracks)).toBe(false);

    // Adjustment layer influence rules & unified nodeGraph conversion
    const adjAdded = addAdjustmentClipToProject(
      reordered,
      adjTrackRes.track.id,
      0,
      4,
      'Look Cine',
      'cinematic_warm'
    );
    const adjTrackOrder = adjAdded.project.tracks.find((t) => t.id === adjTrackRes.track.id)!.order;
    const targetV1 = adjAdded.project.tracks.find((t) => t.id === v1.id)!;
    const targetV2 = adjAdded.project.tracks.find((t) => t.type === 'video' && t.id !== v1.id)!;

    expect(doesAdjustmentAffectTrack(adjAdded.clip, adjTrackOrder, targetV1)).toBe(true);
    const selectiveClip = {
      ...adjAdded.clip,
      adjustment: {
        ...adjAdded.clip.adjustment!,
        influenceMode: 'selected' as const,
        targetTrackIds: [targetV1.id],
      },
    };
    expect(doesAdjustmentAffectTrack(selectiveClip, adjTrackOrder, targetV1)).toBe(true);
    expect(doesAdjustmentAffectTrack(selectiveClip, adjTrackOrder, targetV2)).toBe(false);

    const convertedGraph = convertAdjustmentClipToNodeGraph(adjAdded.clip);
    expect(convertedGraph.enabled).toBe(true);
    expect(convertedGraph.nodes.some((n) => n.kind === 'color_grade')).toBe(true);
    expect(convertedGraph.nodes.some((n) => n.kind === 'output')).toBe(true);
  });
});


import { describe, expect, it } from 'vitest';
import {
  addAdjustmentClipToProject,
  addClipFromAssetToProject,
  addEffectToClip,
  addTextClipToProject,
  addTrackToProject,
  createEmptyProject,
  duplicateTrackInProject,
  getTrackModeQuota,
  MAX_TRACK_HEIGHT_PX,
  MIN_TRACK_HEIGHT_PX,
  moveTrackByStep,
  removeTrackFromProject,
  reorderTrackInProject,
  setProjectWorkMode,
  SIMPLE_MODE_MAX_AUDIO_TRACKS,
  SIMPLE_MODE_MAX_VIDEO_TRACKS,
  toggleTrackGroupCollapsed,
  updateTrackInProject,
  upsertClipKeyframe,
} from '../../src/core/editing/commands';
import type { MediaAsset, NarrativeProject, WorkMode } from '../../src/core/types';
import { validateNarrativeProject } from '../../src/core/validation';

function makeProject(name: string, workMode: WorkMode): NarrativeProject {
  return {
    ...createEmptyProject({ name }),
    workMode,
  };
}

function sampleVideoAsset(id = 'med_vid_1'): MediaAsset {
  return {
    id,
    name: `${id}.mp4`,
    originalName: `${id}.mp4`,
    kind: 'video',
    relativePath: `media/${id}.mp4`,
    mimeType: 'video/mp4',
    sizeBytes: 2_500_000,
    durationSec: 12,
    width: 1280,
    height: 720,
    fps: 30,
    hasVideo: true,
    hasAudio: true,
    createdAt: new Date().toISOString(),
  };
}

function sampleAudioAsset(id = 'med_aud_1'): MediaAsset {
  return {
    id,
    name: `${id}.wav`,
    originalName: `${id}.wav`,
    kind: 'audio',
    relativePath: `media/${id}.wav`,
    mimeType: 'audio/wav',
    sizeBytes: 1_200_000,
    durationSec: 15,
    hasVideo: false,
    hasAudio: true,
    createdAt: new Date().toISOString(),
  };
}

function withMedia(project: NarrativeProject, assets: MediaAsset[]): NarrativeProject {
  return { ...project, media: [...project.media, ...assets] };
}

describe('Fase A8 — Pistas y modos de trabajo', () => {
  describe('Operaciones completas sobre pistas (duplicar, renombrar, reordenar, altura, color y grupos)', () => {
    it('duplica pistas con sus clips de forma profunda y aislada, y también permite duplicar sin clips', () => {
      const videoAsset = sampleVideoAsset();
      let proj = withMedia(makeProject('Duplicar Pistas', 'creator'), [videoAsset]);
      const v1 = proj.tracks.find((t) => t.type === 'video')!;

      proj = updateTrackInProject(proj, v1.id, {
        name: 'Cámara A',
        colorTag: '#EF4444',
        heightPx: 84,
        groupId: 'grp_camaras',
        groupName: 'Cámaras',
      });

      const added = addClipFromAssetToProject(proj, v1.id, videoAsset, 1.5);
      proj = added.project;
      proj = addEffectToClip(proj, added.clip.id, 'blur').project;
      proj = upsertClipKeyframe(proj, added.clip.id, 'opacity', 0.5, 0.75, 'ease-out');

      const dupWithClips = duplicateTrackInProject(proj, v1.id, true);
      proj = dupWithClips.project;

      expect(dupWithClips.track.name).toBe('Cámara A (Copia)');
      expect(dupWithClips.track.colorTag).toBe('#EF4444');
      expect(dupWithClips.track.heightPx).toBe(84);
      expect(dupWithClips.track.groupId).toBe('grp_camaras');
      expect(dupWithClips.track.groupName).toBe('Cámaras');

      const origClip = proj.clips.find((c) => c.trackId === v1.id)!;
      const clonedClip = proj.clips.find((c) => c.trackId === dupWithClips.track.id)!;
      expect(clonedClip).toBeDefined();
      expect(clonedClip.id).not.toBe(origClip.id);
      expect(clonedClip.startSec).toBe(origClip.startSec);
      expect(clonedClip.effects).toEqual(origClip.effects);
      expect(clonedClip.keyframes).toEqual(origClip.keyframes);

      // Mutating cloned clip structures must never mutate original clip
      clonedClip.effects[0].params.radius = 99;
      expect(origClip.effects[0].params.radius).not.toBe(99);

      // Verify contiguous ordering
      const sortedOrders = [...proj.tracks].sort((a, b) => a.order - b.order).map((t) => t.order);
      expect(sortedOrders).toEqual(sortedOrders.map((_, i) => i));

      // Duplicate without clips
      const dupEmpty = duplicateTrackInProject(proj, v1.id, false);
      expect(dupEmpty.project.clips.filter((c) => c.trackId === dupEmpty.track.id)).toHaveLength(0);
    });

    it('renombra pistas con sanitización, aplica altura configurable en rango, etiquetas de color y colapsa/expande grupos', () => {
      let proj = makeProject('Metadatos de Pistas', 'simple');
      const v1 = proj.tracks.find((t) => t.type === 'video')!;
      const a1 = proj.tracks.find((t) => t.type === 'audio')!;
      const addedV2 = addTrackToProject(proj, 'video', 'B-Roll', {
        colorTag: '#06B6D4',
        heightPx: 500, // should clamp to MAX_TRACK_HEIGHT_PX
        groupId: 'grp_broll',
        groupName: 'B-Roll',
      });
      proj = addedV2.project;
      expect(addedV2.track.heightPx).toBe(MAX_TRACK_HEIGHT_PX);
      expect(addedV2.track.colorTag).toBe('#06B6D4');

      // Rename with valid string and guard against empty/whitespace-only rename
      proj = updateTrackInProject(proj, v1.id, { name: '  Plano Principal  ' });
      expect(proj.tracks.find((t) => t.id === v1.id)!.name).toBe('Plano Principal');

      proj = updateTrackInProject(proj, v1.id, { name: '    ' });
      expect(proj.tracks.find((t) => t.id === v1.id)!.name).toBe('Plano Principal');

      // Clamp heightPx below minimum and above maximum
      proj = updateTrackInProject(proj, v1.id, { heightPx: 10 });
      expect(proj.tracks.find((t) => t.id === v1.id)!.heightPx).toBe(MIN_TRACK_HEIGHT_PX);

      proj = updateTrackInProject(proj, v1.id, { heightPx: 999 });
      expect(proj.tracks.find((t) => t.id === v1.id)!.heightPx).toBe(MAX_TRACK_HEIGHT_PX);

      proj = updateTrackInProject(proj, v1.id, {
        heightPx: 112,
        colorTag: '#EC4899',
        groupId: 'grp_broll',
        groupName: 'B-Roll',
      });

      // Collapse group -> both grouped tracks collapsed, ungrouped audio untouched
      proj = toggleTrackGroupCollapsed(proj, 'grp_broll');
      expect(proj.tracks.find((t) => t.id === v1.id)!.groupCollapsed).toBe(true);
      expect(proj.tracks.find((t) => t.id === addedV2.track.id)!.groupCollapsed).toBe(true);
      expect(proj.tracks.find((t) => t.id === a1.id)!.groupCollapsed).toBeFalsy();

      // Expand group again
      proj = toggleTrackGroupCollapsed(proj, 'grp_broll');
      expect(proj.tracks.find((t) => t.id === v1.id)!.groupCollapsed).toBe(false);
      expect(proj.tracks.find((t) => t.id === addedV2.track.id)!.groupCollapsed).toBe(false);
    });

    it('reordena pistas (drag & drop y paso a paso) y elimina pistas sin corromper ningún clip restante', () => {
      const videoAsset = sampleVideoAsset();
      const audioAsset = sampleAudioAsset();
      let proj = withMedia(makeProject('Integridad de Clips', 'pro'), [
        videoAsset,
        audioAsset,
      ]);

      const v1 = proj.tracks.find((t) => t.type === 'video')!;
      const a1 = proj.tracks.find((t) => t.type === 'audio')!;
      const t1 = proj.tracks.find((t) => t.type === 'text')!;
      const v2Res = addTrackToProject(proj, 'video', 'Video 2');
      proj = v2Res.project;
      const adjTrackRes = addTrackToProject(proj, 'adjustment', 'Ajustes');
      proj = adjTrackRes.project;

      // Populate clips across tracks
      const cV1 = addClipFromAssetToProject(proj, v1.id, videoAsset, 0);
      proj = cV1.project;
      const cV2 = addClipFromAssetToProject(proj, v2Res.track.id, videoAsset, 2.5);
      proj = cV2.project;
      const cA1 = addClipFromAssetToProject(proj, a1.id, audioAsset, 1);
      proj = cA1.project;
      const cT1 = addTextClipToProject(proj, t1.id, 0.5, 3, 'Subtítulo');
      proj = cT1.project;
      const cAdj = addAdjustmentClipToProject(proj, adjTrackRes.track.id, 0, 6, 'Look');
      proj = cAdj.project;
      // Target both v1 and v2 in the adjustment layer
      proj = {
        ...proj,
        clips: proj.clips.map((c) =>
          c.id === cAdj.clip.id && c.adjustment
            ? {
                ...c,
                adjustment: {
                  ...c.adjustment,
                  influenceMode: 'selected',
                  targetTrackIds: [v1.id, v2Res.track.id],
                },
              }
            : c
        ),
      };

      const clipsSnapshotBeforeReorder = structuredClone(proj.clips);

      // Drag-and-drop reorder: move last track to top, then move v1 down, then clamp out-of-bounds
      proj = reorderTrackInProject(proj, adjTrackRes.track.id, 0);
      proj = reorderTrackInProject(proj, v1.id, 999);
      proj = moveTrackByStep(proj, v1.id, -1);
      proj = reorderTrackInProject(proj, a1.id, -5);

      const orderedTracks = [...proj.tracks].sort((a, b) => a.order - b.order);
      expect(orderedTracks.map((t) => t.order)).toEqual([0, 1, 2, 3, 4]);
      expect(orderedTracks[0].id).toBe(a1.id);

      // Zero clip corruption after multiple drag-and-drop reorders
      expect(proj.clips).toEqual(clipsSnapshotBeforeReorder);

      // Now delete v2Res.track -> its clip is removed, all other clips remain intact,
      // and adjustment.targetTrackIds scrubs the deleted trackId so schema stays valid
      const otherClipsBeforeDelete = structuredClone(
        proj.clips.filter((c) => c.trackId !== v2Res.track.id && c.id !== cAdj.clip.id)
      );
      proj = removeTrackFromProject(proj, v2Res.track.id);

      expect(proj.tracks.some((t) => t.id === v2Res.track.id)).toBe(false);
      expect(proj.tracks.map((t) => t.order)).toEqual([0, 1, 2, 3]);
      expect(proj.clips.some((c) => c.trackId === v2Res.track.id)).toBe(false);

      const otherClipsAfterDelete = proj.clips.filter((c) => c.id !== cAdj.clip.id);
      expect(otherClipsAfterDelete).toEqual(otherClipsBeforeDelete);

      const adjClipAfter = proj.clips.find((c) => c.id === cAdj.clip.id)!;
      expect(adjClipAfter.adjustment?.targetTrackIds).toEqual([v1.id]);

      const validation = validateNarrativeProject(JSON.parse(JSON.stringify(proj)));
      expect(validation.ok).toBe(true);
    });
  });

  describe('Cuotas por modo de trabajo (Principiante, Creadores, Profesional)', () => {
    it('Principiante (simple) bloquea superar 6 pistas de vídeo y 6 de audio tanto al crear como al duplicar', () => {
      let proj = makeProject('Proyecto Principiante', 'simple');

      // Initial project has 1 video and 1 audio track; add 5 more of each to hit 6/6
      for (let i = 0; i < SIMPLE_MODE_MAX_VIDEO_TRACKS - 1; i++) {
        proj = addTrackToProject(proj, 'video').project;
      }
      for (let i = 0; i < SIMPLE_MODE_MAX_AUDIO_TRACKS - 1; i++) {
        proj = addTrackToProject(proj, 'audio').project;
      }

      expect(getTrackModeQuota(proj, 'video')).toMatchObject({
        allowed: false,
        current: 6,
        max: 6,
      });
      expect(getTrackModeQuota(proj, 'audio')).toMatchObject({
        allowed: false,
        current: 6,
        max: 6,
      });

      // 7th video or 7th audio must fail on addTrackToProject
      expect(() => addTrackToProject(proj, 'video')).toThrow(/máximo 6 pistas de vídeo/i);
      expect(() => addTrackToProject(proj, 'audio')).toThrow(/máximo 6 pistas de audio/i);

      // Duplicating an existing video/audio track must also be blocked at 6/6
      const firstVideo = proj.tracks.find((t) => t.type === 'video')!;
      const firstAudio = proj.tracks.find((t) => t.type === 'audio')!;
      expect(() => duplicateTrackInProject(proj, firstVideo.id)).toThrow(/máximo 6 pistas de vídeo/i);
      expect(() => duplicateTrackInProject(proj, firstAudio.id)).toThrow(/máximo 6 pistas de audio/i);
    });

    it('Creadores (creator) y Profesional (pro) permiten crear pistas de vídeo y audio sin límite', () => {
      for (const mode of ['creator', 'pro'] as const) {
        let proj = makeProject(`Sin Límite ${mode}`, mode);

        for (let i = 0; i < 12; i++) {
          proj = addTrackToProject(proj, 'video').project;
          proj = addTrackToProject(proj, 'audio').project;
        }

        const videoQuota = getTrackModeQuota(proj, 'video');
        const audioQuota = getTrackModeQuota(proj, 'audio');
        expect(videoQuota).toEqual({ allowed: true, current: 13, max: null });
        expect(audioQuota).toEqual({ allowed: true, current: 13, max: null });

        // Duplicating beyond 13 tracks also succeeds
        const anyVideo = proj.tracks.find((t) => t.type === 'video')!;
        proj = duplicateTrackInProject(proj, anyVideo.id).project;
        expect(proj.tracks.filter((t) => t.type === 'video')).toHaveLength(14);
      }
    });

    it('al pasar un proyecto Creadores/Profesional con > 6 pistas a Principiante, NO borra pistas ni clips y solo bloquea crear/duplicar nuevas de vídeo/audio', () => {
      const videoAsset = sampleVideoAsset();
      let proj = withMedia(makeProject('Proyecto Pro Grande', 'pro'), [videoAsset]);

      // Build 9 video tracks and 8 audio tracks, putting clips on the 9th video track too
      const extraVideoTrackIds: string[] = [];
      for (let i = 0; i < 8; i++) {
        const res = addTrackToProject(proj, 'video', `Video Extra ${i + 2}`);
        proj = res.project;
        extraVideoTrackIds.push(res.track.id);
      }
      for (let i = 0; i < 7; i++) {
        proj = addTrackToProject(proj, 'audio', `Audio Extra ${i + 2}`).project;
      }

      // Add clip specifically on track #9 (above simple limit)
      const track9Id = extraVideoTrackIds[extraVideoTrackIds.length - 1];
      proj = addClipFromAssetToProject(proj, track9Id, videoAsset, 3).project;

      const trackIdsBefore = proj.tracks.map((t) => t.id);
      const clipsBefore = structuredClone(proj.clips);

      // Transition pro -> simple
      const downgrade = setProjectWorkMode(proj, 'simple');
      proj = downgrade.project;

      expect(downgrade.previousMode).toBe('pro');
      expect(downgrade.nextMode).toBe('simple');
      expect(downgrade.preservedExcessTracks).toEqual({ video: 3, audio: 2 });
      expect(downgrade.warning).toMatch(/sin borrar ninguna pista existente/i);

      // Every single track and clip must still exist completely intact
      expect(proj.tracks.map((t) => t.id)).toEqual(trackIdsBefore);
      expect(proj.clips).toEqual(clipsBefore);
      expect(proj.tracks.filter((t) => t.type === 'video')).toHaveLength(9);
      expect(proj.tracks.filter((t) => t.type === 'audio')).toHaveLength(8);

      // Creating or duplicating new video/audio tracks is blocked with clear preservation message
      expect(getTrackModeQuota(proj, 'video').allowed).toBe(false);
      expect(getTrackModeQuota(proj, 'audio').allowed).toBe(false);
      expect(() => addTrackToProject(proj, 'video')).toThrow(/conserva sus 9 pistas de vídeo/i);
      expect(() => duplicateTrackInProject(proj, track9Id)).toThrow(/conserva sus 9 pistas de vídeo/i);
      expect(() => addTrackToProject(proj, 'audio')).toThrow(/conserva sus 8 pistas de audio/i);

      // Valid .narrative schema even while simple mode holds > 6 preserved tracks
      const validation = validateNarrativeProject(JSON.parse(JSON.stringify(proj)));
      expect(validation.ok).toBe(true);

      // Returning to creator restores unlimited creation without warning
      const upgrade = setProjectWorkMode(proj, 'creator');
      expect(upgrade.warning).toBeUndefined();
      expect(upgrade.preservedExcessTracks).toEqual({ video: 0, audio: 0 });
      expect(getTrackModeQuota(upgrade.project, 'video').allowed).toBe(true);
      expect(() => addTrackToProject(upgrade.project, 'video')).not.toThrow();

      // Alternatively, deleting excess video tracks while in simple mode below 6 re-enables quota
      let trimmedSimple = proj;
      for (const tid of extraVideoTrackIds.slice(0, 4)) {
        trimmedSimple = removeTrackFromProject(trimmedSimple, tid);
      }
      expect(trimmedSimple.tracks.filter((t) => t.type === 'video')).toHaveLength(5);
      expect(getTrackModeQuota(trimmedSimple, 'video').allowed).toBe(true);
      expect(() => addTrackToProject(trimmedSimple, 'video')).not.toThrow();
    });

    it('las pistas de texto, marcadores y capas de ajuste NO consumen cuota de vídeo ni de audio', () => {
      let proj = makeProject('Cuotas Especiales', 'simple');

      // Fill video (6/6) and audio (6/6) completely in simple mode
      for (let i = 0; i < SIMPLE_MODE_MAX_VIDEO_TRACKS - 1; i++) {
        proj = addTrackToProject(proj, 'video').project;
      }
      for (let i = 0; i < SIMPLE_MODE_MAX_AUDIO_TRACKS - 1; i++) {
        proj = addTrackToProject(proj, 'audio').project;
      }
      expect(getTrackModeQuota(proj, 'video').allowed).toBe(false);
      expect(getTrackModeQuota(proj, 'audio').allowed).toBe(false);

      // Adding & duplicating text, markers, and adjustment tracks must succeed freely
      for (let i = 0; i < 4; i++) {
        proj = addTrackToProject(proj, 'text', `Subtítulos ${i + 1}`).project;
        proj = addTrackToProject(proj, 'markers', `Marcadores ${i + 1}`).project;
        proj = addTrackToProject(proj, 'adjustment', `Ajuste ${i + 1}`).project;
      }

      const markerTrack = proj.tracks.find((t) => t.type === 'markers')!;
      const textTrack = proj.tracks.find((t) => t.type === 'text')!;
      const adjTrack = proj.tracks.find((t) => t.type === 'adjustment')!;

      expect(() => duplicateTrackInProject(proj, markerTrack.id)).not.toThrow();
      expect(() => duplicateTrackInProject(proj, textTrack.id)).not.toThrow();
      expect(() => duplicateTrackInProject(proj, adjTrack.id)).not.toThrow();

      expect(getTrackModeQuota(proj, 'text')).toMatchObject({ allowed: true, max: null });
      expect(getTrackModeQuota(proj, 'markers')).toMatchObject({ allowed: true, max: null });
      expect(getTrackModeQuota(proj, 'adjustment')).toMatchObject({ allowed: true, max: null });

      // Video and audio counts remain strictly 6 and 6
      expect(getTrackModeQuota(proj, 'video').current).toBe(6);
      expect(getTrackModeQuota(proj, 'audio').current).toBe(6);

      // Round-trip validation preserves markers track, colorTag, heightPx, and group fields
      const raw = JSON.parse(JSON.stringify(proj));
      raw.tracks[0].futureTrackExtension = { kept: true };
      const validated = validateNarrativeProject(raw);
      expect(validated.ok).toBe(true);
      if (validated.ok) {
        expect(validated.project.tracks.some((t) => t.type === 'markers')).toBe(true);
        expect(
          (validated.project.tracks[0] as unknown as Record<string, unknown>).futureTrackExtension
        ).toEqual({ kept: true });
      }
    });
  });
});

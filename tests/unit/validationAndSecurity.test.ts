import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  addClipFromAssetToProject,
  createEmptyProject,
} from '../../src/core/editing/commands';
import type { MediaAsset } from '../../src/core/types';
import {
  isValidProjectId,
  sanitizeFilename,
  validateNarrativeProject,
} from '../../src/core/validation';
import {
  resolveWithin,
  resolveWithinRealpath,
  SecurityPathError,
} from '../../src/server/security/paths';

function sampleAsset(id = 'med_1'): MediaAsset {
  return {
    id,
    name: 'clip.mp4',
    originalName: 'clip.mp4',
    kind: 'video',
    relativePath: 'media/clip.mp4',
    sizeBytes: 1024,
    mimeType: 'video/mp4',
    durationSec: 5,
    width: 1280,
    height: 720,
    fps: 30,
    hasVideo: true,
    hasAudio: true,
    createdAt: new Date().toISOString(),
  };
}

describe('Project Schema Validation & Path Security', () => {
  it('validates a well-formed .narrative v1.1.0 project', () => {
    const proj = createEmptyProject({ name: 'Proyecto Válido' });
    const res = validateNarrativeProject(proj);
    expect(res.ok).toBe(true);
  });

  it('rejects incompatible major format versions and malformed clips', () => {
    const proj = createEmptyProject({ name: 'Future Version' });
    const futureRes = validateNarrativeProject({ ...proj, formatVersion: '2.0.0' });
    expect(futureRes.ok).toBe(false);
    if (!futureRes.ok) {
      expect(futureRes.code).toBe('UNSUPPORTED_VERSION');
    }

    const badClipRes = validateNarrativeProject({
      ...proj,
      clips: [{ id: 'c1', trackId: 'trk_v1', startSec: -5, durationSec: 2 }],
    });
    expect(badClipRes.ok).toBe(false);
  });

  it('rejects broken referential integrity, duplicate IDs, out-of-range parameters, and unsafe relative paths', () => {
    const base = createEmptyProject({ name: 'Security Checks' });
    const asset = sampleAsset('med_1');
    const withMedia = { ...base, media: [asset] };
    const vTrackId = withMedia.tracks.find((t) => t.type === 'video')!.id;
    const added = addClipFromAssetToProject(withMedia, vTrackId, asset, 0).project;

    // Broken trackId reference
    const badTrackRef = validateNarrativeProject({
      ...added,
      clips: [{ ...added.clips[0], trackId: 'trk_missing' }],
    });
    expect(badTrackRef.ok).toBe(false);

    // Broken mediaId reference
    const badMediaRef = validateNarrativeProject({
      ...added,
      clips: [{ ...added.clips[0], mediaId: 'med_missing' }],
    });
    expect(badMediaRef.ok).toBe(false);

    // Duplicate clip IDs
    const dupClipId = validateNarrativeProject({
      ...added,
      clips: [added.clips[0], { ...added.clips[0] }],
    });
    expect(dupClipId.ok).toBe(false);

    // Speed / opacity / sourceOutSec out of bounds
    const badSpeed = validateNarrativeProject({
      ...added,
      clips: [{ ...added.clips[0], speed: 99 }],
    });
    expect(badSpeed.ok).toBe(false);

    const badSourceRange = validateNarrativeProject({
      ...added,
      clips: [{ ...added.clips[0], sourceInSec: 4, sourceOutSec: 2 }],
    });
    expect(badSourceRange.ok).toBe(false);

    // Traversal inside media.relativePath
    const badMediaPath = validateNarrativeProject({
      ...added,
      media: [{ ...asset, relativePath: 'media/../../secret.mp4' }],
    });
    expect(badMediaPath.ok).toBe(false);
  });

  it('blocks path traversal attempts, sanitizes filenames, and blocks symlink escapes', async () => {
    expect(isValidProjectId('proj_abc_123')).toBe(true);
    expect(isValidProjectId('../evil')).toBe(false);
    expect(isValidProjectId('a/b')).toBe(false);

    expect(sanitizeFilename('../../secret/video final?.mp4')).toBe('video_final_.mp4');

    const base = path.resolve('/tmp/narrative-root/proj_1');
    expect(resolveWithin(base, 'media', 'clip.mp4')).toBe(
      path.join(base, 'media', 'clip.mp4')
    );
    expect(() => resolveWithin(base, '..', '..', 'etc', 'passwd')).toThrow(
      SecurityPathError
    );

    // Real symlink escape test on disk
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'narrative-sec-'));
    try {
      const outsideFile = path.join(tempDir, 'outside_secret.txt');
      const projectDir = path.join(tempDir, 'proj_safe');
      await fs.writeFile(outsideFile, 'secret', 'utf8');
      await fs.mkdir(path.join(projectDir, 'media'), { recursive: true });
      await fs.symlink(outsideFile, path.join(projectDir, 'media', 'escape.mp4'));

      await expect(
        resolveWithinRealpath(projectDir, 'media', 'escape.mp4')
      ).rejects.toThrow(SecurityPathError);

      // Normal file inside project resolves cleanly
      const legitFile = path.join(projectDir, 'media', 'legit.mp4');
      await fs.writeFile(legitFile, 'ok', 'utf8');
      await expect(
        resolveWithinRealpath(projectDir, 'media', 'legit.mp4')
      ).resolves.toBe(legitFile);
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('migrates legacy .narrative v1.0.0 projects to v1.1.0 without losing tracks, clips, media, or markers', () => {
    const asset = sampleAsset('med_legacy');
    const legacyProject = {
      formatVersion: '1.0.0',
      id: 'proj_legacy_100',
      name: 'Proyecto Legado 1.0',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      settings: {
        width: 1920,
        height: 1080,
        fps: 30,
      },
      media: [asset],
      tracks: [
        {
          id: 'trk_v1',
          name: 'Video 1',
          type: 'video',
        },
      ],
      clips: [
        {
          id: 'clip_legacy_1',
          trackId: 'trk_v1',
          mediaId: 'med_legacy',
          kind: 'video',
          name: 'clip.mp4',
          startSec: 0,
          durationSec: 4,
          sourceInSec: 0,
          sourceOutSec: 4,
          volume: 1,
          muted: false,
          speed: 1,
          transform: { x: 0, y: 0, scale: 1, rotationDeg: 0, opacity: 1 },
          effects: [],
          keyframes: [],
        },
      ],
      markers: [{ id: 'mk_1', timeSec: 1.5, label: 'Beat 1', color: '#F59E0B' }],
    };

    const res = validateNarrativeProject(legacyProject);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.migratedFrom).toBe('1.0.0');
      expect(res.project.formatVersion).toBe('1.1.0');
      expect(res.project.workMode).toBe('creator');
      expect(res.project.settings.proxyResolution).toBe('540p');
      expect(res.project.settings.useProxiesInPreview).toBe(true);
      expect(res.project.tracks[0].locked).toBe(false);
      expect(res.project.clips).toHaveLength(1);
      expect(res.project.media).toHaveLength(1);
      expect(res.project.markers).toHaveLength(1);
      expect(res.project.scene3d?.activeModelSource).toBe('procedural_vehicle');
      expect(res.project.nodeGraph?.nodes.length).toBeGreaterThan(0);
    }
  });

  it('rejects cyclic nodeGraph DAGs, invalid scene3d references, invalid hex colors, and bad track/text fields', () => {
    const base = createEmptyProject({ name: 'Strict Schema Checks' });

    // 1. Cyclic nodeGraph (A -> B -> A)
    const cyclicRes = validateNarrativeProject({
      ...base,
      nodeGraph: {
        enabled: true,
        nodes: [
          { id: 'n1', kind: 'media_in', label: 'In', x: 0, y: 0, params: {} },
          { id: 'n2', kind: 'color_grade', label: 'Grade', x: 100, y: 0, params: { contrast: 1 } },
        ],
        edges: [
          { id: 'e1', fromNodeId: 'n1', fromPort: 'out', toNodeId: 'n2', toPort: 'in' },
          { id: 'e2', fromNodeId: 'n2', fromPort: 'out', toNodeId: 'n1', toPort: 'in' },
        ],
      },
    });
    expect(cyclicRes.ok).toBe(false);

    // 2. Broken edge node reference
    const brokenEdgeRes = validateNarrativeProject({
      ...base,
      nodeGraph: {
        enabled: false,
        nodes: [{ id: 'n1', kind: 'output', label: 'Out', x: 0, y: 0, params: {} }],
        edges: [{ id: 'e1', fromNodeId: 'n_missing', fromPort: 'out', toNodeId: 'n1', toPort: 'in' }],
      },
    });
    expect(brokenEdgeRes.ok).toBe(false);

    // 3. Invalid scene3d sourceImageMediaId reference
    const badSceneRef = validateNarrativeProject({
      ...base,
      scene3d: {
        ...base.scene3d!,
        activeModelSource: 'image_relief',
        sourceImageMediaId: 'med_nonexistent',
      },
    });
    expect(badSceneRef.ok).toBe(false);

    // 4. Invalid settings.backgroundColor & workMode & track boolean
    expect(
      validateNarrativeProject({
        ...base,
        settings: { ...base.settings, backgroundColor: 'red' },
      }).ok
    ).toBe(false);

    expect(
      validateNarrativeProject({
        ...base,
        workMode: 'hacker_mode',
      }).ok
    ).toBe(false);

    expect(
      validateNarrativeProject({
        ...base,
        tracks: [{ ...base.tracks[0], locked: 'yes' }],
      }).ok
    ).toBe(false);
  });

  it('validates adjustment tracks, adjustment clips with 2D masks and nested nodeGraphs, and rejects out-of-range mask/track fields', async () => {
    const { addAdjustmentClipToProject, addTrackToProject, convertAdjustmentClipToNodeGraph } =
      await import('../../src/core/editing/commands');

    const base = createEmptyProject({ name: 'Adjustment Validation' });
    const adjTrackRes = addTrackToProject(base, 'adjustment', 'Ajuste Principal', {
      colorTag: '#F59E0B',
      heightPx: 84,
      groupId: 'grp_fx',
      groupName: 'FX',
    });
    const adjClipRes = addAdjustmentClipToProject(
      adjTrackRes.project,
      adjTrackRes.track.id,
      0,
      3,
      'Cine Warm',
      'cinematic_warm'
    );

    const withNestedGraph = {
      ...adjClipRes.project,
      clips: adjClipRes.project.clips.map((c) =>
        c.id === adjClipRes.clip.id
          ? {
              ...c,
              adjustment: {
                ...c.adjustment!,
                mask: {
                  ...c.adjustment!.mask!,
                  enabled: true,
                  shape: 'ellipse' as const,
                },
                nodeGraph: convertAdjustmentClipToNodeGraph(c),
              },
            }
          : c
      ),
    };

    const validRes = validateNarrativeProject(withNestedGraph);
    expect(validRes.ok).toBe(true);

    // Invalid track heightPx rejected
    const badHeight = validateNarrativeProject({
      ...withNestedGraph,
      tracks: withNestedGraph.tracks.map((t, i) => (i === 0 ? { ...t, heightPx: 999 } : t)),
    });
    expect(badHeight.ok).toBe(false);

    // Broken targetTrackIds inside adjustment rejected
    const badAdjTarget = validateNarrativeProject({
      ...withNestedGraph,
      clips: withNestedGraph.clips.map((c) =>
        c.adjustment
          ? {
              ...c,
              adjustment: {
                ...c.adjustment,
                influenceMode: 'selected',
                targetTrackIds: ['trk_nonexistent'],
              },
            }
          : c
      ),
    });
    expect(badAdjTarget.ok).toBe(false);
  });

  it('validates clip video transitions and audio fade fields and rejects invalid types or durations', () => {
    const base = createEmptyProject({ name: 'Transition Schema Checks' });
    const asset = sampleAsset('med_tr');
    const withMedia = { ...base, media: [asset] };
    const vTrackId = withMedia.tracks.find((t) => t.type === 'video')!.id;
    const added = addClipFromAssetToProject(withMedia, vTrackId, asset, 0).project;

    const validTransition = validateNarrativeProject({
      ...added,
      clips: [
        {
          ...added.clips[0],
          transitionIn: { type: 'dissolve', durationSec: 0.75 },
          transitionOut: { type: 'wipeleft', durationSec: 0.5 },
          audioFadeInSec: 0.6,
          audioFadeOutSec: 0.8,
        },
      ],
    });
    expect(validTransition.ok).toBe(true);

    const badType = validateNarrativeProject({
      ...added,
      clips: [
        {
          ...added.clips[0],
          transitionIn: { type: 'star_wipe_99', durationSec: 0.5 },
        },
      ],
    });
    expect(badType.ok).toBe(false);

    const badFade = validateNarrativeProject({
      ...added,
      clips: [
        {
          ...added.clips[0],
          audioFadeInSec: -1,
        },
      ],
    });
    expect(badFade.ok).toBe(false);
  });
});



import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addClipFromAssetToProject,
  addTextClipToProject,
  createEmptyProject,
} from '../../src/core/editing/commands';
import type { ExportSettings, MediaAsset } from '../../src/core/types';
import {
  checkFfmpegEnvironment,
  generateAssetThumbnail,
  generateCalibrationClip,
  probeMediaFile,
  startExportJob,
  type ActiveExportJob,
} from '../../src/server/media/ffmpegEngine';
import { resolveProjectDir, resolveWithin } from '../../src/server/security/paths';
import {
  createStoredProject,
  listStoredProjects,
  loadStoredProject,
  saveAutoRecoverySnapshot,
  saveStoredProject,
} from '../../src/server/storage/projectStorage';

describe('Project Storage & Real FFmpeg Media/Export Integration', () => {
  let tempRoot = '';

  beforeAll(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'narrative-editor-test-'));
  });

  afterAll(async () => {
    if (tempRoot) {
      await fs.rm(tempRoot, { recursive: true, force: true });
    }
  });

  it('persists .narrative atomically, detects auto-save recovery, and rejects corrupted JSON', async () => {
    const proj = createEmptyProject({ id: 'proj_persist_1', name: 'Persistencia' });
    await createStoredProject(proj, tempRoot);

    const loaded = await loadStoredProject(proj.id, { rootDir: tempRoot });
    expect(loaded.name).toBe('Persistencia');

    // Create newer autosave recovery snapshot
    await new Promise((r) => setTimeout(r, 20));
    await saveAutoRecoverySnapshot(
      { ...loaded, name: 'Persistencia Recuperada' },
      tempRoot
    );

    const summaries = await listStoredProjects(tempRoot);
    const summary = summaries.find((s) => s.id === proj.id)!;
    expect(summary.hasRecoveryBackup).toBe(true);

    const recovered = await loadStoredProject(proj.id, {
      useRecovery: true,
      rootDir: tempRoot,
    });
    expect(recovered.name).toBe('Persistencia Recuperada');

    // Explicit save clears recovery snapshot
    await saveStoredProject(recovered, tempRoot);
    const summariesAfter = await listStoredProjects(tempRoot);
    expect(summariesAfter.find((s) => s.id === proj.id)!.hasRecoveryBackup).toBe(false);

    // Corrupt file test
    const corruptProj = createEmptyProject({ id: 'proj_corrupt_1', name: 'Corrupt' });
    await createStoredProject(corruptProj, tempRoot);
    const corruptFile = resolveWithin(
      resolveProjectDir(corruptProj.id, tempRoot),
      'project.narrative'
    );
    await fs.writeFile(corruptFile, '{ not valid json', 'utf8');
    await expect(
      loadStoredProject(corruptProj.id, { rootDir: tempRoot })
    ).rejects.toThrow();
  });

  it('probes real media, rejects corrupt media, generates thumbnail, and exports verifiable MP4', async () => {
    const env = await checkFfmpegEnvironment();
    expect(env.ffmpegAvailable).toBe(true);
    expect(env.ffprobeAvailable).toBe(true);

    const proj = createEmptyProject({
      id: 'proj_ffmpeg_1',
      name: 'FFmpeg Real Export',
      aspectRatio: '16:9',
      width: 640,
      height: 360,
      fps: 24,
    });
    await createStoredProject(proj, tempRoot);
    const projectDir = resolveProjectDir(proj.id, tempRoot);

    const mediaPath = resolveWithin(projectDir, 'media', 'calib.mp4');
    await generateCalibrationClip(mediaPath, 2);

    const probed = await probeMediaFile(mediaPath);
    expect(probed.hasVideo).toBe(true);
    expect(probed.hasAudio).toBe(true);
    expect(probed.width).toBe(1280);
    expect(probed.height).toBe(720);
    expect(probed.durationSec).toBeGreaterThan(1.5);

    // Reject corrupted media file
    const badMediaPath = resolveWithin(projectDir, 'media', 'broken.mp4');
    await fs.writeFile(badMediaPath, 'corrupted-bytes', 'utf8');
    await expect(probeMediaFile(badMediaPath)).rejects.toThrow();

    // Generate real JPEG thumbnail
    const thumbPath = resolveWithin(projectDir, 'thumbnails', 'calib.jpg');
    const thumbOk = await generateAssetThumbnail(
      mediaPath,
      thumbPath,
      'video',
      probed.durationSec
    );
    expect(thumbOk).toBe(true);
    const thumbStat = await fs.stat(thumbPath);
    expect(thumbStat.size).toBeGreaterThan(100);

    const asset: MediaAsset = {
      id: 'med_calib',
      name: 'calib.mp4',
      originalName: 'calib.mp4',
      kind: 'video',
      relativePath: 'media/calib.mp4',
      thumbnailRelativePath: 'thumbnails/calib.jpg',
      sizeBytes: (await fs.stat(mediaPath)).size,
      mimeType: 'video/mp4',
      durationSec: probed.durationSec,
      width: probed.width,
      height: probed.height,
      fps: probed.fps,
      videoCodec: probed.videoCodec,
      audioCodec: probed.audioCodec,
      sampleRate: probed.sampleRate,
      channels: probed.channels,
      hasVideo: true,
      hasAudio: true,
      createdAt: new Date().toISOString(),
    };

    const withMedia = { ...proj, media: [asset] };
    const vTrack = withMedia.tracks.find((t) => t.type === 'video')!;
    const tTrack = withMedia.tracks.find((t) => t.type === 'text')!;

    const withClip = addClipFromAssetToProject(withMedia, vTrack.id, asset, 0).project;
    const withText = addTextClipToProject(
      withClip,
      tTrack.id,
      0.2,
      1.5,
      'Narrative Test'
    ).project;
    await saveStoredProject(withText, tempRoot);

    const jobsMap = new Map<string, ActiveExportJob>();
    const exportSettings: ExportSettings = {
      filename: 'final_test',
      container: 'mp4',
      videoCodec: 'libx264',
      width: 640,
      height: 360,
      fps: 24,
      quality: 'fast',
      audioBitrateKbps: 128,
    };

    const job = startExportJob(
      withText,
      projectDir,
      exportSettings,
      'exp_test_1',
      jobsMap
    );

    // Wait for FFmpeg process & post-export FFprobe verification
    const deadline = Date.now() + 25_000;
    while (
      (job.status.state === 'running' || job.status.state === 'verifying') &&
      Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 150));
    }

    expect(job.status.state).toBe('completed');
    expect(job.status.progress).toBe(100);
    expect(job.status.outputSizeBytes).toBeGreaterThan(1000);

    const exportedPath = resolveWithin(projectDir, 'exports', 'final_test.mp4');
    const verifiedExport = await probeMediaFile(exportedPath);
    expect(verifiedExport.hasVideo).toBe(true);
    expect(verifiedExport.hasAudio).toBe(true);
    expect(verifiedExport.width).toBe(640);
    expect(verifiedExport.height).toBe(360);
  }, 30_000);

  it('generates/validates proxies without modifying originals and exports multiclip speed/rotation/opacity/text parity', async () => {
    const {
      addTrackToProject,
      setClipSpeedInProject,
      trimClipInProject,
      updateClipInProject,
    } = await import('../../src/core/editing/commands');
    const {
      buildFfmpegArgsForProject,
      generateMediaProxy,
      validateProxyFile,
    } = await import('../../src/server/media/ffmpegEngine');
    const { verifyProjectProxiesState } = await import(
      '../../src/server/storage/projectStorage'
    );

    const proj = createEmptyProject({
      id: 'proj_parity_proxy_1',
      name: 'Multiclip & Proxy Parity',
      aspectRatio: '16:9',
      width: 640,
      height: 360,
      fps: 24,
    });
    await createStoredProject(proj, tempRoot);
    const projectDir = resolveProjectDir(proj.id, tempRoot);

    const mediaPath = resolveWithin(projectDir, 'media', 'source_hd.mp4');
    await generateCalibrationClip(mediaPath, 4);
    const originalStatBefore = await fs.stat(mediaPath);
    const probed = await probeMediaFile(mediaPath);

    // 1. Generate a 360p proxy
    const proxyRel = 'proxies/med_src_360p.mp4';
    const proxyPath = resolveWithin(projectDir, proxyRel);
    const proxyInfo = await generateMediaProxy(mediaPath, proxyPath, {
      resolution: '360p',
      quality: 'fast',
      hasAudio: true,
    });
    expect(proxyInfo.height).toBe(360);
    expect(proxyInfo.sizeBytes).toBeGreaterThan(1000);

    const validProxy = await validateProxyFile(proxyPath);
    expect(validProxy.valid).toBe(true);

    // Original file untouched
    const originalStatAfter = await fs.stat(mediaPath);
    expect(originalStatAfter.size).toBe(originalStatBefore.size);

    const asset: MediaAsset = {
      id: 'med_src',
      name: 'source_hd.mp4',
      originalName: 'source_hd.mp4',
      kind: 'video',
      relativePath: 'media/source_hd.mp4',
      proxyRelativePath: proxyRel,
      proxyStatus: 'ready',
      proxyResolution: '360p',
      proxyWidth: proxyInfo.width,
      proxyHeight: proxyInfo.height,
      sizeBytes: originalStatBefore.size,
      mimeType: 'video/mp4',
      durationSec: probed.durationSec,
      width: probed.width,
      height: probed.height,
      fps: probed.fps,
      videoCodec: probed.videoCodec,
      audioCodec: probed.audioCodec,
      sampleRate: probed.sampleRate,
      channels: probed.channels,
      hasVideo: true,
      hasAudio: true,
      createdAt: new Date().toISOString(),
    };

    // 2. Corrupt proxy to 0 bytes -> verifyProjectProxiesState flags 'invalid'
    await fs.writeFile(proxyPath, '', 'utf8');
    const checkedCorrupt = await verifyProjectProxiesState(
      { ...proj, media: [asset] },
      projectDir
    );
    expect(checkedCorrupt.media[0].proxyStatus).toBe('invalid');

    // Regenerate proxy cleanly
    await generateMediaProxy(mediaPath, proxyPath, {
      resolution: '360p',
      quality: 'fast',
      hasAudio: true,
    });

    // 3. Build multiclip timeline using TWO instances of the same video + text
    const vTrack1 = proj.tracks.find((t) => t.type === 'video')!;
    const v2 = addTrackToProject({ ...proj, media: [asset] }, 'video', 'Video PIP');
    const tTrack = v2.project.tracks.find((t) => t.type === 'text')!;

    // Instance A: 2x speed, trimmed to 1.5s on timeline (3s source)
    const addA = addClipFromAssetToProject(v2.project, vTrack1.id, asset, 0);
    let state = setClipSpeedInProject(addA.project, addA.clip.id, 2);
    state = trimClipInProject(state, addA.clip.id, 'end', -0.5);

    // Instance B (same mediaId!) overlapping at t=0.5s, 0.5x speed trimmed to 2.0s (ends at 2.5s), rotated 30 deg, opacity 0.65, scale 0.45
    const addB = addClipFromAssetToProject(state, v2.track.id, asset, 0.5);
    state = setClipSpeedInProject(addB.project, addB.clip.id, 0.5);
    state = trimClipInProject(state, addB.clip.id, 'end', -(state.clips.find((c) => c.id === addB.clip.id)!.durationSec - 2.0));
    state = updateClipInProject(state, addB.clip.id, {
      transform: { x: 0.25, y: -0.15, scale: 0.45, rotationDeg: 30, opacity: 0.65 },
      volume: 0.5,
    });

    // Add text clip
    const addT = addTextClipToProject(state, tTrack.id, 0.2, 1.8, 'Paridad Real');
    state = updateClipInProject(addT.project, addT.clip.id, {
      transform: { x: 0, y: 0, scale: 1, rotationDeg: 0, opacity: 0.8 },
    });

    await saveStoredProject(state, tempRoot);
    const reopened = await loadStoredProject(state.id, {
      rootDir: tempRoot,
      verifyProxies: true,
    });
    expect(reopened.clips).toHaveLength(3);
    expect(reopened.media[0].proxyStatus).toBe('ready');

    // Verify FFmpeg export args ALWAYS point to original relativePath, never proxy
    const exportSettings: ExportSettings = {
      filename: 'parity_multiclip',
      container: 'mp4',
      videoCodec: 'libx264',
      width: 640,
      height: 360,
      fps: 24,
      quality: 'fast',
      audioBitrateKbps: 128,
    };
    const { args, totalDurationSec } = buildFfmpegArgsForProject(
      reopened,
      projectDir,
      exportSettings,
      resolveWithin(projectDir, 'exports', 'tmp_check.mp4')
    );
    expect(args.join(' ')).toContain('source_hd.mp4');
    expect(args.join(' ')).not.toContain('med_src_360p.mp4');
    expect(args.join(' ')).toContain('rotate=');
    expect(args.join(' ')).toContain('atempo=2.0000');
    expect(args.join(' ')).toContain('atempo=0.5000');
    expect(totalDurationSec).toBeCloseTo(2.5, 2);

    // Execute real FFmpeg export & verify output with ffprobe
    const jobsMap = new Map<string, ActiveExportJob>();
    const job = startExportJob(
      reopened,
      projectDir,
      exportSettings,
      'exp_parity_1',
      jobsMap
    );

    const deadline = Date.now() + 30_000;
    while (
      (job.status.state === 'running' || job.status.state === 'verifying') &&
      Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 150));
    }

    expect(job.status.state).toBe('completed');
    const outPath = resolveWithin(projectDir, 'exports', 'parity_multiclip.mp4');
    const outProbe = await probeMediaFile(outPath);
    expect(outProbe.hasVideo).toBe(true);
    expect(outProbe.hasAudio).toBe(true);
    expect(outProbe.width).toBe(640);
    expect(outProbe.height).toBe(360);
    expect(outProbe.durationSec).toBeGreaterThanOrEqual(2.3);
    expect(outProbe.durationSec).toBeLessThanOrEqual(2.7);
  }, 40_000);

  it('cleans up temporary files if atomicWriteJson fails and preserves autosave when saving media metadata', async () => {
    const {
      atomicWriteJson,
      syncMediaToRecoveryIfPresent,
    } = await import('../../src/server/storage/projectStorage');

    // 1. Simulate rename failure (target is an existing non-empty directory) and confirm zero .tmp leftovers
    const failDir = path.join(tempRoot, 'atomic_fail_case');
    const blockingDir = path.join(failDir, 'blocked_target.json');
    await fs.mkdir(path.join(blockingDir, 'nested'), { recursive: true });

    await expect(atomicWriteJson(blockingDir, { ok: true })).rejects.toThrow();
    const leftovers = (await fs.readdir(failDir)).filter((name) => name.endsWith('.tmp'));
    expect(leftovers).toHaveLength(0);

    // 2. Confirm clearRecovery: false + syncMediaToRecoveryIfPresent preserves unsaved timeline edits in autosave
    const proj = createEmptyProject({ id: 'proj_recovery_sync', name: 'Sync Autosave' });
    await createStoredProject(proj, tempRoot);
    const vTrack = proj.tracks.find((t) => t.type === 'video')!;
    const asset: MediaAsset = {
      id: 'med_sync_1',
      name: 'sync.mp4',
      originalName: 'sync.mp4',
      kind: 'video',
      relativePath: 'media/sync.mp4',
      sizeBytes: 512,
      mimeType: 'video/mp4',
      durationSec: 3,
      hasVideo: true,
      hasAudio: false,
      createdAt: new Date().toISOString(),
    };

    const recoveryEdit = addClipFromAssetToProject(
      { ...proj, media: [asset] },
      vTrack.id,
      asset,
      0
    ).project;
    await saveAutoRecoverySnapshot(recoveryEdit, tempRoot);

    const diskUpdated = { ...proj, media: [asset] };
    await saveStoredProject(diskUpdated, tempRoot, { clearRecovery: false });
    await syncMediaToRecoveryIfPresent(proj.id, diskUpdated.media, undefined, tempRoot);

    const loadedRecovery = await loadStoredProject(proj.id, {
      useRecovery: true,
      rootDir: tempRoot,
    });
    expect(loadedRecovery.clips).toHaveLength(1);
    expect(loadedRecovery.media).toHaveLength(1);
  });

  it('exports real FFmpeg MP4 with Adjustment Layers (color/blur/vignette/ellipse mask) and unified 5-node DAG, while rejecting pending unimplemented nodes', async () => {
    const {
      addAdjustmentClipToProject,
      addTrackToProject,
      updateClipInProject,
    } = await import('../../src/core/editing/commands');
    const { createBase5NodeGraph, createNodeTemplate } = await import(
      '../../src/core/compositor/nodeGraph'
    );
    const { buildFfmpegArgsForProject } = await import('../../src/server/media/ffmpegEngine');

    const proj = createEmptyProject({
      id: 'proj_adj_node_export',
      name: 'Adjustment & Nodes Export',
      aspectRatio: '16:9',
      width: 640,
      height: 360,
      fps: 24,
    });
    await createStoredProject(proj, tempRoot);
    const projectDir = resolveProjectDir(proj.id, tempRoot);

    const mediaPath = resolveWithin(projectDir, 'media', 'base_clip.mp4');
    await generateCalibrationClip(mediaPath, 2);
    const probed = await probeMediaFile(mediaPath);
    const asset: MediaAsset = {
      id: 'med_base_1',
      name: 'base_clip.mp4',
      originalName: 'base_clip.mp4',
      kind: 'video',
      relativePath: 'media/base_clip.mp4',
      sizeBytes: (await fs.stat(mediaPath)).size,
      mimeType: 'video/mp4',
      durationSec: probed.durationSec,
      width: probed.width,
      height: probed.height,
      fps: probed.fps,
      videoCodec: probed.videoCodec,
      audioCodec: probed.audioCodec,
      sampleRate: probed.sampleRate,
      channels: probed.channels,
      hasVideo: true,
      hasAudio: true,
      createdAt: new Date().toISOString(),
    };

    const withMedia = { ...proj, media: [asset] };
    const vTrack = withMedia.tracks.find((t) => t.type === 'video')!;
    const adjTrackRes = addTrackToProject(withMedia, 'adjustment', 'Ajustes Globales');
    let state = addClipFromAssetToProject(adjTrackRes.project, vTrack.id, asset, 0).project;

    // 1. Add Adjustment Layer (all_below, elliptical mask + blur + color + vignette)
    const adjClipAdded = addAdjustmentClipToProject(
      state,
      adjTrackRes.track.id,
      0.2,
      1.5,
      'Look Fílmico',
      'cinematic_warm'
    );
    state = updateClipInProject(adjClipAdded.project, adjClipAdded.clip.id, {
      adjustment: {
        ...adjClipAdded.clip.adjustment!,
        blendMode: 'over',
        blurAmount: 2,
        vignetteAmount: 0.4,
        mask: {
          enabled: true,
          shape: 'ellipse',
          x: 0.5,
          y: 0.5,
          width: 0.7,
          height: 0.7,
          feather: 0.08,
          invert: false,
        },
      },
    });

    // 2. Enable unified 5-node DAG preset (fan-out split + color_grade + transform_2d + merge + output)
    state = {
      ...state,
      nodeGraph: createBase5NodeGraph(true),
    };

    await saveStoredProject(state, tempRoot);
    const reloaded = await loadStoredProject(state.id, { rootDir: tempRoot });
    expect(reloaded.nodeGraph?.enabled).toBe(true);
    expect(reloaded.clips.some((c) => c.kind === 'adjustment')).toBe(true);

    const exportSettings: ExportSettings = {
      filename: 'adj_and_nodes_out',
      container: 'mp4',
      videoCodec: 'libx264',
      width: 640,
      height: 360,
      fps: 24,
      quality: 'fast',
      audioBitrateKbps: 128,
    };

    const { args } = buildFfmpegArgsForProject(
      reloaded,
      projectDir,
      exportSettings,
      resolveWithin(projectDir, 'exports', 'tmp_adj_node.mp4')
    );
    const cmdLine = args.join(' ');
    expect(cmdLine).toContain('gblur=');
    expect(cmdLine).toContain('vignette=');
    expect(cmdLine).toContain('alphamerge');
    expect(cmdLine).toContain('split=2');

    // Run real FFmpeg export and verify output MP4 with ffprobe
    const jobsMap = new Map<string, ActiveExportJob>();
    const job = startExportJob(
      reloaded,
      projectDir,
      exportSettings,
      'exp_adj_node_1',
      jobsMap
    );
    const deadline = Date.now() + 30_000;
    while (
      (job.status.state === 'running' || job.status.state === 'verifying') &&
      Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 150));
    }
    expect(job.status.state).toBe('completed');
    const outProbe = await probeMediaFile(
      resolveWithin(projectDir, 'exports', 'adj_and_nodes_out.mp4')
    );
    expect(outProbe.hasVideo).toBe(true);
    expect(outProbe.width).toBe(640);
    expect(outProbe.height).toBe(360);

    // 3. Unlocked particles node compiles cleanly, while an unknown/pending node MUST reject cleanly
    const partNode = createNodeTemplate('particles', 'node_active_p');
    const unlockedPartProj = {
      ...reloaded,
      nodeGraph: {
        ...reloaded.nodeGraph!,
        nodes: [...reloaded.nodeGraph!.nodes, partNode],
        edges: [
          ...reloaded.nodeGraph!.edges.filter((e) => e.toNodeId !== 'node_out_base'),
          {
            id: 'e_ok_1',
            fromNodeId: 'node_merge_base',
            fromPort: 'out',
            toNodeId: 'node_active_p',
            toPort: 'in',
          },
          {
            id: 'e_ok_2',
            fromNodeId: 'node_active_p',
            fromPort: 'out',
            toNodeId: 'node_out_base',
            toPort: 'in',
          },
        ],
      },
    };
    const partBuild = buildFfmpegArgsForProject(
      unlockedPartProj,
      projectDir,
      exportSettings,
      resolveWithin(projectDir, 'exports', 'tmp_particles_ok.mp4')
    );
    expect(partBuild.args.join(' ')).toContain('rawvideo');
    expect(partBuild.tempCacheFiles.length).toBeGreaterThan(0);
    for (const tmp of partBuild.tempCacheFiles) {
      await fs.rm(tmp, { force: true });
    }

    const unknownNode = {
      ...createNodeTemplate('particles', 'node_pending_unknown'),
      kind: 'unimplemented_fx' as unknown as 'particles',
    };
    const invalidNodeProj = {
      ...reloaded,
      nodeGraph: {
        ...reloaded.nodeGraph!,
        nodes: [...reloaded.nodeGraph!.nodes, unknownNode],
        edges: [
          ...reloaded.nodeGraph!.edges.filter((e) => e.toNodeId !== 'node_out_base'),
          {
            id: 'e_fail_1',
            fromNodeId: 'node_merge_base',
            fromPort: 'out',
            toNodeId: 'node_pending_unknown',
            toPort: 'in',
          },
          {
            id: 'e_fail_2',
            fromNodeId: 'node_pending_unknown',
            fromPort: 'out',
            toNodeId: 'node_out_base',
            toPort: 'in',
          },
        ],
      },
    };
    expect(() =>
      buildFfmpegArgsForProject(
        invalidNodeProj,
        projectDir,
        exportSettings,
        resolveWithin(projectDir, 'exports', 'tmp_should_fail.mp4')
      )
    ).toThrow(/pendientes/i);
  }, 45_000);

  it('exports real FFmpeg MP4 with video/audio crossfade, wipeleft, slideup text, and afade filters', async () => {
    const {
      applyCrossfadeToPreviousClip,
      updateClipInProject,
    } = await import('../../src/core/editing/commands');
    const { buildFfmpegArgsForProject } = await import('../../src/server/media/ffmpegEngine');

    const proj = createEmptyProject({
      id: 'proj_transitions_export',
      name: 'Transitions Export',
      aspectRatio: '16:9',
      width: 640,
      height: 360,
      fps: 24,
    });
    await createStoredProject(proj, tempRoot);
    const projectDir = resolveProjectDir(proj.id, tempRoot);

    const mediaPath = resolveWithin(projectDir, 'media', 'tr_clip.mp4');
    await generateCalibrationClip(mediaPath, 2);
    const probed = await probeMediaFile(mediaPath);
    const asset: MediaAsset = {
      id: 'med_tr_1',
      name: 'tr_clip.mp4',
      originalName: 'tr_clip.mp4',
      kind: 'video',
      relativePath: 'media/tr_clip.mp4',
      sizeBytes: (await fs.stat(mediaPath)).size,
      mimeType: 'video/mp4',
      durationSec: probed.durationSec,
      width: probed.width,
      height: probed.height,
      fps: probed.fps,
      videoCodec: probed.videoCodec,
      audioCodec: probed.audioCodec,
      sampleRate: probed.sampleRate,
      channels: probed.channels,
      hasVideo: true,
      hasAudio: true,
      createdAt: new Date().toISOString(),
    };

    const withMedia = { ...proj, media: [asset] };
    const vTrack = withMedia.tracks.find((t) => t.type === 'video')!;
    const tTrack = withMedia.tracks.find((t) => t.type === 'text')!;

    const first = addClipFromAssetToProject(withMedia, vTrack.id, asset, 0);
    const second = addClipFromAssetToProject(first.project, vTrack.id, asset, 2);
    let state = applyCrossfadeToPreviousClip(second.project, second.clip.id, 'dissolve', 0.5).project;
    state = updateClipInProject(state, second.clip.id, {
      transitionOut: { type: 'wipeleft', durationSec: 0.4 },
    });
    const textAdded = addTextClipToProject(state, tTrack.id, 0.2, 2.5, 'Transición Viva');
    state = updateClipInProject(textAdded.project, textAdded.clip.id, {
      transitionIn: { type: 'slideup', durationSec: 0.4 },
      transitionOut: { type: 'fade', durationSec: 0.4 },
    });
    await saveStoredProject(state, tempRoot);

    const exportSettings: ExportSettings = {
      filename: 'transitions_out',
      container: 'mp4',
      videoCodec: 'libx264',
      width: 640,
      height: 360,
      fps: 24,
      quality: 'fast',
      audioBitrateKbps: 128,
    };

    const { args } = buildFfmpegArgsForProject(
      state,
      projectDir,
      exportSettings,
      resolveWithin(projectDir, 'exports', 'tmp_tr.mp4')
    );
    const cmdLine = args.join(' ');
    expect(cmdLine).toContain('fade=t=in');
    expect(cmdLine).toContain('fade=t=out');
    expect(cmdLine).toContain('geq=lum=');
    expect(cmdLine).toContain('afade=t=in');
    expect(cmdLine).toContain('afade=t=out');

    const jobsMap = new Map<string, ActiveExportJob>();
    const job = startExportJob(
      state,
      projectDir,
      exportSettings,
      'exp_tr_1',
      jobsMap
    );
    const deadline = Date.now() + 30_000;
    while (
      (job.status.state === 'running' || job.status.state === 'verifying') &&
      Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 150));
    }
    expect(job.status.state).toBe('completed');
    const outProbe = await probeMediaFile(
      resolveWithin(projectDir, 'exports', 'transitions_out.mp4')
    );
    expect(outProbe.hasVideo).toBe(true);
    expect(outProbe.hasAudio).toBe(true);
    expect(outProbe.durationSec).toBeGreaterThan(3.0);
  }, 40_000);

  it('exports real FFmpeg MP4 with animated keyframes (x, y, scale, rotationDeg, opacity, volume)', async () => {
    const {
      upsertClipKeyframe,
      updateClipInProject,
    } = await import('../../src/core/editing/commands');
    const { buildFfmpegArgsForProject } = await import('../../src/server/media/ffmpegEngine');

    const proj = createEmptyProject({
      id: 'proj_keyframes_export',
      name: 'Keyframes Real Export',
      aspectRatio: '16:9',
      width: 640,
      height: 360,
      fps: 24,
    });
    await createStoredProject(proj, tempRoot);
    const projectDir = resolveProjectDir(proj.id, tempRoot);

    const mediaPath = resolveWithin(projectDir, 'media', 'kf_clip.mp4');
    await generateCalibrationClip(mediaPath, 2);
    const probed = await probeMediaFile(mediaPath);
    const asset: MediaAsset = {
      id: 'med_kf_int',
      name: 'kf_clip.mp4',
      originalName: 'kf_clip.mp4',
      kind: 'video',
      relativePath: 'media/kf_clip.mp4',
      sizeBytes: (await fs.stat(mediaPath)).size,
      mimeType: 'video/mp4',
      durationSec: probed.durationSec,
      width: probed.width,
      height: probed.height,
      fps: probed.fps,
      videoCodec: probed.videoCodec,
      audioCodec: probed.audioCodec,
      sampleRate: probed.sampleRate,
      channels: probed.channels,
      hasVideo: true,
      hasAudio: true,
      createdAt: new Date().toISOString(),
    };

    const withMedia = { ...proj, media: [asset] };
    const vTrack = withMedia.tracks.find((t) => t.type === 'video')!;
    const tTrack = withMedia.tracks.find((t) => t.type === 'text')!;
    const vAdded = addClipFromAssetToProject(withMedia, vTrack.id, asset, 0);
    let state = vAdded.project;
    const vId = vAdded.clip.id;

    state = upsertClipKeyframe(state, vId, 'scale', 0, 0.7, 'ease-out');
    state = upsertClipKeyframe(state, vId, 'scale', 1.8, 1.35, 'ease-in-out');
    state = upsertClipKeyframe(state, vId, 'x', 0, -0.3, 'linear');
    state = upsertClipKeyframe(state, vId, 'x', 1.8, 0.3, 'ease-in-out');
    state = upsertClipKeyframe(state, vId, 'rotationDeg', 0, -12, 'linear');
    state = upsertClipKeyframe(state, vId, 'rotationDeg', 1.8, 12, 'ease-in-out');
    state = upsertClipKeyframe(state, vId, 'opacity', 0, 0.25, 'linear');
    state = upsertClipKeyframe(state, vId, 'opacity', 1.2, 1.0, 'ease-out');
    state = upsertClipKeyframe(state, vId, 'volume', 0, 0.2, 'linear');
    state = upsertClipKeyframe(state, vId, 'volume', 1.5, 1.2, 'ease-in-out');

    const tAdded = addTextClipToProject(state, tTrack.id, 0.2, 1.5, 'Keyframes Reales');
    state = updateClipInProject(tAdded.project, tAdded.clip.id, {});
    state = upsertClipKeyframe(state, tAdded.clip.id, 'opacity', 0, 0, 'linear');
    state = upsertClipKeyframe(state, tAdded.clip.id, 'opacity', 0.8, 1, 'ease-out');

    await saveStoredProject(state, tempRoot);

    const exportSettings: ExportSettings = {
      filename: 'keyframes_out',
      container: 'mp4',
      videoCodec: 'libx264',
      width: 640,
      height: 360,
      fps: 24,
      quality: 'fast',
      audioBitrateKbps: 128,
    };

    const { args } = buildFfmpegArgsForProject(
      state,
      projectDir,
      exportSettings,
      resolveWithin(projectDir, 'exports', 'tmp_kf.mp4')
    );
    const cmdLine = args.join(' ');
    expect(cmdLine).toContain('eval=frame');
    expect(cmdLine).toContain('hypot(iw,ih)');
    expect(cmdLine).toContain('alpha(X,Y)*');

    const jobsMap = new Map<string, ActiveExportJob>();
    const job = startExportJob(
      state,
      projectDir,
      exportSettings,
      'exp_kf_1',
      jobsMap
    );
    const deadline = Date.now() + 30_000;
    while (
      (job.status.state === 'running' || job.status.state === 'verifying') &&
      Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 150));
    }
    expect(job.status.state).toBe('completed');
    const outProbe = await probeMediaFile(
      resolveWithin(projectDir, 'exports', 'keyframes_out.mp4')
    );
    expect(outProbe.hasVideo).toBe(true);
    expect(outProbe.hasAudio).toBe(true);
    expect(outProbe.durationSec).toBeGreaterThan(1.5);
  }, 40_000);

  it('extracts real waveform peaks and exports FFmpeg MP4 with HPF, 3-band EQ, denoise, compressor, limiter, and sidechaincompress auto-ducking', async () => {
    const { addTrackToProject, updateClipInProject } = await import(
      '../../src/core/editing/commands'
    );
    const { buildFfmpegArgsForProject, extractAudioWaveformPeaks } = await import(
      '../../src/server/media/ffmpegEngine'
    );

    const proj = createEmptyProject({
      id: 'proj_audio_dsp_export',
      name: 'Audio DSP & Auto-Ducking Export',
      aspectRatio: '16:9',
      width: 640,
      height: 360,
      fps: 24,
    });
    await createStoredProject(proj, tempRoot);
    const projectDir = resolveProjectDir(proj.id, tempRoot);

    const mediaPath = resolveWithin(projectDir, 'media', 'dsp_source.mp4');
    await generateCalibrationClip(mediaPath, 2);
    const probed = await probeMediaFile(mediaPath);

    // Extract real waveform peaks from generated clip
    const waveform = await extractAudioWaveformPeaks(mediaPath, 120);
    expect(waveform).toHaveLength(120);
    expect(Math.max(...waveform)).toBeGreaterThan(0.1);

    const asset: MediaAsset = {
      id: 'med_dsp_1',
      name: 'dsp_source.mp4',
      originalName: 'dsp_source.mp4',
      kind: 'video',
      relativePath: 'media/dsp_source.mp4',
      sizeBytes: (await fs.stat(mediaPath)).size,
      mimeType: 'video/mp4',
      durationSec: probed.durationSec,
      width: probed.width,
      height: probed.height,
      fps: probed.fps,
      videoCodec: probed.videoCodec,
      audioCodec: probed.audioCodec,
      sampleRate: probed.sampleRate,
      channels: probed.channels,
      hasVideo: true,
      hasAudio: true,
      createdAt: new Date().toISOString(),
    };

    const withMedia = { ...proj, media: [asset] };
    const vTrack = withMedia.tracks.find((t) => t.type === 'video')!;
    const aTrack = withMedia.tracks.find((t) => t.type === 'audio')!;
    const aTrack2Res = addTrackToProject(withMedia, 'audio', 'Música Fondo');

    // Foreground dialogue clip with HPF + EQ + Denoise + Compressor + Limiter
    const vAdded = addClipFromAssetToProject(aTrack2Res.project, vTrack.id, asset, 0);
    let state = updateClipInProject(vAdded.project, vAdded.clip.id, {
      audioProcessing: {
        highPassHz: 80,
        eqLowDb: -2,
        eqMidDb: 3,
        eqHighDb: 2,
        denoise: 0.35,
        compressorEnabled: true,
        compressorThresholdDb: -18,
        compressorRatio: 4,
        limiterEnabled: true,
        autoDucking: false,
      },
    });

    // Background audio clip with Auto-Ducking enabled
    const bgAsset: MediaAsset = { ...asset, id: 'med_dsp_bg', kind: 'audio', hasVideo: false };
    state = { ...state, media: [asset, bgAsset] };
    const aAdded = addClipFromAssetToProject(state, aTrack.id, bgAsset, 0);
    state = updateClipInProject(aAdded.project, aAdded.clip.id, {
      audioProcessing: {
        eqLowDb: 3,
        autoDucking: true,
      },
    });
    await saveStoredProject(state, tempRoot);

    const exportSettings: ExportSettings = {
      filename: 'audio_dsp_duck_out',
      container: 'mp4',
      videoCodec: 'libx264',
      width: 640,
      height: 360,
      fps: 24,
      quality: 'fast',
      audioBitrateKbps: 128,
    };

    const { args } = buildFfmpegArgsForProject(
      state,
      projectDir,
      exportSettings,
      resolveWithin(projectDir, 'exports', 'tmp_dsp.mp4')
    );
    const cmdLine = args.join(' ');
    expect(cmdLine).toContain('highpass=f=80');
    expect(cmdLine).toContain('equalizer=f=1000');
    expect(cmdLine).toContain('afftdn=');
    expect(cmdLine).toContain('acompressor=');
    expect(cmdLine).toContain('alimiter=');
    expect(cmdLine).toContain('sidechaincompress=');

    const jobsMap = new Map<string, ActiveExportJob>();
    const job = startExportJob(
      state,
      projectDir,
      exportSettings,
      'exp_dsp_1',
      jobsMap
    );
    const deadline = Date.now() + 30_000;
    while (
      (job.status.state === 'running' || job.status.state === 'verifying') &&
      Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 150));
    }
    expect(job.status.state).toBe('completed');
    const outProbe = await probeMediaFile(
      resolveWithin(projectDir, 'exports', 'audio_dsp_duck_out.mp4')
    );
    expect(outProbe.hasVideo).toBe(true);
    expect(outProbe.hasAudio).toBe(true);
    expect(outProbe.durationSec).toBeGreaterThan(1.5);
  }, 40_000);

  it('exports real FFmpeg MP4 with 3D LUT presets, custom .cube LUTs, halftone node/clip, long shadow, and kinetic typography', async () => {
    const {
      addAdjustmentClipToProject,
      addTrackToProject,
      updateClipInProject,
    } = await import('../../src/core/editing/commands');
    const { getBuiltinCubeLut, serializeCubeLut } = await import('../../src/core/color/cubeLut');
    const { createNodeTemplate } = await import('../../src/core/compositor/nodeGraph');
    const { buildFfmpegArgsForProject } = await import('../../src/server/media/ffmpegEngine');

    const proj = createEmptyProject({
      id: 'proj_phase_d_export',
      name: 'LUT Halftone Kinetic Export',
      aspectRatio: '16:9',
      width: 640,
      height: 360,
      fps: 24,
    });
    await createStoredProject(proj, tempRoot);
    const projectDir = resolveProjectDir(proj.id, tempRoot);

    const mediaPath = resolveWithin(projectDir, 'media', 'd_source.mp4');
    await generateCalibrationClip(mediaPath, 2);
    const probed = await probeMediaFile(mediaPath);

    // Write custom .cube LUT inside projectDir/luts/
    const customCubePath = resolveWithin(projectDir, 'luts', 'custom_test.cube');
    await fs.mkdir(path.dirname(customCubePath), { recursive: true });
    await fs.writeFile(customCubePath, serializeCubeLut(getBuiltinCubeLut('kodak_warm')!), 'utf8');

    const asset: MediaAsset = {
      id: 'med_d_1',
      name: 'd_source.mp4',
      originalName: 'd_source.mp4',
      kind: 'video',
      relativePath: 'media/d_source.mp4',
      sizeBytes: (await fs.stat(mediaPath)).size,
      mimeType: 'video/mp4',
      durationSec: probed.durationSec,
      width: probed.width,
      height: probed.height,
      fps: probed.fps,
      videoCodec: probed.videoCodec,
      audioCodec: probed.audioCodec,
      sampleRate: probed.sampleRate,
      channels: probed.channels,
      hasVideo: true,
      hasAudio: true,
      createdAt: new Date().toISOString(),
    };

    const withMedia = { ...proj, media: [asset] };
    const vTrack = withMedia.tracks.find((t) => t.type === 'video')!;
    const tTrack = withMedia.tracks.find((t) => t.type === 'text')!;
    const adjRes = addTrackToProject(withMedia, 'adjustment', 'Ajustes LUT');

    // Video clip with Teal & Orange preset LUT (0.75 intensity -> blend) + Halftone 0.4
    const vAdded = addClipFromAssetToProject(adjRes.project, vTrack.id, asset, 0);
    let state = updateClipInProject(vAdded.project, vAdded.clip.id, {
      colorCorrection: {
        brightness: 0,
        contrast: 1.05,
        saturation: 1.1,
        temperature: 0,
        exposure: 0,
        halftone: 0.4,
        glow: 0,
        lut3d: {
          name: 'Teal & Orange Cine',
          source: 'preset',
          presetId: 'teal_orange',
          intensity: 0.75,
        },
      },
    });

    // Adjustment layer using custom .cube file
    const adjAdded = addAdjustmentClipToProject(
      state,
      adjRes.track.id,
      0.2,
      1.4,
      'Custom Kodak Grade',
      'none'
    );
    state = updateClipInProject(adjAdded.project, adjAdded.clip.id, {
      colorCorrection: {
        ...adjAdded.clip.colorCorrection!,
        lut3d: {
          name: 'Custom Kodak',
          source: 'file',
          relativePath: 'luts/custom_test.cube',
          intensity: 1,
        },
      },
    });

    // Text clip 1: Typewriter + Long Shadow + Background Box
    const t1 = addTextClipToProject(state, tTrack.id, 0.1, 1.5, 'TITULO CINE');
    state = updateClipInProject(t1.project, t1.clip.id, {
      textStyle: {
        ...t1.clip.textStyle!,
        backgroundOpacity: 0.65,
        longShadow: true,
        kineticPreset: 'typewriter',
      },
    });

    // Text clip 2: Bounce kinetic preset
    const t2 = addTextClipToProject(state, tTrack.id, 1.65, 0.35, 'Rebote');
    state = updateClipInProject(t2.project, t2.clip.id, {
      textStyle: {
        ...t2.clip.textStyle!,
        kineticPreset: 'bounce',
      },
    });

    // Active project nodeGraph including a Halftone node
    const nIn = createNodeTemplate('media_in', 'nd_in');
    const nHf = createNodeTemplate('halftone', 'nd_hf');
    nHf.params = { dotSize: 10, intensity: 0.35 };
    const nOut = createNodeTemplate('output', 'nd_out');
    state = {
      ...state,
      nodeGraph: {
        enabled: true,
        nodes: [nIn, nHf, nOut],
        edges: [
          { id: 'ed_1', fromNodeId: 'nd_in', fromPort: 'out', toNodeId: 'nd_hf', toPort: 'in' },
          { id: 'ed_2', fromNodeId: 'nd_hf', fromPort: 'out', toNodeId: 'nd_out', toPort: 'in' },
        ],
      },
    };

    await saveStoredProject(state, tempRoot);

    const exportSettings: ExportSettings = {
      filename: 'phase_d_out',
      container: 'mp4',
      videoCodec: 'libx264',
      width: 640,
      height: 360,
      fps: 24,
      quality: 'fast',
      audioBitrateKbps: 128,
    };

    const { args } = buildFfmpegArgsForProject(
      state,
      projectDir,
      exportSettings,
      resolveWithin(projectDir, 'exports', 'tmp_phase_d.mp4')
    );
    const cmdLine = args.join(' ');
    expect(cmdLine).toContain('lut3d=file=');
    expect(cmdLine).toContain('blend=all_mode=normal');
    expect(cmdLine).toContain('geq=r=');
    expect(cmdLine).toContain('drawtext=');

    const jobsMap = new Map<string, ActiveExportJob>();
    const job = startExportJob(
      state,
      projectDir,
      exportSettings,
      'exp_phase_d_1',
      jobsMap
    );
    const deadline = Date.now() + 35_000;
    while (
      (job.status.state === 'running' || job.status.state === 'verifying') &&
      Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 150));
    }
    expect(job.status.state).toBe('completed');
    const outProbe = await probeMediaFile(
      resolveWithin(projectDir, 'exports', 'phase_d_out.mp4')
    );
    expect(outProbe.hasVideo).toBe(true);
    expect(outProbe.hasAudio).toBe(true);
    expect(outProbe.width).toBe(640);
    expect(outProbe.height).toBe(360);
    expect(outProbe.durationSec).toBeGreaterThan(1.5);
  }, 45_000);

  it('produces pixel-equivalent output between decoupled RasterCompositorEngine and real FFmpeg export for anchored transform_2d, color_grade temperature, and merge', async () => {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const execFileAsync = promisify(execFile);

    const { createBase5NodeGraph } = await import('../../src/core/compositor/nodeGraph');
    const {
      RasterCompositorEngine,
      readRasterPixel,
    } = await import('../../src/core/compositor/rasterEngine');
    const { buildFfmpegArgsForProject } = await import('../../src/server/media/ffmpegEngine');

    const W = 320;
    const H = 180;
    const proj = createEmptyProject({
      id: 'proj_node_pixel_parity',
      name: 'Node Pixel Parity',
      aspectRatio: '16:9',
      width: W,
      height: H,
      fps: 24,
    });
    await createStoredProject(proj, tempRoot);
    const projectDir = resolveProjectDir(proj.id, tempRoot);

    // Create deterministic PNG pattern (reddish-orange top-left quadrant, cool gray base)
    const pngPath = resolveWithin(projectDir, 'media', 'pattern.png');
    await execFileAsync('ffmpeg', [
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=#607080:s=${W}x${H},drawbox=x=0:y=0:w=${W / 2}:h=${H / 2}:color=#D84830:t=fill`,
      '-frames:v',
      '1',
      pngPath,
    ]);

    const rawPattern = await execFileAsync(
      'ffmpeg',
      ['-i', pngPath, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'],
      { encoding: 'buffer', maxBuffer: 4 * 1024 * 1024 }
    );
    const sourceFrame = {
      width: W,
      height: H,
      data: new Uint8ClampedArray(rawPattern.stdout),
    };

    const asset: MediaAsset = {
      id: 'med_pattern_png',
      name: 'pattern.png',
      originalName: 'pattern.png',
      kind: 'image',
      relativePath: 'media/pattern.png',
      sizeBytes: (await fs.stat(pngPath)).size,
      mimeType: 'image/png',
      durationSec: 2,
      width: W,
      height: H,
      hasVideo: true,
      hasAudio: false,
      createdAt: new Date().toISOString(),
    };

    const vTrack = proj.tracks.find((t) => t.type === 'video')!;
    let state = addClipFromAssetToProject({ ...proj, media: [asset] }, vTrack.id, asset, 0).project;

    // 5-node DAG: color_grade warms background; transform_2d shrinks to 0.5 around anchorX=0, anchorY=0; merge overlays fg over bg
    const graph = createBase5NodeGraph(true);
    const cg = graph.nodes.find((n) => n.kind === 'color_grade')!;
    cg.params = {
      brightness: 0.08,
      exposure: 0,
      contrast: 1.05,
      saturation: 1.0,
      temperature: 0.65,
      lift: 0,
      gamma: 1,
      gain: 1,
    };
    const tr = graph.nodes.find((n) => n.kind === 'transform_2d')!;
    tr.params = {
      x: 0,
      y: 0,
      scale: 0.5,
      rotation: 0,
      anchorX: 0,
      anchorY: 0,
      opacity: 0.9,
    };
    const mg = graph.nodes.find((n) => n.kind === 'merge')!;
    mg.params = { mode: 'over', mix: 0.9 };

    state = { ...state, nodeGraph: graph };
    await saveStoredProject(state, tempRoot);

    // 1. Evaluate decoupled RasterCompositorEngine frame
    const engine = new RasterCompositorEngine(12);
    const rasterRes = engine.executeGraph({
      graph,
      cacheNamespace: 'parity_int',
      width: W,
      height: H,
      timelineSignature: 'f0',
      renderTimelineFrame: () => sourceFrame,
    });
    expect(rasterRes.outputFrame).not.toBeNull();
    const previewCorner = readRasterPixel(rasterRes.outputFrame!, 30, 20);
    const previewBg = readRasterPixel(rasterRes.outputFrame!, 240, 140);
    engine.dispose();

    // 2. Run real FFmpeg export
    const exportSettings: ExportSettings = {
      filename: 'node_pixel_parity',
      container: 'mp4',
      videoCodec: 'libx264',
      width: W,
      height: H,
      fps: 24,
      quality: 'fast',
      audioBitrateKbps: 128,
    };
    const { args } = buildFfmpegArgsForProject(
      state,
      projectDir,
      exportSettings,
      resolveWithin(projectDir, 'exports', 'tmp_npp.mp4')
    );
    expect(args.join(' ')).toContain(`x='80-w/2':y='45-h/2'`);

    const jobsMap = new Map<string, ActiveExportJob>();
    const job = startExportJob(
      state,
      projectDir,
      exportSettings,
      'exp_npp_1',
      jobsMap
    );
    const deadline = Date.now() + 30_000;
    while (
      (job.status.state === 'running' || job.status.state === 'verifying') &&
      Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 150));
    }
    expect(job.status.state).toBe('completed');

    const exportedPath = resolveWithin(projectDir, 'exports', 'node_pixel_parity.mp4');
    const rawExported = await execFileAsync(
      'ffmpeg',
      ['-i', exportedPath, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'],
      { encoding: 'buffer', maxBuffer: 4 * 1024 * 1024 }
    );
    const exportedFrame = {
      width: W,
      height: H,
      data: new Uint8ClampedArray(rawExported.stdout),
    };

    // Compare anchored foreground corner (30, 20) & warm graded background (240, 140)
    const exportCorner = readRasterPixel(exportedFrame, 30, 20);
    expect(exportCorner[0]).toBeGreaterThan(exportCorner[2] + 80); // strongly red/warm foreground preserved
    expect(Math.abs(previewCorner[0] - exportCorner[0])).toBeLessThan(35);
    expect(Math.abs(previewCorner[1] - exportCorner[1])).toBeLessThan(35);

    const exportBg = readRasterPixel(exportedFrame, 240, 140);
    expect(previewBg[0]).toBeGreaterThan(previewBg[2]); // warm color_grade flipped blue-gray to warm
    expect(exportBg[0]).toBeGreaterThan(exportBg[2]);
    expect(Math.abs(previewBg[0] - exportBg[0])).toBeLessThan(40);
    expect(Math.abs(previewBg[2] - exportBg[2])).toBeLessThan(40);
  }, 40_000);
});





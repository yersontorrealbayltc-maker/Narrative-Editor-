import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../server';
import {
  addClipFromAssetToProject,
  createEmptyProject,
} from '../../src/core/editing/commands';
import type { ExportJobStatus, MediaAsset, NarrativeProject } from '../../src/core/types';
import {
  generateCalibrationClip,
  probeMediaFile,
  startExportJob,
  type ActiveExportJob,
} from '../../src/server/media/ffmpegEngine';
import { SecurityPathError } from '../../src/server/security/paths';
import {
  listPersistedExportJobs,
  loadPersistedExportJob,
  persistExportJobStatus,
  rehydrateExportJobsOnStartup,
} from '../../src/server/storage/exportJobStore';
import {
  cleanupOrphanTempFiles,
  createProjectSnapshot,
  createStoredProject,
  inspectProjectRecovery,
  listProjectSnapshots,
  listStoredProjects,
  loadProjectSnapshot,
  loadStoredProject,
  restoreProjectSnapshot,
  saveAutoRecoverySnapshot,
  saveStoredProject,
} from '../../src/server/storage/projectStorage';

async function waitMs(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

describe('Fase A6 — Estabilidad, recuperación de proyectos y persistencia de exportaciones', () => {
  let tmpRoot: string;

  beforeAll(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'narrative-a6-recovery-'));
  });

  afterAll(async () => {
    if (tmpRoot) {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it('recupera un proyecto con project.narrative corrupto desde autosave y desde snapshot rotativo', async () => {
    const project = createEmptyProject({ name: 'Proyecto Resiliente v1' });
    await createStoredProject(project, tmpRoot);

    // Save v2 so v1 is preserved in backups/snapshots/
    await waitMs(15);
    const v2: NarrativeProject = { ...project, name: 'Proyecto Resiliente v2' };
    await saveStoredProject(v2, tmpRoot);

    // Write newer autosave v3
    await waitMs(15);
    const v3: NarrativeProject = { ...v2, name: 'Proyecto Resiliente Autosave v3' };
    await saveAutoRecoverySnapshot(v3, tmpRoot, { forceRotatedSnapshot: true });

    // Corrupt main project.narrative with truncated JSON
    const mainFile = path.join(tmpRoot, project.id, 'project.narrative');
    await fs.writeFile(mainFile, '{"formatVersion":"1.1.0","id":"truncated', 'utf8');

    // Main load must reject cleanly with an explicit corruption error
    await expect(loadStoredProject(project.id, { rootDir: tmpRoot })).rejects.toThrow(
      /corrupto|JSON/i
    );

    // Recovery inspection must detect corruption and recommend autosave
    const recovery = await inspectProjectRecovery(project.id, tmpRoot);
    expect(recovery.mainValid).toBe(false);
    expect(recovery.autosaveValid).toBe(true);
    expect(recovery.recommendedSource).toBe('autosave');
    expect(recovery.snapshots.length).toBeGreaterThanOrEqual(2);

    // Project library must STILL list the corrupted project with recovery flag
    const summaries = await listStoredProjects(tmpRoot);
    const summary = summaries.find((s) => s.id === project.id);
    expect(summary).toBeDefined();
    expect(summary?.isCorruptedMain).toBe(true);
    expect(summary?.hasRecoveryBackup).toBe(true);
    expect((summary?.snapshotCount ?? 0)).toBeGreaterThanOrEqual(2);

    // Recovery load returns autosave v3
    const recoveredFromAutosave = await loadStoredProject(project.id, {
      rootDir: tmpRoot,
      useRecovery: true,
    });
    expect(recoveredFromAutosave.name).toBe('Proyecto Resiliente Autosave v3');

    // Now ALSO corrupt autosave.narrative: recovery must fall back cleanly to newest valid rotated snapshot
    const autosaveFile = path.join(tmpRoot, project.id, 'backups', 'autosave.narrative');
    await fs.writeFile(autosaveFile, '<<<CORRUPT_AUTOSAVE>>>', 'utf8');

    const recoveryFallback = await inspectProjectRecovery(project.id, tmpRoot);
    expect(recoveryFallback.mainValid).toBe(false);
    expect(recoveryFallback.autosaveValid).toBe(false);
    expect(recoveryFallback.recommendedSource).toBe('snapshot');

    const recoveredFromSnapshot = await loadStoredProject(project.id, {
      rootDir: tmpRoot,
      useRecovery: true,
    });
    expect(recoveredFromSnapshot.id).toBe(project.id);
    expect(recoveredFromSnapshot.name).toContain('Proyecto Resiliente');

    // Restoring a snapshot atomically repairs project.narrative
    const targetSnap = recoveryFallback.snapshots[0];
    const restored = await restoreProjectSnapshot(project.id, targetSnap.id, tmpRoot);
    expect(restored.project.id).toBe(project.id);
    expect(restored.preRestoreSnapshot).toBeUndefined(); // main was corrupt, no corrupt pre-restore saved

    const reloadedMain = await loadStoredProject(project.id, { rootDir: tmpRoot });
    expect(reloadedMain.id).toBe(project.id);
  });

  it('detecta y recupera un autosave más nuevo que el último guardado principal', async () => {
    const project = createEmptyProject({ name: 'Guion Guardado' });
    await createStoredProject(project, tmpRoot);
    await waitMs(25);

    const autosavedDraft: NarrativeProject = {
      ...project,
      name: 'Guion con Cambios Sin Guardar',
      description: 'Versión más reciente en autosave',
    };
    await saveAutoRecoverySnapshot(autosavedDraft, tmpRoot);

    const summaries = await listStoredProjects(tmpRoot);
    const entry = summaries.find((s) => s.id === project.id);
    expect(entry).toBeDefined();
    expect(entry?.isCorruptedMain).toBe(false);
    expect(entry?.hasRecoveryBackup).toBe(true);
    expect(entry?.recoveryUpdatedAt).toBeDefined();
    expect(Date.parse(entry!.recoveryUpdatedAt!)).toBeGreaterThan(Date.parse(entry!.updatedAt));

    const info = await inspectProjectRecovery(project.id, tmpRoot);
    expect(info.mainValid).toBe(true);
    expect(info.hasNewerAutosave).toBe(true);
    expect(info.recommendedSource).toBe('autosave');

    const mainVersion = await loadStoredProject(project.id, {
      rootDir: tmpRoot,
      useRecovery: false,
    });
    const recoveryVersion = await loadStoredProject(project.id, {
      rootDir: tmpRoot,
      useRecovery: true,
    });
    expect(mainVersion.name).toBe('Guion Guardado');
    expect(recoveryVersion.name).toBe('Guion con Cambios Sin Guardar');
  });

  it('protege project.narrative frente a escrituras interrumpidas y limpia temporales huérfanos', async () => {
    const project = createEmptyProject({ name: 'Estado Íntegro v1' });
    await createStoredProject(project, tmpRoot);

    const nextAttempt: NarrativeProject = {
      ...project,
      name: 'Estado Interrumpido v2',
    };

    await expect(
      saveStoredProject(nextAttempt, tmpRoot, { simulateInterruptedWrite: true })
    ).rejects.toThrow(/Escritura interrumpida/i);

    // Main file must remain completely intact at v1
    const loaded = await loadStoredProject(project.id, { rootDir: tmpRoot });
    expect(loaded.name).toBe('Estado Íntegro v1');

    // No leftover .tmp files should remain in the project root
    const projectDir = path.join(tmpRoot, project.id);
    const rootEntries = await fs.readdir(projectDir);
    expect(rootEntries.filter((f) => f.endsWith('.tmp'))).toEqual([]);

    // Stray orphan .tmp files are cleaned safely without touching valid .narrative files
    const orphanTmp = path.join(projectDir, 'project.narrative.99999.tmp');
    await fs.writeFile(orphanTmp, '{"partial":true', 'utf8');
    const removedCount = await cleanupOrphanTempFiles(projectDir);
    expect(removedCount).toBe(1);
    expect(await fileExists(orphanTmp)).toBe(false);
    expect(await fileExists(path.join(projectDir, 'project.narrative'))).toBe(true);
  });

  it('mantiene rotación de snapshots, crea respaldo pre-restore y bloquea path traversal en snapshotId', async () => {
    const project = createEmptyProject({ name: 'Iteración 0' });
    await createStoredProject(project, tmpRoot);

    let current = project;
    for (let i = 1; i <= 7; i++) {
      await waitMs(12);
      current = await saveStoredProject(
        { ...current, name: `Iteración ${i}` },
        tmpRoot,
        { maxSnapshots: 4 }
      );
    }

    const snapshots = await listProjectSnapshots(project.id, tmpRoot);
    expect(snapshots.length).toBeLessThanOrEqual(4);
    expect(snapshots.length).toBe(4);

    // Create a labeled manual checkpoint and restore the oldest retained snapshot
    await createProjectSnapshot(current, tmpRoot, {
      reason: 'manual',
      label: 'Checkpoint antes de prueba',
      maxSnapshots: 5,
    });
    const listBeforeRestore = await listProjectSnapshots(project.id, tmpRoot);
    const oldest = listBeforeRestore[listBeforeRestore.length - 1];
    const loadedOldest = await loadProjectSnapshot(project.id, oldest.id, tmpRoot);

    const restored = await restoreProjectSnapshot(project.id, oldest.id, tmpRoot);
    expect(restored.project.name).toBe(loadedOldest.name);
    expect(restored.preRestoreSnapshot).toBeDefined();
    expect(restored.preRestoreSnapshot?.reason).toBe('pre-restore');

    // Path traversal or invalid snapshot IDs must be rejected with SecurityPathError
    await expect(
      loadProjectSnapshot(project.id, '../../etc/passwd', tmpRoot)
    ).rejects.toThrow(SecurityPathError);
    await expect(
      restoreProjectSnapshot(project.id, '../project', tmpRoot)
    ).rejects.toThrow(SecurityPathError);
  });

  it('persiste trabajos de exportación en disco, rehidrata tras reinicio del servidor y bloquea .tmp_* vía HTTP', async () => {
    const base = createEmptyProject({ name: 'Proyecto Export Persistente', fps: 24, width: 320, height: 180 });
    await createStoredProject(base, tmpRoot);
    const projectDir = path.join(tmpRoot, base.id);
    const clipAbsPath = path.join(projectDir, 'media', 'cal_a6.mp4');
    await generateCalibrationClip(clipAbsPath, 1.5);
    const probed = await probeMediaFile(clipAbsPath);

    const asset: MediaAsset = {
      id: 'med_a6_ok',
      name: 'cal_a6.mp4',
      originalName: 'cal_a6.mp4',
      kind: 'video',
      relativePath: 'media/cal_a6.mp4',
      sizeBytes: (await fs.stat(clipAbsPath)).size,
      mimeType: 'video/mp4',
      durationSec: probed.durationSec,
      width: probed.width,
      height: probed.height,
      fps: probed.fps,
      hasVideo: true,
      hasAudio: probed.hasAudio,
      createdAt: new Date().toISOString(),
    };
    const videoTrack = base.tracks.find((t) => t.type === 'video')!;
    const withMedia: NarrativeProject = { ...base, media: [asset] };
    const { project: readyProject } = addClipFromAssetToProject(withMedia, videoTrack.id, asset, 0);
    await saveStoredProject(readyProject, tmpRoot);

    // 1) Run a real FFmpeg export to completion and verify disk persistence
    const jobsBeforeRestart = new Map<string, ActiveExportJob>();
    const completedJobId = 'exp_a6_completed';
    const liveJob = startExportJob(
      readyProject,
      projectDir,
      {
        filename: 'persisted_render',
        container: 'mp4',
        videoCodec: 'libx264',
        width: 320,
        height: 180,
        fps: 24,
        quality: 'fast',
        audioBitrateKbps: 128,
      },
      completedJobId,
      jobsBeforeRestart,
      { projectsRoot: tmpRoot }
    );
    const finalStatus = await liveJob.completionPromise!;
    expect(finalStatus.state).toBe('completed');
    expect(finalStatus.progress).toBe(100);
    expect(finalStatus.outputUrl).toContain('persisted_render.mp4');

    const persistedCompleted = await loadPersistedExportJob(completedJobId, tmpRoot);
    expect(persistedCompleted?.state).toBe('completed');
    expect(persistedCompleted?.logs.length).toBeGreaterThan(0);

    // 2) Simulate an in-flight export interrupted by a sudden server restart + leftover .tmp_* artifact
    const interruptedJobId = 'exp_a6_inflight';
    const tempName = `.tmp_${interruptedJobId}.mp4`;
    const leftoverTempPath = path.join(projectDir, 'exports', tempName);
    await fs.writeFile(leftoverTempPath, Buffer.from('incomplete-mp4-bytes'));
    const inFlightRecord: ExportJobStatus = {
      jobId: interruptedJobId,
      projectId: readyProject.id,
      state: 'running',
      progress: 42,
      elapsedMs: 1800,
      startedAt: new Date(Date.now() - 2000).toISOString(),
      updatedAt: new Date().toISOString(),
      outputFilename: 'never_finished.mp4',
      tempFilename: tempName,
      logs: ['frame=18 fps=24'],
    };
    await persistExportJobStatus(inFlightRecord, tmpRoot);

    // 3) Simulate server restart via fresh Map + rehydrateExportJobsOnStartup
    const jobsAfterRestart = new Map<string, ActiveExportJob>();
    const rehydration = await rehydrateExportJobsOnStartup(
      tmpRoot,
      jobsAfterRestart,
      (status) => ({ status, cancelled: status.state === 'cancelled' })
    );
    expect(rehydration.interruptedCount).toBe(1);
    expect(jobsAfterRestart.get(completedJobId)?.status.state).toBe('completed');
    expect(jobsAfterRestart.get(completedJobId)?.status.outputUrl).toBeDefined();

    const rehydratedInterrupted = jobsAfterRestart.get(interruptedJobId)?.status;
    expect(rehydratedInterrupted?.state).toBe('interrupted');
    expect(rehydratedInterrupted?.outputUrl).toBeUndefined();
    expect(rehydratedInterrupted?.error).toMatch(/interrumpida|reinicio/i);
    expect(await fileExists(leftoverTempPath)).toBe(false);

    // Verify disk state was updated to 'interrupted' as well
    const persistedInterrupted = await loadPersistedExportJob(interruptedJobId, tmpRoot);
    expect(persistedInterrupted?.state).toBe('interrupted');

    // 4) Verify Express HTTP endpoints serve persisted history and block dotfile/temp access (403)
    const app = await createApp({
      verifyFfmpeg: async () => undefined,
      projectsRoot: tmpRoot,
    });
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;

    try {
      // Create a dummy hidden temp file in exports/ to verify HTTP 403 block
      const secretTemp = path.join(projectDir, 'exports', '.tmp_blocked.mp4');
      await fs.writeFile(secretTemp, 'partial');

      const exportsRes = await fetch(
        `http://127.0.0.1:${port}/api/projects/${readyProject.id}/exports`
      );
      expect(exportsRes.status).toBe(200);
      const exportsJson = (await exportsRes.json()) as { jobs: ExportJobStatus[] };
      expect(exportsJson.jobs.some((j) => j.jobId === completedJobId && j.state === 'completed')).toBe(
        true
      );
      expect(
        exportsJson.jobs.some((j) => j.jobId === interruptedJobId && j.state === 'interrupted')
      ).toBe(true);

      const blockedRes = await fetch(
        `http://127.0.0.1:${port}/api/projects/${readyProject.id}/files/exports/.tmp_blocked.mp4`
      );
      expect(blockedRes.status).toBe(403);

      const snapshotsRes = await fetch(
        `http://127.0.0.1:${port}/api/projects/${readyProject.id}/snapshots`
      );
      expect(snapshotsRes.status).toBe(200);
      const snapshotsJson = (await snapshotsRes.json()) as {
        snapshots: unknown[];
        recovery: { mainValid: boolean };
      };
      expect(snapshotsJson.recovery.mainValid).toBe(true);
      expect(Array.isArray(snapshotsJson.snapshots)).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 30000);

  it('nunca deja un archivo de salida corrupto como válido cuando FFmpeg falla o muere a mitad de exportación', async () => {
    const project = createEmptyProject({
      name: 'Proyecto Fallo FFmpeg',
      fps: 24,
      width: 320,
      height: 180,
    });
    await createStoredProject(project, tmpRoot);
    const projectDir = path.join(tmpRoot, project.id);

    // Case A: Corrupt media input -> FFmpeg fails mid-pipeline
    const corruptMediaPath = path.join(projectDir, 'media', 'broken_input.mp4');
    await fs.writeFile(corruptMediaPath, Buffer.from('not-a-valid-mp4-stream-at-all'));
    const corruptAsset: MediaAsset = {
      id: 'med_corrupt',
      name: 'broken_input.mp4',
      originalName: 'broken_input.mp4',
      kind: 'video',
      relativePath: 'media/broken_input.mp4',
      sizeBytes: 30,
      mimeType: 'video/mp4',
      durationSec: 2,
      width: 320,
      height: 180,
      fps: 24,
      hasVideo: true,
      hasAudio: false,
      createdAt: new Date().toISOString(),
    };
    const videoTrack = project.tracks.find((t) => t.type === 'video')!;
    const withCorrupt = addClipFromAssetToProject(
      { ...project, media: [corruptAsset] },
      videoTrack.id,
      corruptAsset,
      0
    ).project;

    const jobsMap = new Map<string, ActiveExportJob>();
    const failJobId = 'exp_a6_ffmpeg_fail';
    const failJob = startExportJob(
      withCorrupt,
      projectDir,
      {
        filename: 'should_never_exist',
        container: 'mp4',
        videoCodec: 'libx264',
        width: 320,
        height: 180,
        fps: 24,
        quality: 'fast',
        audioBitrateKbps: 128,
      },
      failJobId,
      jobsMap,
      { projectsRoot: tmpRoot }
    );
    const failStatus = await failJob.completionPromise!;
    expect(failStatus.state).toBe('failed');
    expect(failStatus.outputUrl).toBeUndefined();
    expect(await fileExists(path.join(projectDir, 'exports', 'should_never_exist.mp4'))).toBe(
      false
    );
    expect(await fileExists(path.join(projectDir, 'exports', `.tmp_${failJobId}.mp4`))).toBe(false);

    const persistedFail = await loadPersistedExportJob(failJobId, tmpRoot);
    expect(persistedFail?.state).toBe('failed');
    expect(persistedFail?.outputUrl).toBeUndefined();

    // Case B: Hard SIGKILL mid-export on a real video clip
    const validClipPath = path.join(projectDir, 'media', 'real_clip.mp4');
    await generateCalibrationClip(validClipPath, 4);
    const probed = await probeMediaFile(validClipPath);
    const validAsset: MediaAsset = {
      id: 'med_valid_kill',
      name: 'real_clip.mp4',
      originalName: 'real_clip.mp4',
      kind: 'video',
      relativePath: 'media/real_clip.mp4',
      sizeBytes: (await fs.stat(validClipPath)).size,
      mimeType: 'video/mp4',
      durationSec: probed.durationSec,
      width: probed.width,
      height: probed.height,
      fps: probed.fps,
      hasVideo: true,
      hasAudio: probed.hasAudio,
      createdAt: new Date().toISOString(),
    };
    const withReal = addClipFromAssetToProject(
      { ...project, media: [validAsset] },
      videoTrack.id,
      validAsset,
      0
    ).project;

    const killJobId = 'exp_a6_sigkill';
    const killJob = startExportJob(
      withReal,
      projectDir,
      {
        filename: 'killed_output',
        container: 'mp4',
        videoCodec: 'libx264',
        width: 640,
        height: 360,
        fps: 30,
        quality: 'high',
        audioBitrateKbps: 192,
      },
      killJobId,
      jobsMap,
      { projectsRoot: tmpRoot }
    );

    // Wait briefly so FFmpeg spawns and begins encoding, then abruptly SIGKILL it
    await waitMs(80);
    killJob.process?.kill('SIGKILL');
    const killStatus = await killJob.completionPromise!;

    expect(killStatus.state).toBe('failed');
    expect(killStatus.outputUrl).toBeUndefined();
    expect(await fileExists(path.join(projectDir, 'exports', 'killed_output.mp4'))).toBe(false);
    expect(await fileExists(path.join(projectDir, 'exports', `.tmp_${killJobId}.mp4`))).toBe(false);

    const projectJobs = await listPersistedExportJobs(tmpRoot, project.id);
    expect(projectJobs.some((j) => j.jobId === killJobId && j.state === 'failed')).toBe(true);
  }, 30000);
});

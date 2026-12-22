import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getProjectTotalDuration } from '../../core/editing/commands';
import type {
  NarrativeProject,
  ProjectRecoveryInfo,
  ProjectSnapshotReason,
  ProjectSnapshotSummary,
  ProjectSummary,
} from '../../core/types';
import { validateNarrativeProject } from '../../core/validation';
import {
  getProjectsRoot,
  resolveProjectDir,
  resolveWithin,
  resolveWithinRealpath,
  SecurityPathError,
} from '../security/paths';
import { deletePersistedExportJobsForProject } from './exportJobStore';

const PROJECT_SUBDIRS = [
  'media',
  'proxies',
  'cache',
  'thumbnails',
  'backups',
  'backups/snapshots',
  'exports',
] as const;

export const DEFAULT_MAX_PROJECT_SNAPSHOTS = 15;
const AUTOSAVE_SNAPSHOT_INTERVAL_MS = 60_000;
const SNAPSHOT_ID_RE = /^snap_[a-zA-Z0-9_-]{4,64}$/;

interface SnapshotIndexEntry {
  id: string;
  createdAt: string;
  reason: ProjectSnapshotReason;
  label?: string;
}

interface SnapshotIndexFile {
  snapshots: Record<string, SnapshotIndexEntry>;
}

export function assertValidSnapshotId(snapshotId: string): string {
  if (typeof snapshotId !== 'string' || !SNAPSHOT_ID_RE.test(snapshotId)) {
    throw new SecurityPathError('Identificador de instantánea (snapshot) inválido.');
  }
  return snapshotId;
}

export async function ensureProjectDirectoryTree(projectDir: string): Promise<void> {
  await fs.mkdir(projectDir, { recursive: true });
  await Promise.all(
    PROJECT_SUBDIRS.map((sub) => fs.mkdir(resolveWithin(projectDir, sub), { recursive: true }))
  );
}

export async function atomicWriteJson(
  targetPath: string,
  data: unknown,
  options?: { simulateInterruptedWrite?: boolean }
): Promise<void> {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });
  const tempPath = `${targetPath}.${process.pid}.${Date.now()}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  const payload = JSON.stringify(data, null, 2);

  if (typeof payload !== 'string' || Buffer.byteLength(payload, 'utf8') <= 0) {
    throw new Error('No se puede escribir un archivo JSON vacío (0 bytes).');
  }

  let handle: Awaited<ReturnType<typeof fs.open>> | null = null;
  try {
    handle = await fs.open(tempPath, 'w');
    if (options?.simulateInterruptedWrite) {
      // Write truncated half-JSON and simulate a sudden crash/I/O error before rename
      const half = payload.slice(0, Math.max(1, Math.floor(payload.length / 2)));
      await handle.writeFile(half, 'utf8');
      throw new Error('Escritura interrumpida antes de completar el volcado atómico.');
    }
    await handle.writeFile(payload, 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;

    const stat = await fs.stat(tempPath);
    if (!stat.isFile() || stat.size <= 0) {
      throw new Error('El archivo temporal escrito resultó en 0 bytes.');
    }

    await fs.rename(tempPath, targetPath);
  } catch (err) {
    if (handle) {
      await handle.close().catch(() => undefined);
    }
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

/**
 * Removes orphan `*.tmp` files left behind if a previous process crashed mid-write.
 * Never touches valid `project.narrative`, `autosave.narrative`, or snapshot files.
 */
export async function cleanupOrphanTempFiles(projectDir: string): Promise<number> {
  let removed = 0;
  const dirs = [
    projectDir,
    resolveWithin(projectDir, 'backups'),
    resolveWithin(projectDir, 'backups', 'snapshots'),
  ];
  for (const dir of dirs) {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith('.tmp')) {
        const full = path.join(dir, entry.name);
        await fs.rm(full, { force: true }).catch(() => undefined);
        removed++;
      }
    }
  }
  return removed;
}

async function readValidatedProjectFile(
  filePath: string
): Promise<{ ok: true; project: NarrativeProject; sizeBytes: number } | { ok: false; error: string }> {
  let rawText: string;
  let sizeBytes = 0;
  try {
    const [stat, content] = await Promise.all([fs.stat(filePath), fs.readFile(filePath, 'utf8')]);
    sizeBytes = stat.size;
    rawText = content;
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'No se pudo leer el archivo .narrative.',
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      error: 'El archivo .narrative está corrupto o no es JSON válido.',
    };
  }

  const validated = validateNarrativeProject(parsed);
  if (!validated.ok) {
    return { ok: false, error: validated.error };
  }
  return { ok: true, project: validated.project, sizeBytes };
}

async function readSnapshotIndex(snapshotsDir: string): Promise<SnapshotIndexFile> {
  try {
    const idxPath = await resolveWithinRealpath(snapshotsDir, 'index.json');
    const raw = await fs.readFile(idxPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<SnapshotIndexFile>;
    if (parsed && typeof parsed === 'object' && parsed.snapshots && typeof parsed.snapshots === 'object') {
      return { snapshots: parsed.snapshots };
    }
  } catch {
    // Missing or corrupt index is non-fatal; filenames & .narrative contents remain authoritative
  }
  return { snapshots: {} };
}

async function writeSnapshotIndex(snapshotsDir: string, index: SnapshotIndexFile): Promise<void> {
  const idxPath = resolveWithin(snapshotsDir, 'index.json');
  await atomicWriteJson(idxPath, index);
}

function inferReasonFromSnapshotId(id: string): ProjectSnapshotReason {
  if (id.includes('_manual_')) return 'manual';
  if (id.includes('_autosave_')) return 'autosave';
  if (id.includes('_prerestore_')) return 'pre-restore';
  return 'save';
}

export async function listProjectSnapshots(
  projectId: string,
  rootDir = getProjectsRoot()
): Promise<ProjectSnapshotSummary[]> {
  const projectDir = resolveProjectDir(projectId, rootDir);
  await resolveWithinRealpath(rootDir, projectId);
  const snapshotsDir = resolveWithin(projectDir, 'backups', 'snapshots');

  const entries = await fs.readdir(snapshotsDir, { withFileTypes: true }).catch(() => []);
  const index = await readSnapshotIndex(snapshotsDir);
  const summaries: ProjectSnapshotSummary[] = [];

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.narrative')) continue;
    const id = entry.name.slice(0, -'.narrative'.length);
    if (!SNAPSHOT_ID_RE.test(id)) continue;

    try {
      const snapPath = await resolveWithinRealpath(snapshotsDir, entry.name);
      const read = await readValidatedProjectFile(snapPath);
      if (!read.ok) continue;
      const meta = index.snapshots[id];
      summaries.push({
        id,
        createdAt: meta?.createdAt ?? read.project.updatedAt,
        reason: meta?.reason ?? inferReasonFromSnapshotId(id),
        label: meta?.label,
        sizeBytes: read.sizeBytes,
        clipCount: read.project.clips.length,
        mediaCount: read.project.media.length,
        durationSec: getProjectTotalDuration(read.project),
      });
    } catch {
      // Skip invalid or unreadable snapshot safely
    }
  }

  return summaries.sort((a, b) => {
    const diff = (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0);
    return diff !== 0 ? diff : b.id.localeCompare(a.id);
  });
}

async function pruneProjectSnapshots(
  projectId: string,
  rootDir: string,
  maxSnapshots = DEFAULT_MAX_PROJECT_SNAPSHOTS
): Promise<void> {
  const safeMax = Math.max(1, Math.min(100, Math.round(maxSnapshots)));
  const projectDir = resolveProjectDir(projectId, rootDir);
  const snapshotsDir = resolveWithin(projectDir, 'backups', 'snapshots');
  const all = await listProjectSnapshots(projectId, rootDir);
  if (all.length <= safeMax) return;

  const toDelete = all.slice(safeMax);
  const index = await readSnapshotIndex(snapshotsDir);

  for (const snap of toDelete) {
    try {
      const snapPath = await resolveWithinRealpath(snapshotsDir, `${snap.id}.narrative`);
      await fs.rm(snapPath, { force: true }).catch(() => undefined);
      delete index.snapshots[snap.id];
    } catch {
      // ignore
    }
  }

  // Also strip any dangling index entries
  const keptIds = new Set(all.slice(0, safeMax).map((s) => s.id));
  for (const key of Object.keys(index.snapshots)) {
    if (!keptIds.has(key)) {
      delete index.snapshots[key];
    }
  }
  await writeSnapshotIndex(snapshotsDir, index).catch(() => undefined);
}

/**
 * Creates a validated, atomic, rotated snapshot of a NarrativeProject under `backups/snapshots/`.
 */
export async function createProjectSnapshot(
  project: NarrativeProject,
  rootDir = getProjectsRoot(),
  options?: {
    reason?: ProjectSnapshotReason;
    label?: string;
    maxSnapshots?: number;
  }
): Promise<ProjectSnapshotSummary> {
  const validated = validateNarrativeProject(project);
  if (!validated.ok) {
    throw new Error(validated.error);
  }

  const projectDir = resolveProjectDir(project.id, rootDir);
  await ensureProjectDirectoryTree(projectDir);
  const snapshotsDir = await resolveWithinRealpath(projectDir, 'backups', 'snapshots');

  const reason: ProjectSnapshotReason = options?.reason ?? 'manual';
  const reasonToken = reason === 'pre-restore' ? 'prerestore' : reason;
  const nowMs = Date.now();
  const createdAt = new Date(nowMs).toISOString();
  const id = `snap_${nowMs}_${reasonToken}_${crypto.randomBytes(3).toString('hex')}`;
  const snapPath = resolveWithin(snapshotsDir, `${id}.narrative`);

  const snapshotPayload: NarrativeProject = {
    ...validated.project,
    updatedAt: validated.project.updatedAt || createdAt,
  };
  await atomicWriteJson(snapPath, snapshotPayload);

  const stat = await fs.stat(snapPath);
  const cleanLabel = options?.label?.trim().slice(0, 80) || undefined;
  const index = await readSnapshotIndex(snapshotsDir);
  index.snapshots[id] = {
    id,
    createdAt,
    reason,
    label: cleanLabel,
  };
  await writeSnapshotIndex(snapshotsDir, index);
  await pruneProjectSnapshots(project.id, rootDir, options?.maxSnapshots);

  return {
    id,
    createdAt,
    reason,
    label: cleanLabel,
    sizeBytes: stat.size,
    clipCount: snapshotPayload.clips.length,
    mediaCount: snapshotPayload.media.length,
    durationSec: getProjectTotalDuration(snapshotPayload),
  };
}

export async function loadProjectSnapshot(
  projectId: string,
  snapshotId: string,
  rootDir = getProjectsRoot()
): Promise<NarrativeProject> {
  const safeId = assertValidSnapshotId(snapshotId);
  const projectDir = resolveProjectDir(projectId, rootDir);
  await resolveWithinRealpath(rootDir, projectId);
  const snapPath = await resolveWithinRealpath(
    projectDir,
    'backups',
    'snapshots',
    `${safeId}.narrative`
  );
  const read = await readValidatedProjectFile(snapPath);
  if (!read.ok) {
    throw new Error(`La instantánea ${safeId} está corrupta o no es válida: ${read.error}`);
  }
  return read.project;
}

/**
 * Restores a specific rotated snapshot into `project.narrative` atomically.
 * If the existing `project.narrative` is valid, creates a safety `pre-restore` snapshot first.
 */
export async function restoreProjectSnapshot(
  projectId: string,
  snapshotId: string,
  rootDir = getProjectsRoot()
): Promise<{
  project: NarrativeProject;
  preRestoreSnapshot?: ProjectSnapshotSummary;
}> {
  const snapshotProject = await loadProjectSnapshot(projectId, snapshotId, rootDir);
  const projectDir = resolveProjectDir(projectId, rootDir);
  const mainFile = await resolveWithinRealpath(projectDir, 'project.narrative');

  let preRestoreSnapshot: ProjectSnapshotSummary | undefined;
  const existingMain = await readValidatedProjectFile(mainFile);
  if (existingMain.ok) {
    preRestoreSnapshot = await createProjectSnapshot(existingMain.project, rootDir, {
      reason: 'pre-restore',
      label: `Respaldo automático antes de restaurar ${snapshotId}`,
    });
  }

  const restored: NarrativeProject = {
    ...snapshotProject,
    updatedAt: new Date().toISOString(),
  };
  await atomicWriteJson(mainFile, restored);

  // Clear stale autosave after an intentional version restore
  const recoveryFile = await resolveWithinRealpath(projectDir, 'backups', 'autosave.narrative');
  await fs.rm(recoveryFile, { force: true }).catch(() => undefined);

  return { project: restored, preRestoreSnapshot };
}

export async function inspectProjectRecovery(
  projectId: string,
  rootDir = getProjectsRoot()
): Promise<ProjectRecoveryInfo> {
  const projectDir = resolveProjectDir(projectId, rootDir);
  await resolveWithinRealpath(rootDir, projectId);

  const mainFile = await resolveWithinRealpath(projectDir, 'project.narrative');
  const mainRead = await readValidatedProjectFile(mainFile);

  const recoveryFile = await resolveWithinRealpath(projectDir, 'backups', 'autosave.narrative');
  const autoRead = await readValidatedProjectFile(recoveryFile);

  const snapshots = await listProjectSnapshots(projectId, rootDir);

  const mainTime = mainRead.ok ? Date.parse(mainRead.project.updatedAt) || 0 : 0;
  const autoTime = autoRead.ok ? Date.parse(autoRead.project.updatedAt) || 0 : 0;
  const hasNewerAutosave = autoRead.ok && (!mainRead.ok || autoTime > mainTime);

  let recommendedSource: ProjectRecoveryInfo['recommendedSource'] = 'none';
  if (!mainRead.ok) {
    if (autoRead.ok) recommendedSource = 'autosave';
    else if (snapshots.length > 0) recommendedSource = 'snapshot';
  } else if (hasNewerAutosave) {
    recommendedSource = 'autosave';
  } else {
    recommendedSource = 'main';
  }

  return {
    projectId,
    mainValid: mainRead.ok,
    mainError: mainRead.ok ? undefined : mainRead.error,
    mainUpdatedAt: mainRead.ok ? mainRead.project.updatedAt : undefined,
    hasNewerAutosave,
    autosaveValid: autoRead.ok,
    autosaveUpdatedAt: autoRead.ok ? autoRead.project.updatedAt : undefined,
    snapshots,
    recommendedSource,
  };
}

export async function verifyProjectProxiesState(
  project: NarrativeProject,
  projectDir: string
): Promise<NarrativeProject> {
  let changed = false;
  const checkedMedia = await Promise.all(
    project.media.map(async (asset) => {
      if (asset.kind !== 'video') return asset;
      if (!asset.proxyRelativePath) {
        if (asset.proxyStatus && asset.proxyStatus !== 'none') {
          changed = true;
          return { ...asset, proxyStatus: 'none' as const };
        }
        return asset;
      }

      try {
        const proxyPath = await resolveWithinRealpath(projectDir, asset.proxyRelativePath);
        const stat = await fs.stat(proxyPath);
        if (!stat.isFile() || stat.size <= 0) {
          changed = true;
          return { ...asset, proxyStatus: 'invalid' as const };
        }
        if (asset.proxyStatus !== 'ready') {
          changed = true;
          return { ...asset, proxyStatus: 'ready' as const };
        }
        return asset;
      } catch {
        changed = true;
        return { ...asset, proxyStatus: 'invalid' as const };
      }
    })
  );

  return changed ? { ...project, media: checkedMedia } : project;
}

export async function createStoredProject(
  project: NarrativeProject,
  rootDir = getProjectsRoot()
): Promise<NarrativeProject> {
  const validated = validateNarrativeProject(project);
  if (!validated.ok) {
    throw new Error(validated.error);
  }
  const projectDir = resolveProjectDir(project.id, rootDir);
  await ensureProjectDirectoryTree(projectDir);
  const projectFile = await resolveWithinRealpath(projectDir, 'project.narrative');
  await atomicWriteJson(projectFile, validated.project);
  return validated.project;
}

export async function saveStoredProject(
  project: NarrativeProject,
  rootDir = getProjectsRoot(),
  options?: {
    clearRecovery?: boolean;
    createSnapshot?: boolean;
    maxSnapshots?: number;
    simulateInterruptedWrite?: boolean;
  }
): Promise<NarrativeProject> {
  const validated = validateNarrativeProject(project);
  if (!validated.ok) {
    throw new Error(validated.error);
  }

  const projectDir = resolveProjectDir(project.id, rootDir);
  await ensureProjectDirectoryTree(projectDir);
  const projectFile = await resolveWithinRealpath(projectDir, 'project.narrative');

  // Preserve the previous clean saved version as a rotated snapshot before overwriting
  if (options?.createSnapshot !== false) {
    const existing = await readValidatedProjectFile(projectFile);
    if (existing.ok) {
      await createProjectSnapshot(existing.project, rootDir, {
        reason: 'save',
        maxSnapshots: options?.maxSnapshots,
      }).catch(() => undefined);
    }
  }

  const updated: NarrativeProject = {
    ...validated.project,
    updatedAt: new Date().toISOString(),
  };

  await atomicWriteJson(projectFile, updated, {
    simulateInterruptedWrite: options?.simulateInterruptedWrite,
  });

  // Clear recovery snapshot after an explicit clean save unless caller requests preservation
  if (options?.clearRecovery !== false) {
    const recoveryFile = await resolveWithinRealpath(projectDir, 'backups', 'autosave.narrative');
    await fs.rm(recoveryFile, { force: true });
  }

  await cleanupOrphanTempFiles(projectDir).catch(() => undefined);
  return updated;
}

export async function syncMediaToRecoveryIfPresent(
  projectId: string,
  nextMedia: NarrativeProject['media'],
  deletedMediaId?: string,
  rootDir = getProjectsRoot()
): Promise<void> {
  const projectDir = resolveProjectDir(projectId, rootDir);
  const recoveryFile = await resolveWithinRealpath(projectDir, 'backups', 'autosave.narrative');
  try {
    const raw = await fs.readFile(recoveryFile, 'utf8');
    const parsed = validateNarrativeProject(JSON.parse(raw));
    if (!parsed.ok) return;

    const current = parsed.project;
    let nextScene3d = current.scene3d;
    if (deletedMediaId && nextScene3d?.sourceImageMediaId === deletedMediaId) {
      nextScene3d = {
        ...nextScene3d,
        activeModelSource:
          nextScene3d.activeModelSource === 'image_relief'
            ? 'procedural_vehicle'
            : nextScene3d.activeModelSource,
        modelName:
          nextScene3d.activeModelSource === 'image_relief'
            ? 'Prototipo Vehículo GT'
            : nextScene3d.modelName,
        sourceImageMediaId: undefined,
      };
    }

    const updatedRecovery: NarrativeProject = {
      ...current,
      media: nextMedia,
      scene3d: nextScene3d,
      updatedAt: new Date().toISOString(),
    };
    const revalidated = validateNarrativeProject(updatedRecovery);
    if (revalidated.ok) {
      await atomicWriteJson(recoveryFile, revalidated.project);
    }
  } catch {
    // No valid recovery snapshot present
  }
}

export async function saveAutoRecoverySnapshot(
  project: NarrativeProject,
  rootDir = getProjectsRoot(),
  options?: { forceRotatedSnapshot?: boolean; maxSnapshots?: number }
): Promise<{ savedAt: string; snapshotId?: string }> {
  const validated = validateNarrativeProject(project);
  if (!validated.ok) {
    throw new Error(validated.error);
  }
  const projectDir = resolveProjectDir(project.id, rootDir);
  await ensureProjectDirectoryTree(projectDir);

  const savedAt = new Date().toISOString();
  const snapshot: NarrativeProject = {
    ...validated.project,
    updatedAt: savedAt,
  };
  const recoveryFile = await resolveWithinRealpath(projectDir, 'backups', 'autosave.narrative');
  await atomicWriteJson(recoveryFile, snapshot);

  // Periodically also rotate an autosave snapshot into `backups/snapshots/`
  let snapshotId: string | undefined;
  try {
    const existingSnaps = await listProjectSnapshots(project.id, rootDir);
    const newestAuto = existingSnaps.find((s) => s.reason === 'autosave');
    const elapsedSinceLastAuto = newestAuto
      ? Date.now() - (Date.parse(newestAuto.createdAt) || 0)
      : Number.POSITIVE_INFINITY;
    if (options?.forceRotatedSnapshot || elapsedSinceLastAuto >= AUTOSAVE_SNAPSHOT_INTERVAL_MS) {
      const created = await createProjectSnapshot(snapshot, rootDir, {
        reason: 'autosave',
        maxSnapshots: options?.maxSnapshots,
      });
      snapshotId = created.id;
    }
  } catch {
    // Do not fail autosave if snapshot rotation encounters an auxiliary error
  }

  return { savedAt, snapshotId };
}

export async function loadStoredProject(
  projectId: string,
  options?: {
    useRecovery?: boolean;
    snapshotId?: string;
    rootDir?: string;
    verifyProxies?: boolean;
  }
): Promise<NarrativeProject> {
  const rootDir = options?.rootDir ?? getProjectsRoot();
  const projectDir = resolveProjectDir(projectId, rootDir);
  await resolveWithinRealpath(rootDir, projectId);

  let loadedProject: NarrativeProject;

  if (options?.snapshotId) {
    loadedProject = await loadProjectSnapshot(projectId, options.snapshotId, rootDir);
  } else if (options?.useRecovery) {
    const recoveryFile = await resolveWithinRealpath(projectDir, 'backups', 'autosave.narrative');
    const autoRead = await readValidatedProjectFile(recoveryFile);
    if (autoRead.ok) {
      loadedProject = autoRead.project;
    } else {
      // Fallback transparently to newest valid rotated snapshot when autosave is missing or corrupt
      const snapshots = await listProjectSnapshots(projectId, rootDir);
      if (snapshots.length === 0) {
        throw new Error(
          'No existe ninguna copia de autoguardado ni instantánea válida para recuperar este proyecto.'
        );
      }
      loadedProject = await loadProjectSnapshot(projectId, snapshots[0].id, rootDir);
    }
  } else {
    const mainFile = await resolveWithinRealpath(projectDir, 'project.narrative');
    const mainRead = await readValidatedProjectFile(mainFile);
    if (!mainRead.ok) {
      throw new Error(mainRead.error);
    }
    loadedProject = mainRead.project;
  }

  if (options?.verifyProxies) {
    return verifyProjectProxiesState(loadedProject, projectDir);
  }
  return loadedProject;
}

export async function listStoredProjects(
  rootDir = getProjectsRoot()
): Promise<ProjectSummary[]> {
  await fs.mkdir(rootDir, { recursive: true });
  const entries = await fs.readdir(rootDir, { withFileTypes: true });
  const summaries: ProjectSummary[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    // Skip internal hidden directories such as `.export_jobs`
    if (entry.name.startsWith('.')) continue;
    try {
      const projectDir = resolveProjectDir(entry.name, rootDir);
      const mainFile = await resolveWithinRealpath(projectDir, 'project.narrative');
      const mainRead = await readValidatedProjectFile(mainFile);
      const snapshots = await listProjectSnapshots(entry.name, rootDir).catch(() => []);

      const recoveryFile = await resolveWithinRealpath(
        projectDir,
        'backups',
        'autosave.narrative'
      );
      const autoRead = await readValidatedProjectFile(recoveryFile);

      if (mainRead.ok) {
        const project = mainRead.project;
        let hasRecoveryBackup = false;
        let recoveryUpdatedAt: string | undefined;

        if (autoRead.ok) {
          const mainTime = Date.parse(project.updatedAt) || 0;
          const recTime = Date.parse(autoRead.project.updatedAt) || 0;
          if (recTime > mainTime) {
            hasRecoveryBackup = true;
            recoveryUpdatedAt = autoRead.project.updatedAt;
          }
        }

        summaries.push({
          id: project.id,
          name: project.name,
          description: project.description,
          formatVersion: project.formatVersion,
          updatedAt: project.updatedAt,
          createdAt: project.createdAt,
          settings: project.settings,
          mediaCount: project.media.length,
          clipCount: project.clips.length,
          durationSec: getProjectTotalDuration(project),
          hasRecoveryBackup,
          recoveryUpdatedAt,
          isCorruptedMain: false,
          snapshotCount: snapshots.length,
        });
      } else {
        // Main `project.narrative` is corrupted or unreadable -> surface recovery candidate if available!
        let fallbackProject: NarrativeProject | null = null;
        let recoveryUpdatedAt: string | undefined;

        if (autoRead.ok) {
          fallbackProject = autoRead.project;
          recoveryUpdatedAt = autoRead.project.updatedAt;
        } else if (snapshots.length > 0) {
          fallbackProject = await loadProjectSnapshot(entry.name, snapshots[0].id, rootDir).catch(
            () => null
          );
          recoveryUpdatedAt = snapshots[0].createdAt;
        }

        if (fallbackProject) {
          summaries.push({
            id: fallbackProject.id,
            name: fallbackProject.name,
            description: fallbackProject.description,
            formatVersion: fallbackProject.formatVersion,
            updatedAt: fallbackProject.updatedAt,
            createdAt: fallbackProject.createdAt,
            settings: fallbackProject.settings,
            mediaCount: fallbackProject.media.length,
            clipCount: fallbackProject.clips.length,
            durationSec: getProjectTotalDuration(fallbackProject),
            hasRecoveryBackup: true,
            recoveryUpdatedAt,
            isCorruptedMain: true,
            snapshotCount: snapshots.length,
          });
        }
      }
    } catch {
      // Skip invalid or unreadable directory entries safely
    }
  }

  return summaries.sort(
    (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
  );
}

async function assertNoSymlinksInsideTree(dirPath: string): Promise<void> {
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error('Acceso denegado: el proyecto contiene enlaces simbólicos no permitidos.');
    }
    if (entry.isDirectory()) {
      await assertNoSymlinksInsideTree(full);
    }
  }
}

export async function duplicateStoredProject(
  sourceId: string,
  newId: string,
  newName: string,
  rootDir = getProjectsRoot()
): Promise<NarrativeProject> {
  const sourceDir = resolveProjectDir(sourceId, rootDir);
  const destDir = resolveProjectDir(newId, rootDir);
  await resolveWithinRealpath(rootDir, sourceId);
  await assertNoSymlinksInsideTree(sourceDir);

  const sourceProject = await loadStoredProject(sourceId, { rootDir });

  await fs.cp(sourceDir, destDir, { recursive: true, dereference: false });
  await fs.rm(await resolveWithinRealpath(destDir, 'backups', 'autosave.narrative'), {
    force: true,
  });
  await fs.rm(await resolveWithinRealpath(destDir, 'backups', 'snapshots'), {
    recursive: true,
    force: true,
  });
  await fs.mkdir(resolveWithin(destDir, 'backups', 'snapshots'), { recursive: true });

  const now = new Date().toISOString();
  const cloned: NarrativeProject = {
    ...sourceProject,
    id: newId,
    name: newName.trim() || `${sourceProject.name} (Copia)`,
    createdAt: now,
    updatedAt: now,
  };

  await atomicWriteJson(await resolveWithinRealpath(destDir, 'project.narrative'), cloned);
  return cloned;
}

export async function deleteStoredProject(
  projectId: string,
  rootDir = getProjectsRoot()
): Promise<void> {
  const projectDir = resolveProjectDir(projectId, rootDir);
  await resolveWithinRealpath(rootDir, projectId);
  await fs.rm(projectDir, { recursive: true, force: true });
  await deletePersistedExportJobsForProject(projectId, rootDir).catch(() => undefined);
}

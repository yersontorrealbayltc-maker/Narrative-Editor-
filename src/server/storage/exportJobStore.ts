import type { Dirent } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ExportJobState, ExportJobStatus } from '../../core/types';
import {
  getProjectsRoot,
  resolveProjectDir,
  resolveWithin,
  resolveWithinRealpath,
  SecurityPathError,
} from '../security/paths';
import { atomicWriteJson } from './projectStorage';

const JOB_ID_RE = /^[a-zA-Z0-9_-]{3,80}$/;
const EXPORT_JOBS_DIRNAME = '.export_jobs';
const MAX_PERSISTED_EXPORT_JOBS = 100;

const VALID_JOB_STATES = new Set<ExportJobState>([
  'queued',
  'running',
  'verifying',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
]);

const TERMINAL_JOB_STATES = new Set<ExportJobState>([
  'completed',
  'failed',
  'cancelled',
  'interrupted',
]);

// Per-job serialized write queue so rapid progress events never race or overwrite terminal states.
const jobWriteQueues = new Map<string, Promise<void>>();

export function assertValidExportJobId(jobId: string): string {
  if (typeof jobId !== 'string' || !JOB_ID_RE.test(jobId)) {
    throw new SecurityPathError('Identificador de trabajo de exportación inválido.');
  }
  return jobId;
}

function getExportJobsDir(rootDir = getProjectsRoot()): string {
  return resolveWithin(rootDir, EXPORT_JOBS_DIRNAME);
}

function isExportJobStatusRecord(value: unknown): value is ExportJobStatus {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.jobId === 'string' &&
    JOB_ID_RE.test(r.jobId) &&
    typeof r.projectId === 'string' &&
    typeof r.state === 'string' &&
    VALID_JOB_STATES.has(r.state as ExportJobState) &&
    typeof r.progress === 'number' &&
    typeof r.elapsedMs === 'number' &&
    Array.isArray(r.logs)
  );
}

function cloneJobStatus(status: ExportJobStatus): ExportJobStatus {
  return {
    ...status,
    logs: [...status.logs],
  };
}

/**
 * Persists an export job record atomically to disk using a per-job serialized queue.
 */
export function persistExportJobStatus(
  status: ExportJobStatus,
  rootDir = getProjectsRoot()
): Promise<void> {
  const safeId = assertValidExportJobId(status.jobId);
  const snapshot = cloneJobStatus({
    ...status,
    updatedAt: status.updatedAt ?? new Date().toISOString(),
  });
  const jobsDir = getExportJobsDir(rootDir);
  const targetPath = resolveWithin(jobsDir, `${safeId}.json`);
  const queueKey = `${path.resolve(rootDir)}::${safeId}`;

  const prev = jobWriteQueues.get(queueKey) ?? Promise.resolve();
  const next = prev
    .catch(() => undefined)
    .then(async () => {
      await fs.mkdir(jobsDir, { recursive: true });
      await atomicWriteJson(targetPath, snapshot);
    });

  jobWriteQueues.set(queueKey, next);
  return next.finally(() => {
    if (jobWriteQueues.get(queueKey) === next) {
      jobWriteQueues.delete(queueKey);
    }
  });
}

export async function loadPersistedExportJob(
  jobId: string,
  rootDir = getProjectsRoot()
): Promise<ExportJobStatus | null> {
  const safeId = assertValidExportJobId(jobId);
  const jobsDir = getExportJobsDir(rootDir);
  try {
    const filePath = await resolveWithinRealpath(jobsDir, `${safeId}.json`);
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    return isExportJobStatusRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export async function listPersistedExportJobs(
  rootDir = getProjectsRoot(),
  projectId?: string
): Promise<ExportJobStatus[]> {
  const jobsDir = getExportJobsDir(rootDir);
  let entries: Dirent[];
  try {
    entries = await fs.readdir(jobsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const jobs: ExportJobStatus[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    try {
      const filePath = await resolveWithinRealpath(jobsDir, entry.name);
      const raw = await fs.readFile(filePath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (!isExportJobStatusRecord(parsed)) continue;
      if (projectId && parsed.projectId !== projectId) continue;
      jobs.push(parsed);
    } catch {
      // Ignore corrupt/unreadable job metadata safely
    }
  }

  return jobs.sort((a, b) => {
    const tA = Date.parse(a.updatedAt ?? a.startedAt ?? '') || 0;
    const tB = Date.parse(b.updatedAt ?? b.startedAt ?? '') || 0;
    return tB - tA;
  });
}

async function cleanupTemporaryExportArtifacts(
  projectId: string,
  jobId: string,
  tempFilename: string | undefined,
  rootDir: string
): Promise<void> {
  try {
    const projectDir = resolveProjectDir(projectId, rootDir);
    const exportsDir = await resolveWithinRealpath(projectDir, 'exports');

    if (tempFilename && tempFilename.startsWith('.tmp_')) {
      const safeTemp = path.basename(tempFilename);
      const tempPath = await resolveWithinRealpath(exportsDir, safeTemp);
      await fs.rm(tempPath, { force: true }).catch(() => undefined);
    }

    // Also scan for any leftover `.tmp_<jobId>.*` files inside exports/
    const entries = await fs.readdir(exportsDir, { withFileTypes: true }).catch(() => []);
    const prefix = `.tmp_${jobId}.`;
    for (const entry of entries) {
      if (entry.isFile() && entry.name.startsWith(prefix)) {
        const target = await resolveWithinRealpath(exportsDir, entry.name);
        await fs.rm(target, { force: true }).catch(() => undefined);
      }
    }
  } catch {
    // Project dir may no longer exist
  }
}

export async function prunePersistedExportJobs(
  rootDir = getProjectsRoot(),
  maxRecords = MAX_PERSISTED_EXPORT_JOBS
): Promise<void> {
  const all = await listPersistedExportJobs(rootDir);
  const terminal = all.filter((j) => TERMINAL_JOB_STATES.has(j.state));
  if (terminal.length <= maxRecords) return;

  const jobsDir = getExportJobsDir(rootDir);
  for (const stale of terminal.slice(maxRecords)) {
    try {
      const p = await resolveWithinRealpath(jobsDir, `${stale.jobId}.json`);
      await fs.rm(p, { force: true }).catch(() => undefined);
    } catch {
      // ignore
    }
  }
}

/**
 * Rehydrates persisted export jobs after a server restart:
 * - Any job that was in-flight (`queued`, `running`, `verifying`) is honestly transitioned
 *   to `interrupted` and its incomplete `.tmp_*` artifact is removed so no corrupt file remains.
 * - Completed jobs verify that their final output file still exists and is non-empty.
 */
export async function rehydrateExportJobsOnStartup<
  TJob extends { status: ExportJobStatus; cancelled: boolean },
>(
  rootDir: string,
  jobsMap: Map<string, TJob>,
  createJobShell: (status: ExportJobStatus) => TJob
): Promise<{
  totalLoaded: number;
  interruptedCount: number;
}> {
  const persisted = await listPersistedExportJobs(rootDir);
  let interruptedCount = 0;

  for (const record of persisted) {
    let hydrated = cloneJobStatus(record);

    if (
      hydrated.state === 'queued' ||
      hydrated.state === 'running' ||
      hydrated.state === 'verifying'
    ) {
      await cleanupTemporaryExportArtifacts(
        hydrated.projectId,
        hydrated.jobId,
        hydrated.tempFilename,
        rootDir
      );
      hydrated = {
        ...hydrated,
        state: 'interrupted',
        updatedAt: new Date().toISOString(),
        outputUrl: undefined,
        outputSizeBytes: undefined,
        error:
          'La exportación fue interrumpida por un reinicio o cierre inesperado del servidor. El archivo temporal incompleto fue eliminado.',
        logs: [
          ...hydrated.logs,
          '[Sistema] Servidor reiniciado durante la exportación: trabajo marcado como interrumpido.',
        ].slice(-40),
      };
      await persistExportJobStatus(hydrated, rootDir);
      interruptedCount++;
    } else if (hydrated.state === 'completed' && hydrated.outputFilename) {
      // Verify the exported file still exists on disk and is non-empty
      try {
        const projectDir = resolveProjectDir(hydrated.projectId, rootDir);
        const finalPath = await resolveWithinRealpath(
          projectDir,
          'exports',
          path.basename(hydrated.outputFilename)
        );
        const stat = await fs.stat(finalPath);
        if (!stat.isFile() || stat.size <= 0) {
          hydrated = {
            ...hydrated,
            outputUrl: undefined,
            error: 'El archivo exportado ya no se encuentra íntegro en disco.',
          };
        }
      } catch {
        hydrated = {
          ...hydrated,
          outputUrl: undefined,
          error: 'El archivo exportado fue movido o eliminado del disco.',
        };
      }
    }

    jobsMap.set(hydrated.jobId, createJobShell(hydrated));
  }

  await prunePersistedExportJobs(rootDir);
  return { totalLoaded: persisted.length, interruptedCount };
}

export async function deletePersistedExportJobsForProject(
  projectId: string,
  rootDir = getProjectsRoot()
): Promise<void> {
  const jobs = await listPersistedExportJobs(rootDir, projectId);
  const jobsDir = getExportJobsDir(rootDir);
  for (const job of jobs) {
    try {
      const p = await resolveWithinRealpath(jobsDir, `${job.jobId}.json`);
      await fs.rm(p, { force: true }).catch(() => undefined);
    } catch {
      // ignore
    }
  }
}

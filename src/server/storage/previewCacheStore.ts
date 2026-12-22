import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_PREVIEW_DISK_CACHE_MB,
  PREVIEW_QUALITY_ORDER,
} from '../../core/preview/previewEngine';
import type { PreviewDiskCacheStats, PreviewQuality } from '../../core/types';
import { resolveWithin, resolveWithinRealpath, SecurityPathError } from '../security/paths';

const VALID_QUALITIES = new Set<string>(PREVIEW_QUALITY_ORDER);
const SIGNATURE_RE = /^[a-f0-9]{16,64}$/;
export const MAX_PREVIEW_FRAME_BYTES = 8 * 1024 * 1024; // 8 MB safety cap per cached frame

export type PreviewCacheMimeType = 'image/webp' | 'image/png';

export function assertValidPreviewQuality(quality: string): PreviewQuality {
  if (!VALID_QUALITIES.has(quality)) {
    throw new SecurityPathError(`Calidad de caché de previsualización inválida: ${quality}`);
  }
  return quality as PreviewQuality;
}

export function assertValidPreviewSignature(signature: string): string {
  if (typeof signature !== 'string' || !SIGNATURE_RE.test(signature)) {
    throw new SecurityPathError('Firma de fotograma de caché inválida.');
  }
  return signature;
}

function mimeToExt(mimeType: PreviewCacheMimeType): 'webp' | 'png' {
  return mimeType === 'image/png' ? 'png' : 'webp';
}

async function ensurePreviewCacheRoot(projectDir: string): Promise<string> {
  const cacheDir = resolveWithin(projectDir, 'cache');
  await fs.mkdir(cacheDir, { recursive: true });
  const realCacheDir = await resolveWithinRealpath(projectDir, 'cache');
  const previewRoot = path.join(realCacheDir, 'preview');
  await fs.mkdir(previewRoot, { recursive: true });
  return previewRoot;
}

async function ensureQualityCacheDir(
  projectDir: string,
  quality: PreviewQuality
): Promise<string> {
  const safeQ = assertValidPreviewQuality(quality);
  const previewRoot = await ensurePreviewCacheRoot(projectDir);
  const qDir = resolveWithin(previewRoot, safeQ);
  await fs.mkdir(qDir, { recursive: true });
  return qDir;
}

interface DiskCacheFileRecord {
  filePath: string;
  quality: PreviewQuality;
  sizeBytes: number;
  mtimeMs: number;
}

async function scanDiskPreviewCacheFiles(projectDir: string): Promise<DiskCacheFileRecord[]> {
  const records: DiskCacheFileRecord[] = [];
  const previewRoot = resolveWithin(projectDir, 'cache', 'preview');

  for (const q of PREVIEW_QUALITY_ORDER) {
    const qDir = path.join(previewRoot, q);
    const entries = await fs.readdir(qDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const fullPath = path.join(qDir, entry.name);
      // Clean orphan temporary files left by interrupted atomic writes
      if (entry.name.endsWith('.tmp')) {
        await fs.rm(fullPath, { force: true }).catch(() => undefined);
        continue;
      }
      if (!entry.name.endsWith('.webp') && !entry.name.endsWith('.png')) continue;
      const stat = await fs.stat(fullPath).catch(() => null);
      if (!stat || !stat.isFile()) continue;
      records.push({
        filePath: fullPath,
        quality: q,
        sizeBytes: stat.size,
        mtimeMs: stat.mtimeMs,
      });
    }
  }
  return records;
}

export async function enforceDiskPreviewCacheQuota(
  projectDir: string,
  maxBytes = DEFAULT_PREVIEW_DISK_CACHE_MB * 1024 * 1024
): Promise<{ evictedCount: number; freedBytes: number; totalBytes: number }> {
  const safeMax = Math.max(64 * 1024, Math.round(maxBytes));
  const records = await scanDiskPreviewCacheFiles(projectDir);
  let totalBytes = records.reduce((acc, r) => acc + r.sizeBytes, 0);

  if (totalBytes <= safeMax) {
    return { evictedCount: 0, freedBytes: 0, totalBytes };
  }

  // LRU eviction: oldest mtimeMs removed first
  records.sort((a, b) => a.mtimeMs - b.mtimeMs);
  let evictedCount = 0;
  let freedBytes = 0;

  for (const rec of records) {
    if (totalBytes <= safeMax) break;
    await fs.rm(rec.filePath, { force: true }).catch(() => undefined);
    totalBytes = Math.max(0, totalBytes - rec.sizeBytes);
    freedBytes += rec.sizeBytes;
    evictedCount++;
  }

  return { evictedCount, freedBytes, totalBytes };
}

export async function readDiskPreviewFrame(
  projectDir: string,
  quality: string,
  signature: string
): Promise<{ buffer: Buffer; mimeType: PreviewCacheMimeType; sizeBytes: number } | null> {
  const safeQ = assertValidPreviewQuality(quality);
  const safeSig = assertValidPreviewSignature(signature);
  const qDir = resolveWithin(projectDir, 'cache', 'preview', safeQ);

  const candidates: Array<{ ext: 'webp' | 'png'; mimeType: PreviewCacheMimeType }> = [
    { ext: 'webp', mimeType: 'image/webp' },
    { ext: 'png', mimeType: 'image/png' },
  ];

  for (const cand of candidates) {
    const filePath = resolveWithin(qDir, `${safeSig}.${cand.ext}`);
    try {
      const buffer = await fs.readFile(filePath);
      if (buffer.length === 0) continue;
      // Touch mtime for accurate LRU eviction ordering
      const now = new Date();
      await fs.utimes(filePath, now, now).catch(() => undefined);
      return {
        buffer,
        mimeType: cand.mimeType,
        sizeBytes: buffer.length,
      };
    } catch {
      // Cache miss for this format
    }
  }
  return null;
}

export async function writeDiskPreviewFrame(
  projectDir: string,
  quality: string,
  signature: string,
  buffer: Buffer,
  mimeType: PreviewCacheMimeType,
  maxDiskBytes = DEFAULT_PREVIEW_DISK_CACHE_MB * 1024 * 1024
): Promise<{ sizeBytes: number; evictedCount: number; totalBytes: number }> {
  const safeQ = assertValidPreviewQuality(quality);
  const safeSig = assertValidPreviewSignature(signature);

  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('No se puede almacenar un fotograma vacío en caché.');
  }
  if (buffer.length > MAX_PREVIEW_FRAME_BYTES) {
    throw new Error(
      `El fotograma excede el límite máximo permitido (${MAX_PREVIEW_FRAME_BYTES} bytes).`
    );
  }

  const qDir = await ensureQualityCacheDir(projectDir, safeQ);
  const ext = mimeToExt(mimeType);
  const finalPath = resolveWithin(qDir, `${safeSig}.${ext}`);
  const tempPath = `${finalPath}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;

  try {
    await fs.writeFile(tempPath, buffer);
    await fs.rename(tempPath, finalPath);
  } catch (err) {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
    throw err;
  }

  // Remove alternate format for the same signature if it exists
  const altExt = ext === 'webp' ? 'png' : 'webp';
  await fs.rm(resolveWithin(qDir, `${safeSig}.${altExt}`), { force: true }).catch(() => undefined);

  const quotaResult = await enforceDiskPreviewCacheQuota(projectDir, maxDiskBytes);
  return {
    sizeBytes: buffer.length,
    evictedCount: quotaResult.evictedCount,
    totalBytes: quotaResult.totalBytes,
  };
}

export async function getDiskPreviewCacheStats(
  projectDir: string,
  maxDiskBytes = DEFAULT_PREVIEW_DISK_CACHE_MB * 1024 * 1024
): Promise<PreviewDiskCacheStats> {
  const records = await scanDiskPreviewCacheFiles(projectDir);
  const qualities: Record<PreviewQuality, { entries: number; bytes: number }> = {
    quarter: { entries: 0, bytes: 0 },
    half: { entries: 0, bytes: 0 },
    threeQuarter: { entries: 0, bytes: 0 },
    full: { entries: 0, bytes: 0 },
  };

  let totalBytes = 0;
  for (const rec of records) {
    totalBytes += rec.sizeBytes;
    qualities[rec.quality].entries++;
    qualities[rec.quality].bytes += rec.sizeBytes;
  }

  return {
    entries: records.length,
    totalBytes,
    maxBytes: Math.max(64 * 1024, Math.round(maxDiskBytes)),
    qualities,
  };
}

export async function clearDiskPreviewCache(
  projectDir: string,
  quality?: PreviewQuality
): Promise<{ deletedEntries: number; freedBytes: number }> {
  const records = await scanDiskPreviewCacheFiles(projectDir);
  const targets = quality ? records.filter((r) => r.quality === quality) : records;
  let deletedEntries = 0;
  let freedBytes = 0;

  for (const rec of targets) {
    await fs.rm(rec.filePath, { force: true }).catch(() => undefined);
    deletedEntries++;
    freedBytes += rec.sizeBytes;
  }

  return { deletedEntries, freedBytes };
}

import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import {
  computePreviewDimensions,
  computePreviewFrameSignature,
  DEFAULT_PREVIEW_DISK_CACHE_MB,
} from '../../../core/preview/previewEngine';
import type { NarrativeProject, PreviewQuality } from '../../../core/types';
import {
  readDiskPreviewFrame,
  writeDiskPreviewFrame,
} from '../../storage/previewCacheStore';
import { buildFfmpegArgsForProject } from './exportJobs';

export interface ServerPreviewFrameResult {
  buffer: Buffer;
  mimeType: 'image/png' | 'image/webp';
  signature: string;
  width: number;
  height: number;
  frameTimeSec: number;
  fromCache: boolean;
}

/**
 * Renders an exact reference preview frame at the requested time and quality (25/50/75/100%)
 * reusing the single-source-of-truth FFmpeg video filtergraph from exportJobs.ts,
 * with full AbortSignal cancellation and disk caching.
 */
export async function renderAndCachePreviewFrame(
  project: NarrativeProject,
  projectDir: string,
  timeSec: number,
  quality: PreviewQuality,
  options?: {
    signal?: AbortSignal;
    bypassCache?: boolean;
    maxDiskBytes?: number;
  }
): Promise<ServerPreviewFrameResult> {
  const sigInfo = computePreviewFrameSignature(project, timeSec, quality, {
    comparisonMode: 'off',
    useProxies: false,
  });
  const maxDiskBytes =
    options?.maxDiskBytes ??
    (project.settings.previewDiskCacheMb ?? DEFAULT_PREVIEW_DISK_CACHE_MB) * 1024 * 1024;

  if (!options?.bypassCache) {
    const cached = await readDiskPreviewFrame(projectDir, quality, sigInfo.signature);
    if (cached) {
      return {
        buffer: cached.buffer,
        mimeType: cached.mimeType,
        signature: sigInfo.signature,
        width: sigInfo.width,
        height: sigInfo.height,
        frameTimeSec: sigInfo.frameTimeSec,
        fromCache: true,
      };
    }
  }

  if (options?.signal?.aborted) {
    const abortErr = new Error('Renderizado de fotograma de previsualización cancelado.');
    abortErr.name = 'AbortError';
    throw abortErr;
  }

  const dims = computePreviewDimensions(project.settings.width, project.settings.height, quality);
  const fps = Math.max(1, Math.min(120, Math.round(project.settings.fps || 30)));

  const built = buildFfmpegArgsForProject(
    project,
    projectDir,
    {
      container: 'mp4',
      videoCodec: 'libx264',
      audioBitrateKbps: 192,
      width: dims.width,
      height: dims.height,
      fps,
      quality: 'medium',
      filename: 'preview_ref',
    },
    'unused_output.mp4',
    { videoOnly: true }
  );

  // Extract inputArgs, filter_complex, and video map label from the exact unified export graph
  const filterIdx = built.args.indexOf('-filter_complex');
  if (filterIdx < 0 || filterIdx + 1 >= built.args.length) {
    throw new Error('No se pudo construir el grafo de vídeo FFmpeg para la previsualización.');
  }
  const inputArgs = built.args.slice(3, filterIdx); // skip ['-y', '-threads', '2']
  const filterGraph = built.args[filterIdx + 1];
  const mapIdx = built.args.indexOf('-map', filterIdx + 2);
  const videoMapLabel = mapIdx >= 0 ? built.args[mapIdx + 1] : '[vbase0]';

  // Clamp seek slightly inside timeline duration so FFmpeg always emits a frame
  const safeSeekSec = Math.max(
    0,
    Math.min(Math.max(0, built.totalDurationSec - 1 / fps), sigInfo.frameTimeSec)
  );

  const ffmpegArgs = [
    '-y',
    '-threads',
    '2',
    ...inputArgs,
    '-filter_complex',
    filterGraph,
    '-map',
    videoMapLabel,
    '-an',
    '-ss',
    safeSeekSec.toFixed(4),
    '-frames:v',
    '1',
    '-f',
    'image2pipe',
    '-vcodec',
    'png',
    'pipe:1',
  ];

  let buffer: Buffer;
  try {
    buffer = await runFfmpegBufferWithAbort(ffmpegArgs, options?.signal);
  } finally {
    for (const tmpFile of built.tempCacheFiles) {
      await fs.rm(tmpFile, { force: true }).catch(() => undefined);
    }
  }

  if (buffer.length === 0) {
    throw new Error('FFmpeg no produjo datos PNG para el fotograma solicitado.');
  }

  if (project.settings.previewDiskCacheEnabled !== false) {
    await writeDiskPreviewFrame(
      projectDir,
      quality,
      sigInfo.signature,
      buffer,
      'image/png',
      maxDiskBytes
    );
  }

  return {
    buffer,
    mimeType: 'image/png',
    signature: sigInfo.signature,
    width: dims.width,
    height: dims.height,
    frameTimeSec: sigInfo.frameTimeSec,
    fromCache: false,
  };
}

function runFfmpegBufferWithAbort(args: string[], signal?: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error('Renderizado de fotograma cancelado.');
      err.name = 'AbortError';
      reject(err);
      return;
    }

    const child = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let settled = false;

    const cleanupAbort = () => {
      signal?.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      child.kill('SIGTERM');
      setTimeout(() => {
        if (!child.killed) {
          try {
            child.kill('SIGKILL');
          } catch {
            // Already exited
          }
        }
      }, 600);
      const err = new Error('Renderizado de fotograma de previsualización cancelado.');
      err.name = 'AbortError';
      reject(err);
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (d: Buffer) => chunks.push(d));
    child.stderr.on('data', (d: Buffer) => errChunks.push(d));

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanupAbort();
      reject(err);
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanupAbort();
      if (code === 0) {
        resolve(Buffer.concat(chunks));
      } else {
        const stderrText = Buffer.concat(errChunks).toString('utf8').slice(-400);
        reject(new Error(`Error FFmpeg al renderizar fotograma (${code}): ${stderrText}`));
      }
    });
  });
}

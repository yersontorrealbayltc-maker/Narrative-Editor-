import fs from 'node:fs/promises';
import path from 'node:path';
import type { ProxyQuality, ProxyResolution } from '../../../core/types';
import { execFileAsync, probeMediaFile, type ProbedMediaInfo } from './probe';

export async function generateMediaProxy(
  sourceAbsPath: string,
  proxyAbsPath: string,
  options: {
    resolution: ProxyResolution;
    quality: ProxyQuality;
    hasAudio: boolean;
  }
): Promise<{ width: number; height: number; durationSec: number; sizeBytes: number }> {
  const heightMap: Record<ProxyResolution, number> = {
    '360p': 360,
    '540p': 540,
    '720p': 720,
  };
  const targetH = heightMap[options.resolution] ?? 540;
  const preset = options.quality === 'balanced' ? 'veryfast' : 'ultrafast';
  const crf = options.quality === 'balanced' ? '24' : '30';

  await fs.mkdir(path.dirname(proxyAbsPath), { recursive: true });
  const tempPath = `${proxyAbsPath}.${process.pid}.${Date.now()}.tmp.mp4`;

  const args = [
    '-y',
    '-threads',
    '2',
    '-i',
    sourceAbsPath,
    '-vf',
    `scale=-2:${targetH}`,
    '-c:v',
    'libx264',
    '-preset',
    preset,
    '-crf',
    crf,
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    ...(options.hasAudio ? ['-c:a', 'aac', '-b:a', '96k'] : ['-an']),
    tempPath,
  ];

  try {
    await execFileAsync('ffmpeg', args, { maxBuffer: 8 * 1024 * 1024 });
    const stat = await fs.stat(tempPath);
    if (stat.size <= 0) {
      throw new Error('El proxy generado tiene tamaño 0 bytes.');
    }
    const probed = await probeMediaFile(tempPath);
    if (!probed.hasVideo || probed.durationSec <= 0) {
      throw new Error('El proxy generado no contiene un stream de video válido.');
    }
    await fs.rename(tempPath, proxyAbsPath);
    return {
      width: probed.width ?? Math.round((targetH * 16) / 9),
      height: probed.height ?? targetH,
      durationSec: probed.durationSec,
      sizeBytes: stat.size,
    };
  } catch (err) {
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

export async function validateProxyFile(
  proxyAbsPath: string
): Promise<{ valid: boolean; info?: ProbedMediaInfo; sizeBytes?: number }> {
  try {
    const stat = await fs.stat(proxyAbsPath);
    if (!stat.isFile() || stat.size <= 0) {
      return { valid: false };
    }
    const info = await probeMediaFile(proxyAbsPath);
    if (!info.hasVideo || info.durationSec <= 0) {
      return { valid: false };
    }
    return { valid: true, info, sizeBytes: stat.size };
  } catch {
    return { valid: false };
  }
}

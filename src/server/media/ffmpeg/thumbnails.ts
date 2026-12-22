import fs from 'node:fs/promises';
import path from 'node:path';
import type { MediaKind } from '../../../core/types';
import { execFileAsync } from './probe';

export async function generateAssetThumbnail(
  filePath: string,
  outPath: string,
  kind: MediaKind,
  durationSec: number
): Promise<boolean> {
  if (kind === 'audio') return false;
  await fs.mkdir(path.dirname(outPath), { recursive: true });

  const seekSec = kind === 'video' && durationSec > 0.5 ? Math.min(1, durationSec * 0.25) : 0;
  const args =
    kind === 'video'
      ? [
          '-y',
          '-ss',
          seekSec.toFixed(2),
          '-i',
          filePath,
          '-frames:v',
          '1',
          '-vf',
          'scale=320:-2',
          '-q:v',
          '5',
          outPath,
        ]
      : [
          '-y',
          '-i',
          filePath,
          '-frames:v',
          '1',
          '-vf',
          'scale=320:-2',
          '-q:v',
          '5',
          outPath,
        ];

  try {
    await execFileAsync('ffmpeg', args);
    const stat = await fs.stat(outPath);
    return stat.size > 0;
  } catch {
    return false;
  }
}

export async function generateCalibrationClip(
  outPath: string,
  durationSec = 4
): Promise<void> {
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await execFileAsync('ffmpeg', [
    '-y',
    '-f',
    'lavfi',
    '-i',
    `testsrc2=size=1280x720:rate=30:duration=${durationSec}`,
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=440:sample_rate=48000:duration=${durationSec}`,
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-shortest',
    outPath,
  ]);
}

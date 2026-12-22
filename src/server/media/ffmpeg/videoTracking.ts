import { spawn } from 'node:child_process';
import { clamp, computeSourceSpanSec } from '../../../core/editing/evaluation';
import {
  grayBytesToLumaFrame,
  trackPlanarSequence,
  trackPointSequence,
  type LumaFrame,
} from '../../../core/tracking';
import type {
  MediaAsset,
  MotionTrack,
  MotionTrackMode,
  PlanarQuad,
  TimelineClip,
} from '../../../core/types';
import { resolveWithinRealpath } from '../../security/paths';

export interface RunServerVideoTrackingParams {
  projectDir: string;
  clip: TimelineClip;
  asset: MediaAsset;
  trackId: string;
  name: string;
  mode: MotionTrackMode;
  referenceBox: { x: number; y: number; width: number; height: number };
  referenceQuad?: PlanarQuad;
  searchRadiusNorm?: number;
  sampleFps?: number;
  analysisWidth?: number;
  maxFrames?: number;
  signal?: AbortSignal;
}

/**
 * Extracts bounded grayscale luma frames from a real project video clip via FFmpeg
 * (`shell: false`, realpath-confined input, capped resolution & frame count) and executes
 * verifiable 2D Point or Planar RANSAC tracking.
 */
export async function runServerVideoTracking(
  params: RunServerVideoTrackingParams
): Promise<{ track: MotionTrack; analyzedFrames: number; analysisSize: { width: number; height: number } }> {
  const {
    projectDir,
    clip,
    asset,
    trackId,
    name,
    mode,
    referenceBox,
    referenceQuad,
    searchRadiusNorm = 0.12,
    signal,
  } = params;

  const absMediaPath = await resolveWithinRealpath(projectDir, asset.relativePath);
  const srcW = Math.max(16, asset.width ?? 640);
  const srcH = Math.max(16, asset.height ?? 360);
  const aspect = srcW / srcH;

  // Cap analysis resolution for low-RAM desktop safety (max 320px wide, even dims)
  const targetW = Math.max(64, Math.min(320, Math.round((params.analysisWidth ?? 240) / 2) * 2));
  const targetH = Math.max(36, Math.min(240, Math.round(targetW / aspect / 2) * 2));

  const clipDurationSec = Math.max(0.1, clip.durationSec);
  const maxFrames = Math.max(4, Math.min(180, Math.round(params.maxFrames ?? 120)));
  const requestedFps = clamp(params.sampleFps ?? 12, 2, 30);
  const effectiveFps = Math.min(requestedFps, Math.max(2, (maxFrames - 1) / clipDurationSec));
  const srcSpanSec = computeSourceSpanSec(clip);

  const args: string[] = ['-hide_banner', '-loglevel', 'error'];
  if (clip.kind === 'image') {
    args.push('-loop', '1', '-t', clipDurationSec.toFixed(3), '-i', absMediaPath);
  } else {
    args.push(
      '-ss',
      clip.sourceInSec.toFixed(3),
      '-t',
      srcSpanSec.toFixed(3),
      '-i',
      absMediaPath
    );
  }

  const speed = clamp(clip.speed, 0.25, 4);
  const vfParts: string[] = [];
  if (clip.kind === 'video' && Math.abs(speed - 1) > 0.01) {
    vfParts.push(`setpts=(PTS-STARTPTS)/${speed.toFixed(4)}`);
  }
  vfParts.push(`fps=${effectiveFps.toFixed(3)}`);
  vfParts.push(`scale=${targetW}:${targetH}:flags=bilinear`);
  vfParts.push('format=gray');

  args.push(
    '-vf',
    vfParts.join(','),
    '-frames:v',
    String(maxFrames),
    '-f',
    'rawvideo',
    '-pix_fmt',
    'gray',
    'pipe:1'
  );

  const rawGrayBuffer = await new Promise<Buffer>((resolve, reject) => {
    const child = spawn('ffmpeg', args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    let stderrText = '';
    const maxBytes = targetW * targetH * (maxFrames + 2);
    let totalBytes = 0;

    const onAbort = () => {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      const err = new Error('Tracking cancelado por el usuario.');
      err.name = 'AbortError';
      reject(err);
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    child.stdout.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes <= maxBytes) {
        chunks.push(chunk);
      }
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrText.length < 4000) stderrText += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) return;
      if (code !== 0) {
        reject(new Error(`FFmpeg falló al extraer fotogramas para tracking: ${stderrText.trim() || `código ${code}`}`));
        return;
      }
      resolve(Buffer.concat(chunks));
    });
  });

  const frameSize = targetW * targetH;
  const frameCount = Math.floor(rawGrayBuffer.length / frameSize);
  if (frameCount < 2) {
    throw new Error('El clip seleccionado no contiene suficientes fotogramas para ejecutar tracking 2D.');
  }

  const frames: LumaFrame[] = [];
  for (let i = 0; i < frameCount; i++) {
    const start = i * frameSize;
    const slice = new Uint8Array(
      rawGrayBuffer.buffer,
      rawGrayBuffer.byteOffset + start,
      frameSize
    );
    const timeSec = Math.round((clip.startSec + i / effectiveFps) * 1000) / 1000;
    frames.push(grayBytesToLumaFrame(slice, targetW, targetH, timeSec));
  }

  const runOpts = {
    trackId,
    name,
    sourceClipId: clip.id,
    mode,
    referenceBox,
    referenceQuad,
    searchRadiusNorm,
  };

  const track =
    mode === 'planar'
      ? trackPlanarSequence(frames, runOpts)
      : trackPointSequence(frames, runOpts);

  return {
    track,
    analyzedFrames: frames.length,
    analysisSize: { width: targetW, height: targetH },
  };
}

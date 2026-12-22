import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import { getProjectTotalDuration } from '../../../core/editing/commands';
import {
  computeSourceSpanSec,
  evaluateClipParityState,
  getClipsInRenderOrder,
  getTracksInRenderOrder,
  isAudioBusAudible,
} from '../../../core/editing/evaluation';
import type {
  ExportJobStatus,
  ExportSettings,
  MediaAsset,
  NarrativeProject,
  TimelineClip,
} from '../../../core/types';
import { sanitizeFilename } from '../../../core/validation';
import { getProjectsRoot, resolveWithinRealpathSync } from '../../security/paths';
import { persistExportJobStatus } from '../../storage/exportJobStore';
import {
  appendClipAudioBranch,
  appendMasterAudioMix,
  createAudioMixCollector,
} from './audioFilters';
import { probeMediaFile } from './probe';
import {
  appendAdjustmentClipVideoSteps,
  appendMediaClipVideoSteps,
  appendShapeClipVideoSteps,
  appendTextClipVideoSteps,
  buildNodeGraphFilterSteps,
  type FfmpegBuilderState,
} from './videoFilters';

export interface ActiveExportJob {
  status: ExportJobStatus;
  process?: ChildProcess;
  cancelled: boolean;
  killTimer?: NodeJS.Timeout;
  projectsRoot?: string;
  completionPromise?: Promise<ExportJobStatus>;
}

export function buildFfmpegArgsForProject(
  project: NarrativeProject,
  projectDir: string,
  settings: ExportSettings,
  tempOutputPath: string,
  options?: { videoOnly?: boolean }
): { args: string[]; totalDurationSec: number; tempCacheFiles: string[] } {
  const videoOnly = Boolean(options?.videoOnly);
  const totalDurationSec = Math.max(0.5, getProjectTotalDuration(project));
  const targetW = Math.round(settings.width / 2) * 2;
  const targetH = Math.round(settings.height / 2) * 2;
  const targetFps = Math.max(1, Math.min(120, Math.round(settings.fps)));

  const assetMap = new Map<string, MediaAsset>(project.media.map((m) => [m.id, m]));
  const trackMap = new Map(project.tracks.map((t) => [t.id, t]));
  const audioBuses = Array.isArray(project.audioBuses) ? project.audioBuses : [];
  const audioBusMap = new Map(audioBuses.map((b) => [b.id, b]));
  const orderedTracks = getTracksInRenderOrder(project.tracks);
  const orderedPairs = getClipsInRenderOrder(project);

  const state: FfmpegBuilderState = {
    inputArgs: [],
    filterSteps: [],
    inputIndex: 0,
    stepSeq: 0,
    videoStepIndex: 0,
    projectDir,
    assetMap,
    targetW,
    targetH,
    targetFps,
    totalDurationSec,
    motionTracks: project.motionTracks,
    scene3d: project.scene3d,
    tempCacheFiles: [],
  };

  // Base background canvas
  const bg = /^#[0-9a-fA-F]{6}$/.test(project.settings.backgroundColor)
    ? project.settings.backgroundColor
    : '#000000';
  state.filterSteps.push(
    `color=c=${bg}:s=${targetW}x${targetH}:r=${targetFps}:d=${totalDurationSec.toFixed(3)},format=yuv420p[vbase0]`
  );

  let currentVideoLabel = 'vbase0';
  const audioCollector = createAudioMixCollector();

  // Collect selective adjustment clips targeting specific lower tracks ('selected' | 'exclude')
  const selectiveAdjustments: Array<{ clip: TimelineClip; trackOrder: number }> = [];
  for (const { clip, track } of orderedPairs) {
    if (
      clip.kind === 'adjustment' &&
      !track.hidden &&
      clip.adjustment?.enabled !== false &&
      clip.adjustment?.influenceMode &&
      clip.adjustment.influenceMode !== 'all_below'
    ) {
      selectiveAdjustments.push({ clip, trackOrder: track.order });
    }
  }

  for (const { clip, track } of orderedPairs) {
    const parity = evaluateClipParityState(clip, track, orderedTracks);

    if (clip.kind === 'adjustment') {
      currentVideoLabel = appendAdjustmentClipVideoSteps(state, currentVideoLabel, clip, parity);
      continue;
    }

    if (clip.kind === 'text') {
      currentVideoLabel = appendTextClipVideoSteps(
        state,
        currentVideoLabel,
        clip,
        parity,
        project.settings.height
      );
      continue;
    }

    if (clip.kind === 'shape') {
      currentVideoLabel = appendShapeClipVideoSteps(state, currentVideoLabel, clip, parity);
      continue;
    }

    if (!clip.mediaId) continue;
    const asset = assetMap.get(clip.mediaId);
    if (!asset) continue;

    // Final export ALWAYS reads the original high-quality asset (never proxyRelativePath)
    const mediaAbsPath = resolveWithinRealpathSync(projectDir, asset.relativePath);
    const srcSpanSec = computeSourceSpanSec(clip);

    const needsVisual =
      (clip.kind === 'video' || clip.kind === 'image') &&
      asset.hasVideo &&
      parity.isVisuallyVisible;
    const trackBus = track.busId ? audioBusMap.get(track.busId) : undefined;
    const isBusAudible = trackBus ? isAudioBusAudible(trackBus, audioBuses) : true;
    const needsAudio =
      !videoOnly &&
      (clip.kind === 'video' || clip.kind === 'audio') &&
      asset.hasAudio &&
      parity.isAudible &&
      isBusAudible;

    if (!needsVisual && !needsAudio) {
      continue;
    }

    if (needsVisual) {
      currentVideoLabel = appendMediaClipVideoSteps(state, currentVideoLabel, {
        clip,
        track,
        asset,
        mediaAbsPath,
        srcSpanSec,
        parity,
        selectiveAdjustments,
        trackMap,
        orderedTracks,
      });
    }

    if (needsAudio) {
      appendClipAudioBranch(state, audioCollector, {
        clip,
        track,
        mediaAbsPath,
        srcSpanSec,
        speed: parity.speed,
        effectiveVolume: parity.effectiveVolume,
        effectivePan: parity.effectivePan,
      });
    }
  }

  // Apply unified project-level node compositor graph when enabled
  if (project.nodeGraph?.enabled) {
    currentVideoLabel = buildNodeGraphFilterSteps(state, project.nodeGraph, currentVideoLabel);
  }

  const usesRec709MographPipeline =
    project.clips.some(
      (c) =>
        c.kind === 'shape' ||
        c.effects.some((e) => e.enabled && e.type === 'particles')
    ) ||
    Boolean(
      project.nodeGraph?.enabled &&
        project.nodeGraph.nodes.some(
          (n) => n.enabled !== false && (n.kind === 'scene_3d' || n.kind === 'particles')
        )
    );

  // Explicit Rec.709 (BT.709) conversion for RGB/Rec.709 Motion Graphics, Particles & Scene3D pipelines
  if (usesRec709MographPipeline) {
    const finalBt709Label = 'vout_bt709';
    state.filterSteps.push(
      `[${currentVideoLabel}]scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuv420p[${finalBt709Label}]`
    );
    currentVideoLabel = finalBt709Label;
  }

  if (!videoOnly) {
    appendMasterAudioMix(state, audioCollector, project.settings, project.audioBuses);
  }

  const crfMap: Record<ExportSettings['quality'], { x264: string; vp9: string; preset: string }> = {
    high: { x264: '18', vp9: '24', preset: 'medium' },
    medium: { x264: '23', vp9: '31', preset: 'veryfast' },
    fast: { x264: '28', vp9: '36', preset: 'ultrafast' },
  };
  const q = crfMap[settings.quality];

  const codecArgs =
    settings.container === 'webm' || settings.videoCodec === 'libvpx-vp9'
      ? [
          '-c:v',
          'libvpx-vp9',
          '-crf',
          q.vp9,
          '-b:v',
          '0',
          '-deadline',
          'realtime',
          '-cpu-used',
          '4',
          '-c:a',
          'libopus',
          '-b:a',
          `${settings.audioBitrateKbps}k`,
        ]
      : [
          '-c:v',
          'libx264',
          '-preset',
          q.preset,
          '-crf',
          q.x264,
          '-pix_fmt',
          'yuv420p',
          '-movflags',
          '+faststart',
          '-c:a',
          'aac',
          '-b:a',
          `${settings.audioBitrateKbps}k`,
        ];

  const args = [
    '-y',
    '-threads',
    '2',
    ...state.inputArgs,
    '-filter_complex',
    state.filterSteps.join(';'),
    '-map',
    `[${currentVideoLabel}]`,
    '-map',
    '[aout]',
    '-r',
    String(targetFps),
    '-vsync',
    'cfr',
    ...(usesRec709MographPipeline
      ? ['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709']
      : []),
    '-t',
    totalDurationSec.toFixed(3),
    ...codecArgs,
    '-progress',
    'pipe:1',
    '-nostats',
    tempOutputPath,
  ];

  return { args, totalDurationSec, tempCacheFiles: state.tempCacheFiles ?? [] };
}

export function cancelActiveExportJob(job: ActiveExportJob): void {
  if (job.status.state !== 'running' || !job.process) return;
  job.cancelled = true;
  job.status.updatedAt = new Date().toISOString();
  job.process.kill('SIGTERM');
  if (!job.killTimer) {
    job.killTimer = setTimeout(() => {
      if (job.process && !job.process.killed) {
        try {
          job.process.kill('SIGKILL');
        } catch {
          // Process already exited
        }
      }
    }, 1500);
  }
}

function pruneExportJobsMap(jobsMap: Map<string, ActiveExportJob>, maxFinished = 40): void {
  const finishedIds: string[] = [];
  for (const [id, entry] of jobsMap.entries()) {
    const st = entry.status.state;
    if (st === 'completed' || st === 'failed' || st === 'cancelled' || st === 'interrupted') {
      finishedIds.push(id);
    }
  }
  const excess = finishedIds.length - maxFinished;
  if (excess > 0) {
    for (let i = 0; i < excess; i++) {
      jobsMap.delete(finishedIds[i]);
    }
  }
}

export function startExportJob(
  project: NarrativeProject,
  projectDir: string,
  settings: ExportSettings,
  jobId: string,
  jobsMap: Map<string, ActiveExportJob>,
  options?: { projectsRoot?: string }
): ActiveExportJob {
  pruneExportJobsMap(jobsMap);

  const projectsRoot = options?.projectsRoot ?? getProjectsRoot();
  const safeExt = settings.container === 'mov' ? 'mov' : settings.container === 'webm' ? 'webm' : 'mp4';
  const baseName = sanitizeFilename(settings.filename).replace(/\.[^.]+$/, '') || 'export';
  const finalFilename = `${baseName}.${safeExt}`;
  const tempFilename = `.tmp_${jobId}.${safeExt}`;
  const tempPath = resolveWithinRealpathSync(projectDir, 'exports', tempFilename);
  const finalPath = resolveWithinRealpathSync(projectDir, 'exports', finalFilename);

  const startedAtMs = Date.now();
  const startedAtIso = new Date(startedAtMs).toISOString();
  let resolveCompletion: ((status: ExportJobStatus) => void) | null = null;
  const completionPromise = new Promise<ExportJobStatus>((resolve) => {
    resolveCompletion = resolve;
  });

  const job: ActiveExportJob = {
    cancelled: false,
    projectsRoot,
    completionPromise,
    status: {
      jobId,
      projectId: project.id,
      state: 'running',
      progress: 0,
      elapsedMs: 0,
      startedAt: startedAtIso,
      updatedAt: startedAtIso,
      tempFilename,
      outputFilename: finalFilename,
      logs: [],
    },
  };
  const { args, totalDurationSec, tempCacheFiles } = buildFfmpegArgsForProject(
    project,
    projectDir,
    settings,
    tempPath
  );

  jobsMap.set(jobId, job);

  let settled = false;
  let lastPersistedProgress = -1;
  let lastPersistedAt = 0;

  const persistNow = () => {
    job.status.updatedAt = new Date().toISOString();
    return persistExportJobStatus(job.status, projectsRoot).catch(() => undefined);
  };

  const cleanupTempCacheFiles = async () => {
    for (const filePath of tempCacheFiles) {
      await fs.rm(filePath, { force: true }).catch(() => undefined);
    }
  };

  const finalizeJob = async () => {
    if (settled) return;
    settled = true;
    await cleanupTempCacheFiles();
    await persistNow();
    resolveCompletion?.({ ...job.status, logs: [...job.status.logs] });
  };

  void persistNow();

  const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  job.process = proc;

  proc.stdout.on('data', (chunk: Buffer) => {
    const lines = chunk.toString('utf8').split('\n');
    for (const line of lines) {
      if (line.startsWith('out_time_us=')) {
        const us = Number(line.slice('out_time_us='.length));
        if (Number.isFinite(us) && us >= 0) {
          const sec = us / 1_000_000;
          const pct = Math.min(95, Math.max(0, Math.round((sec / totalDurationSec) * 95)));
          job.status.progress = pct;
          const now = Date.now();
          job.status.elapsedMs = now - startedAtMs;
          if (pct - lastPersistedProgress >= 5 || now - lastPersistedAt >= 500) {
            lastPersistedProgress = pct;
            lastPersistedAt = now;
            void persistNow();
          }
        }
      }
    }
  });

  proc.stderr.on('data', (chunk: Buffer) => {
    const text = chunk.toString('utf8').trim();
    if (!text) return;
    const lines = text.split('\n').slice(-4);
    job.status.logs = [...job.status.logs, ...lines].slice(-40);
  });

  proc.on('error', async (err) => {
    if (job.killTimer) clearTimeout(job.killTimer);
    job.status.state = 'failed';
    job.status.error = `No se pudo iniciar FFmpeg: ${err.message}`;
    job.status.outputUrl = undefined;
    job.status.outputSizeBytes = undefined;
    job.status.elapsedMs = Date.now() - startedAtMs;
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
    await finalizeJob();
  });

  proc.on('close', async (code, signal) => {
    if (job.killTimer) clearTimeout(job.killTimer);
    job.status.elapsedMs = Date.now() - startedAtMs;

    if (job.cancelled) {
      job.status.state = 'cancelled';
      job.status.outputUrl = undefined;
      job.status.outputSizeBytes = undefined;
      await fs.rm(tempPath, { force: true }).catch(() => undefined);
      await finalizeJob();
      return;
    }

    if (code !== 0) {
      job.status.state = 'failed';
      job.status.error = signal
        ? `FFmpeg fue interrumpido por señal ${signal}. El archivo temporal incompleto fue eliminado.`
        : `FFmpeg finalizó con código de error ${code ?? 'desconocido'}.`;
      job.status.outputUrl = undefined;
      job.status.outputSizeBytes = undefined;
      await fs.rm(tempPath, { force: true }).catch(() => undefined);
      await finalizeJob();
      return;
    }

    job.status.state = 'verifying';
    job.status.progress = 97;
    await persistNow();

    try {
      const stat = await fs.stat(tempPath);
      if (!stat.isFile() || stat.size <= 0) {
        throw new Error('El archivo exportado tiene tamaño 0 bytes.');
      }
      const verified = await probeMediaFile(tempPath);
      if (!verified.hasVideo || !Number.isFinite(verified.durationSec) || verified.durationSec <= 0) {
        throw new Error('El archivo exportado está corrupto o no contiene pista de video válida.');
      }

      await fs.rename(tempPath, finalPath);
      job.status.state = 'completed';
      job.status.progress = 100;
      job.status.outputSizeBytes = stat.size;
      job.status.outputUrl = `/api/projects/${encodeURIComponent(project.id)}/files/exports/${encodeURIComponent(finalFilename)}`;
      job.status.verifiedStreamSummary = `${verified.width ?? settings.width}×${verified.height ?? settings.height} · ${verified.fps ?? settings.fps} fps · ${verified.videoCodec ?? settings.videoCodec}${verified.audioCodec ? ` + ${verified.audioCodec}` : ''} · ${verified.durationSec.toFixed(2)}s`;
      await finalizeJob();
    } catch (err) {
      job.status.state = 'failed';
      job.status.outputUrl = undefined;
      job.status.outputSizeBytes = undefined;
      job.status.error =
        err instanceof Error
          ? `Validación post-exportación fallida: ${err.message}`
          : 'No se pudo validar el archivo exportado.';
      await fs.rm(tempPath, { force: true }).catch(() => undefined);
      await finalizeJob();
    }
  });

  return job;
}

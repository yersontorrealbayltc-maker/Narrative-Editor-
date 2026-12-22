import express from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import multer from 'multer';
import { parseCubeLut, serializeCubeLut } from './src/core/color/cubeLut';
import {
  createEmptyProject,
  upsertMotionTrackInProject,
} from './src/core/editing/commands';
import type {
  AspectRatioPreset,
  ExportSettings,
  Lut3DConfig,
  MediaAsset,
  MotionTrackMode,
  NarrativeProject,
  PlanarQuad,
  PreviewQuality,
  ProxyQuality,
  ProxyResolution,
} from './src/core/types';
import { DEFAULT_PREVIEW_DISK_CACHE_MB } from './src/core/preview/previewEngine';
import {
  ALL_ALLOWED_EXTENSIONS,
  classifyExtension,
  sanitizeFilename,
} from './src/core/validation';
import {
  analyzeAudioLoudnessWithFfmpeg,
  assertFfmpegEnvironment,
  cancelActiveExportJob,
  checkFfmpegEnvironment,
  detectAudioPeakMarkers,
  detectAudioSilences,
  extractAudioWaveformPeaks,
  generateAssetThumbnail,
  generateCalibrationClip,
  generateMediaProxy,
  probeMediaFile,
  renderAndCachePreviewFrame,
  startExportJob,
  type ActiveExportJob,
} from './src/server/media/ffmpegEngine';
import { runServerVideoTracking } from './src/server/media/ffmpeg/videoTracking';
import {
  getProjectsRoot,
  resolveProjectDir,
  resolveWithin,
  resolveWithinRealpath,
  SecurityPathError,
} from './src/server/security/paths';
import {
  assertValidExportJobId,
  listPersistedExportJobs,
  loadPersistedExportJob,
  rehydrateExportJobsOnStartup,
} from './src/server/storage/exportJobStore';
import {
  createProjectSnapshot,
  createStoredProject,
  deleteStoredProject,
  duplicateStoredProject,
  inspectProjectRecovery,
  listStoredProjects,
  loadStoredProject,
  restoreProjectSnapshot,
  saveAutoRecoverySnapshot,
  saveStoredProject,
  syncMediaToRecoveryIfPresent,
} from './src/server/storage/projectStorage';
import {
  assertValidPreviewQuality,
  clearDiskPreviewCache,
  getDiskPreviewCacheStats,
  MAX_PREVIEW_FRAME_BYTES,
  readDiskPreviewFrame,
  writeDiskPreviewFrame,
  type PreviewCacheMimeType,
} from './src/server/storage/previewCacheStore';

const PORT = 3000;

type RequestWithPendingUpload = express.Request & { _pendingUploadPath?: string };

function createMediaUploadMiddleware(projectsRoot: string) {
  const storage = multer.diskStorage({
    destination: async (req, _file, cb) => {
      try {
        const projectDir = resolveProjectDir(String(req.params.id), projectsRoot);
        await resolveWithinRealpath(projectsRoot, String(req.params.id));
        const mediaDir = await resolveWithinRealpath(projectDir, 'media');
        await fs.mkdir(mediaDir, { recursive: true });
        cb(null, mediaDir);
      } catch (err) {
        cb(err as Error, '');
      }
    },
    filename: (req, file, cb) => {
      const safe = sanitizeFilename(file.originalname);
      const ext = path.extname(safe);
      const base = path.basename(safe, ext);
      const targetName = `${base}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}${ext}`;
      try {
        const projectDir = resolveProjectDir(String(req.params.id), projectsRoot);
        (req as RequestWithPendingUpload)._pendingUploadPath = resolveWithin(
          projectDir,
          'media',
          targetName
        );
      } catch {
        // Handled by destination/route
      }
      cb(null, targetName);
    },
  });

  return multer({
    storage,
    limits: {
      fileSize: 512 * 1024 * 1024, // 512 MB cap per uploaded asset
    },
    fileFilter: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      if (!ALL_ALLOWED_EXTENSIONS.has(ext)) {
        cb(new Error(`Extensión de archivo no soportada: ${ext || 'desconocida'}`));
        return;
      }
      cb(null, true);
    },
  });
}

const uploadLut = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024, // 5 MB cap for Adobe .cube 3D LUTs
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ext !== '.cube') {
      cb(new Error('Solo se admiten archivos LUT en formato .cube.'));
      return;
    }
    cb(null, true);
  },
});

function handleRouteError(res: express.Response, err: unknown) {
  if (err instanceof SecurityPathError) {
    return res.status(400).json({ error: err.message });
  }
  const message = err instanceof Error ? err.message : 'Error interno del servidor';
  return res.status(400).json({ error: message });
}

export async function createApp(options?: {
  verifyFfmpeg?: () => Promise<unknown>;
  projectsRoot?: string;
}) {
  await (options?.verifyFfmpeg ? options.verifyFfmpeg() : assertFfmpegEnvironment());

  const app = express();
  app.use(express.json({ limit: '10mb' }));

  const projectsRoot = options?.projectsRoot
    ? path.resolve(options.projectsRoot)
    : getProjectsRoot();
  await fs.mkdir(projectsRoot, { recursive: true });

  const upload = createMediaUploadMiddleware(projectsRoot);
  const appExportJobs = new Map<string, ActiveExportJob>();
  await rehydrateExportJobsOnStartup(projectsRoot, appExportJobs, (status) => ({
    status,
    cancelled: status.state === 'cancelled',
  }));

  app.get('/api/health', async (_req, res) => {
    const env = await checkFfmpegEnvironment();
    const mem = process.memoryUsage();
    res.json({
      ok: true,
      ...env,
      rssMb: Math.round(mem.rss / (1024 * 1024)),
      projectsRoot,
    });
  });

  app.get('/api/projects', async (_req, res) => {
    try {
      const projects = await listStoredProjects(projectsRoot);
      res.json({ projects });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/projects', async (req, res) => {
    try {
      const { name, description, aspectRatio, fps, width, height } = req.body as {
        name?: string;
        description?: string;
        aspectRatio?: AspectRatioPreset;
        fps?: number;
        width?: number;
        height?: number;
      };
      const project = createEmptyProject({
        name: name?.trim() || 'Nuevo proyecto',
        description,
        aspectRatio,
        fps,
        width,
        height,
      });
      const saved = await createStoredProject(project, projectsRoot);
      res.status(201).json({ project: saved });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get('/api/projects/:id', async (req, res) => {
    try {
      const useRecovery = req.query.recovery === 'true';
      const snapshotId =
        typeof req.query.snapshotId === 'string' && req.query.snapshotId.trim()
          ? req.query.snapshotId.trim()
          : undefined;
      const project = await loadStoredProject(req.params.id, {
        useRecovery,
        snapshotId,
        rootDir: projectsRoot,
        verifyProxies: true,
      });
      res.json({ project });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.put('/api/projects/:id', async (req, res) => {
    try {
      const payload = req.body as NarrativeProject;
      if (payload.id !== req.params.id) {
        return res.status(400).json({ error: 'El id del proyecto no coincide con la ruta.' });
      }
      const saved = await saveStoredProject(payload, projectsRoot);
      res.json({ project: saved });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/projects/:id/autosave', async (req, res) => {
    try {
      const payload = req.body as NarrativeProject;
      if (payload.id !== req.params.id) {
        return res.status(400).json({ error: 'El id del proyecto no coincide con la ruta.' });
      }
      const result = await saveAutoRecoverySnapshot(payload, projectsRoot);
      res.json(result);
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get('/api/projects/:id/snapshots', async (req, res) => {
    try {
      const recovery = await inspectProjectRecovery(req.params.id, projectsRoot);
      res.json({ snapshots: recovery.snapshots, recovery });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/projects/:id/snapshots', async (req, res) => {
    try {
      const project = await loadStoredProject(req.params.id, { rootDir: projectsRoot });
      const { label } = (req.body ?? {}) as { label?: string };
      const snapshot = await createProjectSnapshot(project, projectsRoot, {
        reason: 'manual',
        label: typeof label === 'string' ? label : undefined,
      });
      res.status(201).json({ snapshot });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/projects/:id/snapshots/:snapshotId/restore', async (req, res) => {
    try {
      const restored = await restoreProjectSnapshot(
        req.params.id,
        req.params.snapshotId,
        projectsRoot
      );
      res.json(restored);
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/projects/:id/duplicate', async (req, res) => {
    try {
      const { name } = req.body as { name?: string };
      const newId = `proj_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
      const duplicated = await duplicateStoredProject(
        req.params.id,
        newId,
        name ?? 'Proyecto duplicado',
        projectsRoot
      );
      res.status(201).json({ project: duplicated });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.delete('/api/projects/:id', async (req, res) => {
    try {
      await deleteStoredProject(req.params.id, projectsRoot);
      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/projects/:id/media', async (req, res) => {
    let projectDir: string;
    try {
      projectDir = resolveProjectDir(req.params.id, projectsRoot);
      await resolveWithinRealpath(projectsRoot, req.params.id);
      await loadStoredProject(req.params.id, { rootDir: projectsRoot });
      await resolveWithinRealpath(projectDir, 'media');
    } catch (err) {
      return handleRouteError(res, err);
    }

    let requestAborted = false;
    const cleanupPendingUpload = () => {
      const pendingPath = (req as RequestWithPendingUpload)._pendingUploadPath;
      if (pendingPath) {
        void fs.rm(pendingPath, { force: true }).catch(() => undefined);
      }
    };
    const onAborted = () => {
      requestAborted = true;
      cleanupPendingUpload();
    };
    const onClose = () => {
      if (!res.writableEnded) {
        requestAborted = true;
        cleanupPendingUpload();
      }
    };
    req.on('aborted', onAborted);
    res.on('close', onClose);

    upload.single('file')(req, res, async (uploadErr) => {
      req.off('aborted', onAborted);
      res.off('close', onClose);

      if (requestAborted) {
        if (req.file?.path) {
          await fs.rm(req.file.path, { force: true }).catch(() => undefined);
        }
        return;
      }

      if (uploadErr) {
        cleanupPendingUpload();
        return handleRouteError(res, uploadErr);
      }
      if (!req.file) {
        return res.status(400).json({ error: 'No se recibió ningún archivo multimedia.' });
      }

      const uploadedPath = req.file.path;
      try {
        const realUploadedPath = await resolveWithinRealpath(
          projectDir,
          'media',
          path.basename(uploadedPath)
        );
        const project = await loadStoredProject(req.params.id, { rootDir: projectsRoot });
        const ext = path.extname(req.file.originalname).toLowerCase();
        const kind = classifyExtension(ext);
        if (!kind) {
          await fs.rm(realUploadedPath, { force: true });
          return res.status(400).json({ error: `Formato no soportado: ${ext}` });
        }

        const probed = await probeMediaFile(realUploadedPath);
        if (kind === 'video' && !probed.hasVideo) {
          await fs.rm(realUploadedPath, { force: true });
          return res.status(400).json({ error: 'El archivo no contiene una pista de video válida.' });
        }
        if (kind === 'audio' && !probed.hasAudio) {
          await fs.rm(realUploadedPath, { force: true });
          return res.status(400).json({ error: 'El archivo no contiene una pista de audio válida.' });
        }

        const mediaId = `med_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
        const thumbFilename = `${mediaId}.jpg`;
        const thumbAbsPath = await resolveWithinRealpath(projectDir, 'thumbnails', thumbFilename);
        const hasThumb = await generateAssetThumbnail(
          realUploadedPath,
          thumbAbsPath,
          kind,
          probed.durationSec
        );

        const asset: MediaAsset = {
          id: mediaId,
          name: req.file.originalname,
          originalName: req.file.originalname,
          kind,
          relativePath: `media/${path.basename(realUploadedPath)}`,
          thumbnailRelativePath: hasThumb ? `thumbnails/${thumbFilename}` : undefined,
          sizeBytes: req.file.size,
          mimeType: req.file.mimetype || 'application/octet-stream',
          durationSec: kind === 'image' ? 5 : probed.durationSec,
          width: probed.width,
          height: probed.height,
          fps: probed.fps,
          videoCodec: probed.videoCodec,
          audioCodec: probed.audioCodec,
          sampleRate: probed.sampleRate,
          channels: probed.channels,
          hasVideo: probed.hasVideo,
          hasAudio: probed.hasAudio,
          createdAt: new Date().toISOString(),
        };

        const updated: NarrativeProject = {
          ...project,
          media: [...project.media, asset],
        };
        await saveStoredProject(updated, projectsRoot, { clearRecovery: false });
        await syncMediaToRecoveryIfPresent(req.params.id, updated.media, undefined, projectsRoot);
        res.status(201).json({ asset, project: updated });
      } catch (err) {
        await fs.rm(uploadedPath, { force: true }).catch(() => undefined);
        handleRouteError(res, err);
      }
    });
  });

  app.post('/api/projects/:id/media/calibration', async (req, res) => {
    try {
      const projectDir = resolveProjectDir(req.params.id, projectsRoot);
      const project = await loadStoredProject(req.params.id, { rootDir: projectsRoot });

      const mediaId = `med_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
      const filename = `calibration_${Date.now()}.mp4`;
      const absPath = await resolveWithinRealpath(projectDir, 'media', filename);

      await generateCalibrationClip(absPath, 4);
      const stat = await fs.stat(absPath);
      const probed = await probeMediaFile(absPath);

      const thumbFilename = `${mediaId}.jpg`;
      const thumbAbsPath = await resolveWithinRealpath(projectDir, 'thumbnails', thumbFilename);
      const hasThumb = await generateAssetThumbnail(absPath, thumbAbsPath, 'video', probed.durationSec);

      const asset: MediaAsset = {
        id: mediaId,
        name: 'Clip de calibración (720p 30fps).mp4',
        originalName: filename,
        kind: 'video',
        relativePath: `media/${filename}`,
        thumbnailRelativePath: hasThumb ? `thumbnails/${thumbFilename}` : undefined,
        sizeBytes: stat.size,
        mimeType: 'video/mp4',
        durationSec: probed.durationSec,
        width: probed.width,
        height: probed.height,
        fps: probed.fps,
        videoCodec: probed.videoCodec,
        audioCodec: probed.audioCodec,
        sampleRate: probed.sampleRate,
        channels: probed.channels,
        hasVideo: probed.hasVideo,
        hasAudio: probed.hasAudio,
        createdAt: new Date().toISOString(),
      };

      const updated: NarrativeProject = {
        ...project,
        media: [...project.media, asset],
      };
      await saveStoredProject(updated, projectsRoot, { clearRecovery: false });
      await syncMediaToRecoveryIfPresent(req.params.id, updated.media, undefined, projectsRoot);
      res.status(201).json({ asset, project: updated });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.delete('/api/projects/:id/media/:mediaId', async (req, res) => {
    try {
      const projectDir = resolveProjectDir(req.params.id, projectsRoot);
      const project = await loadStoredProject(req.params.id, { rootDir: projectsRoot });
      const asset = project.media.find((m) => m.id === req.params.mediaId);
      if (!asset) {
        return res.status(404).json({ error: 'Recurso multimedia no encontrado.' });
      }

      const inUse = project.clips.some((c) => c.mediaId === asset.id);
      if (inUse) {
        return res.status(409).json({
          error: 'No se puede eliminar este archivo porque está en uso en la línea de tiempo.',
        });
      }

      await fs
        .rm(await resolveWithinRealpath(projectDir, asset.relativePath), { force: true })
        .catch(() => undefined);
      if (asset.thumbnailRelativePath) {
        await fs
          .rm(await resolveWithinRealpath(projectDir, asset.thumbnailRelativePath), { force: true })
          .catch(() => undefined);
      }
      if (asset.proxyRelativePath) {
        await fs
          .rm(await resolveWithinRealpath(projectDir, asset.proxyRelativePath), { force: true })
          .catch(() => undefined);
      }
      await fs
        .rm(await resolveWithinRealpath(projectDir, 'thumbnails', `${asset.id}_wave.json`), {
          force: true,
        })
        .catch(() => undefined);

      let nextScene3d = project.scene3d;
      if (nextScene3d?.sourceImageMediaId === asset.id) {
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

      const updated: NarrativeProject = {
        ...project,
        media: project.media.filter((m) => m.id !== asset.id),
        scene3d: nextScene3d,
      };
      await saveStoredProject(updated, projectsRoot, { clearRecovery: false });
      await syncMediaToRecoveryIfPresent(req.params.id, updated.media, asset.id, projectsRoot);
      res.json({ project: updated });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/projects/:id/media/:mediaId/proxy', async (req, res) => {
    try {
      const projectDir = resolveProjectDir(req.params.id, projectsRoot);
      const project = await loadStoredProject(req.params.id, { rootDir: projectsRoot });
      const asset = project.media.find((m) => m.id === req.params.mediaId);
      if (!asset) {
        return res.status(404).json({ error: 'Recurso multimedia no encontrado.' });
      }
      if (asset.kind !== 'video' || !asset.hasVideo) {
        return res.status(400).json({ error: 'Solo los archivos de video admiten proxies.' });
      }

      const body = (req.body ?? {}) as {
        resolution?: ProxyResolution;
        quality?: ProxyQuality;
      };
      const resolution: ProxyResolution =
        body.resolution === '360p' || body.resolution === '720p' ? body.resolution : '540p';
      const quality: ProxyQuality = body.quality === 'balanced' ? 'balanced' : 'fast';

      const sourceAbsPath = await resolveWithinRealpath(projectDir, asset.relativePath);
      const proxyRelativePath = `proxies/${asset.id}_${resolution}.mp4`;
      const proxyAbsPath = await resolveWithinRealpath(projectDir, proxyRelativePath);

      // Remove stale previous proxy file if resolution changed
      if (asset.proxyRelativePath && asset.proxyRelativePath !== proxyRelativePath) {
        const oldProxyPath = await resolveWithinRealpath(projectDir, asset.proxyRelativePath);
        await fs.rm(oldProxyPath, { force: true }).catch(() => undefined);
      }

      const generated = await generateMediaProxy(sourceAbsPath, proxyAbsPath, {
        resolution,
        quality,
        hasAudio: asset.hasAudio,
      });

      const updatedAsset: MediaAsset = {
        ...asset,
        proxyRelativePath,
        proxyStatus: 'ready',
        proxyResolution: resolution,
        proxyWidth: generated.width,
        proxyHeight: generated.height,
      };

      const updatedProject: NarrativeProject = {
        ...project,
        media: project.media.map((m) => (m.id === asset.id ? updatedAsset : m)),
      };
      const saved = await saveStoredProject(updatedProject, projectsRoot, { clearRecovery: false });
      await syncMediaToRecoveryIfPresent(req.params.id, saved.media, undefined, projectsRoot);
      res.status(201).json({ asset: updatedAsset, project: saved });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.delete('/api/projects/:id/media/:mediaId/proxy', async (req, res) => {
    try {
      const projectDir = resolveProjectDir(req.params.id, projectsRoot);
      const project = await loadStoredProject(req.params.id, { rootDir: projectsRoot });
      const asset = project.media.find((m) => m.id === req.params.mediaId);
      if (!asset) {
        return res.status(404).json({ error: 'Recurso multimedia no encontrado.' });
      }

      if (asset.proxyRelativePath) {
        const proxyPath = await resolveWithinRealpath(projectDir, asset.proxyRelativePath);
        await fs.rm(proxyPath, { force: true }).catch(() => undefined);
      }

      const updatedAsset: MediaAsset = {
        ...asset,
        proxyRelativePath: undefined,
        proxyStatus: 'none',
        proxyResolution: undefined,
        proxyWidth: undefined,
        proxyHeight: undefined,
      };

      const updatedProject: NarrativeProject = {
        ...project,
        media: project.media.map((m) => (m.id === asset.id ? updatedAsset : m)),
      };
      const saved = await saveStoredProject(updatedProject, projectsRoot, { clearRecovery: false });
      await syncMediaToRecoveryIfPresent(req.params.id, saved.media, undefined, projectsRoot);
      res.json({ asset: updatedAsset, project: saved });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/projects/:id/media/:mediaId/silences', async (req, res) => {
    try {
      const projectDir = resolveProjectDir(req.params.id, projectsRoot);
      const project = await loadStoredProject(req.params.id, { rootDir: projectsRoot });
      const asset = project.media.find((m) => m.id === req.params.mediaId);
      if (!asset) {
        return res.status(404).json({ error: 'Recurso multimedia no encontrado.' });
      }
      if (!asset.hasAudio) {
        return res.json({ silences: [] });
      }
      const { noiseDb = -35, minSilenceSec = 0.45 } = (req.body ?? {}) as {
        noiseDb?: number;
        minSilenceSec?: number;
      };
      const filePath = await resolveWithinRealpath(projectDir, asset.relativePath);
      const silences = await detectAudioSilences(filePath, noiseDb, minSilenceSec);
      res.json({ silences });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/projects/:id/media/:mediaId/peaks', async (req, res) => {
    try {
      const projectDir = resolveProjectDir(req.params.id, projectsRoot);
      const project = await loadStoredProject(req.params.id, { rootDir: projectsRoot });
      const asset = project.media.find((m) => m.id === req.params.mediaId);
      if (!asset) {
        return res.status(404).json({ error: 'Recurso multimedia no encontrado.' });
      }
      if (!asset.hasAudio) {
        return res.json({ peaks: [] });
      }
      const { minSpacingSec = 0.75 } = (req.body ?? {}) as { minSpacingSec?: number };
      const filePath = await resolveWithinRealpath(projectDir, asset.relativePath);
      const peaks = await detectAudioPeakMarkers(filePath, minSpacingSec);
      res.json({ peaks });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/projects/:id/media/:mediaId/loudness', async (req, res) => {
    try {
      const projectDir = resolveProjectDir(req.params.id, projectsRoot);
      const project = await loadStoredProject(req.params.id, { rootDir: projectsRoot });
      const asset = project.media.find((m) => m.id === req.params.mediaId);
      if (!asset) {
        return res.status(404).json({ error: 'Recurso multimedia no encontrado.' });
      }
      if (!asset.hasAudio) {
        return res.status(400).json({ error: 'Este recurso no contiene pista de audio.' });
      }
      const { targetLufs = -14 } = (req.body ?? {}) as { targetLufs?: number };
      const safeTarget =
        typeof targetLufs === 'number' && Number.isFinite(targetLufs)
          ? Math.max(-24, Math.min(-9, targetLufs))
          : -14;
      const filePath = await resolveWithinRealpath(projectDir, asset.relativePath);
      const report = await analyzeAudioLoudnessWithFfmpeg(filePath);
      const recommendedGainDb =
        report.integratedLufs <= -69.5
          ? 0
          : Math.round(Math.max(-24, Math.min(24, safeTarget - report.integratedLufs)) * 100) /
            100;
      res.json({ report, targetLufs: safeTarget, recommendedGainDb });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get('/api/projects/:id/media/:mediaId/waveform', async (req, res) => {
    try {
      const projectDir = resolveProjectDir(req.params.id, projectsRoot);
      const project = await loadStoredProject(req.params.id, { rootDir: projectsRoot });
      const asset = project.media.find((m) => m.id === req.params.mediaId);
      if (!asset) {
        return res.status(404).json({ error: 'Recurso multimedia no encontrado.' });
      }
      if (!asset.hasAudio) {
        return res.json({ peaks: [] });
      }

      const cachePath = await resolveWithinRealpath(
        projectDir,
        'thumbnails',
        `${asset.id}_wave.json`
      );
      try {
        const cachedRaw = await fs.readFile(cachePath, 'utf8');
        const parsed = JSON.parse(cachedRaw) as { peaks?: number[] };
        if (Array.isArray(parsed.peaks)) {
          return res.json({ peaks: parsed.peaks });
        }
      } catch {
        // Cache miss -> extract cleanly
      }

      const filePath = await resolveWithinRealpath(projectDir, asset.relativePath);
      const peaks = await extractAudioWaveformPeaks(filePath, 240);
      await fs.mkdir(path.dirname(cachePath), { recursive: true });
      const tmpWave = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(tmpWave, JSON.stringify({ peaks }), 'utf8');
      await fs.rename(tmpWave, cachePath);

      res.json({ peaks });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/projects/:id/luts', async (req, res) => {
    let projectDir: string;
    try {
      projectDir = resolveProjectDir(req.params.id, projectsRoot);
      await resolveWithinRealpath(projectsRoot, req.params.id);
      await loadStoredProject(req.params.id, { rootDir: projectsRoot });
    } catch (err) {
      return handleRouteError(res, err);
    }

    uploadLut.single('file')(req, res, async (uploadErr) => {
      if (uploadErr) {
        return handleRouteError(res, uploadErr);
      }
      if (!req.file) {
        return res.status(400).json({ error: 'No se recibió ningún archivo .cube.' });
      }
      try {
        const rawText = req.file.buffer.toString('utf8');
        const parsed = parseCubeLut(rawText);
        const lutsDir = await resolveWithinRealpath(projectDir, 'luts');
        await fs.mkdir(lutsDir, { recursive: true });

        const safe = sanitizeFilename(req.file.originalname);
        const base = path.basename(safe, path.extname(safe)) || 'lut';
        const filename = `${base}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.cube`;
        const targetAbs = await resolveWithinRealpath(projectDir, 'luts', filename);
        const tempAbs = `${targetAbs}.${process.pid}.tmp`;
        const canonicalCube = serializeCubeLut(parsed);
        await fs.writeFile(tempAbs, canonicalCube, 'utf8');
        await fs.rename(tempAbs, targetAbs);

        const lut: Lut3DConfig = {
          name: parsed.title || req.file.originalname,
          source: 'file',
          relativePath: `luts/${filename}`,
          intensity: 1,
        };
        res.status(201).json({ lut });
      } catch (err) {
        handleRouteError(res, err);
      }
    });
  });

  app.get('/api/projects/:id/files/*', async (req, res) => {
    try {
      const projectDir = resolveProjectDir(req.params.id, projectsRoot);
      const rel = (req.params as Record<string, string>)[0] ?? '';
      const allowedTopDirs = ['media/', 'thumbnails/', 'exports/', 'proxies/', 'luts/'];
      if (!allowedTopDirs.some((prefix) => rel.startsWith(prefix))) {
        return res.status(403).json({ error: 'Carpeta no accesible vía HTTP.' });
      }
      const segments = rel.split(/[\\/]+/).filter(Boolean);
      if (segments.some((seg) => seg.startsWith('.'))) {
        return res.status(403).json({
          error: 'No se permite acceder a archivos temporales u ocultos.',
        });
      }
      const target = await resolveWithinRealpath(projectDir, rel);
      await fs.access(target);
      if (req.query.download === 'true') {
        return res.download(target);
      }
      return res.sendFile(target);
    } catch (err) {
      if (err instanceof SecurityPathError) {
        return res.status(403).json({ error: err.message });
      }
      return res.status(404).json({ error: 'Archivo no encontrado.' });
    }
  });

  // --- Fase B3: Bounded Disk Preview Cache & Exact FFmpeg Reference Frame Render ---
  app.get('/api/projects/:id/preview-cache/stats', async (req, res) => {
    try {
      const projectDir = resolveProjectDir(req.params.id, projectsRoot);
      const project = await loadStoredProject(req.params.id, { rootDir: projectsRoot });
      const maxBytes =
        (project.settings.previewDiskCacheMb ?? DEFAULT_PREVIEW_DISK_CACHE_MB) * 1024 * 1024;
      const stats = await getDiskPreviewCacheStats(projectDir, maxBytes);
      res.json({ stats });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get('/api/projects/:id/preview-cache/:quality/:signature', async (req, res) => {
    try {
      const projectDir = resolveProjectDir(req.params.id, projectsRoot);
      const cached = await readDiskPreviewFrame(
        projectDir,
        String(req.params.quality),
        String(req.params.signature)
      );
      if (!cached) {
        return res.status(404).json({ error: 'Fotograma no encontrado en caché de disco.' });
      }
      res.setHeader('Content-Type', cached.mimeType);
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.setHeader('X-Narrative-Preview-Cache', 'HIT');
      return res.send(cached.buffer);
    } catch (err) {
      if (err instanceof SecurityPathError) {
        return res.status(403).json({ error: err.message });
      }
      return handleRouteError(res, err);
    }
  });

  app.put(
    '/api/projects/:id/preview-cache/:quality/:signature',
    express.raw({
      type: ['image/webp', 'image/png'],
      limit: MAX_PREVIEW_FRAME_BYTES,
    }),
    async (req, res) => {
      try {
        const projectDir = resolveProjectDir(req.params.id, projectsRoot);
        const project = await loadStoredProject(req.params.id, { rootDir: projectsRoot });
        if (project.settings.previewDiskCacheEnabled === false) {
          return res.status(200).json({ stored: false, reason: 'disabled' });
        }
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
          return res
            .status(400)
            .json({ error: 'Se requiere un cuerpo binario image/webp o image/png no vacío.' });
        }
        const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
        const mimeType: PreviewCacheMimeType = contentType.includes('image/png')
          ? 'image/png'
          : 'image/webp';
        const maxBytes =
          (project.settings.previewDiskCacheMb ?? DEFAULT_PREVIEW_DISK_CACHE_MB) * 1024 * 1024;
        const result = await writeDiskPreviewFrame(
          projectDir,
          String(req.params.quality),
          String(req.params.signature),
          req.body,
          mimeType,
          maxBytes
        );
        return res.status(200).json({ stored: true, ...result });
      } catch (err) {
        if (err instanceof SecurityPathError) {
          return res.status(403).json({ error: err.message });
        }
        return handleRouteError(res, err);
      }
    }
  );

  app.delete('/api/projects/:id/preview-cache', async (req, res) => {
    try {
      const projectDir = resolveProjectDir(req.params.id, projectsRoot);
      const qParam =
        typeof req.query.quality === 'string' && req.query.quality.trim()
          ? assertValidPreviewQuality(req.query.quality.trim())
          : undefined;
      const result = await clearDiskPreviewCache(projectDir, qParam);
      const stats = await getDiskPreviewCacheStats(projectDir);
      return res.json({ ...result, stats });
    } catch (err) {
      if (err instanceof SecurityPathError) {
        return res.status(403).json({ error: err.message });
      }
      return handleRouteError(res, err);
    }
  });

  app.post('/api/projects/:id/preview-cache/render-frame', async (req, res) => {
    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    try {
      const projectDir = resolveProjectDir(req.params.id, projectsRoot);
      const project = await loadStoredProject(req.params.id, { rootDir: projectsRoot });
      const body = req.body as {
        timeSec?: number;
        quality?: PreviewQuality;
        bypassCache?: boolean;
      };
      const timeSec =
        typeof body?.timeSec === 'number' && Number.isFinite(body.timeSec)
          ? Math.max(0, body.timeSec)
          : 0;
      const quality = assertValidPreviewQuality(String(body?.quality ?? 'half'));
      const rendered = await renderAndCachePreviewFrame(
        project,
        projectDir,
        timeSec,
        quality,
        {
          signal: abortController.signal,
          bypassCache: Boolean(body?.bypassCache),
        }
      );

      res.setHeader('Content-Type', rendered.mimeType);
      res.setHeader('X-Narrative-Preview-Signature', rendered.signature);
      res.setHeader('X-Narrative-Preview-Cache', rendered.fromCache ? 'HIT' : 'MISS');
      return res.send(rendered.buffer);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        if (!res.headersSent) {
          return res.status(499).json({ error: 'Renderizado de fotograma cancelado.' });
        }
        return;
      }
      if (err instanceof SecurityPathError) {
        return res.status(403).json({ error: err.message });
      }
      return handleRouteError(res, err);
    }
  });

  app.post('/api/projects/:id/tracking/run', async (req, res) => {
    const abortController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    });

    try {
      const projectDir = resolveProjectDir(req.params.id, projectsRoot);
      const project = await loadStoredProject(req.params.id, { rootDir: projectsRoot });
      const body = req.body as {
        clipId?: unknown;
        mode?: unknown;
        name?: unknown;
        trackId?: unknown;
        referenceBox?: { x?: unknown; y?: unknown; width?: unknown; height?: unknown };
        referenceQuad?: unknown;
        searchRadiusNorm?: unknown;
        sampleFps?: unknown;
        analysisWidth?: unknown;
        maxFrames?: unknown;
        saveToProject?: unknown;
      };

      const clipId = typeof body?.clipId === 'string' ? body.clipId.trim() : '';
      const clip = project.clips.find((c) => c.id === clipId);
      if (!clip || (clip.kind !== 'video' && clip.kind !== 'image') || !clip.mediaId) {
        return res.status(400).json({
          error: 'Selecciona un clip de vídeo o imagen válido para ejecutar tracking 2D.',
        });
      }
      const asset = project.media.find((m) => m.id === clip.mediaId);
      if (!asset || !asset.hasVideo) {
        return res.status(404).json({ error: 'Recurso multimedia de vídeo no encontrado.' });
      }
      // Verify realpath containment strictly inside project directory
      await resolveWithinRealpath(projectDir, asset.relativePath);

      const mode: MotionTrackMode = body?.mode === 'planar' ? 'planar' : 'point';
      const rb = body?.referenceBox;
      const boxX = typeof rb?.x === 'number' && Number.isFinite(rb.x) ? rb.x : 0.5;
      const boxY = typeof rb?.y === 'number' && Number.isFinite(rb.y) ? rb.y : 0.5;
      const boxW = typeof rb?.width === 'number' && Number.isFinite(rb.width) ? rb.width : 0.22;
      const boxH = typeof rb?.height === 'number' && Number.isFinite(rb.height) ? rb.height : 0.22;

      let referenceQuad: PlanarQuad | undefined;
      if (
        Array.isArray(body?.referenceQuad) &&
        body.referenceQuad.length === 4 &&
        body.referenceQuad.every(
          (p) =>
            p &&
            typeof p === 'object' &&
            typeof (p as { x?: unknown }).x === 'number' &&
            Number.isFinite((p as { x: number }).x) &&
            typeof (p as { y?: unknown }).y === 'number' &&
            Number.isFinite((p as { y: number }).y)
        )
      ) {
        referenceQuad = (body.referenceQuad as Array<{ x: number; y: number }>).map((p) => ({
          x: Math.max(0, Math.min(1, p.x)),
          y: Math.max(0, Math.min(1, p.y)),
        })) as PlanarQuad;
      }

      const rawId = typeof body?.trackId === 'string' && /^[a-zA-Z0-9_-]{3,64}$/.test(body.trackId)
        ? body.trackId
        : `trk_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
      const trackName =
        typeof body?.name === 'string' && body.name.trim().length > 0
          ? body.name.trim().slice(0, 100)
          : mode === 'planar'
            ? `Track Planar (${clip.name})`
            : `Track Punto (${clip.name})`;

      const searchRadiusNorm =
        typeof body?.searchRadiusNorm === 'number' && Number.isFinite(body.searchRadiusNorm)
          ? Math.max(0.02, Math.min(0.35, body.searchRadiusNorm))
          : 0.14;
      const sampleFps =
        typeof body?.sampleFps === 'number' && Number.isFinite(body.sampleFps)
          ? Math.max(2, Math.min(30, body.sampleFps))
          : 12;
      const analysisWidth =
        typeof body?.analysisWidth === 'number' && Number.isFinite(body.analysisWidth)
          ? Math.max(64, Math.min(320, body.analysisWidth))
          : 240;
      const maxFrames =
        typeof body?.maxFrames === 'number' && Number.isFinite(body.maxFrames)
          ? Math.max(4, Math.min(180, body.maxFrames))
          : 120;

      const result = await runServerVideoTracking({
        projectDir,
        clip,
        asset,
        trackId: rawId,
        name: trackName,
        mode,
        referenceBox: {
          x: Math.max(0.05, Math.min(0.95, boxX)),
          y: Math.max(0.05, Math.min(0.95, boxY)),
          width: Math.max(0.04, Math.min(0.85, boxW)),
          height: Math.max(0.04, Math.min(0.85, boxH)),
        },
        referenceQuad,
        searchRadiusNorm,
        sampleFps,
        analysisWidth,
        maxFrames,
        signal: abortController.signal,
      });

      let updatedProject: NarrativeProject | undefined;
      if (body?.saveToProject === true) {
        updatedProject = upsertMotionTrackInProject(project, result.track);
        await saveStoredProject(updatedProject, projectsRoot, { clearRecovery: false });
      }

      return res.json({
        track: result.track,
        analyzedFrames: result.analyzedFrames,
        analysisSize: result.analysisSize,
        ...(updatedProject ? { project: updatedProject } : {}),
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        if (!res.headersSent) {
          return res.status(499).json({ error: 'Tracking 2D cancelado.' });
        }
        return;
      }
      if (err instanceof SecurityPathError) {
        return res.status(403).json({ error: err.message });
      }
      return handleRouteError(res, err);
    }
  });

  app.get('/api/projects/:id/exports', async (req, res) => {
    try {
      resolveProjectDir(req.params.id, projectsRoot);
      const persisted = await listPersistedExportJobs(projectsRoot, req.params.id);
      const merged = new Map<string, typeof persisted[number]>();
      for (const item of persisted) {
        merged.set(item.jobId, item);
      }
      for (const active of appExportJobs.values()) {
        if (active.status.projectId === req.params.id) {
          merged.set(active.status.jobId, active.status);
        }
      }
      const jobs = Array.from(merged.values()).sort((a, b) => {
        const tA = Date.parse(a.updatedAt ?? a.startedAt ?? '') || 0;
        const tB = Date.parse(b.updatedAt ?? b.startedAt ?? '') || 0;
        return tB - tA;
      });
      res.json({ jobs });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/projects/:id/export', async (req, res) => {
    try {
      const projectDir = resolveProjectDir(req.params.id, projectsRoot);
      const project = await loadStoredProject(req.params.id, { rootDir: projectsRoot });
      if (project.clips.length === 0) {
        return res.status(400).json({
          error: 'La línea de tiempo está vacía. Añade al menos un clip antes de exportar.',
        });
      }

      // Verify realpath containment for every original media asset used by the project
      for (const asset of project.media) {
        await resolveWithinRealpath(projectDir, asset.relativePath);
      }

      const settings = req.body as ExportSettings;
      const jobId = `exp_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
      const job = startExportJob(project, projectDir, settings, jobId, appExportJobs, {
        projectsRoot,
      });
      res.status(202).json({ job: job.status });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.get('/api/exports/:jobId', async (req, res) => {
    try {
      const safeJobId = assertValidExportJobId(req.params.jobId);
      const job = appExportJobs.get(safeJobId);
      if (job) {
        return res.json({ job: job.status });
      }
      const persisted = await loadPersistedExportJob(safeJobId, projectsRoot);
      if (!persisted) {
        return res.status(404).json({ error: 'Trabajo de exportación no encontrado.' });
      }
      return res.json({ job: persisted });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  app.post('/api/exports/:jobId/cancel', async (req, res) => {
    try {
      const safeJobId = assertValidExportJobId(req.params.jobId);
      const job = appExportJobs.get(safeJobId);
      if (job) {
        cancelActiveExportJob(job);
        return res.json({ job: job.status });
      }
      const persisted = await loadPersistedExportJob(safeJobId, projectsRoot);
      if (!persisted) {
        return res.status(404).json({ error: 'Trabajo de exportación no encontrado.' });
      }
      return res.json({ job: persisted });
    } catch (err) {
      handleRouteError(res, err);
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  return app;
}

if (process.env.VITEST !== 'true') {
  createApp()
    .then((app) => {
      app.listen(PORT, '0.0.0.0', () => {
        console.log(`Narrative Editor server listening on http://0.0.0.0:${PORT}`);
      });
    })
    .catch((err) => {
      console.error(
        `[Narrative Editor] Error crítico al iniciar el servidor:\n${err instanceof Error ? err.message : String(err)}`
      );
      process.exit(1);
    });
}

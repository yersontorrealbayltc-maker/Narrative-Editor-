import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import type { Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../server';
import {
  addClipFromAssetToProject,
  createEmptyProject,
  defaultColorCorrection,
  updateClipInProject,
} from '../../src/core/editing/commands';
import {
  computePreviewDimensions,
  computePreviewFrameSignature,
} from '../../src/core/preview/previewEngine';
import type { MediaAsset, NarrativeProject, PreviewQuality } from '../../src/core/types';
import { renderAndCachePreviewFrame } from '../../src/server/media/ffmpeg/previewFrameRender';
import { probeMediaFile } from '../../src/server/media/ffmpeg/probe';
import {
  clearDiskPreviewCache,
  getDiskPreviewCacheStats,
  readDiskPreviewFrame,
  writeDiskPreviewFrame,
} from '../../src/server/storage/previewCacheStore';
import {
  createStoredProject,
  saveStoredProject,
} from '../../src/server/storage/projectStorage';

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    const errs: Buffer[] = [];
    child.stderr.on('data', (d: Buffer) => errs.push(d));
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited ${code}: ${Buffer.concat(errs).toString('utf8')}`));
    });
    child.on('error', reject);
  });
}

function readPngDimensions(pngBuf: Buffer): { width: number; height: number } {
  // PNG signature is 8 bytes, IHDR chunk length (4) + "IHDR" (4) + width (4 BE) + height (4 BE)
  if (pngBuf.length < 24 || pngBuf.toString('ascii', 1, 4) !== 'PNG') {
    throw new Error('El buffer devuelto no es un PNG válido.');
  }
  return {
    width: pngBuf.readUInt32BE(16),
    height: pngBuf.readUInt32BE(20),
  };
}

describe('Fase B3 — Caché en disco acotada, API HTTP segura y renderizado FFmpeg de previsualización cancelable', () => {
  let tmpRoot = '';
  let server: Server;
  let baseUrl = '';
  let projectId = '';
  let projectDir = '';
  let videoAsset: MediaAsset;

  beforeAll(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'narrative-b3-preview-'));
    const app = await createApp({ projectsRoot: tmpRoot });
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });

    // Create a real project and a real 640x360 test video
    const baseProj = createEmptyProject({
      name: 'Proyecto B3 Cache',
      width: 640,
      height: 360,
      fps: 24,
    });
    const saved = await createStoredProject(baseProj, tmpRoot);
    projectId = saved.id;
    projectDir = path.join(tmpRoot, projectId);

    const mediaFile = path.join(projectDir, 'media', 'test_b3.mp4');
    await runFfmpeg([
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=640x360:rate=24:duration=2',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      mediaFile,
    ]);

    const probed = await probeMediaFile(mediaFile);
    const stat = await fs.stat(mediaFile);
    videoAsset = {
      id: 'med_b3_vid',
      name: 'test_b3.mp4',
      originalName: 'test_b3.mp4',
      kind: 'video',
      relativePath: 'media/test_b3.mp4',
      sizeBytes: stat.size,
      mimeType: 'video/mp4',
      durationSec: probed.durationSec,
      width: probed.width,
      height: probed.height,
      fps: probed.fps,
      videoCodec: probed.videoCodec,
      hasVideo: true,
      hasAudio: false,
      createdAt: new Date().toISOString(),
    };

    let proj: NarrativeProject = { ...saved, media: [videoAsset] };
    const vTrack = proj.tracks.find((t) => t.type === 'video')!;
    proj = addClipFromAssetToProject(proj, vTrack.id, videoAsset, 0).project;
    await saveStoredProject(proj, tmpRoot);
  }, 30000);

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    if (tmpRoot) {
      await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('aplica escritura atómica, expulsión LRU por cuota en disco y bloqueo estricto de traversal', async () => {
    const sig1 = '11111111111111111111111111111111';
    const sig2 = '22222222222222222222222222222222';
    const sig3 = '33333333333333333333333333333333';
    const quotaBytes = 90 * 1024; // 90 KB quota -> fits 2 x 40KB frames, evicts oldest on 3rd

    const buf1 = Buffer.alloc(40 * 1024, 0xaa);
    const buf2 = Buffer.alloc(40 * 1024, 0xbb);
    const buf3 = Buffer.alloc(40 * 1024, 0xcc);

    await writeDiskPreviewFrame(projectDir, 'half', sig1, buf1, 'image/webp', quotaBytes);
    await new Promise((r) => setTimeout(r, 25));
    await writeDiskPreviewFrame(projectDir, 'half', sig2, buf2, 'image/webp', quotaBytes);
    await new Promise((r) => setTimeout(r, 25));

    // Touch sig1 so sig2 becomes the least-recently-used entry
    const hit1 = await readDiskPreviewFrame(projectDir, 'half', sig1);
    expect(hit1?.sizeBytes).toBe(buf1.length);
    await new Promise((r) => setTimeout(r, 25));

    // Write sig3 -> MUST evict sig2 and keep sig1 + sig3 under quota
    const write3 = await writeDiskPreviewFrame(
      projectDir,
      'half',
      sig3,
      buf3,
      'image/webp',
      quotaBytes
    );
    expect(write3.evictedCount).toBe(1);
    expect(write3.totalBytes).toBeLessThanOrEqual(quotaBytes);

    expect(await readDiskPreviewFrame(projectDir, 'half', sig2)).toBeNull();
    expect((await readDiskPreviewFrame(projectDir, 'half', sig1))?.sizeBytes).toBe(buf1.length);
    expect((await readDiskPreviewFrame(projectDir, 'half', sig3))?.sizeBytes).toBe(buf3.length);

    // Zero orphan .tmp files in cache/preview/half
    const files = await fs.readdir(path.join(projectDir, 'cache', 'preview', 'half'));
    expect(files.some((f) => f.endsWith('.tmp'))).toBe(false);

    // Traversal & invalid inputs rejected
    await expect(
      readDiskPreviewFrame(projectDir, '../exports', sig1)
    ).rejects.toThrow();
    await expect(
      readDiskPreviewFrame(projectDir, 'half', '../../etc/passwd')
    ).rejects.toThrow();

    const cleared = await clearDiskPreviewCache(projectDir);
    expect(cleared.deletedEntries).toBe(2);
    expect((await getDiskPreviewCacheStats(projectDir)).entries).toBe(0);
  });

  it('expone rutas HTTP seguras para leer, escribir, consultar estadísticas y limpiar caché de previsualización', async () => {
    const sig = 'abcdef0123456789abcdef0123456789';
    const payload = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

    // Miss returns 404
    const missRes = await fetch(
      `${baseUrl}/api/projects/${projectId}/preview-cache/quarter/${sig}`
    );
    expect(missRes.status).toBe(404);

    // PUT stores binary frame
    const putRes = await fetch(
      `${baseUrl}/api/projects/${projectId}/preview-cache/quarter/${sig}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'image/png' },
        body: payload,
      }
    );
    expect(putRes.status).toBe(200);
    const putJson = (await putRes.json()) as { stored: boolean; sizeBytes: number };
    expect(putJson.stored).toBe(true);
    expect(putJson.sizeBytes).toBe(payload.length);

    // GET returns exact binary with HIT header
    const getRes = await fetch(
      `${baseUrl}/api/projects/${projectId}/preview-cache/quarter/${sig}`
    );
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get('x-narrative-preview-cache')).toBe('HIT');
    expect(getRes.headers.get('content-type')).toContain('image/png');
    const returnedBuf = Buffer.from(await getRes.arrayBuffer());
    expect(returnedBuf.equals(payload)).toBe(true);

    // Stats reflect stored entry
    const statsRes = await fetch(`${baseUrl}/api/projects/${projectId}/preview-cache/stats`);
    expect(statsRes.status).toBe(200);
    const statsJson = (await statsRes.json()) as {
      stats: { entries: number; qualities: Record<PreviewQuality, { entries: number }> };
    };
    expect(statsJson.stats.entries).toBe(1);
    expect(statsJson.stats.qualities.quarter.entries).toBe(1);

    // Path traversal / invalid signature rejected with 403
    const badRes = await fetch(
      `${baseUrl}/api/projects/${projectId}/preview-cache/quarter/not_a_hex_hash`
    );
    expect(badRes.status).toBe(403);

    // Direct /files/cache/ access remains forbidden (preserving Phase A6 security boundary)
    const directCacheRes = await fetch(
      `${baseUrl}/api/projects/${projectId}/files/cache/preview/quarter/${sig}.png`
    );
    expect(directCacheRes.status).toBe(403);

    // DELETE clears cache cleanly
    const delRes = await fetch(
      `${baseUrl}/api/projects/${projectId}/preview-cache?quality=quarter`,
      { method: 'DELETE' }
    );
    expect(delRes.status).toBe(200);
    const delJson = (await delRes.json()) as { deletedEntries: number; stats: { entries: number } };
    expect(delJson.deletedEntries).toBe(1);
    expect(delJson.stats.entries).toBe(0);
  });

  it('renderiza fotogramas FFmpeg reales a 25/50/75/100 %, sirve HIT desde disco, invalida al editar y respeta cancelación AbortController', async () => {
    const qualities: PreviewQuality[] = ['quarter', 'half', 'threeQuarter', 'full'];

    for (const quality of qualities) {
      const expectedDims = computePreviewDimensions(640, 360, quality);

      // 1st call -> FFmpeg MISS
      const res1 = await fetch(`${baseUrl}/api/projects/${projectId}/preview-cache/render-frame`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ timeSec: 0.5, quality }),
      });
      expect(res1.status).toBe(200);
      expect(res1.headers.get('x-narrative-preview-cache')).toBe('MISS');
      const png1 = Buffer.from(await res1.arrayBuffer());
      expect(readPngDimensions(png1)).toEqual({
        width: expectedDims.width,
        height: expectedDims.height,
      });

      // 2nd identical call -> Disk Cache HIT with byte-identical PNG
      const res2 = await fetch(`${baseUrl}/api/projects/${projectId}/preview-cache/render-frame`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ timeSec: 0.5, quality }),
      });
      expect(res2.status).toBe(200);
      expect(res2.headers.get('x-narrative-preview-cache')).toBe('HIT');
      const png2 = Buffer.from(await res2.arrayBuffer());
      expect(png2.equals(png1)).toBe(true);
    }

    // Editing clip color invalidates content signature -> new MISS with distinct pixels
    const loadedRes = await fetch(`${baseUrl}/api/projects/${projectId}`);
    const loadedJson = (await loadedRes.json()) as { project: NarrativeProject };
    const clipId = loadedJson.project.clips[0].id;
    const oldSig = computePreviewFrameSignature(loadedJson.project, 0.5, 'half', {
      comparisonMode: 'off',
      useProxies: false,
    }).signature;

    const gradedProj = updateClipInProject(loadedJson.project, clipId, {
      colorCorrection: { ...defaultColorCorrection(), brightness: 0.35, temperature: 0.8 },
    });
    await saveStoredProject(gradedProj, tmpRoot);

    const resEdited = await fetch(
      `${baseUrl}/api/projects/${projectId}/preview-cache/render-frame`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ timeSec: 0.5, quality: 'half' }),
      }
    );
    expect(resEdited.status).toBe(200);
    expect(resEdited.headers.get('x-narrative-preview-cache')).toBe('MISS');
    expect(resEdited.headers.get('x-narrative-preview-signature')).not.toBe(oldSig);

    // AbortController cancels FFmpeg frame render cleanly
    const abortCtrl = new AbortController();
    abortCtrl.abort();
    await expect(
      renderAndCachePreviewFrame(gradedProj, projectDir, 1.0, 'full', {
        signal: abortCtrl.signal,
        bypassCache: true,
      })
    ).rejects.toThrow(/cancelado/i);
  }, 35000);
});

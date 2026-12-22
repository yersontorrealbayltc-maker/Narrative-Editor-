import type {
  AspectRatioPreset,
  ExportJobStatus,
  ExportSettings,
  Lut3DConfig,
  MediaAsset,
  MotionTrack,
  MotionTrackMode,
  NarrativeProject,
  PlanarQuad,
  PreviewDiskCacheStats,
  PreviewQuality,
  ProjectRecoveryInfo,
  ProjectSnapshotSummary,
  ProjectSummary,
  ProxyQuality,
  ProxyResolution,
} from '../core/types';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new Error(data.error || `Error HTTP ${res.status}`);
  }
  return data;
}

export async function fetchHealth(): Promise<{
  ok: boolean;
  ffmpegAvailable: boolean;
  ffprobeAvailable: boolean;
  ffmpegVersion: string;
  ffprobeVersion?: string;
  minimumRequiredVersion?: string;
  meetsMinimumVersion?: boolean;
  issues?: string[];
  rssMb: number;
}> {
  return requestJson('/api/health');
}

export async function fetchProjects(): Promise<ProjectSummary[]> {
  const data = await requestJson<{ projects: ProjectSummary[] }>('/api/projects');
  return data.projects;
}

export async function createProject(params: {
  name: string;
  description?: string;
  aspectRatio: AspectRatioPreset;
  fps: number;
}): Promise<NarrativeProject> {
  const data = await requestJson<{ project: NarrativeProject }>('/api/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  return data.project;
}

export async function loadProject(
  projectId: string,
  useRecovery = false
): Promise<NarrativeProject> {
  const query = useRecovery ? '?recovery=true' : '';
  const data = await requestJson<{ project: NarrativeProject }>(
    `/api/projects/${encodeURIComponent(projectId)}${query}`
  );
  return data.project;
}

export async function saveProject(project: NarrativeProject): Promise<NarrativeProject> {
  const data = await requestJson<{ project: NarrativeProject }>(
    `/api/projects/${encodeURIComponent(project.id)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(project),
    }
  );
  return data.project;
}

export async function saveAutosave(project: NarrativeProject): Promise<{ savedAt: string }> {
  return requestJson<{ savedAt: string }>(
    `/api/projects/${encodeURIComponent(project.id)}/autosave`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(project),
    }
  );
}

export async function fetchProjectSnapshots(projectId: string): Promise<{
  snapshots: ProjectSnapshotSummary[];
  recovery: ProjectRecoveryInfo;
}> {
  return requestJson<{
    snapshots: ProjectSnapshotSummary[];
    recovery: ProjectRecoveryInfo;
  }>(`/api/projects/${encodeURIComponent(projectId)}/snapshots`);
}

export async function createManualSnapshot(
  projectId: string,
  label?: string
): Promise<ProjectSnapshotSummary> {
  const data = await requestJson<{ snapshot: ProjectSnapshotSummary }>(
    `/api/projects/${encodeURIComponent(projectId)}/snapshots`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label }),
    }
  );
  return data.snapshot;
}

export async function restoreProjectVersion(
  projectId: string,
  snapshotId: string
): Promise<{
  project: NarrativeProject;
  preRestoreSnapshot?: ProjectSnapshotSummary;
}> {
  return requestJson<{
    project: NarrativeProject;
    preRestoreSnapshot?: ProjectSnapshotSummary;
  }>(
    `/api/projects/${encodeURIComponent(projectId)}/snapshots/${encodeURIComponent(snapshotId)}/restore`,
    { method: 'POST' }
  );
}

export async function duplicateProject(
  projectId: string,
  name: string
): Promise<NarrativeProject> {
  const data = await requestJson<{ project: NarrativeProject }>(
    `/api/projects/${encodeURIComponent(projectId)}/duplicate`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    }
  );
  return data.project;
}

export async function deleteProject(projectId: string): Promise<void> {
  await requestJson(`/api/projects/${encodeURIComponent(projectId)}`, {
    method: 'DELETE',
  });
}

export async function uploadMediaFile(
  projectId: string,
  file: File
): Promise<{ asset: MediaAsset; project: NarrativeProject }> {
  const formData = new FormData();
  formData.append('file', file);
  return requestJson<{ asset: MediaAsset; project: NarrativeProject }>(
    `/api/projects/${encodeURIComponent(projectId)}/media`,
    {
      method: 'POST',
      body: formData,
    }
  );
}

export async function uploadProjectLut(
  projectId: string,
  file: File
): Promise<Lut3DConfig> {
  const formData = new FormData();
  formData.append('file', file);
  const data = await requestJson<{ lut: Lut3DConfig }>(
    `/api/projects/${encodeURIComponent(projectId)}/luts`,
    {
      method: 'POST',
      body: formData,
    }
  );
  return data.lut;
}

export async function generateCalibrationMedia(
  projectId: string
): Promise<{ asset: MediaAsset; project: NarrativeProject }> {
  return requestJson<{ asset: MediaAsset; project: NarrativeProject }>(
    `/api/projects/${encodeURIComponent(projectId)}/media/calibration`,
    { method: 'POST' }
  );
}

export async function deleteMediaAsset(
  projectId: string,
  mediaId: string
): Promise<{ project: NarrativeProject }> {
  return requestJson<{ project: NarrativeProject }>(
    `/api/projects/${encodeURIComponent(projectId)}/media/${encodeURIComponent(mediaId)}`,
    { method: 'DELETE' }
  );
}

export async function generateMediaProxy(
  projectId: string,
  mediaId: string,
  resolution: ProxyResolution,
  quality: ProxyQuality
): Promise<{ asset: MediaAsset; project: NarrativeProject }> {
  return requestJson<{ asset: MediaAsset; project: NarrativeProject }>(
    `/api/projects/${encodeURIComponent(projectId)}/media/${encodeURIComponent(mediaId)}/proxy`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resolution, quality }),
    }
  );
}

export async function deleteMediaProxy(
  projectId: string,
  mediaId: string
): Promise<{ asset: MediaAsset; project: NarrativeProject }> {
  return requestJson<{ asset: MediaAsset; project: NarrativeProject }>(
    `/api/projects/${encodeURIComponent(projectId)}/media/${encodeURIComponent(mediaId)}/proxy`,
    { method: 'DELETE' }
  );
}

export async function detectMediaSilences(
  projectId: string,
  mediaId: string,
  noiseDb = -35,
  minSilenceSec = 0.45
): Promise<Array<{ startSec: number; endSec: number; durationSec: number }>> {
  const data = await requestJson<{
    silences: Array<{ startSec: number; endSec: number; durationSec: number }>;
  }>(
    `/api/projects/${encodeURIComponent(projectId)}/media/${encodeURIComponent(mediaId)}/silences`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noiseDb, minSilenceSec }),
    }
  );
  return data.silences;
}

export async function detectMediaPeaks(
  projectId: string,
  mediaId: string,
  minSpacingSec = 0.75
): Promise<number[]> {
  const data = await requestJson<{ peaks: number[] }>(
    `/api/projects/${encodeURIComponent(projectId)}/media/${encodeURIComponent(mediaId)}/peaks`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ minSpacingSec }),
    }
  );
  return data.peaks;
}

export async function analyzeMediaLoudness(
  projectId: string,
  mediaId: string,
  targetLufs = -14
): Promise<{
  report: {
    integratedLufs: number;
    shortTermMaxLufs: number;
    momentaryMaxLufs: number;
    loudnessRangeLu: number;
    truePeakDbtp: number;
    phaseCorrelation: number;
  };
  targetLufs: number;
  recommendedGainDb: number;
}> {
  return requestJson(
    `/api/projects/${encodeURIComponent(projectId)}/media/${encodeURIComponent(mediaId)}/loudness`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetLufs }),
    }
  );
}

export async function fetchMediaWaveform(
  projectId: string,
  mediaId: string
): Promise<number[]> {
  const data = await requestJson<{ peaks: number[] }>(
    `/api/projects/${encodeURIComponent(projectId)}/media/${encodeURIComponent(mediaId)}/waveform`
  );
  return Array.isArray(data.peaks) ? data.peaks : [];
}

export async function fetchProjectExportJobs(projectId: string): Promise<ExportJobStatus[]> {
  const data = await requestJson<{ jobs: ExportJobStatus[] }>(
    `/api/projects/${encodeURIComponent(projectId)}/exports`
  );
  return Array.isArray(data.jobs) ? data.jobs : [];
}

export async function startProjectExport(
  projectId: string,
  settings: ExportSettings
): Promise<ExportJobStatus> {
  const data = await requestJson<{ job: ExportJobStatus }>(
    `/api/projects/${encodeURIComponent(projectId)}/export`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    }
  );
  return data.job;
}

export async function fetchExportStatus(jobId: string): Promise<ExportJobStatus> {
  const data = await requestJson<{ job: ExportJobStatus }>(
    `/api/exports/${encodeURIComponent(jobId)}`
  );
  return data.job;
}

export async function cancelExportJob(jobId: string): Promise<ExportJobStatus> {
  const data = await requestJson<{ job: ExportJobStatus }>(
    `/api/exports/${encodeURIComponent(jobId)}/cancel`,
    { method: 'POST' }
  );
  return data.job;
}

export function getProjectFileUrl(projectId: string, relativePath: string): string {
  const safeParts = relativePath
    .split('/')
    .map((p) => encodeURIComponent(p))
    .join('/');
  return `/api/projects/${encodeURIComponent(projectId)}/files/${safeParts}`;
}

export async function fetchPreviewDiskCacheStats(
  projectId: string
): Promise<PreviewDiskCacheStats> {
  const data = await requestJson<{ stats: PreviewDiskCacheStats }>(
    `/api/projects/${encodeURIComponent(projectId)}/preview-cache/stats`
  );
  return data.stats;
}

export async function fetchDiskPreviewFrameBlob(
  projectId: string,
  quality: PreviewQuality,
  signature: string,
  signal?: AbortSignal
): Promise<Blob | null> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/preview-cache/${encodeURIComponent(quality)}/${encodeURIComponent(signature)}`,
    { signal }
  );
  if (res.status === 404) return null;
  if (!res.ok) return null;
  return res.blob();
}

export async function storeDiskPreviewFrameBlob(
  projectId: string,
  quality: PreviewQuality,
  signature: string,
  blob: Blob,
  signal?: AbortSignal
): Promise<{ stored: boolean; totalBytes?: number }> {
  const mimeType = blob.type === 'image/png' ? 'image/png' : 'image/webp';
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/preview-cache/${encodeURIComponent(quality)}/${encodeURIComponent(signature)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': mimeType },
      body: blob,
      signal,
    }
  );
  if (!res.ok) return { stored: false };
  return (await res.json().catch(() => ({ stored: true }))) as {
    stored: boolean;
    totalBytes?: number;
  };
}

export async function clearProjectPreviewDiskCache(
  projectId: string,
  quality?: PreviewQuality
): Promise<{ deletedEntries: number; freedBytes: number; stats: PreviewDiskCacheStats }> {
  const query = quality ? `?quality=${encodeURIComponent(quality)}` : '';
  return requestJson<{ deletedEntries: number; freedBytes: number; stats: PreviewDiskCacheStats }>(
    `/api/projects/${encodeURIComponent(projectId)}/preview-cache${query}`,
    { method: 'DELETE' }
  );
}

export async function renderServerPreviewFrameBlob(
  projectId: string,
  timeSec: number,
  quality: PreviewQuality,
  signal?: AbortSignal
): Promise<{ blob: Blob; fromCache: boolean; signature: string }> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/preview-cache/render-frame`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ timeSec, quality }),
      signal,
    }
  );
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `Error HTTP ${res.status}`);
  }
  const blob = await res.blob();
  const fromCache = res.headers.get('X-Narrative-Preview-Cache') === 'HIT';
  const signature = res.headers.get('X-Narrative-Preview-Signature') ?? '';
  return { blob, fromCache, signature };
}

export interface RunMotionTrackingRequest {
  clipId: string;
  mode: MotionTrackMode;
  name?: string;
  trackId?: string;
  referenceBox: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  referenceQuad?: PlanarQuad;
  searchRadiusNorm?: number;
  sampleFps?: number;
  analysisWidth?: number;
  maxFrames?: number;
  saveToProject?: boolean;
}

export interface RunMotionTrackingResponse {
  track: MotionTrack;
  analyzedFrames: number;
  analysisSize: { width: number; height: number };
  project?: NarrativeProject;
}

export async function runMotionTracking(
  projectId: string,
  payload: RunMotionTrackingRequest,
  signal?: AbortSignal
): Promise<RunMotionTrackingResponse> {
  return requestJson<RunMotionTrackingResponse>(
    `/api/projects/${encodeURIComponent(projectId)}/tracking/run`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    }
  );
}

export function formatTimecode(totalSec: number, fps = 30): string {
  const clamped = Math.max(0, totalSec);
  const hours = Math.floor(clamped / 3600);
  const mins = Math.floor((clamped % 3600) / 60);
  const secs = Math.floor(clamped % 60);
  const frames = Math.floor((clamped - Math.floor(clamped)) * fps);
  return [
    String(hours).padStart(2, '0'),
    String(mins).padStart(2, '0'),
    String(secs).padStart(2, '0'),
    String(frames).padStart(2, '0'),
  ].join(':');
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

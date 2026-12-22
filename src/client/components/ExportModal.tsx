import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Film,
  Loader2,
  X,
  XCircle,
} from 'lucide-react';
import {
  inspectProjectExportCompatibility,
  NODE_DEFINITIONS,
} from '../../core/compositor/nodeGraph';
import type {
  ExportContainer,
  ExportJobStatus,
  ExportQualityPreset,
  ExportSettings,
  ExportVideoCodec,
  NarrativeProject,
} from '../../core/types';
import {
  cancelExportJob,
  fetchExportStatus,
  fetchProjectExportJobs,
  formatBytes,
  startProjectExport,
} from '../api';

interface ExportModalProps {
  project: NarrativeProject;
  onClose: () => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({ project, onClose }) => {
  const defaultFilename = project.name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'export';

  const [filename, setFilename] = useState(defaultFilename);
  const [container, setContainer] = useState<ExportContainer>('mp4');
  const [videoCodec, setVideoCodec] = useState<ExportVideoCodec>('libx264');
  const [width, setWidth] = useState(project.settings.width);
  const [height, setHeight] = useState(project.settings.height);
  const [fps, setFps] = useState(project.settings.fps);
  const [quality, setQuality] = useState<ExportQualityPreset>('medium');
  const [audioBitrateKbps, setAudioBitrateKbps] = useState(192);
  const [job, setJob] = useState<ExportJobStatus | null>(null);
  const [recentJobs, setRecentJobs] = useState<ExportJobStatus[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchProjectExportJobs(project.id)
      .then((jobs) => {
        if (!cancelled) {
          setRecentJobs(jobs);
        }
      })
      .catch(() => {
        // Non-blocking history fetch
      });
    return () => {
      cancelled = true;
    };
  }, [project.id]);

  useEffect(() => {
    if (!job) return;
    if (job.state !== 'running' && job.state !== 'verifying' && job.state !== 'queued') {
      void fetchProjectExportJobs(project.id)
        .then((jobs) => setRecentJobs(jobs))
        .catch(() => undefined);
      return;
    }

    const timer = window.setInterval(async () => {
      try {
        const latest = await fetchExportStatus(job.jobId);
        setJob(latest);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Error consultando exportación');
        window.clearInterval(timer);
      }
    }, 600);

    return () => window.clearInterval(timer);
  }, [job, project.id]);

  const isWorking =
    job?.state === 'running' || job?.state === 'verifying' || job?.state === 'queued';

  const exportCompatibility = useMemo(
    () => inspectProjectExportCompatibility(project),
    [project]
  );

  const handleStartExport = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!exportCompatibility.canExport) {
      setError(
        exportCompatibility.errors[0] ??
          'Hay nodos pendientes o incompatibles en la ruta activa hacia Output.'
      );
      return;
    }
    const settings: ExportSettings = {
      filename: filename.trim() || 'export',
      container,
      videoCodec: container === 'webm' ? 'libvpx-vp9' : videoCodec,
      width,
      height,
      fps,
      quality,
      audioBitrateKbps,
    };

    try {
      const started = await startProjectExport(project.id, settings);
      setJob(started);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo iniciar la exportación.');
    }
  };

  const handleCancel = async () => {
    if (!job) return;
    try {
      const updated = await cancelExportJob(job.jobId);
      setJob(updated);
    } catch {
      // ignore
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-modal-title"
    >
      <div className="w-full max-w-xl rounded-xl border border-slate-800 bg-[#12161F] p-6 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Film className="w-5 h-5 text-blue-400" />
            <h2 id="export-modal-title" className="text-lg font-semibold text-white">
              Exportar video con FFmpeg
            </h2>
          </div>
          <button
            type="button"
            disabled={isWorking}
            onClick={onClose}
            className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
            aria-label="Cerrar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleStartExport} className="mt-4 space-y-4">
          {!exportCompatibility.canExport && (
            <div className="p-3 rounded-lg border border-amber-500/40 bg-amber-500/10 text-xs text-amber-200 space-y-1.5">
              <div className="flex items-center gap-1.5 font-semibold text-amber-300">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>Incompatibilidad de exportación detectada</span>
              </div>
              {exportCompatibility.errors.map((errMsg, idx) => (
                <p key={`cerr-${idx}`} className="text-red-300">
                  • {errMsg}
                </p>
              ))}
              {exportCompatibility.pendingNodes.map((item) => (
                <p key={`${item.graphLabel}-${item.nodeId}`}>
                  • {item.graphLabel}: el nodo &quot;{item.label}&quot; (
                  {NODE_DEFINITIONS[item.kind].label}) está bloqueado:{' '}
                  {item.reason ?? 'pendiente de motor en fase futura y no puede omitirse en silencio.'}
                </p>
              ))}
              {exportCompatibility.unsupportedEffects.map((item) => (
                <p key={`${item.clipId}-${item.effectId}`}>
                  • Clip &quot;{item.clipName}&quot; (efecto {item.effectType}): {item.reason}
                </p>
              ))}
              <p className="text-[11px] text-amber-200/80">
                Sustituye o desactiva esos nodos o efectos antes de exportar.
              </p>
            </div>
          )}

          {error && (
            <div className="p-3 rounded-lg border border-red-500/40 bg-red-500/10 text-xs text-red-300">
              {error}
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-slate-300 mb-1">Nombre de archivo</label>
              <input
                type="text"
                disabled={isWorking}
                value={filename}
                onChange={(e) => setFilename(e.target.value)}
                className="w-full px-3 py-2 text-sm rounded-lg bg-[#0B0D12] border border-slate-700 text-white"
              />
            </div>

            <div>
              <label className="block text-xs text-slate-300 mb-1">Contenedor</label>
              <select
                disabled={isWorking}
                value={container}
                onChange={(e) => {
                  const next = e.target.value as ExportContainer;
                  setContainer(next);
                  if (next === 'webm') setVideoCodec('libvpx-vp9');
                  else setVideoCodec('libx264');
                }}
                className="w-full px-3 py-2 text-sm rounded-lg bg-[#0B0D12] border border-slate-700 text-white"
              >
                <option value="mp4">MP4 (H.264 + AAC)</option>
                <option value="mov">MOV (H.264 + AAC)</option>
                <option value="webm">WebM (VP9 + Opus)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs text-slate-300 mb-1">Resolución</label>
              <select
                disabled={isWorking}
                value={`${width}x${height}`}
                onChange={(e) => {
                  const [w, h] = e.target.value.split('x').map(Number);
                  setWidth(w);
                  setHeight(h);
                }}
                className="w-full px-2.5 py-2 text-xs rounded-lg bg-[#0B0D12] border border-slate-700 text-white"
              >
                <option value={`${project.settings.width}x${project.settings.height}`}>
                  Nativa ({project.settings.width}×{project.settings.height})
                </option>
                <option value="1920x1080">1920×1080 (1080p)</option>
                <option value="1280x720">1280×720 (720p)</option>
                <option value="1080x1920">1080×1920 (9:16)</option>
                <option value="1080x1080">1080×1080 (1:1)</option>
              </select>
            </div>

            <div>
              <label className="block text-xs text-slate-300 mb-1">FPS</label>
              <select
                disabled={isWorking}
                value={fps}
                onChange={(e) => setFps(Number(e.target.value))}
                className="w-full px-2.5 py-2 text-xs rounded-lg bg-[#0B0D12] border border-slate-700 text-white"
              >
                <option value={24}>24 fps</option>
                <option value={25}>25 fps</option>
                <option value={30}>30 fps</option>
                <option value={60}>60 fps</option>
              </select>
            </div>

            <div>
              <label className="block text-xs text-slate-300 mb-1">Calidad</label>
              <select
                disabled={isWorking}
                value={quality}
                onChange={(e) => setQuality(e.target.value as ExportQualityPreset)}
                className="w-full px-2.5 py-2 text-xs rounded-lg bg-[#0B0D12] border border-slate-700 text-white"
              >
                <option value="high">Alta (CRF 18)</option>
                <option value="medium">Equilibrada (CRF 23)</option>
                <option value="fast">Rápida (CRF 28)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-slate-300 mb-1">Bitrate de audio</label>
              <select
                disabled={isWorking}
                value={audioBitrateKbps}
                onChange={(e) => setAudioBitrateKbps(Number(e.target.value))}
                className="w-full px-3 py-2 text-xs rounded-lg bg-[#0B0D12] border border-slate-700 text-white"
              >
                <option value={128}>128 kbps</option>
                <option value={192}>192 kbps</option>
                <option value={320}>320 kbps</option>
              </select>
            </div>

            <div>
              <label className="block text-xs text-slate-300 mb-1">Códec de video</label>
              <input
                type="text"
                readOnly
                value={container === 'webm' ? 'libvpx-vp9' : videoCodec}
                className="w-full px-3 py-2 text-xs font-mono rounded-lg bg-[#0B0D12] border border-slate-800 text-slate-400"
              />
            </div>
          </div>

          {/* Real job status & progress */}
          {job && (
            <div className="rounded-lg border border-slate-800 bg-[#0B0D12] p-4 space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-200 flex items-center gap-1.5">
                  {job.state === 'running' && (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-400" />
                      Renderizando con FFmpeg...
                    </>
                  )}
                  {job.state === 'verifying' && (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-400" />
                      Verificando archivo final con FFprobe...
                    </>
                  )}
                  {job.state === 'completed' && (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                      Exportación verificada y lista
                    </>
                  )}
                  {job.state === 'failed' && (
                    <>
                      <XCircle className="w-4 h-4 text-red-400" />
                      Error de exportación
                    </>
                  )}
                  {job.state === 'interrupted' && (
                    <>
                      <AlertTriangle className="w-4 h-4 text-amber-400" />
                      Exportación interrumpida por reinicio del servidor
                    </>
                  )}
                  {job.state === 'cancelled' && 'Exportación cancelada de forma segura'}
                </span>

                <span className="font-mono text-slate-400 tabular-nums">
                  {job.progress}% · {(job.elapsedMs / 1000).toFixed(1)}s
                </span>
              </div>

              <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className={`h-full transition-all duration-200 ${
                    job.state === 'failed'
                      ? 'bg-red-500'
                      : job.state === 'interrupted'
                        ? 'bg-amber-500'
                        : job.state === 'completed'
                          ? 'bg-emerald-500'
                          : 'bg-blue-500'
                  }`}
                  style={{ width: `${job.progress}%` }}
                />
              </div>

              {job.error && (
                <p
                  className={`text-xs ${
                    job.state === 'interrupted' ? 'text-amber-300' : 'text-red-400'
                  }`}
                >
                  {job.error}
                </p>
              )}

              {job.state === 'completed' && job.outputUrl && (
                <div className="space-y-3 pt-1">
                  <div className="text-xs text-slate-300 tabular-nums">
                    <p className="font-medium text-emerald-300">
                      {job.outputFilename} ({formatBytes(job.outputSizeBytes ?? 0)})
                    </p>
                    {job.verifiedStreamSummary && (
                      <p className="text-slate-400 font-mono mt-0.5">
                        {job.verifiedStreamSummary}
                      </p>
                    )}
                  </div>

                  <video
                    controls
                    src={job.outputUrl}
                    className="w-full max-h-48 rounded border border-slate-800 bg-black"
                  />

                  <a
                    href={`${job.outputUrl}?download=true`}
                    download={job.outputFilename}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-medium text-white"
                  >
                    <Download className="w-4 h-4" />
                    Descargar archivo exportado
                  </a>
                </div>
              )}

              {job.logs.length > 0 && (
                <details className="text-[11px] text-slate-400">
                  <summary className="cursor-pointer hover:text-slate-200">
                    Registro técnico de FFmpeg ({job.logs.length} líneas)
                  </summary>
                  <pre className="mt-2 p-2 rounded bg-black/60 border border-slate-800 max-h-28 overflow-y-auto whitespace-pre-wrap font-mono text-[10px]">
                    {job.logs.join('\n')}
                  </pre>
                </details>
              )}
            </div>
          )}

          {recentJobs.length > 0 && (
            <details
              open={!job}
              className="rounded-lg border border-slate-800/80 bg-[#0B0D12] p-3 text-xs"
            >
              <summary className="cursor-pointer font-medium text-slate-300 hover:text-white">
                Historial persistido de exportaciones ({recentJobs.length})
              </summary>
              <div className="mt-2.5 space-y-2 max-h-40 overflow-y-auto pr-1">
                {recentJobs.slice(0, 8).map((item) => (
                  <div
                    key={item.jobId}
                    className="flex items-center justify-between gap-2 rounded border border-slate-800/80 bg-[#12161F] px-2.5 py-2"
                  >
                    <div className="min-w-0">
                      <p className="text-xs text-slate-200 truncate">
                        {item.outputFilename ?? item.jobId}
                      </p>
                      <p className="text-[11px] text-slate-500 tabular-nums">
                        {item.state === 'completed' && 'Completada'}
                        {item.state === 'failed' && 'Fallida'}
                        {item.state === 'cancelled' && 'Cancelada'}
                        {item.state === 'interrupted' && 'Interrumpida por reinicio'}
                        {(item.state === 'running' ||
                          item.state === 'verifying' ||
                          item.state === 'queued') &&
                          `En curso (${item.progress}%)`}
                        {item.updatedAt
                          ? ` · ${new Date(item.updatedAt).toLocaleString()}`
                          : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {item.state === 'completed' && item.outputUrl && (
                        <a
                          href={`${item.outputUrl}?download=true`}
                          download={item.outputFilename}
                          className="px-2 py-1 rounded bg-emerald-600/20 border border-emerald-500/40 text-emerald-300 hover:bg-emerald-600/30 text-[11px]"
                        >
                          Descargar
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => setJob(item)}
                        className="px-2 py-1 rounded border border-slate-700 text-slate-300 hover:bg-slate-800 text-[11px] cursor-pointer"
                      >
                        Detalles
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </details>
          )}

          <div className="pt-2 flex items-center justify-end gap-2">
            {isWorking ? (
              <button
                type="button"
                onClick={handleCancel}
                className="px-4 py-2 text-xs font-medium rounded-lg bg-red-600 hover:bg-red-500 text-white cursor-pointer"
              >
                Cancelar exportación
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 cursor-pointer"
                >
                  Cerrar
                </button>
                <button
                  type="submit"
                  disabled={!exportCompatibility.canExport}
                  className="px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 disabled:cursor-not-allowed text-white cursor-pointer"
                >
                  Iniciar exportación real
                </button>
              </>
            )}
          </div>
        </form>
      </div>
    </div>
  );
};

import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArchiveRestore,
  CheckCircle2,
  Clock,
  History,
  Loader2,
  Plus,
  X,
} from 'lucide-react';
import type {
  NarrativeProject,
  ProjectRecoveryInfo,
  ProjectSnapshotReason,
  ProjectSnapshotSummary,
} from '../../core/types';
import {
  createManualSnapshot,
  fetchProjectSnapshots,
  formatBytes,
  formatTimecode,
  restoreProjectVersion,
} from '../api';

interface ProjectVersionsModalProps {
  project: NarrativeProject;
  isDirty: boolean;
  onSaveBeforeSnapshot: () => Promise<void>;
  onRestoredProject: (
    restored: NarrativeProject,
    infoMessage: string
  ) => void;
  onClose: () => void;
}

const REASON_LABELS: Record<ProjectSnapshotReason, { label: string; tone: string }> = {
  manual: {
    label: 'Punto de control',
    tone: 'border-blue-500/40 bg-blue-500/10 text-blue-300',
  },
  save: {
    label: 'Guardado previo',
    tone: 'border-slate-700 bg-slate-800/80 text-slate-300',
  },
  autosave: {
    label: 'Autoguardado',
    tone: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  },
  'pre-restore': {
    label: 'Respaldo pre-restauración',
    tone: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
  },
};

export const ProjectVersionsModal: React.FC<ProjectVersionsModalProps> = ({
  project,
  isDirty,
  onSaveBeforeSnapshot,
  onRestoredProject,
  onClose,
}) => {
  const [snapshots, setSnapshots] = useState<ProjectSnapshotSummary[]>([]);
  const [recovery, setRecovery] = useState<ProjectRecoveryInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadSnapshots = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchProjectSnapshots(project.id);
      setSnapshots(data.snapshots);
      setRecovery(data.recovery);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'No se pudieron cargar las versiones del proyecto.'
      );
    } finally {
      setLoading(false);
    }
  }, [project.id]);

  useEffect(() => {
    void loadSnapshots();
  }, [loadSnapshots]);

  const handleCreateCheckpoint = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setError(null);
    setFeedback(null);
    try {
      if (isDirty) {
        await onSaveBeforeSnapshot();
      }
      await createManualSnapshot(project.id, label.trim() || undefined);
      setLabel('');
      setFeedback('Punto de control guardado en el historial rotativo del proyecto.');
      await loadSnapshots();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear el punto de control.');
    } finally {
      setCreating(false);
    }
  };

  const handleRestore = async (snapshot: ProjectSnapshotSummary) => {
    setRestoringId(snapshot.id);
    setError(null);
    setFeedback(null);
    try {
      const res = await restoreProjectVersion(project.id, snapshot.id);
      const extra = res.preRestoreSnapshot
        ? ' Se guardó automáticamente una copia de respaldo del estado anterior.'
        : '';
      onRestoredProject(
        res.project,
        `Versión del ${new Date(snapshot.createdAt).toLocaleString()} restaurada correctamente.${extra}`
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo restaurar la versión.');
    } finally {
      setRestoringId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="versions-modal-title"
    >
      <div className="w-full max-w-xl rounded-xl border border-slate-800 bg-[#12161F] p-6 max-h-[88vh] flex flex-col">
        <div className="flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <History className="w-5 h-5 text-blue-400" />
            <div>
              <h2 id="versions-modal-title" className="text-base font-semibold text-white">
                Versiones y recuperación del proyecto
              </h2>
              <p className="text-xs text-slate-400">
                Instantáneas rotativas en disco (formato .narrative) con respaldo automático antes de restaurar.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={creating || restoringId !== null}
            onClick={onClose}
            className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
            aria-label="Cerrar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleCreateCheckpoint} className="mt-4 flex items-center gap-2 shrink-0">
          <input
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            maxLength={80}
            placeholder="Etiqueta opcional (ej. Antes de corregir color)"
            className="flex-1 px-3 py-2 text-xs rounded-lg bg-[#0B0D12] border border-slate-700 text-white placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
          />
          <button
            type="submit"
            disabled={creating || restoringId !== null}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-xs font-medium text-white whitespace-nowrap cursor-pointer"
          >
            {creating ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Plus className="w-3.5 h-3.5" />
            )}
            Crear punto de control
          </button>
        </form>

        {recovery && !recovery.mainValid && (
          <div className="mt-3 p-3 rounded-lg border border-red-500/40 bg-red-500/10 text-xs text-red-200 flex items-start gap-2 shrink-0">
            <AlertTriangle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
            <div>
              <p className="font-medium text-red-300">El archivo principal en disco presentó errores</p>
              <p className="text-red-200/80 mt-0.5">
                {recovery.mainError ?? 'Selecciona una instantánea válida para restaurar project.narrative.'}
              </p>
            </div>
          </div>
        )}

        {error && (
          <div className="mt-3 p-2.5 rounded-lg border border-red-500/40 bg-red-500/10 text-xs text-red-300 shrink-0">
            {error}
          </div>
        )}

        {feedback && (
          <div className="mt-3 p-2.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 text-xs text-emerald-300 flex items-center gap-2 shrink-0">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{feedback}</span>
          </div>
        )}

        <div className="mt-4 flex-1 overflow-y-auto space-y-2 pr-1">
          {loading ? (
            <div className="py-10 flex items-center justify-center text-xs text-slate-400 gap-2">
              <Loader2 className="w-4 h-4 animate-spin" />
              Cargando historial de versiones...
            </div>
          ) : snapshots.length === 0 ? (
            <div className="py-10 text-center rounded-lg border border-slate-800/80 bg-[#0B0D12] px-4">
              <Clock className="w-6 h-6 text-slate-500 mx-auto" />
              <p className="mt-2 text-xs font-medium text-slate-300">
                Todavía no hay instantáneas rotativas guardadas
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                Cada guardado explícito, autoguardado periódico o punto de control manual crea automáticamente una versión recuperable.
              </p>
            </div>
          ) : (
            snapshots.map((snap) => {
              const badge = REASON_LABELS[snap.reason] ?? REASON_LABELS.save;
              const isBusy = restoringId === snap.id;
              return (
                <div
                  key={snap.id}
                  className="rounded-lg border border-slate-800 bg-[#0B0D12] p-3 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className={`px-2 py-0.5 rounded border text-[10px] font-medium ${badge.tone}`}
                      >
                        {badge.label}
                      </span>
                      <span className="text-xs font-medium text-slate-200 tabular-nums">
                        {new Date(snap.createdAt).toLocaleString()}
                      </span>
                    </div>
                    {snap.label && (
                      <p className="mt-1 text-xs text-slate-300 truncate">{snap.label}</p>
                    )}
                    <p className="mt-1 text-[11px] text-slate-500 tabular-nums">
                      {snap.clipCount} clips · {snap.mediaCount} medios ·{' '}
                      {formatTimecode(snap.durationSec, project.settings.fps)} ·{' '}
                      {formatBytes(snap.sizeBytes)}
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={restoringId !== null || creating}
                    onClick={() => void handleRestore(snap)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-700 bg-[#141822] hover:bg-slate-800 text-xs font-medium text-slate-200 disabled:opacity-40 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {isBusy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <ArchiveRestore className="w-3.5 h-3.5 text-amber-400" />
                    )}
                    Restaurar
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="mt-4 pt-3 border-t border-slate-800 flex items-center justify-between text-[11px] text-slate-500 shrink-0">
          <span>Se conservan hasta 15 instantáneas rotativas más recientes por proyecto.</span>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-md border border-slate-700 text-xs text-slate-300 hover:bg-slate-800 cursor-pointer"
          >
            Cerrar
          </button>
        </div>
      </div>
    </div>
  );
};

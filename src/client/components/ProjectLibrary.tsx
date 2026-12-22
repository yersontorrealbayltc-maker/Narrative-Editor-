import React, { useState } from 'react';
import {
  Copy,
  Film,
  FolderOpen,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  AlertTriangle,
  X,
} from 'lucide-react';
import { NARRATIVE_FORMAT_VERSION, type AspectRatioPreset, type ProjectSummary } from '../../core/types';
import { formatTimecode } from '../api';

interface ProjectLibraryProps {
  projects: ProjectSummary[];
  loading: boolean;
  ffmpegAvailable: boolean;
  ffmpegVersion: string;
  onCreateProject: (params: {
    name: string;
    description: string;
    aspectRatio: AspectRatioPreset;
    fps: number;
  }) => Promise<void>;
  onOpenProject: (projectId: string, useRecovery?: boolean) => Promise<void>;
  onDuplicateProject: (projectId: string, name: string) => Promise<void>;
  onDeleteProject: (projectId: string) => Promise<void>;
}

export const ProjectLibrary: React.FC<ProjectLibraryProps> = ({
  projects,
  loading,
  ffmpegAvailable,
  ffmpegVersion,
  onCreateProject,
  onOpenProject,
  onDuplicateProject,
  onDeleteProject,
}) => {
  const [search, setSearch] = useState('');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newAspect, setNewAspect] = useState<AspectRatioPreset>('16:9');
  const [newFps, setNewFps] = useState(30);
  const [submitting, setSubmitting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<ProjectSummary | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const filtered = projects.filter((p) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      p.name.toLowerCase().includes(q) ||
      p.description.toLowerCase().includes(q)
    );
  });

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) {
      setLocalError('Escribe un nombre para el proyecto.');
      return;
    }
    setLocalError(null);
    setSubmitting(true);
    try {
      await onCreateProject({
        name: newName.trim(),
        description: newDesc.trim(),
        aspectRatio: newAspect,
        fps: newFps,
      });
      setShowCreateModal(false);
      setNewName('');
      setNewDesc('');
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'No se pudo crear el proyecto.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0B0D12] text-slate-100 flex flex-col">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="border-b border-slate-800/80 bg-[#10131A]">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <span className="text-lg font-semibold tracking-tight text-white whitespace-nowrap shrink-0">
            Narrative Editor
          </span>

          <nav className="hidden md:flex items-center gap-6 text-sm text-slate-400">
            <span className="text-slate-200 font-medium whitespace-nowrap shrink-0">
              Biblioteca de proyectos
            </span>
            <span className="whitespace-nowrap shrink-0 tabular-nums">
              {projects.length} {projects.length === 1 ? 'proyecto' : 'proyectos'}
            </span>
            <span className="whitespace-nowrap shrink-0">
              Formato .narrative v{NARRATIVE_FORMAT_VERSION}
            </span>
          </nav>

          <button
            type="button"
            onClick={() => {
              setLocalError(null);
              setShowCreateModal(true);
            }}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-500 text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Nuevo proyecto
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-6 py-8">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-6 border-b border-slate-800/70">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-white">
              Construye historias audiovisuales con edición no destructiva
            </h1>
            <p className="mt-1.5 text-sm text-slate-400 max-w-2xl">
              Los archivos originales permanecen intactos en disco. Cada proyecto guarda su línea de tiempo, pistas, recortes y copias de recuperación en formato abierto.
            </p>
          </div>

          <div className="relative w-full md:w-72">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar proyectos..."
              aria-label="Buscar proyectos"
              className="w-full pl-9 pr-3 py-2 text-sm bg-[#141821] border border-slate-800 rounded-lg text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
            />
          </div>
        </div>

        {!ffmpegAvailable && (
          <div className="mt-6 p-4 rounded-lg border border-amber-500/40 bg-amber-500/10 text-amber-200 text-sm flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 shrink-0 text-amber-400 mt-0.5" />
            <div>
              <p className="font-medium">Motor FFmpeg no disponible en el servidor</p>
              <p className="text-amber-200/80 mt-0.5">
                La importación avanzada y exportación de video requieren FFmpeg instalado en el sistema ({ffmpegVersion}).
              </p>
            </div>
          </div>
        )}

        {loading ? (
          <div className="mt-8 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {[1, 2, 3].map((n) => (
              <div
                key={n}
                className="h-44 rounded-lg border border-slate-800 bg-[#12151E] animate-pulse"
              />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="mt-12 border border-slate-800/80 bg-[#11141C] rounded-xl p-10 text-center max-w-xl mx-auto">
            <div className="w-12 h-12 rounded-lg bg-slate-800/80 text-slate-300 flex items-center justify-center mx-auto">
              <Film className="w-6 h-6" />
            </div>
            <h2 className="mt-4 text-lg font-medium text-white">
              {projects.length === 0
                ? 'Todavía no hay proyectos guardados'
                : 'Ningún proyecto coincide con la búsqueda'}
            </h2>
            <p className="mt-1.5 text-sm text-slate-400">
              Crea un proyecto nuevo para importar videos, audios o imágenes, editar en multipista y exportar con FFmpeg.
            </p>
            <button
              type="button"
              onClick={() => setShowCreateModal(true)}
              className="mt-5 inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-500 text-white transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Crear primer proyecto
            </button>
          </div>
        ) : (
          <div className="mt-6 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filtered.map((proj) => (
              <article
                key={proj.id}
                className="rounded-xl border border-slate-800 bg-[#12161F] p-5 flex flex-col justify-between hover:border-slate-700 transition-colors"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <h2 className="text-base font-semibold text-white truncate">
                      {proj.name}
                    </h2>
                    <span className="text-xs font-mono text-slate-400 shrink-0 tabular-nums">
                      {proj.settings.aspectRatio}
                    </span>
                  </div>

                  {proj.description && (
                    <p className="mt-1.5 text-xs text-slate-400 line-clamp-2">
                      {proj.description}
                    </p>
                  )}

                  <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400 tabular-nums">
                    <span>
                      {proj.settings.width}×{proj.settings.height}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{proj.settings.fps} fps</span>
                    <span aria-hidden="true">·</span>
                    <span>{proj.mediaCount} medios</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">
                      {formatTimecode(proj.durationSec, proj.settings.fps)}
                    </span>
                  </div>

                  <p className="mt-2 text-xs text-slate-500 tabular-nums">
                    Actualizado: {new Date(proj.updatedAt).toLocaleString()}
                    {typeof proj.snapshotCount === 'number' && proj.snapshotCount > 0 && (
                      <>
                        {' · '}
                        {proj.snapshotCount}{' '}
                        {proj.snapshotCount === 1 ? 'versión' : 'versiones'}
                      </>
                    )}
                  </p>

                  {proj.isCorruptedMain ? (
                    <div className="mt-3 p-2.5 rounded-lg border border-red-500/40 bg-red-500/10 text-xs text-red-200 flex items-center justify-between gap-2">
                      <span>Archivo principal corrupto — copia válida disponible</span>
                      <button
                        type="button"
                        onClick={() => onOpenProject(proj.id, true)}
                        className="inline-flex items-center gap-1 font-medium text-amber-300 hover:text-amber-200 whitespace-nowrap cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        Recuperar
                      </button>
                    </div>
                  ) : (
                    proj.hasRecoveryBackup && (
                      <div className="mt-3 p-2.5 rounded-lg border border-amber-500/30 bg-amber-500/10 text-xs text-amber-200 flex items-center justify-between gap-2">
                        <span>Existe copia de autoguardado más reciente</span>
                        <button
                          type="button"
                          onClick={() => onOpenProject(proj.id, true)}
                          className="inline-flex items-center gap-1 font-medium text-amber-300 hover:text-amber-200 whitespace-nowrap cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          Recuperar
                        </button>
                      </div>
                    )
                  )}
                </div>

                <div className="mt-5 pt-3 border-t border-slate-800/80 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenProject(proj.id, Boolean(proj.isCorruptedMain))}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md text-white transition-colors cursor-pointer ${
                      proj.isCorruptedMain
                        ? 'bg-amber-600 hover:bg-amber-500'
                        : 'bg-blue-600 hover:bg-blue-500'
                    }`}
                  >
                    {proj.isCorruptedMain ? (
                      <>
                        <RotateCcw className="w-3.5 h-3.5" />
                        Recuperar proyecto
                      </>
                    ) : (
                      <>
                        <FolderOpen className="w-3.5 h-3.5" />
                        Abrir editor
                      </>
                    )}
                  </button>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() =>
                        onDuplicateProject(proj.id, `${proj.name} (Copia)`)
                      }
                      title="Duplicar proyecto"
                      aria-label={`Duplicar ${proj.name}`}
                      className="p-2 rounded-md text-slate-400 hover:text-slate-100 hover:bg-slate-800 transition-colors cursor-pointer"
                    >
                      <Copy className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(proj)}
                      title="Eliminar proyecto"
                      aria-label={`Eliminar ${proj.name}`}
                      className="p-2 rounded-md text-slate-400 hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </main>

      {/* Create Project Modal */}
      {showCreateModal && (
        <div
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-project-title"
        >
          <div className="w-full max-w-md rounded-xl border border-slate-800 bg-[#12161F] p-6">
            <div className="flex items-center justify-between">
              <h2 id="create-project-title" className="text-lg font-semibold text-white">
                Nuevo proyecto
              </h2>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="p-1.5 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                aria-label="Cerrar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleCreate} className="mt-4 space-y-4">
              {localError && (
                <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/30 rounded-md px-3 py-2">
                  {localError}
                </p>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Nombre del proyecto
                </label>
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Ej. Documental Episodio 01"
                  className="w-full px-3 py-2 text-sm rounded-lg bg-[#0B0D12] border border-slate-700 text-white focus:outline-none focus:border-blue-500"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Descripción breve (opcional)
                </label>
                <input
                  type="text"
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="Resumen o notas iniciales"
                  className="w-full px-3 py-2 text-sm rounded-lg bg-[#0B0D12] border border-slate-700 text-white focus:outline-none focus:border-blue-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Relación de aspecto
                  </label>
                  <select
                    value={newAspect}
                    onChange={(e) => setNewAspect(e.target.value as AspectRatioPreset)}
                    className="w-full px-3 py-2 text-sm rounded-lg bg-[#0B0D12] border border-slate-700 text-white focus:outline-none focus:border-blue-500"
                  >
                    <option value="16:9">16:9 Horizontal (1920×1080)</option>
                    <option value="9:16">9:16 Vertical (1080×1920)</option>
                    <option value="1:1">1:1 Cuadrado (1080×1080)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-300 mb-1.5">
                    Velocidad (FPS)
                  </label>
                  <select
                    value={newFps}
                    onChange={(e) => setNewFps(Number(e.target.value))}
                    className="w-full px-3 py-2 text-sm rounded-lg bg-[#0B0D12] border border-slate-700 text-white focus:outline-none focus:border-blue-500"
                  >
                    <option value={24}>24 fps (Cine)</option>
                    <option value={25}>25 fps (PAL)</option>
                    <option value={30}>30 fps (Estándar)</option>
                    <option value={60}>60 fps (Fluido)</option>
                  </select>
                </div>
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-500 text-white disabled:opacity-50 cursor-pointer"
                >
                  {submitting ? 'Creando...' : 'Crear proyecto'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {confirmDelete && (
        <div
          className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-sm rounded-xl border border-slate-800 bg-[#12161F] p-6">
            <h2 className="text-base font-semibold text-white">
              Eliminar proyecto
            </h2>
            <p className="mt-2 text-sm text-slate-400">
              ¿Seguro que deseas eliminar <strong className="text-slate-200">{confirmDelete.name}</strong> y sus copias locales? Esta acción no se puede deshacer.
            </p>
            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDelete(null)}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-700 text-slate-300 hover:bg-slate-800 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={async () => {
                  const id = confirmDelete.id;
                  setConfirmDelete(null);
                  await onDeleteProject(id);
                }}
                className="px-4 py-2 text-xs font-medium rounded-lg bg-red-600 hover:bg-red-500 text-white cursor-pointer"
              >
                Eliminar definitivamente
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

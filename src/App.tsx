/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useCallback, useEffect, useState } from 'react';
import type {
  AspectRatioPreset,
  NarrativeProject,
  ProjectSummary,
} from './core/types';
import {
  createProject,
  deleteProject,
  duplicateProject,
  fetchHealth,
  fetchProjects,
  loadProject,
} from './client/api';
import { EditorWorkspace } from './client/components/EditorWorkspace';
import { ProjectLibrary } from './client/components/ProjectLibrary';

export default function App() {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [activeProject, setActiveProject] = useState<NarrativeProject | null>(null);
  const [ffmpegAvailable, setFfmpegAvailable] = useState(true);
  const [ffmpegVersion, setFfmpegVersion] = useState('');
  const [globalError, setGlobalError] = useState<string | null>(null);

  const refreshLibrary = useCallback(async () => {
    setLoadingProjects(true);
    try {
      const [health, list] = await Promise.all([fetchHealth(), fetchProjects()]);
      const envOk =
        health.ffmpegAvailable &&
        health.ffprobeAvailable &&
        (health.meetsMinimumVersion ?? true);
      setFfmpegAvailable(envOk);
      setFfmpegVersion(
        envOk
          ? health.ffmpegVersion
          : (health.issues?.join(' ') || health.ffmpegVersion)
      );
      setProjects(list);
      setGlobalError(null);
    } catch (err) {
      setGlobalError(
        err instanceof Error
          ? err.message
          : 'No se pudo conectar con el servidor de Narrative Editor.'
      );
    } finally {
      setLoadingProjects(false);
    }
  }, []);

  useEffect(() => {
    void refreshLibrary();
  }, [refreshLibrary]);

  const handleCreateProject = async (params: {
    name: string;
    description: string;
    aspectRatio: AspectRatioPreset;
    fps: number;
  }) => {
    const created = await createProject(params);
    setActiveProject(created);
  };

  const handleOpenProject = async (projectId: string, useRecovery = false) => {
    try {
      const loaded = await loadProject(projectId, useRecovery);
      setActiveProject(loaded);
      setGlobalError(null);
    } catch (err) {
      setGlobalError(
        err instanceof Error ? err.message : 'No se pudo abrir el proyecto.'
      );
    }
  };

  const handleDuplicateProject = async (projectId: string, name: string) => {
    await duplicateProject(projectId, name);
    await refreshLibrary();
  };

  const handleDeleteProject = async (projectId: string) => {
    await deleteProject(projectId);
    await refreshLibrary();
  };

  if (activeProject) {
    return (
      <EditorWorkspace
        key={activeProject.id}
        initialProject={activeProject}
        onBackToLibrary={() => {
          setActiveProject(null);
          void refreshLibrary();
        }}
      />
    );
  }

  return (
    <>
      {globalError && (
        <div className="bg-red-500/15 border-b border-red-500/30 px-6 py-2.5 text-xs text-red-200 flex items-center justify-between">
          <span>{globalError}</span>
          <button
            type="button"
            onClick={() => setGlobalError(null)}
            className="underline cursor-pointer"
          >
            Cerrar
          </button>
        </div>
      )}
      <ProjectLibrary
        projects={projects}
        loading={loadingProjects}
        ffmpegAvailable={ffmpegAvailable}
        ffmpegVersion={ffmpegVersion}
        onCreateProject={handleCreateProject}
        onOpenProject={handleOpenProject}
        onDuplicateProject={handleDuplicateProject}
        onDeleteProject={handleDeleteProject}
      />
    </>
  );
}

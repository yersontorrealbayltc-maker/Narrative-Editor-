import React from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Box,
  Check,
  Crosshair,
  Download,
  GitBranch,
  History,
  Monitor,
  Palette,
  Save,
  Sliders,
  Sparkles,
  X,
} from 'lucide-react';
import type { WorkMode } from '../../../core/types';

export type CenterViewTab = 'monitor' | 'color' | 'tracking' | 'mograph' | 'scene3d' | 'audio' | 'nodes';

interface EditorHeaderProps {
  projectName: string;
  formatVersion: string;
  dirty: boolean;
  saving: boolean;
  lastSavedMsg: string;
  workMode: WorkMode;
  centerTab: CenterViewTab;
  errorBanner: string | null;
  infoBanner: string | null;
  onBackToLibrary: () => void;
  onChangeWorkMode: (mode: WorkMode) => void;
  onChangeCenterTab: (tab: CenterViewTab) => void;
  onOpenVersions: () => void;
  onSave: () => void;
  onOpenExport: () => void;
  onDismissError: () => void;
  onDismissInfo: () => void;
}

export const EditorHeader: React.FC<EditorHeaderProps> = ({
  projectName,
  formatVersion,
  dirty,
  saving,
  lastSavedMsg,
  workMode,
  centerTab,
  errorBanner,
  infoBanner,
  onBackToLibrary,
  onChangeWorkMode,
  onChangeCenterTab,
  onOpenVersions,
  onSave,
  onOpenExport,
  onDismissError,
  onDismissInfo,
}) => {
  return (
    <>
      <header className="h-12 px-4 border-b border-slate-800/90 bg-[#10131A] flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBackToLibrary}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs text-slate-300 hover:text-white hover:bg-slate-800 cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Proyectos
          </button>

          <span className="h-4 w-px bg-slate-800" aria-hidden="true" />

          <h1 className="text-sm font-semibold text-white truncate">{projectName}</h1>

          <span className="text-xs text-slate-500 whitespace-nowrap shrink-0 tabular-nums hidden xl:inline">
            {dirty ? 'Cambios sin guardar' : lastSavedMsg}
          </span>
        </div>

        <div
          className="flex items-center gap-1 p-1 rounded-lg bg-[#0B0D12] border border-slate-800 shrink-0"
          role="tablist"
          aria-label="Modo de trabajo"
        >
          {(
            [
              ['simple', 'Principiantes'],
              ['creator', 'Creadores'],
              ['pro', 'Profesional'],
            ] as Array<[WorkMode, string]>
          ).map(([m, label]) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={workMode === m}
              onClick={() => onChangeWorkMode(m)}
              className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                workMode === m
                  ? 'bg-blue-600 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenVersions}
            title="Versiones e instantáneas de recuperación"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium border border-slate-700 bg-[#141822] text-slate-300 hover:bg-slate-800 hover:text-white transition-colors cursor-pointer"
          >
            <History className="w-3.5 h-3.5" />
            Versiones
          </button>

          <button
            type="button"
            disabled={saving}
            onClick={onSave}
            title="Guardar proyecto (Ctrl+S)"
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium border transition-colors cursor-pointer ${
              dirty
                ? 'border-blue-500/60 bg-blue-600/20 text-blue-200 hover:bg-blue-600/30'
                : 'border-slate-700 bg-[#141822] text-slate-300 hover:bg-slate-800'
            }`}
          >
            {dirty ? (
              <Save className="w-3.5 h-3.5" />
            ) : (
              <Check className="w-3.5 h-3.5 text-emerald-400" />
            )}
            {saving ? 'Guardando...' : 'Guardar'}
          </button>

          <button
            type="button"
            onClick={onOpenExport}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-medium bg-blue-600 hover:bg-blue-500 text-white transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Exportar video
          </button>
        </div>
      </header>

      {workMode !== 'simple' && (
        <div className="h-8 px-4 border-b border-slate-800/70 bg-[#0D1017] flex items-center justify-between text-xs shrink-0">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onChangeCenterTab('monitor')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs cursor-pointer ${
                centerTab === 'monitor'
                  ? 'bg-slate-800 text-white font-medium'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Monitor className="w-3.5 h-3.5" />
              Monitor 2D
            </button>

            <button
              type="button"
              onClick={() => onChangeCenterTab('color')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs cursor-pointer ${
                centerTab === 'color'
                  ? 'bg-slate-800 text-amber-300 font-medium'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Palette className="w-3.5 h-3.5" />
              Color Pro
            </button>

            <button
              type="button"
              onClick={() => onChangeCenterTab('tracking')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs cursor-pointer ${
                centerTab === 'tracking'
                  ? 'bg-slate-800 text-fuchsia-300 font-medium'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Crosshair className="w-3.5 h-3.5" />
              Máscaras &amp; Tracking
            </button>

            <button
              type="button"
              onClick={() => onChangeCenterTab('mograph')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs cursor-pointer ${
                centerTab === 'mograph'
                  ? 'bg-slate-800 text-sky-300 font-medium'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              Motion &amp; VFX
            </button>

            <button
              type="button"
              onClick={() => onChangeCenterTab('scene3d')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs cursor-pointer ${
                centerTab === 'scene3d'
                  ? 'bg-slate-800 text-cyan-300 font-medium'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Box className="w-3.5 h-3.5" />
              Estudio 3D &amp; Foto-a-3D
            </button>

            <button
              type="button"
              onClick={() => onChangeCenterTab('audio')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs cursor-pointer ${
                centerTab === 'audio'
                  ? 'bg-slate-800 text-emerald-300 font-medium'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Sliders className="w-3.5 h-3.5" />
              Mezclador Audio
            </button>

            {workMode === 'pro' && (
              <button
                type="button"
                onClick={() => onChangeCenterTab('nodes')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs cursor-pointer ${
                  centerTab === 'nodes'
                    ? 'bg-slate-800 text-violet-300 font-medium'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <GitBranch className="w-3.5 h-3.5" />
                Compositor por Nodos
              </button>
            )}
          </div>

          <span className="text-[11px] text-slate-500 hidden md:inline">
            Formato único .narrative v{formatVersion}
          </span>
        </div>
      )}

      {errorBanner && (
        <div className="px-4 py-2 bg-red-500/15 border-b border-red-500/30 text-xs text-red-200 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
            <span>{errorBanner}</span>
          </div>
          <button
            type="button"
            onClick={onDismissError}
            className="p-0.5 text-red-300 hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {infoBanner && (
        <div className="px-4 py-2 bg-blue-500/15 border-b border-blue-500/30 text-xs text-blue-200 flex items-center justify-between gap-2 shrink-0">
          <span>{infoBanner}</span>
          <button
            type="button"
            onClick={onDismissInfo}
            className="p-0.5 text-blue-300 hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </>
  );
};

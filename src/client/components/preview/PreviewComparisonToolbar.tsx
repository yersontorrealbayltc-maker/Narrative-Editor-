import React from 'react';
import {
  Activity,
  Columns2,
  EyeOff,
  Grid,
  HardDrive,
  Layers,
  PlayCircle,
  Sliders,
  Trash2,
  XCircle,
} from 'lucide-react';
import { PREVIEW_COMPARISON_MODES } from '../../../core/preview/abComparison';
import type { BackgroundRenderProgress } from '../../../core/preview/renderScheduler';
import type {
  PreviewComparisonMode,
  PreviewDiskCacheStats,
  PreviewMemoryCacheStats,
  PreviewQuality,
  WorkMode,
} from '../../../core/types';
import { formatBytes } from '../../api';

interface PreviewComparisonToolbarProps {
  width: number;
  height: number;
  renderWidth: number;
  renderHeight: number;
  fps: number;
  workMode: WorkMode;
  nodeGraphEnabled: boolean;
  comparisonMode: PreviewComparisonMode;
  onChangeComparisonMode: (mode: PreviewComparisonMode) => void;
  useProxiesInPreview: boolean;
  hasAnyProxy: boolean;
  activeProxyCount: number;
  onToggleUseProxies: (enabled: boolean) => void;
  showScopes: boolean;
  onToggleShowScopes: () => void;
  showSafeZones: boolean;
  onToggleShowSafeZones: () => void;
  previewQuality: PreviewQuality;
  onChangePreviewQuality: (q: PreviewQuality) => void;
  bgRenderProgress: BackgroundRenderProgress;
  canBackgroundPrerender: boolean;
  onStartBackgroundPrerender: () => void;
  onCancelBackgroundPrerender: () => void;
  memoryCacheStats: PreviewMemoryCacheStats;
  diskCacheStats: PreviewDiskCacheStats | null;
  onClearPreviewCache: () => void;
}

export const PreviewComparisonToolbar: React.FC<PreviewComparisonToolbarProps> = ({
  width,
  height,
  renderWidth,
  renderHeight,
  fps,
  workMode,
  nodeGraphEnabled,
  comparisonMode,
  onChangeComparisonMode,
  useProxiesInPreview,
  hasAnyProxy,
  activeProxyCount,
  onToggleUseProxies,
  showScopes,
  onToggleShowScopes,
  showSafeZones,
  onToggleShowSafeZones,
  previewQuality,
  onChangePreviewQuality,
  bgRenderProgress,
  canBackgroundPrerender,
  onStartBackgroundPrerender,
  onCancelBackgroundPrerender,
  memoryCacheStats,
  diskCacheStats,
  onClearPreviewCache,
}) => {
  const isComparing = comparisonMode !== 'off';
  const totalCachedFrames = memoryCacheStats.entries + (diskCacheStats?.entries ?? 0);
  const cacheTooltip = [
    `Caché RAM: ${memoryCacheStats.entries} fr (${formatBytes(memoryCacheStats.memoryBytesUsed)} / ${formatBytes(memoryCacheStats.maxMemoryBytes)}) · Aciertos ${memoryCacheStats.hits}`,
    diskCacheStats
      ? `Caché disco: ${diskCacheStats.entries} fr (${formatBytes(diskCacheStats.totalBytes)} / ${formatBytes(diskCacheStats.maxBytes)})`
      : 'Caché disco: pendiente',
  ].join('\n');

  return (
    <div className="h-9 px-3 border-b border-slate-800/80 flex items-center justify-between text-xs text-slate-400 gap-2 overflow-x-auto">
      <div className="flex items-center gap-2 tabular-nums shrink-0">
        <span className="font-medium text-slate-200">Monitor de programa</span>
        <span aria-hidden="true">·</span>
        <span title={`Proyecto ${width}×${height} · Render activo ${renderWidth}×${renderHeight}`}>
          {renderWidth}×{renderHeight}
        </span>
        <span aria-hidden="true">·</span>
        <span>{fps} fps</span>
        {useProxiesInPreview && activeProxyCount > 0 && (
          <>
            <span aria-hidden="true">·</span>
            <span className="text-emerald-400">Proxy ({activeProxyCount})</span>
          </>
        )}
        {nodeGraphEnabled && comparisonMode !== 'bypass' && (
          <>
            <span aria-hidden="true">·</span>
            <span className="text-violet-300">DAG</span>
          </>
        )}
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {/* Unified A/B Comparison Controls */}
        {workMode === 'simple' ? (
          <div className="inline-flex items-center rounded border border-slate-800 bg-[#141821] overflow-hidden">
            <button
              type="button"
              onClick={() =>
                onChangeComparisonMode(comparisonMode === 'bypass' ? 'off' : 'bypass')
              }
              title="Alternar Antes (sin efectos) vs Después"
              className={`inline-flex items-center gap-1 px-2 py-1 text-xs transition-colors cursor-pointer ${
                comparisonMode === 'bypass'
                  ? 'bg-amber-500/20 text-amber-300'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800'
              }`}
            >
              {comparisonMode === 'bypass' ? (
                <EyeOff className="w-3.5 h-3.5" />
              ) : (
                <Sliders className="w-3.5 h-3.5 text-blue-400" />
              )}
              <span>{comparisonMode === 'bypass' ? 'Antes' : 'A/B'}</span>
            </button>
            <button
              type="button"
              onClick={() =>
                onChangeComparisonMode(
                  comparisonMode === 'split_vertical' ? 'off' : 'split_vertical'
                )
              }
              title="Vista dividida A | B interactiva"
              className={`inline-flex items-center gap-1 px-2 py-1 text-xs border-l border-slate-800 transition-colors cursor-pointer ${
                comparisonMode === 'split_vertical'
                  ? 'bg-blue-600/25 text-blue-200'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800'
              }`}
            >
              <Columns2 className="w-3.5 h-3.5" />
            </button>
          </div>
        ) : (
          <div className="inline-flex items-center gap-1">
            <Columns2
              className={`w-3.5 h-3.5 ${isComparing ? 'text-amber-300' : 'text-slate-500'}`}
            />
            <select
              aria-label="Modo de comparación A/B"
              title="Comparación A/B unificada (Antes sin efectos vs Después procesado)"
              value={comparisonMode}
              onChange={(e) => onChangeComparisonMode(e.target.value as PreviewComparisonMode)}
              className={`border rounded px-1.5 py-1 text-xs focus:outline-none cursor-pointer ${
                isComparing
                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-200'
                  : 'bg-[#141821] border-slate-800 text-slate-300 focus:border-blue-500'
              }`}
            >
              {PREVIEW_COMPARISON_MODES.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Background Pre-render + Cancel */}
        {bgRenderProgress.running ? (
          <button
            type="button"
            onClick={onCancelBackgroundPrerender}
            title="Cancelar pre-renderizado en segundo plano"
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs bg-amber-500/15 border border-amber-500/40 text-amber-200 hover:bg-amber-500/25 cursor-pointer tabular-nums"
          >
            <XCircle className="w-3.5 h-3.5" />
            <span>
              Pre-render {bgRenderProgress.completed + bgRenderProgress.skipped}/
              {bgRenderProgress.total}
            </span>
          </button>
        ) : (
          <button
            type="button"
            disabled={!canBackgroundPrerender}
            onClick={onStartBackgroundPrerender}
            title="Pre-renderizar tramo en segundo plano (caché RAM + disco con FFmpeg exacto)"
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs text-slate-300 hover:text-white hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
          >
            <PlayCircle className="w-3.5 h-3.5 text-sky-400" />
            <span className="hidden lg:inline">Pre-render</span>
          </button>
        )}

        {/* RAM + Disk Cache indicator & clear button */}
        <button
          type="button"
          onClick={onClearPreviewCache}
          title={`${cacheTooltip}\nHaz clic para vaciar la caché de previsualización (RAM + disco)`}
          className="inline-flex items-center gap-1 px-2 py-1 rounded text-xs text-slate-400 hover:text-slate-200 hover:bg-slate-800 cursor-pointer tabular-nums"
        >
          <HardDrive className="w-3.5 h-3.5 text-slate-400" />
          <span className="hidden xl:inline">
            {diskCacheStats ? formatBytes(diskCacheStats.totalBytes) : '0 B'}
          </span>
          {totalCachedFrames > 0 && <Trash2 className="w-3 h-3 text-slate-500" />}
        </button>

        <label
          title="Usar copias ligeras (proxies) en la vista previa; la exportación final siempre usa los originales"
          className="inline-flex items-center gap-1.5 px-1.5 py-1 rounded text-xs text-slate-300 hover:bg-slate-800 cursor-pointer"
        >
          <input
            type="checkbox"
            checked={useProxiesInPreview}
            onChange={(e) => onToggleUseProxies(e.target.checked)}
            className="accent-emerald-500"
          />
          <Layers className="w-3.5 h-3.5 text-emerald-400" />
          <span>Proxies{hasAnyProxy ? ` (${activeProxyCount})` : ''}</span>
        </label>

        {workMode === 'pro' && (
          <button
            type="button"
            onClick={onToggleShowScopes}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded text-xs transition-colors cursor-pointer ${
              showScopes
                ? 'bg-violet-600/20 text-violet-300 border border-violet-500/40'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            Scopes
          </button>
        )}

        <button
          type="button"
          onClick={onToggleShowSafeZones}
          title="Mostrar guías de zonas seguras (80% / 90%)"
          className={`inline-flex items-center gap-1 px-2 py-1 rounded text-xs transition-colors cursor-pointer ${
            showSafeZones
              ? 'bg-blue-600/20 text-blue-300 border border-blue-500/40'
              : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
          }`}
        >
          <Grid className="w-3.5 h-3.5" />
          <span className="hidden md:inline">Guías</span>
        </button>

        <select
          aria-label="Calidad de previsualización"
          value={previewQuality}
          onChange={(e) => onChangePreviewQuality(e.target.value as PreviewQuality)}
          className="bg-[#141821] border border-slate-800 rounded px-2 py-1 text-xs text-slate-300 focus:outline-none focus:border-blue-500"
        >
          <option value="full">Vista 100%</option>
          <option value="threeQuarter">Vista 75% (Equilibrada)</option>
          <option value="half">Vista 50% (Ligera)</option>
          <option value="quarter">Vista 25% (4 GB RAM)</option>
        </select>
      </div>
    </div>
  );
};

export const ComparisonBypassBadge: React.FC<{ mode: PreviewComparisonMode }> = ({ mode }) => {
  if (mode === 'off') return null;
  if (mode === 'bypass') {
    return (
      <div className="absolute top-2 left-2 px-2 py-0.5 rounded bg-amber-500/90 text-black text-[10px] font-semibold pointer-events-none">
        ANTES (SIN EFECTOS)
      </div>
    );
  }
  if (mode === 'split_vertical' || mode === 'side_by_side') {
    return (
      <>
        <div className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-black/75 border border-slate-700 text-amber-300 text-[10px] font-semibold pointer-events-none">
          ANTES
        </div>
        <div className="absolute top-2 right-2 px-1.5 py-0.5 rounded bg-black/75 border border-slate-700 text-sky-300 text-[10px] font-semibold pointer-events-none">
          DESPUÉS
        </div>
      </>
    );
  }
  return (
    <>
      <div className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-black/75 border border-slate-700 text-amber-300 text-[10px] font-semibold pointer-events-none">
        ANTES
      </div>
      <div className="absolute bottom-2 left-2 px-1.5 py-0.5 rounded bg-black/75 border border-slate-700 text-sky-300 text-[10px] font-semibold pointer-events-none">
        DESPUÉS
      </div>
    </>
  );
};

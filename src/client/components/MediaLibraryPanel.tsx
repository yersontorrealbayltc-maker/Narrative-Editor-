import React, { useRef, useState } from 'react';
import {
  FileAudio,
  Film,
  Image as ImageIcon,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  Type,
  Upload,
} from 'lucide-react';
import type { MediaAsset, ProxyQuality, ProxyResolution } from '../../core/types';
import { formatBytes, getProjectFileUrl } from '../api';

interface MediaLibraryPanelProps {
  projectId: string;
  media: MediaAsset[];
  selectedMediaId: string | null;
  uploading: boolean;
  proxyBusyIds: string[];
  proxyResolution: ProxyResolution;
  proxyQuality: ProxyQuality;
  onChangeProxySettings: (resolution: ProxyResolution, quality: ProxyQuality) => void;
  onUploadFiles: (files: FileList | File[]) => Promise<void>;
  onGenerateCalibrationClip: () => Promise<void>;
  onAddAssetToTimeline: (asset: MediaAsset) => void;
  onAddTextToTimeline: () => void;
  onSelectMedia: (asset: MediaAsset) => void;
  onDeleteMedia: (asset: MediaAsset) => Promise<void>;
  onGenerateProxy: (asset: MediaAsset) => Promise<void>;
  onDeleteProxy: (asset: MediaAsset) => Promise<void>;
}

export const MediaLibraryPanel: React.FC<MediaLibraryPanelProps> = ({
  projectId,
  media,
  selectedMediaId,
  uploading,
  proxyBusyIds,
  proxyResolution,
  proxyQuality,
  onChangeProxySettings,
  onUploadFiles,
  onGenerateCalibrationClip,
  onAddAssetToTimeline,
  onAddTextToTimeline,
  onSelectMedia,
  onDeleteMedia,
  onGenerateProxy,
  onDeleteProxy,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const kindIcon = (kind: MediaAsset['kind']) => {
    if (kind === 'video') return <Film className="w-4 h-4 text-blue-400" />;
    if (kind === 'audio') return <FileAudio className="w-4 h-4 text-emerald-400" />;
    return <ImageIcon className="w-4 h-4 text-amber-400" />;
  };

  return (
    <aside
      className="w-72 shrink-0 bg-[#10131A] border-r border-slate-800/80 flex flex-col min-h-0"
      aria-label="Biblioteca de medios"
    >
      <div className="h-9 px-3 border-b border-slate-800/80 flex items-center justify-between">
        <span className="text-xs font-medium text-slate-200">Biblioteca de medios</span>
        <span className="text-xs text-slate-500 tabular-nums">{media.length}</span>
      </div>

      {/* Action buttons */}
      <div className="p-3 border-b border-slate-800/80 space-y-2">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".mp4,.mov,.mkv,.avi,.webm,.wav,.mp3,.aac,.m4a,.ogg,.png,.jpg,.jpeg,.webp"
          className="hidden"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              void onUploadFiles(e.target.files);
              e.target.value = '';
            }
          }}
        />

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            if (e.dataTransfer.files.length > 0) {
              void onUploadFiles(e.dataTransfer.files);
            }
          }}
          className={`rounded-lg border border-dashed p-3 text-center transition-colors ${
            dragOver
              ? 'border-blue-500 bg-blue-500/10'
              : 'border-slate-700 bg-[#0D1017] hover:border-slate-600'
          }`}
        >
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-1.5 rounded-md bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white disabled:opacity-50 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            {uploading ? 'Importando y analizando...' : 'Importar medios'}
          </button>
          <p className="mt-1.5 text-[11px] text-slate-500">
            MP4, MOV, MKV, WAV, MP3, PNG, JPG
          </p>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={onAddTextToTimeline}
            className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-700 bg-[#141822] hover:bg-slate-800 text-xs text-slate-200 cursor-pointer"
          >
            <Type className="w-3.5 h-3.5 text-violet-400" />
            Añadir texto
          </button>

          <button
            type="button"
            disabled={uploading}
            onClick={() => void onGenerateCalibrationClip()}
            title="Generar clip de video y audio real de prueba con FFmpeg"
            className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-700 bg-[#141822] hover:bg-slate-800 text-xs text-slate-200 disabled:opacity-50 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5 text-amber-400" />
            Clip prueba
          </button>
        </div>

        {/* Proxy configuration */}
        <div className="pt-1 border-t border-slate-800/70 grid grid-cols-2 gap-1.5">
          <div>
            <label className="block text-[10px] text-slate-500 mb-0.5">
              Resolución proxy
            </label>
            <select
              aria-label="Resolución de proxy"
              value={proxyResolution}
              onChange={(e) =>
                onChangeProxySettings(e.target.value as ProxyResolution, proxyQuality)
              }
              className="w-full px-1.5 py-1 rounded bg-[#0B0D12] border border-slate-800 text-[11px] text-slate-300"
            >
              <option value="360p">360p (Ultra ligero)</option>
              <option value="540p">540p (Estándar)</option>
              <option value="720p">720p (Detalle)</option>
            </select>
          </div>
          <div>
            <label className="block text-[10px] text-slate-500 mb-0.5">
              Calidad proxy
            </label>
            <select
              aria-label="Calidad de proxy"
              value={proxyQuality}
              onChange={(e) =>
                onChangeProxySettings(proxyResolution, e.target.value as ProxyQuality)
              }
              className="w-full px-1.5 py-1 rounded bg-[#0B0D12] border border-slate-800 text-[11px] text-slate-300"
            >
              <option value="fast">Rápida (CRF 30)</option>
              <option value="balanced">Equilibrada (CRF 24)</option>
            </select>
          </div>
        </div>
      </div>

      {/* Media list */}
      <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
        {media.length === 0 ? (
          <div className="py-8 px-3 text-center text-xs text-slate-500">
            Importa videos, audios o imágenes reales. Todos los archivos se verifican con FFprobe antes de añadirse.
          </div>
        ) : (
          media.map((asset) => {
            const selected = asset.id === selectedMediaId;
            const isProxyBusy = proxyBusyIds.includes(asset.id);
            const hasProxyReady =
              asset.kind === 'video' &&
              Boolean(asset.proxyRelativePath) &&
              asset.proxyStatus !== 'invalid';
            const hasInvalidProxy =
              asset.kind === 'video' && asset.proxyStatus === 'invalid';

            return (
              <div
                key={asset.id}
                onClick={() => onSelectMedia(asset)}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData('application/x-narrative-media-id', asset.id);
                }}
                className={`group rounded-lg border p-2 transition-colors cursor-pointer ${
                  selected
                    ? 'border-blue-500/70 bg-blue-500/10'
                    : 'border-slate-800 bg-[#141821] hover:border-slate-700'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  <div className="w-14 h-10 rounded bg-black/70 border border-slate-800 shrink-0 overflow-hidden flex items-center justify-center">
                    {asset.thumbnailRelativePath ? (
                      <img
                        src={getProjectFileUrl(projectId, asset.thumbnailRelativePath)}
                        alt={asset.name}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      kindIcon(asset.kind)
                    )}
                  </div>

                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium text-slate-200 truncate">
                      {asset.name}
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-400 tabular-nums truncate">
                      {asset.width && asset.height
                        ? `${asset.width}×${asset.height} · `
                        : ''}
                      {asset.durationSec.toFixed(1)}s · {formatBytes(asset.sizeBytes)}
                    </p>
                    {asset.kind === 'video' && (
                      <p
                        className={`mt-0.5 text-[10px] font-mono truncate ${
                          hasInvalidProxy
                            ? 'text-amber-400'
                            : hasProxyReady
                              ? 'text-emerald-400'
                              : 'text-slate-500'
                        }`}
                      >
                        {hasInvalidProxy
                          ? 'Proxy faltante/inválido (usando original)'
                          : hasProxyReady
                            ? `Proxy ${asset.proxyResolution ?? '540p'} listo`
                            : 'Sin proxy (solo original)'}
                      </p>
                    )}
                  </div>
                </div>

                <div className="mt-2 flex items-center justify-between gap-1">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onAddAssetToTimeline(asset);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-blue-600 text-[11px] font-medium text-slate-200 hover:text-white transition-colors cursor-pointer"
                    >
                      <Plus className="w-3 h-3" />
                      Timeline
                    </button>

                    {asset.kind === 'video' && (
                      <button
                        type="button"
                        disabled={isProxyBusy}
                        onClick={(e) => {
                          e.stopPropagation();
                          void onGenerateProxy(asset);
                        }}
                        title={
                          hasProxyReady || hasInvalidProxy
                            ? 'Regenerar proxy sin tocar el archivo original'
                            : 'Generar proxy ligero con FFmpeg'
                        }
                        className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 bg-[#10131A] hover:bg-slate-800 text-[11px] text-slate-300 disabled:opacity-50 cursor-pointer"
                      >
                        {isProxyBusy ? (
                          <Loader2 className="w-3 h-3 animate-spin text-emerald-400" />
                        ) : hasProxyReady || hasInvalidProxy ? (
                          <RefreshCw className="w-3 h-3 text-emerald-400" />
                        ) : (
                          <Layers className="w-3 h-3 text-emerald-400" />
                        )}
                        {isProxyBusy
                          ? 'Generando...'
                          : hasProxyReady || hasInvalidProxy
                            ? 'Regenerar'
                            : 'Proxy'}
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-0.5">
                    {asset.kind === 'video' && asset.proxyRelativePath && !isProxyBusy && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void onDeleteProxy(asset);
                        }}
                        title="Eliminar solo el proxy (mantiene original)"
                        className="px-1.5 py-1 rounded text-[10px] text-slate-500 hover:text-amber-300 hover:bg-amber-500/10 cursor-pointer"
                      >
                        Sin proxy
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void onDeleteMedia(asset);
                      }}
                      title="Eliminar del proyecto"
                      aria-label={`Eliminar ${asset.name}`}
                      className="p-1 rounded text-slate-500 hover:text-red-400 hover:bg-red-500/10 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
};

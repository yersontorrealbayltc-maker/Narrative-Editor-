import React from 'react';
import type { MediaAsset, TimelineTrack, WorkMode } from '../../../core/types';
import { formatBytes } from '../../api';

interface TrackPropertiesPanelProps {
  workMode: WorkMode;
  track: TimelineTrack;
  onUpdateTrack: (trackId: string, patch: Partial<TimelineTrack>, label: string) => void;
}

const TRACK_COLOR_SWATCHES = [
  '#3B82F6',
  '#10B981',
  '#8B5CF6',
  '#F59E0B',
  '#EC4899',
  '#EF4444',
  '#06B6D4',
  '#64748B',
];

export const TrackPropertiesPanel: React.FC<TrackPropertiesPanelProps> = ({
  track,
  onUpdateTrack,
}) => {
  const heightPx = track.heightPx ?? 56;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between text-[11px] text-slate-400">
        <span className="font-medium">Pista seleccionada</span>
        <span className="font-mono uppercase text-[10px] text-slate-500">{track.type}</span>
      </div>
      <input
        type="text"
        value={track.name}
        onChange={(e) => onUpdateTrack(track.id, { name: e.target.value }, 'Renombrar pista')}
        className="w-full px-2.5 py-1.5 rounded bg-[#0B0D12] border border-slate-700 text-slate-100"
      />
      {(track.type === 'video' || track.type === 'audio') && (
        <div>
          <div className="flex justify-between text-[11px] text-slate-400 mb-1 tabular-nums">
            <span>Volumen de pista</span>
            <span className="font-mono">{Math.round(track.volume * 100)}%</span>
          </div>
          <input
            type="range"
            min={0}
            max={2}
            step={0.05}
            value={track.volume}
            onChange={(e) =>
              onUpdateTrack(
                track.id,
                { volume: Number(e.target.value) },
                'Ajustar volumen de pista'
              )
            }
            className="w-full accent-blue-500"
          />
        </div>
      )}

      <div className="space-y-2">
        <div>
          <label className="block text-[11px] text-slate-400 mb-1">Etiqueta de color</label>
          <div className="flex items-center gap-1.5">
            <input
              type="color"
              value={track.colorTag ?? '#3B82F6'}
              onChange={(e) =>
                onUpdateTrack(
                  track.id,
                  { colorTag: e.target.value },
                  'Cambiar color de pista'
                )
              }
              className="w-8 h-7 rounded bg-[#0B0D12] border border-slate-700 cursor-pointer shrink-0"
            />
            <div className="flex flex-wrap gap-1">
              {TRACK_COLOR_SWATCHES.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  title={`Color ${hex}`}
                  onClick={() =>
                    onUpdateTrack(track.id, { colorTag: hex }, 'Cambiar color de pista')
                  }
                  style={{ backgroundColor: hex }}
                  className={`w-4 h-4 rounded-sm cursor-pointer border ${
                    track.colorTag?.toLowerCase() === hex.toLowerCase()
                      ? 'border-white scale-110'
                      : 'border-slate-700/70'
                  }`}
                />
              ))}
            </div>
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1 tabular-nums">
            <label htmlFor={`track-height-${track.id}`}>Altura de pista</label>
            <span className="font-mono">{heightPx}px</span>
          </div>
          <div className="grid grid-cols-4 gap-1 mb-1.5">
            {[
              { label: 'S', px: 44 },
              { label: 'M', px: 56 },
              { label: 'L', px: 84 },
              { label: 'XL', px: 112 },
            ].map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() =>
                  onUpdateTrack(
                    track.id,
                    { heightPx: preset.px },
                    'Cambiar altura de pista'
                  )
                }
                className={`py-1 rounded text-[11px] border cursor-pointer ${
                  heightPx === preset.px
                    ? 'border-blue-500 bg-blue-500/20 text-blue-200'
                    : 'border-slate-800 bg-[#0B0D12] text-slate-400 hover:text-slate-200'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <input
            id={`track-height-${track.id}`}
            type="range"
            min={36}
            max={160}
            step={2}
            value={heightPx}
            onChange={(e) =>
              onUpdateTrack(
                track.id,
                { heightPx: Number(e.target.value) },
                'Cambiar altura de pista'
              )
            }
            className="w-full accent-blue-500"
          />
        </div>
      </div>

      <div>
        <label className="block text-[11px] text-slate-400 mb-1">
          Grupo de pistas (para colapsar / expandir)
        </label>
        <input
          type="text"
          placeholder="Ej. Voces, B-Roll, VFX..."
          value={track.groupName ?? ''}
          onChange={(e) => {
            const name = e.target.value;
            const normalizedId = name.trim()
              ? `grp_${name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_')}`
              : undefined;
            onUpdateTrack(
              track.id,
              {
                groupName: name || undefined,
                groupId: normalizedId,
                groupCollapsed: false,
              },
              'Agrupar pista'
            );
          }}
          className="w-full px-2.5 py-1.5 rounded bg-[#0B0D12] border border-slate-700 text-slate-100"
        />
      </div>
    </div>
  );
};

interface MediaMetadataPanelProps {
  media: MediaAsset;
}

export const MediaMetadataPanel: React.FC<MediaMetadataPanelProps> = ({ media }) => {
  return (
    <div className="space-y-2.5">
      <p className="text-[11px] font-medium text-slate-400">
        Metadatos FFprobe verificados
      </p>
      <div className="p-2.5 rounded-lg bg-[#141821] border border-slate-800 space-y-1.5 text-[11px] tabular-nums">
        <div className="flex justify-between gap-2">
          <span className="text-slate-500">Nombre</span>
          <span className="text-slate-200 truncate">{media.name}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span className="text-slate-500">Tipo</span>
          <span className="text-slate-200">{media.kind}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span className="text-slate-500">Duración</span>
          <span className="font-mono text-slate-200">{media.durationSec.toFixed(2)}s</span>
        </div>
        <div className="flex justify-between gap-2">
          <span className="text-slate-500">Tamaño</span>
          <span className="font-mono text-slate-200">{formatBytes(media.sizeBytes)}</span>
        </div>
        {media.width && media.height && (
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Resolución</span>
            <span className="font-mono text-slate-200">
              {media.width}×{media.height}
            </span>
          </div>
        )}
        {media.fps && (
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">FPS</span>
            <span className="font-mono text-slate-200">{media.fps}</span>
          </div>
        )}
        {media.videoCodec && (
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Códec video</span>
            <span className="font-mono text-slate-200">{media.videoCodec}</span>
          </div>
        )}
        {media.audioCodec && (
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">Códec audio</span>
            <span className="font-mono text-slate-200">{media.audioCodec}</span>
          </div>
        )}
        {media.kind === 'video' && (
          <div className="flex justify-between gap-2 pt-1 border-t border-slate-800/80">
            <span className="text-slate-500">Proxy</span>
            <span
              className={`font-mono ${
                media.proxyStatus === 'invalid'
                  ? 'text-amber-400'
                  : media.proxyStatus === 'ready'
                    ? 'text-emerald-400'
                    : 'text-slate-400'
              }`}
            >
              {media.proxyStatus === 'ready'
                ? `${media.proxyResolution ?? '540p'} (${media.proxyWidth ?? '?'}×${media.proxyHeight ?? '?'})`
                : media.proxyStatus === 'invalid'
                  ? 'Inválido/Faltante'
                  : 'Sin proxy'}
            </span>
          </div>
        )}
      </div>
    </div>
  );
};

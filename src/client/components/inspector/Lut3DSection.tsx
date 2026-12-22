import React, { useState } from 'react';
import { BUILTIN_LUT_PRESETS, isBuiltinLutPresetId } from '../../../core/color/cubeLut';
import type { ColorCorrection, Lut3DConfig } from '../../../core/types';
import { uploadProjectLut } from '../../api';

interface Lut3DSectionProps {
  projectId?: string;
  clipId: string;
  colorCorrection: ColorCorrection;
  onApplyLut: (nextLut: Lut3DConfig | undefined, label: string) => void;
}

export const Lut3DSection: React.FC<Lut3DSectionProps> = ({
  projectId,
  clipId,
  colorCorrection,
  onApplyLut,
}) => {
  const [lutUploading, setLutUploading] = useState(false);
  const [lutError, setLutError] = useState<string | null>(null);

  const activeLut = colorCorrection.lut3d;
  const selectVal = !activeLut
    ? 'none'
    : activeLut.source === 'preset' && isBuiltinLutPresetId(activeLut.presetId)
      ? `preset:${activeLut.presetId}`
      : 'custom';

  return (
    <div className="pt-2 border-t border-slate-800/70 space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-slate-300">LUT 3D (.cube)</span>
        {projectId && (
          <label className="text-[10px] text-blue-300 hover:text-blue-200 cursor-pointer underline">
            {lutUploading ? 'Subiendo...' : 'Subir .cube'}
            <input
              type="file"
              accept=".cube"
              className="hidden"
              disabled={lutUploading}
              onChange={async (e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file || !projectId) return;
                setLutUploading(true);
                setLutError(null);
                try {
                  const uploaded = await uploadProjectLut(projectId, file);
                  onApplyLut(uploaded, `Cargar LUT ${uploaded.name}`);
                } catch (err) {
                  setLutError(
                    err instanceof Error ? err.message : 'No se pudo cargar el archivo .cube'
                  );
                } finally {
                  setLutUploading(false);
                }
              }}
            />
          </label>
        )}
      </div>

      <select
        aria-label="Seleccionar LUT 3D"
        value={selectVal}
        onChange={(e) => {
          const val = e.target.value;
          setLutError(null);
          if (val === 'none') {
            onApplyLut(undefined, 'Quitar LUT 3D');
            return;
          }
          if (val.startsWith('preset:')) {
            const presetId = val.slice('preset:'.length);
            const meta = BUILTIN_LUT_PRESETS.find((p) => p.id === presetId);
            if (meta) {
              onApplyLut(
                {
                  name: meta.name,
                  source: 'preset',
                  presetId: meta.id,
                  intensity: activeLut?.intensity ?? 1,
                },
                `Aplicar LUT ${meta.name}`
              );
            }
          }
        }}
        className="w-full px-2 py-1 rounded bg-[#0B0D12] border border-slate-700 text-slate-100 text-[11px]"
      >
        <option value="none">Sin LUT 3D</option>
        {BUILTIN_LUT_PRESETS.map((p) => (
          <option key={p.id} value={`preset:${p.id}`}>
            {p.name}
          </option>
        ))}
        {activeLut?.source === 'file' && (
          <option value="custom">Archivo: {activeLut.name}</option>
        )}
      </select>

      {activeLut && (
        <div>
          <div className="flex justify-between text-[10px] text-slate-400 tabular-nums">
            <span>Intensidad LUT ({clipId.slice(-4)})</span>
            <span className="font-mono">{Math.round(activeLut.intensity * 100)}%</span>
          </div>
          <input
            type="range"
            aria-label="Intensidad LUT 3D"
            min={0}
            max={1}
            step={0.05}
            value={activeLut.intensity}
            onChange={(e) =>
              onApplyLut(
                {
                  ...activeLut,
                  intensity: Number(e.target.value),
                },
                'Ajustar intensidad de LUT'
              )
            }
            className="w-full accent-violet-500"
          />
        </div>
      )}

      {lutError && <p className="text-[10px] text-red-300">{lutError}</p>}
    </div>
  );
};

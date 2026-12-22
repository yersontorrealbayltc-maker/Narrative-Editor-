import React from 'react';
import type { KineticTextPreset, TimelineClip, WorkMode } from '../../../core/types';

interface TextClipInspectorProps {
  workMode: WorkMode;
  clip: TimelineClip;
  onUpdateClip: (clipId: string, patch: Partial<TimelineClip>, label: string) => void;
}

export const TextClipInspector: React.FC<TextClipInspectorProps> = ({
  workMode,
  clip,
  onUpdateClip,
}) => {
  const textStyle = clip.textStyle;
  if (!textStyle) return null;

  return (
    <div className="pt-3 border-t border-slate-800/80 space-y-3">
      <p className="font-medium text-slate-300">Propiedades de texto</p>

      <div>
        <label className="block text-[11px] text-slate-400 mb-1">Texto</label>
        <textarea
          rows={3}
          value={textStyle.text}
          onChange={(e) =>
            onUpdateClip(
              clip.id,
              {
                name: e.target.value.slice(0, 32) || 'Texto',
                textStyle: {
                  ...textStyle,
                  text: e.target.value,
                },
              },
              'Editar texto'
            )
          }
          className="w-full px-2.5 py-1.5 rounded bg-[#0B0D12] border border-slate-700 text-slate-100 focus:outline-none focus:border-blue-500"
        />
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="block text-[11px] text-slate-400 mb-1">Tipografía</label>
          <select
            value={textStyle.fontFamily}
            onChange={(e) =>
              onUpdateClip(
                clip.id,
                {
                  textStyle: {
                    ...textStyle,
                    fontFamily: e.target.value as 'Sans' | 'Sans Bold' | 'Mono',
                  },
                },
                'Cambiar tipografía'
              )
            }
            className="w-full px-2 py-1 rounded bg-[#0B0D12] border border-slate-700 text-slate-100"
          >
            <option value="Sans Bold">Sans Negrita</option>
            <option value="Sans">Sans Regular</option>
            <option value="Mono">Monoespaciada</option>
          </select>
        </div>

        <div>
          <label className="block text-[11px] text-slate-400 mb-1">Tamaño (px)</label>
          <input
            type="number"
            min={16}
            max={180}
            value={textStyle.fontSize}
            onChange={(e) =>
              onUpdateClip(
                clip.id,
                {
                  textStyle: {
                    ...textStyle,
                    fontSize: Math.max(16, Number(e.target.value) || 48),
                  },
                },
                'Cambiar tamaño de texto'
              )
            }
            className="w-full px-2 py-1 rounded bg-[#0B0D12] border border-slate-700 font-mono text-slate-100"
          />
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2">
        <div>
          <label className="block text-[11px] text-slate-400 mb-1">Alineación</label>
          <select
            value={textStyle.align}
            onChange={(e) =>
              onUpdateClip(
                clip.id,
                {
                  textStyle: {
                    ...textStyle,
                    align: e.target.value as 'left' | 'center' | 'right',
                  },
                },
                'Cambiar alineación'
              )
            }
            className="w-full px-1.5 py-1 rounded bg-[#0B0D12] border border-slate-700 text-slate-100"
          >
            <option value="left">Izquierda</option>
            <option value="center">Centro</option>
            <option value="right">Derecha</option>
          </select>
        </div>
        <div>
          <label className="block text-[11px] text-slate-400 mb-1">Pos X (0–1)</label>
          <input
            type="number"
            min={0}
            max={1}
            step={0.02}
            value={textStyle.x}
            onChange={(e) =>
              onUpdateClip(
                clip.id,
                {
                  textStyle: {
                    ...textStyle,
                    x: Math.max(0, Math.min(1, Number(e.target.value))),
                  },
                },
                'Mover texto X'
              )
            }
            className="w-full px-2 py-1 rounded bg-[#0B0D12] border border-slate-700 font-mono text-slate-100"
          />
        </div>
        <div>
          <label className="block text-[11px] text-slate-400 mb-1">Pos Y (0–1)</label>
          <input
            type="number"
            min={0}
            max={1}
            step={0.02}
            value={textStyle.y}
            onChange={(e) =>
              onUpdateClip(
                clip.id,
                {
                  textStyle: {
                    ...textStyle,
                    y: Math.max(0, Math.min(1, Number(e.target.value))),
                  },
                },
                'Mover texto Y'
              )
            }
            className="w-full px-2 py-1 rounded bg-[#0B0D12] border border-slate-700 font-mono text-slate-100"
          />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="block text-[11px] text-slate-400 mb-1">Color de texto</label>
          <input
            type="color"
            value={textStyle.color}
            onChange={(e) =>
              onUpdateClip(
                clip.id,
                {
                  textStyle: {
                    ...textStyle,
                    color: e.target.value,
                  },
                },
                'Cambiar color de texto'
              )
            }
            className="w-full h-8 rounded bg-[#0B0D12] border border-slate-700 cursor-pointer"
          />
        </div>

        <div>
          <label className="block text-[11px] text-slate-400 mb-1">Color de fondo</label>
          <input
            type="color"
            value={textStyle.backgroundColor}
            onChange={(e) =>
              onUpdateClip(
                clip.id,
                {
                  textStyle: {
                    ...textStyle,
                    backgroundColor: e.target.value,
                  },
                },
                'Cambiar fondo de texto'
              )
            }
            className="w-full h-8 rounded bg-[#0B0D12] border border-slate-700 cursor-pointer"
          />
        </div>
      </div>

      <div>
        <div className="flex justify-between text-[11px] text-slate-400 mb-1 tabular-nums">
          <span>Opacidad de caja</span>
          <span className="font-mono">
            {Math.round(textStyle.backgroundOpacity * 100)}%
          </span>
        </div>
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={textStyle.backgroundOpacity}
          onChange={(e) =>
            onUpdateClip(
              clip.id,
              {
                textStyle: {
                  ...textStyle,
                  backgroundOpacity: Number(e.target.value),
                },
              },
              'Ajustar opacidad de caja'
            )
          }
          className="w-full accent-blue-500"
        />
      </div>

      <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
        <input
          type="checkbox"
          checked={Boolean(textStyle.shadow)}
          onChange={(e) =>
            onUpdateClip(
              clip.id,
              {
                textStyle: {
                  ...textStyle,
                  shadow: e.target.checked,
                },
              },
              'Alternar sombra de texto'
            )
          }
          className="accent-blue-500"
        />
        Sombra de texto
      </label>

      {workMode !== 'simple' && (
        <div className="pt-2 border-t border-slate-800/70 space-y-2.5">
          <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={Boolean(textStyle.longShadow)}
              onChange={(e) =>
                onUpdateClip(
                  clip.id,
                  {
                    textStyle: {
                      ...textStyle,
                      longShadow: e.target.checked,
                    },
                  },
                  'Alternar sombra larga'
                )
              }
              className="accent-violet-500"
            />
            Sombra larga (Long Shadow)
          </label>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              Animación cinética
            </label>
            <select
              aria-label="Animación cinética"
              value={textStyle.kineticPreset ?? 'none'}
              onChange={(e) =>
                onUpdateClip(
                  clip.id,
                  {
                    textStyle: {
                      ...textStyle,
                      kineticPreset: e.target.value as KineticTextPreset,
                    },
                  },
                  'Cambiar animación cinética'
                )
              }
              className="w-full px-2 py-1 rounded bg-[#0B0D12] border border-slate-700 text-slate-100"
            >
              <option value="none">Estática</option>
              <option value="bounce">Rebote (Bounce)</option>
              <option value="slide-up">Subida suave (Slide-up)</option>
              <option value="typewriter">Máquina de escribir (Typewriter)</option>
            </select>
          </div>
        </div>
      )}
    </div>
  );
};

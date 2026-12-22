import React from 'react';
import type { FrameColorAnalysisReport } from '../../../core/color/frameAnalysis';
import type { ColorScopeMode } from './colorScopes';

interface VideoScopesPanelProps {
  scopeMode: ColorScopeMode;
  onChangeScopeMode: (mode: ColorScopeMode) => void;
  scopeCanvasRef: React.RefObject<HTMLCanvasElement | null>;
  technicalStats?: FrameColorAnalysisReport | null;
  className?: string;
}

const SCOPE_MODES: ReadonlyArray<readonly [ColorScopeMode, string]> = [
  ['histogram', 'Hist'],
  ['waveform', 'Onda'],
  ['parade', 'RGB'],
  ['vectorscope', 'Vector'],
];

export const VideoScopesPanel: React.FC<VideoScopesPanelProps> = ({
  scopeMode,
  onChangeScopeMode,
  scopeCanvasRef,
  technicalStats,
  className,
}) => {
  const highShadowClip = (technicalStats?.clippedBlacksPct ?? 0) > 2;
  const highHighlightClip = (technicalStats?.clippedWhitesPct ?? 0) > 2;

  return (
    <div
      className={
        className ??
        'w-60 shrink-0 h-full max-h-60 rounded-lg border border-slate-800 bg-[#0B0D12] p-2 flex flex-col justify-between gap-1.5'
      }
    >
      <div className="flex items-center justify-between gap-1">
        <span className="text-[11px] font-medium text-slate-300">Scopes</span>
        <div className="flex items-center gap-0.5">
          {SCOPE_MODES.map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              onClick={() => onChangeScopeMode(mode)}
              className={`px-1.5 py-0.5 rounded text-[10px] cursor-pointer ${
                scopeMode === mode
                  ? 'bg-violet-600/30 text-violet-200 border border-violet-500/40'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <canvas
        ref={scopeCanvasRef}
        width={240}
        height={148}
        className="w-full flex-1 min-h-0 rounded border border-slate-800/80"
      />
      {technicalStats && (
        <div className="flex items-center justify-between text-[9px] font-mono tabular-nums pt-0.5 border-t border-slate-800/70">
          <span className="text-slate-400" title="Luminancia media Rec.709 en IRE">
            IRE {technicalStats.avgIre.toFixed(0)}
          </span>
          <span
            className={highShadowClip ? 'text-amber-300 font-semibold' : 'text-slate-400'}
            title="Porcentaje de píxeles recortados en negros (<= 2/255)"
          >
            Blk {technicalStats.clippedBlacksPct.toFixed(1)}%
          </span>
          <span
            className={highHighlightClip ? 'text-rose-300 font-semibold' : 'text-slate-400'}
            title="Porcentaje de píxeles recortados en altas luces (>= 253/255)"
          >
            Hi {technicalStats.clippedWhitesPct.toFixed(1)}%
          </span>
        </div>
      )}
    </div>
  );
};

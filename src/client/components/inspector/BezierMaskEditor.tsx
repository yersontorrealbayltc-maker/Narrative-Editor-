import React, { useRef, useState } from 'react';
import { Plus, RotateCcw, Trash2 } from 'lucide-react';
import {
  cloneMaskBezierPoints,
  defaultBezierMaskPoints,
} from '../../../core/editing/maskEngine';
import type { MaskBezierPoint } from '../../../core/types';

interface BezierMaskEditorProps {
  points?: MaskBezierPoint[];
  onChange: (nextPoints: MaskBezierPoint[]) => void;
}

function buildClosedSvgPath(points: MaskBezierPoint[], w: number, h: number): string {
  if (points.length < 3) return '';
  const parts: string[] = [`M ${(points[0].x * w).toFixed(1)} ${(points[0].y * h).toFixed(1)}`];
  for (let i = 0; i < points.length; i++) {
    const p0 = points[i];
    const p1 = points[(i + 1) % points.length];
    const c1x = (p0.handleOutX ?? p0.x) * w;
    const c1y = (p0.handleOutY ?? p0.y) * h;
    const c2x = (p1.handleInX ?? p1.x) * w;
    const c2y = (p1.handleInY ?? p1.y) * h;
    parts.push(
      `C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${(p1.x * w).toFixed(1)} ${(p1.y * h).toFixed(1)}`
    );
  }
  parts.push('Z');
  return parts.join(' ');
}

export const BezierMaskEditor: React.FC<BezierMaskEditorProps> = ({ points, onChange }) => {
  const safePoints = cloneMaskBezierPoints(points);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const clampedIdx = Math.min(selectedIdx, safePoints.length - 1);
  const activePoint = safePoints[clampedIdx];

  const moveVertex = (idx: number, nextX: number, nextY: number) => {
    const cx = Math.max(0.02, Math.min(0.98, Math.round(nextX * 1000) / 1000));
    const cy = Math.max(0.02, Math.min(0.98, Math.round(nextY * 1000) / 1000));
    const prev = safePoints[idx];
    const dx = cx - prev.x;
    const dy = cy - prev.y;
    const next = safePoints.map((pt, i) =>
      i !== idx
        ? pt
        : {
            ...pt,
            x: cx,
            y: cy,
            ...(typeof pt.handleInX === 'number'
              ? { handleInX: Math.max(-0.5, Math.min(1.5, pt.handleInX + dx)) }
              : {}),
            ...(typeof pt.handleInY === 'number'
              ? { handleInY: Math.max(-0.5, Math.min(1.5, pt.handleInY + dy)) }
              : {}),
            ...(typeof pt.handleOutX === 'number'
              ? { handleOutX: Math.max(-0.5, Math.min(1.5, pt.handleOutX + dx)) }
              : {}),
            ...(typeof pt.handleOutY === 'number'
              ? { handleOutY: Math.max(-0.5, Math.min(1.5, pt.handleOutY + dy)) }
              : {}),
          }
    );
    onChange(next);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (draggingIdx === null || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;
    moveVertex(draggingIdx, nx, ny);
  };

  const handleAddVertex = () => {
    if (safePoints.length >= 24) return;
    const i0 = clampedIdx;
    const i1 = (clampedIdx + 1) % safePoints.length;
    const p0 = safePoints[i0];
    const p1 = safePoints[i1];
    const mx = (p0.x + p1.x) / 2;
    const my = (p0.y + p1.y) / 2;
    const next = [...safePoints];
    next.splice(i0 + 1, 0, {
      x: mx,
      y: my,
      handleInX: mx,
      handleInY: my,
      handleOutX: mx,
      handleOutY: my,
    });
    onChange(next);
    setSelectedIdx(i0 + 1);
  };

  const handleRemoveVertex = () => {
    if (safePoints.length <= 3) return;
    const next = safePoints.filter((_, idx) => idx !== clampedIdx);
    onChange(next);
    setSelectedIdx(Math.max(0, clampedIdx - 1));
  };

  const vbW = 220;
  const vbH = 124;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-[10px] text-slate-400">
        <span>Trazado Bézier ({safePoints.length} vértices)</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleAddVertex}
            title="Añadir vértice intermedio"
            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-slate-700 bg-[#0B0D12] hover:bg-slate-800 text-slate-200 cursor-pointer"
          >
            <Plus className="w-2.5 h-2.5" /> Punto
          </button>
          <button
            type="button"
            disabled={safePoints.length <= 3}
            onClick={handleRemoveVertex}
            title="Eliminar vértice seleccionado"
            className="p-0.5 rounded border border-slate-700 bg-[#0B0D12] hover:bg-slate-800 disabled:opacity-35 text-slate-300 cursor-pointer"
          >
            <Trash2 className="w-2.5 h-2.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              onChange(defaultBezierMaskPoints());
              setSelectedIdx(0);
            }}
            title="Restablecer contorno Bézier"
            className="p-0.5 rounded border border-slate-700 bg-[#0B0D12] hover:bg-slate-800 text-slate-300 cursor-pointer"
          >
            <RotateCcw className="w-2.5 h-2.5" />
          </button>
        </div>
      </div>

      <svg
        ref={svgRef}
        viewBox={`0 0 ${vbW} ${vbH}`}
        onPointerMove={handlePointerMove}
        onPointerUp={() => setDraggingIdx(null)}
        onPointerLeave={() => setDraggingIdx(null)}
        className="w-full h-28 rounded bg-[#090B10] border border-slate-800 select-none touch-none"
      >
        <path
          d={buildClosedSvgPath(safePoints, vbW, vbH)}
          fill="rgba(217, 70, 239, 0.22)"
          stroke="#E879F9"
          strokeWidth={1.5}
        />
        {safePoints.map((pt, idx) => {
          const cx = pt.x * vbW;
          const cy = pt.y * vbH;
          const isSelected = idx === clampedIdx;
          return (
            <circle
              key={idx}
              cx={cx}
              cy={cy}
              r={isSelected ? 5 : 3.8}
              fill={isSelected ? '#F5D0FE' : '#C026D3'}
              stroke="#0B0D12"
              strokeWidth={1.2}
              className="cursor-grab"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                setSelectedIdx(idx);
                setDraggingIdx(idx);
              }}
            />
          );
        })}
      </svg>

      {activePoint && (
        <div className="grid grid-cols-2 gap-2 text-[10px]">
          <div>
            <div className="flex justify-between text-slate-400">
              <span>Vértice #{clampedIdx + 1} X</span>
              <span className="font-mono">{activePoint.x.toFixed(2)}</span>
            </div>
            <input
              type="range"
              min={0.02}
              max={0.98}
              step={0.01}
              value={activePoint.x}
              onChange={(e) => moveVertex(clampedIdx, Number(e.target.value), activePoint.y)}
              className="w-full accent-fuchsia-500"
            />
          </div>
          <div>
            <div className="flex justify-between text-slate-400">
              <span>Vértice #{clampedIdx + 1} Y</span>
              <span className="font-mono">{activePoint.y.toFixed(2)}</span>
            </div>
            <input
              type="range"
              min={0.02}
              max={0.98}
              step={0.01}
              value={activePoint.y}
              onChange={(e) => moveVertex(clampedIdx, activePoint.x, Number(e.target.value))}
              className="w-full accent-fuchsia-500"
            />
          </div>
        </div>
      )}
    </div>
  );
};

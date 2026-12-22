import React, { useRef, useState } from 'react';
import { Link2, Plus, RotateCcw, Spline, Trash2, Unlink2 } from 'lucide-react';
import {
  cloneMaskBezierPoints,
  defaultBezierMaskPoints,
} from '../../../core/editing/maskEngine';
import type { MaskBezierPoint } from '../../../core/types';

interface BezierMaskEditorProps {
  points?: MaskBezierPoint[];
  onChange: (nextPoints: MaskBezierPoint[]) => void;
  rotationDeg?: number;
  onChangeRotationDeg?: (deg: number) => void;
  compact?: boolean;
}

type DragTarget =
  | { kind: 'vertex'; idx: number }
  | { kind: 'handleIn'; idx: number }
  | { kind: 'handleOut'; idx: number };

function clampCoord(v: number, min = 0.01, max = 0.99): number {
  return Math.max(min, Math.min(max, Math.round(v * 1000) / 1000));
}

function clampHandle(v: number): number {
  return Math.max(-0.5, Math.min(1.5, Math.round(v * 1000) / 1000));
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

function pointHasTangents(pt: MaskBezierPoint): boolean {
  const dxIn = (pt.handleInX ?? pt.x) - pt.x;
  const dyIn = (pt.handleInY ?? pt.y) - pt.y;
  const dxOut = (pt.handleOutX ?? pt.x) - pt.x;
  const dyOut = (pt.handleOutY ?? pt.y) - pt.y;
  return Math.hypot(dxIn, dyIn) > 0.004 || Math.hypot(dxOut, dyOut) > 0.004;
}

export const BezierMaskEditor: React.FC<BezierMaskEditorProps> = ({
  points,
  onChange,
  rotationDeg,
  onChangeRotationDeg,
  compact = false,
}) => {
  const safePoints = cloneMaskBezierPoints(points);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [dragTarget, setDragTarget] = useState<DragTarget | null>(null);
  const [mirrorHandles, setMirrorHandles] = useState(true);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const clampedIdx = Math.min(selectedIdx, safePoints.length - 1);
  const activePoint = safePoints[clampedIdx];

  const moveVertex = (idx: number, nextX: number, nextY: number) => {
    const cx = clampCoord(nextX, 0.01, 0.99);
    const cy = clampCoord(nextY, 0.01, 0.99);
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
            handleInX: clampHandle((pt.handleInX ?? pt.x) + dx),
            handleInY: clampHandle((pt.handleInY ?? pt.y) + dy),
            handleOutX: clampHandle((pt.handleOutX ?? pt.x) + dx),
            handleOutY: clampHandle((pt.handleOutY ?? pt.y) + dy),
          }
    );
    onChange(next);
  };

  const moveHandle = (
    idx: number,
    which: 'handleIn' | 'handleOut',
    nextX: number,
    nextY: number
  ) => {
    const hx = clampHandle(nextX);
    const hy = clampHandle(nextY);
    const next = safePoints.map((pt, i) => {
      if (i !== idx) return pt;
      const dx = hx - pt.x;
      const dy = hy - pt.y;
      if (which === 'handleIn') {
        return {
          ...pt,
          handleInX: hx,
          handleInY: hy,
          ...(mirrorHandles
            ? {
                handleOutX: clampHandle(pt.x - dx),
                handleOutY: clampHandle(pt.y - dy),
              }
            : {}),
        };
      }
      return {
        ...pt,
        handleOutX: hx,
        handleOutY: hy,
        ...(mirrorHandles
          ? {
              handleInX: clampHandle(pt.x - dx),
              handleInY: clampHandle(pt.y - dy),
            }
          : {}),
      };
    });
    onChange(next);
  };

  const handleToggleSmoothCorner = () => {
    if (!activePoint) return;
    const prevPt = safePoints[(clampedIdx - 1 + safePoints.length) % safePoints.length];
    const nextPt = safePoints[(clampedIdx + 1) % safePoints.length];
    const isSmooth = pointHasTangents(activePoint);

    const next = safePoints.map((pt, i) => {
      if (i !== clampedIdx) return pt;
      if (isSmooth) {
        return {
          ...pt,
          handleInX: pt.x,
          handleInY: pt.y,
          handleOutX: pt.x,
          handleOutY: pt.y,
        };
      }
      const tx = (nextPt.x - prevPt.x) * 0.22;
      const ty = (nextPt.y - prevPt.y) * 0.22;
      return {
        ...pt,
        handleInX: clampHandle(pt.x - tx),
        handleInY: clampHandle(pt.y - ty),
        handleOutX: clampHandle(pt.x + tx),
        handleOutY: clampHandle(pt.y + ty),
      };
    });
    onChange(next);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragTarget || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = (e.clientX - rect.left) / rect.width;
    const ny = (e.clientY - rect.top) / rect.height;
    if (dragTarget.kind === 'vertex') {
      moveVertex(dragTarget.idx, nx, ny);
    } else {
      moveHandle(dragTarget.idx, dragTarget.kind, nx, ny);
    }
  };

  const handleAddVertex = () => {
    if (safePoints.length >= 24) return;
    const i0 = clampedIdx;
    const i1 = (clampedIdx + 1) % safePoints.length;
    const p0 = safePoints[i0];
    const p1 = safePoints[i1];
    // Evaluate cubic Bézier midpoint at t = 0.5 for exact curve insertion
    const c1x = p0.handleOutX ?? p0.x;
    const c1y = p0.handleOutY ?? p0.y;
    const c2x = p1.handleInX ?? p1.x;
    const c2y = p1.handleInY ?? p1.y;
    const mx = 0.125 * p0.x + 0.375 * c1x + 0.375 * c2x + 0.125 * p1.x;
    const my = 0.125 * p0.y + 0.375 * c1y + 0.375 * c2y + 0.125 * p1.y;
    const tx = (p1.x - p0.x) * 0.16;
    const ty = (p1.y - p0.y) * 0.16;

    const next = [...safePoints];
    next.splice(i0 + 1, 0, {
      x: clampCoord(mx),
      y: clampCoord(my),
      handleInX: clampHandle(mx - tx),
      handleInY: clampHandle(my - ty),
      handleOutX: clampHandle(mx + tx),
      handleOutY: clampHandle(my + ty),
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

  const vbW = 320;
  const vbH = 180;
  const activeIsSmooth = activePoint ? pointHasTangents(activePoint) : false;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-slate-400">
        <span>Trazado Bézier ({safePoints.length} nodos)</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleToggleSmoothCorner}
            title={
              activeIsSmooth
                ? 'Convertir nodo seleccionado en esquina (sin tangentes)'
                : 'Convertir nodo seleccionado en curva suave (con tangentes)'
            }
            className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border cursor-pointer ${
              activeIsSmooth
                ? 'border-fuchsia-500/50 bg-fuchsia-500/15 text-fuchsia-200'
                : 'border-slate-700 bg-[#0B0D12] text-slate-300 hover:bg-slate-800'
            }`}
          >
            <Spline className="w-2.5 h-2.5" />
            {activeIsSmooth ? 'Curva' : 'Esquina'}
          </button>
          <button
            type="button"
            onClick={() => setMirrorHandles((v) => !v)}
            title={
              mirrorHandles
                ? 'Tangentes simétricas acopladas (clic para romper simetría)'
                : 'Tangentes independientes (clic para acoplar simetría)'
            }
            className={`p-0.5 rounded border cursor-pointer ${
              mirrorHandles
                ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
                : 'border-slate-700 bg-[#0B0D12] text-slate-400 hover:bg-slate-800'
            }`}
          >
            {mirrorHandles ? <Link2 className="w-2.5 h-2.5" /> : <Unlink2 className="w-2.5 h-2.5" />}
          </button>
          <button
            type="button"
            onClick={handleAddVertex}
            title="Añadir vértice intermedio sobre la curva"
            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-slate-700 bg-[#0B0D12] hover:bg-slate-800 text-slate-200 cursor-pointer"
          >
            <Plus className="w-2.5 h-2.5" /> Nodo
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
        onPointerUp={() => setDragTarget(null)}
        onPointerLeave={() => setDragTarget(null)}
        className={`w-full ${compact ? 'h-28' : 'h-44'} rounded bg-[#090B10] border border-slate-800 select-none touch-none`}
      >
        {/* Reference rule-of-thirds grid */}
        {[1 / 3, 2 / 3].map((f) => (
          <React.Fragment key={f}>
            <line
              x1={f * vbW}
              y1={0}
              x2={f * vbW}
              y2={vbH}
              stroke="rgba(148,163,184,0.12)"
              strokeWidth={0.8}
            />
            <line
              x1={0}
              y1={f * vbH}
              x2={vbW}
              y2={f * vbH}
              stroke="rgba(148,163,184,0.12)"
              strokeWidth={0.8}
            />
          </React.Fragment>
        ))}

        <path
          d={buildClosedSvgPath(safePoints, vbW, vbH)}
          fill="rgba(217, 70, 239, 0.22)"
          stroke="#E879F9"
          strokeWidth={1.6}
        />

        {/* Tangent handles for selected node */}
        {activePoint && (
          <g>
            {(() => {
              const vx = activePoint.x * vbW;
              const vy = activePoint.y * vbH;
              const inX = (activePoint.handleInX ?? activePoint.x) * vbW;
              const inY = (activePoint.handleInY ?? activePoint.y) * vbH;
              const outX = (activePoint.handleOutX ?? activePoint.x) * vbW;
              const outY = (activePoint.handleOutY ?? activePoint.y) * vbH;
              return (
                <>
                  <line
                    x1={vx}
                    y1={vy}
                    x2={inX}
                    y2={inY}
                    stroke="#22D3EE"
                    strokeWidth={1}
                    strokeDasharray="2 2"
                  />
                  <line
                    x1={vx}
                    y1={vy}
                    x2={outX}
                    y2={outY}
                    stroke="#38BDF8"
                    strokeWidth={1}
                    strokeDasharray="2 2"
                  />
                  <circle
                    cx={inX}
                    cy={inY}
                    r={4}
                    fill="#0891B2"
                    stroke="#E0F2FE"
                    strokeWidth={1.1}
                    className="cursor-grab"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      e.currentTarget.setPointerCapture(e.pointerId);
                      setDragTarget({ kind: 'handleIn', idx: clampedIdx });
                    }}
                  />
                  <circle
                    cx={outX}
                    cy={outY}
                    r={4}
                    fill="#0284C7"
                    stroke="#E0F2FE"
                    strokeWidth={1.1}
                    className="cursor-grab"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      e.currentTarget.setPointerCapture(e.pointerId);
                      setDragTarget({ kind: 'handleOut', idx: clampedIdx });
                    }}
                  />
                </>
              );
            })()}
          </g>
        )}

        {/* Anchor vertices */}
        {safePoints.map((pt, idx) => {
          const cx = pt.x * vbW;
          const cy = pt.y * vbH;
          const isSelected = idx === clampedIdx;
          return (
            <circle
              key={idx}
              cx={cx}
              cy={cy}
              r={isSelected ? 5.5 : 4}
              fill={isSelected ? '#F5D0FE' : '#C026D3'}
              stroke="#0B0D12"
              strokeWidth={1.2}
              className="cursor-grab"
              onPointerDown={(e) => {
                e.stopPropagation();
                e.currentTarget.setPointerCapture(e.pointerId);
                setSelectedIdx(idx);
                setDragTarget({ kind: 'vertex', idx });
              }}
            />
          );
        })}
      </svg>

      {activePoint && (
        <div className="grid grid-cols-2 gap-2 text-[10px]">
          <div>
            <div className="flex justify-between text-slate-400">
              <span>Nodo #{clampedIdx + 1} X</span>
              <span className="font-mono">{activePoint.x.toFixed(2)}</span>
            </div>
            <input
              type="range"
              min={0.01}
              max={0.99}
              step={0.01}
              value={activePoint.x}
              onChange={(e) => moveVertex(clampedIdx, Number(e.target.value), activePoint.y)}
              className="w-full accent-fuchsia-500"
            />
          </div>
          <div>
            <div className="flex justify-between text-slate-400">
              <span>Nodo #{clampedIdx + 1} Y</span>
              <span className="font-mono">{activePoint.y.toFixed(2)}</span>
            </div>
            <input
              type="range"
              min={0.01}
              max={0.99}
              step={0.01}
              value={activePoint.y}
              onChange={(e) => moveVertex(clampedIdx, activePoint.x, Number(e.target.value))}
              className="w-full accent-fuchsia-500"
            />
          </div>
        </div>
      )}

      {typeof rotationDeg === 'number' && onChangeRotationDeg && (
        <div className="text-[10px]">
          <div className="flex justify-between text-slate-400">
            <span>Rotación de máscara</span>
            <span className="font-mono">{rotationDeg.toFixed(0)}°</span>
          </div>
          <input
            type="range"
            min={-180}
            max={180}
            step={1}
            value={rotationDeg}
            onChange={(e) => onChangeRotationDeg(Number(e.target.value))}
            className="w-full accent-fuchsia-500"
          />
        </div>
      )}
    </div>
  );
};

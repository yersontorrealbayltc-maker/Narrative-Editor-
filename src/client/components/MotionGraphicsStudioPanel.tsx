import React, { useMemo, useState } from 'react';
import {
  Box,
  Circle,
  Eye,
  EyeOff,
  Hexagon,
  Layers,
  Plus,
  Sparkles,
  Square,
  Spline,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import { createDefaultNodeGraph } from '../../core/compositor/nodeGraph';
import {
  createShapeItem,
  defaultScene3DState,
  defaultShapeLayerConfig,
} from '../../core/editing/commands';
import { createId } from '../../core/editing/commands/defaults';
import type {
  Keyframe,
  KeyframeBezierTangents,
  KeyframeInterpolationMode,
  NarrativeProject,
  NodeGraph,
  Scene3DState,
  ShapeItem,
  ShapeItemKind,
  ShapeLayerConfig,
  ShapeMergePathsMode,
  ShapeModifier,
  TimelineClip,
} from '../../core/types';
import { GraphEditorPanel } from './GraphEditorPanel';

interface MotionGraphicsStudioPanelProps {
  project: NarrativeProject;
  selectedClip: TimelineClip | null;
  playheadSec: number;
  onSeek: (sec: number) => void;
  onSelectClip: (clipId: string) => void;
  onAddShapeClip: (kind: ShapeItemKind) => void;
  onUpdateShapeLayer: (
    clipId: string,
    updater: (current: ShapeLayerConfig) => ShapeLayerConfig,
    label: string
  ) => void;
  onUpsertBezierKeyframe: (
    clipId: string,
    params: {
      property: Keyframe['property'];
      timeSec: number;
      value: number;
      interpolationIn?: KeyframeInterpolationMode;
      interpolationOut?: KeyframeInterpolationMode;
      tangents?: KeyframeBezierTangents;
    }
  ) => void;
  onUpdateClipKeyframes: (clipId: string, keyframes: Keyframe[], label: string) => void;
  onRemoveKeyframe: (clipId: string, keyframeId: string) => void;
  onAddClipEffect: (clipId: string, effectType: string) => void;
  onUpdateClipEffectParams: (
    clipId: string,
    effectId: string,
    params: Record<string, number | string | boolean>
  ) => void;
  onUpdateScene3D: (patch: Partial<Scene3DState>, label: string) => void;
  onUpdateNodeGraph: (graph: NodeGraph, label: string) => void;
}

type StudioSubTab = 'shapes' | 'graph' | 'vfx';

export const MotionGraphicsStudioPanel: React.FC<MotionGraphicsStudioPanelProps> = ({
  project,
  selectedClip,
  playheadSec,
  onSeek,
  onSelectClip,
  onAddShapeClip,
  onUpdateShapeLayer,
  onUpsertBezierKeyframe,
  onUpdateClipKeyframes,
  onRemoveKeyframe,
  onAddClipEffect,
  onUpdateClipEffectParams,
  onUpdateScene3D,
  onUpdateNodeGraph,
}) => {
  const [subTab, setSubTab] = useState<StudioSubTab>('shapes');
  const [selectedShapeId, setSelectedShapeId] = useState<string | null>(null);

  const shapeClips = useMemo(
    () => project.clips.filter((c) => c.kind === 'shape'),
    [project.clips]
  );

  const activeShapeClip =
    selectedClip?.kind === 'shape' ? selectedClip : shapeClips[0] ?? null;

  const shapeLayer: ShapeLayerConfig | null = activeShapeClip
    ? activeShapeClip.shapeLayer ?? defaultShapeLayerConfig('rect')
    : null;

  const activeShape: ShapeItem | null = useMemo(() => {
    if (!shapeLayer || shapeLayer.shapes.length === 0) return null;
    return (
      shapeLayer.shapes.find((s) => s.id === selectedShapeId) ?? shapeLayer.shapes[0] ?? null
    );
  }, [shapeLayer, selectedShapeId]);

  const particlesEffect = useMemo(
    () => selectedClip?.effects.find((e) => e.type === 'particles') ?? null,
    [selectedClip]
  );

  const scene3d = project.scene3d ?? defaultScene3DState();

  const updateActiveShape = (updater: (shape: ShapeItem) => ShapeItem, label: string) => {
    if (!activeShapeClip || !activeShape) return;
    onUpdateShapeLayer(
      activeShapeClip.id,
      (cfg) => ({
        ...cfg,
        shapes: cfg.shapes.map((s) => (s.id === activeShape.id ? updater(s) : s)),
      }),
      label
    );
  };

  const addShapeToClip = (kind: ShapeItemKind) => {
    if (!activeShapeClip) {
      onAddShapeClip(kind);
      return;
    }
    const nextItem = createShapeItem(kind);
    onUpdateShapeLayer(
      activeShapeClip.id,
      (cfg) => ({
        ...cfg,
        shapes: [...cfg.shapes, nextItem],
      }),
      `Añadir forma ${nextItem.name}`
    );
    setSelectedShapeId(nextItem.id);
  };

  const toggleModifier = (type: ShapeModifier['type']) => {
    if (!activeShape) return;
    const exists = activeShape.modifiers.some((m) => m.type === type);
    if (exists) {
      updateActiveShape(
        (s) => ({ ...s, modifiers: s.modifiers.filter((m) => m.type !== type) }),
        `Quitar modificador ${type}`
      );
      return;
    }
    let nextMod: ShapeModifier;
    if (type === 'trimPaths') {
      nextMod = {
        type: 'trimPaths',
        enabled: true,
        start: 0,
        end: 0.72,
        offset: 0,
        keyframes: [
          {
            timeSec: 0,
            start: 0,
            end: 0.08,
            offset: 0,
            interpolationOut: 'bezier',
            tangents: { inX: 0.65, inY: 1, outX: 0.35, outY: 0, tangentMode: 'smooth' },
          },
          {
            timeSec: Math.min(2, activeShapeClip?.durationSec ?? 2),
            start: 0,
            end: 1,
            offset: 0,
          },
        ],
      };
    } else if (type === 'roundCorners') {
      nextMod = { type: 'roundCorners', enabled: true, radius: 0.04 };
    } else if (type === 'repeater') {
      nextMod = {
        type: 'repeater',
        enabled: true,
        copies: 4,
        offsetX: 0.08,
        offsetY: 0,
        rotationDeg: 18,
        scaleX: 0.92,
        scaleY: 0.92,
        startOpacity: 1,
        endOpacity: 0.35,
      };
    } else {
      nextMod = { type: 'mergePaths', enabled: true, mode: 'subtract' };
    }
    updateActiveShape(
      (s) => ({ ...s, modifiers: [...s.modifiers, nextMod] }),
      `Añadir modificador ${type}`
    );
  };

  const ensureProjectNodeOperator = (opType: 'particles' | 'scene_3d') => {
    const baseGraph = project.nodeGraph ?? createDefaultNodeGraph();
    const existing = baseGraph.nodes.find((n) => n.kind === opType);
    if (existing) {
      onUpdateNodeGraph({ ...baseGraph, enabled: true }, `Activar grafo nodal (${opType})`);
      return;
    }
    const outputNode = baseGraph.nodes.find((n) => n.kind === 'output');
    const mediaNode = baseGraph.nodes.find((n) => n.kind === 'media_in');
    const newNodeId = createId(`node_${opType}`);
    const nodeParams: Record<string, string | number | boolean> =
      opType === 'particles'
        ? {
            preset: 'sparks',
            seed: 1337,
            density: 50,
            bursts: 0,
            speed: 1.0,
            gravity: 0.25,
            turbulence: 0.35,
            size: 1.0,
            emitterX: 0.5,
            emitterY: 0.5,
          }
        : { opacity: 1, blend: 'over' };
    const newNode = {
      id: newNodeId,
      kind: opType,
      label: opType === 'particles' ? 'Partículas B7' : 'Escena 3D B7',
      x: 340,
      y: opType === 'particles' ? 140 : 260,
      enabled: true,
      params: nodeParams,
    };

    const nextEdges = [...baseGraph.edges];
    if (opType === 'particles' && mediaNode && outputNode) {
      const filtered = nextEdges.filter((e) => e.toNodeId !== outputNode.id);
      filtered.push(
        {
          id: createId('edge'),
          fromNodeId: mediaNode.id,
          fromPort: 'out',
          toNodeId: newNodeId,
          toPort: 'in',
        },
        {
          id: createId('edge'),
          fromNodeId: newNodeId,
          fromPort: 'out',
          toNodeId: outputNode.id,
          toPort: 'in',
        }
      );
      onUpdateNodeGraph(
        {
          ...baseGraph,
          enabled: true,
          nodes: [...baseGraph.nodes, newNode],
          edges: filtered,
        },
        'Insertar nodo Partículas en Compositor'
      );
      return;
    }

    if (opType === 'scene_3d' && outputNode) {
      const filtered = nextEdges.filter((e) => e.toNodeId !== outputNode.id);
      filtered.push({
        id: createId('edge'),
        fromNodeId: newNodeId,
        fromPort: 'out',
        toNodeId: outputNode.id,
        toPort: 'in',
      });
      onUpdateNodeGraph(
        {
          ...baseGraph,
          enabled: true,
          nodes: [...baseGraph.nodes, newNode],
          edges: filtered,
        },
        'Insertar nodo Scene3D en Compositor'
      );
    }
  };

  return (
    <section className="flex-1 min-h-0 border-t border-slate-800 bg-[#0E1118] flex flex-col overflow-hidden">
      <div className="h-9 px-3 border-b border-slate-800 bg-[#12161F] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setSubTab('shapes')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs cursor-pointer ${
              subTab === 'shapes'
                ? 'bg-cyan-600/25 text-cyan-200 font-medium'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            Shape Layers
          </button>
          <button
            type="button"
            onClick={() => setSubTab('graph')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs cursor-pointer ${
              subTab === 'graph'
                ? 'bg-purple-600/25 text-purple-200 font-medium'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <TrendingUp className="w-3.5 h-3.5" />
            Graph Editor Bézier
          </button>
          <button
            type="button"
            onClick={() => setSubTab('vfx')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs cursor-pointer ${
              subTab === 'vfx'
                ? 'bg-amber-600/25 text-amber-200 font-medium'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            Partículas &amp; Scene3D
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onAddShapeClip('rect')}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-cyan-500/40 bg-cyan-500/15 hover:bg-cyan-500/25 text-[11px] text-cyan-200 cursor-pointer"
          >
            <Plus className="w-3 h-3" /> Nueva Capa Vectorial
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-3">
        {subTab === 'shapes' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
            {/* Shape stack list */}
            <div className="lg:col-span-4 bg-[#12161F] border border-slate-800 rounded-lg p-2.5 flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-slate-300">
                  Clip vectorial ({shapeClips.length})
                </span>
                {shapeClips.length > 0 && (
                  <select
                    aria-label="Seleccionar clip vectorial"
                    value={activeShapeClip?.id ?? ''}
                    onChange={(e) => onSelectClip(e.target.value)}
                    className="bg-[#0B0D12] border border-slate-700 rounded px-1.5 py-0.5 text-[11px] text-slate-200 max-w-[150px]"
                  >
                    {shapeClips.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="flex flex-wrap gap-1">
                {(
                  [
                    ['rect', 'Rect', Square],
                    ['ellipse', 'Elipse', Circle],
                    ['polystar', 'Estrella', Hexagon],
                    ['path', 'Bézier', Spline],
                    ['group', 'Grupo', Layers],
                  ] as const
                ).map(([kind, label, Icon]) => (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => addShapeToClip(kind)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#0B0D12] border border-slate-700 hover:border-cyan-500/50 text-[11px] text-slate-200 cursor-pointer"
                  >
                    <Icon className="w-3 h-3 text-cyan-400" /> {label}
                  </button>
                ))}
              </div>

              {!shapeLayer ? (
                <p className="text-xs text-slate-500 py-4 text-center">
                  Pulsa &ldquo;Nueva Capa Vectorial&rdquo; o elige una primitiva para comenzar.
                </p>
              ) : (
                <div className="flex flex-col gap-1">
                  {shapeLayer.shapes.map((shp) => (
                    <div
                      key={shp.id}
                      onClick={() => setSelectedShapeId(shp.id)}
                      className={`flex items-center justify-between px-2 py-1.5 rounded text-xs cursor-pointer border ${
                        activeShape?.id === shp.id
                          ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-100'
                          : 'bg-[#0B0D12] border-slate-800 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <span className="truncate">
                        {shp.name}{' '}
                        <span className="text-[10px] text-slate-500">({shp.kind})</span>
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!activeShapeClip) return;
                            onUpdateShapeLayer(
                              activeShapeClip.id,
                              (cfg) => ({
                                ...cfg,
                                shapes: cfg.shapes.map((s) =>
                                  s.id === shp.id ? { ...s, enabled: !s.enabled } : s
                                ),
                              }),
                              'Visibilidad de forma'
                            );
                          }}
                          className="p-0.5 text-slate-400 hover:text-white cursor-pointer"
                        >
                          {shp.enabled ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                        </button>
                        {shapeLayer.shapes.length > 1 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (!activeShapeClip) return;
                              onUpdateShapeLayer(
                                activeShapeClip.id,
                                (cfg) => ({
                                  ...cfg,
                                  shapes: cfg.shapes.filter((s) => s.id !== shp.id),
                                }),
                                'Eliminar forma'
                              );
                            }}
                            className="p-0.5 text-slate-400 hover:text-red-400 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Active shape properties & modifiers */}
            {activeShape && (
              <div className="lg:col-span-8 bg-[#12161F] border border-slate-800 rounded-lg p-2.5 grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                <div className="flex flex-col gap-2">
                  <div className="text-[11px] font-medium text-cyan-300">
                    Transformación &amp; Estilo ({activeShape.name})
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex flex-col gap-0.5 text-[11px] text-slate-400">
                      Pos X ({activeShape.transform.positionX.toFixed(2)})
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.01}
                        value={activeShape.transform.positionX}
                        onChange={(e) =>
                          updateActiveShape(
                            (s) => ({
                              ...s,
                              transform: { ...s.transform, positionX: Number(e.target.value) },
                            }),
                            'Posición X de forma'
                          )
                        }
                        className="accent-cyan-500"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5 text-[11px] text-slate-400">
                      Pos Y ({activeShape.transform.positionY.toFixed(2)})
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.01}
                        value={activeShape.transform.positionY}
                        onChange={(e) =>
                          updateActiveShape(
                            (s) => ({
                              ...s,
                              transform: { ...s.transform, positionY: Number(e.target.value) },
                            }),
                            'Posición Y de forma'
                          )
                        }
                        className="accent-cyan-500"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5 text-[11px] text-slate-400">
                      Rotación ({activeShape.transform.rotationDeg.toFixed(0)}°)
                      <input
                        type="range"
                        min={-180}
                        max={180}
                        step={1}
                        value={activeShape.transform.rotationDeg}
                        onChange={(e) =>
                          updateActiveShape(
                            (s) => ({
                              ...s,
                              transform: { ...s.transform, rotationDeg: Number(e.target.value) },
                            }),
                            'Rotación de forma'
                          )
                        }
                        className="accent-cyan-500"
                      />
                    </label>
                    <label className="flex flex-col gap-0.5 text-[11px] text-slate-400">
                      Escala ({activeShape.transform.scaleX.toFixed(2)}×)
                      <input
                        type="range"
                        min={0.1}
                        max={2.5}
                        step={0.05}
                        value={activeShape.transform.scaleX}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          updateActiveShape(
                            (s) => ({ ...s, transform: { ...s.transform, scaleX: v, scaleY: v } }),
                            'Escala de forma'
                          );
                        }}
                        className="accent-cyan-500"
                      />
                    </label>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap pt-1 border-t border-slate-800">
                    <label className="inline-flex items-center gap-1 text-[11px] text-slate-300">
                      <input
                        type="checkbox"
                        checked={activeShape.fill.enabled}
                        onChange={(e) =>
                          updateActiveShape(
                            (s) => ({ ...s, fill: { ...s.fill, enabled: e.target.checked } }),
                            'Relleno de forma'
                          )
                        }
                      />
                      Relleno
                    </label>
                    <input
                      type="color"
                      aria-label="Color de relleno"
                      value={activeShape.fill.color}
                      onChange={(e) =>
                        updateActiveShape(
                          (s) => ({ ...s, fill: { ...s.fill, color: e.target.value } }),
                          'Color de relleno'
                        )
                      }
                      className="w-6 h-5 bg-transparent border-0 cursor-pointer"
                    />
                    <select
                      aria-label="Tipo de relleno"
                      value={activeShape.fill.type}
                      onChange={(e) =>
                        updateActiveShape(
                          (s) => ({
                            ...s,
                            fill: { ...s.fill, type: e.target.value as 'solid' | 'gradient' },
                          }),
                          'Tipo de relleno'
                        )
                      }
                      className="bg-[#0B0D12] border border-slate-700 rounded px-1.5 py-0.5 text-[11px]"
                    >
                      <option value="solid">Sólido</option>
                      <option value="gradient">Degradado</option>
                    </select>
                    <select
                      aria-label="Regla de relleno"
                      value={activeShape.fill.fillRule}
                      onChange={(e) =>
                        updateActiveShape(
                          (s) => ({
                            ...s,
                            fill: {
                              ...s.fill,
                              fillRule: e.target.value as 'nonzero' | 'evenodd',
                            },
                          }),
                          'Fill rule'
                        )
                      }
                      className="bg-[#0B0D12] border border-slate-700 rounded px-1.5 py-0.5 text-[11px]"
                    >
                      <option value="nonzero">nonzero</option>
                      <option value="evenodd">evenodd</option>
                    </select>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    <label className="inline-flex items-center gap-1 text-[11px] text-slate-300">
                      <input
                        type="checkbox"
                        checked={activeShape.stroke.enabled}
                        onChange={(e) =>
                          updateActiveShape(
                            (s) => ({ ...s, stroke: { ...s.stroke, enabled: e.target.checked } }),
                            'Trazo de forma'
                          )
                        }
                      />
                      Trazo
                    </label>
                    <input
                      type="color"
                      aria-label="Color de trazo"
                      value={activeShape.stroke.color}
                      onChange={(e) =>
                        updateActiveShape(
                          (s) => ({ ...s, stroke: { ...s.stroke, color: e.target.value } }),
                          'Color de trazo'
                        )
                      }
                      className="w-6 h-5 bg-transparent border-0 cursor-pointer"
                    />
                    <input
                      type="range"
                      aria-label="Grosor de trazo"
                      min={1}
                      max={30}
                      step={1}
                      value={activeShape.stroke.width}
                      onChange={(e) =>
                        updateActiveShape(
                          (s) => ({
                            ...s,
                            stroke: { ...s.stroke, width: Number(e.target.value) },
                          }),
                          'Grosor de trazo'
                        )
                      }
                      className="w-20 accent-cyan-500"
                    />
                    <span className="text-[11px] font-mono text-slate-400">
                      {activeShape.stroke.width}px
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        updateActiveShape(
                          (s) => ({
                            ...s,
                            stroke: {
                              ...s.stroke,
                              dashes: s.stroke.dashes?.length ? undefined : [14, 8],
                            },
                          }),
                          'Alternar guiones de trazo'
                        )
                      }
                      className={`px-1.5 py-0.5 rounded text-[10px] border cursor-pointer ${
                        activeShape.stroke.dashes?.length
                          ? 'border-cyan-500/60 bg-cyan-500/20 text-cyan-200'
                          : 'border-slate-700 text-slate-400'
                      }`}
                    >
                      Dashes
                    </button>
                  </div>
                </div>

                {/* Modifiers stack */}
                <div className="flex flex-col gap-2">
                  <div className="text-[11px] font-medium text-cyan-300">
                    Modificadores Vectoriales (Orden de Pila)
                  </div>

                  <div className="flex flex-wrap gap-1">
                    {(
                      [
                        ['trimPaths', 'Trim Paths'],
                        ['roundCorners', 'Round Corners'],
                        ['repeater', 'Repeater'],
                        ['mergePaths', 'Merge Paths'],
                      ] as const
                    ).map(([mType, label]) => {
                      const active = activeShape.modifiers.some((m) => m.type === mType);
                      return (
                        <button
                          key={mType}
                          type="button"
                          onClick={() => toggleModifier(mType)}
                          className={`px-2 py-1 rounded text-[11px] border cursor-pointer ${
                            active
                              ? 'border-cyan-500/60 bg-cyan-500/20 text-cyan-200'
                              : 'border-slate-700 bg-[#0B0D12] text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {active ? '✓ ' : '+ '}
                          {label}
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex flex-col gap-1.5">
                    {activeShape.modifiers.map((mod, idx) => (
                      <div
                        key={`${mod.type}_${idx}`}
                        className="p-2 rounded bg-[#0B0D12] border border-slate-800 flex flex-col gap-1"
                      >
                        <div className="flex items-center justify-between text-[11px] text-slate-200">
                          <span className="font-medium">{mod.type}</span>
                          {mod.type === 'mergePaths' && (
                            <select
                              aria-label="Modo booleano Merge Paths"
                              value={mod.mode}
                              onChange={(e) =>
                                updateActiveShape(
                                  (s) => ({
                                    ...s,
                                    modifiers: s.modifiers.map((m, i) =>
                                      i === idx && m.type === 'mergePaths'
                                        ? { ...m, mode: e.target.value as ShapeMergePathsMode }
                                        : m
                                    ),
                                  }),
                                  'Modo booleano Merge Paths'
                                )
                              }
                              className="bg-[#12161F] border border-slate-700 rounded px-1.5 py-0.5 text-[11px]"
                            >
                              <option value="add">add (Unión)</option>
                              <option value="subtract">subtract (Resta)</option>
                              <option value="intersect">intersect (Intersección)</option>
                              <option value="exclude">exclude (XOR)</option>
                            </select>
                          )}
                        </div>

                        {mod.type === 'trimPaths' && (
                          <div className="grid grid-cols-3 gap-1.5 text-[10px] text-slate-400">
                            <label>
                              Start {(mod.start * 100).toFixed(0)}%
                              <input
                                type="range"
                                min={0}
                                max={1}
                                step={0.02}
                                value={mod.start}
                                onChange={(e) =>
                                  updateActiveShape(
                                    (s) => ({
                                      ...s,
                                      modifiers: s.modifiers.map((m, i) =>
                                        i === idx && m.type === 'trimPaths'
                                          ? { ...m, start: Number(e.target.value), keyframes: undefined }
                                          : m
                                      ),
                                    }),
                                    'Trim Paths start'
                                  )
                                }
                                className="w-full accent-cyan-500"
                              />
                            </label>
                            <label>
                              End {(mod.end * 100).toFixed(0)}%
                              <input
                                type="range"
                                min={0}
                                max={1}
                                step={0.02}
                                value={mod.end}
                                onChange={(e) =>
                                  updateActiveShape(
                                    (s) => ({
                                      ...s,
                                      modifiers: s.modifiers.map((m, i) =>
                                        i === idx && m.type === 'trimPaths'
                                          ? { ...m, end: Number(e.target.value), keyframes: undefined }
                                          : m
                                      ),
                                    }),
                                    'Trim Paths end'
                                  )
                                }
                                className="w-full accent-cyan-500"
                              />
                            </label>
                            <label>
                              Offset {(mod.offset * 100).toFixed(0)}%
                              <input
                                type="range"
                                min={-1}
                                max={1}
                                step={0.02}
                                value={mod.offset}
                                onChange={(e) =>
                                  updateActiveShape(
                                    (s) => ({
                                      ...s,
                                      modifiers: s.modifiers.map((m, i) =>
                                        i === idx && m.type === 'trimPaths'
                                          ? { ...m, offset: Number(e.target.value), keyframes: undefined }
                                          : m
                                      ),
                                    }),
                                    'Trim Paths offset'
                                  )
                                }
                                className="w-full accent-cyan-500"
                              />
                            </label>
                          </div>
                        )}

                        {mod.type === 'roundCorners' && (
                          <label className="text-[10px] text-slate-400">
                            Radio ({mod.radius.toFixed(3)})
                            <input
                              type="range"
                              min={0}
                              max={0.2}
                              step={0.005}
                              value={mod.radius}
                              onChange={(e) =>
                                updateActiveShape(
                                  (s) => ({
                                    ...s,
                                    modifiers: s.modifiers.map((m, i) =>
                                      i === idx && m.type === 'roundCorners'
                                        ? { ...m, radius: Number(e.target.value) }
                                        : m
                                    ),
                                  }),
                                  'Radio Round Corners'
                                )
                              }
                              className="w-full accent-cyan-500"
                            />
                          </label>
                        )}

                        {mod.type === 'repeater' && (
                          <div className="grid grid-cols-3 gap-1.5 text-[10px] text-slate-400">
                            <label>
                              Copias ({mod.copies})
                              <input
                                type="range"
                                min={1}
                                max={16}
                                step={1}
                                value={mod.copies}
                                onChange={(e) =>
                                  updateActiveShape(
                                    (s) => ({
                                      ...s,
                                      modifiers: s.modifiers.map((m, i) =>
                                        i === idx && m.type === 'repeater'
                                          ? { ...m, copies: Number(e.target.value) }
                                          : m
                                      ),
                                    }),
                                    'Copias Repeater'
                                  )
                                }
                                className="w-full accent-cyan-500"
                              />
                            </label>
                            <label>
                              Offset X ({mod.offsetX.toFixed(2)})
                              <input
                                type="range"
                                min={-0.25}
                                max={0.25}
                                step={0.01}
                                value={mod.offsetX}
                                onChange={(e) =>
                                  updateActiveShape(
                                    (s) => ({
                                      ...s,
                                      modifiers: s.modifiers.map((m, i) =>
                                        i === idx && m.type === 'repeater'
                                          ? { ...m, offsetX: Number(e.target.value) }
                                          : m
                                      ),
                                    }),
                                    'Offset X Repeater'
                                  )
                                }
                                className="w-full accent-cyan-500"
                              />
                            </label>
                            <label>
                              Rot ({mod.rotationDeg}°)
                              <input
                                type="range"
                                min={-90}
                                max={90}
                                step={1}
                                value={mod.rotationDeg}
                                onChange={(e) =>
                                  updateActiveShape(
                                    (s) => ({
                                      ...s,
                                      modifiers: s.modifiers.map((m, i) =>
                                        i === idx && m.type === 'repeater'
                                          ? { ...m, rotationDeg: Number(e.target.value) }
                                          : m
                                      ),
                                    }),
                                    'Rotación Repeater'
                                  )
                                }
                                className="w-full accent-cyan-500"
                              />
                            </label>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {subTab === 'graph' && (
          <GraphEditorPanel
            clip={selectedClip}
            playheadSec={playheadSec}
            onSeek={onSeek}
            onUpsertBezierKeyframe={onUpsertBezierKeyframe}
            onUpdateClipKeyframes={onUpdateClipKeyframes}
            onRemoveKeyframe={onRemoveKeyframe}
          />
        )}

        {subTab === 'vfx' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            {/* Deterministic Particles Operator */}
            <div className="bg-[#12161F] border border-slate-800 rounded-lg p-3 flex flex-col gap-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 font-medium text-amber-300">
                  <Sparkles className="w-4 h-4" />
                  Operador `particles` (Determinista)
                </div>
                <div className="flex items-center gap-1.5">
                  {selectedClip && !particlesEffect && (
                    <button
                      type="button"
                      onClick={() => onAddClipEffect(selectedClip.id, 'particles')}
                      className="px-2 py-1 rounded border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 text-[11px] text-amber-200 cursor-pointer"
                    >
                      + En clip actual
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => ensureProjectNodeOperator('particles')}
                    className="px-2 py-1 rounded border border-slate-700 bg-[#0B0D12] hover:bg-slate-800 text-[11px] text-slate-200 cursor-pointer"
                  >
                    Activar en Nodos
                  </button>
                </div>
              </div>

              {particlesEffect && selectedClip ? (
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <label className="flex flex-col gap-0.5 text-slate-400">
                    Preset
                    <select
                      value={String(particlesEffect.params.preset ?? 'sparks')}
                      onChange={(e) =>
                        onUpdateClipEffectParams(selectedClip.id, particlesEffect.id, {
                          ...particlesEffect.params,
                          preset: e.target.value,
                        })
                      }
                      className="bg-[#0B0D12] border border-slate-700 rounded px-2 py-1 text-slate-200"
                    >
                      <option value="sparks">Sparks</option>
                      <option value="dust">Dust</option>
                      <option value="snow">Snow</option>
                      <option value="confetti">Confetti</option>
                      <option value="smoke">Smoke</option>
                    </select>
                  </label>
                  <label className="flex flex-col gap-0.5 text-slate-400">
                    Semilla (PRNG)
                    <input
                      type="number"
                      value={Number(particlesEffect.params.seed ?? 1337)}
                      onChange={(e) =>
                        onUpdateClipEffectParams(selectedClip.id, particlesEffect.id, {
                          ...particlesEffect.params,
                          seed: Number(e.target.value),
                        })
                      }
                      className="bg-[#0B0D12] border border-slate-700 rounded px-2 py-1 text-slate-200 font-mono"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5 text-slate-400">
                    Densidad ({Number(particlesEffect.params.density ?? 45)})
                    <input
                      type="range"
                      min={1}
                      max={100}
                      value={Number(particlesEffect.params.density ?? 45)}
                      onChange={(e) =>
                        onUpdateClipEffectParams(selectedClip.id, particlesEffect.id, {
                          ...particlesEffect.params,
                          density: Number(e.target.value),
                        })
                      }
                      className="accent-amber-500"
                    />
                  </label>
                  <label className="flex flex-col gap-0.5 text-slate-400">
                    Turbulencia ({Number(particlesEffect.params.turbulence ?? 0.35).toFixed(2)})
                    <input
                      type="range"
                      min={0}
                      max={3}
                      step={0.05}
                      value={Number(particlesEffect.params.turbulence ?? 0.35)}
                      onChange={(e) =>
                        onUpdateClipEffectParams(selectedClip.id, particlesEffect.id, {
                          ...particlesEffect.params,
                          turbulence: Number(e.target.value),
                        })
                      }
                      className="accent-amber-500"
                    />
                  </label>
                </div>
              ) : (
                <p className="text-[11px] text-slate-400">
                  Simulación con paso fijo (1/120s), PRNG reproducible por semilla y caché de snapshots
                  para paridad exacta entre Preview, scrubbing y exportación FFmpeg.
                </p>
              )}
            </div>

            {/* Scene 3D Operator */}
            <div className="bg-[#12161F] border border-slate-800 rounded-lg p-3 flex flex-col gap-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 font-medium text-cyan-300">
                  <Box className="w-4 h-4" />
                  Operador `scene_3d` (Frame-by-Frame)
                </div>
                <button
                  type="button"
                  onClick={() => ensureProjectNodeOperator('scene_3d')}
                  className="px-2 py-1 rounded border border-cyan-500/40 bg-cyan-500/15 hover:bg-cyan-500/25 text-[11px] text-cyan-200 cursor-pointer"
                >
                  Activar en Nodos
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2 text-[11px]">
                <label className="flex flex-col gap-0.5 text-slate-400">
                  Shader
                  <select
                    value={scene3d.shaderMode}
                    onChange={(e) =>
                      onUpdateScene3D(
                        { shaderMode: e.target.value as Scene3DState['shaderMode'] },
                        'Shader Scene3D'
                      )
                    }
                    className="bg-[#0B0D12] border border-slate-700 rounded px-2 py-1 text-slate-200"
                  >
                    <option value="pbr">PBR</option>
                    <option value="cel">Cel / Toon</option>
                    <option value="specular">Specular</option>
                  </select>
                </label>

                <label className="flex flex-col gap-0.5 text-slate-400">
                  Velocidad giro ({(scene3d.animRotationSpeedRadPerSec ?? 0).toFixed(2)} rad/s)
                  <input
                    type="range"
                    min={-3}
                    max={3}
                    step={0.1}
                    value={scene3d.animRotationSpeedRadPerSec ?? 0}
                    onChange={(e) =>
                      onUpdateScene3D(
                        { animRotationSpeedRadPerSec: Number(e.target.value) },
                        'Velocidad rotación Scene3D'
                      )
                    }
                    className="accent-cyan-500"
                  />
                </label>

                <label className="flex flex-col gap-0.5 text-slate-400">
                  Explode ({scene3d.explodeAmount.toFixed(2)})
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.02}
                    value={scene3d.explodeAmount}
                    onChange={(e) =>
                      onUpdateScene3D(
                        { explodeAmount: Number(e.target.value) },
                        'Explode Scene3D'
                      )
                    }
                    className="accent-cyan-500"
                  />
                </label>

                <label className="flex items-center gap-2 text-slate-300 pt-4">
                  <input
                    type="checkbox"
                    checked={Boolean(scene3d.transparentBackground)}
                    onChange={(e) =>
                      onUpdateScene3D(
                        { transparentBackground: e.target.checked },
                        'Alfa transparente Scene3D'
                      )
                    }
                  />
                  Fondo transparente (Alfa)
                </label>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
};

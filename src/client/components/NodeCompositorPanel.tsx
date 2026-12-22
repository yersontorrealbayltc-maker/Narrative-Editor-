import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  GitBranch,
  Plus,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { EngineOrchestratorPlan } from '../../core/architecture/contracts';
import type {
  CompositorNode,
  CompositorNodeKind,
  KeyframeEasing,
  MediaAsset,
  NodeCompileStatus,
  NodeGraph,
  NodePortDataType,
} from '../../core/types';
import {
  compileCompositorGraph,
  createBase5NodeGraph,
  createCinematicNodeGraphPreset,
  createNodeTemplate,
  CURRENT_NODE_GRAPH_VERSION,
  evaluateNodeParamAtTime,
  isNodeKindImplemented,
  NODE_DEFINITIONS,
  NODE_PORT_TYPE_META,
  removeNodeParamKeyframe,
  upsertNodeParamKeyframe,
  validateEdgeConnection,
} from '../../core/compositor/nodeGraph';
import type { SurfaceCacheStats } from '../../core/compositor/surfaceCache';
import {
  getOperator,
  getOperatorCompatibilityWarning,
  isOperatorFullySupported,
  listOperators,
} from '../../core/operators';
import type {
  NodeExecutionReport,
  NodeRuntimeStatus,
} from '../compositor/canvasCompositor';

interface NodeCompositorPanelProps {
  graph: NodeGraph;
  mediaAssets?: MediaAsset[];
  currentTimeSec?: number;
  nodeReports?: Record<string, NodeExecutionReport>;
  cacheStats?: SurfaceCacheStats | null;
  orchestratorPlan?: EngineOrchestratorPlan | null;
  runtimeError?: string | null;
  editingTargetLabel?: string | null;
  onBackToProjectGraph?: () => void;
  onChangeGraph: (next: NodeGraph) => void;
}

const ACTIVE_NODE_TYPES: Array<{ kind: CompositorNodeKind; label: string; accent: string }> =
  listOperators()
    .filter((op) => op.id !== 'output' && isOperatorFullySupported(op.id))
    .map((op) => ({ kind: op.id, label: op.label, accent: op.accent }));

const PENDING_NODE_TYPES: Array<{ kind: CompositorNodeKind; label: string; accent: string }> =
  listOperators()
    .filter((op) => op.id !== 'output' && !isOperatorFullySupported(op.id))
    .map((op) => ({ kind: op.id, label: op.label, accent: op.accent }));

const PARAM_RANGES: Record<string, { label: string; min: number; max: number; step: number }> =
  Object.fromEntries(
    listOperators().flatMap((op) =>
      op.params
        .filter((p) => p.kind === 'number')
        .map((p) => [
          p.key,
          {
            label: p.label,
            min: p.min ?? -10,
            max: p.max ?? 10,
            step: p.step ?? 0.05,
          },
        ])
    )
  );

const PORT_SHORT_LABELS: Record<NodePortDataType, string> = {
  image: 'img',
  mask: 'msk',
  audio: 'aud',
  scalar: 'num',
  color: 'rgb',
  lut: 'lut',
};

export const NodeCompositorPanel: React.FC<NodeCompositorPanelProps> = ({
  graph,
  mediaAssets = [],
  currentTimeSec = 0,
  nodeReports = {},
  cacheStats = null,
  orchestratorPlan = null,
  runtimeError = null,
  editingTargetLabel = null,
  onBackToProjectGraph,
  onChangeGraph,
}) => {
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(
    graph.nodes[0]?.id ?? null
  );
  const [connectFrom, setConnectFrom] = useState<{
    nodeId: string;
    portName: string;
    dataType: NodePortDataType;
  } | null>(null);
  const [graphError, setGraphError] = useState<string | null>(null);
  const [newKeyframeEasing, setNewKeyframeEasing] = useState<KeyframeEasing>('linear');

  const compiled = useMemo(() => compileCompositorGraph(graph), [graph]);
  const nodeMap = useMemo(
    () => new Map(graph.nodes.map((n) => [n.id, n])),
    [graph.nodes]
  );

  const selectedNode = useMemo(
    () => graph.nodes.find((n) => n.id === selectedNodeId) ?? null,
    [graph.nodes, selectedNodeId]
  );

  const executionSummary = useMemo(() => {
    let executed = 0;
    let cached = 0;
    let skipped = 0;
    let pending = 0;
    let errors = 0;
    let totalMs = 0;

    for (const node of graph.nodes) {
      const report = nodeReports[node.id];
      const diag = compiled.nodeDiagnostics[node.id];
      const status = report?.status ?? diag?.status ?? 'idle';
      if (report?.durationMs) totalMs += report.durationMs;
      if (status === 'executed') executed++;
      else if (status === 'cached') cached++;
      else if (status === 'skipped') skipped++;
      else if (status === 'pending') pending++;
      else if (status === 'error') errors++;
    }

    return { executed, cached, skipped, pending, errors, totalMs };
  }, [graph.nodes, nodeReports, compiled.nodeDiagnostics]);

  const handleDragNode = (e: React.PointerEvent, node: CompositorNode) => {
    e.stopPropagation();
    setSelectedNodeId(node.id);
    const startX = e.clientX;
    const startY = e.clientY;
    const initX = node.x;
    const initY = node.y;

    const onMove = (ev: PointerEvent) => {
      const nx = Math.max(8, Math.round(initX + (ev.clientX - startX)));
      const ny = Math.max(8, Math.round(initY + (ev.clientY - startY)));
      onChangeGraph({
        ...graph,
        nodes: graph.nodes.map((n) => (n.id === node.id ? { ...n, x: nx, y: ny } : n)),
      });
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const applyValidatedEdge = (
    fromNodeId: string,
    fromPort: string,
    targetNodeId: string,
    targetPortName: string
  ): boolean => {
    setGraphError(null);
    const check = validateEdgeConnection(
      graph,
      fromNodeId,
      fromPort,
      targetNodeId,
      targetPortName
    );
    if (!check.ok) {
      setGraphError(check.error ?? 'Conexión inválida entre puertos.');
      return false;
    }

    const edgeId = `edge_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    const filteredEdges = graph.edges.filter(
      (e) => !(e.toNodeId === targetNodeId && e.toPort === targetPortName)
    );

    onChangeGraph({
      ...graph,
      edges: [
        ...filteredEdges,
        {
          id: edgeId,
          fromNodeId,
          fromPort,
          toNodeId: targetNodeId,
          toPort: targetPortName,
        },
      ],
    });
    return true;
  };

  const handleConnectTo = (targetNodeId: string, targetPortName: string) => {
    if (!connectFrom) return;
    applyValidatedEdge(connectFrom.nodeId, connectFrom.portName, targetNodeId, targetPortName);
    setConnectFrom(null);
  };

  const handleSetInputPortSource = (
    targetNodeId: string,
    targetPortName: string,
    encodedSource: string
  ) => {
    setGraphError(null);
    if (!encodedSource) {
      onChangeGraph({
        ...graph,
        edges: graph.edges.filter(
          (e) => !(e.toNodeId === targetNodeId && e.toPort === targetPortName)
        ),
      });
      return;
    }
    const [fromNodeId, fromPort] = encodedSource.split('::');
    if (!fromNodeId || !fromPort) return;
    applyValidatedEdge(fromNodeId, fromPort, targetNodeId, targetPortName);
  };

  const handleAddNode = (kind: CompositorNodeKind) => {
    const id = `node_${Date.now().toString(36)}`;
    const nextNode = createNodeTemplate(kind, id);
    onChangeGraph({
      ...graph,
      nodes: [...graph.nodes, nextNode],
    });
    setSelectedNodeId(id);
    setGraphError(null);
  };

  const handleRemoveNode = (nodeId: string) => {
    const node = graph.nodes.find((n) => n.id === nodeId);
    if (!node || node.kind === 'output') return;
    onChangeGraph({
      ...graph,
      nodes: graph.nodes.filter((n) => n.id !== nodeId),
      edges: graph.edges.filter((e) => e.fromNodeId !== nodeId && e.toNodeId !== nodeId),
    });
    if (selectedNodeId === nodeId) setSelectedNodeId(null);
    setGraphError(null);
  };

  const borderForKind = (kind: CompositorNodeKind) => {
    if (kind === 'output') return 'border-red-500/70';
    return (
      ACTIVE_NODE_TYPES.find((t) => t.kind === kind)?.accent ??
      PENDING_NODE_TYPES.find((t) => t.kind === kind)?.accent ??
      'border-slate-700'
    );
  };

  const statusBadgeForNode = (node: CompositorNode) => {
    const report = nodeReports[node.id] as NodeExecutionReport | undefined;
    const diag = compiled.nodeDiagnostics[node.id] as
      | { status: NodeCompileStatus; message?: string }
      | undefined;
    const status: NodeRuntimeStatus | NodeCompileStatus =
      report?.status ?? diag?.status ?? 'ready';
    const message = report?.message ?? diag?.message;
    switch (status) {
      case 'cached':
        return { text: 'Caché', cls: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30', message };
      case 'executed':
        return { text: 'Ejecutado', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30', message };
      case 'ready':
      case 'idle':
        return { text: 'Listo', cls: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25', message };
      case 'skipped':
        return { text: 'Omitido', cls: 'bg-slate-700/40 text-slate-400 border-slate-700', message };
      case 'pending':
        return { text: 'Pendiente', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30', message };
      case 'cancelled':
        return { text: 'Cancelado', cls: 'bg-slate-600/25 text-slate-300 border-slate-600', message };
      case 'error':
      default:
        return { text: 'Error', cls: 'bg-red-500/20 text-red-300 border-red-500/40', message };
    }
  };

  const updateNodeParam = (
    nodeId: string,
    key: string,
    val: string | number | boolean
  ) => {
    setGraphError(null);
    onChangeGraph({
      ...graph,
      nodes: graph.nodes.map((n) =>
        n.id === nodeId
          ? {
              ...n,
              params: {
                ...n.params,
                [key]: val,
              },
            }
          : n
      ),
    });
  };

  const handleUpsertNodeKeyframe = (
    nodeId: string,
    paramKey: string,
    value: number
  ) => {
    setGraphError(null);
    onChangeGraph(
      upsertNodeParamKeyframe(
        graph,
        nodeId,
        paramKey,
        currentTimeSec,
        value,
        newKeyframeEasing
      )
    );
  };

  const handleRemoveNodeKeyframe = (nodeId: string, keyframeId: string) => {
    setGraphError(null);
    onChangeGraph(removeNodeParamKeyframe(graph, nodeId, keyframeId));
  };

  const combinedErrors = [
    ...(graphError ? [graphError] : []),
    ...(runtimeError ? [runtimeError] : []),
    ...compiled.errors,
  ];

  return (
    <section
      className="flex-1 min-w-0 bg-[#0B0D12] flex flex-col border-b border-slate-800/80"
      aria-label="Compositor por Nodos DAG"
    >
      {/* Toolbar */}
      <div className="min-h-10 px-3 py-1.5 border-b border-slate-800/80 bg-[#10131A] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs min-w-0">
          {onBackToProjectGraph && (
            <button
              type="button"
              onClick={onBackToProjectGraph}
              className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 bg-[#141822] hover:bg-slate-800 text-[11px] text-slate-200 cursor-pointer"
            >
              <ArrowLeft className="w-3 h-3" />
              Grafo Proyecto
            </button>
          )}
          <GitBranch className="w-4 h-4 text-violet-400 shrink-0" />
          <span className="font-medium text-white truncate">
            {editingTargetLabel ? `Nodos · ${editingTargetLabel}` : 'Compositor Nodal DAG'}
          </span>
          <span className="text-slate-600 hidden lg:inline">·</span>
          <span className="text-slate-400 text-[11px] truncate hidden lg:inline">
            Ruta activa:{' '}
            {compiled.orderedActiveNodes.length > 0
              ? compiled.orderedActiveNodes.map((n) => n.label).join(' → ')
              : 'Sin salida conectada'}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          {graph.enabled && (
            <div className="hidden xl:flex items-center gap-1.5 text-[10px] font-mono text-slate-400 px-2 py-0.5 rounded bg-[#0B0D12] border border-slate-800 tabular-nums">
              <span className="text-slate-500">v{graph.version ?? CURRENT_NODE_GRAPH_VERSION}</span>
              <span className="text-emerald-300">Ej:{executionSummary.executed}</span>
              <span className="text-cyan-300">Caché:{executionSummary.cached}</span>
              <span>Om:{executionSummary.skipped}</span>
              {cacheStats && (
                <span className="text-sky-300" title={`Hits:${cacheStats.hits} Miss:${cacheStats.misses} Evict:${cacheStats.evicted}`}>
                  {(cacheStats.memoryBytesUsed / (1024 * 1024)).toFixed(1)}/
                  {Math.round(cacheStats.maxMemoryBytes / (1024 * 1024))}MB
                </span>
              )}
              {executionSummary.pending > 0 && (
                <span className="text-amber-300">Pend:{executionSummary.pending}</span>
              )}
              {executionSummary.errors > 0 && (
                <span className="text-red-300">Err:{executionSummary.errors}</span>
              )}
              <span className="text-slate-500">{executionSummary.totalMs.toFixed(1)}ms</span>
            </div>
          )}

          <label
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 bg-[#141822] text-[11px] text-slate-300"
            title="Límite máximo de memoria RAM para la caché LRU por nodo"
          >
            <span className="text-slate-400">Caché:</span>
            <select
              aria-label="Límite de memoria de caché nodal"
              value={graph.cacheMemoryLimitMb ?? 64}
              onChange={(e) =>
                onChangeGraph({
                  ...graph,
                  cacheMemoryLimitMb: Number(e.target.value),
                })
              }
              className="bg-transparent text-slate-100 font-mono text-[11px] outline-none cursor-pointer"
            >
              <option value={16} className="bg-[#141822]">16 MB</option>
              <option value={32} className="bg-[#141822]">32 MB</option>
              <option value={64} className="bg-[#141822]">64 MB</option>
              <option value={128} className="bg-[#141822]">128 MB</option>
              <option value={256} className="bg-[#141822]">256 MB</option>
            </select>
          </label>

          <button
            type="button"
            onClick={() => {
              setGraphError(null);
              onChangeGraph(createBase5NodeGraph(true));
            }}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 bg-[#141822] hover:bg-slate-800 text-[11px] text-slate-200 cursor-pointer"
            title="Cargar grafo operativo de 5 nodos base (Media In, Color, Transform, Merge, Output)"
          >
            <Sparkles className="w-3 h-3 text-blue-400" />
            Preset 5 Nodos Base
          </button>

          <button
            type="button"
            onClick={() => {
              setGraphError(null);
              onChangeGraph(createCinematicNodeGraphPreset(true));
            }}
            className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-700 bg-[#141822] hover:bg-slate-800 text-[11px] text-slate-200 cursor-pointer"
            title="Cargar cadena cinematográfica real (Color + Glow + Viñeta)"
          >
            Look Cinematográfico
          </button>

          <label
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border text-[11px] font-medium cursor-pointer ${
              graph.enabled
                ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                : 'border-slate-700 bg-[#141822] text-slate-300'
            }`}
          >
            <input
              type="checkbox"
              checked={graph.enabled}
              onChange={(e) =>
                onChangeGraph({ ...graph, enabled: e.target.checked })
              }
              className="accent-emerald-500"
            />
            {graph.enabled ? (
              <span className="inline-flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                Activo en visor y FFmpeg
              </span>
            ) : (
              <span>Bypass (no aplicado)</span>
            )}
          </label>
        </div>
      </div>

      {combinedErrors.length > 0 && (
        <div className="px-3 py-1.5 bg-red-500/15 border-b border-red-500/30 text-xs text-red-200 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
            <span>{combinedErrors[0]}</span>
          </div>
          {graphError && (
            <button
              type="button"
              onClick={() => setGraphError(null)}
              className="text-[11px] text-red-300 hover:text-white underline cursor-pointer"
            >
              Ocultar
            </button>
          )}
        </div>
      )}

      {!combinedErrors.length && compiled.hasPendingActiveNodes && (
        <div className="px-3 py-1.5 bg-amber-500/15 border-b border-amber-500/30 text-[11px] text-amber-200 flex items-center gap-2">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span>
            Hay nodos pendientes conectados a la salida ({compiled.pendingNodeIds.length}). Sustitúyelos o desactívalos para poder exportar sin errores.
          </span>
        </div>
      )}

      {orchestratorPlan?.memoryWarning && (
        <div className="px-3 py-1 bg-amber-500/10 border-b border-amber-500/25 text-[11px] text-amber-200 flex items-center gap-2">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span>{orchestratorPlan.memoryWarning}</span>
        </div>
      )}

      {compiled.migrationNotes && compiled.migrationNotes.length > 0 && (
        <div className="px-3 py-1 bg-sky-500/10 border-b border-sky-500/25 text-[10px] text-sky-200">
          Migración automática de grafo: {compiled.migrationNotes[0]}
        </div>
      )}

      {connectFrom && (
        <div className="px-3 py-1 bg-blue-500/15 border-b border-blue-500/30 text-[11px] text-blue-200 flex items-center justify-between gap-2">
          <span>
            Conectando desde{' '}
            <strong>{nodeMap.get(connectFrom.nodeId)?.label ?? connectFrom.nodeId}</strong>:{' '}
            puerto <code className="font-mono">{connectFrom.portName}</code> ({connectFrom.dataType}). Haz clic en un puerto de entrada válido (verde).
          </span>
          <button
            type="button"
            onClick={() => setConnectFrom(null)}
            className="text-blue-200 hover:text-white underline cursor-pointer"
          >
            Cancelar conexión
          </button>
        </div>
      )}

      <div className="flex-1 min-h-0 flex">
        {/* Node Palette + Canvas */}
        <div className="flex-1 min-w-0 flex flex-col">
          <div className="px-3 py-1.5 border-b border-slate-800/70 bg-[#0F1219] space-y-1">
            <div className="flex items-center gap-1.5 overflow-x-auto">
              <span className="text-[10px] uppercase tracking-wide text-emerald-400 font-semibold shrink-0 pr-1">
                Activos:
              </span>
              {ACTIVE_NODE_TYPES.map((nt) => (
                <button
                  key={nt.kind}
                  type="button"
                  onClick={() => handleAddNode(nt.kind)}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-700 bg-[#141822] hover:bg-slate-800 text-[11px] text-slate-200 whitespace-nowrap cursor-pointer"
                >
                  <Plus className="w-3 h-3 text-emerald-400" />
                  {nt.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto">
              <span className="text-[10px] uppercase tracking-wide text-amber-400/90 font-semibold shrink-0 pr-1">
                Pendientes:
              </span>
              {PENDING_NODE_TYPES.map((nt) => (
                <button
                  key={nt.kind}
                  type="button"
                  onClick={() => handleAddNode(nt.kind)}
                  title="Nodo experimental pendiente de motor en fase futura (no exportable en FFmpeg)"
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-amber-500/30 bg-amber-500/5 hover:bg-amber-500/15 text-[11px] text-amber-200/80 whitespace-nowrap cursor-pointer"
                >
                  <Plus className="w-3 h-3 text-amber-400" />
                  {nt.label} (Pendiente)
                </button>
              ))}
            </div>
          </div>

          <div
            className="flex-1 relative overflow-auto bg-[#080A0E]"
            onClick={() => {
              if (connectFrom) setConnectFrom(null);
            }}
            style={{
              backgroundImage:
                'radial-gradient(rgba(148, 163, 184, 0.14) 1px, transparent 1px)',
              backgroundSize: '20px 20px',
            }}
          >
            {/* SVG Edges */}
            <svg className="absolute inset-0 w-[1400px] h-[700px] pointer-events-none">
              {graph.edges.map((edge) => {
                const from = nodeMap.get(edge.fromNodeId);
                const to = nodeMap.get(edge.toNodeId);
                if (!from || !to) return null;
                const fromDef = NODE_DEFINITIONS[from.kind];
                const toDef = NODE_DEFINITIONS[to.kind];
                const fromPortIndex = Math.max(
                  0,
                  fromDef.outputs.findIndex((p) => p.name === edge.fromPort)
                );
                const toPortIndex = Math.max(
                  0,
                  toDef.inputs.findIndex((p) => p.name === edge.toPort)
                );
                const x1 = from.x + 196;
                const y1 = from.y + 42 + fromPortIndex * 22;
                const x2 = to.x;
                const y2 = to.y + 42 + toPortIndex * 22;
                const cx = (x1 + x2) / 2;

                const toStatus =
                  nodeReports[to.id]?.status ?? compiled.nodeDiagnostics[to.id]?.status;
                const isErrorEdge = toStatus === 'error';
                const isActiveEdge = compiled.requiredNodeIds.includes(edge.toNodeId);
                return (
                  <g key={edge.id}>
                    <path
                      d={`M ${x1} ${y1} C ${cx} ${y1}, ${cx} ${y2}, ${x2} ${y2}`}
                      stroke={
                        isErrorEdge ? '#F87171' : isActiveEdge ? '#60A5FA' : '#475569'
                      }
                      strokeWidth={isErrorEdge ? 2.4 : isActiveEdge ? 2.2 : 1.5}
                      strokeDasharray={isActiveEdge ? undefined : '4 3'}
                      fill="none"
                      opacity={0.9}
                    />
                  </g>
                );
              })}
            </svg>

            {/* Nodes */}
            {graph.nodes.map((node) => {
              const def = NODE_DEFINITIONS[node.kind];
              const isSelected = node.id === selectedNodeId;
              const isEnabled = node.enabled !== false;
              const implemented = isNodeKindImplemented(node.kind);
              const badge = statusBadgeForNode(node);

              return (
                <div
                  key={node.id}
                  onPointerDown={(e) => handleDragNode(e, node)}
                  style={{ left: node.x, top: node.y, width: 196 }}
                  className={`absolute rounded-lg border bg-[#12161F] shadow-md select-none cursor-grab active:cursor-grabbing ${borderForKind(
                    node.kind
                  )} ${isSelected ? 'ring-2 ring-white/80' : ''} ${
                    !isEnabled ? 'opacity-55' : ''
                  }`}
                >
                  <div className="px-2.5 py-1.5 border-b border-slate-800 flex items-center justify-between gap-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={isEnabled}
                        onPointerDown={(e) => e.stopPropagation()}
                        onChange={(e) => {
                          e.stopPropagation();
                          onChangeGraph({
                            ...graph,
                            nodes: graph.nodes.map((n) =>
                              n.id === node.id ? { ...n, enabled: e.target.checked } : n
                            ),
                          });
                        }}
                        title="Activar/desactivar nodo"
                        className="accent-blue-500 cursor-pointer shrink-0"
                      />
                      <span className="text-[11px] font-medium text-white truncate">
                        {node.label}
                      </span>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <span
                        title={badge.message}
                        className={`text-[9px] px-1 py-0.5 rounded border ${badge.cls}`}
                      >
                        {badge.text}
                      </span>
                      {node.kind !== 'output' && (
                        <button
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleRemoveNode(node.id);
                          }}
                          className="text-slate-500 hover:text-red-400 cursor-pointer"
                          title="Eliminar nodo"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>

                  {!implemented && (
                    <div className="px-2.5 py-0.5 bg-amber-500/10 text-[9px] text-amber-300 border-b border-slate-800/80">
                      Pendiente de motor (no exportable)
                    </div>
                  )}

                  {badge.message && (nodeReports[node.id]?.status === 'error' || compiled.nodeDiagnostics[node.id]?.status === 'error') && (
                    <div className="px-2.5 py-0.5 bg-red-500/15 text-[9px] text-red-200 border-b border-red-500/30 truncate" title={badge.message}>
                      {badge.message}
                    </div>
                  )}

                  <div className="px-2.5 py-2 flex items-start justify-between gap-2 text-[10px]">
                    {/* Input Ports Column */}
                    <div className="flex flex-col gap-1">
                      {def.inputs.length > 0 ? (
                        def.inputs.map((port) => {
                          const hasEdge = graph.edges.some(
                            (e) => e.toNodeId === node.id && e.toPort === port.name
                          );
                          const connCheck = connectFrom
                            ? validateEdgeConnection(
                                graph,
                                connectFrom.nodeId,
                                connectFrom.portName,
                                node.id,
                                port.name
                              )
                            : null;
                          const portCls = connCheck
                            ? connCheck.ok
                              ? 'border-emerald-400 text-emerald-200 bg-emerald-500/20'
                              : 'border-red-500/60 text-red-300/70 bg-red-500/10 cursor-not-allowed'
                            : hasEdge
                              ? 'border-blue-500/50 text-blue-200 bg-blue-500/10'
                              : 'border-slate-700 text-slate-400 hover:border-slate-500';
                          return (
                            <button
                              key={port.name}
                              type="button"
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleConnectTo(node.id, port.name);
                              }}
                              title={
                                connCheck && !connCheck.ok
                                  ? connCheck.error
                                  : `Entrada ${port.label} (${port.dataType})${port.required ? ' · obligatoria' : ''}`
                              }
                              className={`px-1.5 py-0.5 rounded border text-left cursor-pointer ${portCls}`}
                            >
                              ● {port.label}{' '}
                              <span
                                className={`text-[8px] font-mono px-1 rounded border ${NODE_PORT_TYPE_META[port.dataType].badgeClass}`}
                              >
                                {PORT_SHORT_LABELS[port.dataType]}
                              </span>
                            </button>
                          );
                        })
                      ) : (
                        <span className="text-slate-500 py-0.5">Origen</span>
                      )}
                    </div>

                    {/* Output Ports Column */}
                    <div className="flex flex-col items-end gap-1">
                      {def.outputs.length > 0 ? (
                        def.outputs.map((port) => {
                          const isConnectingSource =
                            connectFrom?.nodeId === node.id &&
                            connectFrom?.portName === port.name;
                          return (
                            <button
                              key={port.name}
                              type="button"
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation();
                                setGraphError(null);
                                setConnectFrom(
                                  isConnectingSource
                                    ? null
                                    : {
                                        nodeId: node.id,
                                        portName: port.name,
                                        dataType: port.dataType,
                                      }
                                );
                              }}
                              title={`Salida ${port.label} (${port.dataType})`}
                              className={`px-1.5 py-0.5 rounded border cursor-pointer ${
                                isConnectingSource
                                  ? 'border-blue-400 bg-blue-500/25 text-blue-100'
                                  : 'border-slate-700 text-slate-300 hover:border-blue-500'
                              }`}
                            >
                              {isConnectingSource ? (
                                'Conectando...'
                              ) : (
                                <>
                                  <span
                                    className={`text-[8px] font-mono px-1 rounded border mr-1 ${NODE_PORT_TYPE_META[port.dataType].badgeClass}`}
                                  >
                                    {PORT_SHORT_LABELS[port.dataType]}
                                  </span>
                                  {port.label} →
                                </>
                              )}
                            </button>
                          );
                        })
                      ) : (
                        <span className="text-emerald-400 py-0.5 font-medium">Salida</span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Selected Node Params Inspector */}
        <div className="w-76 shrink-0 border-l border-slate-800/80 bg-[#10131A] p-3 overflow-y-auto space-y-3 text-xs">
          <p className="font-medium text-slate-200">Parámetros del nodo</p>
          {selectedNode ? (
            <div className="space-y-3">
              <div className="p-2 rounded bg-[#141821] border border-slate-800 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-white">{selectedNode.label}</span>
                  <span
                    className={`text-[10px] px-1.5 py-0.5 rounded border ${
                      statusBadgeForNode(selectedNode).cls
                    }`}
                  >
                    {statusBadgeForNode(selectedNode).text}
                  </span>
                </div>
                <p className="text-[10px] font-mono text-slate-400">
                  {selectedNode.kind} v{NODE_DEFINITIONS[selectedNode.kind].version} · {selectedNode.id}
                </p>
                <p className="text-[11px] text-slate-400">
                  {NODE_DEFINITIONS[selectedNode.kind].description}
                </p>
                {(() => {
                  const compatWarn = getOperatorCompatibilityWarning(selectedNode.kind);
                  const opMeta = getOperator(selectedNode.kind);
                  return (
                    <>
                      {opMeta && (
                        <p className="text-[10px] text-slate-500">
                          Preview: {opMeta.capabilities.previewSupported ? 'Sí' : 'No'} · FFmpeg:{' '}
                          {opMeta.capabilities.exportSupported ? 'Sí' : 'No'} · Caché:{' '}
                          {opMeta.capabilities.cacheable ? 'Sí' : 'No'}
                        </p>
                      )}
                      {compatWarn && (
                        <p className="text-[10px] text-amber-300 pt-0.5">{compatWarn}</p>
                      )}
                    </>
                  );
                })()}
                {statusBadgeForNode(selectedNode).message && (
                  <p className="text-[10px] text-amber-300/90 pt-0.5">
                    {statusBadgeForNode(selectedNode).message}
                  </p>
                )}
              </div>

              {/* Formal Input Port Assignment */}
              {NODE_DEFINITIONS[selectedNode.kind].inputs.length > 0 && (
                <div className="p-2 rounded bg-[#0E1118] border border-slate-800 space-y-2">
                  <p className="text-[11px] font-medium text-slate-300">
                    Puertos de entrada
                  </p>
                  {NODE_DEFINITIONS[selectedNode.kind].inputs.map((inPort) => {
                    const currentEdge = graph.edges.find(
                      (e) => e.toNodeId === selectedNode.id && e.toPort === inPort.name
                    );
                    const currentVal = currentEdge
                      ? `${currentEdge.fromNodeId}::${currentEdge.fromPort}`
                      : '';
                    return (
                      <div key={inPort.name}>
                        <label className="flex items-center justify-between text-[11px] text-slate-400 mb-1">
                          <span>
                            {inPort.label} ({inPort.dataType})
                            {inPort.required ? ' *' : ''}
                          </span>
                          <span className="font-mono text-[10px] text-slate-500">
                            :{inPort.name}
                          </span>
                        </label>
                        <select
                          aria-label={`Entrada ${inPort.label} de ${selectedNode.label}`}
                          value={currentVal}
                          onChange={(e) =>
                            handleSetInputPortSource(
                              selectedNode.id,
                              inPort.name,
                              e.target.value
                            )
                          }
                          className="w-full px-2 py-1 rounded bg-[#0B0D12] border border-slate-700 text-[11px] text-slate-100"
                        >
                          <option value="">(Sin conectar)</option>
                          {graph.nodes
                            .filter((n) => n.id !== selectedNode.id)
                            .flatMap((srcNode) =>
                              NODE_DEFINITIONS[srcNode.kind].outputs.map((outPort) => {
                                const candidateVal = `${srcNode.id}::${outPort.name}`;
                                const check = validateEdgeConnection(
                                  graph,
                                  srcNode.id,
                                  outPort.name,
                                  selectedNode.id,
                                  inPort.name
                                );
                                return (
                                  <option
                                    key={candidateVal}
                                    value={candidateVal}
                                    disabled={!check.ok && candidateVal !== currentVal}
                                  >
                                    {srcNode.label} : {outPort.label} ({outPort.dataType})
                                    {!check.ok && candidateVal !== currentVal
                                      ? ` — bloqueado`
                                      : ''}
                                  </option>
                                );
                              })
                            )}
                        </select>
                      </div>
                    );
                  })}
                </div>
              )}

              {selectedNode.kind === 'media_in' && (
                <div className="space-y-2">
                  <div>
                    <label className="block text-[11px] text-slate-400 mb-1">
                      Fuente de entrada
                    </label>
                    <select
                      value={String(selectedNode.params.source ?? 'timeline')}
                      onChange={(e) => updateNodeParam(selectedNode.id, 'source', e.target.value)}
                      className="w-full px-2 py-1.5 rounded bg-[#0B0D12] border border-slate-700 text-slate-100"
                    >
                      <option value="timeline">Timeline compuesto</option>
                      <option value="media">Recurso de biblioteca</option>
                    </select>
                  </div>

                  {selectedNode.params.source === 'media' && (
                    <div>
                      <label className="block text-[11px] text-slate-400 mb-1">
                        Archivo multimedia
                      </label>
                      <select
                        value={String(selectedNode.params.mediaId ?? '')}
                        onChange={(e) =>
                          updateNodeParam(selectedNode.id, 'mediaId', e.target.value)
                        }
                        className="w-full px-2 py-1.5 rounded bg-[#0B0D12] border border-slate-700 text-slate-100"
                      >
                        <option value="">Selecciona un recurso...</option>
                        {mediaAssets
                          .filter((m) => m.kind === 'video' || m.kind === 'image')
                          .map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name}
                            </option>
                          ))}
                      </select>
                    </div>
                  )}
                </div>
              )}

              {Object.entries(selectedNode.params)
                .filter(
                  ([key]) =>
                    !(
                      selectedNode.kind === 'media_in' &&
                      (key === 'source' || key === 'mediaId')
                    )
                )
                .map(([key, val]) => {
                  const opMeta = getOperator(selectedNode.kind);
                  const paramSchema = opMeta?.params.find((p) => p.key === key);

                  if (paramSchema?.kind === 'enum' && paramSchema.options) {
                    return (
                      <div key={key}>
                        <label className="block text-[11px] text-slate-400 mb-1">
                          {paramSchema.label}
                        </label>
                        <select
                          value={String(val)}
                          onChange={(e) => updateNodeParam(selectedNode.id, key, e.target.value)}
                          className="w-full px-2 py-1.5 rounded bg-[#0B0D12] border border-slate-700 text-slate-100"
                        >
                          {paramSchema.options.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    );
                  }
                  if (typeof val === 'boolean') {
                    return (
                      <label key={key} className="flex items-center gap-2 text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={val}
                          onChange={(e) => updateNodeParam(selectedNode.id, key, e.target.checked)}
                          className="accent-blue-500"
                        />
                        {paramSchema?.label ?? key}
                      </label>
                    );
                  }
                  if (typeof val === 'number') {
                    const spec =
                      paramSchema &&
                      paramSchema.min !== undefined &&
                      paramSchema.max !== undefined
                        ? {
                            min: paramSchema.min,
                            max: paramSchema.max,
                            step: paramSchema.step ?? 0.05,
                            label: paramSchema.label,
                          }
                        : PARAM_RANGES[key];
                    const displayLabel = paramSchema?.label ?? spec?.label ?? key;
                    const isAnimatable = Boolean(paramSchema?.animatable);
                    const exportAnimatable = paramSchema?.exportAnimatable !== false;
                    const paramKfs = (selectedNode.keyframes ?? [])
                      .filter((k) => k.paramKey === key)
                      .sort((a, b) => a.timeSec - b.timeSec);
                    const evaluatedVal: number =
                      paramKfs.length > 0
                        ? Number(evaluateNodeParamAtTime(selectedNode, key, currentTimeSec))
                        : val;
                    return (
                      <div key={key} className="space-y-1">
                        <div className="flex items-center justify-between gap-1 text-[11px] text-slate-400">
                          <span className="truncate">{displayLabel}</span>
                          <div className="flex items-center gap-1 shrink-0">
                            {paramKfs.length > 0 && !exportAnimatable && (
                              <span
                                className="text-[9px] px-1 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30"
                                title="Animación en visor disponible, pero FFmpeg bloqueará la exportación hasta soporte dinámico"
                              >
                                Solo preview
                              </span>
                            )}
                            <span className="font-mono text-slate-200 tabular-nums">
                              {evaluatedVal.toFixed(2)}
                            </span>
                            {isAnimatable && (
                              <button
                                type="button"
                                onClick={() =>
                                  handleUpsertNodeKeyframe(selectedNode.id, key, evaluatedVal)
                                }
                                title={`Fijar keyframe de ${displayLabel} en ${currentTimeSec.toFixed(2)}s`}
                                className={`px-1 py-0.5 rounded border text-[9px] cursor-pointer ${
                                  paramKfs.length > 0
                                    ? 'border-violet-400/70 bg-violet-500/20 text-violet-200'
                                    : 'border-slate-700 bg-[#0B0D12] text-slate-400 hover:text-white'
                                }`}
                              >
                                ◆ {paramKfs.length > 0 ? paramKfs.length : '+KF'}
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          {spec && (
                            <input
                              type="range"
                              min={spec.min}
                              max={spec.max}
                              step={spec.step}
                              value={evaluatedVal}
                              onChange={(e) => {
                                const nextNum = Number(e.target.value);
                                if (paramKfs.length > 0) {
                                  handleUpsertNodeKeyframe(selectedNode.id, key, nextNum);
                                } else {
                                  updateNodeParam(selectedNode.id, key, nextNum);
                                }
                              }}
                              className="flex-1 accent-blue-500 cursor-pointer"
                            />
                          )}
                          <input
                            type="number"
                            step={spec?.step ?? 0.05}
                            value={Number(evaluatedVal.toFixed(3))}
                            onChange={(e) => {
                              const nextNum = Number(e.target.value);
                              if (paramKfs.length > 0) {
                                handleUpsertNodeKeyframe(selectedNode.id, key, nextNum);
                              } else {
                                updateNodeParam(selectedNode.id, key, nextNum);
                              }
                            }}
                            className="w-16 px-1.5 py-0.5 rounded bg-[#0B0D12] border border-slate-700 font-mono text-[11px] text-slate-100"
                          />
                        </div>
                        {paramKfs.length > 0 && (
                          <div className="pl-2 border-l border-violet-500/40 space-y-1 pt-0.5">
                            <div className="flex items-center justify-between text-[10px] text-slate-400">
                              <span>Curva nuevos KF (t={currentTimeSec.toFixed(2)}s):</span>
                              <select
                                aria-label={`Curva keyframe ${key}`}
                                value={newKeyframeEasing}
                                onChange={(e) =>
                                  setNewKeyframeEasing(e.target.value as KeyframeEasing)
                                }
                                className="bg-[#0B0D12] border border-slate-700 rounded px-1 py-0.5 text-[10px] text-slate-200"
                              >
                                <option value="linear">Linear</option>
                                <option value="ease-in">Ease-in</option>
                                <option value="ease-out">Ease-out</option>
                                <option value="ease-in-out">Ease-in-out</option>
                              </select>
                            </div>
                            {paramKfs.map((kf) => (
                              <div
                                key={kf.id}
                                className="flex items-center justify-between text-[10px] font-mono bg-[#0B0D12] px-1.5 py-0.5 rounded border border-slate-800 text-slate-300"
                              >
                                <span>
                                  {kf.timeSec.toFixed(2)}s → {kf.value.toFixed(2)} ({kf.easing})
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleRemoveNodeKeyframe(selectedNode.id, kf.id)
                                  }
                                  className="text-red-400 hover:text-red-300 cursor-pointer ml-1"
                                  title="Eliminar keyframe"
                                >
                                  ×
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  }
                  return (
                    <div key={key}>
                      <label className="block text-[11px] text-slate-400 mb-1">{key}</label>
                      <input
                        type="text"
                        value={String(val)}
                        onChange={(e) => updateNodeParam(selectedNode.id, key, e.target.value)}
                        className="w-full px-2 py-1 rounded bg-[#0B0D12] border border-slate-700 text-slate-100"
                      />
                    </div>
                  );
                })}

              <div className="pt-2 border-t border-slate-800 space-y-1">
                <p className="text-[11px] text-slate-400">Conexiones activas</p>
                {graph.edges
                  .filter(
                    (e) => e.fromNodeId === selectedNode.id || e.toNodeId === selectedNode.id
                  )
                  .map((edge) => {
                    const fromLbl = nodeMap.get(edge.fromNodeId)?.label ?? edge.fromNodeId;
                    const toLbl = nodeMap.get(edge.toNodeId)?.label ?? edge.toNodeId;
                    return (
                      <div
                        key={edge.id}
                        className="flex items-center justify-between text-[11px] bg-[#141821] px-2 py-1 rounded border border-slate-800"
                      >
                        <span className="truncate font-mono text-slate-300" title={`${fromLbl}:${edge.fromPort} -> ${toLbl}:${edge.toPort}`}>
                          {fromLbl}:{edge.fromPort} → {toLbl}:{edge.toPort}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            onChangeGraph({
                              ...graph,
                              edges: graph.edges.filter((x) => x.id !== edge.id),
                            })
                          }
                          className="text-red-400 hover:text-red-300 ml-1 cursor-pointer"
                          title="Desconectar enlace"
                        >
                          ×
                        </button>
                      </div>
                    );
                  })}
              </div>
            </div>
          ) : (
            <p className="text-slate-500">Selecciona un nodo para editar sus parámetros.</p>
          )}
        </div>
      </div>
    </section>
  );
};

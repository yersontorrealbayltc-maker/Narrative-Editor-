import {
  getOperator,
  getOperatorCompatibilityWarning,
  isOperatorFullySupported,
  OPERATOR_REGISTRY,
  validateOperatorParams,
  type OperatorCapabilities,
} from '../operators';
import type {
  ClipTransform,
  CompiledCompositorGraph,
  CompositorEdge,
  CompositorNode,
  CompositorNodeKind,
  Keyframe,
  KeyframeEasing,
  NarrativeProject,
  NodeCompileDiagnostic,
  NodeGraph,
  NodeParamKeyframe,
  NodePortDataType,
  NodePortSpec,
  TimelineClip,
} from '../types';

export const CURRENT_NODE_GRAPH_VERSION = '2.0.0';

export const ALL_NODE_PORT_DATA_TYPES: readonly NodePortDataType[] = [
  'image',
  'mask',
  'audio',
  'scalar',
  'color',
  'lut',
] as const;

export const NODE_PORT_TYPE_META: Record<
  NodePortDataType,
  { label: string; badgeClass: string; strokeHex: string }
> = {
  image: {
    label: 'Imagen (RGBA)',
    badgeClass: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
    strokeHex: '#38bdf8',
  },
  mask: {
    label: 'Máscara (Alpha)',
    badgeClass: 'bg-fuchsia-500/20 text-fuchsia-300 border-fuchsia-500/40',
    strokeHex: '#e879f9',
  },
  audio: {
    label: 'Audio (PCM)',
    badgeClass: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
    strokeHex: '#34d399',
  },
  scalar: {
    label: 'Escalar (Número)',
    badgeClass: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
    strokeHex: '#fbbf24',
  },
  color: {
    label: 'Color (RGB)',
    badgeClass: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
    strokeHex: '#fb7185',
  },
  lut: {
    label: 'LUT 3D',
    badgeClass: 'bg-violet-500/20 text-violet-300 border-violet-500/40',
    strokeHex: '#a78bfa',
  },
};

/**
 * Strict compatibility matrix between output and input NodePortDataTypes.
 * Only explicitly compatible data types may be connected.
 */
export const PORT_TYPE_COMPATIBILITY: Record<NodePortDataType, readonly NodePortDataType[]> = {
  image: ['image'],
  mask: ['mask'],
  audio: ['audio'],
  scalar: ['scalar'],
  color: ['color'],
  lut: ['lut'],
};

export function arePortTypesCompatible(
  fromType: NodePortDataType,
  toType: NodePortDataType
): boolean {
  const allowed = PORT_TYPE_COMPATIBILITY[fromType];
  return Array.isArray(allowed) && allowed.includes(toType);
}

export interface NodeDefinition {
  kind: CompositorNodeKind;
  version: string;
  label: string;
  category: 'io' | 'video' | 'color' | 'composite' | 'vfx';
  implementedInEngine: boolean;
  capabilities: OperatorCapabilities;
  description: string;
  inputs: NodePortSpec[];
  outputs: NodePortSpec[];
  defaultParams: Record<string, number | string | boolean>;
}

export const NODE_DEFINITIONS: Record<CompositorNodeKind, NodeDefinition> = Object.fromEntries(
  (Object.keys(OPERATOR_REGISTRY) as CompositorNodeKind[]).map((kind) => {
    const op = OPERATOR_REGISTRY[kind];
    return [
      kind,
      {
        kind: op.id,
        version: op.version,
        label: op.label,
        category: op.category,
        implementedInEngine: isOperatorFullySupported(op.id),
        capabilities: op.capabilities,
        description: op.description,
        inputs: op.inputs,
        outputs: op.outputs,
        defaultParams: { ...op.defaultParams },
      },
    ];
  })
) as Record<CompositorNodeKind, NodeDefinition>;

export function isNodeKindImplemented(kind: CompositorNodeKind): boolean {
  return isOperatorFullySupported(kind);
}

export interface NodeGraphMigrationResult {
  graph: NodeGraph;
  migrated: boolean;
  notes: string[];
}

/**
 * Migrates older NodeGraph structures (v1.x / unversioned nodes) to CURRENT_NODE_GRAPH_VERSION
 * while strictly preserving unknown properties on graph and nodes.
 */
export function migrateNodeGraph(graph: NodeGraph): NodeGraphMigrationResult {
  const notes: string[] = [];
  let migrated = false;

  if (graph.version !== CURRENT_NODE_GRAPH_VERSION) {
    notes.push(
      `Grafo migrado de versión ${graph.version ?? '1.0.0 (sin versión)'} a ${CURRENT_NODE_GRAPH_VERSION}.`
    );
    migrated = true;
  }

  const nodeKindById = new Map<string, CompositorNodeKind>();
  const migratedNodes: CompositorNode[] = graph.nodes.map((node) => {
    nodeKindById.set(node.id, node.kind);
    const op = getOperator(node.kind);
    if (!op) return node;

    const targetVersion = op.version;
    let nodeChanged = false;
    const nextParams: Record<string, number | string | boolean> = { ...node.params };

    for (const [k, defVal] of Object.entries(op.defaultParams)) {
      if (nextParams[k] === undefined) {
        nextParams[k] = defVal;
        nodeChanged = true;
      }
    }

    if (node.version !== targetVersion) {
      notes.push(
        `Nodo "${node.label}" (${node.kind}) actualizado de v${node.version ?? '0.0.0'} a v${targetVersion}.`
      );
      nodeChanged = true;
    }

    if (!nodeChanged) return node;
    migrated = true;
    return {
      ...node,
      version: targetVersion,
      params: nextParams,
    };
  });

  // Migrate legacy edge port aliases (e.g. legacy 'in' port on merge -> 'bg')
  const migratedEdges: CompositorEdge[] = graph.edges.map((edge) => {
    const targetKind = nodeKindById.get(edge.toNodeId);
    if (targetKind === 'merge' && edge.toPort === 'in') {
      migrated = true;
      notes.push(
        `Conexión heredada "${edge.id}" al puerto "in" de Merge migrada al puerto formal "bg".`
      );
      return { ...edge, toPort: 'bg' };
    }
    return edge;
  });

  if (!migrated) {
    return { graph, migrated: false, notes };
  }

  return {
    graph: {
      ...graph,
      version: CURRENT_NODE_GRAPH_VERSION,
      nodes: migratedNodes,
      edges: migratedEdges,
    },
    migrated: true,
    notes,
  };
}

export function createDefaultNodeGraph(): NodeGraph {
  return {
    enabled: false,
    nodes: [
      {
        id: 'node_media_1',
        kind: 'media_in',
        label: 'Timeline Video',
        x: 40,
        y: 90,
        enabled: true,
        params: { source: 'timeline' },
      },
      {
        id: 'node_3d_1',
        kind: 'scene_3d',
        label: 'Scene3D',
        x: 40,
        y: 230,
        enabled: true,
        params: { opacity: 0.9, blend: 'screen' },
      },
      {
        id: 'node_color_1',
        kind: 'color_grade',
        label: 'Color Grade 32f',
        x: 260,
        y: 90,
        enabled: true,
        params: { brightness: 0, contrast: 1.08, saturation: 1.1 },
      },
      {
        id: 'node_particles_1',
        kind: 'particles',
        label: 'Partículas VFX',
        x: 260,
        y: 230,
        enabled: true,
        params: { preset: 'sparks', density: 32, speed: 1.2 },
      },
      {
        id: 'node_merge_1',
        kind: 'merge',
        label: 'Merge Composite',
        x: 480,
        y: 150,
        enabled: true,
        params: { mode: 'screen', mix: 0.75 },
      },
      {
        id: 'node_out_1',
        kind: 'output',
        label: 'Output Viewer',
        x: 690,
        y: 150,
        enabled: true,
        params: {},
      },
    ],
    edges: [
      {
        id: 'edge_1',
        fromNodeId: 'node_media_1',
        fromPort: 'out',
        toNodeId: 'node_color_1',
        toPort: 'in',
      },
      {
        id: 'edge_2',
        fromNodeId: 'node_color_1',
        fromPort: 'out',
        toNodeId: 'node_merge_1',
        toPort: 'bg',
      },
      {
        id: 'edge_3',
        fromNodeId: 'node_3d_1',
        fromPort: 'out',
        toNodeId: 'node_particles_1',
        toPort: 'in',
      },
      {
        id: 'edge_4',
        fromNodeId: 'node_particles_1',
        fromPort: 'out',
        toNodeId: 'node_merge_1',
        toPort: 'fg',
      },
      {
        id: 'edge_5',
        fromNodeId: 'node_merge_1',
        fromPort: 'out',
        toNodeId: 'node_out_1',
        toPort: 'in',
      },
    ],
  };
}

/**
 * Ready-to-run 5-node preset using strictly implemented real-time & FFmpeg nodes.
 */
export function createBase5NodeGraph(enabled = true): NodeGraph {
  return {
    enabled,
    nodes: [
      {
        id: 'node_media_base',
        kind: 'media_in',
        label: 'Media In (Timeline)',
        x: 36,
        y: 120,
        enabled: true,
        params: { source: 'timeline', mediaId: '' },
      },
      {
        id: 'node_color_base',
        kind: 'color_grade',
        label: 'Color Grade',
        x: 240,
        y: 50,
        enabled: true,
        params: {
          brightness: 0.02,
          contrast: 1.12,
          saturation: 1.12,
          temperature: 0.1,
          exposure: 0,
        },
      },
      {
        id: 'node_transform_base',
        kind: 'transform_2d',
        label: 'Transform 2D',
        x: 240,
        y: 210,
        enabled: true,
        params: { x: 0, y: 0, scale: 0.96, rotation: 0, anchorX: 0.5, anchorY: 0.5, opacity: 0.85 },
      },
      {
        id: 'node_merge_base',
        kind: 'merge',
        label: 'Merge Composite',
        x: 470,
        y: 120,
        enabled: true,
        params: { mode: 'screen', mix: 0.35 },
      },
      {
        id: 'node_out_base',
        kind: 'output',
        label: 'Output Viewer',
        x: 690,
        y: 120,
        enabled: true,
        params: {},
      },
    ],
    edges: [
      {
        id: 'edge_b1',
        fromNodeId: 'node_media_base',
        fromPort: 'out',
        toNodeId: 'node_color_base',
        toPort: 'in',
      },
      {
        id: 'edge_b2',
        fromNodeId: 'node_media_base',
        fromPort: 'out',
        toNodeId: 'node_transform_base',
        toPort: 'in',
      },
      {
        id: 'edge_b3',
        fromNodeId: 'node_color_base',
        fromPort: 'out',
        toNodeId: 'node_merge_base',
        toPort: 'bg',
      },
      {
        id: 'edge_b4',
        fromNodeId: 'node_transform_base',
        fromPort: 'out',
        toNodeId: 'node_merge_base',
        toPort: 'fg',
      },
      {
        id: 'edge_b5',
        fromNodeId: 'node_merge_base',
        fromPort: 'out',
        toNodeId: 'node_out_base',
        toPort: 'in',
      },
    ],
  };
}

export function createCinematicNodeGraphPreset(enabled = true): NodeGraph {
  return {
    enabled,
    nodes: [
      {
        id: 'node_cin_in',
        kind: 'media_in',
        label: 'Timeline Video',
        x: 32,
        y: 120,
        enabled: true,
        params: { source: 'timeline', mediaId: '' },
      },
      {
        id: 'node_cin_grade',
        kind: 'color_grade',
        label: 'Color Cinematográfico',
        x: 230,
        y: 120,
        enabled: true,
        params: {
          brightness: 0,
          contrast: 1.18,
          saturation: 1.08,
          temperature: 0.16,
          exposure: 0.05,
        },
      },
      {
        id: 'node_cin_glow',
        kind: 'glow',
        label: 'Glow Suave',
        x: 430,
        y: 120,
        enabled: true,
        params: { intensity: 0.3, radius: 12 },
      },
      {
        id: 'node_cin_vig',
        kind: 'vignette',
        label: 'Viñeta Óptica',
        x: 625,
        y: 120,
        enabled: true,
        params: { intensity: 0.42 },
      },
      {
        id: 'node_cin_out',
        kind: 'output',
        label: 'Output',
        x: 820,
        y: 120,
        enabled: true,
        params: {},
      },
    ],
    edges: [
      { id: 'e_c1', fromNodeId: 'node_cin_in', fromPort: 'out', toNodeId: 'node_cin_grade', toPort: 'in' },
      { id: 'e_c2', fromNodeId: 'node_cin_grade', fromPort: 'out', toNodeId: 'node_cin_glow', toPort: 'in' },
      { id: 'e_c3', fromNodeId: 'node_cin_glow', fromPort: 'out', toNodeId: 'node_cin_vig', toPort: 'in' },
      { id: 'e_c4', fromNodeId: 'node_cin_vig', fromPort: 'out', toNodeId: 'node_cin_out', toPort: 'in' },
    ],
  };
}

export function createNodeTemplate(kind: CompositorNodeKind, id: string): CompositorNode {
  const def = NODE_DEFINITIONS[kind];
  return {
    id,
    kind,
    version: def.version,
    label: def.label,
    x: 180,
    y: 120,
    enabled: true,
    params: { ...def.defaultParams },
  };
}

const VALID_NODE_KF_EASINGS = new Set<KeyframeEasing>([
  'linear',
  'ease-in',
  'ease-out',
  'ease-in-out',
]);

export function validateNodeKeyframes(node: CompositorNode): string[] {
  const kfs = node.keyframes;
  if (!kfs || kfs.length === 0) return [];
  const op = getOperator(node.kind);
  if (!op) return [`Keyframes en operador desconocido "${node.kind}".`];

  const errors: string[] = [];
  for (let i = 0; i < kfs.length; i++) {
    const kf = kfs[i];
    const field = op.params.find((p) => p.key === kf.paramKey);
    if (!field) {
      errors.push(
        `Keyframe #${i + 1} en "${node.label}" referencia parámetro inexistente "${kf.paramKey}".`
      );
      continue;
    }
    if (field.kind !== 'number' || !field.animatable) {
      errors.push(
        `Parámetro "${kf.paramKey}" de "${node.label}" no es numérico animable.`
      );
      continue;
    }
    if (typeof kf.timeSec !== 'number' || !Number.isFinite(kf.timeSec) || kf.timeSec < 0) {
      errors.push(
        `Keyframe "${kf.paramKey}" en "${node.label}" tiene tiempo inválido (${String(kf.timeSec)}).`
      );
    }
    if (typeof kf.value !== 'number' || !Number.isFinite(kf.value)) {
      errors.push(
        `Keyframe "${kf.paramKey}" en "${node.label}" tiene valor no finito.`
      );
    } else if (
      (field.min !== undefined && kf.value < field.min) ||
      (field.max !== undefined && kf.value > field.max)
    ) {
      errors.push(
        `Keyframe "${kf.paramKey}" en "${node.label}" fuera de rango [${field.min ?? '-∞'}..${field.max ?? '∞'}].`
      );
    }
    if (!VALID_NODE_KF_EASINGS.has(kf.easing)) {
      errors.push(
        `Curva easing inválida "${String(kf.easing)}" en keyframe "${kf.paramKey}" de "${node.label}".`
      );
    }
  }
  return errors;
}

export function evaluateNodeParamAtTime(
  node: CompositorNode,
  paramKey: string,
  timeSec: number
): number | string | boolean {
  const op = getOperator(node.kind);
  const field = op?.params.find((p) => p.key === paramKey);
  const fallback =
    node.params[paramKey] !== undefined
      ? node.params[paramKey]
      : field?.defaultValue ?? 0;

  if (!field || field.kind !== 'number' || !field.animatable || !node.keyframes?.length) {
    return fallback;
  }

  const matching = node.keyframes
    .filter((k) => k.paramKey === paramKey && Number.isFinite(k.timeSec) && Number.isFinite(k.value))
    .sort((a, b) => a.timeSec - b.timeSec);

  if (matching.length === 0) return fallback;

  const clampVal = (v: number) => {
    let out = v;
    if (field.min !== undefined) out = Math.max(field.min, out);
    if (field.max !== undefined) out = Math.min(field.max, out);
    return out;
  };

  if (timeSec <= matching[0].timeSec) return clampVal(matching[0].value);
  if (timeSec >= matching[matching.length - 1].timeSec) {
    return clampVal(matching[matching.length - 1].value);
  }

  for (let i = 0; i < matching.length - 1; i++) {
    const a = matching[i];
    const b = matching[i + 1];
    if (timeSec >= a.timeSec && timeSec <= b.timeSec) {
      const span = Math.max(0.0001, b.timeSec - a.timeSec);
      const rawT = (timeSec - a.timeSec) / span;
      const easedT = applyEasing(rawT, b.easing);
      return clampVal(a.value + (b.value - a.value) * easedT);
    }
  }
  return fallback;
}

export function evaluateNodeParamsAtTime(
  node: CompositorNode,
  timeSec: number
): Record<string, number | string | boolean> {
  const op = getOperator(node.kind);
  const base: Record<string, number | string | boolean> = {
    ...(op?.defaultParams ?? {}),
    ...node.params,
  };
  if (!node.keyframes || node.keyframes.length === 0) {
    return base;
  }
  const animatedKeys = new Set(node.keyframes.map((k) => k.paramKey));
  for (const key of animatedKeys) {
    base[key] = evaluateNodeParamAtTime(node, key, timeSec);
  }
  return base;
}

export function upsertNodeParamKeyframe(
  graph: NodeGraph,
  nodeId: string,
  paramKey: string,
  timeSec: number,
  value: number,
  easing: KeyframeEasing = 'ease-in-out'
): NodeGraph {
  const safeTime = Math.max(0, Math.round(timeSec * 1000) / 1000);
  return {
    ...graph,
    nodes: graph.nodes.map((node) => {
      if (node.id !== nodeId) return node;
      const op = getOperator(node.kind);
      const field = op?.params.find((p) => p.key === paramKey);
      if (!field || field.kind !== 'number' || !field.animatable) return node;
      let clamped = value;
      if (field.min !== undefined) clamped = Math.max(field.min, clamped);
      if (field.max !== undefined) clamped = Math.min(field.max, clamped);

      const existing = node.keyframes ?? [];
      const idx = existing.findIndex(
        (k) => k.paramKey === paramKey && Math.abs(k.timeSec - safeTime) < 0.02
      );
      const nextKfs: NodeParamKeyframe[] =
        idx >= 0
          ? existing.map((k, i) =>
              i === idx ? { ...k, timeSec: safeTime, value: clamped, easing } : k
            )
          : [
              ...existing,
              {
                id: `nkf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
                paramKey,
                timeSec: safeTime,
                value: clamped,
                easing,
              },
            ];
      nextKfs.sort((a, b) => a.timeSec - b.timeSec);
      return { ...node, keyframes: nextKfs };
    }),
  };
}

export function removeNodeParamKeyframe(
  graph: NodeGraph,
  nodeId: string,
  keyframeId: string
): NodeGraph {
  return {
    ...graph,
    nodes: graph.nodes.map((node) => {
      if (node.id !== nodeId || !node.keyframes) return node;
      const filtered = node.keyframes.filter((k) => k.id !== keyframeId);
      return { ...node, keyframes: filtered.length > 0 ? filtered : undefined };
    }),
  };
}

export function validateNodeParams(node: CompositorNode): string[] {
  return [
    ...validateOperatorParams(node.kind, node.params, node.label),
    ...validateNodeKeyframes(node),
  ];
}

/**
 * Checks whether adding an edge from -> to would introduce a cycle in the DAG.
 */
export function wouldCreateCycle(
  edges: CompositorEdge[],
  fromNodeId: string,
  toNodeId: string
): boolean {
  if (fromNodeId === toNodeId) return true;
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    const list = adj.get(e.fromNodeId) ?? [];
    list.push(e.toNodeId);
    adj.set(e.fromNodeId, list);
  }
  const visited = new Set<string>();
  const stack = [toNodeId];
  while (stack.length > 0) {
    const curr = stack.pop()!;
    if (curr === fromNodeId) return true;
    if (visited.has(curr)) continue;
    visited.add(curr);
    for (const next of adj.get(curr) ?? []) {
      stack.push(next);
    }
  }
  return false;
}

export interface EdgeConnectionValidation {
  ok: boolean;
  error?: string;
  replacesExistingOnPort?: boolean;
}

/**
 * Validates a formal typed connection between two specific node ports,
 * enforcing data type compatibility, Merge bg/fg constraints, and acyclicity (DAG).
 */
export function validateEdgeConnection(
  graph: NodeGraph,
  fromNodeId: string,
  fromPort: string,
  toNodeId: string,
  toPort: string,
  nodeDefinitions: Record<CompositorNodeKind, NodeDefinition> = NODE_DEFINITIONS
): EdgeConnectionValidation {
  const fromNode = graph.nodes.find((n) => n.id === fromNodeId);
  const toNode = graph.nodes.find((n) => n.id === toNodeId);

  if (!fromNode || !toNode) {
    return { ok: false, error: 'Uno de los nodos seleccionados no existe en el grafo.' };
  }
  if (fromNodeId === toNodeId) {
    return { ok: false, error: 'No se puede conectar un nodo consigo mismo.' };
  }

  const fromDef = nodeDefinitions[fromNode.kind];
  const toDef = nodeDefinitions[toNode.kind];
  const outSpec = fromDef?.outputs.find((o) => o.name === fromPort);
  const inSpec = toDef?.inputs.find((i) => i.name === toPort);

  if (!outSpec) {
    return {
      ok: false,
      error: `Puerto de salida "${fromPort}" inexistente en "${fromNode.label}".`,
    };
  }
  if (!inSpec) {
    return {
      ok: false,
      error: `Puerto de entrada "${toPort}" inexistente en "${toNode.label}".`,
    };
  }
  if (!arePortTypesCompatible(outSpec.dataType, inSpec.dataType)) {
    return {
      ok: false,
      error: `Tipos incompatibles: salida "${outSpec.dataType}" (${outSpec.label}) no puede conectarse a entrada "${inSpec.dataType}" (${inSpec.label}).`,
    };
  }

  if (toNode.kind === 'merge') {
    const otherPort = toPort === 'bg' ? 'fg' : toPort === 'fg' ? 'bg' : null;
    if (otherPort) {
      const siblingEdge = graph.edges.find(
        (e) => e.toNodeId === toNodeId && e.toPort === otherPort
      );
      if (
        siblingEdge &&
        siblingEdge.fromNodeId === fromNodeId &&
        siblingEdge.fromPort === fromPort
      ) {
        return {
          ok: false,
          error: `Merge "${toNode.label}" no puede recibir exactamente la misma salida en Fondo (Bg) y Primer Plano (Fg).`,
        };
      }
    }
  }

  // Evaluate cycles on edges minus any connection currently occupying the target port
  const remainingEdges = graph.edges.filter(
    (e) => !(e.toNodeId === toNodeId && e.toPort === toPort)
  );
  if (wouldCreateCycle(remainingEdges, fromNodeId, toNodeId)) {
    return {
      ok: false,
      error: 'Conexión rechazada: el compositor exige un grafo acíclico (DAG) sin bucles.',
    };
  }

  const replacesExistingOnPort = graph.edges.some(
    (e) => e.toNodeId === toNodeId && e.toPort === toPort
  );
  return { ok: true, replacesExistingOnPort };
}

export function topologicalSortNodes(
  nodes: CompositorNode[],
  edges: CompositorEdge[]
): CompositorNode[] {
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));

  for (const n of nodes) {
    inDegree.set(n.id, 0);
    adj.set(n.id, []);
  }
  for (const e of edges) {
    if (!nodeMap.has(e.fromNodeId) || !nodeMap.has(e.toNodeId)) continue;
    adj.get(e.fromNodeId)!.push(e.toNodeId);
    inDegree.set(e.toNodeId, (inDegree.get(e.toNodeId) ?? 0) + 1);
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }

  const ordered: CompositorNode[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    const node = nodeMap.get(id);
    if (node) ordered.push(node);
    for (const next of adj.get(id) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }
  return ordered;
}

/**
 * Compiles and validates a compositor DAG:
 * 1. Validates ports, types, parameter ranges, and cycle absence.
 * 2. Computes selective backward reachability from Output node(s) so orphan branches are skipped.
 * 3. Flags pending unimplemented nodes that lie on the active path to Output.
 */
export function compileCompositorGraph(rawGraph: NodeGraph): CompiledCompositorGraph {
  const migration = migrateNodeGraph(rawGraph);
  const graph = migration.graph;
  const nodeMap = new Map<string, CompositorNode>();
  const nodeDiagnostics: Record<string, NodeCompileDiagnostic> = {};
  const errors: string[] = [];

  for (const node of graph.nodes) {
    if (nodeMap.has(node.id)) {
      errors.push(`ID de nodo duplicado: ${node.id}`);
      continue;
    }
    nodeMap.set(node.id, node);
    nodeDiagnostics[node.id] = { status: 'idle' };
  }

  // Validate edges & ports
  const occupiedInputPorts = new Set<string>();
  const incomingByTarget = new Map<string, CompositorEdge[]>();

  for (const edge of graph.edges) {
    const fromNode = nodeMap.get(edge.fromNodeId);
    const toNode = nodeMap.get(edge.toNodeId);
    if (!fromNode || !toNode) {
      errors.push(`Conexión ${edge.id} apunta a un nodo inexistente.`);
      continue;
    }
    if (edge.fromNodeId === edge.toNodeId) {
      errors.push(`Auto-bucle inválido en nodo "${fromNode.label}".`);
      nodeDiagnostics[fromNode.id] = { status: 'error', message: 'Auto-bucle no permitido' };
      continue;
    }

    const fromDef = NODE_DEFINITIONS[fromNode.kind];
    const toDef = NODE_DEFINITIONS[toNode.kind];
    const outSpec = fromDef?.outputs.find((o) => o.name === edge.fromPort);
    const inSpec = toDef?.inputs.find((i) => i.name === edge.toPort);

    if (!outSpec) {
      const msg = `Puerto de salida "${edge.fromPort}" inexistente en "${fromNode.label}".`;
      errors.push(msg);
      nodeDiagnostics[fromNode.id] = { status: 'error', message: msg };
      continue;
    }
    if (!inSpec) {
      const msg = `Puerto de entrada "${edge.toPort}" inexistente en "${toNode.label}".`;
      errors.push(msg);
      nodeDiagnostics[toNode.id] = { status: 'error', message: msg };
      continue;
    }
    if (!arePortTypesCompatible(outSpec.dataType, inSpec.dataType)) {
      const msg = `Tipos incompatibles (${outSpec.dataType} → ${inSpec.dataType}) entre "${fromNode.label}" y "${toNode.label}".`;
      errors.push(msg);
      nodeDiagnostics[toNode.id] = { status: 'error', message: msg };
      continue;
    }

    const portKey = `${toNode.id}:${edge.toPort}`;
    if (occupiedInputPorts.has(portKey)) {
      const msg = `El puerto "${edge.toPort}" de "${toNode.label}" ya tiene una conexión entrante.`;
      errors.push(msg);
      nodeDiagnostics[toNode.id] = { status: 'error', message: msg };
      continue;
    }
    occupiedInputPorts.add(portKey);

    const list = incomingByTarget.get(toNode.id) ?? [];
    list.push(edge);
    incomingByTarget.set(toNode.id, list);
  }

  // Global cycle check
  const fullTopo = topologicalSortNodes(graph.nodes, graph.edges);
  if (fullTopo.length !== graph.nodes.length) {
    errors.push('El grafo contiene ciclos; debe ser estrictamente acíclico (DAG).');
  }

  const outputNodes = graph.nodes.filter((n) => n.kind === 'output');
  if (outputNodes.length === 0) {
    errors.push('Falta un nodo de salida (Output) en el grafo.');
  } else if (outputNodes.length > 1) {
    errors.push('Solo se admite un nodo Output activo por grafo.');
  }

  // Backward BFS from output node to find only required nodes
  const requiredSet = new Set<string>();
  const queue = outputNodes.slice(0, 1).map((n) => n.id);
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (requiredSet.has(id)) continue;
    requiredSet.add(id);
    for (const edge of incomingByTarget.get(id) ?? []) {
      if (!requiredSet.has(edge.fromNodeId)) {
        queue.push(edge.fromNodeId);
      }
    }
  }

  const pendingNodeIds: string[] = [];
  for (const node of graph.nodes) {
    if (!requiredSet.has(node.id)) {
      if (nodeDiagnostics[node.id]?.status !== 'error') {
        nodeDiagnostics[node.id] = {
          status: 'skipped',
          message: 'Desconectado de Output (omitido)',
        };
      }
      continue;
    }

    const def = NODE_DEFINITIONS[node.kind];
    if (node.enabled !== false && (!def || !isOperatorFullySupported(node.kind))) {
      pendingNodeIds.push(node.id);
      nodeDiagnostics[node.id] = {
        status: 'pending',
        message:
          getOperatorCompatibilityWarning(node.kind) ??
          def?.description ??
          'Operador pendiente de motor en fase futura',
      };
      continue;
    }

    // Validate required inputs for active node
    if (node.enabled !== false) {
      const incoming = incomingByTarget.get(node.id) ?? [];
      for (const reqPort of def.inputs.filter((p) => p.required)) {
        if (!incoming.some((e) => e.toPort === reqPort.name)) {
          const msg = `Falta conexión requerida en puerto "${reqPort.label}" de "${node.label}".`;
          errors.push(msg);
          nodeDiagnostics[node.id] = { status: 'error', message: msg };
        }
      }
      if (node.kind === 'merge') {
        const bgEdge = incoming.find((e) => e.toPort === 'bg');
        const fgEdge = incoming.find((e) => e.toPort === 'fg');
        if (fgEdge && !bgEdge) {
          const msg = `Merge "${node.label}" tiene Primer Plano (Fg) conectado pero falta la entrada obligatoria de Fondo (Bg).`;
          if (!errors.includes(msg)) errors.push(msg);
          nodeDiagnostics[node.id] = { status: 'error', message: msg };
        } else if (
          bgEdge &&
          fgEdge &&
          bgEdge.fromNodeId === fgEdge.fromNodeId &&
          bgEdge.fromPort === fgEdge.fromPort
        ) {
          const msg = `Merge "${node.label}" tiene la misma salida conectada en Fondo (Bg) y Primer Plano (Fg).`;
          errors.push(msg);
          nodeDiagnostics[node.id] = { status: 'error', message: msg };
        }
      }
      const paramErrs = validateNodeParams(node);
      if (paramErrs.length > 0) {
        errors.push(...paramErrs);
        nodeDiagnostics[node.id] = { status: 'error', message: paramErrs[0] };
      }
    }

    if (nodeDiagnostics[node.id]?.status === 'idle') {
      nodeDiagnostics[node.id] = {
        status: node.enabled === false ? 'skipped' : 'ready',
        message: node.enabled === false ? 'Nodo desactivado (bypass)' : undefined,
      };
    }
  }

  const activeNodes = graph.nodes.filter((n) => requiredSet.has(n.id));
  const activeEdges = graph.edges.filter(
    (e) => requiredSet.has(e.fromNodeId) && requiredSet.has(e.toNodeId)
  );
  const orderedActiveNodes = topologicalSortNodes(activeNodes, activeEdges);

  return {
    orderedActiveNodes,
    requiredNodeIds: Array.from(requiredSet),
    nodeDiagnostics,
    errors,
    pendingNodeIds,
    migrationNotes: migration.notes.length > 0 ? migration.notes : undefined,
    hasErrors: errors.length > 0,
    hasPendingActiveNodes: pendingNodeIds.length > 0,
  };
}

export interface GraphExportPendingItem {
  graphLabel: string;
  nodeId: string;
  label: string;
  kind: CompositorNodeKind;
  reason?: string;
}

export interface ClipEffectCompatibilityIssue {
  clipId: string;
  clipName: string;
  effectId: string;
  effectType: string;
  reason: string;
}

export interface ProjectExportCompatibility {
  canExport: boolean;
  errors: string[];
  pendingNodes: GraphExportPendingItem[];
  unsupportedEffects: ClipEffectCompatibilityIssue[];
  supportedNodeKinds: CompositorNodeKind[];
  unsupportedNodeKinds: CompositorNodeKind[];
}

export function inspectProjectExportCompatibility(
  project: NarrativeProject
): ProjectExportCompatibility {
  const supportedNodeKinds = (Object.keys(OPERATOR_REGISTRY) as CompositorNodeKind[]).filter((k) =>
    isOperatorFullySupported(k)
  );
  const unsupportedNodeKinds = (Object.keys(OPERATOR_REGISTRY) as CompositorNodeKind[]).filter(
    (k) => !isOperatorFullySupported(k)
  );

  const errors: string[] = [];
  const pendingNodes: GraphExportPendingItem[] = [];
  const unsupportedEffects: ClipEffectCompatibilityIssue[] = [];

  const inspectGraph = (graph: NodeGraph | undefined, graphLabel: string) => {
    if (!graph?.enabled) return;
    const compiled = compileCompositorGraph(graph);
    if (compiled.hasErrors) {
      errors.push(...compiled.errors.map((e) => `${graphLabel}: ${e}`));
    }
    if (compiled.hasPendingActiveNodes) {
      for (const pid of compiled.pendingNodeIds) {
        const node = graph.nodes.find((n) => n.id === pid);
        if (node) {
          pendingNodes.push({
            graphLabel,
            nodeId: node.id,
            label: node.label,
            kind: node.kind,
            reason: getOperatorCompatibilityWarning(node.kind) ?? undefined,
          });
        }
      }
    }
    // Verify that any animated keyframes on active nodes target exportAnimatable parameters
    for (const activeNode of compiled.orderedActiveNodes) {
      if (activeNode.enabled === false || !activeNode.keyframes?.length) continue;
      const op = getOperator(activeNode.kind);
      if (!op) continue;
      const animatedParamKeys = new Set(activeNode.keyframes.map((k) => k.paramKey));
      for (const paramKey of animatedParamKeys) {
        const field = op.params.find((p) => p.key === paramKey);
        if (field && field.exportAnimatable === false) {
          errors.push(
            `${graphLabel}: el parámetro "${field.label}" de "${activeNode.label}" tiene keyframes en previsualización pero FFmpeg no soporta su animación continua por fotograma.`
          );
        }
      }
    }
  };

  inspectGraph(project.nodeGraph, 'Compositor del proyecto');

  const hiddenTrackIds = new Set(project.tracks.filter((t) => t.hidden).map((t) => t.id));
  for (const clip of project.clips) {
    if (hiddenTrackIds.has(clip.trackId)) continue;
    if (
      clip.kind === 'adjustment' &&
      clip.adjustment?.enabled !== false &&
      clip.adjustment?.nodeGraph?.enabled
    ) {
      inspectGraph(clip.adjustment.nodeGraph, `Capa de ajuste "${clip.name}"`);
    }

    for (const eff of clip.effects) {
      if (!eff.enabled) continue;
      const op = getOperator(eff.type);
      const compatWarn = getOperatorCompatibilityWarning(eff.type);
      if (!op || !op.capabilities.clipEffectSupported || compatWarn) {
        unsupportedEffects.push({
          clipId: clip.id,
          clipName: clip.name,
          effectId: eff.id,
          effectType: eff.type,
          reason:
            compatWarn ??
            `El operador "${op?.label ?? eff.type}" no está habilitado como efecto de clip exportable.`,
        });
        continue;
      }
      const paramErrs = validateOperatorParams(eff.type, eff.params, `${clip.name} (${op.label})`);
      if (paramErrs.length > 0) {
        errors.push(...paramErrs);
      }
    }
  }

  return {
    canExport: errors.length === 0 && pendingNodes.length === 0 && unsupportedEffects.length === 0,
    errors,
    pendingNodes,
    unsupportedEffects,
    supportedNodeKinds,
    unsupportedNodeKinds,
  };
}

function applyEasing(t: number, easing: Keyframe['easing']): number {
  const c = Math.max(0, Math.min(1, t));
  switch (easing) {
    case 'ease-in':
      return c * c;
    case 'ease-out':
      return 1 - (1 - c) * (1 - c);
    case 'ease-in-out':
      return c < 0.5 ? 2 * c * c : 1 - Math.pow(-2 * c + 2, 2) / 2;
    case 'linear':
    default:
      return c;
  }
}

export function evaluateKeyframeProperty(
  keyframes: Keyframe[],
  property: Keyframe['property'],
  localTimeSec: number,
  fallbackValue: number
): number {
  const matching = keyframes
    .filter((k) => k.property === property)
    .sort((a, b) => a.timeSec - b.timeSec);

  if (matching.length === 0) return fallbackValue;
  if (localTimeSec <= matching[0].timeSec) return matching[0].value;
  if (localTimeSec >= matching[matching.length - 1].timeSec) {
    return matching[matching.length - 1].value;
  }

  for (let i = 0; i < matching.length - 1; i++) {
    const a = matching[i];
    const b = matching[i + 1];
    if (localTimeSec >= a.timeSec && localTimeSec <= b.timeSec) {
      const span = Math.max(0.0001, b.timeSec - a.timeSec);
      const rawT = (localTimeSec - a.timeSec) / span;
      const easedT = applyEasing(rawT, b.easing);
      return a.value + (b.value - a.value) * easedT;
    }
  }
  return fallbackValue;
}

export function evaluateClipTransformAtTime(
  clip: TimelineClip,
  localTimeSec: number
): ClipTransform & { volume: number; pan: number } {
  return {
    x: evaluateKeyframeProperty(clip.keyframes, 'x', localTimeSec, clip.transform.x),
    y: evaluateKeyframeProperty(clip.keyframes, 'y', localTimeSec, clip.transform.y),
    scale: evaluateKeyframeProperty(clip.keyframes, 'scale', localTimeSec, clip.transform.scale),
    rotationDeg: evaluateKeyframeProperty(
      clip.keyframes,
      'rotationDeg',
      localTimeSec,
      clip.transform.rotationDeg
    ),
    opacity: evaluateKeyframeProperty(
      clip.keyframes,
      'opacity',
      localTimeSec,
      clip.transform.opacity
    ),
    volume: evaluateKeyframeProperty(clip.keyframes, 'volume', localTimeSec, clip.volume),
    pan: evaluateKeyframeProperty(
      clip.keyframes,
      'pan',
      localTimeSec,
      clip.audioProcessing?.pan ?? 0
    ),
  };
}

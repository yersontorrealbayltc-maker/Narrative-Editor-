import { describe, expect, it } from 'vitest';
import {
  ENGINE_ARCHITECTURE_REGISTRY,
  orchestrateProjectExecution,
} from '../../src/core/architecture/contracts';
import {
  ALL_NODE_PORT_DATA_TYPES,
  arePortTypesCompatible,
  compileCompositorGraph,
  createBase5NodeGraph,
  createNodeTemplate,
  CURRENT_NODE_GRAPH_VERSION,
  evaluateNodeParamAtTime,
  evaluateNodeParamsAtTime,
  inspectProjectExportCompatibility,
  migrateNodeGraph,
  NODE_PORT_TYPE_META,
  removeNodeParamKeyframe,
  upsertNodeParamKeyframe,
  validateEdgeConnection,
  validateNodeKeyframes,
} from '../../src/core/compositor/nodeGraph';
import {
  createRasterFrame,
  RasterCompositorEngine,
} from '../../src/core/compositor/rasterEngine';
import { BoundedSurfaceCache } from '../../src/core/compositor/surfaceCache';
import { createEmptyProject } from '../../src/core/editing/commands';
import type { CompositorNode, NodeGraph, NodePortDataType } from '../../src/core/types';
import { validateNarrativeProject } from '../../src/core/validation';

function makeSolidFrame(w: number, h: number, r: number, g: number, b: number) {
  const frame = createRasterFrame(w, h);
  for (let i = 0; i < frame.data.length; i += 4) {
    frame.data[i] = r;
    frame.data[i + 1] = g;
    frame.data[i + 2] = b;
    frame.data[i + 3] = 255;
  }
  return frame;
}

describe('Fase A4 — Typed Node Ports, Versioning/Migration, Node Keyframes, Bounded Memory Cache & Orchestrator', () => {
  it('supports all 6 NodePortDataTypes with strict compatibility matrix', () => {
    expect(ALL_NODE_PORT_DATA_TYPES).toEqual([
      'image',
      'mask',
      'audio',
      'scalar',
      'color',
      'lut',
    ]);

    for (const t of ALL_NODE_PORT_DATA_TYPES) {
      expect(NODE_PORT_TYPE_META[t]).toBeDefined();
      expect(arePortTypesCompatible(t, t)).toBe(true);
      for (const other of ALL_NODE_PORT_DATA_TYPES) {
        if (other !== t) {
          expect(arePortTypesCompatible(t, other)).toBe(false);
        }
      }
    }

    const graph: NodeGraph = {
      enabled: true,
      nodes: [
        createNodeTemplate('media_in', 'n_in'),
        createNodeTemplate('mask', 'n_mask'),
        createNodeTemplate('output', 'n_out'),
      ],
      edges: [],
    };
    // Verify missing port rejection + valid image->image connection
    const missingPort = validateEdgeConnection(graph, 'n_mask', 'nonexistent', 'n_out', 'in');
    expect(missingPort.ok).toBe(false);
    expect(missingPort.error).toContain('inexistente');

    const imgToImg = validateEdgeConnection(graph, 'n_in', 'out', 'n_out', 'in');
    expect(imgToImg.ok).toBe(true);
  });

  it('migrates legacy unversioned node graphs while preserving unknown properties', () => {
    const legacyGraph = {
      enabled: true,
      customVendorTag: 'preserve-me',
      nodes: [
        {
          id: 'n_in',
          kind: 'media_in',
          label: 'Legacy Input',
          x: 20,
          y: 20,
          enabled: true,
          params: { source: 'timeline' },
          legacyPluginData: { slot: 7 },
        },
        {
          id: 'n_color',
          kind: 'color_grade',
          label: 'Legacy Color',
          x: 200,
          y: 20,
          enabled: true,
          params: { brightness: 0.2 },
        },
        {
          id: 'n_merge',
          kind: 'merge',
          label: 'Legacy Merge',
          x: 380,
          y: 20,
          enabled: true,
          params: { mix: 0.5 },
        },
        {
          id: 'n_out',
          kind: 'output',
          label: 'Output',
          x: 560,
          y: 20,
          enabled: true,
          params: {},
        },
      ],
      edges: [
        { id: 'e1', fromNodeId: 'n_in', fromPort: 'out', toNodeId: 'n_color', toPort: 'in' },
        {
          id: 'e2',
          fromNodeId: 'n_color',
          fromPort: 'out',
          toNodeId: 'n_merge',
          toPort: 'in',
          customEdgeMeta: 'keep-edge',
        },
        { id: 'e3', fromNodeId: 'n_merge', fromPort: 'out', toNodeId: 'n_out', toPort: 'in' },
      ],
    } as unknown as NodeGraph;

    const { graph: migrated, notes } = migrateNodeGraph(legacyGraph);
    expect(migrated.version).toBe(CURRENT_NODE_GRAPH_VERSION);
    expect((migrated as unknown as { customVendorTag?: string }).customVendorTag).toBe(
      'preserve-me'
    );
    expect(notes.length).toBeGreaterThan(0);

    const migratedIn = migrated.nodes.find((n) => n.id === 'n_in') as CompositorNode & {
      legacyPluginData?: { slot: number };
    };
    expect(migratedIn.version).toBe('1.0.0');
    expect(migratedIn.legacyPluginData).toEqual({ slot: 7 });

    const migratedColor = migrated.nodes.find((n) => n.id === 'n_color')!;
    expect(migratedColor.params.brightness).toBe(0.2);
    expect(migratedColor.params.contrast).toBe(1.08);
    expect(migratedColor.params.saturation).toBe(1.05);

    const migratedEdge = migrated.edges.find((e) => e.id === 'e2') as typeof migrated.edges[0] & {
      customEdgeMeta?: string;
    };
    expect(migratedEdge.toPort).toBe('bg');
    expect(migratedEdge.customEdgeMeta).toBe('keep-edge');

    const compiled = compileCompositorGraph(legacyGraph);
    expect(compiled.hasErrors).toBe(false);
    expect(compiled.migrationNotes?.length).toBeGreaterThan(0);

    // Verify full project validator preserves unknown properties & migrates graph
    const proj = createEmptyProject({ name: 'Legacy Migration Project' });
    proj.nodeGraph = legacyGraph;
    const validated = validateNarrativeProject(proj);
    expect(validated.ok).toBe(true);
    if (validated.ok) {
      expect(
        (validated.project.nodeGraph as unknown as { customVendorTag?: string }).customVendorTag
      ).toBe('preserve-me');
      expect(validated.project.nodeGraph?.version).toBe(CURRENT_NODE_GRAPH_VERSION);
    }
  });

  it('evaluates node parameter keyframes across all 4 easing curves and validates bounds', () => {
    let graph: NodeGraph = {
      enabled: true,
      nodes: [createNodeTemplate('color_grade', 'n_cg')],
      edges: [],
    };
    graph = upsertNodeParamKeyframe(graph, 'n_cg', 'brightness', 0, -0.4, 'linear');
    graph = upsertNodeParamKeyframe(graph, 'n_cg', 'brightness', 2, 0.4, 'linear');

    const cgNode = graph.nodes[0];
    expect(evaluateNodeParamAtTime(cgNode, 'brightness', -1)).toBeCloseTo(-0.4, 5);
    expect(evaluateNodeParamAtTime(cgNode, 'brightness', 0)).toBeCloseTo(-0.4, 5);
    expect(evaluateNodeParamAtTime(cgNode, 'brightness', 1)).toBeCloseTo(0.0, 5);
    expect(evaluateNodeParamAtTime(cgNode, 'brightness', 3)).toBeCloseTo(0.4, 5);

    // Easing curves (destination keyframe b.easing defines segment curve; brightness max is 0.5, so use [0, 0.4])
    let easeGraph: NodeGraph = {
      enabled: true,
      nodes: [createNodeTemplate('color_grade', 'n_ease')],
      edges: [],
    };
    easeGraph = upsertNodeParamKeyframe(easeGraph, 'n_ease', 'brightness', 0, 0, 'linear');
    easeGraph = upsertNodeParamKeyframe(easeGraph, 'n_ease', 'brightness', 2, 0.4, 'ease-in');
    expect(evaluateNodeParamAtTime(easeGraph.nodes[0], 'brightness', 1)).toBeCloseTo(0.1, 4);

    easeGraph = upsertNodeParamKeyframe(easeGraph, 'n_ease', 'brightness', 2, 0.4, 'ease-out');
    expect(evaluateNodeParamAtTime(easeGraph.nodes[0], 'brightness', 1)).toBeCloseTo(0.3, 4);

    easeGraph = upsertNodeParamKeyframe(easeGraph, 'n_ease', 'brightness', 2, 0.4, 'ease-in-out');
    expect(evaluateNodeParamAtTime(easeGraph.nodes[0], 'brightness', 1)).toBeCloseTo(0.2, 4);
    expect(evaluateNodeParamAtTime(easeGraph.nodes[0], 'brightness', 0.5)).toBeCloseTo(0.05, 4);

    // Removal
    const kfId = cgNode.keyframes![0].id;
    const afterRemoveGraph = removeNodeParamKeyframe(graph, 'n_cg', kfId);
    expect(afterRemoveGraph.nodes[0].keyframes).toHaveLength(1);
    expect(evaluateNodeParamsAtTime(afterRemoveGraph.nodes[0], 0).brightness).toBeCloseTo(0.4, 5);

    // Validation catches out-of-range and non-animatable params
    const badNode: CompositorNode = {
      ...createNodeTemplate('color_grade', 'n_bad'),
      keyframes: [
        { id: 'kf_1', paramKey: 'brightness', timeSec: 0, value: 9.9, easing: 'linear' },
        { id: 'kf_2', paramKey: 'unknown_param', timeSec: 1, value: 0.5, easing: 'linear' },
      ],
    };
    const errs = validateNodeKeyframes(badNode);
    expect(errs.length).toBeGreaterThanOrEqual(2);
  });

  it('enforces configurable byte-budget LRU eviction and selective per-node cache invalidation', () => {
    let disposedCount = 0;
    const cache = new BoundedSurfaceCache<{ id: number; bytes: number }>(
      {
        create: (w, h) => ({ id: Math.random(), bytes: w * h * 4 }),
        dispose: () => {
          disposedCount++;
        },
      },
      10,
      100 * 100 * 4 * 2 // budget for exactly 2 frames of 100x100 RGBA (80 KB)
    );

    cache.acquireWritable('k1', 'sig1', 100, 100);
    cache.acquireWritable('k2', 'sig2', 100, 100);
    expect(cache.getStats().size).toBe(2);
    expect(cache.getStats().memoryBytesUsed).toBe(100 * 100 * 4 * 2);

    // Touch k1 so k2 becomes LRU
    const hit = cache.getIfMatch('k1', 'sig1', 100, 100);
    expect(hit).not.toBeNull();

    // Acquiring k3 exceeds byte budget -> evicts k2
    cache.acquireWritable('k3', 'sig3', 100, 100);
    expect(cache.getStats().size).toBe(2);
    expect(cache.getStats().evicted).toBe(1);
    expect(disposedCount).toBe(1);

    // Lowering memory limit dynamically evicts excess entries immediately
    const evictedNow = cache.setLimits({ maxMemoryBytes: 100 * 100 * 4 });
    expect(evictedNow).toBe(1);
    expect(cache.getStats().size).toBe(1);

    // Selective per-node invalidation in RasterCompositorEngine on a 2-branch DAG
    const graph = createBase5NodeGraph(true);
    const engine = new RasterCompositorEngine(12, 16 * 1024 * 1024);
    const baseFrame = makeSolidFrame(64, 48, 120, 100, 80);

    const cloneBase = () => ({
      width: 64,
      height: 48,
      data: new Uint8ClampedArray(baseFrame.data),
    });

    const run1 = engine.executeGraph({
      graph,
      cacheNamespace: 'test_sel',
      width: 64,
      height: 48,
      evalTimeSec: 0,
      timelineSignature: 'frame-1',
      renderTimelineFrame: cloneBase,
    });
    expect(run1.nodeReports['node_color_base'].status).toBe('executed');
    expect(run1.nodeReports['node_transform_base'].status).toBe('executed');
    expect(run1.nodeReports['node_merge_base'].status).toBe('executed');

    // Modify ONLY branch B (transform_2d) — branch A (color_grade) MUST stay cached!
    const modifiedGraph: NodeGraph = {
      ...graph,
      nodes: graph.nodes.map((n) =>
        n.id === 'node_transform_base'
          ? { ...n, params: { ...n.params, opacity: 0.45 } }
          : n
      ),
    };
    const run2 = engine.executeGraph({
      graph: modifiedGraph,
      cacheNamespace: 'test_sel',
      width: 64,
      height: 48,
      evalTimeSec: 0,
      timelineSignature: 'frame-1',
      renderTimelineFrame: cloneBase,
    });
    expect(run2.nodeReports['node_media_base'].status).toBe('cached');
    expect(run2.nodeReports['node_color_base'].status).toBe('cached');
    expect(run2.nodeReports['node_transform_base'].status).toBe('executed');
    expect(run2.nodeReports['node_merge_base'].status).toBe('executed');
    engine.dispose();
  });

  it('keeps particles & scene_3d blocked in export, rejects cycles, and reports orchestrator plan', () => {
    // 1. Cycle detection preserved
    const cyclicGraph: NodeGraph = {
      enabled: true,
      nodes: [
        createNodeTemplate('color_grade', 'n1'),
        createNodeTemplate('blur', 'n2'),
        createNodeTemplate('output', 'n_out'),
      ],
      edges: [
        { id: 'e1', fromNodeId: 'n1', fromPort: 'out', toNodeId: 'n2', toPort: 'in' },
        { id: 'e2', fromNodeId: 'n2', fromPort: 'out', toNodeId: 'n1', toPort: 'in' },
        { id: 'e3', fromNodeId: 'n2', fromPort: 'out', toNodeId: 'n_out', toPort: 'in' },
      ],
    };
    const cyclicCompile = compileCompositorGraph(cyclicGraph);
    expect(cyclicCompile.hasErrors).toBe(true);
    expect(cyclicCompile.errors.some((e) => e.toLowerCase().includes('ciclo'))).toBe(true);

    // 2. particles and scene_3d stay blocked in export compatibility & orchestrator
    const project = createEmptyProject({ name: 'Pending Nodes Guard' });
    project.nodeGraph = {
      enabled: true,
      nodes: [
        createNodeTemplate('scene_3d', 'n3d'),
        createNodeTemplate('particles', 'npart'),
        createNodeTemplate('output', 'nout'),
      ],
      edges: [
        { id: 'e1', fromNodeId: 'n3d', fromPort: 'out', toNodeId: 'npart', toPort: 'in' },
        { id: 'e2', fromNodeId: 'npart', fromPort: 'out', toNodeId: 'nout', toPort: 'in' },
      ],
    };
    const compat = inspectProjectExportCompatibility(project);
    expect(compat.canExport).toBe(false);
    expect(compat.pendingNodes.map((p) => p.kind).sort()).toEqual(['particles', 'scene_3d']);

    const plan = orchestrateProjectExecution(project);
    expect(plan.canExport).toBe(false);
    expect(plan.activeEngines).toContain('node-compositor');
    expect(plan.blockers.length).toBeGreaterThanOrEqual(2);
    expect(Object.keys(ENGINE_ARCHITECTURE_REGISTRY).length).toBeGreaterThanOrEqual(25);

    // 3. Memory warning triggered cleanly when cache budget is tighter than estimated graph frame RAM
    const heavyProject = createEmptyProject({ name: 'Tight Budget Project' });
    heavyProject.settings.width = 3840;
    heavyProject.settings.height = 2160;
    heavyProject.nodeGraph = {
      ...createBase5NodeGraph(true),
      cacheMemoryLimitMb: 16,
    };
    const heavyPlan = orchestrateProjectExecution(heavyProject);
    expect(heavyPlan.canExport).toBe(true);
    expect(heavyPlan.memoryWarning).toBeTruthy();

    const typesChecked: NodePortDataType[] = [...ALL_NODE_PORT_DATA_TYPES];
    expect(typesChecked).toHaveLength(6);
  });
});

import { describe, expect, it } from 'vitest';
import {
  inspectProjectExportCompatibility,
  NODE_DEFINITIONS,
} from '../../src/core/compositor/nodeGraph';
import {
  createRasterFrame,
  executeEffectChainRaster,
  RasterCompositorEngine,
} from '../../src/core/compositor/rasterEngine';
import {
  addAdjustmentClipToProject,
  addClipFromAssetToProject,
  addEffectToClip,
  addTrackToProject,
  convertAdjustmentClipToNodeGraph,
  convertClipEffectsToNodeGraph,
  createEmptyProject,
  removeClipEffect,
  updateClipEffect,
} from '../../src/core/editing/commands';
import { evaluateClipParityState } from '../../src/core/editing/evaluation';
import {
  computeFrameParityMetrics,
  getOperator,
  getOperatorCompatibilityWarning,
  isOperatorFullySupported,
  listClipEffectOperators,
  listOperators,
  OPERATOR_REGISTRY,
  validateOperatorParams,
} from '../../src/core/operators';
import type { CompositorNodeKind, MediaAsset, NarrativeProject } from '../../src/core/types';
import { validateNarrativeProject } from '../../src/core/validation';

function makeTestPattern(width = 64, height = 48) {
  const frame = createRasterFrame(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      frame.data[idx] = Math.round((x / (width - 1)) * 220 + 20);
      frame.data[idx + 1] = Math.round((y / (height - 1)) * 200 + 30);
      frame.data[idx + 2] = ((x >> 3) + (y >> 3)) % 2 === 0 ? 190 : 55;
      frame.data[idx + 3] = 255;
    }
  }
  return frame;
}

function makeProjectWithVideoClip(): { project: NarrativeProject; clipId: string } {
  const base = createEmptyProject({ id: 'proj_op_test', name: 'Operator Test' });
  const asset: MediaAsset = {
    id: 'med_op_1',
    name: 'clip.mp4',
    originalName: 'clip.mp4',
    kind: 'video',
    relativePath: 'media/clip.mp4',
    sizeBytes: 1024,
    mimeType: 'video/mp4',
    durationSec: 4,
    width: 640,
    height: 360,
    fps: 24,
    hasVideo: true,
    hasAudio: true,
    createdAt: new Date().toISOString(),
  };
  const vTrack = base.tracks.find((t) => t.type === 'video')!;
  const added = addClipFromAssetToProject({ ...base, media: [asset] }, vTrack.id, asset, 0);
  return { project: added.project, clipId: added.clip.id };
}

describe('Fase A2 & B2 — Unified Operator Registry & Compatibility Guardrails', () => {
  const ACTIVE_20: CompositorNodeKind[] = [
    'media_in',
    'transform_2d',
    'color_grade',
    'blur',
    'sharpen',
    'directional_blur',
    'vignette',
    'glow',
    'halftone',
    'chromatic_aberration',
    'pixelate',
    'film_grain',
    'sepia',
    'invert',
    'posterize',
    'threshold',
    'mirror',
    'mask',
    'merge',
    'output',
  ];

  const PENDING_2: CompositorNodeKind[] = ['particles', 'scene_3d'];

  it('registers all 22 operators with complete metadata and mirrors NODE_DEFINITIONS 1:1', () => {
    const allOps = listOperators();
    expect(allOps).toHaveLength(22);

    const defKeys = Object.keys(NODE_DEFINITIONS).sort();
    const regKeys = Object.keys(OPERATOR_REGISTRY).sort();
    expect(defKeys).toEqual(regKeys);

    for (const kind of ACTIVE_20) {
      const op = getOperator(kind);
      expect(op).toBeDefined();
      expect(op!.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(op!.capabilities.previewSupported).toBe(true);
      expect(op!.capabilities.exportSupported).toBe(true);
      expect(typeof op!.applyCpu).toBe('function');
      expect(typeof op!.compileFfmpeg).toBe('function');
      expect(typeof op!.validateParams).toBe('function');
      expect(isOperatorFullySupported(kind)).toBe(true);
      expect(getOperatorCompatibilityWarning(kind)).toBeNull();
      expect(NODE_DEFINITIONS[kind].implementedInEngine).toBe(true);
      expect(NODE_DEFINITIONS[kind].version).toBe(op!.version);
      expect(NODE_DEFINITIONS[kind].inputs).toEqual(op!.inputs);
      expect(NODE_DEFINITIONS[kind].outputs).toEqual(op!.outputs);
    }

    for (const kind of PENDING_2) {
      const op = getOperator(kind);
      expect(op).toBeDefined();
      expect(op!.capabilities.previewSupported).toBe(false);
      expect(op!.capabilities.exportSupported).toBe(false);
      expect(isOperatorFullySupported(kind)).toBe(false);
      const warning = getOperatorCompatibilityWarning(kind);
      expect(warning).toBeTruthy();
      expect(NODE_DEFINITIONS[kind].implementedInEngine).toBe(false);
    }
  });

  it('blocks preview-only or export-only operators with explicit compatibility warnings', () => {
    // Temporarily simulate preview-only and export-only states on particles without altering registry permanently
    const particles = OPERATOR_REGISTRY.particles;
    const origCaps = { ...particles.capabilities };
    const origCpu = particles.applyCpu;
    const origFf = particles.compileFfmpeg;

    try {
      // Preview-only case
      particles.capabilities = { ...origCaps, previewSupported: true, exportSupported: false };
      particles.applyCpu = () => {};
      particles.compileFfmpeg = undefined;
      expect(isOperatorFullySupported('particles')).toBe(false);
      expect(getOperatorCompatibilityWarning('particles')).toMatch(/solo existe en previsualización/i);

      // Export-only case
      particles.capabilities = { ...origCaps, previewSupported: false, exportSupported: true };
      particles.applyCpu = undefined;
      particles.compileFfmpeg = () => 'out';
      expect(isOperatorFullySupported('particles')).toBe(false);
      expect(getOperatorCompatibilityWarning('particles')).toMatch(/solo existe en exportación/i);
    } finally {
      particles.capabilities = origCaps;
      particles.applyCpu = origCpu;
      particles.compileFfmpeg = origFf;
    }

    // Unknown operator
    expect(isOperatorFullySupported('nonexistent_fx')).toBe(false);
    expect(getOperatorCompatibilityWarning('nonexistent_fx')).toMatch(/no existe en el registro/i);
  });

  it('exposes only clipEffectSupported + fully supported operators in listClipEffectOperators', () => {
    const clipOps = listClipEffectOperators().map((o) => o.id).sort();
    expect(clipOps).toEqual([
      'blur',
      'chromatic_aberration',
      'color_grade',
      'directional_blur',
      'film_grain',
      'glow',
      'halftone',
      'invert',
      'mask',
      'mirror',
      'pixelate',
      'posterize',
      'sepia',
      'sharpen',
      'threshold',
      'transform_2d',
      'vignette',
    ]);
  });

  it('validates operator parameter types, ranges, and enums strictly', () => {
    expect(validateOperatorParams('blur', { radius: 8 })).toEqual([]);
    expect(validateOperatorParams('blur', { radius: 999 }).length).toBeGreaterThan(0);
    expect(validateOperatorParams('blur', { radius: 'fast' })).toHaveLength(1);
    expect(validateOperatorParams('mask', { shape: 'triangle' }).length).toBeGreaterThan(0);
    expect(validateOperatorParams('mask', { invert: 'yes' })).toHaveLength(1);
    expect(validateOperatorParams('merge', { mode: 'screen', mix: 0.5 })).toEqual([]);
    expect(validateOperatorParams('merge', { mode: 'invalid_blend', mix: 2 })).toHaveLength(2);
    expect(
      validateOperatorParams('media_in', { source: 'media', mediaId: '' }).length
    ).toBeGreaterThan(0);
  });
});

describe('Fase A3 — Connected EffectInstance Pipeline & Validation', () => {
  it('adds, updates, removes clip effects and validates them in validation.ts', () => {
    const { project, clipId } = makeProjectWithVideoClip();

    const added = addEffectToClip(project, clipId, 'blur', { radius: 10 });
    expect(added.effect).not.toBeNull();
    expect(added.effect!.type).toBe('blur');
    expect(added.effect!.params.radius).toBe(10);

    // Non-clip-effect operator (e.g. merge or particles) cannot be added via addEffectToClip
    expect(addEffectToClip(added.project, clipId, 'merge').effect).toBeNull();
    expect(addEffectToClip(added.project, clipId, 'particles').effect).toBeNull();

    // Update & verify schema passes
    const updated = updateClipEffect(added.project, clipId, added.effect!.id, {
      params: { radius: 14 },
    });
    expect(validateNarrativeProject(updated).ok).toBe(true);

    // Out-of-range effect parameter MUST fail project schema validation
    const invalidParamProject = updateClipEffect(updated, clipId, added.effect!.id, {
      params: { radius: 250 },
    });
    const invalidRes = validateNarrativeProject(invalidParamProject);
    expect(invalidRes.ok).toBe(false);
    expect(!invalidRes.ok && invalidRes.error).toMatch(/fuera de rango/i);

    // Wrong primitive type in effect parameter MUST fail schema validation
    const wrongTypeProject: NarrativeProject = {
      ...updated,
      clips: updated.clips.map((c) =>
        c.id === clipId
          ? {
              ...c,
              effects: [
                {
                  id: 'fx_bad_type',
                  type: 'mask',
                  enabled: true,
                  params: { shape: 'hexagon', invert: 'no' as unknown as boolean },
                },
              ],
            }
          : c
      ),
    };
    const wrongTypeRes = validateNarrativeProject(wrongTypeProject);
    expect(wrongTypeRes.ok).toBe(false);
    expect(!wrongTypeRes.ok && wrongTypeRes.error).toMatch(/inválido/i);

    // Remove cleanly
    const removed = removeClipEffect(updated, clipId, added.effect!.id);
    expect(removed.clips.find((c) => c.id === clipId)!.effects).toHaveLength(0);
  });

  it('removes blanket "Efectos personalizados" flag for supported operators and flags unsupported ones honestly', () => {
    const { project, clipId } = makeProjectWithVideoClip();
    const a1 = addEffectToClip(project, clipId, 'vignette', { intensity: 0.6 });
    const a2 = addEffectToClip(a1.project, clipId, 'blur', { radius: 5 });

    // Supported clip effects must produce ZERO unsupportedExportFeatures and pass export compatibility
    const vTrack = a2.project.tracks.find((t) => t.type === 'video')!;
    const vClip = a2.project.clips.find((c) => c.id === clipId)!;
    const evalSupported = evaluateClipParityState(vClip, vTrack, a2.project.tracks, 1.0);
    expect(evalSupported.unsupportedExportFeatures).toEqual([]);
    const compatOk = inspectProjectExportCompatibility(a2.project);
    expect(compatOk.canExport).toBe(true);
    expect(compatOk.unsupportedEffects).toEqual([]);

    // Injecting an unknown or non-exportable effect MUST flag both evaluation and export compatibility
    const withUnsupported: NarrativeProject = {
      ...a2.project,
      clips: a2.project.clips.map((c) =>
        c.id === clipId
          ? {
              ...c,
              effects: [
                ...c.effects,
                { id: 'fx_legacy', type: 'particles', enabled: true, params: { density: 20 } },
              ],
            }
          : c
      ),
    };
    const badClip = withUnsupported.clips.find((c) => c.id === clipId)!;
    const evalBad = evaluateClipParityState(badClip, vTrack, withUnsupported.tracks, 1.0);
    expect(evalBad.unsupportedExportFeatures.length).toBe(1);
    expect(evalBad.unsupportedExportFeatures[0]).toMatch(/partículas/i);

    const compatBad = inspectProjectExportCompatibility(withUnsupported);
    expect(compatBad.canExport).toBe(false);
    expect(compatBad.unsupportedEffects).toHaveLength(1);
    expect(compatBad.unsupportedEffects[0].effectType).toBe('particles');
  });

  it('expands clip effects to a NodeGraph and produces bit-exact parity between folded EffectInstance[] and unfolded DAG', () => {
    const { project, clipId } = makeProjectWithVideoClip();
    let state = addEffectToClip(project, clipId, 'color_grade', {
      brightness: 0.05,
      contrast: 1.15,
      saturation: 1.2,
      temperature: 0.25,
      exposure: 0,
      lift: 0,
      gamma: 1.1,
      gain: 1,
    }).project;
    state = addEffectToClip(state, clipId, 'vignette', { intensity: 0.5 }).project;
    state = addEffectToClip(state, clipId, 'halftone', { dotSize: 6, intensity: 0.4 }).project;

    const clip = state.clips.find((c) => c.id === clipId)!;
    const src = makeTestPattern(64, 48);

    // 1. Folded execution via EffectInstance[]
    const folded = executeEffectChainRaster(src, clip.effects);

    // 2. Unfolded execution via NodeGraph
    const graph = convertClipEffectsToNodeGraph(clip);
    expect(graph.nodes.map((n) => n.kind)).toEqual([
      'media_in',
      'color_grade',
      'vignette',
      'halftone',
      'output',
    ]);

    const engine = new RasterCompositorEngine(8);
    const unfolded = engine.executeGraph({
      graph,
      cacheNamespace: 'folded_vs_unfolded',
      width: 64,
      height: 48,
      timelineSignature: 't0',
      renderTimelineFrame: () => src,
    });
    expect(unfolded.outputFrame).not.toBeNull();
    const metrics = computeFrameParityMetrics(folded, unfolded.outputFrame!);
    engine.dispose();
    expect(metrics.maxAbsDiff).toBe(0);
    expect(metrics.mse).toBe(0);
    expect(metrics.psnrDb).toBe(99);

    // Also verify adjustment clip conversion preserves clip.effects
    const adjTrackRes = addTrackToProject(state, 'adjustment', 'Adj');
    const adjAdded = addAdjustmentClipToProject(adjTrackRes.project, adjTrackRes.track.id, 0, 2);
    const adjWithFx = addEffectToClip(adjAdded.project, adjAdded.clip.id, 'blur', { radius: 4 });
    const adjClip = adjWithFx.project.clips.find((c) => c.id === adjAdded.clip.id)!;
    const adjGraph = convertAdjustmentClipToNodeGraph(adjClip);
    expect(adjGraph.nodes.some((n) => n.kind === 'blur')).toBe(true);
  });
});

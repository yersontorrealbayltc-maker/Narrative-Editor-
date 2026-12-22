import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createEmptyProject,
  addShapeClipToProject,
  createShapeItem,
  defaultScene3DState,
  defaultShapeTransform,
  updateShapeLayerInProject,
  upsertBezierKeyframeInProject,
} from '../../src/core/editing/commands';
import {
  applyRoundCornersToPolyline,
  applyTrimPathsToPolylines,
  buildBezierTrackFfmpegExpr,
  evaluateBezierKeyframeSpeed,
  evaluateBezierKeyframeTrack,
  evaluateBezierTrackWithDerivative,
  evaluateNormalizedCubicBezier,
  hashParticleSeed,
  isShapeLayerAnimated,
  ParticleSnapshotCache,
  renderParticlesFrame,
  renderScene3DFrame,
  renderShapeLayerFrame,
  resolveSegmentBezierHandles,
  sampleBezierTrackForGraphUi,
  solveCubicBezierXToU,
} from '../../src/core/mograph';
import { computeFrameParityMetrics } from '../../src/core/operators';
import type {
  Keyframe,
  ShapeLayerConfig,
  ShapeMergePathsMode,
} from '../../src/core/types';
import { validateNarrativeProject } from '../../src/core/validation';

function countNonTransparentPixels(data: Uint8ClampedArray): number {
  let count = 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] > 16) count++;
  }
  return count;
}

describe('Fase B7 — Motion Graphics y VFX (Unit Tests)', () => {
  describe('1. Shape Layers deterministas', () => {
    it('renders all 5 shape kinds (rect, ellipse, polystar, path, group) deterministically', () => {
      const kinds = ['rect', 'ellipse', 'polystar', 'path', 'group'] as const;
      for (const kind of kinds) {
        const cfg: ShapeLayerConfig = {
          shapes: [createShapeItem(kind)],
          blendMode: 'over',
        };
        const f1 = renderShapeLayerFrame(cfg, 0.5, 160, 120);
        const f2 = renderShapeLayerFrame(cfg, 0.5, 160, 120);
        expect(countNonTransparentPixels(f1.data)).toBeGreaterThan(20);
        const diff = computeFrameParityMetrics(f1, f2);
        expect(diff.maxAbsDiff).toBe(0);
        expect(diff.psnrDb).toBe(99);
      }
    });

    it('applies arc-length normalized trimPaths evenly across unequal segments', () => {
      // L-shaped polyline: first segment length 10, second segment length 90 -> total length 100
      const poly = {
        closed: false,
        points: [
          { x: 0, y: 0 },
          { x: 10, y: 0 },
          { x: 10, y: 90 },
        ],
      };
      // At 50% arc length, endpoint MUST be at (10, 40) (10 along X + 40 along Y = 50), NOT at vertex (10, 0)!
      const trimmed = applyTrimPathsToPolylines([poly], 0, 0.5, 0);
      expect(trimmed.length).toBe(1);
      const last = trimmed[0].points[trimmed[0].points.length - 1];
      expect(last.x).toBeCloseTo(10, 4);
      expect(last.y).toBeCloseTo(40, 4);

      // Animated trimPaths keyframes change rendered coverage over time
      const pathShape = createShapeItem('path', {
        fill: { enabled: false, type: 'solid', color: '#000000', opacity: 1, fillRule: 'nonzero' },
        stroke: {
          enabled: true,
          color: '#38BDF8',
          width: 8,
          opacity: 1,
          lineCap: 'round',
          lineJoin: 'round',
          miterLimit: 4,
          dashes: [12, 6],
        },
        modifiers: [
          {
            type: 'trimPaths',
            enabled: true,
            start: 0,
            end: 1,
            offset: 0,
            keyframes: [
              { timeSec: 0, start: 0, end: 0.15, offset: 0, interpolationOut: 'bezier' },
              { timeSec: 2, start: 0, end: 1.0, offset: 0 },
            ],
          },
        ],
      });
      const cfg: ShapeLayerConfig = { shapes: [pathShape] };
      expect(isShapeLayerAnimated(cfg)).toBe(true);
      const early = countNonTransparentPixels(renderShapeLayerFrame(cfg, 0.0, 160, 120).data);
      const late = countNonTransparentPixels(renderShapeLayerFrame(cfg, 2.0, 160, 120).data);
      expect(late).toBeGreaterThan(early * 2.5);
    });

    it('supports roundCorners, repeater, fillRule (nonzero vs evenodd), and all 4 mergePaths boolean ops', () => {
      const square = {
        closed: true,
        points: [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
          { x: 100, y: 100 },
          { x: 0, y: 100 },
        ],
      };
      const rounded = applyRoundCornersToPolyline(square, 20);
      expect(rounded.points.length).toBeGreaterThan(square.points.length * 2);

      // Repeater multiplies visible geometry
      const single = createShapeItem('rect', {
        rect: { width: 0.12, height: 0.12, cornerRadius: 0 },
        transform: { ...defaultShapeTransform(), positionX: 0.25, positionY: 0.5 },
      });
      const repeated = createShapeItem('rect', {
        rect: { width: 0.12, height: 0.12, cornerRadius: 0 },
        transform: { ...defaultShapeTransform(), positionX: 0.25, positionY: 0.5 },
        modifiers: [
          {
            type: 'repeater',
            enabled: true,
            copies: 4,
            offsetX: 0.16,
            offsetY: 0,
            rotationDeg: 10,
            scaleX: 1,
            scaleY: 1,
            startOpacity: 1,
            endOpacity: 1,
          },
        ],
      });
      const singleCount = countNonTransparentPixels(renderShapeLayerFrame({ shapes: [single] }, 0, 160, 120).data);
      const repeatedCount = countNonTransparentPixels(renderShapeLayerFrame({ shapes: [repeated] }, 0, 160, 120).data);
      expect(repeatedCount).toBeGreaterThan(singleCount * 2.8);

      // All 4 mergePaths boolean ops on overlapping group shapes: add > exclude > intersect & subtract
      const renderBooleanCount = (mode: ShapeMergePathsMode) => {
        const grp = createShapeItem('group', {
          stroke: {
            enabled: false,
            color: '#FFFFFF',
            width: 0,
            opacity: 1,
            lineCap: 'butt',
            lineJoin: 'miter',
            miterLimit: 4,
          },
          fill: { enabled: true, type: 'solid', color: '#22D3EE', opacity: 1, fillRule: 'nonzero' },
          modifiers: [{ type: 'mergePaths', enabled: true, mode }],
          children: [
            createShapeItem('rect', {
              rect: { width: 0.32, height: 0.32, cornerRadius: 0 },
              transform: { ...defaultShapeTransform(), positionX: -0.07, positionY: 0 },
            }),
            createShapeItem('rect', {
              rect: { width: 0.32, height: 0.32, cornerRadius: 0 },
              transform: { ...defaultShapeTransform(), positionX: 0.07, positionY: 0 },
            }),
          ],
        });
        return countNonTransparentPixels(renderShapeLayerFrame({ shapes: [grp] }, 0, 160, 120).data);
      };

      const cAdd = renderBooleanCount('add');
      const cSub = renderBooleanCount('subtract');
      const cInt = renderBooleanCount('intersect');
      const cExc = renderBooleanCount('exclude');
      expect(cInt).toBeGreaterThan(100);
      expect(cSub).toBeGreaterThan(100);
      expect(cAdd).toBeGreaterThan(cSub);
      expect(cAdd).toBeGreaterThan(cInt);
      expect(cAdd).toBeGreaterThan(cExc);
      // Union ~= Exclude + Intersect (within anti-aliased edge tolerance)
      expect(Math.abs(cAdd - (cExc + cInt))).toBeLessThan(Math.max(60, cAdd * 0.08));

      // fillRule: evenodd creates a hollow center on a self-intersecting star vs nonzero
      const starPoly = createShapeItem('path', {
        fill: { enabled: true, type: 'gradient', color: '#38BDF8', gradientEndColor: '#F43F5E', gradientAngleDeg: 45, opacity: 1, fillRule: 'nonzero' },
        stroke: { enabled: false, color: '#fff', width: 0, opacity: 1, lineCap: 'butt', lineJoin: 'miter', miterLimit: 4 },
        path: {
          closed: true,
          vertices: [0, 2, 4, 1, 3].map((k) => {
            const a = (k / 5) * Math.PI * 2 - Math.PI / 2;
            return { x: Math.cos(a) * 0.35, y: Math.sin(a) * 0.35, inTangentX: 0, inTangentY: 0, outTangentX: 0, outTangentY: 0 };
          }),
        },
      });
      const starEvenOdd = {
        ...starPoly,
        fill: { ...starPoly.fill, fillRule: 'evenodd' as const },
      };
      const nzCount = countNonTransparentPixels(renderShapeLayerFrame({ shapes: [starPoly] }, 0, 160, 120).data);
      const eoCount = countNonTransparentPixels(renderShapeLayerFrame({ shapes: [starEvenOdd] }, 0, 160, 120).data);
      expect(nzCount).toBeGreaterThan(eoCount);
    });
  });

  describe('2. Graph Editor Bézier (Valor + Velocidad dv/dt + Overshoot)', () => {
    it('solves monotonic cubic Bézier x->u within 1e-6 tolerance and clamps horizontal handles', () => {
      const testCurves: Array<[number, number]> = [
        [0.42, 0.58],
        [0.0, 1.0],
        [0.9, 0.1],
        [-0.5, 1.8], // must clamp horizontally into [0, 1] without throwing or inverting
      ];
      for (const [x1, x2] of testCurves) {
        const cx1 = Math.max(0, Math.min(1, x1));
        const cx2 = Math.max(0, Math.min(1, x2));
        for (let i = 0; i <= 20; i++) {
          const targetX = i / 20;
          const u = solveCubicBezierXToU(targetX, x1, x2);
          const inv = 1 - u;
          const bx = 3 * inv * inv * u * cx1 + 3 * inv * u * u * cx2 + u * u * u;
          expect(Math.abs(bx - targetX)).toBeLessThanOrEqual(1e-6);
        }
      }
    });

    it('supports vertical overshoot, hold, linear, and exact analytical speed dv/dt matching numerical derivative', () => {
      const overshootCurve = evaluateNormalizedCubicBezier(0.82, 0.25, -0.35, 0.65, 1.45);
      expect(overshootCurve.y).toBeGreaterThan(1.0); // genuine vertical overshoot above 1.0!

      const keyframes: Keyframe[] = [
        {
          id: 'k1',
          property: 'x',
          timeSec: 0,
          value: 0,
          easing: 'ease-in-out',
          interpolationOut: 'bezier',
          tangents: { inX: 0.65, inY: 1, outX: 0.35, outY: -0.2, tangentMode: 'broken' },
        },
        {
          id: 'k2',
          property: 'x',
          timeSec: 2,
          value: 200,
          easing: 'ease-in-out',
          interpolationIn: 'bezier',
          interpolationOut: 'hold',
          tangents: { inX: 0.6, inY: 1.35, outX: 0.35, outY: 0, tangentMode: 'broken' },
        },
        {
          id: 'k3',
          property: 'x',
          timeSec: 3,
          value: 350,
          easing: 'linear',
          interpolationOut: 'linear',
        },
      ];

      // Overshoot in [0, 2]
      const samples = sampleBezierTrackForGraphUi(keyframes, 0, 3, 120, 0);
      const peakVal = Math.max(...samples.filter((s) => s.timeSec <= 2).map((s) => s.value));
      expect(peakVal).toBeGreaterThan(202);

      // Hold in [2, 3)
      expect(evaluateBezierKeyframeTrack(keyframes, 2.5, 0)).toBe(200);
      expect(evaluateBezierKeyframeSpeed(keyframes, 2.5, 0)).toBe(0);
      expect(evaluateBezierKeyframeTrack(keyframes, 3.0, 0)).toBe(350);

      // Speed Graph (dv/dt) must match central finite difference of the Value Graph
      const eps = 1e-4;
      for (const t of [0.25, 0.6, 1.0, 1.4, 1.75]) {
        const evalT = evaluateBezierTrackWithDerivative(keyframes, t, 0);
        const vPlus = evaluateBezierKeyframeTrack(keyframes, t + eps, 0);
        const vMinus = evaluateBezierKeyframeTrack(keyframes, t - eps, 0);
        const numericDeriv = (vPlus - vMinus) / (2 * eps);
        expect(Math.abs(evalT.speed - numericDeriv)).toBeLessThan(0.5);
      }

      // Auto tangent mode & FFmpeg expression generation
      const handles = resolveSegmentBezierHandles(
        { ...keyframes[0], tangents: { inX: 0.65, inY: 1, outX: 0.35, outY: 0, tangentMode: 'auto' } },
        keyframes[1]
      );
      expect(handles.x1).toBeGreaterThan(0);
      expect(handles.x2).toBeLessThan(1);

      const ffExpr = buildBezierTrackFfmpegExpr(keyframes, 't');
      expect(ffExpr).toBeTruthy();
      expect(ffExpr!).toContain('if(lt(t,');
    });
  });

  describe('3. Operador particles determinista y scrubbing bit-a-bit', () => {
    it('guarantees bit-exact Seek Determinism: linear 0..120 vs direct jump to frame 120', () => {
      const partParams = {
        preset: 'sparks',
        seed: 4242,
        density: 65,
        bursts: 12,
        speed: 1.4,
        gravity: 0.45,
        turbulence: 0.6,
        size: 1.2,
        emitterX: 0.5,
        emitterY: 0.55,
      };
      const seedKey = 'clip_vfx_1:node_part_1';

      // Cache A: simulate linearly frame 0 -> 120
      const cacheLinear = new ParticleSnapshotCache();
      let linearFrame120 = renderParticlesFrame(partParams, 0, 160, 120, 24, seedKey, undefined, cacheLinear);
      for (let f = 1; f <= 120; f++) {
        linearFrame120 = renderParticlesFrame(partParams, f, 160, 120, 24, seedKey, undefined, cacheLinear);
      }
      expect(cacheLinear.getStats().snapshotCount).toBeGreaterThanOrEqual(4); // snapshots saved every 30 frames

      // Cache B (cold): direct jump straight to frame 120 without intermediate playback
      const cacheDirect = new ParticleSnapshotCache();
      const directFrame120 = renderParticlesFrame(partParams, 120, 160, 120, 24, seedKey, undefined, cacheDirect);

      expect(countNonTransparentPixels(linearFrame120.data)).toBeGreaterThan(40);
      const metrics = computeFrameParityMetrics(linearFrame120, directFrame120);
      expect(metrics.maxAbsDiff).toBe(0);
      expect(metrics.mse).toBe(0);
      expect(metrics.psnrDb).toBe(99);

      // Auto-invalidation on seed change produces different deterministic particles
      const diffSeedFrame120 = renderParticlesFrame(
        { ...partParams, seed: 9999 },
        120,
        160,
        120,
        24,
        seedKey,
        undefined,
        cacheLinear
      );
      const diffMetrics = computeFrameParityMetrics(linearFrame120, diffSeedFrame120);
      expect(diffMetrics.maxAbsDiff).toBeGreaterThan(20);
      expect(hashParticleSeed(`${seedKey}:4242`)).not.toBe(
        hashParticleSeed(`${seedKey}:9999`)
      );
    });
  });

  describe('4. Operador scene_3d frame-by-frame determinista', () => {
    it('renders deterministic top-down RGBA8 frames across shader modes, explode, rotation, and alpha', () => {
      const baseState = {
        ...defaultScene3DState(),
        shaderMode: 'pbr' as const,
        explodeAmount: 0.35,
        animRotationSpeedRadPerSec: 1.5,
      };
      const cfg = {
        width: 160,
        height: 120,
        fps: 24,
        pixelFormat: 'RGBA8' as const,
        colorSpace: 'rec709' as const,
        alphaMode: 'straight' as const,
      };

      const a = renderScene3DFrame(baseState, 18, cfg);
      const b = renderScene3DFrame(baseState, 18, cfg);
      const same = computeFrameParityMetrics(a, b);
      expect(same.maxAbsDiff).toBe(0);
      expect(same.psnrDb).toBe(99);

      // Animated rotation changes pixels between f=0 and f=24
      const f0 = renderScene3DFrame(baseState, 0, cfg);
      const f24 = renderScene3DFrame(baseState, 24, cfg);
      expect(computeFrameParityMetrics(f0, f24).maxAbsDiff).toBeGreaterThan(20);

      // Cel vs Specular shaders differ visually
      const cel = renderScene3DFrame({ ...baseState, shaderMode: 'cel', outlineWidth: 1.8 }, 12, cfg);
      const spec = renderScene3DFrame({ ...baseState, shaderMode: 'specular' }, 12, cfg);
      expect(computeFrameParityMetrics(cel, spec).maxAbsDiff).toBeGreaterThan(15);

      // Transparent background produces alpha=0 corners and alpha=255 object pixels
      const alphaFrame = renderScene3DFrame(
        { ...baseState, transparentBackground: true },
        12,
        cfg
      );
      expect(alphaFrame.data[3]).toBe(0); // top-left corner transparent
      expect(countNonTransparentPixels(alphaFrame.data)).toBeGreaterThan(500);
    });
  });

  describe('5. Esquema .narrative 1.1.0 & Catálogo de Skills v1.3.0', () => {
    it('validates shape clips, Bézier keyframes, and scene3d animation fields in .narrative 1.1.0', async () => {
      let project = createEmptyProject({ name: 'B7 Schema Validation' });
      const added = addShapeClipToProject(project, {
        name: 'Logo Animado',
        startSec: 0,
        durationSec: 4,
        initialKind: 'polystar',
      });
      project = added.project;
      project = updateShapeLayerInProject(project, added.clip.id, (cfg) => ({
        ...cfg,
        shapes: [
          ...cfg.shapes,
          createShapeItem('group', {
            modifiers: [{ type: 'mergePaths', enabled: true, mode: 'exclude' }],
          }),
        ],
      }));
      project = upsertBezierKeyframeInProject(project, added.clip.id, {
        property: 'x',
        timeSec: 0,
        value: -100,
        interpolationOut: 'bezier',
        tangents: { inX: 0.65, inY: 1, outX: 0.35, outY: -0.2, tangentMode: 'broken' },
      });
      project = upsertBezierKeyframeInProject(project, added.clip.id, {
        property: 'x',
        timeSec: 2,
        value: 100,
        interpolationIn: 'bezier',
        tangents: { inX: 0.65, inY: 1.2, outX: 0.35, outY: 0, tangentMode: 'smooth' },
      });
      project.scene3d = {
        ...defaultScene3DState(),
        transparentBackground: true,
        animRotationSpeedRadPerSec: 1.2,
      };

      const valid = validateNarrativeProject(project);
      expect(valid.ok).toBe(true);

      // Verify CATALOG.json v1.3.0 includes phase-b7-mograph-vfx
      const catalogRaw = await fs.readFile(
        path.resolve('.agents/skills/CATALOG.json'),
        'utf-8'
      );
      const catalog = JSON.parse(catalogRaw) as {
        schemaVersion: string;
        skills: Array<{ id: string }>;
      };
      expect(catalog.schemaVersion).toBe('1.3.0');
      expect(catalog.skills.length).toBeGreaterThanOrEqual(17);
      expect(catalog.skills.some((s) => s.id === 'phase-b7-mograph-vfx')).toBe(true);
    });
  });
});

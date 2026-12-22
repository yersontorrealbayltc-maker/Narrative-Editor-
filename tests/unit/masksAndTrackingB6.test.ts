import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createEmptyProject,
  defaultLayerMask,
  defaultProColorGrading,
  defaultTrackParentingLink,
  deleteMotionTrackFromProject,
  removeClipMaskKeyframeInProject,
  repairMotionTrackSegmentInProject,
  upsertClipMaskKeyframeInProject,
  upsertMotionTrackAnchorInProject,
  upsertMotionTrackInProject,
} from '../../src/core/editing/commands';
import {
  defaultBezierMaskPoints,
  evaluateAndCoupleLayerMask,
  evaluateLayerMaskAtTime,
  rasterizeLayerMaskAlpha,
  resampleClosedBezierPoints,
} from '../../src/core/editing/maskEngine';
import {
  applyHomographyToPoint,
  buildMotionTrackQualityReport,
  estimateHomographyDLT,
  estimateHomographyRansac,
  resolveTrackedClipTransform,
  resolveTrackedLayerMask,
  resolveTrackedPowerWindow,
  trackPlanarSequence,
  trackPointSequence,
  type LumaFrame,
} from '../../src/core/tracking';
import type { LayerMaskConfig, MotionTrack, PlanarQuad, Point2D } from '../../src/core/types';
import { validateNarrativeProject } from '../../src/core/validation';

/**
 * Generates a high-texture procedural luma image with a multi-frequency target pattern
 * warped by an exact 2D similarity (translation + scale + rotation) around its center.
 */
function renderSyntheticTexturedPlaneFrame(
  width: number,
  height: number,
  timeSec: number,
  opts: {
    centerX: number; // pixel
    centerY: number; // pixel
    scale?: number;
    rotationDeg?: number;
    boxHalfW?: number;
    boxHalfH?: number;
  }
): LumaFrame {
  const data = new Float32Array(width * height);
  const scale = opts.scale ?? 1;
  const rad = ((opts.rotationDeg ?? 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const bw = opts.boxHalfW ?? 26;
  const bh = opts.boxHalfH ?? 24;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Subtle low-contrast background gradient
      let val = 0.14 + 0.04 * Math.sin(x * 0.05) + 0.03 * Math.cos(y * 0.05);

      // Inverse similarity map into target local coordinates
      const dx = x - opts.centerX;
      const dy = y - opts.centerY;
      const lx = (dx * cos + dy * sin) / scale;
      const ly = (-dx * sin + dy * cos) / scale;

      if (Math.abs(lx) <= bw && Math.abs(ly) <= bh) {
        // Rich non-periodic multi-frequency checkerboard + concentric + diagonal corner features
        const c1 = Math.sin(lx * 0.55) * Math.cos(ly * 0.52);
        const c2 = Math.sin((lx + ly) * 0.37) * Math.cos((lx - ly) * 0.41);
        const bullseye = Math.cos(Math.hypot(lx * 0.48, ly * 0.48));
        const asym = (lx / bw) * 0.18 - (ly / bh) * 0.14;
        const border = Math.abs(lx) > bw - 2.5 || Math.abs(ly) > bh - 2.5 ? 0.35 : 0;
        val = Math.max(0.05, Math.min(0.98, 0.52 + 0.24 * c1 + 0.18 * c2 + 0.14 * bullseye + asym + border));
      }
      data[y * width + x] = val;
    }
  }
  return { width, height, timeSec, data };
}

describe('Fase B6 — Máscaras Bézier Animadas, Tracking 2D/Planar Verificable y Acoplamiento', () => {
  it('interpola máscaras Bézier con tangentes, rotación y distinto número de vértices mediante remuestreo continuo', () => {
    const triPoints = [
      { x: 0.5, y: 0.2, handleInX: 0.42, handleInY: 0.2, handleOutX: 0.58, handleOutY: 0.2 },
      { x: 0.78, y: 0.75, handleInX: 0.78, handleInY: 0.65, handleOutX: 0.72, handleOutY: 0.78 },
      { x: 0.22, y: 0.75, handleInX: 0.28, handleInY: 0.78, handleOutX: 0.22, handleOutY: 0.65 },
    ];
    const resampled = resampleClosedBezierPoints(triPoints, 6);
    expect(resampled).toHaveLength(6);
    for (const pt of resampled) {
      expect(pt.x).toBeGreaterThanOrEqual(0.2);
      expect(pt.x).toBeLessThanOrEqual(0.8);
      expect(pt.y).toBeGreaterThanOrEqual(0.18);
      expect(pt.y).toBeLessThanOrEqual(0.78);
    }

    const quadPoints = defaultBezierMaskPoints();
    const mask: LayerMaskConfig = {
      ...defaultLayerMask(),
      enabled: true,
      shape: 'bezier',
      rotationDeg: 0,
      feather: 0.02,
      points: triPoints,
      keyframes: [
        {
          id: 'mk1',
          timeSec: 0,
          x: 0.5,
          y: 0.5,
          width: 0.5,
          height: 0.5,
          rotationDeg: 0,
          feather: 0.02,
          points: triPoints,
          easing: 'linear',
        },
        {
          id: 'mk2',
          timeSec: 2,
          x: 0.5,
          y: 0.5,
          width: 0.5,
          height: 0.5,
          rotationDeg: 90,
          feather: 0.08,
          points: quadPoints,
          easing: 'linear',
        },
      ],
    };

    const mid = evaluateLayerMaskAtTime(mask, 1.0);
    expect(mid.rotationDeg).toBeCloseTo(45, 2);
    expect(mid.feather).toBeCloseTo(0.05, 3);
    expect(mid.points).toHaveLength(4);

    // Rasterized alpha at center is opaque (255) and outside corner is transparent (0)
    const alpha = rasterizeLayerMaskAlpha(mid, 80, 60);
    expect(alpha[30 * 80 + 40]).toBe(255);
    expect(alpha[2 * 80 + 2]).toBe(0);

    // Rotated rectangle verification (90 deg turns horizontal bar into vertical bar)
    const rotRect = evaluateLayerMaskAtTime(
      {
        ...defaultLayerMask(),
        enabled: true,
        shape: 'rectangle',
        x: 0.5,
        y: 0.5,
        width: 0.6,
        height: 0.14,
        rotationDeg: 90,
        feather: 0,
      },
      0
    );
    const rotAlpha = rasterizeLayerMaskAlpha(rotRect, 100, 100);
    // Top-center (50, 28) is inside after 90-degree rotation; mid-left (25, 50) is outside
    expect(rotAlpha[28 * 100 + 50]).toBe(255);
    expect(rotAlpha[50 * 100 + 25]).toBe(0);
  });

  it('recupera homografía proyectiva 3×3 exacta mediante DLT normalizado (Hartley) y RANSAC determinista con 25% de outliers', () => {
    const srcQuad: PlanarQuad = [
      { x: 0.25, y: 0.25 },
      { x: 0.72, y: 0.25 },
      { x: 0.72, y: 0.72 },
      { x: 0.25, y: 0.72 },
    ];
    const dstQuad: PlanarQuad = [
      { x: 0.30, y: 0.22 },
      { x: 0.79, y: 0.29 },
      { x: 0.74, y: 0.78 },
      { x: 0.22, y: 0.69 },
    ];

    const gtH = estimateHomographyDLT(srcQuad, dstQuad);
    expect(gtH).not.toBeNull();

    // Generate 24 inliers + 8 gross outliers (25% outlier contamination)
    const srcPts: Point2D[] = [];
    const dstPts: Point2D[] = [];
    for (let iy = 0; iy < 6; iy++) {
      for (let ix = 0; ix < 4; ix++) {
        const p: Point2D = {
          x: 0.26 + (ix / 3) * 0.44,
          y: 0.26 + (iy / 5) * 0.44,
        };
        srcPts.push(p);
        dstPts.push(applyHomographyToPoint(gtH!, p));
      }
    }
    for (let o = 0; o < 8; o++) {
      srcPts.push({ x: 0.3 + o * 0.05, y: 0.4 + (o % 3) * 0.08 });
      dstPts.push({ x: 0.9 - o * 0.07, y: 0.1 + (o % 4) * 0.15 });
    }

    const res = estimateHomographyRansac(srcPts, dstPts, {
      frameW: 320,
      frameH: 180,
      inlierThresholdPx: 2.0,
      maxIterations: 160,
      seed: 42,
    });

    expect(res.success).toBe(true);
    expect(res.inlierRatio).toBeGreaterThanOrEqual(0.72);
    expect(res.reprojectionErrorPx).toBeLessThan(0.5);

    // Verify all 4 target quad corners match ground truth to sub-millimeter precision
    for (let i = 0; i < 4; i++) {
      const proj = applyHomographyToPoint(res.homography, srcQuad[i]);
      expect(proj.x).toBeCloseTo(dstQuad[i].x, 3);
      expect(proj.y).toBeCloseTo(dstQuad[i].y, 3);
    }
  });

  it('ejecuta tracking 2D de punto verificable (<1.0 px de error) y detecta honestamente regiones sin textura', () => {
    const W = 160;
    const H = 120;
    const frames: LumaFrame[] = [];
    const gtCenters: Array<{ x: number; y: number }> = [];

    for (let i = 0; i < 10; i++) {
      const cx = 50 + i * 5.2;
      const cy = 42 + i * 3.1;
      gtCenters.push({ x: cx / W, y: cy / H });
      frames.push(
        renderSyntheticTexturedPlaneFrame(W, H, i * 0.1, {
          centerX: cx,
          centerY: cy,
          boxHalfW: 16,
          boxHalfH: 16,
        })
      );
    }

    const track = trackPointSequence(frames, {
      trackId: 'trk_pt_unit',
      name: 'Punto sintético',
      sourceClipId: 'clip_1',
      mode: 'point',
      referenceBox: { x: 50 / W, y: 42 / H, width: 32 / W, height: 32 / H },
      searchRadiusNorm: 0.14,
    });

    expect(track.keyframes).toHaveLength(10);
    expect(track.quality?.lostFrames).toBe(0);
    expect(track.quality?.avgConfidence).toBeGreaterThan(0.85);
    expect(track.quality?.avgReprojectionErrorPx).toBeLessThan(1.0);

    let maxErrPx = 0;
    for (let i = 0; i < 10; i++) {
      const kf = track.keyframes[i];
      const errPx = Math.hypot((kf.x - gtCenters[i].x) * W, (kf.y - gtCenters[i].y) * H);
      if (errPx > maxErrPx) maxErrPx = errPx;
    }
    expect(maxErrPx).toBeLessThan(1.0);

    // Flat untextured image must honestly report low_texture & lost
    const flatFrames: LumaFrame[] = [0, 0.1, 0.2].map((t) => ({
      width: 96,
      height: 72,
      timeSec: t,
      data: new Float32Array(96 * 72).fill(0.5),
    }));
    const flatTrack = trackPointSequence(flatFrames, {
      trackId: 'trk_flat',
      name: 'Flat',
      sourceClipId: 'clip_1',
      mode: 'point',
      referenceBox: { x: 0.5, y: 0.5, width: 0.2, height: 0.2 },
    });
    expect(flatTrack.keyframes.every((k) => k.status === 'lost')).toBe(true);
    expect(flatTrack.keyframes[0].failureReason).toBe('low_texture');
    expect(flatTrack.quality?.segments[0].quality).toBe('failed');
    expect(flatTrack.quality?.segments[0].reason).toBe('low_texture');
  });

  it('ejecuta tracking planar verificable sobre plano con traslación, escala y rotación, y repara tramos degradados con anclas manuales', () => {
    const W = 200;
    const H = 150;
    const frames: LumaFrame[] = [];
    for (let i = 0; i < 8; i++) {
      frames.push(
        renderSyntheticTexturedPlaneFrame(W, H, i * 0.1, {
          centerX: 82 + i * 4.5,
          centerY: 66 + i * 2.5,
          scale: 1 + i * 0.02,
          rotationDeg: i * 1.8,
          boxHalfW: 34,
          boxHalfH: 30,
        })
      );
    }

    const planarTrack = trackPlanarSequence(frames, {
      trackId: 'trk_planar_unit',
      name: 'Plano sintético',
      sourceClipId: 'clip_1',
      mode: 'planar',
      referenceBox: { x: 82 / W, y: 66 / H, width: 64 / W, height: 56 / H },
      searchRadiusNorm: 0.14,
    });

    expect(planarTrack.mode).toBe('planar');
    expect(planarTrack.keyframes).toHaveLength(8);
    expect(planarTrack.quality?.avgReprojectionErrorPx).toBeLessThan(2.0);
    expect(planarTrack.quality?.avgInlierRatio ?? 0).toBeGreaterThan(0.6);

    const lastKf = planarTrack.keyframes[7];
    expect(Math.abs(lastKf.x * W - (82 + 7 * 4.5))).toBeLessThan(2.5);
    expect(Math.abs(lastKf.y * H - (66 + 7 * 2.5))).toBeLessThan(2.5);
    expect(lastKf.rotationDeg).toBeGreaterThan(8);
    expect(lastKf.scale).toBeGreaterThan(1.08);
    expect(lastKf.homography).toHaveLength(9);
    expect(lastKf.quad).toHaveLength(4);

    // Simulate a degraded middle frame, insert manual anchor and repair degraded segment
    const degradedTrack: MotionTrack = {
      ...planarTrack,
      keyframes: planarTrack.keyframes.map((k, idx) =>
        idx === 3 || idx === 4
          ? {
              ...k,
              x: 0.9,
              y: 0.9,
              confidence: 0.2,
              reprojectionErrorPx: 9.5,
              status: 'lost',
              failureReason: 'insufficient_inliers',
            }
          : k
      ),
    };
    degradedTrack.quality = buildMotionTrackQualityReport(degradedTrack.keyframes);
    expect(degradedTrack.quality.lostFrames).toBe(2);
    expect(degradedTrack.quality.segments.length).toBeGreaterThanOrEqual(3);

    let proj = createEmptyProject({ name: 'Test B6', aspectRatio: '16:9', fps: 24 });
    proj = upsertMotionTrackInProject(proj, degradedTrack);
    proj = upsertMotionTrackAnchorInProject(proj, degradedTrack.id, {
      timeSec: 0.3,
      x: (82 + 3 * 4.5) / W,
      y: (66 + 3 * 2.5) / H,
      scale: 1.06,
      rotationDeg: 5.4,
    });
    proj = repairMotionTrackSegmentInProject(proj, degradedTrack.id);

    const repaired = proj.motionTracks?.[0];
    expect(repaired?.quality?.lostFrames).toBe(0);
    const anchoredKf = repaired?.keyframes.find((k) => Math.abs(k.timeSec - 0.3) < 0.01);
    expect(anchoredKf?.isManualAnchor).toBe(true);
    const repairedNeighbor = repaired?.keyframes.find((k) => Math.abs(k.timeSec - 0.4) < 0.01);
    expect(repairedNeighbor?.status).toBe('ok');
  });

  it('acopla un mismo Motion Track a Transformación de Clip, Power Window y Máscara Bézier con deformación proyectiva 3×3', () => {
    const refQuad: PlanarQuad = [
      { x: 0.3, y: 0.3 },
      { x: 0.7, y: 0.3 },
      { x: 0.7, y: 0.7 },
      { x: 0.3, y: 0.7 },
    ];
    const warpedQuad: PlanarQuad = [
      { x: 0.42, y: 0.36 },
      { x: 0.86, y: 0.40 },
      { x: 0.82, y: 0.82 },
      { x: 0.38, y: 0.76 },
    ];
    const h = estimateHomographyDLT(refQuad, warpedQuad)!;

    const track: MotionTrack = {
      id: 'trk_couple',
      name: 'Track Maestro',
      sourceClipId: 'clip_src',
      mode: 'planar',
      referenceTimeSec: 0,
      referenceBox: { x: 0.5, y: 0.5, width: 0.4, height: 0.4 },
      referenceQuad: refQuad,
      searchRadiusNorm: 0.14,
      keyframes: [
        {
          timeSec: 0,
          x: 0.5,
          y: 0.5,
          scale: 1,
          rotationDeg: 0,
          quad: refQuad,
          homography: [1, 0, 0, 0, 1, 0, 0, 0, 1],
          confidence: 1,
          reprojectionErrorPx: 0,
          inlierRatio: 1,
          status: 'ok',
        },
        {
          timeSec: 1,
          x: 0.62,
          y: 0.585,
          scale: 1.1,
          rotationDeg: 10,
          quad: warpedQuad,
          homography: h,
          confidence: 0.96,
          reprojectionErrorPx: 0.4,
          inlierRatio: 0.95,
          status: 'ok',
        },
      ],
    };

    const link = { ...defaultTrackParentingLink(track.id), applyPerspective: true };

    // 1. Clip transform coupling (dx = +0.12 => +0.24 in [-1..1] half-frame space)
    const tx = resolveTrackedClipTransform(
      { x: 0, y: 0, scale: 1, rotationDeg: 0, opacity: 1 },
      link,
      [track],
      1.0
    );
    expect(tx.x).toBeCloseTo(0.24, 3);
    expect(tx.y).toBeCloseTo(0.17, 3);
    expect(tx.scale).toBeCloseTo(1.1, 3);
    expect(tx.rotationDeg).toBeCloseTo(10, 2);

    // 2. Power Window coupling
    const pw = resolveTrackedPowerWindow(
      {
        ...defaultProColorGrading().powerWindow,
        enabled: true,
        x: 0.5,
        y: 0.5,
        width: 0.4,
        height: 0.4,
        trackLink: link,
      },
      [track],
      1.0
    );
    expect(pw.x).toBeCloseTo(0.62, 3);
    expect(pw.y).toBeCloseTo(0.585, 3);
    expect(pw.width).toBeCloseTo(0.44, 3);
    expect(pw.rotationDeg).toBeCloseTo(10, 2);

    // 3. Bézier mask coupling with full 3x3 projective homography warp
    const maskCfg: LayerMaskConfig = {
      ...defaultLayerMask(),
      enabled: true,
      shape: 'bezier',
      points: refQuad.map((p) => ({
        x: p.x,
        y: p.y,
        handleInX: p.x,
        handleInY: p.y,
        handleOutX: p.x,
        handleOutY: p.y,
      })),
      trackLink: link,
    };
    const evaluated = evaluateAndCoupleLayerMask(maskCfg, 1.0, 1.0, [track]);
    expect(evaluated.points).toHaveLength(4);
    for (let i = 0; i < 4; i++) {
      expect(evaluated.points[i].x).toBeCloseTo(warpedQuad[i].x, 3);
      expect(evaluated.points[i].y).toBeCloseTo(warpedQuad[i].y, 3);
    }

    // Also test non-perspective fallback
    const simMask = resolveTrackedLayerMask(
      evaluateLayerMaskAtTime(maskCfg, 1.0),
      { ...link, applyPerspective: false },
      [track],
      1.0
    );
    expect(simMask.points[0].x).toBeGreaterThan(0.35);
  });

  it('valida estrictamente el esquema .narrative 1.1.0, mantiene retrocompatibilidad y limpia enlaces al borrar tracks', () => {
    const legacyProject = createEmptyProject({ name: 'Legacy 1.1.0', aspectRatio: '16:9', fps: 24 });
    expect(validateNarrativeProject(legacyProject).ok).toBe(true);

    // Add clip mask keyframes and motion track, then delete track and confirm dangling links are cleaned
    let proj = createEmptyProject({ name: 'B6 Validation', aspectRatio: '16:9', fps: 24 });
    proj.media.push({
      id: 'med_c1',
      name: 'clip1.mp4',
      originalName: 'clip1.mp4',
      kind: 'video',
      relativePath: 'media/clip1.mp4',
      sizeBytes: 1024,
      mimeType: 'video/mp4',
      durationSec: 5,
      width: 1280,
      height: 720,
      fps: 24,
      hasVideo: true,
      hasAudio: false,
      createdAt: new Date().toISOString(),
    });
    proj.clips.push({
      id: 'c1',
      trackId: proj.tracks[0].id,
      mediaId: 'med_c1',
      kind: 'video',
      name: 'Clip 1',
      startSec: 0,
      durationSec: 3,
      sourceInSec: 0,
      sourceOutSec: 3,
      speed: 1,
      volume: 1,
      muted: false,
      transform: { x: 0, y: 0, scale: 1, rotationDeg: 0, opacity: 1 },
      transformTrackLink: defaultTrackParentingLink('trk_del'),
      mask: {
        ...defaultLayerMask(),
        enabled: true,
        shape: 'bezier',
        points: defaultBezierMaskPoints(),
        trackLink: defaultTrackParentingLink('trk_del'),
      },
      effects: [],
      keyframes: [],
    });
    proj = upsertMotionTrackInProject(proj, {
      id: 'trk_del',
      name: 'Track borrar',
      sourceClipId: 'c1',
      mode: 'point',
      referenceTimeSec: 0,
      referenceBox: { x: 0.5, y: 0.5, width: 0.2, height: 0.2 },
      searchRadiusNorm: 0.12,
      keyframes: [
        {
          timeSec: 0,
          x: 0.5,
          y: 0.5,
          scale: 1,
          rotationDeg: 0,
          confidence: 1,
          reprojectionErrorPx: 0,
          status: 'ok',
        },
      ],
    });
    proj = upsertClipMaskKeyframeInProject(proj, 'c1', 0.5);
    expect(proj.clips[0].mask?.keyframes).toHaveLength(1);
    expect(validateNarrativeProject(proj).ok).toBe(true);

    const kfId = proj.clips[0].mask!.keyframes![0].id;
    proj = removeClipMaskKeyframeInProject(proj, 'c1', kfId);
    expect(proj.clips[0].mask?.keyframes).toHaveLength(0);

    proj = deleteMotionTrackFromProject(proj, 'trk_del');
    expect(proj.motionTracks).toHaveLength(0);
    expect(proj.clips[0].transformTrackLink).toBeUndefined();
    expect(proj.clips[0].mask?.trackLink).toBeUndefined();

    // Reject invalid homography length
    const badProj = structuredClone(proj);
    badProj.motionTracks = [
      {
        id: 'trk_bad',
        name: 'Bad',
        sourceClipId: 'c1',
        mode: 'planar',
        referenceTimeSec: 0,
        referenceBox: { x: 0.5, y: 0.5, width: 0.2, height: 0.2 },
        searchRadiusNorm: 0.12,
        keyframes: [
          {
            timeSec: 0,
            x: 0.5,
            y: 0.5,
            scale: 1,
            rotationDeg: 0,
            homography: [1, 0, 0], // invalid: must be 9 numbers
            confidence: 1,
            reprojectionErrorPx: 0,
            status: 'ok',
          },
        ],
      },
    ];
    const badRes = validateNarrativeProject(badProj);
    expect(badRes.ok).toBe(false);
    if (!badRes.ok) {
      expect(badRes.error).toContain('homography');
    }
  });

  it('registra correctamente las 4 nuevas skills de VFX/tracking en .agents/skills/CATALOG.json v1.2.0', async () => {
    const catalogPath = path.resolve(process.cwd(), '.agents/skills/CATALOG.json');
    const raw = await fs.readFile(catalogPath, 'utf8');
    const catalog = JSON.parse(raw) as {
      schemaVersion: string;
      skills: Array<{ id: string; path: string }>;
    };

    expect(['1.2.0', '1.3.0']).toContain(catalog.schemaVersion);
    expect(catalog.skills.length).toBeGreaterThanOrEqual(16);

    const expectedIds = [
      'using-object-tracking',
      'mediapipe-tracking',
      'desktop-video-editing',
      'narrative-masks-tracking',
    ];
    for (const id of expectedIds) {
      const entry = catalog.skills.find((s) => s.id === id);
      expect(entry, `Skill ${id} debe existir en CATALOG.json`).toBeDefined();
      const absPath = path.resolve(process.cwd(), entry!.path);
      expect(existsSync(absPath), `Archivo ${entry!.path} debe existir en disco`).toBe(true);
    }
  });
});

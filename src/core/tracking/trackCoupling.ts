import { clamp, buildPiecewiseKeyframeFfmpegExpr } from '../editing/evaluation';
import type { EvaluatedLayerMask } from '../editing/maskEngine';
import type {
  ClipTransform,
  Keyframe,
  MaskBezierPoint,
  MotionTrack,
  MotionTrackKeyframe,
  PlanarQuad,
  Point2D,
  PowerWindowConfig,
  TimelineClip,
  TrackParentingLink,
} from '../types';
import {
  applyHomographyToPoint,
  estimateHomographyDLT,
  IDENTITY_HOMOGRAPHY,
} from './homography';
import { defaultQuadFromBox } from './tracker2d';

export interface EvaluatedMotionTrackSample {
  timeSec: number;
  x: number;
  y: number;
  scale: number;
  rotationDeg: number;
  /** Delta relative to reference keyframe */
  dx: number;
  dy: number;
  scaleRatio: number;
  dRotationDeg: number;
  refX: number;
  refY: number;
  quad?: PlanarQuad;
  homography?: number[];
  confidence: number;
  reprojectionErrorPx: number;
  inlierRatio?: number;
  status: MotionTrackKeyframe['status'];
}

export function findMotionTrackById(
  motionTracks: readonly MotionTrack[] | undefined,
  trackId: string | undefined
): MotionTrack | null {
  if (!motionTracks || !trackId) return null;
  return motionTracks.find((t) => t.id === trackId) ?? null;
}

/**
 * Evaluates a MotionTrack at timeline timestamp `timeSec`, smoothly interpolating
 * position, scale, rotation, planar quad, and 3x3 projective homography.
 */
export function evaluateMotionTrackAtTime(
  track: MotionTrack,
  timeSec: number
): EvaluatedMotionTrackSample | null {
  if (!track.keyframes || track.keyframes.length === 0) return null;
  const kfs = [...track.keyframes].sort((a, b) => a.timeSec - b.timeSec);

  // Locate reference keyframe closest to referenceTimeSec
  let refKf = kfs[0];
  let bestRefDist = Math.abs(kfs[0].timeSec - track.referenceTimeSec);
  for (const k of kfs) {
    const d = Math.abs(k.timeSec - track.referenceTimeSec);
    if (d < bestRefDist) {
      bestRefDist = d;
      refKf = k;
    }
  }
  const refQuad = track.referenceQuad ?? defaultQuadFromBox(track.referenceBox);

  const buildSample = (
    x: number,
    y: number,
    scale: number,
    rotationDeg: number,
    quad: PlanarQuad | undefined,
    homography: number[] | undefined,
    confidence: number,
    reprojectionErrorPx: number,
    status: MotionTrackKeyframe['status'],
    inlierRatio?: number
  ): EvaluatedMotionTrackSample => ({
    timeSec,
    x,
    y,
    scale,
    rotationDeg,
    dx: x - refKf.x,
    dy: y - refKf.y,
    scaleRatio: scale / Math.max(0.05, refKf.scale),
    dRotationDeg: rotationDeg - refKf.rotationDeg,
    refX: refKf.x,
    refY: refKf.y,
    ...(quad ? { quad } : {}),
    ...(homography ? { homography } : {}),
    confidence,
    reprojectionErrorPx,
    ...(typeof inlierRatio === 'number' ? { inlierRatio } : {}),
    status,
  });

  if (timeSec <= kfs[0].timeSec) {
    const k = kfs[0];
    return buildSample(
      k.x,
      k.y,
      k.scale,
      k.rotationDeg,
      k.quad,
      k.homography,
      k.confidence,
      k.reprojectionErrorPx,
      k.status,
      k.inlierRatio
    );
  }
  const last = kfs[kfs.length - 1];
  if (timeSec >= last.timeSec) {
    return buildSample(
      last.x,
      last.y,
      last.scale,
      last.rotationDeg,
      last.quad,
      last.homography,
      last.confidence,
      last.reprojectionErrorPx,
      last.status,
      last.inlierRatio
    );
  }

  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i];
    const b = kfs[i + 1];
    if (timeSec >= a.timeSec && timeSec <= b.timeSec) {
      const span = Math.max(1e-5, b.timeSec - a.timeSec);
      const u = clamp((timeSec - a.timeSec) / span, 0, 1);
      const x = a.x + (b.x - a.x) * u;
      const y = a.y + (b.y - a.y) * u;
      const scale = a.scale + (b.scale - a.scale) * u;
      const rotationDeg = a.rotationDeg + (b.rotationDeg - a.rotationDeg) * u;
      const conf = a.confidence + (b.confidence - a.confidence) * u;
      const err = a.reprojectionErrorPx + (b.reprojectionErrorPx - a.reprojectionErrorPx) * u;
      const inlier =
        typeof a.inlierRatio === 'number' && typeof b.inlierRatio === 'number'
          ? a.inlierRatio + (b.inlierRatio - a.inlierRatio) * u
          : (a.inlierRatio ?? b.inlierRatio);

      let quad: PlanarQuad | undefined;
      let homography: number[] | undefined;
      if (track.mode === 'planar') {
        if (a.quad && b.quad) {
          quad = [0, 1, 2, 3].map((ci) => ({
            x: a.quad![ci].x + (b.quad![ci].x - a.quad![ci].x) * u,
            y: a.quad![ci].y + (b.quad![ci].y - a.quad![ci].y) * u,
          })) as PlanarQuad;
          homography =
            estimateHomographyDLT(refQuad, quad) ?? a.homography ?? [...IDENTITY_HOMOGRAPHY];
        } else {
          homography = a.homography;
        }
      }

      const status =
        a.status === 'lost' || b.status === 'lost'
          ? 'lost'
          : a.status === 'degraded' || b.status === 'degraded'
            ? 'degraded'
            : 'ok';

      return buildSample(x, y, scale, rotationDeg, quad, homography, conf, err, status, inlier);
    }
  }

  return buildSample(
    last.x,
    last.y,
    last.scale,
    last.rotationDeg,
    last.quad,
    last.homography,
    last.confidence,
    last.reprojectionErrorPx,
    last.status,
    last.inlierRatio
  );
}

/**
 * Resolves a ClipTransform coupled to a MotionTrack via `TrackParentingLink`.
 * Narrative clip transform x/y use [-1..1] half-frame offsets (+1 = half width),
 * so normalized [0..1] track displacement maps cleanly via `dx * 2, dy * 2`.
 */
export function resolveTrackedClipTransform(
  baseTransform: ClipTransform,
  trackLink: TrackParentingLink | undefined,
  motionTracks: readonly MotionTrack[] | undefined,
  timelineSec: number
): ClipTransform {
  if (!trackLink?.enabled) return baseTransform;
  const track = findMotionTrackById(motionTracks, trackLink.trackId);
  if (!track) return baseTransform;
  const sample = evaluateMotionTrackAtTime(track, timelineSec);
  if (!sample) return baseTransform;

  const offX = trackLink.offsetX ?? 0;
  const offY = trackLink.offsetY ?? 0;
  const offRot = trackLink.offsetRotationDeg ?? 0;
  const scaleMult = trackLink.scaleMultiplier ?? 1;

  return {
    x: clamp(
      baseTransform.x + (trackLink.applyPosition ? sample.dx * 2 : 0) + offX,
      -10,
      10
    ),
    y: clamp(
      baseTransform.y + (trackLink.applyPosition ? sample.dy * 2 : 0) + offY,
      -10,
      10
    ),
    scale: clamp(
      baseTransform.scale * (trackLink.applyScale ? sample.scaleRatio : 1) * scaleMult,
      0.05,
      10
    ),
    rotationDeg: clamp(
      baseTransform.rotationDeg + (trackLink.applyRotation ? sample.dRotationDeg : 0) + offRot,
      -3600,
      3600
    ),
    opacity: baseTransform.opacity,
  };
}

/**
 * Resolves a PowerWindowConfig coupled to a MotionTrack at `timelineSec`.
 */
export function resolveTrackedPowerWindow(
  pw: PowerWindowConfig,
  motionTracks: readonly MotionTrack[] | undefined,
  timelineSec: number
): PowerWindowConfig {
  if (!pw.enabled || !pw.trackLink?.enabled) return pw;
  const track = findMotionTrackById(motionTracks, pw.trackLink.trackId);
  if (!track) return pw;
  const sample = evaluateMotionTrackAtTime(track, timelineSec);
  if (!sample) return pw;

  const offX = pw.trackLink.offsetX ?? 0;
  const offY = pw.trackLink.offsetY ?? 0;
  const offRot = pw.trackLink.offsetRotationDeg ?? 0;
  const scaleMult = pw.trackLink.scaleMultiplier ?? 1;
  const effScale = (pw.trackLink.applyScale ? sample.scaleRatio : 1) * scaleMult;

  return {
    ...pw,
    x: clamp(pw.x + (pw.trackLink.applyPosition ? sample.dx : 0) + offX, -0.5, 1.5),
    y: clamp(pw.y + (pw.trackLink.applyPosition ? sample.dy : 0) + offY, -0.5, 1.5),
    width: clamp(pw.width * effScale, 0.05, 1.5),
    height: clamp(pw.height * effScale, 0.05, 1.5),
    rotationDeg: clamp(
      pw.rotationDeg + (pw.trackLink.applyRotation ? sample.dRotationDeg : 0) + offRot,
      -180,
      180
    ),
  };
}

function transformPointSimilarity(
  p: Point2D,
  pivotX: number,
  pivotY: number,
  dx: number,
  dy: number,
  scale: number,
  rotDeg: number
): Point2D {
  const rad = (rotDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rx = (p.x - pivotX) * scale;
  const ry = (p.y - pivotY) * scale;
  return {
    x: pivotX + rx * cos - ry * sin + dx,
    y: pivotY + rx * sin + ry * cos + dy,
  };
}

function geometricMaskToBezierPoints(mask: EvaluatedLayerMask): MaskBezierPoint[] {
  const hw = mask.width / 2;
  const hh = mask.height / 2;
  const rad = ((mask.rotationDeg ?? 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rotPt = (lx: number, ly: number): Point2D => ({
    x: mask.x + lx * cos - ly * sin,
    y: mask.y + lx * sin + ly * cos,
  });

  if (mask.shape === 'ellipse') {
    const k = 0.5522847498;
    const pts: Array<{ p: Point2D; hi: Point2D; ho: Point2D }> = [
      { p: rotPt(0, -hh), hi: rotPt(-hw * k, -hh), ho: rotPt(hw * k, -hh) },
      { p: rotPt(hw, 0), hi: rotPt(hw, -hh * k), ho: rotPt(hw, hh * k) },
      { p: rotPt(0, hh), hi: rotPt(hw * k, hh), ho: rotPt(-hw * k, hh) },
      { p: rotPt(-hw, 0), hi: rotPt(-hw, hh * k), ho: rotPt(-hw, -hh * k) },
    ];
    return pts.map((item) => ({
      x: item.p.x,
      y: item.p.y,
      handleInX: item.hi.x,
      handleInY: item.hi.y,
      handleOutX: item.ho.x,
      handleOutY: item.ho.y,
    }));
  }

  // Rectangle as 4-vertex closed polygon Bézier
  const corners = [rotPt(-hw, -hh), rotPt(hw, -hh), rotPt(hw, hh), rotPt(-hw, hh)];
  return corners.map((c) => ({
    x: c.x,
    y: c.y,
    handleInX: c.x,
    handleInY: c.y,
    handleOutX: c.x,
    handleOutY: c.y,
  }));
}

/**
 * Resolves an EvaluatedLayerMask coupled to a MotionTrack via `TrackParentingLink`.
 * Supports full 3x3 projective homography warping of Bézier vertices & tangent handles
 * when coupled to a `planar` track with `applyPerspective: true`.
 */
export function resolveTrackedLayerMask(
  mask: EvaluatedLayerMask,
  trackLink: TrackParentingLink | undefined,
  motionTracks: readonly MotionTrack[] | undefined,
  timelineSec: number
): EvaluatedLayerMask {
  if (!mask.enabled || !trackLink?.enabled) return mask;
  const track = findMotionTrackById(motionTracks, trackLink.trackId);
  if (!track) return mask;
  const sample = evaluateMotionTrackAtTime(track, timelineSec);
  if (!sample) return mask;

  const offX = trackLink.offsetX ?? 0;
  const offY = trackLink.offsetY ?? 0;
  const offRot = trackLink.offsetRotationDeg ?? 0;
  const scaleMult = trackLink.scaleMultiplier ?? 1;

  // Full 3x3 projective perspective warp for planar tracks
  if (
    track.mode === 'planar' &&
    trackLink.applyPerspective &&
    sample.homography &&
    sample.homography.length === 9
  ) {
    const H = sample.homography;
    const srcPts =
      mask.shape === 'bezier' ? mask.points : geometricMaskToBezierPoints(mask);

    const warpedPoints: MaskBezierPoint[] = srcPts.map((pt) => {
      const p = applyHomographyToPoint(H, { x: pt.x, y: pt.y });
      const hi = applyHomographyToPoint(H, {
        x: pt.handleInX ?? pt.x,
        y: pt.handleInY ?? pt.y,
      });
      const ho = applyHomographyToPoint(H, {
        x: pt.handleOutX ?? pt.x,
        y: pt.handleOutY ?? pt.y,
      });
      return {
        x: clamp(p.x + offX, -0.5, 1.5),
        y: clamp(p.y + offY, -0.5, 1.5),
        handleInX: clamp(hi.x + offX, -0.5, 1.5),
        handleInY: clamp(hi.y + offY, -0.5, 1.5),
        handleOutX: clamp(ho.x + offX, -0.5, 1.5),
        handleOutY: clamp(ho.y + offY, -0.5, 1.5),
      };
    });

    return {
      ...mask,
      shape: 'bezier',
      x: clamp(mask.x + sample.dx + offX, 0, 1),
      y: clamp(mask.y + sample.dy + offY, 0, 1),
      points: warpedPoints,
    };
  }

  // 2D similarity coupling (position, scale, rotation)
  const dx = (trackLink.applyPosition ? sample.dx : 0) + offX;
  const dy = (trackLink.applyPosition ? sample.dy : 0) + offY;
  const effScale = (trackLink.applyScale ? sample.scaleRatio : 1) * scaleMult;
  const dRot = (trackLink.applyRotation ? sample.dRotationDeg : 0) + offRot;

  if (mask.shape === 'bezier') {
    const transformedPoints: MaskBezierPoint[] = mask.points.map((pt) => {
      const p = transformPointSimilarity(
        { x: pt.x, y: pt.y },
        sample.refX,
        sample.refY,
        dx,
        dy,
        effScale,
        dRot
      );
      const hi = transformPointSimilarity(
        { x: pt.handleInX ?? pt.x, y: pt.handleInY ?? pt.y },
        sample.refX,
        sample.refY,
        dx,
        dy,
        effScale,
        dRot
      );
      const ho = transformPointSimilarity(
        { x: pt.handleOutX ?? pt.x, y: pt.handleOutY ?? pt.y },
        sample.refX,
        sample.refY,
        dx,
        dy,
        effScale,
        dRot
      );
      return {
        x: clamp(p.x, -0.5, 1.5),
        y: clamp(p.y, -0.5, 1.5),
        handleInX: clamp(hi.x, -0.5, 1.5),
        handleInY: clamp(hi.y, -0.5, 1.5),
        handleOutX: clamp(ho.x, -0.5, 1.5),
        handleOutY: clamp(ho.y, -0.5, 1.5),
      };
    });
    return {
      ...mask,
      x: clamp(mask.x + dx, 0, 1),
      y: clamp(mask.y + dy, 0, 1),
      width: clamp(mask.width * effScale, 0.05, 1),
      height: clamp(mask.height * effScale, 0.05, 1),
      rotationDeg: (mask.rotationDeg ?? 0) + dRot,
      points: transformedPoints,
    };
  }

  return {
    ...mask,
    x: clamp(mask.x + dx, 0, 1),
    y: clamp(mask.y + dy, 0, 1),
    width: clamp(mask.width * effScale, 0.05, 1),
    height: clamp(mask.height * effScale, 0.05, 1),
    rotationDeg: (mask.rotationDeg ?? 0) + dRot,
  };
}

/**
 * Compiles piecewise FFmpeg expressions for a clip whose transform is driven by
 * `clip.transformTrackLink` (optionally combined with clip keyframes), ensuring
 * frame-accurate export parity with Canvas2D preview.
 */
export function buildTrackCoupledTransformFfmpegExprs(
  clip: TimelineClip,
  baseTransform: ClipTransform,
  motionTracks: readonly MotionTrack[] | undefined,
  timeVarExpr: string
): {
  xExpr: string | null;
  yExpr: string | null;
  scaleExpr: string | null;
  rotExpr: string | null;
} {
  const link = clip.transformTrackLink;
  if (!link?.enabled) {
    return { xExpr: null, yExpr: null, scaleExpr: null, rotExpr: null };
  }
  const track = findMotionTrackById(motionTracks, link.trackId);
  if (!track || track.keyframes.length === 0) {
    return { xExpr: null, yExpr: null, scaleExpr: null, rotExpr: null };
  }

  // Sample up to 60 evenly spaced or keyframe timestamps across clip duration to keep FFmpeg expr compact
  const rawTimes = new Set<number>([0, clip.durationSec]);
  for (const kf of track.keyframes) {
    const localT = kf.timeSec - clip.startSec;
    if (localT >= 0 && localT <= clip.durationSec) {
      rawTimes.add(Math.round(localT * 1000) / 1000);
    }
  }
  for (const ckf of clip.keyframes) {
    if (ckf.timeSec >= 0 && ckf.timeSec <= clip.durationSec) {
      rawTimes.add(Math.round(ckf.timeSec * 1000) / 1000);
    }
  }

  let times = Array.from(rawTimes).sort((a, b) => a - b);
  if (times.length > 48) {
    const stride = (times.length - 1) / 47;
    const decimated: number[] = [];
    for (let i = 0; i < 48; i++) {
      decimated.push(times[Math.min(times.length - 1, Math.round(i * stride))]);
    }
    times = decimated;
  }

  const synthX: Keyframe[] = [];
  const synthY: Keyframe[] = [];
  const synthScale: Keyframe[] = [];
  const synthRot: Keyframe[] = [];

  for (let i = 0; i < times.length; i++) {
    const localT = times[i];
    const timelineT = clip.startSec + localT;
    const tf = resolveTrackedClipTransform(baseTransform, link, motionTracks, timelineT);
    synthX.push({ id: `tx_${i}`, property: 'x', timeSec: localT, value: tf.x, easing: 'linear' });
    synthY.push({ id: `ty_${i}`, property: 'y', timeSec: localT, value: tf.y, easing: 'linear' });
    synthScale.push({
      id: `ts_${i}`,
      property: 'scale',
      timeSec: localT,
      value: tf.scale,
      easing: 'linear',
    });
    synthRot.push({
      id: `tr_${i}`,
      property: 'rotationDeg',
      timeSec: localT,
      value: tf.rotationDeg,
      easing: 'linear',
    });
  }

  return {
    xExpr: link.applyPosition || (link.offsetX ?? 0) !== 0
      ? buildPiecewiseKeyframeFfmpegExpr(synthX, 'x', timeVarExpr, -10, 10)
      : null,
    yExpr: link.applyPosition || (link.offsetY ?? 0) !== 0
      ? buildPiecewiseKeyframeFfmpegExpr(synthY, 'y', timeVarExpr, -10, 10)
      : null,
    scaleExpr:
      link.applyScale || (link.scaleMultiplier ?? 1) !== 1
        ? buildPiecewiseKeyframeFfmpegExpr(synthScale, 'scale', timeVarExpr, 0.05, 10)
        : null,
    rotExpr:
      link.applyRotation || (link.offsetRotationDeg ?? 0) !== 0
        ? buildPiecewiseKeyframeFfmpegExpr(synthRot, 'rotationDeg', timeVarExpr, -3600, 3600)
        : null,
  };
}

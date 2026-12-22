---
name: narrative-masks-tracking
upstream: narrative-editor/internal-standard
stack: React 19 + TypeScript + Canvas2D + Express + FFmpeg 4.4.2
category: Estándar propio de Máscaras Bézier y Tracking 2D/Planar (Fase B6)
---

# Narrative Editor — Animated Bézier Masks & Verifiable 2D/Planar Tracking Standard

## 1. Stack & Architecture
- **Frontend**: React 19, TypeScript, Canvas2D (`CanvasCompositor` + `timelineFrameRenderer.ts`), interactive SVG Bézier/Tracker editors (`BezierMaskEditor.tsx`, `TrackingStudioPanel.tsx`).
- **Core Math (Zero external deps)**: `src/core/editing/maskEngine.ts`, `src/core/tracking/homography.ts`, `src/core/tracking/tracker2d.ts`, `src/core/tracking/trackCoupling.ts`.
- **Backend**: Express 4 + FFmpeg 4.4.2 (`src/server/media/ffmpeg/videoTracking.ts`, `videoFilters.ts`, `exportJobs.ts`).

## 2. Animated Bézier Mask Data Model
```ts
interface MaskBezierPoint {
  x: number; // [0..1] normalized frame X
  y: number; // [0..1] normalized frame Y
  handleInX?: number;  // [-0.5..1.5] incoming cubic tangent control point
  handleInY?: number;  // [-0.5..1.5]
  handleOutX?: number; // [-0.5..1.5] outgoing cubic tangent control point
  handleOutY?: number; // [-0.5..1.5]
}

interface LayerMaskConfig {
  enabled: boolean;
  shape: 'rectangle' | 'ellipse' | 'bezier';
  x: number; y: number; width: number; height: number;
  rotationDeg?: number; // [-3600..3600]
  feather: number;      // [0..0.4]
  invert: boolean;
  points?: MaskBezierPoint[];
  keyframes?: MaskKeyframe[]; // timeSec relative to clip start
  trackLink?: TrackParentingLink;
}
```
- **Interpolation**: Keyframes interpolate `x`, `y`, `width`, `height`, `rotationDeg`, `feather`, and `points` using `linear | ease-in | ease-out | ease-in-out`. When two keyframes have differing vertex counts, contours are uniformly resampled to the higher vertex count before linear vertex/tangent blending so morphing never snaps abruptly.
- **Rasterization Parity**: `rasterizeLayerMaskAlpha` generates an 8-bit grayscale `[0..255]` buffer used identically in Canvas2D preview and FFmpeg `rawvideo -pix_fmt gray` streams (`alphamerge` + `overlay`).

## 3. Verifiable 2D Point & Planar Tracking Pipeline
### A. 2D Point Tracking (`trackPointSequence`)
1. Convert frames to normalized float luminance `[0..1]` and build a 3-level Gaussian pyramid.
2. Verify template texture energy (`stdDev < 0.015` → flag `low_texture`).
3. Coarse-to-fine multi-scale ZNCC (Zero-Mean Normalized Cross-Correlation) search within `searchRadiusNorm` + 2D parabolic sub-pixel refinement + damped Lucas-Kanade Gauss-Newton alignment.
4. **Verification**: Run backward tracking from frame `t` to `t-1` and compute forward-backward error `reprojectionErrorPx`. Classify frame as:
   - `ok`: `confidence >= 0.65 && reprojectionErrorPx <= 2.5`
   - `degraded`: `confidence >= 0.35 && reprojectionErrorPx <= 6.0`
   - `lost`: otherwise (recording explicit `failureReason`).

### B. 2D Planar Tracking (`trackPlanarSequence`)
1. Detect well-spaced **Shi-Tomasi** corners inside the reference planar quad/box (fallback to grid texture patches if sparse).
2. Track all candidate points frame-to-frame via pyramidal ZNCC + sub-pixel refinement with forward-backward filtering.
3. Estimate the **3×3 projective homography `H`** (mapping normalized reference coordinates `[0..1]` → current frame `[0..1]`) via **Hartley-normalized DLT + deterministic RANSAC**.
4. **Verification**: Compute inlier ratio (`inliers / trackedPoints`) and pixel reprojection RMSE (`reprojectionErrorPx`) over all inliers. Project the 4 reference corners through `H` (`quad`) and decompose similarity `(x, y, scale, rotationDeg)`.

## 4. Unified Coordinate System & Track Parenting Matrix
- All `MotionTrackKeyframe` positions `(x, y)` and planar `quad` vertices live in normalized frame coordinates `[0..1] × [0..1]` (origin top-left, center `(0.5, 0.5)`).
- Given reference keyframe `ref` and evaluated frame `cur`:
  - **Delta normalized**: `dx = cur.x - ref.x`, `dy = cur.y - ref.y`, `dScale = cur.scale / max(0.05, ref.scale)`, `dRot = cur.rotationDeg - ref.rotationDeg`.
  - **Clip Transform Coupling (`transformTrackLink`)**: Narrative clip transforms use `[-1..1]` half-frame offsets (`+1 = half width`), so `outX = baseX + dx * 2 + offsetX`, `outY = baseY + dy * 2 + offsetY`, `outScale = baseScale * dScale * scaleMult`, `outRot = baseRot + dRot + offsetRot`. Compiled into piecewise FFmpeg expressions for frame-accurate export parity.
  - **Power Window Coupling (`powerWindow.trackLink`)**: `outX = baseX + dx + offsetX`, `outY = baseY + dy + offsetY`, `outW = baseW * dScale`, `outH = baseH * dScale`, `outRot = baseRot + dRot`. Exported as animated per-frame `.gray` mask stream at project FPS.
  - **Clip & Adjustment Mask Coupling (`mask.trackLink`)**:
    - For `point` or non-perspective mode: applies `(dx, dy, dScale, dRot)` around the reference center to geometric bounds or Bézier vertices + handles.
    - For `planar` mode with `applyPerspective: true` and valid 3×3 `homography`: warps every Bézier vertex AND its `handleIn`/`handleOut` control points projectively via `H * [x, y, 1]^T`, converting geometric masks to a 4-vertex Bézier quad when perspective-warped.

---
name: using-object-tracking
upstream: nagellabs/libi
install_cli: npx skills add https://github.com/nagellabs/libi --skill using-object-tracking
category: Tracking 2D verificable y acoplamiento de overlays
---

# Verifiable 2D Object Tracking & Tracked Overlays (Narrative Editor Adaptation)

## Purpose
Establishes verifiable, shot-segmented 2D object tracking discipline inspired by `nagellabs/libi (using-object-tracking)` adapted for Narrative Editor's local non-destructive timeline architecture.

## Core Principles
1. **Shot-Segmented Quality Reporting**: Every track produces a structured `MotionTrackQualityReport` partitioning the clip into contiguous segments (`good`, `degraded`, `failed`) with explicit diagnostic reasons (`low_confidence`, `high_reprojection_error`, `insufficient_inliers`, `out_of_bounds`, `low_texture`).
2. **Never Hide Failures**: A lost or low-texture track MUST surface `status: 'lost' | 'degraded'` and `failureReason` instead of silently drifting.
3. **Anchor & Repair Workflow**:
   - Users can place manual anchor keyframes (`isManualAnchor: true`) at any playhead timestamp to lock ground-truth position/scale/rotation/quad.
   - `repairMotionTrackSegmentInProject` smoothly repairs `degraded` or `lost` spans between adjacent healthy/manual anchors without overwriting verified `ok` keyframes.
4. **Verified Tracked Overlay Coupling (`add / update / verify`)**:
   - Coupling a track (`TrackParentingLink`) to a Clip Transform, Power Window, or Bézier Mask uses a single deterministic evaluator (`src/core/tracking/trackCoupling.ts`) shared across Canvas2D Preview and FFmpeg 4.4.2 export.
   - Always verify coupling visually on the split Monitor + Tracking Studio view and quantitatively via reprojection error (`< 2.0 px` target for `good` segments) and PSNR parity in export tests.

## Mapped Modules in Narrative Editor
- `src/core/tracking/tracker2d.ts`
- `src/core/tracking/trackCoupling.ts`
- `src/core/editing/commands/tracking.ts`
- `src/server/media/ffmpeg/videoTracking.ts`
- `src/client/components/TrackingStudioPanel.tsx`

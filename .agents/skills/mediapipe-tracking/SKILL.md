---
name: mediapipe-tracking
upstream: aeren23/image-processing-skills
install_cli: npx skills add https://github.com/aeren23/image-processing-skills --skill mediapipe-tracking
category: Tracking de puntos y referencias en vídeo
---

# Point & Landmark Reference Tracking Discipline (Narrative Editor Adaptation)

## Purpose
Captures coordinate normalization, point reference tracking, and temporal filtering best practices inspired by `aeren23/image-processing-skills (mediapipe-tracking)` while strictly honoring Narrative Editor's offline, deterministic, zero-ML-weight scope in Fase B6.

## Core Guidelines
1. **Normalized Image Space `[0..1]`**:
   - Store all 2D tracked points, anchor boxes, and planar quads in resolution-independent `[0..1]` coordinates (`x = px / width`, `y = py / height`) so tracking computed on an analysis proxy (e.g., `320×180`) transfers identically to 720p, 1080p, or 4K exports.
2. **Sub-Pixel Localization & Forward-Backward Verification**:
   - Refine coarse patch correlation peaks with sub-pixel Lucas-Kanade / parabolic fitting.
   - Validate point displacement by tracking backward (`t+1 -> t`) and recording the Euclidean forward-backward residual in pixels (`reprojectionErrorPx`).
3. **Honest Scope Boundary**:
   - Narrative Editor Fase B6 intentionally does **not** bundle neural-network face/hand/pose weights or AI rotoscoping (explicitly deferred in `ROADMAP.md`).
   - All point and planar tracking runs deterministically on image luminance pyramids (Shi-Tomasi corners + ZNCC + KLT + RANSAC homography) with zero external network dependencies.

## Mapped Modules in Narrative Editor
- `src/core/tracking/tracker2d.ts`
- `src/core/tracking/homography.ts`
- `src/server/media/ffmpeg/videoTracking.ts`

---
name: desktop-video-editing
upstream: iamaanahmad/agents-video-editing-skills
install_cli: npx skills add https://github.com/iamaanahmad/agents-video-editing-skills --skill desktop-video-editing
category: Edición y flujos de vídeo de escritorio
---

# Desktop Timeline Editing, EDL Discipline & FFprobe QC (Narrative Editor Adaptation)

## Purpose
Encodes reliable desktop video editing workflow discipline inspired by `iamaanahmad/agents-video-editing-skills (desktop-video-editing)` for Narrative Editor's non-destructive `.narrative` timeline and FFmpeg 4.4.2 export pipeline.

## Core Guidelines
1. **Non-Destructive Timeline & Backwards-Compatible Persistence**:
   - Never mutate original media files in `media/`. Store all masks, keyframes, motion tracks, and track parenting links declaratively in `project.narrative` (`formatVersion: "1.1.0"`).
   - Keep new fields optional (`motionTracks?`, `clip.mask?`, `transformTrackLink?`, `powerWindow.trackLink?`) so older `.narrative` `1.1.0` projects open and validate cleanly.
2. **Deterministic Frame Timing**:
   - Track keyframes and mask keyframes must resolve cleanly against clip start (`clip.startSec`), clip duration (`clip.durationSec`), and project FPS (`settings.fps`) so PreviewMonitor and FFmpeg `setpts` / `rawvideo -r <fps>` align frame-for-frame.
3. **Mandatory FFprobe & Resource QC**:
   - Every exported MP4/MOV/WebM must pass `ffprobe` verification (non-zero file size, valid video stream, expected duration).
   - Always register generated temporary `.gray` mask files in `state.tempCacheFiles` and clean them up after export.
   - Always cap server-side frame extraction resolution and frame count during tracking analysis to protect memory on 4 GB RAM desktop targets.

## Mapped Modules in Narrative Editor
- `src/server/media/ffmpeg/videoFilters.ts`
- `src/server/media/ffmpeg/exportJobs.ts`
- `src/server/media/ffmpeg/videoTracking.ts`
- `src/core/validation.ts`

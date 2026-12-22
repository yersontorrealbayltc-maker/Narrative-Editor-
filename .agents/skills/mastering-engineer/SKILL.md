---
name: mastering-engineer
upstream: claude-ai-music-skills/mastering-engineer
category: mastering-loudness-qc
description: Broadcast and streaming loudness QC (ITU-R BS.1770-4 / EBU R128 LUFS), 4x oversampled True Peak (dBTP), dynamic range (LRA/crest factor), spectral balance, and mono phase correlation verification.
---

# Mastering Engineer (Loudness & Quality Control)

## Standards & Verification Metrics (`src/core/operators/audioMetering.ts`)
1. **Loudness Targets (ITU-R BS.1770-4 / EBU R128)**:
   - **YouTube / Streaming**: `-14.0 LUFS`, True Peak `<= -1.0 dBTP`
   - **Podcast / Voice**: `-16.0 LUFS`, True Peak `<= -1.0 dBTP`
   - **Broadcast (EBU R128)**: `-23.0 LUFS`, True Peak `<= -1.0 dBTP`
   - **Cinema / Trailer**: `-24.0 LUFS`, True Peak `<= -2.0 dBTP`
2. **K-Weighting & Dual-Stage Gating**:
   - Stage 1: High-shelf pre-filter (`+4 dB` above ~1681 Hz) + High-pass RLB weighting (`~38 Hz`).
   - Stage 2: 400 ms overlapping blocks (75% overlap, 100 ms hop), absolute gate at `-70 LUFS`, relative gate at `-10 LU` below ungated mean.
3. **4x Oversampled True Peak (dBTP)**:
   - Detect inter-sample peaks using 4x polyphase windowed-sinc interpolation so lossy codecs (AAC/Opus) do not clip on playback.
4. **Mono Phase Correlation & Spectral Balance**:
   - Correlation `r = sum(L*R) / sqrt(sum(L^2)*sum(R^2))` in `[-1, +1]`. Values `< 0` warn of mono cancellation risk.
   - 32-band logarithmic spectrum (20 Hz – 20 kHz) verifies tonal balance without sub-bass buildup or harsh sibilance.
5. **Master Bus Brickwall Protection**:
   - Enforce `audio_master_limiter` at `-0.5 dBFS` (or `-1.0 dBTP` for streaming) with `level=0:asc=0` (zero hidden auto-makeup) so exported audio never clips.

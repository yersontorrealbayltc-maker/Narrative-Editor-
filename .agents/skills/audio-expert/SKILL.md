---
name: audio-expert
upstream: willsigmon/audio-expert
install_cli: npx skills add willsigmon/audio-expert
category: audio-engineering-dsp
description: Best practices, gain staging, signal flow architecture, and parity verification workflows for professional audio processing in Narrative Editor.
---

# Audio Expert (`willsigmon/audio-expert`)

## Domain Rules for Narrative Editor
1. **Single Source of Truth**: Every audio processor MUST be registered in `src/core/operators/audioRegistry.ts` with explicit parameter schemas, ranges, CPU PCM reference (`audioDsp.ts` / `audioProDsp.ts`), Web Audio preview spec (`webAudioPlayer.ts`), and FFmpeg filtergraph compiler (`audioFilters.ts`).
2. **Canonical Signal Flow & Gain Staging**:
   - Per-clip chain: `Gain / Envelope` → `Pan / Pan Envelope` → `Noise Gate` → `HPF` → `EQ (3-band + Parametric Multiband)` → `Denoise` → `Compressor` → `Multiband Compressor` → `Limiter` → `Delay` → `Reverb` → `Loudness Normalization` → `Auto-Ducking (Sidechain)` → `Bus Submix`.
   - Per-bus chain: `Track Sum` → `Bus Volume & Pan` → `Bus DSP (HPF, EQ, Gate, Compressor, Multiband, Limiter, Delay/Reverb)` → `Master Sum`.
   - Master bus: `Bus Sum` → `Master Brickwall Limiter (-0.5 dBFS default, zero auto-makeup)` → `Output & Metering (LUFS / True Peak / Spectrum / Phase)`.
3. **Explicit Parity & Honesty**: Whenever real-time Web Audio must approximate a heavy offline FFmpeg filter (e.g., `afftdn` spectral denoise or two-pass `loudnorm`), set `previewApproximation: true` and `approximationNote` on the operator definition and display it clearly in UI.
4. **Verification Gate**: Every audio operator MUST pass real FFmpeg PCM parity tests (`tests/integration/audioParity.test.ts` and `tests/integration/audioEngineB4.test.ts`) measuring RMS, Peak, Frequency Response, True Peak, LUFS, and zero clipping.

---
name: audio-engineering-patterns
upstream: mcp/audio-engineering-patterns
category: audio-engineering-dsp
description: Signal flow, gain staging, RBJ biquad filter design, Linkwitz-Riley multiband crossovers, noise gates, stereo pan laws, delay/reverb, and mastering standards.
---

# Audio Engineering Patterns

## Core DSP Algorithms Implemented in Narrative Editor
1. **RBJ Audio EQ Cookbook Biquads (`src/core/operators/audioDsp.ts`, `audioProDsp.ts`)**:
   - 2nd-order Butterworth High-Pass (`Q = 1/sqrt(2)`), Peaking EQ (`f`, `Q`, `gainDb`), Low-Shelf (`lowshelf`), and High-Shelf (`highshelf`) sharing identical coefficients across CPU PCM, Web Audio `BiquadFilterNode`, and FFmpeg (`highpass`, `equalizer`, `lowshelf`, `highshelf`).
2. **Linkwitz-Riley 4th-Order Multiband Crossover (24 dB/oct)**:
   - Cascaded 2nd-order Butterworth low-pass/high-pass filters matching FFmpeg `acrossover=split=<low> <high>:order=4th`, ensuring flat magnitude sum across crossover points before per-band RMS compression.
3. **Downward Noise Gate**:
   - Stereo-linked RMS detector with `thresholdDb`, `rangeDb` (max attenuation floor), `attackMs`, and `releaseMs`, matching FFmpeg `agate=mode=downward:detection=rms:link=average:makeup=1`.
4. **Equal-Power Stereo Panning**:
   - Angle `theta = ((pan + 1) / 2) * (PI / 2)` with `L = cos(theta)`, `R = sin(theta)` (normalized at center `pan = 0` so mono/stereo power remains balanced), matching Web Audio `StereoPannerNode` and FFmpeg `pan=stereo`.
5. **Time-Based Effects (Delay & Reverb)**:
   - Multi-tap feedback delay and Schroeder/multi-tap algorithmic reverb matching FFmpeg `aecho` tap schedules and Web Audio `DelayNode`/`ConvolverNode`.
6. **Envelope Automation**:
   - Piecewise interpolated `volume` and `pan` keyframes evaluated deterministically in clip-local time in CPU PCM, Web Audio real-time scheduling, and FFmpeg `eval=frame` expressions.

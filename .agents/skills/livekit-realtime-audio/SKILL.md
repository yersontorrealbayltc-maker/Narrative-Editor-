---
name: livekit-realtime-audio
upstream: livekit/agent-skills
category: realtime-voice-audio
description: Real-time audio graph scheduling discipline, race-condition avoidance, glitch-free parameter ramping, and deterministic AudioContext/node lifecycle management.
---

# LiveKit Real-Time Audio Discipline

## Real-Time Rules for `src/client/components/preview/webAudioPlayer.ts`
1. **Zero Clicks / Zipper Noise**:
   - Always smooth rapid gain/pan transitions (ducking, volume envelopes, mute toggles) with `AudioParam.setTargetAtTime(target, now, timeConstant)` or `linearRampToValueAtTime`, never abruptly switching gain on active playback without smoothing when discontinuous.
2. **No Audio Graph Race Conditions**:
   - Create `MediaElementAudioSourceNode` at most once per `HTMLMediaElement` (cached in `WeakMap` / `Map` keyed by clip ID).
   - When track bus assignments change (`track.busId`), disconnect and reconnect only the output of the clip's final node (`duckGain`) to the target bus input `GainNode` atomically without rebuilding the `MediaElementSource`.
3. **Deterministic Resource Cleanup**:
   - Every clip chain, bus submix node, convolver buffer, and analyser node MUST be disconnected in `disconnectClipAudioDspChain` / `disposeWebAudioMasterGraph`, and `AudioContext.close()` called cleanly on unmount.
4. **Low-Overhead Metering**:
   - Reuse pre-allocated `Float32Array` buffers inside `requestAnimationFrame` loops — zero per-frame allocations during live LUFS, True Peak, Spectrum, and Phase Correlation metering.

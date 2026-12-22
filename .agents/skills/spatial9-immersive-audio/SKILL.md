---
name: spatial9-immersive-audio
upstream: spatial9/agent-skills
included_skills:
  - spatial9-immersive-mix
  - spatial9-stem-split
  - spatial9-atmos-to-eclipsa
category: spatial-immersive-audio
description: Immersive audio mixing, stem submix architecture (Dialogue/Music/SFX buses), stereo spatial imaging, and explicit capability roadmap for ADM BWF / Eclipsa Audio.
---

# Spatial9 Immersive Audio (`spatial9-immersive-mix`, `spatial9-stem-split`, `spatial9-atmos-to-eclipsa`)

## Architectural Integration in Narrative Editor
1. **Stem Submix Bus Architecture (`audioBuses` in `NarrativeProject`)**:
   - Organize mixes into dedicated stem buses (`bus_dialogue`, `bus_music`, `bus_sfx`, plus user-defined buses) so dialogue, music, and ambience/SFX can be balanced, panned, compressed, and sidechained independently before hitting the Master Bus.
2. **Spatial Panning & Phase Integrity**:
   - Use equal-power stereo panning (`audio_pan`) on clips, tracks, and buses, and verify mono compatibility using the real-time stereo phase correlation meter (`-1.0` out-of-phase to `+1.0` mono-coherent).
3. **Honest Capability Boundaries (No Fake Atmos/Eclipsa)**:
   - Narrative Editor v1.1.0 currently processes **2-channel stereo (`48 kHz`)** mixes end-to-end with verified CPU/Web Audio/FFmpeg parity.
   - Multi-object Dolby Atmos (`ADM BWF`), Eclipsa Audio (`IAMF`) container encoding, and ML stem separation (`spatial9-stem-split`) are NOT simulated; when requested in future milestones (B10/B11), they must integrate with real `libiamf`/ADM muxers and explicit capability flags.

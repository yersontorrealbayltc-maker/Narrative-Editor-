---
name: scenario-labs-audio
upstream: scenario-labs/skills
install_cli: npx skills add scenario-labs/skills
category: multimedia-audio-production
description: Multimedia audio production workflows covering voice/dialogue, SFX beat markers, music ducking beds, silence trimming, and consistent stem delivery for video and game engines.
---

# Scenario Labs Multimedia Audio (`scenario-labs/skills`)

## Production Workflows in Narrative Editor
1. **Voice / Dialogue Pipeline**:
   - Silence detection (`detectAudioSilences`) + Noise Gate (`audio_noise_gate`) + High-Pass (`80–120 Hz`) + Parametric EQ presence boost + Voice Compressor + Loudness Normalization (`-16 LUFS` Podcast / `-14 LUFS` Streaming / `-23 LUFS` Broadcast).
2. **SFX & Rhythm Pipeline**:
   - Beat/transient peak marker detection (`detectAudioPeakMarkers`) routed through the `bus_sfx` submix bus with optional stereo panning automation and delay/reverb depth.
3. **Music Bed Pipeline**:
   - Music tracks routed to `bus_music` with editable sidechain Auto-Ducking (`audio_auto_ducking`) driven by foreground dialogue tracks so voice intelligibility is preserved across both preview and final export.

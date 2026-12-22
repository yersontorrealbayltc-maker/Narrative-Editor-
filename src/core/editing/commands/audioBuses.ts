import type { AudioBusConfig, NarrativeProject } from '../../types';
import { clamp } from '../evaluation';
import { createId, defaultAudioProcessing } from './defaults';

export interface LoudnessTargetPreset {
  id: string;
  label: string;
  targetLufs: number;
  truePeakDb: number;
  description: string;
}

export const LOUDNESS_TARGET_PRESETS: readonly LoudnessTargetPreset[] = [
  {
    id: 'youtube_streaming',
    label: 'YouTube / Streaming (-14 LUFS)',
    targetLufs: -14,
    truePeakDb: -1.0,
    description: 'Estándar para YouTube, Spotify y plataformas web modernas.',
  },
  {
    id: 'podcast_voice',
    label: 'Podcast / Voz (-16 LUFS)',
    targetLufs: -16,
    truePeakDb: -1.0,
    description: 'Sonoridad equilibrada para narración, entrevistas y podcasts estéreo.',
  },
  {
    id: 'broadcast_ebu_r128',
    label: 'Broadcast EBU R128 (-23 LUFS)',
    targetLufs: -23,
    truePeakDb: -1.0,
    description: 'Norma europea de televisión y difusión profesional EBU R128.',
  },
  {
    id: 'cinema_trailer',
    label: 'Cine / Rango Dinámico (-24 LUFS)',
    targetLufs: -24,
    truePeakDb: -2.0,
    description: 'Amplio margen dinámico para cine y piezas dramáticas.',
  },
];

export function createDefaultAudioBuses(): AudioBusConfig[] {
  return [
    {
      id: 'bus_dialogue',
      name: 'Diálogos',
      colorTag: '#38BDF8',
      volume: 1,
      pan: 0,
      muted: false,
      solo: false,
      audioProcessing: defaultAudioProcessing(),
    },
    {
      id: 'bus_music',
      name: 'Música',
      colorTag: '#A855F7',
      volume: 1,
      pan: 0,
      muted: false,
      solo: false,
      audioProcessing: defaultAudioProcessing(),
    },
    {
      id: 'bus_sfx',
      name: 'Efectos (SFX)',
      colorTag: '#F59E0B',
      volume: 1,
      pan: 0,
      muted: false,
      solo: false,
      audioProcessing: defaultAudioProcessing(),
    },
  ];
}

export function getProjectAudioBuses(project: NarrativeProject): AudioBusConfig[] {
  return project.audioBuses && project.audioBuses.length > 0
    ? project.audioBuses
    : createDefaultAudioBuses();
}

export function ensureAudioBusesInProject(project: NarrativeProject): NarrativeProject {
  if (project.audioBuses && project.audioBuses.length > 0) return project;
  return {
    ...project,
    updatedAt: new Date().toISOString(),
    audioBuses: createDefaultAudioBuses(),
  };
}

export function addAudioBusToProject(
  project: NarrativeProject,
  name: string,
  colorTag = '#10B981'
): { project: NarrativeProject; bus: AudioBusConfig } {
  const existing = getProjectAudioBuses(project);
  const cleanName = name.trim().slice(0, 80) || `Bus ${existing.length + 1}`;
  const bus: AudioBusConfig = {
    id: createId('bus'),
    name: cleanName,
    colorTag: /^#[0-9a-fA-F]{6}$/.test(colorTag) ? colorTag : '#10B981',
    volume: 1,
    pan: 0,
    muted: false,
    solo: false,
    audioProcessing: defaultAudioProcessing(),
  };
  return {
    bus,
    project: {
      ...project,
      updatedAt: new Date().toISOString(),
      audioBuses: [...existing, bus],
    },
  };
}

export function updateAudioBusInProject(
  project: NarrativeProject,
  busId: string,
  patch: Partial<Omit<AudioBusConfig, 'id'>>
): NarrativeProject {
  const existing = getProjectAudioBuses(project);
  if (!existing.some((b) => b.id === busId)) return project;
  const nextBuses = existing.map((bus) => {
    if (bus.id !== busId) return bus;
    return {
      ...bus,
      ...(patch.name !== undefined
        ? { name: patch.name.trim().slice(0, 80) || bus.name }
        : {}),
      ...(patch.colorTag !== undefined && /^#[0-9a-fA-F]{6}$/.test(patch.colorTag)
        ? { colorTag: patch.colorTag }
        : {}),
      ...(patch.volume !== undefined ? { volume: clamp(patch.volume, 0, 2) } : {}),
      ...(patch.pan !== undefined ? { pan: clamp(patch.pan, -1, 1) } : {}),
      ...(patch.muted !== undefined ? { muted: Boolean(patch.muted) } : {}),
      ...(patch.solo !== undefined ? { solo: Boolean(patch.solo) } : {}),
      ...(patch.audioProcessing !== undefined
        ? {
            audioProcessing: {
              ...(bus.audioProcessing ?? defaultAudioProcessing()),
              ...patch.audioProcessing,
            },
          }
        : {}),
    };
  });
  return {
    ...project,
    updatedAt: new Date().toISOString(),
    audioBuses: nextBuses,
  };
}

export function removeAudioBusFromProject(
  project: NarrativeProject,
  busId: string
): NarrativeProject {
  const existing = getProjectAudioBuses(project);
  if (!existing.some((b) => b.id === busId)) return project;
  const nextBuses = existing.filter((b) => b.id !== busId);
  // Clear dangling busId references on tracks so they route cleanly to Master
  const nextTracks = project.tracks.map((t) => {
    if (t.busId !== busId) return t;
    const { busId: _removed, ...rest } = t;
    void _removed;
    return rest;
  });
  return {
    ...project,
    updatedAt: new Date().toISOString(),
    audioBuses: nextBuses,
    tracks: nextTracks,
  };
}

export function assignTrackAudioBus(
  project: NarrativeProject,
  trackId: string,
  busId: string | null
): NarrativeProject {
  const track = project.tracks.find((t) => t.id === trackId);
  if (!track || track.locked) return project;
  const ensured = ensureAudioBusesInProject(project);
  const buses = ensured.audioBuses ?? [];
  if (busId !== null && !buses.some((b) => b.id === busId)) {
    return project;
  }
  const nextTracks = ensured.tracks.map((t) => {
    if (t.id !== trackId) return t;
    if (busId === null) {
      const { busId: _removed, ...rest } = t;
      void _removed;
      return rest;
    }
    return { ...t, busId };
  });
  return {
    ...ensured,
    updatedAt: new Date().toISOString(),
    tracks: nextTracks,
  };
}

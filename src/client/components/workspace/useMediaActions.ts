import { useCallback, useEffect, useRef, useState } from 'react';
import {
  addClipFromAssetToProject,
  addMarkerToProject,
  addTrackToProject,
  applySilenceCutsToProject,
} from '../../../core/editing/commands';
import type {
  MediaAsset,
  NarrativeProject,
  ProxyQuality,
  ProxyResolution,
  TimelineClip,
} from '../../../core/types';
import {
  deleteMediaAsset,
  deleteMediaProxy,
  detectMediaPeaks,
  detectMediaSilences,
  fetchMediaWaveform,
  generateCalibrationMedia,
  generateMediaProxy,
  uploadMediaFile,
} from '../../api';
import type { CenterViewTab } from './EditorHeader';

interface UseMediaActionsOptions {
  project: NarrativeProject;
  projectRef: React.RefObject<NarrativeProject>;
  playheadSec: number;
  proxyResolution: ProxyResolution;
  proxyQuality: ProxyQuality;
  selectedMediaId: string | null;
  setProject: React.Dispatch<React.SetStateAction<NarrativeProject>>;
  setDirty: React.Dispatch<React.SetStateAction<boolean>>;
  setSelectedMediaId: React.Dispatch<React.SetStateAction<string | null>>;
  setSelectedClipId: React.Dispatch<React.SetStateAction<string | null>>;
  setCenterTab: React.Dispatch<React.SetStateAction<CenterViewTab>>;
  setErrorBanner: React.Dispatch<React.SetStateAction<string | null>>;
  setInfoBanner: React.Dispatch<React.SetStateAction<string | null>>;
  commitChange: (nextProject: NarrativeProject, label: string) => void;
}

export function useMediaActions({
  project,
  projectRef,
  playheadSec,
  proxyResolution,
  proxyQuality,
  selectedMediaId,
  setProject,
  setDirty,
  setSelectedMediaId,
  setSelectedClipId,
  setCenterTab,
  setErrorBanner,
  setInfoBanner,
  commitChange,
}: UseMediaActionsOptions) {
  const [uploading, setUploading] = useState(false);
  const [proxyBusyIds, setProxyBusyIds] = useState<string[]>([]);
  const [analyzingAudio, setAnalyzingAudio] = useState(false);
  const [waveformsByMediaId, setWaveformsByMediaId] = useState<Record<string, number[]>>({});
  const requestedWaveformsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    let cancelled = false;
    const audioAssets = project.media.filter((m) => m.hasAudio);
    for (const asset of audioAssets) {
      if (requestedWaveformsRef.current.has(asset.id)) continue;
      requestedWaveformsRef.current.add(asset.id);
      void fetchMediaWaveform(project.id, asset.id)
        .then((peaks) => {
          if (!cancelled && peaks.length > 0) {
            setWaveformsByMediaId((prev) => ({ ...prev, [asset.id]: peaks }));
          }
        })
        .catch(() => {
          requestedWaveformsRef.current.delete(asset.id);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [project.id, project.media]);

  const handleUploadFiles = async (files: FileList | File[]) => {
    setUploading(true);
    setErrorBanner(null);
    try {
      let current = projectRef.current;
      for (const file of Array.from(files)) {
        const res = await uploadMediaFile(current.id, file);
        current = { ...current, media: res.project.media };
      }
      setProject(current);
      setDirty(true);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Error importando archivo');
    } finally {
      setUploading(false);
    }
  };

  const handleGenerateCalibration = async () => {
    setUploading(true);
    setErrorBanner(null);
    try {
      const res = await generateCalibrationMedia(projectRef.current.id);
      setProject((prev) => ({ ...prev, media: res.project.media }));
      setSelectedMediaId(res.asset.id);
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : 'No se pudo generar el clip de prueba'
      );
    } finally {
      setUploading(false);
    }
  };

  const handleDeleteMedia = async (asset: MediaAsset) => {
    setErrorBanner(null);
    try {
      const res = await deleteMediaAsset(projectRef.current.id, asset.id);
      setProject((prev) => {
        let nextScene3d = prev.scene3d;
        if (nextScene3d?.sourceImageMediaId === asset.id) {
          nextScene3d = {
            ...nextScene3d,
            activeModelSource:
              nextScene3d.activeModelSource === 'image_relief'
                ? 'procedural_vehicle'
                : nextScene3d.activeModelSource,
            modelName:
              nextScene3d.activeModelSource === 'image_relief'
                ? 'Prototipo Vehículo GT'
                : nextScene3d.modelName,
            sourceImageMediaId: undefined,
          };
        }
        return { ...prev, media: res.project.media, scene3d: nextScene3d };
      });
      if (selectedMediaId === asset.id) setSelectedMediaId(null);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'No se pudo eliminar el archivo');
    }
  };

  const handleGenerateProxy = async (asset: MediaAsset) => {
    setErrorBanner(null);
    setInfoBanner(null);
    setProxyBusyIds((prev) => (prev.includes(asset.id) ? prev : [...prev, asset.id]));
    try {
      const res = await generateMediaProxy(
        projectRef.current.id,
        asset.id,
        proxyResolution,
        proxyQuality
      );
      setProject((prev) => ({ ...prev, media: res.project.media }));
      setInfoBanner(
        `Proxy ${proxyResolution} generado para "${asset.name}". El archivo original permanece intacto.`
      );
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'No se pudo generar el proxy');
    } finally {
      setProxyBusyIds((prev) => prev.filter((id) => id !== asset.id));
    }
  };

  const handleDeleteProxy = async (asset: MediaAsset) => {
    setErrorBanner(null);
    setProxyBusyIds((prev) => (prev.includes(asset.id) ? prev : [...prev, asset.id]));
    try {
      const res = await deleteMediaProxy(projectRef.current.id, asset.id);
      setProject((prev) => ({ ...prev, media: res.project.media }));
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'No se pudo eliminar el proxy');
    } finally {
      setProxyBusyIds((prev) => prev.filter((id) => id !== asset.id));
    }
  };

  const handleProxyLoadFallback = useCallback(
    (mediaId: string) => {
      setProject((prev) => ({
        ...prev,
        media: prev.media.map((m) =>
          m.id === mediaId ? { ...m, proxyStatus: 'invalid' as const } : m
        ),
      }));
      setInfoBanner(
        'Un archivo proxy no pudo reproducirse o falta en disco; el visor cambió automáticamente al original.'
      );
    },
    [setProject, setInfoBanner]
  );

  const handleAutoCutSilences = async (clip: TimelineClip) => {
    if (!clip.mediaId) return;
    setAnalyzingAudio(true);
    setErrorBanner(null);
    setInfoBanner(null);
    try {
      const silences = await detectMediaSilences(projectRef.current.id, clip.mediaId);
      if (silences.length === 0) {
        setInfoBanner('FFmpeg no detectó silencios prolongados (< -35 dB) en este clip.');
        return;
      }
      const { project: next, keptCount } = applySilenceCutsToProject(
        projectRef.current,
        clip.id,
        silences,
        true
      );
      commitChange(next, 'Cortar silencios automáticamente');
      setInfoBanner(
        `Se detectaron ${silences.length} silencios y el clip se dividió de forma no destructiva en ${keptCount} segmentos.`
      );
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Error analizando silencios');
    } finally {
      setAnalyzingAudio(false);
    }
  };

  const handleDetectBeatMarkers = async (clip: TimelineClip) => {
    if (!clip.mediaId) return;
    setAnalyzingAudio(true);
    setErrorBanner(null);
    setInfoBanner(null);
    try {
      const peaks = await detectMediaPeaks(projectRef.current.id, clip.mediaId);
      if (peaks.length === 0) {
        setInfoBanner('No se encontraron transientes de audio destacados en este archivo.');
        return;
      }
      let next = projectRef.current;
      let added = 0;
      for (const p of peaks) {
        if (p >= clip.sourceInSec && p <= clip.sourceOutSec) {
          const timelinePos =
            clip.startSec + (p - clip.sourceInSec) / Math.max(0.1, clip.speed);
          next = addMarkerToProject(next, timelinePos, `SFX ${++added}`, '#10B981').project;
        }
      }
      commitChange(next, 'Añadir marcadores de ritmo');
      setInfoBanner(`Se añadieron ${added} marcadores sincronizados con picos de audio.`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Error detectando picos de audio');
    } finally {
      setAnalyzingAudio(false);
    }
  };

  const handleCapture3DToTimeline = async (pngBlob: Blob, filename: string) => {
    const file = new File([pngBlob], filename, { type: 'image/png' });
    const res = await uploadMediaFile(projectRef.current.id, file);
    let nextProject: NarrativeProject = {
      ...projectRef.current,
      media: res.project.media,
    };
    let vTrack = nextProject.tracks.find((t) => t.type === 'video' && !t.locked);
    if (!vTrack) {
      const created = addTrackToProject(nextProject, 'video');
      nextProject = created.project;
      vTrack = created.track;
    }
    const added = addClipFromAssetToProject(nextProject, vTrack.id, res.asset, playheadSec);
    commitChange(added.project, 'Insertar captura 3D');
    setSelectedClipId(added.clip.id);
    setCenterTab('monitor');
  };

  return {
    uploading,
    proxyBusyIds,
    analyzingAudio,
    waveformsByMediaId,
    handleUploadFiles,
    handleGenerateCalibration,
    handleDeleteMedia,
    handleGenerateProxy,
    handleDeleteProxy,
    handleProxyLoadFallback,
    handleAutoCutSilences,
    handleDetectBeatMarkers,
    handleCapture3DToTimeline,
  };
}

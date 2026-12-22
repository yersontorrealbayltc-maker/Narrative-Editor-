import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { orchestrateProjectExecution } from '../../core/architecture/contracts';
import { createDefaultNodeGraph } from '../../core/compositor/nodeGraph';
import type { SurfaceCacheStats } from '../../core/compositor/surfaceCache';
import {
  addAdjustmentClipToProject,
  addAudioBusToProject,
  addClipFromAssetToProject,
  addEffectToClip,
  addMarkerToProject,
  addShapeClipToProject,
  addTextClipToProject,
  addTrackToProject,
  applyAdjustmentLayerToClips,
  applyCrossfadeToPreviousClip,
  applyEffectRecipeToClip,
  applySavedAdjustmentPresetToClip,
  assignTrackAudioBus,
  computeHardwareLoadWarning,
  convertAdjustmentClipToNodeGraph,
  convertClipEffectsToNodeGraph,
  createId,
  defaultAdjustmentLayerConfig,
  defaultScene3DState,
  deleteAdjustmentPresetFromProject,
  deleteClipFromProject,
  deleteMotionTrackFromProject,
  duplicateClipInProject,
  duplicateTrackInProject,
  getProjectTotalDuration,
  HistoryManager,
  moveClipInProject,
  moveTrackByStep,
  removeAdjustmentMaskKeyframeInProject,
  removeAudioBusFromProject,
  removeClipEffect,
  removeClipKeyframe,
  removeClipMaskKeyframeInProject,
  removeMarkerFromProject,
  removeTrackFromProject,
  reorderClipEffect,
  reorderTrackInProject,
  repairMotionTrackSegmentInProject,
  saveAdjustmentPresetInProject,
  setAdjustmentGroupEnabledInProject,
  setAdjustmentLayerGroupInProject,
  setClipSpeedInProject,
  setProjectWorkMode,
  splitClipInProject,
  toggleTrackGroupCollapsed,
  trimClipInProject,
  updateAudioBusInProject,
  updateClipEffect,
  updateClipInProject,
  updateProjectSettings,
  updateShapeLayerInProject,
  updateTrackInProject,
  upsertAdjustmentMaskKeyframeInProject,
  upsertBezierKeyframeInProject,
  upsertClipKeyframe,
  upsertClipMaskKeyframeInProject,
  upsertMotionTrackAnchorInProject,
  upsertMotionTrackInProject,
} from '../../core/editing/commands';
import { getVideoEffectRecipe } from '../../core/operators';
import type {
  AdjustmentLayerConfig,
  AudioBusConfig,
  ColorCorrection,
  EffectInstance,
  Keyframe,
  MediaAsset,
  MotionTrack,
  NarrativeProject,
  NodeGraph,
  PreviewQuality,
  ProxyQuality,
  ProxyResolution,
  Scene3DState,
  ShapeItemKind,
  TimelineClip,
  TimelineTrack,
  TrackType,
  VideoTransitionType,
  WorkMode,
} from '../../core/types';
import type { FrameColorAnalysisReport } from '../../core/color/frameAnalysis';
import { saveAutosave, saveProject } from '../api';
import type { NodeExecutionReport } from '../compositor/canvasCompositor';
import { AudioMixerPanel } from './AudioMixerPanel';
import { ColorGradingStudioPanel } from './ColorGradingStudioPanel';
import { ExportModal } from './ExportModal';
import { InspectorPanel } from './InspectorPanel';
import { MediaLibraryPanel } from './MediaLibraryPanel';
import { MotionGraphicsStudioPanel } from './MotionGraphicsStudioPanel';
import { NodeCompositorPanel } from './NodeCompositorPanel';
import { PreviewMonitor } from './PreviewMonitor';
import type { LiveMasterAudioMetrics } from './preview/webAudioPlayer';
import { ProjectVersionsModal } from './ProjectVersionsModal';
import { Scene3DPanel } from './Scene3DPanel';
import { TimelinePanel } from './TimelinePanel';
import { TrackingStudioPanel } from './TrackingStudioPanel';
import { EditorHeader, type CenterViewTab } from './workspace/EditorHeader';
import { useEditorShortcuts } from './workspace/useEditorShortcuts';
import { useMediaActions } from './workspace/useMediaActions';

interface EditorWorkspaceProps {
  initialProject: NarrativeProject;
  onBackToLibrary: () => void;
}

interface CopiedAdjustmentConfig {
  colorCorrection?: ColorCorrection;
  adjustment?: AdjustmentLayerConfig;
  effects?: EffectInstance[];
  opacity: number;
}

export const EditorWorkspace: React.FC<EditorWorkspaceProps> = ({
  initialProject,
  onBackToLibrary,
}) => {
  const [project, setProject] = useState<NarrativeProject>(() => ({
    ...initialProject,
    workMode: initialProject.workMode ?? 'creator',
    scene3d: initialProject.scene3d ?? defaultScene3DState(),
    nodeGraph: initialProject.nodeGraph ?? createDefaultNodeGraph(),
  }));
  const [centerTab, setCenterTab] = useState<CenterViewTab>('monitor');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [lastSavedMsg, setLastSavedMsg] = useState<string>('Guardado');
  const [playheadSec, setPlayheadSec] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [previewQuality, setPreviewQuality] = useState<PreviewQuality>(
    initialProject.settings.previewQuality ?? 'half'
  );
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null);
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(
    initialProject.tracks[0]?.id ?? null
  );
  const [selectedMediaId, setSelectedMediaId] = useState<string | null>(null);
  const [editingAdjustmentClipId, setEditingAdjustmentClipId] = useState<string | null>(null);
  const [copiedAdjustment, setCopiedAdjustment] = useState<CopiedAdjustmentConfig | null>(null);
  const [nodeReports, setNodeReports] = useState<Record<string, NodeExecutionReport>>({});
  const [nodeRuntimeError, setNodeRuntimeError] = useState<string | null>(null);
  const [nodeCacheStats, setNodeCacheStats] = useState<SurfaceCacheStats | null>(null);
  const [showExportModal, setShowExportModal] = useState(false);
  const [showVersionsModal, setShowVersionsModal] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [infoBanner, setInfoBanner] = useState<string | null>(null);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [liveAudioMetrics, setLiveAudioMetrics] = useState<LiveMasterAudioMetrics>({
    rmsDb: -60,
    leftRmsDb: -60,
    rightRmsDb: -60,
    momentaryLufs: -70,
    truePeakDbtp: -96,
    phaseCorrelation: 1,
    spectrumBands: new Array(32).fill(0),
  });
  const [liveColorStats, setLiveColorStats] = useState<FrameColorAnalysisReport | null>(null);

  const historyRef = useRef(new HistoryManager(80));
  const projectRef = useRef(project);
  projectRef.current = project;

  const workMode: WorkMode = project.workMode ?? 'creator';
  const proxyResolution: ProxyResolution = project.settings.proxyResolution ?? '540p';
  const proxyQuality: ProxyQuality = project.settings.proxyQuality ?? 'fast';
  const useProxiesInPreview = project.settings.useProxiesInPreview ?? true;

  const totalDurationSec = useMemo(() => getProjectTotalDuration(project), [project]);
  const hardwareLoadWarning = useMemo(() => computeHardwareLoadWarning(project), [project]);
  const orchestratorPlan = useMemo(() => orchestrateProjectExecution(project), [project]);

  const commitChange = useCallback((nextProject: NarrativeProject, label: string) => {
    historyRef.current.record(projectRef.current, label);
    setProject(nextProject);
    setDirty(true);
    setHistoryVersion((v) => v + 1);
  }, []);

  const mediaActions = useMediaActions({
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
  });

  const handleSave = useCallback(async () => {
    setSaving(true);
    setErrorBanner(null);
    try {
      const saved = await saveProject(projectRef.current);
      setProject(saved);
      setDirty(false);
      setLastSavedMsg(`Guardado ${new Date().toLocaleTimeString()}`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'Error al guardar el proyecto');
    } finally {
      setSaving(false);
    }
  }, []);

  useEffect(() => {
    const interval = window.setInterval(async () => {
      if (!dirty) return;
      try {
        await saveAutosave(projectRef.current);
        setLastSavedMsg(`Autoguardado ${new Date().toLocaleTimeString()}`);
      } catch {
        // Ignore silent background recovery errors
      }
    }, 20000);
    return () => window.clearInterval(interval);
  }, [dirty]);

  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    let lastTs = performance.now();

    const tick = (now: number) => {
      const dt = (now - lastTs) / 1000;
      lastTs = now;
      setPlayheadSec((prev) => {
        const next = prev + dt;
        const limit = Math.max(totalDurationSec, 0.1);
        if (next >= limit) {
          setIsPlaying(false);
          return limit;
        }
        return next;
      });
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isPlaying, totalDurationSec]);

  const handleUndo = useCallback(() => {
    const prev = historyRef.current.undo(projectRef.current);
    if (!prev) return;
    setProject(prev);
    setDirty(true);
    setHistoryVersion((v) => v + 1);
  }, []);

  const handleRedo = useCallback(() => {
    const next = historyRef.current.redo(projectRef.current);
    if (!next) return;
    setProject(next);
    setDirty(true);
    setHistoryVersion((v) => v + 1);
  }, []);

  // Reconcile orphaned selections after undo/redo, track deletion, or media removal
  useEffect(() => {
    if (selectedClipId && !project.clips.some((c) => c.id === selectedClipId)) {
      setSelectedClipId(null);
    }
    if (selectedTrackId && !project.tracks.some((t) => t.id === selectedTrackId)) {
      setSelectedTrackId(null);
    }
    if (selectedMediaId && !project.media.some((m) => m.id === selectedMediaId)) {
      setSelectedMediaId(null);
    }
    if (
      editingAdjustmentClipId &&
      !project.clips.some((c) => c.id === editingAdjustmentClipId)
    ) {
      setEditingAdjustmentClipId(null);
    }
  }, [
    project.clips,
    project.tracks,
    project.media,
    selectedClipId,
    selectedTrackId,
    selectedMediaId,
    editingAdjustmentClipId,
  ]);

  const handleSplitAtPlayhead = useCallback(() => {
    if (!selectedClipId) return;
    const { project: next, rightClipId } = splitClipInProject(
      projectRef.current,
      selectedClipId,
      playheadSec
    );
    if (!rightClipId) {
      setErrorBanner('Coloca el cabezal dentro del clip seleccionado para dividirlo.');
      return;
    }
    commitChange(next, 'Dividir clip');
    setSelectedClipId(rightClipId);
  }, [selectedClipId, playheadSec, commitChange]);

  const handleDuplicateSelected = useCallback(() => {
    if (!selectedClipId) return;
    const { project: next, duplicateId } = duplicateClipInProject(
      projectRef.current,
      selectedClipId
    );
    if (!duplicateId) return;
    commitChange(next, 'Duplicar clip');
    setSelectedClipId(duplicateId);
  }, [selectedClipId, commitChange]);

  const handleDeleteSelected = useCallback(() => {
    if (!selectedClipId) return;
    const next = deleteClipFromProject(projectRef.current, selectedClipId);
    commitChange(next, 'Eliminar clip');
    setSelectedClipId(null);
  }, [selectedClipId, commitChange]);

  const handleStepFrame = useCallback(
    (dir: -1 | 1) => {
      setIsPlaying(false);
      const step = 1 / Math.max(1, project.settings.fps);
      setPlayheadSec((prev) => Math.max(0, prev + dir * step));
    },
    [project.settings.fps]
  );

  const handleAddMarkerAtPlayhead = useCallback(() => {
    const { project: next } = addMarkerToProject(
      projectRef.current,
      playheadSec,
      `M${projectRef.current.markers.length + 1}`
    );
    commitChange(next, 'Añadir marcador');
  }, [playheadSec, commitChange]);

  const handleTogglePlay = useCallback(() => {
    setIsPlaying((p) => !p);
  }, []);

  useEditorShortcuts({
    onSave: handleSave,
    onUndo: handleUndo,
    onRedo: handleRedo,
    onDuplicateSelected: handleDuplicateSelected,
    onTogglePlay: handleTogglePlay,
    onSplitAtPlayhead: handleSplitAtPlayhead,
    onDeleteSelected: handleDeleteSelected,
    onStepFrame: handleStepFrame,
    onAddMarkerAtPlayhead: handleAddMarkerAtPlayhead,
  });

  const handleAddAssetToTimeline = (asset: MediaAsset, targetTrackId?: string, startSec?: number) => {
    setErrorBanner(null);
    let current = projectRef.current;
    const expectedType: TrackType = asset.kind === 'audio' ? 'audio' : 'video';

    let track = targetTrackId
      ? current.tracks.find((t) => t.id === targetTrackId)
      : current.tracks.find((t) => t.type === expectedType && !t.locked);

    if (!track) {
      try {
        const created = addTrackToProject(current, expectedType);
        current = created.project;
        track = created.track;
      } catch (err) {
        setErrorBanner(err instanceof Error ? err.message : 'No se pudo añadir la pista');
        return;
      }
    }

    try {
      const { project: next, clip } = addClipFromAssetToProject(
        current,
        track.id,
        asset,
        startSec
      );
      commitChange(next, `Añadir ${asset.name}`);
      setSelectedClipId(clip.id);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'No se pudo añadir el clip');
    }
  };

  const handleAddTextToTimeline = () => {
    setErrorBanner(null);
    let current = projectRef.current;
    let textTrack = current.tracks.find((t) => t.type === 'text' && !t.locked);
    if (!textTrack) {
      const created = addTrackToProject(current, 'text');
      current = created.project;
      textTrack = created.track;
    }

    const { project: next, clip } = addTextClipToProject(
      current,
      textTrack.id,
      playheadSec,
      4,
      'Título de escena'
    );
    commitChange(next, 'Añadir texto');
    setSelectedClipId(clip.id);
  };

  const handleAddAdjustmentClip = () => {
    setErrorBanner(null);
    let current = projectRef.current;
    let adjTrack = [...current.tracks]
      .sort((a, b) => b.order - a.order)
      .find((t) => t.type === 'adjustment' && !t.locked);

    if (!adjTrack) {
      const created = addTrackToProject(current, 'adjustment');
      current = created.project;
      adjTrack = created.track;
    }

    try {
      const { project: next, clip } = addAdjustmentClipToProject(
        current,
        adjTrack.id,
        playheadSec,
        5,
        'Capa de ajuste'
      );
      commitChange(next, 'Añadir capa de ajuste');
      setSelectedClipId(clip.id);
      setSelectedTrackId(null);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'No se pudo añadir capa de ajuste');
    }
  };

  const handleAddShapeClip = (kind: ShapeItemKind = 'rect') => {
    setErrorBanner(null);
    const { project: next, clip } = addShapeClipToProject(projectRef.current, {
      startSec: playheadSec,
      durationSec: 4,
      initialKind: kind,
    });
    commitChange(next, `Añadir capa vectorial (${kind})`);
    setSelectedClipId(clip.id);
    setSelectedTrackId(null);
  };

  const handleAddTrack = (type: TrackType) => {
    setErrorBanner(null);
    try {
      const { project: next, track } = addTrackToProject(projectRef.current, type);
      commitChange(next, `Añadir pista ${track.name}`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'No se pudo añadir la pista');
    }
  };

  const handleDuplicateTrack = (trackId: string) => {
    setErrorBanner(null);
    try {
      const { project: next, track } = duplicateTrackInProject(projectRef.current, trackId);
      commitChange(next, `Duplicar pista ${track.name}`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'No se pudo duplicar la pista');
    }
  };

  const handleCopyAdjustmentConfig = (clip: TimelineClip) => {
    setCopiedAdjustment({
      colorCorrection: clip.colorCorrection ? structuredClone(clip.colorCorrection) : undefined,
      adjustment: clip.adjustment ? structuredClone(clip.adjustment) : undefined,
      effects: clip.effects.map((eff) => ({ ...eff, params: { ...eff.params } })),
      opacity: clip.transform.opacity,
    });
    setInfoBanner(`Configuración completa copiada desde "${clip.name}".`);
  };

  const handlePasteAdjustmentConfig = (clipId: string) => {
    if (!copiedAdjustment) return;
    const target = projectRef.current.clips.find((c) => c.id === clipId);
    if (!target) return;
    const next = updateClipInProject(projectRef.current, clipId, {
      colorCorrection: copiedAdjustment.colorCorrection
        ? structuredClone(copiedAdjustment.colorCorrection)
        : target.colorCorrection,
      adjustment: copiedAdjustment.adjustment
        ? structuredClone(copiedAdjustment.adjustment)
        : target.adjustment,
      effects: copiedAdjustment.effects
        ? copiedAdjustment.effects.map((eff) => ({
            ...eff,
            id: createId('eff'),
            params: { ...eff.params },
          }))
        : target.effects,
      transform: {
        ...target.transform,
        opacity: copiedAdjustment.opacity,
      },
    });
    commitChange(next, 'Pegar configuración de capa de ajuste');
  };

  const handleSaveAdjustmentPreset = (clipId: string, name: string) => {
    try {
      const { project: next, preset } = saveAdjustmentPresetInProject(
        projectRef.current,
        clipId,
        name
      );
      commitChange(next, `Guardar preset "${preset.name}"`);
      setInfoBanner(`Preset "${preset.name}" guardado en el proyecto.`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'No se pudo guardar el preset');
    }
  };

  const handleApplySavedAdjustmentPreset = (clipId: string, presetId: string) => {
    try {
      const next = applySavedAdjustmentPresetToClip(projectRef.current, clipId, presetId);
      commitChange(next, 'Aplicar preset guardado de capa de ajuste');
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : 'No se pudo aplicar el preset');
    }
  };

  const handleDeleteAdjustmentPreset = (presetId: string) => {
    const next = deleteAdjustmentPresetFromProject(projectRef.current, presetId);
    commitChange(next, 'Eliminar preset de capa de ajuste');
  };

  const handleSetAdjustmentGroup = (clipId: string, groupName: string) => {
    const { project: next } = setAdjustmentLayerGroupInProject(
      projectRef.current,
      [clipId],
      groupName
    );
    commitChange(
      next,
      groupName.trim() ? `Agrupar capa en "${groupName.trim()}"` : 'Quitar capa del grupo'
    );
  };

  const handleToggleAdjustmentGroupEnabled = (groupId: string, enabled: boolean) => {
    const next = setAdjustmentGroupEnabledInProject(projectRef.current, groupId, enabled);
    commitChange(next, enabled ? 'Activar grupo de capas de ajuste' : 'Desactivar grupo de capas de ajuste');
  };

  const handleUpsertMaskKeyframe = (clipId: string, timeSec: number) => {
    const next = upsertAdjustmentMaskKeyframeInProject(projectRef.current, clipId, timeSec);
    commitChange(next, `Keyframe de máscara en ${timeSec.toFixed(2)}s`);
  };

  const handleRemoveMaskKeyframe = (clipId: string, keyframeId: string) => {
    const next = removeAdjustmentMaskKeyframeInProject(projectRef.current, clipId, keyframeId);
    commitChange(next, 'Eliminar keyframe de máscara');
  };

  const handleApplyAdjustmentToClips = (
    clipIds: string[],
    options?: { presetId?: string; savedPresetId?: string }
  ) => {
    try {
      const { project: next, clip } = applyAdjustmentLayerToClips(
        projectRef.current,
        clipIds,
        options
      );
      commitChange(next, `Aplicar capa de ajuste a ${clipIds.length} clips`);
      setSelectedClipId(clip.id);
      setSelectedTrackId(null);
      setInfoBanner(
        `Capa "${clip.name}" aplicada sobre ${clipIds.length} clip(s) sin modificar los originales.`
      );
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : 'No se pudo aplicar la capa de ajuste a los clips'
      );
    }
  };

  const handleOpenAdjustmentInNodes = (clip: TimelineClip) => {
    const existingAdj = clip.adjustment ?? defaultAdjustmentLayerConfig();
    const graph = existingAdj.nodeGraph ?? convertAdjustmentClipToNodeGraph(clip);
    const enabledGraph = { ...graph, enabled: true };
    const next = updateClipInProject(projectRef.current, clip.id, {
      adjustment: {
        ...existingAdj,
        nodeGraph: enabledGraph,
      },
    });
    commitChange(next, 'Convertir capa de ajuste a nodos DAG');
    setEditingAdjustmentClipId(clip.id);
    if (workMode !== 'pro') {
      setProject((prev) => ({ ...prev, workMode: 'pro' }));
      setInfoBanner(
        'Se activó el modo Profesional para editar el grafo nodal interno de esta capa de ajuste.'
      );
    }
    setCenterTab('nodes');
  };

  const handleAddClipEffect = (clipId: string, effectType: string) => {
    const { project: next, effect } = addEffectToClip(projectRef.current, clipId, effectType);
    if (!effect) {
      setErrorBanner(`El operador "${effectType}" no puede añadirse como efecto de clip.`);
      return;
    }
    commitChange(next, `Añadir efecto ${effectType}`);
  };

  const handleUpdateClipEffect = (
    clipId: string,
    effectId: string,
    patch: Partial<Pick<EffectInstance, 'enabled' | 'params'>>
  ) => {
    const next = updateClipEffect(projectRef.current, clipId, effectId, patch);
    commitChange(next, 'Ajustar efecto de clip');
  };

  const handleRemoveClipEffect = (clipId: string, effectId: string) => {
    const next = removeClipEffect(projectRef.current, clipId, effectId);
    commitChange(next, 'Eliminar efecto de clip');
  };

  const handleReorderClipEffect = (clipId: string, effectId: string, direction: -1 | 1) => {
    const next = reorderClipEffect(projectRef.current, clipId, effectId, direction);
    if (next !== projectRef.current) {
      commitChange(next, 'Reordenar efecto de clip');
    }
  };

  const handleApplyEffectRecipe = (clipId: string, recipeId: string) => {
    const recipe = getVideoEffectRecipe(recipeId);
    const { project: next, addedEffects } = applyEffectRecipeToClip(
      projectRef.current,
      clipId,
      recipeId,
      'append'
    );
    if (addedEffects.length === 0) {
      setErrorBanner(`No se pudo aplicar la receta de efectos "${recipeId}".`);
      return;
    }
    commitChange(next, `Aplicar receta "${recipe?.name ?? recipeId}"`);
  };

  const handleOpenClipEffectsInNodes = (clip: TimelineClip) => {
    if (clip.kind === 'adjustment') {
      handleOpenAdjustmentInNodes(clip);
      return;
    }
    const expandedGraph = convertClipEffectsToNodeGraph(clip);
    const disabledEffects = clip.effects.map((e) => ({ ...e, enabled: false }));
    const withDisabled = updateClipInProject(projectRef.current, clip.id, {
      effects: disabledEffects,
    });
    const next: NarrativeProject = {
      ...withDisabled,
      workMode: 'pro',
      nodeGraph: expandedGraph,
    };
    commitChange(next, `Abrir efectos de "${clip.name}" como nodos`);
    setEditingAdjustmentClipId(null);
    setInfoBanner(
      `Efectos de "${clip.name}" desplegados como nodos DAG en el Compositor Nodal (los efectos plegados del clip se desactivaron para evitar doble aplicación).`
    );
    setCenterTab('nodes');
  };

  const handleApplyCrossfadeToPrevious = (
    clipId: string,
    transitionType: VideoTransitionType,
    durationSec: number
  ) => {
    setErrorBanner(null);
    const { project: next, appliedDurationSec } = applyCrossfadeToPreviousClip(
      projectRef.current,
      clipId,
      transitionType,
      durationSec
    );
    if (appliedDurationSec <= 0) {
      setErrorBanner('No hay un clip anterior desbloqueado en esta pista para aplicar crossfade.');
      return;
    }
    commitChange(next, `Crossfade (${appliedDurationSec.toFixed(2)}s)`);
    setInfoBanner(`Crossfade de ${appliedDurationSec.toFixed(2)}s aplicado con el clip anterior.`);
  };

  const handleUpsertKeyframe = (
    clipId: string,
    property: Keyframe['property'],
    timeSec: number,
    value: number,
    easing: Keyframe['easing']
  ) => {
    const next = upsertClipKeyframe(
      projectRef.current,
      clipId,
      property,
      timeSec,
      value,
      easing
    );
    commitChange(next, `Keyframe ${property} (${timeSec.toFixed(2)}s)`);
  };

  const handleRemoveKeyframe = (clipId: string, keyframeId: string) => {
    const next = removeClipKeyframe(projectRef.current, clipId, keyframeId);
    commitChange(next, 'Eliminar keyframe');
  };

  const handleAddAudioBus = (name?: string) => {
    const nextIdx = (projectRef.current.audioBuses?.length ?? 0) + 1;
    const { project: next, bus } = addAudioBusToProject(
      projectRef.current,
      name?.trim() || `Bus ${nextIdx}`
    );
    commitChange(next, `Crear bus de audio "${bus.name}"`);
  };

  const handleUpdateAudioBus = (
    busId: string,
    patch: Partial<AudioBusConfig>,
    label: string
  ) => {
    const next = updateAudioBusInProject(projectRef.current, busId, patch);
    commitChange(next, label);
  };

  const handleRemoveAudioBus = (busId: string) => {
    const next = removeAudioBusFromProject(projectRef.current, busId);
    commitChange(next, 'Eliminar bus de audio');
  };

  const handleAssignTrackAudioBus = (trackId: string, busId: string | undefined) => {
    const next = assignTrackAudioBus(projectRef.current, trackId, busId ?? null);
    commitChange(next, busId ? 'Asignar pista a bus de audio' : 'Enviar pista a Bus Maestro');
  };

  const handleWorkModeChange = (mode: WorkMode) => {
    setErrorBanner(null);
    if (mode === 'simple') {
      setCenterTab('monitor');
      setEditingAdjustmentClipId(null);
    }
    if (mode === 'creator' && centerTab === 'nodes') {
      setCenterTab('monitor');
      setEditingAdjustmentClipId(null);
    }
    const transition = setProjectWorkMode(projectRef.current, mode);
    commitChange(transition.project, `Cambiar modo a ${mode}`);
    if (transition.warning) {
      setInfoBanner(transition.warning);
    } else {
      setInfoBanner(null);
    }
  };

  const handleOpenExport = async () => {
    if (project.clips.length === 0) {
      setErrorBanner('Añade al menos un clip a la línea de tiempo antes de exportar.');
      return;
    }
    if (dirty) {
      await handleSave();
    }
    setShowExportModal(true);
  };

  const handleNodeReportsChange = useCallback(
    (
      reports: Record<string, NodeExecutionReport>,
      err: string | null,
      cacheStats?: SurfaceCacheStats
    ) => {
      setNodeReports(reports);
      setNodeRuntimeError(err);
      if (cacheStats) {
        setNodeCacheStats(cacheStats);
      }
    },
    []
  );

  const selectedClip = useMemo(
    () => project.clips.find((c) => c.id === selectedClipId) ?? null,
    [project.clips, selectedClipId]
  );

  const selectedClipTrack = useMemo(
    () =>
      selectedClip
        ? project.tracks.find((t) => t.id === selectedClip.trackId) ?? null
        : null,
    [project.tracks, selectedClip]
  );

  const selectedTrack = useMemo(
    () => project.tracks.find((t) => t.id === selectedTrackId) ?? null,
    [project.tracks, selectedTrackId]
  );

  const selectedMedia = useMemo(
    () => project.media.find((m) => m.id === selectedMediaId) ?? null,
    [project.media, selectedMediaId]
  );

  const imageAssets = useMemo(
    () => project.media.filter((m) => m.kind === 'image'),
    [project.media]
  );

  const editingAdjustmentClip = useMemo(
    () =>
      editingAdjustmentClipId
        ? project.clips.find((c) => c.id === editingAdjustmentClipId) ?? null
        : null,
    [project.clips, editingAdjustmentClipId]
  );

  const colorableClips = useMemo(
    () =>
      project.clips.filter(
        (c) => c.kind === 'video' || c.kind === 'image' || c.kind === 'adjustment'
      ),
    [project.clips]
  );

  void historyVersion;
  const canUndo = historyRef.current.canUndo();
  const canRedo = historyRef.current.canRedo();
  const undoLabel = historyRef.current.getUndoLabel();
  const redoLabel = historyRef.current.getRedoLabel();

  return (
    <div className="h-screen w-screen overflow-hidden bg-[#0B0D12] text-slate-100 flex flex-col">
      <EditorHeader
        projectName={project.name}
        formatVersion={project.formatVersion}
        dirty={dirty}
        saving={saving}
        lastSavedMsg={lastSavedMsg}
        workMode={workMode}
        centerTab={centerTab}
        errorBanner={errorBanner}
        infoBanner={infoBanner}
        onBackToLibrary={onBackToLibrary}
        onChangeWorkMode={handleWorkModeChange}
        onChangeCenterTab={setCenterTab}
        onOpenVersions={() => setShowVersionsModal(true)}
        onSave={() => void handleSave()}
        onOpenExport={() => void handleOpenExport()}
        onDismissError={() => setErrorBanner(null)}
        onDismissInfo={() => setInfoBanner(null)}
      />

      <div className="flex-1 min-h-0 flex">
        <MediaLibraryPanel
          projectId={project.id}
          media={project.media}
          selectedMediaId={selectedMediaId}
          uploading={mediaActions.uploading}
          proxyBusyIds={mediaActions.proxyBusyIds}
          proxyResolution={proxyResolution}
          proxyQuality={proxyQuality}
          onChangeProxySettings={(res, qual) => {
            const next = updateProjectSettings(projectRef.current, {
              proxyResolution: res,
              proxyQuality: qual,
            });
            setProject(next);
            setDirty(true);
          }}
          onUploadFiles={mediaActions.handleUploadFiles}
          onGenerateCalibrationClip={mediaActions.handleGenerateCalibration}
          onAddAssetToTimeline={(asset) => handleAddAssetToTimeline(asset)}
          onAddTextToTimeline={handleAddTextToTimeline}
          onSelectMedia={(asset) => {
            setSelectedMediaId(asset.id);
            setSelectedClipId(null);
            setSelectedTrackId(null);
          }}
          onDeleteMedia={mediaActions.handleDeleteMedia}
          onGenerateProxy={mediaActions.handleGenerateProxy}
          onDeleteProxy={mediaActions.handleDeleteProxy}
        />

        {centerTab === 'scene3d' && workMode !== 'simple' ? (
          <Scene3DPanel
            projectId={project.id}
            sceneState={project.scene3d ?? defaultScene3DState()}
            imageAssets={imageAssets}
            onChangeSceneState={(patch: Partial<Scene3DState>) => {
              setProject((prev) => ({
                ...prev,
                scene3d: { ...(prev.scene3d ?? defaultScene3DState()), ...patch },
              }));
              setDirty(true);
            }}
            onCaptureFrameToTimeline={mediaActions.handleCapture3DToTimeline}
          />
        ) : centerTab === 'nodes' && workMode === 'pro' ? (
          <NodeCompositorPanel
            graph={
              editingAdjustmentClip
                ? editingAdjustmentClip.adjustment?.nodeGraph ??
                  convertAdjustmentClipToNodeGraph(editingAdjustmentClip)
                : project.nodeGraph ?? createDefaultNodeGraph()
            }
            mediaAssets={project.media}
            currentTimeSec={
              editingAdjustmentClip
                ? Math.max(0, playheadSec - editingAdjustmentClip.startSec)
                : playheadSec
            }
            nodeReports={editingAdjustmentClip ? {} : nodeReports}
            cacheStats={editingAdjustmentClip ? null : nodeCacheStats}
            orchestratorPlan={orchestratorPlan}
            runtimeError={editingAdjustmentClip ? null : nodeRuntimeError}
            editingTargetLabel={editingAdjustmentClip?.name ?? null}
            onBackToProjectGraph={
              editingAdjustmentClip ? () => setEditingAdjustmentClipId(null) : undefined
            }
            onChangeGraph={(nextGraph: NodeGraph) => {
              if (editingAdjustmentClip) {
                const next = updateClipInProject(
                  projectRef.current,
                  editingAdjustmentClip.id,
                  {
                    adjustment: {
                      ...(editingAdjustmentClip.adjustment ?? defaultAdjustmentLayerConfig()),
                      nodeGraph: nextGraph,
                    },
                  }
                );
                setProject(next);
                setDirty(true);
                return;
              }
              setProject((prev) => ({ ...prev, nodeGraph: nextGraph }));
              setDirty(true);
            }}
          />
        ) : (
          <>
            {centerTab === 'audio' && workMode !== 'simple' && (
              <AudioMixerPanel
                project={project}
                isPlaying={isPlaying}
                liveMetrics={liveAudioMetrics}
                onTogglePlay={handleTogglePlay}
                onAddBus={handleAddAudioBus}
                onUpdateBus={handleUpdateAudioBus}
                onRemoveBus={handleRemoveAudioBus}
                onAssignTrackBus={handleAssignTrackAudioBus}
                onUpdateTrack={(trackId, patch, label) => {
                  const next = updateTrackInProject(projectRef.current, trackId, patch);
                  commitChange(next, label);
                }}
                onUpdateProjectSettings={(patch, label) => {
                  const next = updateProjectSettings(projectRef.current, patch);
                  commitChange(next, label);
                }}
              />
            )}
            <div
              className={
                centerTab === 'audio' && workMode !== 'simple'
                  ? 'hidden'
                  : 'flex-1 flex flex-col min-w-0 min-h-0'
              }
            >
              <div
                className={
                  (centerTab === 'color' || centerTab === 'tracking' || centerTab === 'mograph') &&
                  workMode !== 'simple'
                    ? 'h-[44%] min-h-[210px] shrink-0 flex min-w-0'
                    : 'flex-1 flex min-w-0 min-h-0'
                }
              >
                <PreviewMonitor
                  project={project}
                  workMode={workMode}
                  playheadSec={playheadSec}
                  totalDurationSec={totalDurationSec}
                  isPlaying={isPlaying}
                  previewQuality={previewQuality}
                  useProxiesInPreview={useProxiesInPreview}
                  enableLiveColorAnalysis={centerTab === 'color' && workMode !== 'simple'}
                  onChangePreviewQuality={(q) => {
                    setPreviewQuality(q);
                    const next = updateProjectSettings(projectRef.current, {
                      previewQuality: q,
                    });
                    setProject(next);
                    setDirty(true);
                  }}
                  onToggleUseProxies={(enabled) => {
                    const next = updateProjectSettings(projectRef.current, {
                      useProxiesInPreview: enabled,
                    });
                    setProject(next);
                    setDirty(true);
                  }}
                  onProxyLoadFallback={mediaActions.handleProxyLoadFallback}
                  onTogglePlay={handleTogglePlay}
                  onSeek={(sec) => {
                    setIsPlaying(false);
                    setPlayheadSec(Math.max(0, sec));
                  }}
                  onStepFrame={handleStepFrame}
                  onNodeReportsChange={handleNodeReportsChange}
                  onAudioMetricsChange={setLiveAudioMetrics}
                  onFrameAnalysisChange={setLiveColorStats}
                />
              </div>
              {centerTab === 'color' && workMode !== 'simple' && (
                <ColorGradingStudioPanel
                  selectedClip={selectedClip}
                  visualClips={colorableClips}
                  technicalStats={liveColorStats}
                  motionTracks={project.motionTracks ?? []}
                  onSelectClip={(clipId) => {
                    setSelectedClipId(clipId);
                    setSelectedTrackId(null);
                  }}
                  onUpdateClip={(clipId, patch, label) => {
                    const next = updateClipInProject(projectRef.current, clipId, patch);
                    commitChange(next, label);
                  }}
                />
              )}
              {centerTab === 'tracking' && workMode !== 'simple' && (
                <TrackingStudioPanel
                  projectId={project.id}
                  playheadSec={playheadSec}
                  selectedClip={selectedClip}
                  visualClips={colorableClips}
                  motionTracks={project.motionTracks ?? []}
                  onSelectClip={(clipId) => {
                    setSelectedClipId(clipId);
                    setSelectedTrackId(null);
                  }}
                  onUpdateClip={(clipId, patch, label) => {
                    const next = updateClipInProject(projectRef.current, clipId, patch);
                    commitChange(next, label);
                  }}
                  onUpsertMotionTrack={(track: MotionTrack, label?: string) => {
                    const next = upsertMotionTrackInProject(projectRef.current, track);
                    commitChange(next, label ?? `Guardar track "${track.name}"`);
                  }}
                  onDeleteMotionTrack={(trackId: string) => {
                    const next = deleteMotionTrackFromProject(projectRef.current, trackId);
                    commitChange(next, 'Eliminar Motion Track');
                  }}
                  onUpsertManualAnchor={(trackId, timeSec, x, y) => {
                    const next = upsertMotionTrackAnchorInProject(projectRef.current, trackId, {
                      timeSec,
                      x,
                      y,
                      scale: 1,
                      rotationDeg: 0,
                    });
                    commitChange(next, `Ancla manual de track (${timeSec.toFixed(2)}s)`);
                  }}
                  onRepairDegradedSegments={(trackId) => {
                    const next = repairMotionTrackSegmentInProject(projectRef.current, trackId);
                    commitChange(next, 'Reparar tramos degradados de track');
                    setInfoBanner('Tramos degradados reparados mediante interpolación verificada.');
                  }}
                  onUpsertClipMaskKeyframe={(clipId, timeSec) => {
                    const clip = projectRef.current.clips.find((c) => c.id === clipId);
                    const next =
                      clip?.kind === 'adjustment'
                        ? upsertAdjustmentMaskKeyframeInProject(projectRef.current, clipId, timeSec)
                        : upsertClipMaskKeyframeInProject(projectRef.current, clipId, timeSec);
                    commitChange(next, `Keyframe de máscara en ${timeSec.toFixed(2)}s`);
                  }}
                  onRemoveClipMaskKeyframe={(clipId, keyframeId) => {
                    const clip = projectRef.current.clips.find((c) => c.id === clipId);
                    const next =
                      clip?.kind === 'adjustment'
                        ? removeAdjustmentMaskKeyframeInProject(
                            projectRef.current,
                            clipId,
                            keyframeId
                          )
                        : removeClipMaskKeyframeInProject(projectRef.current, clipId, keyframeId);
                    commitChange(next, 'Eliminar keyframe de máscara');
                  }}
                  onSeek={(sec) => {
                    setIsPlaying(false);
                    setPlayheadSec(Math.max(0, sec));
                  }}
                  onError={setErrorBanner}
                  onInfo={setInfoBanner}
                />
              )}
              {centerTab === 'mograph' && workMode !== 'simple' && (
                <MotionGraphicsStudioPanel
                  project={project}
                  selectedClip={selectedClip}
                  playheadSec={playheadSec}
                  onSeek={(sec) => {
                    setIsPlaying(false);
                    setPlayheadSec(Math.max(0, sec));
                  }}
                  onSelectClip={(clipId) => {
                    setSelectedClipId(clipId);
                    setSelectedTrackId(null);
                  }}
                  onAddShapeClip={handleAddShapeClip}
                  onUpdateShapeLayer={(clipId, updater, label) => {
                    const next = updateShapeLayerInProject(projectRef.current, clipId, updater);
                    commitChange(next, label);
                  }}
                  onUpsertBezierKeyframe={(clipId, params) => {
                    const next = upsertBezierKeyframeInProject(projectRef.current, clipId, params);
                    commitChange(next, `Keyframe Bézier ${params.property}`);
                  }}
                  onUpdateClipKeyframes={(clipId, keyframes, label) => {
                    const next = updateClipInProject(projectRef.current, clipId, { keyframes });
                    commitChange(next, label);
                  }}
                  onRemoveKeyframe={handleRemoveKeyframe}
                  onAddClipEffect={handleAddClipEffect}
                  onUpdateClipEffectParams={(clipId, effectId, params) => {
                    const next = updateClipEffect(projectRef.current, clipId, effectId, { params });
                    commitChange(next, 'Ajustar parámetros de partículas');
                  }}
                  onUpdateScene3D={(patch, label) => {
                    const next: NarrativeProject = {
                      ...projectRef.current,
                      scene3d: {
                        ...(projectRef.current.scene3d ?? defaultScene3DState()),
                        ...patch,
                      },
                    };
                    commitChange(next, label);
                  }}
                  onUpdateNodeGraph={(graph, label) => {
                    commitChange({ ...projectRef.current, nodeGraph: graph }, label);
                  }}
                />
              )}
            </div>
          </>
        )}

        <InspectorPanel
          projectId={project.id}
          workMode={workMode}
          allTracks={project.tracks}
          allClips={project.clips}
          motionTracks={project.motionTracks ?? []}
          customAdjustmentPresets={project.customAdjustmentPresets ?? []}
          playheadSec={playheadSec}
          selectedClip={selectedClip}
          selectedTrack={selectedTrack}
          selectedClipTrack={selectedClipTrack}
          selectedMedia={selectedMedia}
          analyzingAudio={mediaActions.analyzingAudio}
          hasCopiedAdjustment={copiedAdjustment !== null}
          hasPreviousClipOnTrack={Boolean(
            selectedClip &&
              project.clips.some(
                (c) =>
                  c.trackId === selectedClip.trackId &&
                  c.id !== selectedClip.id &&
                  c.startSec < selectedClip.startSec
              )
          )}
          onSeek={(sec) => {
            setIsPlaying(false);
            setPlayheadSec(Math.max(0, sec));
          }}
          onUpdateClip={(clipId: string, patch: Partial<TimelineClip>, label: string) => {
            const next = updateClipInProject(projectRef.current, clipId, patch);
            commitChange(next, label);
          }}
          onUpdateClipSpeed={(clipId: string, speed: number) => {
            const next = setClipSpeedInProject(projectRef.current, clipId, speed);
            commitChange(next, `Cambiar velocidad a ${speed.toFixed(2)}×`);
          }}
          onUpdateTrack={(trackId: string, patch: Partial<TimelineTrack>, label: string) => {
            const next = updateTrackInProject(projectRef.current, trackId, patch);
            commitChange(next, label);
          }}
          onAutoCutSilences={mediaActions.handleAutoCutSilences}
          onDetectBeatMarkers={mediaActions.handleDetectBeatMarkers}
          onCopyAdjustmentConfig={handleCopyAdjustmentConfig}
          onPasteAdjustmentConfig={handlePasteAdjustmentConfig}
          onOpenAdjustmentInNodes={handleOpenAdjustmentInNodes}
          onSaveAdjustmentPreset={handleSaveAdjustmentPreset}
          onApplySavedAdjustmentPreset={handleApplySavedAdjustmentPreset}
          onDeleteAdjustmentPreset={handleDeleteAdjustmentPreset}
          onSetAdjustmentGroup={handleSetAdjustmentGroup}
          onToggleAdjustmentGroupEnabled={handleToggleAdjustmentGroupEnabled}
          onUpsertMaskKeyframe={handleUpsertMaskKeyframe}
          onRemoveMaskKeyframe={handleRemoveMaskKeyframe}
          onApplyAdjustmentToClips={handleApplyAdjustmentToClips}
          onApplyCrossfadeToPrevious={handleApplyCrossfadeToPrevious}
          onUpsertKeyframe={handleUpsertKeyframe}
          onRemoveKeyframe={handleRemoveKeyframe}
          onAddClipEffect={handleAddClipEffect}
          onUpdateClipEffect={handleUpdateClipEffect}
          onRemoveClipEffect={handleRemoveClipEffect}
          onReorderClipEffect={handleReorderClipEffect}
          onApplyEffectRecipe={handleApplyEffectRecipe}
          onOpenClipEffectsInNodes={handleOpenClipEffectsInNodes}
          onOpenColorStudio={(clip) => {
            setSelectedClipId(clip.id);
            setSelectedTrackId(null);
            if (workMode === 'simple') {
              handleWorkModeChange('creator');
            }
            setCenterTab('color');
          }}
          projectSettings={project.settings}
          onUpdateProjectSettings={(patch, label) => {
            const next = {
              ...projectRef.current,
              settings: { ...projectRef.current.settings, ...patch },
            };
            commitChange(next, label);
          }}
        />
      </div>

      <TimelinePanel
        project={project}
        workMode={workMode}
        playheadSec={playheadSec}
        totalDurationSec={totalDurationSec}
        selectedClipId={selectedClipId}
        selectedTrackId={selectedTrackId}
        canUndo={canUndo}
        canRedo={canRedo}
        undoLabel={undoLabel}
        redoLabel={redoLabel}
        hardwareLoadWarning={hardwareLoadWarning}
        waveformsByMediaId={mediaActions.waveformsByMediaId}
        onSeek={(sec) => {
          setIsPlaying(false);
          setPlayheadSec(Math.max(0, sec));
        }}
        onSelectClip={(clipId) => {
          setSelectedClipId(clipId);
          if (clipId) setSelectedTrackId(null);
        }}
        onSelectTrack={(trackId) => {
          setSelectedTrackId(trackId);
          if (trackId) setSelectedClipId(null);
        }}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onSplitAtPlayhead={handleSplitAtPlayhead}
        onDuplicateSelected={handleDuplicateSelected}
        onDeleteSelected={handleDeleteSelected}
        onAddMarker={handleAddMarkerAtPlayhead}
        onRemoveMarker={(markerId) => {
          const next = removeMarkerFromProject(projectRef.current, markerId);
          commitChange(next, 'Eliminar marcador');
        }}
        onAddTrack={handleAddTrack}
        onAddAdjustmentClip={handleAddAdjustmentClip}
        onAddShapeClip={() => handleAddShapeClip('rect')}
        onDuplicateTrack={handleDuplicateTrack}
        onMoveTrack={(trackId, delta) => {
          const next = moveTrackByStep(projectRef.current, trackId, delta);
          commitChange(next, 'Reordenar pista');
        }}
        onReorderTrack={(trackId, targetOrder) => {
          const next = reorderTrackInProject(projectRef.current, trackId, targetOrder);
          commitChange(next, 'Reordenar pista');
        }}
        onToggleGroupCollapsed={(groupId) => {
          setProject((prev) => toggleTrackGroupCollapsed(prev, groupId));
        }}
        onUpdateTrack={(trackId, patch, label) => {
          const next = updateTrackInProject(projectRef.current, trackId, patch);
          commitChange(next, label);
        }}
        onRemoveTrack={(trackId) => {
          const next = removeTrackFromProject(projectRef.current, trackId);
          commitChange(next, 'Eliminar pista');
          if (selectedTrackId === trackId) setSelectedTrackId(null);
        }}
        onMoveClipLive={(clipId, startSec, trackId) => {
          setProject((prev) => moveClipInProject(prev, clipId, startSec, trackId));
        }}
        onTrimClipLive={(clipId, edge, deltaSec) => {
          setProject((prev) => trimClipInProject(prev, clipId, edge, deltaSec));
        }}
        onCommitClipTransform={(beforeSnapshot, label) => {
          if (JSON.stringify(beforeSnapshot) === JSON.stringify(projectRef.current)) {
            return;
          }
          historyRef.current.record(beforeSnapshot, label);
          setDirty(true);
          setHistoryVersion((v) => v + 1);
        }}
        onDropMediaOnTrack={(mediaId, trackId, startSec) => {
          const asset = projectRef.current.media.find((m) => m.id === mediaId);
          if (asset) {
            handleAddAssetToTimeline(asset, trackId, startSec);
          }
        }}
      />

      {showExportModal && (
        <ExportModal project={project} onClose={() => setShowExportModal(false)} />
      )}

      {showVersionsModal && (
        <ProjectVersionsModal
          project={project}
          isDirty={dirty}
          onSaveBeforeSnapshot={handleSave}
          onRestoredProject={(restored, message) => {
            historyRef.current.record(projectRef.current, 'Restaurar versión');
            setProject({
              ...restored,
              workMode: restored.workMode ?? projectRef.current.workMode ?? 'creator',
              scene3d: restored.scene3d ?? defaultScene3DState(),
              nodeGraph: restored.nodeGraph ?? createDefaultNodeGraph(),
            });
            setDirty(false);
            setSelectedClipId(null);
            setLastSavedMsg(`Restaurado ${new Date().toLocaleTimeString()}`);
            setInfoBanner(message);
            setHistoryVersion((v) => v + 1);
          }}
          onClose={() => setShowVersionsModal(false)}
        />
      )}
    </div>
  );
};

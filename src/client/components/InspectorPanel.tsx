import React, { useState } from 'react';
import { ADJUSTMENT_PRESETS } from '../../core/editing/commands';
import { evaluateClipParityState } from '../../core/editing/evaluation';
import type {
  EffectInstance,
  Keyframe,
  MediaAsset,
  MotionTrack,
  ProjectSettings,
  SavedAdjustmentPreset,
  TimelineClip,
  TimelineTrack,
  VideoTransitionType,
  WorkMode,
} from '../../core/types';
import { AdjustmentClipInspector } from './inspector/AdjustmentClipInspector';
import { AudioDspInspector } from './inspector/AudioDspInspector';
import {
  ClipColorInspector,
  ClipEffectsChainInspector,
} from './inspector/ColorAndEffectsInspector';
import { TextClipInspector } from './inspector/TextClipInspector';
import {
  MediaMetadataPanel,
  TrackPropertiesPanel,
} from './inspector/TrackAndMediaInspector';
import { TransitionsAndMotionInspector } from './inspector/TransitionsAndMotionInspector';

interface InspectorPanelProps {
  projectId?: string;
  workMode: WorkMode;
  allTracks: TimelineTrack[];
  allClips?: TimelineClip[];
  motionTracks?: MotionTrack[];
  customAdjustmentPresets?: SavedAdjustmentPreset[];
  playheadSec?: number;
  selectedClip: TimelineClip | null;
  selectedTrack: TimelineTrack | null;
  selectedClipTrack: TimelineTrack | null;
  selectedMedia: MediaAsset | null;
  analyzingAudio: boolean;
  hasCopiedAdjustment: boolean;
  hasPreviousClipOnTrack?: boolean;
  onSeek?: (sec: number) => void;
  onUpdateClip: (clipId: string, patch: Partial<TimelineClip>, label: string) => void;
  onUpdateClipSpeed: (clipId: string, speed: number) => void;
  onUpdateTrack: (trackId: string, patch: Partial<TimelineTrack>, label: string) => void;
  onAutoCutSilences: (clip: TimelineClip) => Promise<void>;
  onDetectBeatMarkers: (clip: TimelineClip) => Promise<void>;
  onCopyAdjustmentConfig: (clip: TimelineClip) => void;
  onPasteAdjustmentConfig: (clipId: string) => void;
  onOpenAdjustmentInNodes?: (clip: TimelineClip) => void;
  onSaveAdjustmentPreset?: (clipId: string, name: string) => void;
  onApplySavedAdjustmentPreset?: (clipId: string, presetId: string) => void;
  onDeleteAdjustmentPreset?: (presetId: string) => void;
  onSetAdjustmentGroup?: (clipId: string, groupName: string) => void;
  onToggleAdjustmentGroupEnabled?: (groupId: string, enabled: boolean) => void;
  onUpsertMaskKeyframe?: (clipId: string, timeSec: number) => void;
  onRemoveMaskKeyframe?: (clipId: string, keyframeId: string) => void;
  onApplyAdjustmentToClips?: (
    clipIds: string[],
    options?: { presetId?: string; savedPresetId?: string }
  ) => void;
  onApplyCrossfadeToPrevious?: (
    clipId: string,
    transitionType: VideoTransitionType,
    durationSec: number
  ) => void;
  onUpsertKeyframe?: (
    clipId: string,
    property: Keyframe['property'],
    timeSec: number,
    value: number,
    easing: Keyframe['easing']
  ) => void;
  onRemoveKeyframe?: (clipId: string, keyframeId: string) => void;
  onAddClipEffect?: (clipId: string, effectType: string) => void;
  onUpdateClipEffect?: (
    clipId: string,
    effectId: string,
    patch: Partial<Pick<EffectInstance, 'enabled' | 'params'>>
  ) => void;
  onRemoveClipEffect?: (clipId: string, effectId: string) => void;
  onReorderClipEffect?: (clipId: string, effectId: string, direction: -1 | 1) => void;
  onApplyEffectRecipe?: (clipId: string, recipeId: string) => void;
  onOpenClipEffectsInNodes?: (clip: TimelineClip) => void;
  onOpenColorStudio?: (clip: TimelineClip) => void;
  projectSettings?: ProjectSettings;
  onUpdateProjectSettings?: (patch: Partial<ProjectSettings>, label: string) => void;
}

export const InspectorPanel: React.FC<InspectorPanelProps> = ({
  projectId,
  workMode,
  allTracks,
  allClips = [],
  motionTracks = [],
  customAdjustmentPresets = [],
  playheadSec = 0,
  selectedClip,
  selectedTrack,
  selectedClipTrack,
  selectedMedia,
  analyzingAudio,
  hasCopiedAdjustment,
  hasPreviousClipOnTrack = false,
  onSeek,
  onUpdateClip,
  onUpdateClipSpeed,
  onUpdateTrack,
  onAutoCutSilences,
  onDetectBeatMarkers,
  onCopyAdjustmentConfig,
  onPasteAdjustmentConfig,
  onOpenAdjustmentInNodes,
  onSaveAdjustmentPreset,
  onApplySavedAdjustmentPreset,
  onDeleteAdjustmentPreset,
  onSetAdjustmentGroup,
  onToggleAdjustmentGroupEnabled,
  onUpsertMaskKeyframe,
  onRemoveMaskKeyframe,
  onApplyAdjustmentToClips,
  onApplyCrossfadeToPrevious,
  onUpsertKeyframe,
  onRemoveKeyframe,
  onAddClipEffect,
  onUpdateClipEffect,
  onRemoveClipEffect,
  onReorderClipEffect,
  onApplyEffectRecipe,
  onOpenClipEffectsInNodes,
  onOpenColorStudio,
  projectSettings,
  onUpdateProjectSettings,
}) => {
  const [multiClipSelection, setMultiClipSelection] = useState<string[]>([]);
  const [multiClipPresetChoice, setMultiClipPresetChoice] = useState<string>(
    ADJUSTMENT_PRESETS[0] ? `builtin:${ADJUSTMENT_PRESETS[0].id}` : ''
  );

  const visualClips = allClips.filter(
    (c) => c.kind === 'video' || c.kind === 'image' || c.kind === 'text'
  );
  const effectiveMultiClipIds = multiClipSelection.filter((id) =>
    visualClips.some((c) => c.id === id)
  );
  const clipLocalSec = selectedClip
    ? Math.max(
        0,
        Math.min(
          selectedClip.durationSec,
          Math.round((playheadSec - selectedClip.startSec) * 100) / 100
        )
      )
    : 0;

  const playheadInsideClip = selectedClip
    ? playheadSec >= selectedClip.startSec - 0.01 &&
      playheadSec <= selectedClip.startSec + selectedClip.durationSec + 0.01
    : false;

  const parityInfo =
    selectedClip && selectedClipTrack
      ? evaluateClipParityState(selectedClip, selectedClipTrack, allTracks, clipLocalSec)
      : null;

  const lowerVisualTracks =
    selectedClip && selectedClipTrack
      ? [...allTracks]
          .filter(
            (t) =>
              t.order < selectedClipTrack.order &&
              (t.type === 'video' || t.type === 'text')
          )
          .sort((a, b) => a.order - b.order)
      : [];

  const getActivePropValue = (prop: Keyframe['property']): number => {
    if (!selectedClip) return 0;
    if (parityInfo) {
      if (prop === 'volume') return parityInfo.effectiveVolume;
      if (prop === 'pan') return parityInfo.effectivePan;
      return parityInfo.transform[prop];
    }
    if (prop === 'volume') return selectedClip.volume;
    if (prop === 'pan') return selectedClip.audioProcessing?.pan ?? 0;
    return selectedClip.transform[prop];
  };

  return (
    <aside
      className="w-76 shrink-0 bg-[#10131A] border-l border-slate-800/80 flex flex-col min-h-0"
      aria-label="Panel de propiedades"
    >
      <div className="h-9 px-3 border-b border-slate-800/80 flex items-center justify-between">
        <span className="text-xs font-medium text-slate-200">Propiedades</span>
        <span className="text-[11px] text-slate-500">
          {selectedClip
            ? selectedClip.kind === 'adjustment'
              ? 'Capa de Ajuste'
              : 'Clip'
            : selectedTrack
              ? 'Pista'
              : selectedMedia
                ? 'Archivo'
                : 'Sin selección'}
        </span>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-5 text-xs">
        {selectedClip ? (
          <>
            <div className="space-y-2">
              <p className="text-[11px] font-medium text-slate-400">
                {selectedClip.kind === 'adjustment'
                  ? 'Capa de ajuste seleccionada'
                  : 'Clip seleccionado'}
              </p>
              <input
                type="text"
                value={selectedClip.name}
                onChange={(e) =>
                  onUpdateClip(selectedClip.id, { name: e.target.value }, 'Renombrar clip')
                }
                className="w-full px-2.5 py-1.5 rounded bg-[#0B0D12] border border-slate-700 text-slate-100 focus:outline-none focus:border-blue-500"
              />
              <div className="grid grid-cols-3 gap-1.5 text-[11px] text-slate-400 tabular-nums">
                <div className="p-2 rounded bg-[#141821] border border-slate-800">
                  <span className="block text-slate-500">Inicio</span>
                  <span className="font-mono text-slate-200">
                    {selectedClip.startSec.toFixed(2)}s
                  </span>
                </div>
                <div className="p-2 rounded bg-[#141821] border border-slate-800">
                  <span className="block text-slate-500">Duración</span>
                  <span className="font-mono text-slate-200">
                    {selectedClip.durationSec.toFixed(2)}s
                  </span>
                </div>
                <div className="p-2 rounded bg-[#141821] border border-slate-800">
                  <span className="block text-slate-500">In / Out</span>
                  <span className="font-mono text-slate-200">
                    {selectedClip.sourceInSec.toFixed(1)}–{selectedClip.sourceOutSec.toFixed(1)}
                  </span>
                </div>
              </div>
            </div>

            {parityInfo && parityInfo.unsupportedExportFeatures.length > 0 && (
              <div className="p-2.5 rounded border border-amber-500/35 bg-amber-500/10 text-[11px] text-amber-200 space-y-1.5">
                <p>
                  Este clip contiene funciones aún pendientes de paridad completa en exportación:{' '}
                  {parityInfo.unsupportedExportFeatures.join(', ')}.
                </p>
              </div>
            )}

            {selectedClip.kind === 'adjustment' && (
              <AdjustmentClipInspector
                projectId={projectId}
                workMode={workMode}
                clip={selectedClip}
                clipLocalSec={clipLocalSec}
                allClips={allClips}
                motionTracks={motionTracks}
                lowerVisualTracks={lowerVisualTracks}
                customPresets={customAdjustmentPresets}
                hasCopiedAdjustment={hasCopiedAdjustment}
                onSeek={onSeek}
                onUpdateClip={onUpdateClip}
                onCopyAdjustmentConfig={onCopyAdjustmentConfig}
                onPasteAdjustmentConfig={onPasteAdjustmentConfig}
                onOpenAdjustmentInNodes={onOpenAdjustmentInNodes}
                onSaveAdjustmentPreset={onSaveAdjustmentPreset}
                onApplySavedAdjustmentPreset={onApplySavedAdjustmentPreset}
                onDeleteAdjustmentPreset={onDeleteAdjustmentPreset}
                onSetAdjustmentGroup={onSetAdjustmentGroup}
                onToggleAdjustmentGroupEnabled={onToggleAdjustmentGroupEnabled}
                onUpsertMaskKeyframe={onUpsertMaskKeyframe}
                onRemoveMaskKeyframe={onRemoveMaskKeyframe}
              />
            )}

            {(selectedClip.kind === 'video' || selectedClip.kind === 'audio') && (
              <AudioDspInspector
                projectId={projectId}
                workMode={workMode}
                clip={selectedClip}
                clipLocalSec={clipLocalSec}
                analyzingAudio={analyzingAudio}
                projectSettings={projectSettings}
                onUpdateClip={onUpdateClip}
                onUpdateClipSpeed={onUpdateClipSpeed}
                onAutoCutSilences={onAutoCutSilences}
                onDetectBeatMarkers={onDetectBeatMarkers}
                onUpdateProjectSettings={onUpdateProjectSettings}
                onUpsertKeyframe={onUpsertKeyframe}
              />
            )}

            {(selectedClip.kind === 'video' ||
              selectedClip.kind === 'image' ||
              selectedClip.kind === 'text' ||
              selectedClip.kind === 'audio') && (
              <TransitionsAndMotionInspector
                clip={selectedClip}
                clipLocalSec={clipLocalSec}
                playheadInsideClip={playheadInsideClip}
                hasPreviousClipOnTrack={hasPreviousClipOnTrack}
                getActivePropValue={getActivePropValue}
                onSeek={onSeek}
                onUpdateClip={onUpdateClip}
                onApplyCrossfadeToPrevious={onApplyCrossfadeToPrevious}
                onUpsertKeyframe={onUpsertKeyframe}
                onRemoveKeyframe={onRemoveKeyframe}
              />
            )}

            {(selectedClip.kind === 'video' || selectedClip.kind === 'image') && (
              <ClipColorInspector
                projectId={projectId}
                workMode={workMode}
                clip={selectedClip}
                onUpdateClip={onUpdateClip}
                onOpenColorStudio={onOpenColorStudio}
              />
            )}

            {selectedClip.kind === 'text' && (
              <TextClipInspector
                workMode={workMode}
                clip={selectedClip}
                onUpdateClip={onUpdateClip}
              />
            )}

            {(selectedClip.kind === 'video' ||
              selectedClip.kind === 'image' ||
              selectedClip.kind === 'adjustment') &&
              onAddClipEffect &&
              onUpdateClipEffect &&
              onRemoveClipEffect && (
                <ClipEffectsChainInspector
                  workMode={workMode}
                  clip={selectedClip}
                  onAddClipEffect={onAddClipEffect}
                  onUpdateClipEffect={onUpdateClipEffect}
                  onRemoveClipEffect={onRemoveClipEffect}
                  onReorderClipEffect={onReorderClipEffect}
                  onApplyEffectRecipe={onApplyEffectRecipe}
                  onOpenClipEffectsInNodes={
                    selectedClip.kind === 'adjustment'
                      ? onOpenAdjustmentInNodes
                      : onOpenClipEffectsInNodes
                  }
                />
              )}
          </>
        ) : selectedTrack ? (
          <TrackPropertiesPanel
            workMode={workMode}
            track={selectedTrack}
            onUpdateTrack={onUpdateTrack}
          />
        ) : selectedMedia ? (
          <MediaMetadataPanel media={selectedMedia} />
        ) : (
          <div className="py-10 text-center text-xs text-slate-500">
            Selecciona un clip en la línea de tiempo o un archivo en la biblioteca para editar sus propiedades.
          </div>
        )}

        {/* Simple-mode friendly card: Apply a single adjustment layer to multiple clips non-destructively */}
        {workMode === 'simple' && onApplyAdjustmentToClips && visualClips.length > 0 && (
          <div className="p-2.5 rounded border border-amber-500/30 bg-amber-500/5 space-y-2">
            <div>
              <p className="text-[11px] font-medium text-amber-200">
                Ajuste rápido sobre varios clips
              </p>
              <p className="text-[10px] text-slate-400">
                Crea una capa de ajuste encima sin modificar los clips originales.
              </p>
            </div>
            <div className="max-h-28 overflow-y-auto space-y-1 p-1.5 rounded bg-[#0B0D12] border border-slate-800">
              {visualClips.map((vc) => {
                const checked = effectiveMultiClipIds.includes(vc.id);
                return (
                  <label
                    key={vc.id}
                    className="flex items-center gap-2 text-[11px] text-slate-200 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        setMultiClipSelection((prev) =>
                          e.target.checked
                            ? [...prev, vc.id]
                            : prev.filter((id) => id !== vc.id)
                        );
                      }}
                      className="accent-amber-500"
                    />
                    <span className="truncate flex-1">{vc.name}</span>
                    <span className="text-[9px] font-mono text-slate-500">
                      {vc.startSec.toFixed(1)}s
                    </span>
                  </label>
                );
              })}
            </div>
            <select
              value={multiClipPresetChoice}
              onChange={(e) => setMultiClipPresetChoice(e.target.value)}
              className="w-full px-2 py-1 rounded bg-[#0B0D12] border border-slate-700 text-[11px] text-slate-100"
            >
              <optgroup label="Presets narrativos">
                {ADJUSTMENT_PRESETS.map((p) => (
                  <option key={p.id} value={`builtin:${p.id}`}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
              {customAdjustmentPresets.length > 0 && (
                <optgroup label="Presets del proyecto">
                  {customAdjustmentPresets.map((p) => (
                    <option key={p.id} value={`saved:${p.id}`}>
                      {p.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
            <button
              type="button"
              disabled={effectiveMultiClipIds.length === 0}
              onClick={() => {
                const isSaved = multiClipPresetChoice.startsWith('saved:');
                const rawId = multiClipPresetChoice.replace(/^(builtin:|saved:)/, '');
                onApplyAdjustmentToClips(
                  effectiveMultiClipIds,
                  isSaved ? { savedPresetId: rawId } : { presetId: rawId }
                );
                setMultiClipSelection([]);
              }}
              className="w-full px-2.5 py-1.5 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 disabled:opacity-35 text-[11px] font-medium text-amber-100 cursor-pointer"
            >
              Aplicar capa a {effectiveMultiClipIds.length}{' '}
              {effectiveMultiClipIds.length === 1 ? 'clip' : 'clips'}
            </button>
          </div>
        )}
      </div>
    </aside>
  );
};

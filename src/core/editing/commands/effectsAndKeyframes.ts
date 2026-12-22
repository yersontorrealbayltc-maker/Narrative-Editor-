import {
  buildEffectDefaultParams,
  convertEffectsChainToNodeGraph,
  getOperator,
  getVideoEffectRecipe,
} from '../../operators';
import type {
  CompositorEdge,
  CompositorNode,
  EffectInstance,
  Keyframe,
  NarrativeProject,
  NodeGraph,
  TimelineClip,
} from '../../types';
import {
  createId,
  defaultAdjustmentLayerConfig,
  defaultColorCorrection,
  roundTime,
} from './defaults';

/**
 * Converts an Adjustment Clip's conventional color/blur/sharpen/vignette/glow/mask
 * parameters into an equivalent unified NodeGraph so conventional effects and
 * node compositing share one processing engine.
 */
export function convertAdjustmentClipToNodeGraph(clip: TimelineClip): NodeGraph {
  const cc = clip.colorCorrection ?? defaultColorCorrection();
  const adj = clip.adjustment ?? defaultAdjustmentLayerConfig();
  const nodes: CompositorNode[] = [
    {
      id: 'adj_in',
      kind: 'media_in',
      label: 'Entrada Capas Inferiores',
      x: 32,
      y: 120,
      enabled: true,
      params: { source: 'timeline', mediaId: '' },
    },
  ];
  const edges: CompositorEdge[] = [];
  let prevId = 'adj_in';
  let nextX = 220;
  let edgeCount = 0;

  const pushChainNode = (
    id: string,
    kind: CompositorNode['kind'],
    label: string,
    params: CompositorNode['params']
  ) => {
    nodes.push({ id, kind, label, x: nextX, y: 120, enabled: true, params });
    edges.push({
      id: `adj_e_${++edgeCount}`,
      fromNodeId: prevId,
      fromPort: 'out',
      toNodeId: id,
      toPort: 'in',
    });
    prevId = id;
    nextX += 190;
  };

  pushChainNode('adj_color', 'color_grade', 'Corrección Primaria', {
    brightness: cc.brightness,
    contrast: cc.contrast,
    saturation: cc.saturation,
    temperature: cc.temperature,
    exposure: cc.exposure,
    lift: cc.lift ?? 0,
    gamma: cc.gamma ?? 1,
    gain: cc.gain ?? 1,
  });

  if ((adj.blurAmount ?? cc.blur ?? 0) > 0.05) {
    pushChainNode('adj_blur', 'blur', 'Blur Gaussiano', {
      radius: adj.blurAmount ?? cc.blur ?? 0,
    });
  }
  if ((adj.sharpenAmount ?? cc.sharpen ?? 0) > 0.05) {
    pushChainNode('adj_sharpen', 'sharpen', 'Nitidez', {
      amount: adj.sharpenAmount ?? cc.sharpen ?? 0,
    });
  }
  if ((adj.glowAmount ?? cc.glow ?? 0) > 0.02) {
    pushChainNode('adj_glow', 'glow', 'Glow HDR', {
      intensity: adj.glowAmount ?? cc.glow ?? 0,
      radius: 12,
    });
  }
  if ((adj.vignetteAmount ?? cc.vignette ?? 0) > 0.02) {
    pushChainNode('adj_vig', 'vignette', 'Viñeta', {
      intensity: adj.vignetteAmount ?? cc.vignette ?? 0,
    });
  }
  if ((cc.halftone ?? 0) > 0.02) {
    pushChainNode('adj_halftone', 'halftone', 'Halftone', {
      dotSize: 8,
      intensity: cc.halftone,
    });
  }
  if (adj.mask?.enabled) {
    const m = adj.mask;
    let mx = m.x;
    let my = m.y;
    let mw = m.width;
    let mh = m.height;
    if (m.shape === 'bezier' && m.points && m.points.length >= 3) {
      const xs = m.points.map((p) => p.x);
      const ys = m.points.map((p) => p.y);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);
      mx = (minX + maxX) / 2;
      my = (minY + maxY) / 2;
      mw = Math.max(0.05, Math.min(1, maxX - minX));
      mh = Math.max(0.05, Math.min(1, maxY - minY));
    }
    pushChainNode('adj_mask', 'mask', 'Máscara 2D', {
      shape: m.shape === 'rectangle' ? 'rectangle' : 'ellipse',
      x: mx,
      y: my,
      width: mw,
      height: mh,
      feather: m.feather,
      invert: m.invert,
    });
  }

  for (let i = 0; i < clip.effects.length; i++) {
    const eff = clip.effects[i];
    const op = getOperator(eff.type);
    if (!op) continue;
    nodes.push({
      id: `adj_fx_${i + 1}_${eff.type}`,
      kind: op.id,
      label: op.label,
      x: nextX,
      y: 120,
      enabled: eff.enabled,
      params: { ...op.defaultParams, ...eff.params },
    });
    edges.push({
      id: `adj_e_${++edgeCount}`,
      fromNodeId: prevId,
      fromPort: 'out',
      toNodeId: `adj_fx_${i + 1}_${eff.type}`,
      toPort: op.inputs[0]?.name ?? 'in',
    });
    prevId = `adj_fx_${i + 1}_${eff.type}`;
    nextX += 190;
  }

  pushChainNode('adj_out', 'output', 'Salida Capa', {});
  return { enabled: true, nodes, edges };
}

/**
 * Expands a clip's EffectInstance[] chain into a unified NodeGraph so conventional
 * clip effects can be inspected and edited directly as nodes.
 */
export function convertClipEffectsToNodeGraph(clip: TimelineClip): NodeGraph {
  return convertEffectsChainToNodeGraph(clip.effects, `Entrada · ${clip.name}`);
}

export function addEffectToClip(
  project: NarrativeProject,
  clipId: string,
  effectType: string,
  initialParams?: Record<string, number | string | boolean>
): { project: NarrativeProject; effect: EffectInstance | null } {
  const clip = project.clips.find((c) => c.id === clipId);
  const op = getOperator(effectType);
  if (!clip || !op || !op.capabilities.clipEffectSupported) {
    return { project, effect: null };
  }
  const effect: EffectInstance = {
    id: createId('fx'),
    type: op.id,
    enabled: true,
    params: { ...buildEffectDefaultParams(op.id), ...(initialParams ?? {}) },
  };
  return {
    effect,
    project: {
      ...project,
      updatedAt: new Date().toISOString(),
      clips: project.clips.map((c) =>
        c.id === clipId ? { ...c, effects: [...c.effects, effect] } : c
      ),
    },
  };
}

export function updateClipEffect(
  project: NarrativeProject,
  clipId: string,
  effectId: string,
  patch: Partial<Pick<EffectInstance, 'enabled' | 'params'>>
): NarrativeProject {
  return {
    ...project,
    updatedAt: new Date().toISOString(),
    clips: project.clips.map((c) => {
      if (c.id !== clipId) return c;
      return {
        ...c,
        effects: c.effects.map((eff) =>
          eff.id === effectId
            ? {
                ...eff,
                ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
                ...(patch.params !== undefined
                  ? { params: { ...eff.params, ...patch.params } }
                  : {}),
              }
            : eff
        ),
      };
    }),
  };
}

export function removeClipEffect(
  project: NarrativeProject,
  clipId: string,
  effectId: string
): NarrativeProject {
  return {
    ...project,
    updatedAt: new Date().toISOString(),
    clips: project.clips.map((c) =>
      c.id === clipId
        ? { ...c, effects: c.effects.filter((e) => e.id !== effectId) }
        : c
    ),
  };
}

export function reorderClipEffect(
  project: NarrativeProject,
  clipId: string,
  effectId: string,
  direction: -1 | 1
): NarrativeProject {
  const clip = project.clips.find((c) => c.id === clipId);
  if (!clip) return project;
  const track = project.tracks.find((t) => t.id === clip.trackId);
  if (track?.locked) return project;

  const idx = clip.effects.findIndex((e) => e.id === effectId);
  if (idx < 0) return project;
  const targetIdx = idx + direction;
  if (targetIdx < 0 || targetIdx >= clip.effects.length) return project;

  const nextEffects = [...clip.effects];
  const [moved] = nextEffects.splice(idx, 1);
  nextEffects.splice(targetIdx, 0, moved);

  return {
    ...project,
    updatedAt: new Date().toISOString(),
    clips: project.clips.map((c) =>
      c.id === clipId ? { ...c, effects: nextEffects } : c
    ),
  };
}

export function applyEffectRecipeToClip(
  project: NarrativeProject,
  clipId: string,
  recipeId: string,
  mode: 'append' | 'replace' = 'append'
): { project: NarrativeProject; addedEffects: EffectInstance[] } {
  const clip = project.clips.find((c) => c.id === clipId);
  const recipe = getVideoEffectRecipe(recipeId);
  if (!clip || !recipe) {
    return { project, addedEffects: [] };
  }
  const track = project.tracks.find((t) => t.id === clip.trackId);
  if (track?.locked) {
    return { project, addedEffects: [] };
  }

  const addedEffects: EffectInstance[] = [];
  for (const step of recipe.steps) {
    const op = getOperator(step.operatorId);
    if (!op || !op.capabilities.clipEffectSupported) continue;
    addedEffects.push({
      id: createId('fx'),
      type: op.id,
      enabled: true,
      params: { ...buildEffectDefaultParams(op.id), ...step.params },
    });
  }

  if (addedEffects.length === 0) {
    return { project, addedEffects: [] };
  }

  return {
    addedEffects,
    project: {
      ...project,
      updatedAt: new Date().toISOString(),
      clips: project.clips.map((c) =>
        c.id === clipId
          ? {
              ...c,
              effects:
                mode === 'replace' ? addedEffects : [...c.effects, ...addedEffects],
            }
          : c
      ),
    },
  };
}

export function upsertClipKeyframe(
  project: NarrativeProject,
  clipId: string,
  property: Keyframe['property'],
  timeSec: number,
  value: number,
  easing: Keyframe['easing'] = 'ease-in-out'
): NarrativeProject {
  const clip = project.clips.find((c) => c.id === clipId);
  if (!clip) return project;
  const track = project.tracks.find((t) => t.id === clip.trackId);
  if (track?.locked) return project;

  const clampedTime = roundTime(Math.max(0, Math.min(clip.durationSec, timeSec)));
  const existingIdx = clip.keyframes.findIndex(
    (k) => k.property === property && Math.abs(k.timeSec - clampedTime) <= 0.03
  );

  const nextKf: Keyframe = {
    id: existingIdx >= 0 ? clip.keyframes[existingIdx].id : createId('kf'),
    property,
    timeSec: clampedTime,
    value: Math.round(value * 1000) / 1000,
    easing,
  };

  const nextList =
    existingIdx >= 0
      ? clip.keyframes.map((k, idx) => (idx === existingIdx ? nextKf : k))
      : [...clip.keyframes, nextKf];

  nextList.sort((a, b) =>
    a.property === b.property ? a.timeSec - b.timeSec : a.property.localeCompare(b.property)
  );

  return {
    ...project,
    updatedAt: new Date().toISOString(),
    clips: project.clips.map((c) => (c.id === clipId ? { ...c, keyframes: nextList } : c)),
  };
}

export function removeClipKeyframe(
  project: NarrativeProject,
  clipId: string,
  keyframeId: string
): NarrativeProject {
  const clip = project.clips.find((c) => c.id === clipId);
  if (!clip) return project;
  const track = project.tracks.find((t) => t.id === clip.trackId);
  if (track?.locked) return project;

  return {
    ...project,
    updatedAt: new Date().toISOString(),
    clips: project.clips.map((c) =>
      c.id === clipId
        ? { ...c, keyframes: c.keyframes.filter((k) => k.id !== keyframeId) }
        : c
    ),
  };
}

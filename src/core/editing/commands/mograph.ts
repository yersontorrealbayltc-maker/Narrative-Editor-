import type {
  Keyframe,
  KeyframeBezierTangents,
  KeyframeEasing,
  KeyframeInterpolationMode,
  NarrativeProject,
  ShapeItem,
  ShapeItemKind,
  ShapeLayerConfig,
  ShapeTransform2D,
  TimelineClip,
} from '../../types';
import {
  createId,
  defaultTransform,
  findAvailableStartOnTrack,
  roundTime,
} from './defaults';

export function defaultShapeTransform(): ShapeTransform2D {
  return {
    anchorX: 0,
    anchorY: 0,
    positionX: 0.5,
    positionY: 0.5,
    scaleX: 1,
    scaleY: 1,
    rotationDeg: 0,
    opacity: 1,
  };
}

export function createShapeItem(
  kind: ShapeItemKind,
  overrides?: Partial<ShapeItem>
): ShapeItem {
  const id = overrides?.id ?? createId('shp');
  const base: ShapeItem = {
    id,
    name:
      overrides?.name ??
      (kind === 'rect'
        ? 'Rectángulo'
        : kind === 'ellipse'
          ? 'Elipse'
          : kind === 'polystar'
            ? 'Estrella'
            : kind === 'group'
              ? 'Grupo vectorial'
              : 'Trazo Bézier'),
    kind,
    enabled: true,
    transform: defaultShapeTransform(),
    modifiers: [],
    fill: {
      enabled: kind !== 'path',
      type: 'solid',
      color: '#38BDF8',
      gradientEndColor: '#6366F1',
      gradientAngleDeg: 45,
      opacity: 1,
      fillRule: 'nonzero',
    },
    stroke: {
      enabled: true,
      color: '#F8FAFC',
      width: 6,
      opacity: 1,
      lineCap: 'round',
      lineJoin: 'round',
      miterLimit: 4,
    },
  };

  if (kind === 'rect') {
    base.rect = { width: 0.38, height: 0.24, cornerRadius: 0.02 };
  } else if (kind === 'ellipse') {
    base.ellipse = { radiusX: 0.18, radiusY: 0.18 };
  } else if (kind === 'polystar') {
    base.polystar = { points: 5, outerRadius: 0.22, innerRadius: 0.1, isStar: true };
  } else if (kind === 'path') {
    base.path = {
      closed: false,
      vertices: [
        { x: -0.25, y: 0.08, inTangentX: -0.06, inTangentY: 0, outTangentX: 0.08, outTangentY: -0.14 },
        { x: 0.0, y: -0.12, inTangentX: -0.08, inTangentY: 0, outTangentX: 0.08, outTangentY: 0 },
        { x: 0.25, y: 0.08, inTangentX: -0.08, inTangentY: -0.14, outTangentX: 0.06, outTangentY: 0 },
      ],
    };
  } else if (kind === 'group') {
    base.children = [
      createShapeItem('rect', {
        name: 'Rectángulo A',
        transform: { ...defaultShapeTransform(), positionX: -0.08, positionY: 0 },
      }),
      createShapeItem('ellipse', {
        name: 'Elipse B',
        transform: { ...defaultShapeTransform(), positionX: 0.08, positionY: 0 },
      }),
    ];
  }

  return {
    ...base,
    ...overrides,
    transform: { ...base.transform, ...(overrides?.transform ?? {}) },
    fill: { ...base.fill, ...(overrides?.fill ?? {}) },
    stroke: { ...base.stroke, ...(overrides?.stroke ?? {}) },
  };
}

export function defaultShapeLayerConfig(initialKind: ShapeItemKind = 'rect'): ShapeLayerConfig {
  return {
    shapes: [createShapeItem(initialKind)],
    blendMode: 'over',
  };
}

export function addShapeClipToProject(
  project: NarrativeProject,
  options?: {
    name?: string;
    startSec?: number;
    durationSec?: number;
    trackId?: string;
    initialKind?: ShapeItemKind;
    shapeLayer?: ShapeLayerConfig;
  }
): { project: NarrativeProject; clip: TimelineClip } {
  const tracks = [...project.tracks];
  let targetTrack = options?.trackId
    ? tracks.find((t) => t.id === options.trackId && !t.locked)
    : tracks.find((t) => (t.type === 'video' || t.type === 'text') && !t.locked);

  if (!targetTrack) {
    targetTrack = tracks.find((t) => t.type === 'video' || t.type === 'text');
  }
  if (!targetTrack) {
    targetTrack = {
      id: createId('trk_v'),
      name: 'V1 Motion',
      type: 'video',
      order: tracks.length,
      locked: false,
      hidden: false,
      muted: false,
      volume: 1,
    };
    tracks.push(targetTrack);
  }

  const durationSec = Math.max(0.25, roundTime(options?.durationSec ?? 4));
  const requestedStart = Math.max(0, roundTime(options?.startSec ?? 0));
  const startSec = findAvailableStartOnTrack(project, targetTrack.id, requestedStart);

  const clip: TimelineClip = {
    id: createId('clip_shp'),
    trackId: targetTrack.id,
    kind: 'shape',
    name: options?.name?.trim() || 'Capa Vectorial',
    startSec,
    durationSec,
    sourceInSec: 0,
    sourceOutSec: durationSec,
    volume: 1,
    muted: true,
    speed: 1,
    transform: defaultTransform(),
    shapeLayer: options?.shapeLayer ?? defaultShapeLayerConfig(options?.initialKind ?? 'rect'),
    effects: [],
    keyframes: [],
  };

  return {
    clip,
    project: {
      ...project,
      updatedAt: new Date().toISOString(),
      tracks,
      clips: [...project.clips, clip],
    },
  };
}

export function updateShapeLayerInProject(
  project: NarrativeProject,
  clipId: string,
  updater: (current: ShapeLayerConfig) => ShapeLayerConfig
): NarrativeProject {
  return {
    ...project,
    updatedAt: new Date().toISOString(),
    clips: project.clips.map((c) => {
      if (c.id !== clipId || c.kind !== 'shape') return c;
      const base = c.shapeLayer ?? defaultShapeLayerConfig('rect');
      return {
        ...c,
        shapeLayer: updater(base),
      };
    }),
  };
}

export function upsertBezierKeyframeInProject(
  project: NarrativeProject,
  clipId: string,
  params: {
    property: Keyframe['property'];
    timeSec: number;
    value: number;
    easing?: KeyframeEasing;
    interpolationIn?: KeyframeInterpolationMode;
    interpolationOut?: KeyframeInterpolationMode;
    tangents?: KeyframeBezierTangents;
  }
): NarrativeProject {
  const t = Math.max(0, roundTime(params.timeSec));
  return {
    ...project,
    updatedAt: new Date().toISOString(),
    clips: project.clips.map((clip) => {
      if (clip.id !== clipId) return clip;
      const clampedT = Math.min(clip.durationSec, t);
      const existingIdx = clip.keyframes.findIndex(
        (k) => k.property === params.property && Math.abs(k.timeSec - clampedT) < 0.04
      );
      const nextKf: Keyframe = {
        id: existingIdx >= 0 ? clip.keyframes[existingIdx].id : createId('kf'),
        property: params.property,
        timeSec: clampedT,
        value: params.value,
        easing: params.easing ?? (params.interpolationOut === 'bezier' ? 'ease-in-out' : 'linear'),
        ...(params.interpolationIn ? { interpolationIn: params.interpolationIn } : {}),
        ...(params.interpolationOut ? { interpolationOut: params.interpolationOut } : {}),
        ...(params.tangents ? { tangents: params.tangents } : {}),
      };

      const nextList =
        existingIdx >= 0
          ? clip.keyframes.map((k, idx) => (idx === existingIdx ? nextKf : k))
          : [...clip.keyframes, nextKf];
      nextList.sort((a, b) => a.timeSec - b.timeSec);
      return {
        ...clip,
        keyframes: nextList,
      };
    }),
  };
}

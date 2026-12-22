import { isBuiltinLutPresetId } from './color/cubeLut';
import {
  createDefaultNodeGraph,
  migrateNodeGraph,
  topologicalSortNodes,
  validateNodeKeyframes,
} from './compositor/nodeGraph';
import {
  getOperator,
  OPERATOR_REGISTRY,
  validateOperatorParams,
} from './operators';
import {
  NARRATIVE_APP_VERSION,
  NARRATIVE_FORMAT_VERSION,
  NARRATIVE_SUPPORTED_MAJOR,
  type ClipKind,
  type CompositorEdge,
  type CompositorNode,
  type CompositorNodeKind,
  type MediaKind,
  type NarrativeProject,
  type NodeGraph,
  type Scene3DState,
  type ShaderMode3D,
  type TrackType,
  type WorkMode,
} from './types';

export const ALLOWED_VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.mkv', '.avi', '.webm']);
export const ALLOWED_AUDIO_EXTENSIONS = new Set(['.wav', '.mp3', '.aac', '.m4a', '.ogg']);
export const ALLOWED_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);

export const ALL_ALLOWED_EXTENSIONS = new Set([
  ...ALLOWED_VIDEO_EXTENSIONS,
  ...ALLOWED_AUDIO_EXTENSIONS,
  ...ALLOWED_IMAGE_EXTENSIONS,
]);

const VALID_MEDIA_KINDS = new Set<MediaKind>(['video', 'audio', 'image']);
const VALID_TRACK_TYPES = new Set<TrackType>(['video', 'audio', 'text', 'adjustment', 'markers']);
const VALID_CLIP_KINDS = new Set<ClipKind>(['video', 'audio', 'image', 'text', 'adjustment', 'shape']);
const VALID_ASPECT_RATIOS = new Set(['16:9', '9:16', '1:1']);
const VALID_KEYFRAME_PROPS = new Set(['opacity', 'scale', 'x', 'y', 'rotationDeg', 'volume', 'pan']);
const VALID_PARAMETRIC_EQ_TYPES = new Set(['peaking', 'lowshelf', 'highshelf']);
const VALID_EASINGS = new Set(['linear', 'ease-in', 'ease-out', 'ease-in-out']);
const VALID_INTERP_MODES = new Set(['linear', 'hold', 'bezier']);
const VALID_TANGENT_MODES = new Set(['smooth', 'broken', 'auto']);
const VALID_SHAPE_KINDS = new Set(['path', 'rect', 'ellipse', 'polystar', 'group']);
const VALID_MERGE_MODES = new Set(['add', 'subtract', 'intersect', 'exclude']);
const VALID_FILL_RULES = new Set(['nonzero', 'evenodd']);
const VALID_LINE_CAPS = new Set(['butt', 'round', 'square']);
const VALID_LINE_JOINS = new Set(['miter', 'round', 'bevel']);
const VALID_PROXY_RES = new Set(['360p', '540p', '720p']);
const VALID_PROXY_QUALITY = new Set(['fast', 'balanced']);
const VALID_PROXY_STATUS = new Set(['none', 'ready', 'invalid']);
const VALID_PREVIEW_QUALITIES = new Set(['full', 'threeQuarter', 'half', 'quarter']);
const VALID_WORK_MODES = new Set<WorkMode>(['simple', 'creator', 'pro']);
const VALID_BLEND_MODES = new Set([
  'over',
  'screen',
  'multiply',
  'add',
  'overlay',
  'soft_light',
  'hard_light',
  'difference',
  'color',
  'luminosity',
]);
const VALID_INFLUENCE_MODES = new Set(['all_below', 'selected', 'exclude']);
const VALID_MASK_SHAPES = new Set(['rectangle', 'ellipse', 'bezier']);
const VALID_COLOR_SPACES = new Set(['rec709', 'srgb', 'rec2020', 'aces_cct']);
const VALID_POWER_WINDOW_SHAPES = new Set(['ellipse', 'rectangle']);
const VALID_TONE_MAP_MODES = new Set(['clip', 'soft_rolloff']);
const VALID_TEXT_ALIGNS = new Set(['left', 'center', 'right']);
const VALID_FONT_FAMILIES = new Set(['Sans', 'Sans Bold', 'Mono']);
const VALID_KINETIC_PRESETS = new Set(['none', 'bounce', 'slide-up', 'typewriter']);
const VALID_TRANSITION_TYPES = new Set([
  'none',
  'fade',
  'dissolve',
  'wipeleft',
  'wiperight',
  'slideleft',
  'slideright',
  'slideup',
  'slidedown',
]);
const VALID_SHADER_MODES_3D = new Set<ShaderMode3D>(['pbr', 'cel', 'specular']);
const VALID_MODEL_SOURCES_3D = new Set<Scene3DState['activeModelSource']>([
  'procedural_vehicle',
  'uploaded',
  'image_relief',
]);
const VALID_NODE_KINDS = new Set<CompositorNodeKind>(
  Object.keys(OPERATOR_REGISTRY) as CompositorNodeKind[]
);

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function createFallbackScene3DState(): Scene3DState {
  return {
    activeModelSource: 'procedural_vehicle',
    modelName: 'Prototipo Vehículo GT',
    shaderMode: 'pbr',
    rotationY: 0.4,
    scale: 1,
    explodeAmount: 0,
    lightIntensity: 1.4,
    outlineWidth: 0.03,
    backgroundHex: '#0F131C',
    reliefDepth: 0.4,
  };
}

export function classifyExtension(ext: string): MediaKind | null {
  const lower = ext.toLowerCase();
  if (ALLOWED_VIDEO_EXTENSIONS.has(lower)) return 'video';
  if (ALLOWED_AUDIO_EXTENSIONS.has(lower)) return 'audio';
  if (ALLOWED_IMAGE_EXTENSIONS.has(lower)) return 'image';
  return null;
}

export function isValidProjectId(id: string): boolean {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{3,64}$/.test(id);
}

export function isValidEntityId(id: unknown): id is string {
  return typeof id === 'string' && id.trim().length > 0 && id.length <= 128 && !/[\0\r\n]/.test(id);
}

export function isSafeProjectRelativePath(
  relPath: unknown,
  allowedPrefix?: string
): relPath is string {
  if (typeof relPath !== 'string' || relPath.length === 0 || relPath.length > 512) {
    return false;
  }
  if (/[\0\r\n\\]/.test(relPath) || relPath.startsWith('/')) {
    return false;
  }
  const parts = relPath.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) {
    return false;
  }
  if (allowedPrefix && !relPath.startsWith(allowedPrefix)) {
    return false;
  }
  return true;
}

export function sanitizeFilename(rawName: string): string {
  const base = rawName.split(/[\\/]/).pop() ?? 'archivo';
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '');
  return cleaned.length > 0 ? cleaned.slice(0, 120) : 'archivo';
}

export function parseSemver(
  version: string
): { major: number; minor: number; patch: number } | null {
  if (typeof version !== 'string') return null;
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

export function parseSemverMajor(version: string): number | null {
  return parseSemver(version)?.major ?? null;
}

function isFiniteInRange(val: unknown, min: number, max: number): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val >= min && val <= max;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function validateCurvePoints(points: unknown, maxPts = 24): boolean {
  if (!Array.isArray(points) || points.length < 2 || points.length > maxPts) return false;
  let prevX = -1;
  for (const pt of points) {
    if (!isPlainObject(pt) || !isFiniteInRange(pt.x, 0, 1) || !isFiniteInRange(pt.y, 0, 1)) {
      return false;
    }
    if (pt.x < prevX) {
      return false;
    }
    prevX = pt.x;
  }
  return true;
}

function validateProColorGradingObject(raw: unknown, clipId: string): string | null {
  if (!isPlainObject(raw)) {
    return `proGrading inválido en clip ${clipId}.`;
  }
  if (typeof raw.enabled !== 'boolean') {
    return `proGrading.enabled inválido en clip ${clipId}.`;
  }
  // Wheels
  if (!isPlainObject(raw.wheels)) {
    return `proGrading.wheels inválido en clip ${clipId}.`;
  }
  for (const key of ['lift', 'gamma', 'gain', 'offset']) {
    const w = raw.wheels[key];
    if (
      !isPlainObject(w) ||
      !isFiniteInRange(w.r, -1, 1) ||
      !isFiniteInRange(w.g, -1, 1) ||
      !isFiniteInRange(w.b, -1, 1) ||
      !isFiniteInRange(w.master, -1, 1)
    ) {
      return `proGrading.wheels.${key} fuera de rango en clip ${clipId}.`;
    }
  }
  // HDR Zones
  if (!isPlainObject(raw.hdrZones) || typeof raw.hdrZones.enabled !== 'boolean') {
    return `proGrading.hdrZones inválido en clip ${clipId}.`;
  }
  if (
    !isFiniteInRange(raw.hdrZones.shadowPivot, 0.05, 0.5) ||
    !isFiniteInRange(raw.hdrZones.highlightPivot, 0.5, 0.95)
  ) {
    return `proGrading.hdrZones pivotes fuera de rango en clip ${clipId}.`;
  }
  for (const zKey of ['shadows', 'midtones', 'highlights']) {
    const z = raw.hdrZones[zKey];
    if (
      !isPlainObject(z) ||
      !isFiniteInRange(z.r, -1, 1) ||
      !isFiniteInRange(z.g, -1, 1) ||
      !isFiniteInRange(z.b, -1, 1) ||
      !isFiniteInRange(z.exposure, -2, 2)
    ) {
      return `proGrading.hdrZones.${zKey} fuera de rango en clip ${clipId}.`;
    }
  }
  // Curves
  if (!isPlainObject(raw.curves) || typeof raw.curves.enabled !== 'boolean') {
    return `proGrading.curves inválido en clip ${clipId}.`;
  }
  for (const cKey of [
    'master',
    'red',
    'green',
    'blue',
    'hueVsHue',
    'hueVsSat',
    'hueVsLum',
    'lumVsSat',
  ]) {
    if (!validateCurvePoints(raw.curves[cKey])) {
      return `proGrading.curves.${cKey} inválido en clip ${clipId}.`;
    }
  }
  // RGB Mixer
  if (
    !isPlainObject(raw.rgbMixer) ||
    typeof raw.rgbMixer.enabled !== 'boolean' ||
    typeof raw.rgbMixer.preserveLuminance !== 'boolean'
  ) {
    return `proGrading.rgbMixer inválido en clip ${clipId}.`;
  }
  for (const mKey of ['rr', 'rg', 'rb', 'gr', 'gg', 'gb', 'br', 'bg', 'bb']) {
    if (!isFiniteInRange(raw.rgbMixer[mKey], -2, 2)) {
      return `proGrading.rgbMixer.${mKey} fuera de rango en clip ${clipId}.`;
    }
  }
  // Qualifier
  if (
    !isPlainObject(raw.qualifier) ||
    typeof raw.qualifier.enabled !== 'boolean' ||
    typeof raw.qualifier.invert !== 'boolean' ||
    !isFiniteInRange(raw.qualifier.hueCenter, 0, 360) ||
    !isFiniteInRange(raw.qualifier.hueWidth, 5, 180) ||
    !isFiniteInRange(raw.qualifier.satMin, 0, 1) ||
    !isFiniteInRange(raw.qualifier.satMax, 0, 1) ||
    !isFiniteInRange(raw.qualifier.lumMin, 0, 1) ||
    !isFiniteInRange(raw.qualifier.lumMax, 0, 1) ||
    !isFiniteInRange(raw.qualifier.softness, 0.01, 0.5) ||
    !isFiniteInRange(raw.qualifier.hueShiftDeg, -180, 180) ||
    !isFiniteInRange(raw.qualifier.saturation, 0, 2.5) ||
    !isFiniteInRange(raw.qualifier.brightness, -0.5, 0.5) ||
    !isFiniteInRange(raw.qualifier.tintR, -0.5, 0.5) ||
    !isFiniteInRange(raw.qualifier.tintG, -0.5, 0.5) ||
    !isFiniteInRange(raw.qualifier.tintB, -0.5, 0.5)
  ) {
    return `proGrading.qualifier inválido en clip ${clipId}.`;
  }
  // Power Window
  if (
    !isPlainObject(raw.powerWindow) ||
    typeof raw.powerWindow.enabled !== 'boolean' ||
    typeof raw.powerWindow.invert !== 'boolean' ||
    !VALID_POWER_WINDOW_SHAPES.has(String(raw.powerWindow.shape)) ||
    !isFiniteInRange(raw.powerWindow.x, -0.5, 1.5) ||
    !isFiniteInRange(raw.powerWindow.y, -0.5, 1.5) ||
    !isFiniteInRange(raw.powerWindow.width, 0.05, 1.5) ||
    !isFiniteInRange(raw.powerWindow.height, 0.05, 1.5) ||
    !isFiniteInRange(raw.powerWindow.rotationDeg, -180, 180) ||
    !isFiniteInRange(raw.powerWindow.feather, 0, 0.5)
  ) {
    return `proGrading.powerWindow inválido en clip ${clipId}.`;
  }
  if (raw.powerWindow.trackLink !== undefined) {
    const pwLinkErr = validateTrackParentingLinkRecord(
      raw.powerWindow.trackLink,
      `proGrading.powerWindow en clip ${clipId}`
    );
    if (pwLinkErr) return pwLinkErr;
  }
  // Color Space Transform
  if (
    !isPlainObject(raw.colorSpace) ||
    typeof raw.colorSpace.enabled !== 'boolean' ||
    !VALID_COLOR_SPACES.has(String(raw.colorSpace.inputSpace)) ||
    !VALID_COLOR_SPACES.has(String(raw.colorSpace.outputSpace)) ||
    !VALID_TONE_MAP_MODES.has(String(raw.colorSpace.toneMapMode))
  ) {
    return `proGrading.colorSpace inválido en clip ${clipId}.`;
  }
  return null;
}

const VALID_TRACK_MODES = new Set(['point', 'planar']);
const VALID_TRACK_STATUSES = new Set(['ok', 'degraded', 'lost']);
const VALID_TRACK_FAILURE_REASONS = new Set([
  'none',
  'low_confidence',
  'high_reprojection_error',
  'insufficient_inliers',
  'out_of_bounds',
  'low_texture',
]);

function validateTrackParentingLinkRecord(raw: unknown, contextLabel: string): string | null {
  if (!isPlainObject(raw)) {
    return `trackLink malformado en ${contextLabel}.`;
  }
  if (
    !isValidEntityId(raw.trackId) ||
    typeof raw.enabled !== 'boolean' ||
    typeof raw.applyPosition !== 'boolean' ||
    typeof raw.applyScale !== 'boolean' ||
    typeof raw.applyRotation !== 'boolean' ||
    (raw.applyPerspective !== undefined && typeof raw.applyPerspective !== 'boolean') ||
    (raw.offsetX !== undefined && !isFiniteInRange(raw.offsetX, -4, 4)) ||
    (raw.offsetY !== undefined && !isFiniteInRange(raw.offsetY, -4, 4)) ||
    (raw.offsetRotationDeg !== undefined && !isFiniteInRange(raw.offsetRotationDeg, -3600, 3600)) ||
    (raw.scaleMultiplier !== undefined && !isFiniteInRange(raw.scaleMultiplier, 0.05, 10))
  ) {
    return `trackLink con parámetros inválidos en ${contextLabel}.`;
  }
  return null;
}

function validateLayerMaskRecord(raw: unknown, contextLabel: string): string | null {
  if (!isPlainObject(raw)) {
    return `Máscara inválida en ${contextLabel}.`;
  }
  if (
    typeof raw.enabled !== 'boolean' ||
    typeof raw.invert !== 'boolean' ||
    typeof raw.shape !== 'string' ||
    !VALID_MASK_SHAPES.has(raw.shape) ||
    !isFiniteInRange(raw.x, 0, 1) ||
    !isFiniteInRange(raw.y, 0, 1) ||
    !isFiniteInRange(raw.width, 0.05, 1) ||
    !isFiniteInRange(raw.height, 0.05, 1) ||
    (raw.rotationDeg !== undefined && !isFiniteInRange(raw.rotationDeg, -3600, 3600)) ||
    !isFiniteInRange(raw.feather, 0, 0.4)
  ) {
    return `Parámetros de máscara inválidos en ${contextLabel}.`;
  }
  if (raw.points !== undefined) {
    if (!Array.isArray(raw.points) || raw.points.length < 3 || raw.points.length > 128) {
      return `Puntos Bézier de máscara inválidos en ${contextLabel} (mínimo 3 puntos).`;
    }
    for (const pt of raw.points) {
      if (
        !isPlainObject(pt) ||
        !isFiniteInRange(pt.x, 0, 1) ||
        !isFiniteInRange(pt.y, 0, 1) ||
        (pt.handleInX !== undefined && !isFiniteInRange(pt.handleInX, -0.5, 1.5)) ||
        (pt.handleInY !== undefined && !isFiniteInRange(pt.handleInY, -0.5, 1.5)) ||
        (pt.handleOutX !== undefined && !isFiniteInRange(pt.handleOutX, -0.5, 1.5)) ||
        (pt.handleOutY !== undefined && !isFiniteInRange(pt.handleOutY, -0.5, 1.5))
      ) {
        return `Punto Bézier malformado en máscara de ${contextLabel}.`;
      }
    }
  }
  if (raw.keyframes !== undefined) {
    if (!Array.isArray(raw.keyframes)) {
      return `Keyframes de máscara inválidos en ${contextLabel}.`;
    }
    for (const mkf of raw.keyframes) {
      if (
        !isPlainObject(mkf) ||
        !isValidEntityId(mkf.id) ||
        !isFiniteInRange(mkf.timeSec, 0, 86400) ||
        !isFiniteInRange(mkf.x, 0, 1) ||
        !isFiniteInRange(mkf.y, 0, 1) ||
        !isFiniteInRange(mkf.width, 0.05, 1) ||
        !isFiniteInRange(mkf.height, 0.05, 1) ||
        (mkf.rotationDeg !== undefined && !isFiniteInRange(mkf.rotationDeg, -3600, 3600)) ||
        !isFiniteInRange(mkf.feather, 0, 0.4) ||
        typeof mkf.easing !== 'string' ||
        !VALID_EASINGS.has(mkf.easing)
      ) {
        return `Keyframe de máscara inválido en ${contextLabel}.`;
      }
      if (mkf.points !== undefined) {
        if (!Array.isArray(mkf.points) || mkf.points.length < 3 || mkf.points.length > 128) {
          return `Puntos Bézier de keyframe de máscara inválidos en ${contextLabel}.`;
        }
        for (const pt of mkf.points) {
          if (
            !isPlainObject(pt) ||
            !isFiniteInRange(pt.x, 0, 1) ||
            !isFiniteInRange(pt.y, 0, 1) ||
            (pt.handleInX !== undefined && !isFiniteInRange(pt.handleInX, -0.5, 1.5)) ||
            (pt.handleInY !== undefined && !isFiniteInRange(pt.handleInY, -0.5, 1.5)) ||
            (pt.handleOutX !== undefined && !isFiniteInRange(pt.handleOutX, -0.5, 1.5)) ||
            (pt.handleOutY !== undefined && !isFiniteInRange(pt.handleOutY, -0.5, 1.5))
          ) {
            return `Punto Bézier malformado en keyframe de máscara de ${contextLabel}.`;
          }
        }
      }
    }
  }
  if (raw.trackLink !== undefined) {
    const linkErr = validateTrackParentingLinkRecord(raw.trackLink, `máscara de ${contextLabel}`);
    if (linkErr) return linkErr;
  }
  return null;
}

function validateMotionTracksArray(raw: unknown): string | null {
  if (!Array.isArray(raw)) {
    return 'motionTracks debe ser un arreglo.';
  }
  const seenIds = new Set<string>();
  for (const item of raw) {
    if (!isPlainObject(item)) {
      return 'MotionTrack malformado.';
    }
    if (
      !isValidEntityId(item.id) ||
      typeof item.name !== 'string' ||
      item.name.trim().length === 0 ||
      item.name.length > 120 ||
      !isValidEntityId(item.sourceClipId) ||
      !VALID_TRACK_MODES.has(String(item.mode)) ||
      !isFiniteInRange(item.referenceTimeSec, 0, 86400) ||
      !isFiniteInRange(item.searchRadiusNorm, 0.01, 0.5) ||
      !isPlainObject(item.referenceBox) ||
      !isFiniteInRange(item.referenceBox.x, 0, 1) ||
      !isFiniteInRange(item.referenceBox.y, 0, 1) ||
      !isFiniteInRange(item.referenceBox.width, 0.01, 1) ||
      !isFiniteInRange(item.referenceBox.height, 0.01, 1) ||
      !Array.isArray(item.keyframes) ||
      item.keyframes.length === 0 ||
      item.keyframes.length > 3600
    ) {
      return `MotionTrack inválido (${String(item.id ?? 'sin id')}).`;
    }
    if (seenIds.has(item.id)) {
      return `ID de MotionTrack duplicado: ${item.id}`;
    }
    seenIds.add(item.id);

    if (item.referenceQuad !== undefined) {
      if (
        !Array.isArray(item.referenceQuad) ||
        item.referenceQuad.length !== 4 ||
        !item.referenceQuad.every(
          (p) => isPlainObject(p) && isFiniteInRange(p.x, -1, 2) && isFiniteInRange(p.y, -1, 2)
        )
      ) {
        return `referenceQuad inválido en MotionTrack ${item.id}.`;
      }
    }

    for (const kf of item.keyframes) {
      if (
        !isPlainObject(kf) ||
        !isFiniteInRange(kf.timeSec, 0, 86400) ||
        !isFiniteInRange(kf.x, -1, 2) ||
        !isFiniteInRange(kf.y, -1, 2) ||
        !isFiniteInRange(kf.scale, 0.05, 10) ||
        !isFiniteInRange(kf.rotationDeg, -3600, 3600) ||
        !isFiniteInRange(kf.confidence, 0, 1) ||
        !isFiniteInRange(kf.reprojectionErrorPx, 0, 10000) ||
        (kf.inlierRatio !== undefined && !isFiniteInRange(kf.inlierRatio, 0, 1)) ||
        (kf.isManualAnchor !== undefined && typeof kf.isManualAnchor !== 'boolean') ||
        !VALID_TRACK_STATUSES.has(String(kf.status)) ||
        (kf.failureReason !== undefined &&
          !VALID_TRACK_FAILURE_REASONS.has(String(kf.failureReason)))
      ) {
        return `Keyframe de MotionTrack inválido en ${item.id}.`;
      }
      if (kf.quad !== undefined) {
        if (
          !Array.isArray(kf.quad) ||
          kf.quad.length !== 4 ||
          !kf.quad.every(
            (p) => isPlainObject(p) && isFiniteInRange(p.x, -2, 3) && isFiniteInRange(p.y, -2, 3)
          )
        ) {
          return `Quad de keyframe inválido en MotionTrack ${item.id}.`;
        }
      }
      if (kf.homography !== undefined) {
        if (
          !Array.isArray(kf.homography) ||
          kf.homography.length !== 9 ||
          !kf.homography.every((n) => typeof n === 'number' && Number.isFinite(n))
        ) {
          return `Matriz homography inválida en MotionTrack ${item.id}.`;
        }
      }
    }
  }
  return null;
}

function validateScene3DObject(
  raw: unknown,
  mediaIds: Set<string>
): { ok: true; scene3d: Scene3DState } | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'La configuración scene3d debe ser un objeto válido.' };
  }
  if (
    typeof raw.activeModelSource !== 'string' ||
    !VALID_MODEL_SOURCES_3D.has(raw.activeModelSource as Scene3DState['activeModelSource'])
  ) {
    return { ok: false, error: 'Origen de modelo 3D inválido en scene3d.' };
  }
  if (typeof raw.modelName !== 'string' || raw.modelName.trim().length === 0 || raw.modelName.length > 200) {
    return { ok: false, error: 'Nombre de modelo 3D inválido en scene3d.' };
  }
  if (
    typeof raw.shaderMode !== 'string' ||
    !VALID_SHADER_MODES_3D.has(raw.shaderMode as ShaderMode3D)
  ) {
    return { ok: false, error: 'Modo de shader 3D inválido en scene3d.' };
  }
  if (
    !isFiniteInRange(raw.rotationY, -100, 100) ||
    !isFiniteInRange(raw.scale, 0.05, 20) ||
    !isFiniteInRange(raw.explodeAmount, 0, 5) ||
    !isFiniteInRange(raw.lightIntensity, 0, 20) ||
    !isFiniteInRange(raw.outlineWidth, 0, 1) ||
    !isFiniteInRange(raw.reliefDepth, 0, 5)
  ) {
    return { ok: false, error: 'Parámetros numéricos fuera de rango en scene3d.' };
  }
  if (typeof raw.backgroundHex !== 'string' || !HEX_COLOR_RE.test(raw.backgroundHex)) {
    return { ok: false, error: 'Color de fondo hexadecimal inválido en scene3d.' };
  }
  if (raw.sourceImageMediaId !== undefined) {
    if (!isValidEntityId(raw.sourceImageMediaId) || !mediaIds.has(raw.sourceImageMediaId)) {
      return {
        ok: false,
        error: 'scene3d.sourceImageMediaId referencia un recurso inexistente.',
      };
    }
  }

  if (raw.transparentBackground !== undefined && typeof raw.transparentBackground !== 'boolean') {
    return { ok: false, error: 'transparentBackground inválido en scene3d.' };
  }
  if (
    raw.animRotationSpeedRadPerSec !== undefined &&
    !isFiniteInRange(raw.animRotationSpeedRadPerSec, -50, 50)
  ) {
    return { ok: false, error: 'animRotationSpeedRadPerSec fuera de rango en scene3d.' };
  }

  return {
    ok: true,
    scene3d: {
      activeModelSource: raw.activeModelSource as Scene3DState['activeModelSource'],
      modelName: raw.modelName,
      shaderMode: raw.shaderMode as ShaderMode3D,
      rotationY: raw.rotationY,
      scale: raw.scale,
      explodeAmount: raw.explodeAmount,
      lightIntensity: raw.lightIntensity,
      outlineWidth: raw.outlineWidth,
      backgroundHex: raw.backgroundHex,
      reliefDepth: raw.reliefDepth,
      sourceImageMediaId:
        typeof raw.sourceImageMediaId === 'string' ? raw.sourceImageMediaId : undefined,
      ...(typeof raw.transparentBackground === 'boolean'
        ? { transparentBackground: raw.transparentBackground }
        : {}),
      ...(typeof raw.animRotationSpeedRadPerSec === 'number'
        ? { animRotationSpeedRadPerSec: raw.animRotationSpeedRadPerSec }
        : {}),
    },
  };
}

function validateKeyframeBezierExtras(kf: Record<string, unknown>, contextLabel: string): string | null {
  if (kf.interpolationIn !== undefined && !VALID_INTERP_MODES.has(String(kf.interpolationIn))) {
    return `interpolationIn inválido en ${contextLabel}.`;
  }
  if (kf.interpolationOut !== undefined && !VALID_INTERP_MODES.has(String(kf.interpolationOut))) {
    return `interpolationOut inválido en ${contextLabel}.`;
  }
  if (kf.tangents !== undefined) {
    if (!isPlainObject(kf.tangents)) {
      return `tangents malformado en ${contextLabel}.`;
    }
    const tg = kf.tangents;
    if (
      !isFiniteInRange(tg.inX, 0, 1) ||
      !isFiniteInRange(tg.inY, -5, 6) ||
      !isFiniteInRange(tg.outX, 0, 1) ||
      !isFiniteInRange(tg.outY, -5, 6) ||
      (tg.tangentMode !== undefined && !VALID_TANGENT_MODES.has(String(tg.tangentMode)))
    ) {
      return `Tangentes Bézier fuera de rango en ${contextLabel}.`;
    }
  }
  return null;
}

function validateShapeItemRecord(raw: unknown, contextLabel: string, depth = 0): string | null {
  if (depth > 8) return `Profundidad excesiva de grupos vectoriales en ${contextLabel}.`;
  if (!isPlainObject(raw)) return `Forma vectorial malformada en ${contextLabel}.`;
  if (
    !isValidEntityId(raw.id) ||
    typeof raw.name !== 'string' ||
    raw.name.length > 120 ||
    typeof raw.kind !== 'string' ||
    !VALID_SHAPE_KINDS.has(raw.kind) ||
    typeof raw.enabled !== 'boolean'
  ) {
    return `Metadatos de forma inválidos en ${contextLabel}.`;
  }
  if (!isPlainObject(raw.transform)) {
    return `Transformación faltante en forma ${raw.id} de ${contextLabel}.`;
  }
  const tf = raw.transform;
  if (
    !isFiniteInRange(tf.anchorX, -5, 5) ||
    !isFiniteInRange(tf.anchorY, -5, 5) ||
    !isFiniteInRange(tf.positionX, -5, 5) ||
    !isFiniteInRange(tf.positionY, -5, 5) ||
    !isFiniteInRange(tf.scaleX, -20, 20) ||
    !isFiniteInRange(tf.scaleY, -20, 20) ||
    !isFiniteInRange(tf.rotationDeg, -3600, 3600) ||
    !isFiniteInRange(tf.opacity, 0, 1)
  ) {
    return `Transformación inválida en forma ${raw.id} de ${contextLabel}.`;
  }
  if (!isPlainObject(raw.fill) || typeof raw.fill.enabled !== 'boolean') {
    return `Fill inválido en forma ${raw.id} de ${contextLabel}.`;
  }
  if (
    (raw.fill.type !== 'solid' && raw.fill.type !== 'gradient') ||
    typeof raw.fill.color !== 'string' ||
    !HEX_COLOR_RE.test(raw.fill.color) ||
    !isFiniteInRange(raw.fill.opacity, 0, 1) ||
    !VALID_FILL_RULES.has(String(raw.fill.fillRule))
  ) {
    return `Propiedades de fill inválidas en forma ${raw.id} de ${contextLabel}.`;
  }
  if (!isPlainObject(raw.stroke) || typeof raw.stroke.enabled !== 'boolean') {
    return `Stroke inválido en forma ${raw.id} de ${contextLabel}.`;
  }
  if (
    typeof raw.stroke.color !== 'string' ||
    !HEX_COLOR_RE.test(raw.stroke.color) ||
    !isFiniteInRange(raw.stroke.width, 0, 400) ||
    !isFiniteInRange(raw.stroke.opacity, 0, 1) ||
    !VALID_LINE_CAPS.has(String(raw.stroke.lineCap)) ||
    !VALID_LINE_JOINS.has(String(raw.stroke.lineJoin)) ||
    !isFiniteInRange(raw.stroke.miterLimit, 1, 50)
  ) {
    return `Propiedades de stroke inválidas en forma ${raw.id} de ${contextLabel}.`;
  }
  if (raw.stroke.dashes !== undefined) {
    if (
      !Array.isArray(raw.stroke.dashes) ||
      raw.stroke.dashes.length > 16 ||
      !raw.stroke.dashes.every((d) => isFiniteInRange(d, 0.5, 500))
    ) {
      return `Patrón de guiones (dashes) inválido en forma ${raw.id}.`;
    }
  }
  if (!Array.isArray(raw.modifiers) || raw.modifiers.length > 16) {
    return `Modificadores inválidos en forma ${raw.id} de ${contextLabel}.`;
  }
  for (const mod of raw.modifiers) {
    if (!isPlainObject(mod) || typeof mod.enabled !== 'boolean' || typeof mod.type !== 'string') {
      return `Modificador malformado en forma ${raw.id}.`;
    }
    if (mod.type === 'trimPaths') {
      if (
        !isFiniteInRange(mod.start, 0, 1) ||
        !isFiniteInRange(mod.end, 0, 1) ||
        !isFiniteInRange(mod.offset, -100, 100)
      ) {
        return `trimPaths fuera de rango en forma ${raw.id}.`;
      }
      if (mod.keyframes !== undefined) {
        if (!Array.isArray(mod.keyframes) || mod.keyframes.length > 256) {
          return `trimPaths.keyframes inválido en forma ${raw.id}.`;
        }
        for (const tkf of mod.keyframes) {
          if (
            !isPlainObject(tkf) ||
            !isFiniteInRange(tkf.timeSec, 0, 86400) ||
            !isFiniteInRange(tkf.start, 0, 1) ||
            !isFiniteInRange(tkf.end, 0, 1) ||
            !isFiniteInRange(tkf.offset, -100, 100)
          ) {
            return `Keyframe trimPaths inválido en forma ${raw.id}.`;
          }
          const bezErr = validateKeyframeBezierExtras(tkf, `trimPaths de ${raw.id}`);
          if (bezErr) return bezErr;
        }
      }
    } else if (mod.type === 'roundCorners') {
      if (!isFiniteInRange(mod.radius, 0, 0.5)) {
        return `roundCorners.radius fuera de rango en forma ${raw.id}.`;
      }
    } else if (mod.type === 'repeater') {
      if (
        !isFiniteInRange(mod.copies, 1, 64) ||
        !isFiniteInRange(mod.offsetX, -5, 5) ||
        !isFiniteInRange(mod.offsetY, -5, 5) ||
        !isFiniteInRange(mod.scaleX, 0.05, 10) ||
        !isFiniteInRange(mod.scaleY, 0.05, 10) ||
        !isFiniteInRange(mod.rotationDeg, -3600, 3600) ||
        !isFiniteInRange(mod.startOpacity, 0, 1) ||
        !isFiniteInRange(mod.endOpacity, 0, 1)
      ) {
        return `repeater fuera de rango en forma ${raw.id}.`;
      }
    } else if (mod.type === 'mergePaths') {
      if (!VALID_MERGE_MODES.has(String(mod.mode))) {
        return `mergePaths.mode inválido en forma ${raw.id}.`;
      }
    } else {
      return `Tipo de modificador desconocido en forma ${raw.id}: ${mod.type}`;
    }
  }
  if (raw.kind === 'path' && raw.path !== undefined) {
    if (
      !isPlainObject(raw.path) ||
      typeof raw.path.closed !== 'boolean' ||
      !Array.isArray(raw.path.vertices) ||
      raw.path.vertices.length < 2 ||
      raw.path.vertices.length > 256
    ) {
      return `Path inválido en forma ${raw.id}.`;
    }
    for (const v of raw.path.vertices) {
      if (
        !isPlainObject(v) ||
        !isFiniteInRange(v.x, -10, 10) ||
        !isFiniteInRange(v.y, -10, 10) ||
        !isFiniteInRange(v.inTangentX, -10, 10) ||
        !isFiniteInRange(v.inTangentY, -10, 10) ||
        !isFiniteInRange(v.outTangentX, -10, 10) ||
        !isFiniteInRange(v.outTangentY, -10, 10)
      ) {
        return `Vértice Bézier inválido en forma ${raw.id}.`;
      }
    }
  }
  if (raw.kind === 'group' && raw.children !== undefined) {
    if (!Array.isArray(raw.children) || raw.children.length > 32) {
      return `Hijos de grupo inválidos en forma ${raw.id}.`;
    }
    for (const child of raw.children) {
      const childErr = validateShapeItemRecord(child, contextLabel, depth + 1);
      if (childErr) return childErr;
    }
  }
  return null;
}

function validateShapeLayerConfigRecord(raw: unknown, contextLabel: string): string | null {
  if (!isPlainObject(raw) || !Array.isArray(raw.shapes) || raw.shapes.length > 64) {
    return `shapeLayer malformado en ${contextLabel}.`;
  }
  if (raw.blendMode !== undefined && !VALID_BLEND_MODES.has(String(raw.blendMode))) {
    return `shapeLayer.blendMode inválido en ${contextLabel}.`;
  }
  for (const item of raw.shapes) {
    const err = validateShapeItemRecord(item, contextLabel, 0);
    if (err) return err;
  }
  return null;
}

function validateNodeGraphObject(
  raw: unknown
): { ok: true; nodeGraph: NodeGraph } | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'La configuración nodeGraph debe ser un objeto válido.' };
  }
  if (typeof raw.enabled !== 'boolean') {
    return { ok: false, error: 'El campo nodeGraph.enabled debe ser booleano.' };
  }
  if (!Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) {
    return { ok: false, error: 'nodeGraph.nodes y nodeGraph.edges deben ser arreglos.' };
  }

  if (raw.version !== undefined && (typeof raw.version !== 'string' || raw.version.length > 32)) {
    return { ok: false, error: 'Campo version inválido en nodeGraph.' };
  }
  if (
    raw.cacheMemoryLimitMb !== undefined &&
    !isFiniteInRange(raw.cacheMemoryLimitMb, 4, 2048)
  ) {
    return {
      ok: false,
      error: 'El límite cacheMemoryLimitMb en nodeGraph debe estar entre 4 y 2048 MB.',
    };
  }

  const nodeIds = new Set<string>();
  const validNodes: CompositorNode[] = [];
  for (const item of raw.nodes) {
    if (!isPlainObject(item)) {
      return { ok: false, error: 'Nodo malformado en nodeGraph.' };
    }
    if (!isValidEntityId(item.id)) {
      return { ok: false, error: 'Nodo sin identificador válido en nodeGraph.' };
    }
    if (nodeIds.has(item.id)) {
      return { ok: false, error: `ID de nodo duplicado en nodeGraph: ${item.id}` };
    }
    nodeIds.add(item.id);

    if (typeof item.kind !== 'string' || !VALID_NODE_KINDS.has(item.kind as CompositorNodeKind)) {
      return { ok: false, error: `Tipo de nodo inválido en nodeGraph: ${String(item.kind)}` };
    }
    if (item.version !== undefined && (typeof item.version !== 'string' || item.version.length > 32)) {
      return { ok: false, error: `Versión de nodo inválida en nodeGraph (${item.id}).` };
    }
    if (typeof item.label !== 'string' || item.label.length > 120) {
      return { ok: false, error: `Etiqueta de nodo inválida en nodeGraph (${item.id}).` };
    }
    if (!isFiniteInRange(item.x, -50000, 50000) || !isFiniteInRange(item.y, -50000, 50000)) {
      return { ok: false, error: `Coordenadas inválidas en nodo ${item.id}.` };
    }
    if (item.enabled !== undefined && typeof item.enabled !== 'boolean') {
      return { ok: false, error: `El campo enabled debe ser booleano en nodo ${item.id}.` };
    }
    if (!isPlainObject(item.params)) {
      return { ok: false, error: `Parámetros inválidos en nodo ${item.id}.` };
    }
    for (const [pKey, pVal] of Object.entries(item.params)) {
      const validVal =
        typeof pVal === 'string' ||
        typeof pVal === 'boolean' ||
        (typeof pVal === 'number' && Number.isFinite(pVal));
      if (!validVal) {
        return {
          ok: false,
          error: `Parámetro "${pKey}" inválido en nodo ${item.id}.`,
        };
      }
    }

    let normalizedKeyframes: CompositorNode['keyframes'];
    if (item.keyframes !== undefined) {
      if (!Array.isArray(item.keyframes)) {
        return { ok: false, error: `Keyframes inválidos en nodo ${item.id}.` };
      }
      const parsedKfs: NonNullable<CompositorNode['keyframes']> = [];
      for (const kf of item.keyframes) {
        if (!isPlainObject(kf)) {
          return { ok: false, error: `Keyframe malformado en nodo ${item.id}.` };
        }
        if (!isValidEntityId(kf.id) || typeof kf.paramKey !== 'string' || kf.paramKey.trim() === '') {
          return { ok: false, error: `Keyframe sin id o paramKey válido en nodo ${item.id}.` };
        }
        if (
          !isFiniteInRange(kf.timeSec, 0, 86400) ||
          typeof kf.value !== 'number' ||
          !Number.isFinite(kf.value) ||
          typeof kf.easing !== 'string' ||
          !VALID_EASINGS.has(kf.easing)
        ) {
          return { ok: false, error: `Keyframe inválido (${kf.paramKey}) en nodo ${item.id}.` };
        }
        const bezNodeErr = validateKeyframeBezierExtras(kf, `keyframe ${kf.paramKey} en nodo ${item.id}`);
        if (bezNodeErr) {
          return { ok: false, error: bezNodeErr };
        }
        parsedKfs.push({
          ...(kf as unknown as NonNullable<CompositorNode['keyframes']>[number]),
          id: kf.id,
          paramKey: kf.paramKey,
          timeSec: kf.timeSec,
          value: kf.value,
          easing: kf.easing as NonNullable<CompositorNode['keyframes']>[number]['easing'],
        });
      }
      normalizedKeyframes = parsedKfs;
    }

    const builtNode: CompositorNode = {
      ...(item as unknown as CompositorNode),
      id: item.id,
      kind: item.kind as CompositorNodeKind,
      ...(typeof item.version === 'string' ? { version: item.version } : {}),
      label: item.label,
      x: item.x,
      y: item.y,
      ...(typeof item.enabled === 'boolean' ? { enabled: item.enabled } : {}),
      params: { ...(item.params as CompositorNode['params']) },
      ...(normalizedKeyframes ? { keyframes: normalizedKeyframes } : {}),
    };

    const kfErrors = validateNodeKeyframes(builtNode);
    if (kfErrors.length > 0) {
      return { ok: false, error: kfErrors[0] };
    }

    validNodes.push(builtNode);
  }

  const edgeIds = new Set<string>();
  const validEdges: CompositorEdge[] = [];
  for (const item of raw.edges) {
    if (!isPlainObject(item)) {
      return { ok: false, error: 'Conexión malformada en nodeGraph.' };
    }
    if (!isValidEntityId(item.id)) {
      return { ok: false, error: 'Conexión sin identificador válido en nodeGraph.' };
    }
    if (edgeIds.has(item.id)) {
      return { ok: false, error: `ID de conexión duplicado en nodeGraph: ${item.id}` };
    }
    edgeIds.add(item.id);

    if (
      !isValidEntityId(item.fromNodeId) ||
      !isValidEntityId(item.toNodeId) ||
      !nodeIds.has(item.fromNodeId) ||
      !nodeIds.has(item.toNodeId)
    ) {
      return {
        ok: false,
        error: `Conexión ${item.id} referencia un nodo inexistente en nodeGraph.`,
      };
    }
    if (item.fromNodeId === item.toNodeId) {
      return {
        ok: false,
        error: `Conexión ${item.id} forma un auto-bucle inválido en nodeGraph.`,
      };
    }
    if (
      typeof item.fromPort !== 'string' ||
      item.fromPort.trim().length === 0 ||
      typeof item.toPort !== 'string' ||
      item.toPort.trim().length === 0
    ) {
      return {
        ok: false,
        error: `Puertos inválidos en conexión ${item.id}.`,
      };
    }

    validEdges.push({
      ...(item as unknown as CompositorEdge),
      id: item.id,
      fromNodeId: item.fromNodeId,
      fromPort: item.fromPort,
      toNodeId: item.toNodeId,
      toPort: item.toPort,
    });
  }

  // Topological sort verifies the entire graph is strictly acyclic (DAG)
  const sorted = topologicalSortNodes(validNodes, validEdges);
  if (sorted.length !== validNodes.length) {
    return {
      ok: false,
      error: 'El grafo nodeGraph contiene un ciclo y no cumple con estructura acíclica (DAG).',
    };
  }

  const migratedGraph = migrateNodeGraph({
    ...(raw as unknown as NodeGraph),
    enabled: raw.enabled,
    ...(typeof raw.cacheMemoryLimitMb === 'number'
      ? { cacheMemoryLimitMb: raw.cacheMemoryLimitMb }
      : {}),
    nodes: validNodes,
    edges: validEdges,
  }).graph;

  return {
    ok: true,
    nodeGraph: migratedGraph,
  };
}

function validateAudioProcessingRecord(raw: unknown, ownerLabel: string): string | null {
  if (!isPlainObject(raw)) {
    return `audioProcessing inválido en ${ownerLabel}.`;
  }
  const ap = raw;
  if (
    (ap.pan !== undefined && !isFiniteInRange(ap.pan, -1, 1)) ||
    (ap.highPassHz !== undefined && !isFiniteInRange(ap.highPassHz, 0, 500)) ||
    (ap.eqLowDb !== undefined && !isFiniteInRange(ap.eqLowDb, -12, 12)) ||
    (ap.eqMidDb !== undefined && !isFiniteInRange(ap.eqMidDb, -12, 12)) ||
    (ap.eqHighDb !== undefined && !isFiniteInRange(ap.eqHighDb, -12, 12)) ||
    (ap.noiseGateEnabled !== undefined && typeof ap.noiseGateEnabled !== 'boolean') ||
    (ap.noiseGateThresholdDb !== undefined && !isFiniteInRange(ap.noiseGateThresholdDb, -80, -10)) ||
    (ap.noiseGateRangeDb !== undefined && !isFiniteInRange(ap.noiseGateRangeDb, -80, -3)) ||
    (ap.noiseGateAttackMs !== undefined && !isFiniteInRange(ap.noiseGateAttackMs, 1, 100)) ||
    (ap.noiseGateReleaseMs !== undefined && !isFiniteInRange(ap.noiseGateReleaseMs, 20, 1000)) ||
    (ap.denoise !== undefined && !isFiniteInRange(ap.denoise, 0, 1)) ||
    (ap.compressorEnabled !== undefined && typeof ap.compressorEnabled !== 'boolean') ||
    (ap.compressorThresholdDb !== undefined && !isFiniteInRange(ap.compressorThresholdDb, -40, -2)) ||
    (ap.compressorRatio !== undefined && !isFiniteInRange(ap.compressorRatio, 1.5, 12)) ||
    (ap.multibandEnabled !== undefined && typeof ap.multibandEnabled !== 'boolean') ||
    (ap.multibandLowCrossHz !== undefined && !isFiniteInRange(ap.multibandLowCrossHz, 80, 500)) ||
    (ap.multibandHighCrossHz !== undefined && !isFiniteInRange(ap.multibandHighCrossHz, 1500, 8000)) ||
    (ap.multibandLowThresholdDb !== undefined && !isFiniteInRange(ap.multibandLowThresholdDb, -40, -2)) ||
    (ap.multibandLowRatio !== undefined && !isFiniteInRange(ap.multibandLowRatio, 1.5, 12)) ||
    (ap.multibandMidThresholdDb !== undefined && !isFiniteInRange(ap.multibandMidThresholdDb, -40, -2)) ||
    (ap.multibandMidRatio !== undefined && !isFiniteInRange(ap.multibandMidRatio, 1.5, 12)) ||
    (ap.multibandHighThresholdDb !== undefined && !isFiniteInRange(ap.multibandHighThresholdDb, -40, -2)) ||
    (ap.multibandHighRatio !== undefined && !isFiniteInRange(ap.multibandHighRatio, 1.5, 12)) ||
    (ap.limiterEnabled !== undefined && typeof ap.limiterEnabled !== 'boolean') ||
    (ap.delayEnabled !== undefined && typeof ap.delayEnabled !== 'boolean') ||
    (ap.delayTimeMs !== undefined && !isFiniteInRange(ap.delayTimeMs, 20, 1000)) ||
    (ap.delayFeedback !== undefined && !isFiniteInRange(ap.delayFeedback, 0, 0.75)) ||
    (ap.delayMix !== undefined && !isFiniteInRange(ap.delayMix, 0, 1)) ||
    (ap.reverbEnabled !== undefined && typeof ap.reverbEnabled !== 'boolean') ||
    (ap.reverbRoomSize !== undefined && !isFiniteInRange(ap.reverbRoomSize, 0.1, 1)) ||
    (ap.reverbDecaySec !== undefined && !isFiniteInRange(ap.reverbDecaySec, 0.2, 4)) ||
    (ap.reverbMix !== undefined && !isFiniteInRange(ap.reverbMix, 0, 1)) ||
    (ap.normalizeEnabled !== undefined && typeof ap.normalizeEnabled !== 'boolean') ||
    (ap.normalizeTargetLufs !== undefined && !isFiniteInRange(ap.normalizeTargetLufs, -24, -9)) ||
    (ap.normalizeTruePeakDb !== undefined && !isFiniteInRange(ap.normalizeTruePeakDb, -3, -0.1)) ||
    (ap.normalizeGainDb !== undefined && !isFiniteInRange(ap.normalizeGainDb, -24, 24)) ||
    (ap.autoDucking !== undefined && typeof ap.autoDucking !== 'boolean') ||
    (ap.duckingThresholdDb !== undefined && !isFiniteInRange(ap.duckingThresholdDb, -50, -4)) ||
    (ap.duckingRatio !== undefined && !isFiniteInRange(ap.duckingRatio, 1.5, 20)) ||
    (ap.duckingAttackMs !== undefined && !isFiniteInRange(ap.duckingAttackMs, 1, 500)) ||
    (ap.duckingReleaseMs !== undefined && !isFiniteInRange(ap.duckingReleaseMs, 20, 2000))
  ) {
    return `Parámetros audioProcessing fuera de rango válido en ${ownerLabel}.`;
  }
  if (ap.parametricEqBands !== undefined) {
    if (!Array.isArray(ap.parametricEqBands) || ap.parametricEqBands.length > 6) {
      return `parametricEqBands inválido (máximo 6 bandas) en ${ownerLabel}.`;
    }
    for (const band of ap.parametricEqBands) {
      if (
        !isPlainObject(band) ||
        typeof band.id !== 'string' ||
        band.id.length === 0 ||
        typeof band.enabled !== 'boolean' ||
        !VALID_PARAMETRIC_EQ_TYPES.has(String(band.type)) ||
        !isFiniteInRange(band.frequencyHz, 20, 20000) ||
        !isFiniteInRange(band.gainDb, -18, 18) ||
        !isFiniteInRange(band.q, 0.3, 10)
      ) {
        return `Banda de EQ paramétrico inválida en audioProcessing de ${ownerLabel}.`;
      }
    }
  }
  return null;
}

export type ValidationResult =
  | { ok: true; project: NarrativeProject; migratedFrom?: string }
  | { ok: false; code: 'INVALID_JSON' | 'UNSUPPORTED_VERSION' | 'INVALID_SCHEMA'; error: string };

export function validateNarrativeProject(input: unknown): ValidationResult {
  if (!isPlainObject(input)) {
    return {
      ok: false,
      code: 'INVALID_JSON',
      error: 'El archivo de proyecto no contiene un objeto JSON válido.',
    };
  }

  const obj = input;

  if (typeof obj.formatVersion !== 'string') {
    return {
      ok: false,
      code: 'INVALID_SCHEMA',
      error: 'Falta el campo obligatorio formatVersion.',
    };
  }

  const semver = parseSemver(obj.formatVersion);
  if (!semver || semver.major > NARRATIVE_SUPPORTED_MAJOR || semver.major < 1) {
    return {
      ok: false,
      code: 'UNSUPPORTED_VERSION',
      error: `Versión de formato "${obj.formatVersion}" incompatible. Esta versión soporta formato 1.x.`,
    };
  }

  const isLegacy10x = semver.major === 1 && semver.minor === 0;

  if (typeof obj.id !== 'string' || !isValidProjectId(obj.id)) {
    return {
      ok: false,
      code: 'INVALID_SCHEMA',
      error: 'Identificador de proyecto inválido.',
    };
  }

  if (typeof obj.name !== 'string' || obj.name.trim().length === 0 || obj.name.length > 200) {
    return {
      ok: false,
      code: 'INVALID_SCHEMA',
      error: 'El proyecto debe tener un nombre válido.',
    };
  }

  if (obj.workMode !== undefined && !VALID_WORK_MODES.has(obj.workMode as WorkMode)) {
    return {
      ok: false,
      code: 'INVALID_SCHEMA',
      error: 'Modo de trabajo (workMode) inválido.',
    };
  }

  if (!isPlainObject(obj.settings)) {
    return {
      ok: false,
      code: 'INVALID_SCHEMA',
      error: 'Falta la configuración técnica (settings) del proyecto.',
    };
  }

  const s = obj.settings;
  if (
    !isFiniteInRange(s.width, 120, 7680) ||
    !isFiniteInRange(s.height, 120, 4320) ||
    !isFiniteInRange(s.fps, 1, 120)
  ) {
    return {
      ok: false,
      code: 'INVALID_SCHEMA',
      error: 'Parámetros de resolución o FPS fuera de rango permitido.',
    };
  }

  if (s.aspectRatio !== undefined && !VALID_ASPECT_RATIOS.has(String(s.aspectRatio))) {
    return {
      ok: false,
      code: 'INVALID_SCHEMA',
      error: 'Relación de aspecto inválida en settings.',
    };
  }

  if (s.sampleRate !== undefined && !isFiniteInRange(s.sampleRate, 8000, 192000)) {
    return {
      ok: false,
      code: 'INVALID_SCHEMA',
      error: 'Frecuencia de muestreo inválida en settings.',
    };
  }

  if (
    s.backgroundColor !== undefined &&
    (typeof s.backgroundColor !== 'string' || !HEX_COLOR_RE.test(s.backgroundColor))
  ) {
    return {
      ok: false,
      code: 'INVALID_SCHEMA',
      error: 'Color de fondo inválido en settings (se requiere formato hexadecimal #RRGGBB).',
    };
  }

  if (s.proxyResolution !== undefined && !VALID_PROXY_RES.has(String(s.proxyResolution))) {
    return {
      ok: false,
      code: 'INVALID_SCHEMA',
      error: 'Resolución de proxy inválida en settings.',
    };
  }

  if (s.proxyQuality !== undefined && !VALID_PROXY_QUALITY.has(String(s.proxyQuality))) {
    return {
      ok: false,
      code: 'INVALID_SCHEMA',
      error: 'Calidad de proxy inválida en settings.',
    };
  }

  if (s.useProxiesInPreview !== undefined && typeof s.useProxiesInPreview !== 'boolean') {
    return {
      ok: false,
      code: 'INVALID_SCHEMA',
      error: 'El parámetro useProxiesInPreview en settings debe ser booleano.',
    };
  }

  if (
    s.nodeCacheMemoryLimitMb !== undefined &&
    !isFiniteInRange(s.nodeCacheMemoryLimitMb, 4, 2048)
  ) {
    return {
      ok: false,
      code: 'INVALID_SCHEMA',
      error: 'El límite nodeCacheMemoryLimitMb en settings debe estar entre 4 y 2048 MB.',
    };
  }

  if (s.masterLimiterEnabled !== undefined && typeof s.masterLimiterEnabled !== 'boolean') {
    return {
      ok: false,
      code: 'INVALID_SCHEMA',
      error: 'El parámetro masterLimiterEnabled en settings debe ser booleano.',
    };
  }

  if (
    s.masterLimiterCeilingDb !== undefined &&
    !isFiniteInRange(s.masterLimiterCeilingDb, -6, -0.1)
  ) {
    return {
      ok: false,
      code: 'INVALID_SCHEMA',
      error: 'El techo masterLimiterCeilingDb en settings debe estar entre -6 y -0.1 dBFS.',
    };
  }

  if (s.previewQuality !== undefined && !VALID_PREVIEW_QUALITIES.has(String(s.previewQuality))) {
    return {
      ok: false,
      code: 'INVALID_SCHEMA',
      error: 'Calidad de previsualización (previewQuality) inválida en settings.',
    };
  }

  if (
    s.previewMemoryCacheMb !== undefined &&
    !isFiniteInRange(s.previewMemoryCacheMb, 4, 1024)
  ) {
    return {
      ok: false,
      code: 'INVALID_SCHEMA',
      error: 'El límite previewMemoryCacheMb en settings debe estar entre 4 y 1024 MB.',
    };
  }

  if (
    s.previewDiskCacheMb !== undefined &&
    !isFiniteInRange(s.previewDiskCacheMb, 8, 4096)
  ) {
    return {
      ok: false,
      code: 'INVALID_SCHEMA',
      error: 'El límite previewDiskCacheMb en settings debe estar entre 8 y 4096 MB.',
    };
  }

  if (
    s.previewDiskCacheEnabled !== undefined &&
    typeof s.previewDiskCacheEnabled !== 'boolean'
  ) {
    return {
      ok: false,
      code: 'INVALID_SCHEMA',
      error: 'El parámetro previewDiskCacheEnabled en settings debe ser booleano.',
    };
  }

  if (!Array.isArray(obj.media) || !Array.isArray(obj.tracks) || !Array.isArray(obj.clips)) {
    return {
      ok: false,
      code: 'INVALID_SCHEMA',
      error: 'Las colecciones media, tracks o clips no tienen formato de arreglo válido.',
    };
  }

  // Validate media assets & unique IDs
  const mediaIds = new Set<string>();
  for (const item of obj.media) {
    if (!isPlainObject(item)) {
      return { ok: false, code: 'INVALID_SCHEMA', error: 'Recurso multimedia malformado.' };
    }
    const m = item;
    if (!isValidEntityId(m.id)) {
      return { ok: false, code: 'INVALID_SCHEMA', error: 'Recurso multimedia sin id válido.' };
    }
    if (mediaIds.has(m.id)) {
      return { ok: false, code: 'INVALID_SCHEMA', error: `ID de media duplicado: ${m.id}` };
    }
    mediaIds.add(m.id);

    if (typeof m.kind !== 'string' || !VALID_MEDIA_KINDS.has(m.kind as MediaKind)) {
      return { ok: false, code: 'INVALID_SCHEMA', error: `Tipo de media inválido en ${m.id}.` };
    }
    if (!isSafeProjectRelativePath(m.relativePath, 'media/')) {
      return {
        ok: false,
        code: 'INVALID_SCHEMA',
        error: `Ruta relativa insegura o inválida en recurso ${m.id}.`,
      };
    }
    if (
      m.proxyRelativePath !== undefined &&
      !isSafeProjectRelativePath(m.proxyRelativePath, 'proxies/')
    ) {
      return {
        ok: false,
        code: 'INVALID_SCHEMA',
        error: `Ruta de proxy inválida en recurso ${m.id}.`,
      };
    }
    if (m.proxyStatus !== undefined && !VALID_PROXY_STATUS.has(String(m.proxyStatus))) {
      return {
        ok: false,
        code: 'INVALID_SCHEMA',
        error: `Estado de proxy inválido en recurso ${m.id}.`,
      };
    }
    if (
      m.thumbnailRelativePath !== undefined &&
      !isSafeProjectRelativePath(m.thumbnailRelativePath, 'thumbnails/')
    ) {
      return {
        ok: false,
        code: 'INVALID_SCHEMA',
        error: `Ruta de miniatura inválida en recurso ${m.id}.`,
      };
    }
    if (!isFiniteInRange(m.durationSec, 0, 86400) || !isFiniteInRange(m.sizeBytes, 0, 50_000_000_000)) {
      return {
        ok: false,
        code: 'INVALID_SCHEMA',
        error: `Duración o tamaño inválido en recurso ${m.id}.`,
      };
    }
    if (typeof m.hasVideo !== 'boolean' || typeof m.hasAudio !== 'boolean') {
      return {
        ok: false,
        code: 'INVALID_SCHEMA',
        error: `Flags hasVideo/hasAudio inválidos en recurso ${m.id}.`,
      };
    }
  }

  // Validate tracks & unique IDs
  const trackIds = new Set<string>();
  const normalizedTracks: NarrativeProject['tracks'] = [];
  for (let idx = 0; idx < obj.tracks.length; idx++) {
    const track = obj.tracks[idx];
    if (!isPlainObject(track)) {
      return { ok: false, code: 'INVALID_SCHEMA', error: 'Pista malformada en el proyecto.' };
    }
    const t = track;
    if (!isValidEntityId(t.id) || typeof t.type !== 'string' || !VALID_TRACK_TYPES.has(t.type as TrackType)) {
      return { ok: false, code: 'INVALID_SCHEMA', error: 'Pista sin id o tipo válido.' };
    }
    if (typeof t.name !== 'string' || t.name.trim().length === 0 || t.name.length > 120) {
      return { ok: false, code: 'INVALID_SCHEMA', error: `Nombre inválido en pista ${t.id}.` };
    }
    if (trackIds.has(t.id)) {
      return { ok: false, code: 'INVALID_SCHEMA', error: `ID de pista duplicado: ${t.id}` };
    }
    trackIds.add(t.id);

    if (t.order !== undefined && !isFiniteInRange(t.order, 0, 1000)) {
      return { ok: false, code: 'INVALID_SCHEMA', error: `Orden inválido en pista ${t.id}.` };
    }
    if (t.volume !== undefined && !isFiniteInRange(t.volume, 0, 2)) {
      return { ok: false, code: 'INVALID_SCHEMA', error: `Volumen fuera de rango [0..2] en pista ${t.id}.` };
    }
    if (t.pan !== undefined && !isFiniteInRange(t.pan, -1, 1)) {
      return { ok: false, code: 'INVALID_SCHEMA', error: `Panorámica fuera de rango [-1..1] en pista ${t.id}.` };
    }
    if (t.busId !== undefined && !isValidEntityId(t.busId)) {
      return { ok: false, code: 'INVALID_SCHEMA', error: `Identificador busId inválido en pista ${t.id}.` };
    }
    if (t.locked !== undefined && typeof t.locked !== 'boolean') {
      return { ok: false, code: 'INVALID_SCHEMA', error: `Campo locked inválido en pista ${t.id}.` };
    }
    if (t.hidden !== undefined && typeof t.hidden !== 'boolean') {
      return { ok: false, code: 'INVALID_SCHEMA', error: `Campo hidden inválido en pista ${t.id}.` };
    }
    if (t.muted !== undefined && typeof t.muted !== 'boolean') {
      return { ok: false, code: 'INVALID_SCHEMA', error: `Campo muted inválido en pista ${t.id}.` };
    }
    if (t.solo !== undefined && typeof t.solo !== 'boolean') {
      return { ok: false, code: 'INVALID_SCHEMA', error: `Campo solo inválido en pista ${t.id}.` };
    }
    if (t.colorTag !== undefined && (typeof t.colorTag !== 'string' || !HEX_COLOR_RE.test(t.colorTag))) {
      return { ok: false, code: 'INVALID_SCHEMA', error: `Color de etiqueta inválido en pista ${t.id}.` };
    }
    if (t.heightPx !== undefined && !isFiniteInRange(t.heightPx, 36, 160)) {
      return { ok: false, code: 'INVALID_SCHEMA', error: `Altura de pista fuera de rango [36..160] en ${t.id}.` };
    }
    if (t.groupId !== undefined && (typeof t.groupId !== 'string' || t.groupId.length > 128)) {
      return { ok: false, code: 'INVALID_SCHEMA', error: `Campo groupId inválido en pista ${t.id}.` };
    }
    if (t.groupName !== undefined && (typeof t.groupName !== 'string' || t.groupName.length > 120)) {
      return { ok: false, code: 'INVALID_SCHEMA', error: `Campo groupName inválido en pista ${t.id}.` };
    }
    if (t.groupCollapsed !== undefined && typeof t.groupCollapsed !== 'boolean') {
      return { ok: false, code: 'INVALID_SCHEMA', error: `Campo groupCollapsed inválido en pista ${t.id}.` };
    }

    normalizedTracks.push({
      ...(t as unknown as NarrativeProject['tracks'][number]),
      id: t.id,
      name: t.name,
      type: t.type as TrackType,
      order: typeof t.order === 'number' ? t.order : idx,
      locked: typeof t.locked === 'boolean' ? t.locked : false,
      hidden: typeof t.hidden === 'boolean' ? t.hidden : false,
      muted: typeof t.muted === 'boolean' ? t.muted : false,
      ...(typeof t.solo === 'boolean' ? { solo: t.solo } : {}),
      volume: typeof t.volume === 'number' ? t.volume : 1,
      ...(typeof t.pan === 'number' ? { pan: t.pan } : {}),
      ...(typeof t.busId === 'string' ? { busId: t.busId } : {}),
      ...(typeof t.colorTag === 'string' ? { colorTag: t.colorTag } : {}),
      ...(typeof t.heightPx === 'number' ? { heightPx: t.heightPx } : {}),
      ...(typeof t.groupId === 'string' ? { groupId: t.groupId } : {}),
      ...(typeof t.groupName === 'string' ? { groupName: t.groupName } : {}),
      ...(typeof t.groupCollapsed === 'boolean' ? { groupCollapsed: t.groupCollapsed } : {}),
    });
  }

  // Validate clips, unique IDs, referential integrity, and numeric bounds
  const clipIds = new Set<string>();
  for (const clip of obj.clips) {
    if (!isPlainObject(clip)) {
      return { ok: false, code: 'INVALID_SCHEMA', error: 'Clip malformado en el proyecto.' };
    }
    const c = clip;
    if (
      !isValidEntityId(c.id) ||
      !isValidEntityId(c.trackId) ||
      !isFiniteInRange(c.startSec, 0, 86400) ||
      !isFiniteInRange(c.durationSec, 0.01, 86400)
    ) {
      return {
        ok: false,
        code: 'INVALID_SCHEMA',
        error: 'Un clip tiene tiempos de inicio o duración inválidos.',
      };
    }

    if (clipIds.has(c.id)) {
      return { ok: false, code: 'INVALID_SCHEMA', error: `ID de clip duplicado: ${c.id}` };
    }
    clipIds.add(c.id);

    if (!trackIds.has(c.trackId)) {
      return {
        ok: false,
        code: 'INVALID_SCHEMA',
        error: `El clip "${c.id}" referencia una pista inexistente (${c.trackId}).`,
      };
    }

    if (typeof c.kind !== 'string' || !VALID_CLIP_KINDS.has(c.kind as ClipKind)) {
      return { ok: false, code: 'INVALID_SCHEMA', error: `Tipo de clip inválido en ${c.id}.` };
    }

    if (c.kind !== 'text' && c.kind !== 'adjustment' && c.kind !== 'shape') {
      if (!isValidEntityId(c.mediaId) || !mediaIds.has(c.mediaId)) {
        return {
          ok: false,
          code: 'INVALID_SCHEMA',
          error: `El clip "${c.id}" referencia un recurso multimedia inexistente.`,
        };
      }
    }

    if (!isFiniteInRange(c.sourceInSec, 0, 86400) || !isFiniteInRange(c.sourceOutSec, 0, 86400)) {
      return {
        ok: false,
        code: 'INVALID_SCHEMA',
        error: `Puntos sourceInSec/sourceOutSec inválidos en clip ${c.id}.`,
      };
    }
    if ((c.sourceOutSec as number) < (c.sourceInSec as number)) {
      return {
        ok: false,
        code: 'INVALID_SCHEMA',
        error: `sourceOutSec no puede ser menor que sourceInSec en clip ${c.id}.`,
      };
    }

    if (!isFiniteInRange(c.speed, 0.25, 4)) {
      return {
        ok: false,
        code: 'INVALID_SCHEMA',
        error: `Velocidad fuera de rango [0.25..4] en clip ${c.id}.`,
      };
    }
    if (!isFiniteInRange(c.volume, 0, 2)) {
      return {
        ok: false,
        code: 'INVALID_SCHEMA',
        error: `Volumen fuera de rango [0..2] en clip ${c.id}.`,
      };
    }
    if (typeof c.muted !== 'boolean') {
      return {
        ok: false,
        code: 'INVALID_SCHEMA',
        error: `Campo muted inválido en clip ${c.id}.`,
      };
    }

    if (!isPlainObject(c.transform)) {
      return {
        ok: false,
        code: 'INVALID_SCHEMA',
        error: `Falta objeto transform en clip ${c.id}.`,
      };
    }
    const tr = c.transform;
    if (
      !isFiniteInRange(tr.x, -10, 10) ||
      !isFiniteInRange(tr.y, -10, 10) ||
      !isFiniteInRange(tr.scale, 0.05, 10) ||
      !isFiniteInRange(tr.rotationDeg, -3600, 3600) ||
      !isFiniteInRange(tr.opacity, 0, 1)
    ) {
      return {
        ok: false,
        code: 'INVALID_SCHEMA',
        error: `Transformación fuera de rango válido en clip ${c.id}.`,
      };
    }

    if (c.textStyle !== undefined) {
      if (!isPlainObject(c.textStyle)) {
        return { ok: false, code: 'INVALID_SCHEMA', error: `textStyle inválido en clip ${c.id}.` };
      }
      const ts = c.textStyle;
      if (
        typeof ts.text !== 'string' ||
        !isFiniteInRange(ts.fontSize, 8, 400) ||
        !isFiniteInRange(ts.x, 0, 1) ||
        !isFiniteInRange(ts.y, 0, 1) ||
        !isFiniteInRange(ts.backgroundOpacity, 0, 1)
      ) {
        return {
          ok: false,
          code: 'INVALID_SCHEMA',
          error: `Propiedades de texto fuera de rango en clip ${c.id}.`,
        };
      }
      if (typeof ts.align !== 'string' || !VALID_TEXT_ALIGNS.has(ts.align)) {
        return {
          ok: false,
          code: 'INVALID_SCHEMA',
          error: `Alineación de texto inválida en clip ${c.id}.`,
        };
      }
      if (typeof ts.fontFamily !== 'string' || !VALID_FONT_FAMILIES.has(ts.fontFamily)) {
        return {
          ok: false,
          code: 'INVALID_SCHEMA',
          error: `Tipografía de texto inválida en clip ${c.id}.`,
        };
      }
      if (
        ts.kineticPreset !== undefined &&
        !VALID_KINETIC_PRESETS.has(String(ts.kineticPreset))
      ) {
        return {
          ok: false,
          code: 'INVALID_SCHEMA',
          error: `Preset cinético inválido en clip ${c.id}.`,
        };
      }
    }

    if (c.shapeLayer !== undefined) {
      const shpErr = validateShapeLayerConfigRecord(c.shapeLayer, `clip ${c.id}`);
      if (shpErr) {
        return { ok: false, code: 'INVALID_SCHEMA', error: shpErr };
      }
    }

    if (c.colorCorrection !== undefined) {
      if (!isPlainObject(c.colorCorrection)) {
        return { ok: false, code: 'INVALID_SCHEMA', error: `colorCorrection inválido en clip ${c.id}.` };
      }
      const cc = c.colorCorrection;
      if (
        !isFiniteInRange(cc.brightness, -1, 1) ||
        !isFiniteInRange(cc.contrast, 0, 5) ||
        !isFiniteInRange(cc.saturation, 0, 5) ||
        !isFiniteInRange(cc.temperature, -1, 1) ||
        !isFiniteInRange(cc.exposure, -2, 2)
      ) {
        return {
          ok: false,
          code: 'INVALID_SCHEMA',
          error: `Valores de corrección de color inválidos en clip ${c.id}.`,
        };
      }
      if (cc.halftone !== undefined && !isFiniteInRange(cc.halftone, 0, 1)) {
        return {
          ok: false,
          code: 'INVALID_SCHEMA',
          error: `Valor de halftone fuera de rango [0..1] en clip ${c.id}.`,
        };
      }
      if (cc.glow !== undefined && !isFiniteInRange(cc.glow, 0, 1)) {
        return {
          ok: false,
          code: 'INVALID_SCHEMA',
          error: `Valor de glow fuera de rango [0..1] en clip ${c.id}.`,
        };
      }
      if (cc.blur !== undefined && !isFiniteInRange(cc.blur, 0, 40)) {
        return {
          ok: false,
          code: 'INVALID_SCHEMA',
          error: `Valor de blur fuera de rango [0..40] en clip ${c.id}.`,
        };
      }
      if (cc.sharpen !== undefined && !isFiniteInRange(cc.sharpen, 0, 3)) {
        return {
          ok: false,
          code: 'INVALID_SCHEMA',
          error: `Valor de sharpen fuera de rango [0..3] en clip ${c.id}.`,
        };
      }
      if (cc.vignette !== undefined && !isFiniteInRange(cc.vignette, 0, 1)) {
        return {
          ok: false,
          code: 'INVALID_SCHEMA',
          error: `Valor de vignette fuera de rango [0..1] en clip ${c.id}.`,
        };
      }
      if (cc.lift !== undefined && !isFiniteInRange(cc.lift, -0.5, 0.5)) {
        return {
          ok: false,
          code: 'INVALID_SCHEMA',
          error: `Valor de lift fuera de rango [-0.5..0.5] en clip ${c.id}.`,
        };
      }
      if (cc.gamma !== undefined && !isFiniteInRange(cc.gamma, 0.3, 3)) {
        return {
          ok: false,
          code: 'INVALID_SCHEMA',
          error: `Valor de gamma fuera de rango [0.3..3] en clip ${c.id}.`,
        };
      }
      if (cc.gain !== undefined && !isFiniteInRange(cc.gain, 0.3, 3)) {
        return {
          ok: false,
          code: 'INVALID_SCHEMA',
          error: `Valor de gain fuera de rango [0.3..3] en clip ${c.id}.`,
        };
      }
      if (cc.lut3d !== undefined) {
        if (!isPlainObject(cc.lut3d)) {
          return {
            ok: false,
            code: 'INVALID_SCHEMA',
            error: `Configuración lut3d inválida en clip ${c.id}.`,
          };
        }
        const lut = cc.lut3d;
        if (
          typeof lut.name !== 'string' ||
          lut.name.trim().length === 0 ||
          lut.name.length > 120 ||
          (lut.source !== 'preset' && lut.source !== 'file') ||
          !isFiniteInRange(lut.intensity, 0, 1)
        ) {
          return {
            ok: false,
            code: 'INVALID_SCHEMA',
            error: `Parámetros lut3d inválidos en clip ${c.id}.`,
          };
        }
        if (lut.source === 'preset' && !isBuiltinLutPresetId(String(lut.presetId ?? ''))) {
          return {
            ok: false,
            code: 'INVALID_SCHEMA',
            error: `Preset LUT 3D inválido en clip ${c.id}.`,
          };
        }
        if (
          lut.source === 'file' &&
          (!isSafeProjectRelativePath(lut.relativePath, 'luts/') ||
            !String(lut.relativePath).toLowerCase().endsWith('.cube'))
        ) {
          return {
            ok: false,
            code: 'INVALID_SCHEMA',
            error: `Ruta .cube insegura o inválida en clip ${c.id}.`,
          };
        }
      }
      if (cc.proGrading !== undefined) {
        const pgErr = validateProColorGradingObject(cc.proGrading, String(c.id));
        if (pgErr) {
          return {
            ok: false,
            code: 'INVALID_SCHEMA',
            error: pgErr,
          };
        }
      }
    }

    if (c.adjustment !== undefined) {
      if (!isPlainObject(c.adjustment)) {
        return { ok: false, code: 'INVALID_SCHEMA', error: `adjustment inválido en clip ${c.id}.` };
      }
      const adj = c.adjustment;
      if (typeof adj.enabled !== 'boolean') {
        return { ok: false, code: 'INVALID_SCHEMA', error: `adjustment.enabled inválido en clip ${c.id}.` };
      }
      if (!VALID_BLEND_MODES.has(String(adj.blendMode))) {
        return { ok: false, code: 'INVALID_SCHEMA', error: `blendMode inválido en capa de ajuste ${c.id}.` };
      }
      if (!VALID_INFLUENCE_MODES.has(String(adj.influenceMode))) {
        return { ok: false, code: 'INVALID_SCHEMA', error: `influenceMode inválido en capa de ajuste ${c.id}.` };
      }
      if (!Array.isArray(adj.targetTrackIds)) {
        return { ok: false, code: 'INVALID_SCHEMA', error: `targetTrackIds debe ser arreglo en ${c.id}.` };
      }
      for (const tid of adj.targetTrackIds) {
        if (!isValidEntityId(tid) || !trackIds.has(tid)) {
          return {
            ok: false,
            code: 'INVALID_SCHEMA',
            error: `targetTrackIds en ${c.id} referencia una pista inexistente (${String(tid)}).`,
          };
        }
      }
      if (adj.blurAmount !== undefined && !isFiniteInRange(adj.blurAmount, 0, 40)) {
        return { ok: false, code: 'INVALID_SCHEMA', error: `blurAmount fuera de rango en ${c.id}.` };
      }
      if (adj.sharpenAmount !== undefined && !isFiniteInRange(adj.sharpenAmount, 0, 3)) {
        return { ok: false, code: 'INVALID_SCHEMA', error: `sharpenAmount fuera de rango en ${c.id}.` };
      }
      if (adj.vignetteAmount !== undefined && !isFiniteInRange(adj.vignetteAmount, 0, 1)) {
        return { ok: false, code: 'INVALID_SCHEMA', error: `vignetteAmount fuera de rango en ${c.id}.` };
      }
      if (adj.glowAmount !== undefined && !isFiniteInRange(adj.glowAmount, 0, 1)) {
        return { ok: false, code: 'INVALID_SCHEMA', error: `glowAmount fuera de rango en ${c.id}.` };
      }
      if (adj.groupId !== undefined && (!isValidEntityId(adj.groupId))) {
        return { ok: false, code: 'INVALID_SCHEMA', error: `groupId inválido en capa de ajuste ${c.id}.` };
      }
      if (adj.groupName !== undefined && (typeof adj.groupName !== 'string' || adj.groupName.length > 100)) {
        return { ok: false, code: 'INVALID_SCHEMA', error: `groupName inválido en capa de ajuste ${c.id}.` };
      }
      if (adj.mask !== undefined) {
        const adjMaskErr = validateLayerMaskRecord(adj.mask, `capa de ajuste ${c.id}`);
        if (adjMaskErr) {
          return { ok: false, code: 'INVALID_SCHEMA', error: adjMaskErr };
        }
      }
      if (adj.nodeGraph !== undefined) {
        const adjNgRes = validateNodeGraphObject(adj.nodeGraph);
        if (!adjNgRes.ok) {
          return { ok: false, code: 'INVALID_SCHEMA', error: `Grafo nodal de capa ${c.id}: ${adjNgRes.error}` };
        }
      }
    }

    if (c.mask !== undefined) {
      const clipMaskErr = validateLayerMaskRecord(c.mask, `clip ${c.id}`);
      if (clipMaskErr) {
        return { ok: false, code: 'INVALID_SCHEMA', error: clipMaskErr };
      }
    }
    if (c.transformTrackLink !== undefined) {
      const tfLinkErr = validateTrackParentingLinkRecord(
        c.transformTrackLink,
        `transformación de clip ${c.id}`
      );
      if (tfLinkErr) {
        return { ok: false, code: 'INVALID_SCHEMA', error: tfLinkErr };
      }
    }

    for (const key of ['transitionIn', 'transitionOut'] as const) {
      const trVal = c[key];
      if (trVal !== undefined) {
        if (
          !isPlainObject(trVal) ||
          typeof trVal.type !== 'string' ||
          !VALID_TRANSITION_TYPES.has(trVal.type) ||
          !isFiniteInRange(trVal.durationSec, 0, 15)
        ) {
          return {
            ok: false,
            code: 'INVALID_SCHEMA',
            error: `Transición ${key} inválida en clip ${c.id}.`,
          };
        }
      }
    }

    if (c.audioFadeInSec !== undefined && !isFiniteInRange(c.audioFadeInSec, 0, 15)) {
      return {
        ok: false,
        code: 'INVALID_SCHEMA',
        error: `audioFadeInSec fuera de rango [0..15] en clip ${c.id}.`,
      };
    }
    if (c.audioFadeOutSec !== undefined && !isFiniteInRange(c.audioFadeOutSec, 0, 15)) {
      return {
        ok: false,
        code: 'INVALID_SCHEMA',
        error: `audioFadeOutSec fuera de rango [0..15] en clip ${c.id}.`,
      };
    }

    if (c.audioProcessing !== undefined) {
      const apError = validateAudioProcessingRecord(c.audioProcessing, `clip ${c.id}`);
      if (apError) {
        return { ok: false, code: 'INVALID_SCHEMA', error: apError };
      }
    }

    if (!Array.isArray(c.keyframes) || !Array.isArray(c.effects)) {
      return {
        ok: false,
        code: 'INVALID_SCHEMA',
        error: `keyframes o effects deben ser arreglos en clip ${c.id}.`,
      };
    }

    for (const kf of c.keyframes) {
      if (!isPlainObject(kf)) {
        return { ok: false, code: 'INVALID_SCHEMA', error: `Keyframe malformado en clip ${c.id}.` };
      }
      const k = kf;
      if (
        !isValidEntityId(k.id) ||
        !VALID_KEYFRAME_PROPS.has(String(k.property)) ||
        !isFiniteInRange(k.timeSec, 0, 86400) ||
        typeof k.value !== 'number' ||
        !Number.isFinite(k.value) ||
        !VALID_EASINGS.has(String(k.easing))
      ) {
        return { ok: false, code: 'INVALID_SCHEMA', error: `Keyframe inválido en clip ${c.id}.` };
      }
      const bezClipErr = validateKeyframeBezierExtras(k, `keyframe ${k.id} en clip ${c.id}`);
      if (bezClipErr) {
        return { ok: false, code: 'INVALID_SCHEMA', error: bezClipErr };
      }
    }

    for (const eff of c.effects) {
      if (!isPlainObject(eff)) {
        return { ok: false, code: 'INVALID_SCHEMA', error: `Efecto malformado en clip ${c.id}.` };
      }
      const e = eff;
      if (
        !isValidEntityId(e.id) ||
        typeof e.type !== 'string' ||
        e.type.trim().length === 0 ||
        e.type.length > 64 ||
        typeof e.enabled !== 'boolean'
      ) {
        return { ok: false, code: 'INVALID_SCHEMA', error: `Efecto inválido en clip ${c.id}.` };
      }
      if (!isPlainObject(e.params)) {
        return {
          ok: false,
          code: 'INVALID_SCHEMA',
          error: `Parámetros inválidos en efecto "${e.type}" del clip ${c.id}.`,
        };
      }
      for (const [pKey, pVal] of Object.entries(e.params)) {
        const validPrimitive =
          typeof pVal === 'string' ||
          typeof pVal === 'boolean' ||
          (typeof pVal === 'number' && Number.isFinite(pVal));
        if (!validPrimitive) {
          return {
            ok: false,
            code: 'INVALID_SCHEMA',
            error: `Parámetro "${pKey}" inválido en efecto "${e.type}" del clip ${c.id}.`,
          };
        }
      }
      const op = getOperator(e.type);
      if (op) {
        const paramErrs = validateOperatorParams(
          e.type,
          e.params as Record<string, number | string | boolean>,
          `${c.id} (${op.label})`
        );
        if (paramErrs.length > 0) {
          return {
            ok: false,
            code: 'INVALID_SCHEMA',
            error: paramErrs[0],
          };
        }
      }
    }
  }

  // Validate markers if provided
  const markerIds = new Set<string>();
  const markers = Array.isArray(obj.markers) ? obj.markers : [];
  for (const mk of markers) {
    if (!isPlainObject(mk)) {
      return { ok: false, code: 'INVALID_SCHEMA', error: 'Marcador malformado.' };
    }
    const m = mk;
    if (!isValidEntityId(m.id) || !isFiniteInRange(m.timeSec, 0, 86400) || typeof m.label !== 'string') {
      return { ok: false, code: 'INVALID_SCHEMA', error: 'Marcador con formato inválido.' };
    }
    if (markerIds.has(m.id)) {
      return { ok: false, code: 'INVALID_SCHEMA', error: `ID de marcador duplicado: ${m.id}` };
    }
    markerIds.add(m.id);
  }

  // Validate or migrate scene3d
  let normalizedScene3d: Scene3DState;
  if (obj.scene3d === undefined) {
    normalizedScene3d = createFallbackScene3DState();
  } else {
    const s3dRes = validateScene3DObject(obj.scene3d, mediaIds);
    if (!s3dRes.ok) {
      return { ok: false, code: 'INVALID_SCHEMA', error: s3dRes.error };
    }
    normalizedScene3d = s3dRes.scene3d;
  }

  // Validate or migrate nodeGraph
  let normalizedNodeGraph: NodeGraph;
  if (obj.nodeGraph === undefined) {
    normalizedNodeGraph = createDefaultNodeGraph();
  } else {
    const ngRes = validateNodeGraphObject(obj.nodeGraph);
    if (!ngRes.ok) {
      return { ok: false, code: 'INVALID_SCHEMA', error: ngRes.error };
    }
    normalizedNodeGraph = ngRes.nodeGraph;
  }

  // Validate optional customAdjustmentPresets
  if (obj.customAdjustmentPresets !== undefined) {
    if (!Array.isArray(obj.customAdjustmentPresets)) {
      return {
        ok: false,
        code: 'INVALID_SCHEMA',
        error: 'customAdjustmentPresets debe ser un arreglo.',
      };
    }
    const presetIds = new Set<string>();
    for (const rawPreset of obj.customAdjustmentPresets) {
      if (!isPlainObject(rawPreset)) {
        return { ok: false, code: 'INVALID_SCHEMA', error: 'Preset de capa de ajuste malformado.' };
      }
      if (
        !isValidEntityId(rawPreset.id) ||
        typeof rawPreset.name !== 'string' ||
        rawPreset.name.trim().length === 0 ||
        rawPreset.name.length > 100 ||
        !VALID_BLEND_MODES.has(String(rawPreset.blendMode)) ||
        !isFiniteInRange(rawPreset.opacity, 0, 1) ||
        !isPlainObject(rawPreset.colorCorrection) ||
        !Array.isArray(rawPreset.effects)
      ) {
        return {
          ok: false,
          code: 'INVALID_SCHEMA',
          error: `Preset de capa de ajuste inválido (${String(rawPreset.id ?? 'sin id')}).`,
        };
      }
      if (presetIds.has(rawPreset.id)) {
        return {
          ok: false,
          code: 'INVALID_SCHEMA',
          error: `ID de preset de capa de ajuste duplicado: ${rawPreset.id}`,
        };
      }
      presetIds.add(rawPreset.id);
    }
  }

  if (obj.audioBuses !== undefined) {
    if (!Array.isArray(obj.audioBuses)) {
      return {
        ok: false,
        code: 'INVALID_SCHEMA',
        error: 'audioBuses debe ser un arreglo.',
      };
    }
    const busIds = new Set<string>();
    for (const rawBus of obj.audioBuses) {
      if (!isPlainObject(rawBus)) {
        return { ok: false, code: 'INVALID_SCHEMA', error: 'Bus de audio malformado.' };
      }
      if (
        !isValidEntityId(rawBus.id) ||
        typeof rawBus.name !== 'string' ||
        rawBus.name.trim().length === 0 ||
        rawBus.name.length > 80 ||
        !isFiniteInRange(rawBus.volume, 0, 2) ||
        !isFiniteInRange(rawBus.pan, -1, 1) ||
        typeof rawBus.muted !== 'boolean' ||
        (rawBus.solo !== undefined && typeof rawBus.solo !== 'boolean') ||
        (rawBus.colorTag !== undefined &&
          (typeof rawBus.colorTag !== 'string' || !HEX_COLOR_RE.test(rawBus.colorTag)))
      ) {
        return {
          ok: false,
          code: 'INVALID_SCHEMA',
          error: `Bus de audio inválido (${String(rawBus.id ?? 'sin id')}).`,
        };
      }
      if (busIds.has(rawBus.id)) {
        return {
          ok: false,
          code: 'INVALID_SCHEMA',
          error: `ID de bus de audio duplicado: ${rawBus.id}`,
        };
      }
      busIds.add(rawBus.id);
      if (rawBus.audioProcessing !== undefined) {
        const busApErr = validateAudioProcessingRecord(
          rawBus.audioProcessing,
          `bus de audio ${rawBus.id}`
        );
        if (busApErr) {
          return { ok: false, code: 'INVALID_SCHEMA', error: busApErr };
        }
      }
    }
    for (const tr of normalizedTracks) {
      if (tr.busId && !busIds.has(tr.busId)) {
        return {
          ok: false,
          code: 'INVALID_SCHEMA',
          error: `La pista ${tr.id} referencia un bus de audio inexistente: ${tr.busId}`,
        };
      }
    }
  }

  if (obj.motionTracks !== undefined) {
    const mtErr = validateMotionTracksArray(obj.motionTracks);
    if (mtErr) {
      return { ok: false, code: 'INVALID_SCHEMA', error: mtErr };
    }
  }

  const rawMeta = isPlainObject(obj.metadata) ? obj.metadata : null;
  const nowIso = new Date().toISOString();

  const normalized: NarrativeProject = {
    ...(obj as unknown as NarrativeProject),
    formatVersion: isLegacy10x ? NARRATIVE_FORMAT_VERSION : obj.formatVersion,
    createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : nowIso,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : nowIso,
    description: typeof obj.description === 'string' ? obj.description : '',
    workMode: (obj.workMode as WorkMode | undefined) ?? 'creator',
    settings: {
      ...(s as unknown as NarrativeProject['settings']),
      width: s.width as number,
      height: s.height as number,
      fps: s.fps as number,
      aspectRatio: (s.aspectRatio as NarrativeProject['settings']['aspectRatio']) ?? '16:9',
      sampleRate: typeof s.sampleRate === 'number' ? s.sampleRate : 48000,
      backgroundColor: typeof s.backgroundColor === 'string' ? s.backgroundColor : '#000000',
      proxyResolution:
        (s.proxyResolution as NarrativeProject['settings']['proxyResolution']) ?? '540p',
      proxyQuality: (s.proxyQuality as NarrativeProject['settings']['proxyQuality']) ?? 'fast',
      useProxiesInPreview:
        typeof s.useProxiesInPreview === 'boolean' ? s.useProxiesInPreview : true,
      ...(typeof s.nodeCacheMemoryLimitMb === 'number'
        ? { nodeCacheMemoryLimitMb: s.nodeCacheMemoryLimitMb }
        : {}),
    },
    tracks: normalizedTracks,
    markers: markers as NarrativeProject['markers'],
    scene3d: normalizedScene3d,
    nodeGraph: normalizedNodeGraph,
    metadata: {
      appVersion:
        rawMeta && typeof rawMeta.appVersion === 'string'
          ? rawMeta.appVersion
          : NARRATIVE_APP_VERSION,
      lastSavedBy:
        rawMeta && typeof rawMeta.lastSavedBy === 'string'
          ? rawMeta.lastSavedBy
          : 'Narrative Editor',
      notes: rawMeta && typeof rawMeta.notes === 'string' ? rawMeta.notes : undefined,
    },
  };

  return {
    ok: true,
    project: normalized,
    ...(isLegacy10x ? { migratedFrom: obj.formatVersion } : {}),
  };
}

export function migrateNarrativeProject(input: unknown): ValidationResult {
  return validateNarrativeProject(input);
}


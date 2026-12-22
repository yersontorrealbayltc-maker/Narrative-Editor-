export const NARRATIVE_FORMAT_VERSION = '1.1.0';
export const NARRATIVE_SUPPORTED_MAJOR = 1;
export const NARRATIVE_APP_VERSION = '0.3.0';

export type MediaKind = 'video' | 'audio' | 'image';
export type TrackType = 'video' | 'audio' | 'text' | 'adjustment' | 'markers';
export type ClipKind = 'video' | 'audio' | 'image' | 'text' | 'adjustment' | 'shape';
export type AspectRatioPreset = '16:9' | '9:16' | '1:1';
export type PreviewQuality = 'full' | 'threeQuarter' | 'half' | 'quarter';
export type PreviewComparisonMode =
  | 'off'
  | 'bypass'
  | 'split_vertical'
  | 'split_horizontal'
  | 'side_by_side';
export type WorkMode = 'simple' | 'creator' | 'pro';
export type BlendMode2D =
  | 'over'
  | 'screen'
  | 'multiply'
  | 'add'
  | 'overlay'
  | 'soft_light'
  | 'hard_light'
  | 'difference'
  | 'color'
  | 'luminosity';
export type AdjustmentInfluenceMode = 'all_below' | 'selected' | 'exclude';

export type KineticTextPreset = 'none' | 'bounce' | 'slide-up' | 'typewriter';
export type ShaderMode3D = 'pbr' | 'cel' | 'specular';

export interface Lut3DConfig {
  name: string;
  source: 'preset' | 'file';
  presetId?: string;
  /** Relative path inside the project folder, e.g. "luts/cine_123.cube" */
  relativePath?: string;
  /** Blend intensity 0..1 */
  intensity: number;
}

export type ColorSpaceId = 'rec709' | 'srgb' | 'rec2020' | 'aces_cct';

export interface ColorWheelVector {
  /** Red chromatic shift (-1..1, 0 = neutral) */
  r: number;
  /** Green chromatic shift (-1..1, 0 = neutral) */
  g: number;
  /** Blue chromatic shift (-1..1, 0 = neutral) */
  b: number;
  /** Master luminance offset (-1..1, 0 = neutral) */
  master: number;
}

export interface PrimaryColorWheelsConfig {
  lift: ColorWheelVector;
  gamma: ColorWheelVector;
  gain: ColorWheelVector;
  offset: ColorWheelVector;
}

export interface HdrZoneWheelVector {
  /** Red balance (-1..1) */
  r: number;
  /** Green balance (-1..1) */
  g: number;
  /** Blue balance (-1..1) */
  b: number;
  /** Zone exposure stops (-2..2) */
  exposure: number;
}

export interface HdrZonesConfig {
  enabled: boolean;
  shadows: HdrZoneWheelVector;
  midtones: HdrZoneWheelVector;
  highlights: HdrZoneWheelVector;
  /** Luma pivot separating shadows & midtones (0.05..0.5, default 0.25) */
  shadowPivot: number;
  /** Luma pivot separating midtones & highlights (0.5..0.95, default 0.72) */
  highlightPivot: number;
}

export interface ColorCurvePoint {
  /** Normalized input [0..1] */
  x: number;
  /** Normalized output [0..1] (for HSL curves: 0.5 = neutral center) */
  y: number;
}

export interface ColorCurvesConfig {
  enabled: boolean;
  master: ColorCurvePoint[];
  red: ColorCurvePoint[];
  green: ColorCurvePoint[];
  blue: ColorCurvePoint[];
  /** Hue vs Hue (x: 0..1 = 0..360 deg, y: 0..1 where 0.5 = 0 deg, ±0.5 = ±60 deg) */
  hueVsHue: ColorCurvePoint[];
  /** Hue vs Saturation (x: 0..1 = 0..360 deg, y: 0..1 where 0.5 = 1.0x, 0 = 0x, 1 = 2.0x) */
  hueVsSat: ColorCurvePoint[];
  /** Hue vs Luminance (x: 0..1 = 0..360 deg, y: 0..1 where 0.5 = 0, ±0.5 = ±0.35 luma) */
  hueVsLum: ColorCurvePoint[];
  /** Luma vs Saturation (x: 0..1 luma, y: 0..1 where 0.5 = 1.0x, 0 = 0x, 1 = 2.0x) */
  lumVsSat: ColorCurvePoint[];
}

export interface RgbMixerConfig {
  enabled: boolean;
  preserveLuminance: boolean;
  /** Red output channel weights (default [1, 0, 0]) */
  rr: number;
  rg: number;
  rb: number;
  /** Green output channel weights (default [0, 1, 0]) */
  gr: number;
  gg: number;
  gb: number;
  /** Blue output channel weights (default [0, 0, 1]) */
  br: number;
  bg: number;
  bb: number;
}

export interface HslQualifierConfig {
  enabled: boolean;
  /** Center hue in degrees [0..360) */
  hueCenter: number;
  /** Half-width of hue window in degrees [5..180] */
  hueWidth: number;
  /** Minimum saturation [0..1] */
  satMin: number;
  /** Maximum saturation [0..1] */
  satMax: number;
  /** Minimum luminance [0..1] */
  lumMin: number;
  /** Maximum luminance [0..1] */
  lumMax: number;
  /** Edge feather softness [0.01..0.5] */
  softness: number;
  /** Invert selection matte */
  invert: boolean;
  /** Preview-only highlight matte visualization */
  showMask?: boolean;
  /** Secondary grade applied to qualified pixels */
  hueShiftDeg: number; // -180..180
  saturation: number; // 0..2.5
  brightness: number; // -0.5..0.5
  tintR: number; // -0.5..0.5
  tintG: number; // -0.5..0.5
  tintB: number; // -0.5..0.5
}

export interface PowerWindowConfig {
  enabled: boolean;
  shape: 'ellipse' | 'rectangle';
  /** Normalized center X (0..1) */
  x: number;
  /** Normalized center Y (0..1) */
  y: number;
  /** Normalized width (0.05..1.5) */
  width: number;
  /** Normalized height (0.05..1.5) */
  height: number;
  /** Rotation in degrees (-180..180) */
  rotationDeg: number;
  /** Soft edge feather (0..0.5) */
  feather: number;
  /** Invert region (grade outside window instead of inside) */
  invert: boolean;
  /** Optional 2D motion track coupling (Fase B6) */
  trackLink?: TrackParentingLink;
}

export interface ColorSpaceTransformConfig {
  enabled: boolean;
  inputSpace: ColorSpaceId;
  outputSpace: ColorSpaceId;
  toneMapMode: 'clip' | 'soft_rolloff';
}

export interface ProColorGradingConfig {
  enabled: boolean;
  wheels: PrimaryColorWheelsConfig;
  hdrZones: HdrZonesConfig;
  curves: ColorCurvesConfig;
  rgbMixer: RgbMixerConfig;
  qualifier: HslQualifierConfig;
  powerWindow: PowerWindowConfig;
  colorSpace: ColorSpaceTransformConfig;
}

export interface ColorCorrection {
  brightness: number; // -0.5 to 0.5
  contrast: number; // 0.5 to 2.0
  saturation: number; // 0 to 2.0
  temperature: number; // -1 to 1
  exposure: number; // -1 to 1
  halftone: number; // 0 to 1
  glow: number; // 0 to 1
  blur?: number; // 0 to 25 px
  sharpen?: number; // 0 to 2
  vignette?: number; // 0 to 1
  lift?: number; // -0.3 to 0.3
  gamma?: number; // 0.5 to 2.0
  gain?: number; // 0.5 to 2.0
  lut3d?: Lut3DConfig;
  /** Phase B5 professional color grading pipeline (optional, 100% backwards-compatible) */
  proGrading?: ProColorGradingConfig;
}

export type ProxyResolution = '360p' | '540p' | '720p';
export type ProxyQuality = 'fast' | 'balanced';
export type ProxyStatus = 'none' | 'ready' | 'invalid';

export interface MediaAsset {
  id: string;
  name: string;
  originalName: string;
  kind: MediaKind;
  /** Relative path inside the project folder, e.g. "media/clip_123.mp4" */
  relativePath: string;
  proxyRelativePath?: string;
  proxyStatus?: ProxyStatus;
  proxyResolution?: ProxyResolution;
  proxyWidth?: number;
  proxyHeight?: number;
  thumbnailRelativePath?: string;
  sizeBytes: number;
  mimeType: string;
  durationSec: number;
  width?: number;
  height?: number;
  fps?: number;
  videoCodec?: string;
  audioCodec?: string;
  sampleRate?: number;
  channels?: number;
  hasVideo: boolean;
  hasAudio: boolean;
  createdAt: string;
}

export interface ClipTransform {
  /** Normalized offset from center (-1 to 1, 0 = centered) */
  x: number;
  /** Normalized offset from center (-1 to 1, 0 = centered) */
  y: number;
  scale: number;
  rotationDeg: number;
  opacity: number;
}

export interface TextStyle {
  text: string;
  fontFamily: 'Sans' | 'Sans Bold' | 'Mono';
  fontSize: number;
  color: string;
  backgroundColor: string;
  backgroundOpacity: number;
  shadow: boolean;
  longShadow?: boolean;
  kineticPreset?: KineticTextPreset;
  /** Normalized position 0..1 */
  x: number;
  /** Normalized position 0..1 */
  y: number;
  align: 'left' | 'center' | 'right';
}

export interface MaskBezierPoint {
  /** Normalized anchor X (0..1) */
  x: number;
  /** Normalized anchor Y (0..1) */
  y: number;
  /** Optional incoming cubic Bézier handle X (0..1) */
  handleInX?: number;
  /** Optional incoming cubic Bézier handle Y (0..1) */
  handleInY?: number;
  /** Optional outgoing cubic Bézier handle X (0..1) */
  handleOutX?: number;
  /** Optional outgoing cubic Bézier handle Y (0..1) */
  handleOutY?: number;
}

export interface MaskKeyframe {
  id: string;
  /** Local time in seconds relative to clip start */
  timeSec: number;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Optional rotation in degrees (-3600..3600) */
  rotationDeg?: number;
  feather: number;
  points?: MaskBezierPoint[];
  easing: KeyframeEasing;
}

export interface Point2D {
  x: number;
  y: number;
}

/** 4 ordered planar corners in normalized [0..1] frame coordinates: TL, TR, BR, BL */
export type PlanarQuad = [Point2D, Point2D, Point2D, Point2D];

export type MotionTrackMode = 'point' | 'planar';

export type TrackFailureReason =
  | 'none'
  | 'low_confidence'
  | 'high_reprojection_error'
  | 'insufficient_inliers'
  | 'out_of_bounds'
  | 'low_texture';

export interface MotionTrackKeyframe {
  /** Timeline time in seconds */
  timeSec: number;
  /** Normalized tracked center X (0..1) */
  x: number;
  /** Normalized tracked center Y (0..1) */
  y: number;
  /** Relative scale factor (default 1) */
  scale: number;
  /** Relative rotation in degrees (default 0) */
  rotationDeg: number;
  /** For planar mode: 4 tracked corners (TL, TR, BR, BL) in normalized [0..1] space */
  quad?: PlanarQuad;
  /** For planar mode: 9-element row-major 3x3 projective homography (ref [0..1] -> cur [0..1]) */
  homography?: number[];
  /** Match confidence [0..1] */
  confidence: number;
  /** Measured forward-backward or RANSAC reprojection residual in pixels */
  reprojectionErrorPx: number;
  /** For planar mode: fraction of inlier feature correspondences [0..1] */
  inlierRatio?: number;
  /** True when user manually anchored/repaired this frame */
  isManualAnchor?: boolean;
  status: 'ok' | 'degraded' | 'lost';
  failureReason?: TrackFailureReason;
}

export interface MotionTrackSegmentQuality {
  startTimeSec: number;
  endTimeSec: number;
  frameCount: number;
  quality: 'good' | 'degraded' | 'failed';
  reason: TrackFailureReason;
}

export interface MotionTrackQualityReport {
  frameCount: number;
  okFrames: number;
  degradedFrames: number;
  lostFrames: number;
  avgConfidence: number;
  minConfidence: number;
  avgReprojectionErrorPx: number;
  maxReprojectionErrorPx: number;
  avgInlierRatio?: number;
  segments: MotionTrackSegmentQuality[];
}

export interface MotionTrack {
  id: string;
  name: string;
  sourceClipId: string;
  mode: MotionTrackMode;
  /** Reference timeline timestamp in seconds where the target was initialized */
  referenceTimeSec: number;
  /** Reference target bounding box in normalized [0..1] coordinates */
  referenceBox: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  /** Optional reference planar quad in normalized [0..1] coordinates */
  referenceQuad?: PlanarQuad;
  /** Normalized search radius around previous position (0.02..0.35) */
  searchRadiusNorm: number;
  keyframes: MotionTrackKeyframe[];
  quality?: MotionTrackQualityReport;
}

export interface TrackParentingLink {
  trackId: string;
  enabled: boolean;
  applyPosition: boolean;
  applyScale: boolean;
  applyRotation: boolean;
  /** Apply full 3x3 projective homography warp when coupled to a planar track */
  applyPerspective?: boolean;
  offsetX?: number;
  offsetY?: number;
  offsetRotationDeg?: number;
  scaleMultiplier?: number;
}

export interface LayerMaskConfig {
  enabled: boolean;
  shape: 'rectangle' | 'ellipse' | 'bezier';
  /** Normalized center X (0..1) */
  x: number;
  /** Normalized center Y (0..1) */
  y: number;
  /** Normalized width (0.05..1) */
  width: number;
  /** Normalized height (0.05..1) */
  height: number;
  /** Optional rotation in degrees (-3600..3600) */
  rotationDeg?: number;
  /** Normalized softness (0..0.4) */
  feather: number;
  invert: boolean;
  /** Closed cubic Bézier contour points used when shape === 'bezier' */
  points?: MaskBezierPoint[];
  /** Optional animated mask keyframes evaluated in clip-local time */
  keyframes?: MaskKeyframe[];
  /** Optional 2D/planar motion track coupling (Fase B6) */
  trackLink?: TrackParentingLink;
}

export interface AdjustmentLayerConfig {
  enabled: boolean;
  blendMode: BlendMode2D;
  influenceMode: AdjustmentInfluenceMode;
  targetTrackIds: string[];
  presetName?: string;
  /** Optional group ID to organize and batch-toggle related adjustment layers */
  groupId?: string;
  /** Optional human-readable group name */
  groupName?: string;
  mask?: LayerMaskConfig;
  blurAmount?: number;
  sharpenAmount?: number;
  vignetteAmount?: number;
  glowAmount?: number;
  nodeGraph?: NodeGraph;
}

export interface SavedAdjustmentPreset {
  id: string;
  name: string;
  description?: string;
  createdAt: string;
  blendMode: BlendMode2D;
  opacity: number;
  colorCorrection: ColorCorrection;
  mask?: LayerMaskConfig;
  effects: EffectInstance[];
}

export interface EffectInstance {
  id: string;
  type: string;
  enabled: boolean;
  params: Record<string, number | string | boolean>;
}

export type KeyframeEasing = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out';

export type KeyframeInterpolationMode = 'linear' | 'hold' | 'bezier';

export type KeyframeTangentMode = 'smooth' | 'broken' | 'auto';

export interface KeyframeBezierTangents {
  /** Incoming control point X offset in normalized segment [0..1] (measured backward from keyframe: 0..1 means t1 - inX*dt) or standard cubic [0..1] handle X */
  inX: number;
  /** Incoming control point Y normalized factor (allows vertical overshoot outside [0..1]) */
  inY: number;
  /** Outgoing control point X normalized position in [0..1] */
  outX: number;
  /** Outgoing control point Y normalized factor (allows vertical overshoot outside [0..1]) */
  outY: number;
  tangentMode?: KeyframeTangentMode;
}

export interface Keyframe {
  id: string;
  property: 'opacity' | 'scale' | 'x' | 'y' | 'rotationDeg' | 'volume' | 'pan';
  timeSec: number;
  value: number;
  easing: KeyframeEasing;
  /** Optional Fase B7 Graph Editor incoming interpolation mode */
  interpolationIn?: KeyframeInterpolationMode;
  /** Optional Fase B7 Graph Editor outgoing interpolation mode */
  interpolationOut?: KeyframeInterpolationMode;
  /** Optional Fase B7 Graph Editor cubic Bézier tangent handles */
  tangents?: KeyframeBezierTangents;
}

export interface ShapeTransform2D {
  /** Normalized anchor point relative to shape center (-1..1, default 0) */
  anchorX: number;
  anchorY: number;
  /** Normalized center position in frame (0..1, default 0.5) */
  positionX: number;
  positionY: number;
  scaleX: number;
  scaleY: number;
  rotationDeg: number;
  opacity: number;
}

export interface ShapeBezierVertex {
  /** Vertex position in normalized shape-local coordinates */
  x: number;
  y: number;
  /** Relative incoming tangent vector */
  inTangentX: number;
  inTangentY: number;
  /** Relative outgoing tangent vector */
  outTangentX: number;
  outTangentY: number;
}

export interface ShapePathData {
  vertices: ShapeBezierVertex[];
  closed: boolean;
}

export interface ShapeTrimPathsKeyframe {
  timeSec: number;
  start: number;
  end: number;
  offset: number;
  interpolationOut?: KeyframeInterpolationMode;
  tangents?: KeyframeBezierTangents;
}

export interface ShapeTrimPathsModifier {
  type: 'trimPaths';
  enabled: boolean;
  /** Normalized start along arc-length [0..1] */
  start: number;
  /** Normalized end along arc-length [0..1] */
  end: number;
  /** Normalized arc-length offset cycles (-10..10) */
  offset: number;
  keyframes?: ShapeTrimPathsKeyframe[];
}

export interface ShapeRoundCornersModifier {
  type: 'roundCorners';
  enabled: boolean;
  /** Normalized corner radius [0..0.25] relative to min(width, height) */
  radius: number;
}

export interface ShapeRepeaterModifier {
  type: 'repeater';
  enabled: boolean;
  copies: number;
  offsetX: number;
  offsetY: number;
  scaleX: number;
  scaleY: number;
  rotationDeg: number;
  startOpacity: number;
  endOpacity: number;
}

export type ShapeMergePathsMode = 'add' | 'subtract' | 'intersect' | 'exclude';

export interface ShapeMergePathsModifier {
  type: 'mergePaths';
  enabled: boolean;
  mode: ShapeMergePathsMode;
}

export type ShapeModifier =
  | ShapeTrimPathsModifier
  | ShapeRoundCornersModifier
  | ShapeRepeaterModifier
  | ShapeMergePathsModifier;

export type ShapeFillRule = 'nonzero' | 'evenodd';

export interface ShapeFillStyle {
  enabled: boolean;
  type: 'solid' | 'gradient';
  color: string;
  gradientEndColor?: string;
  gradientAngleDeg?: number;
  opacity: number;
  fillRule: ShapeFillRule;
}

export type ShapeLineCap = 'butt' | 'round' | 'square';
export type ShapeLineJoin = 'miter' | 'round' | 'bevel';

export interface ShapeStrokeStyle {
  enabled: boolean;
  color: string;
  /** Stroke width in reference pixels at 1080p height (scaled proportionally to targetH) */
  width: number;
  opacity: number;
  lineCap: ShapeLineCap;
  lineJoin: ShapeLineJoin;
  miterLimit: number;
  dashes?: number[];
  dashOffset?: number;
}

export type ShapeItemKind = 'path' | 'rect' | 'ellipse' | 'polystar' | 'group';

export interface ShapeItem {
  id: string;
  name: string;
  kind: ShapeItemKind;
  enabled: boolean;
  transform: ShapeTransform2D;
  path?: ShapePathData;
  rect?: {
    width: number;
    height: number;
    cornerRadius?: number;
  };
  ellipse?: {
    radiusX: number;
    radiusY: number;
  };
  polystar?: {
    points: number;
    outerRadius: number;
    innerRadius: number;
    isStar: boolean;
  };
  children?: ShapeItem[];
  modifiers: ShapeModifier[];
  fill: ShapeFillStyle;
  stroke: ShapeStrokeStyle;
}

export interface ShapeLayerConfig {
  shapes: ShapeItem[];
  blendMode?: BlendMode2D;
}

export type VideoTransitionType =
  | 'none'
  | 'fade'
  | 'dissolve'
  | 'wipeleft'
  | 'wiperight'
  | 'slideleft'
  | 'slideright'
  | 'slideup'
  | 'slidedown';

export interface ClipTransition {
  type: VideoTransitionType;
  durationSec: number;
}

export type ParametricEqBandType = 'peaking' | 'lowshelf' | 'highshelf';

export interface ParametricEqBand {
  id: string;
  enabled: boolean;
  type: ParametricEqBandType;
  /** Center/corner frequency in Hz (20..20000) */
  frequencyHz: number;
  /** Gain in dB (-18..18) */
  gainDb: number;
  /** Q factor / slope (0.3..10) */
  q: number;
}

export interface AudioProcessingConfig {
  /** Stereo panning (-1 = full Left, 0 = Center, +1 = full Right) */
  pan?: number;
  /** High-pass cutoff frequency in Hz (0 = off, 20..500 Hz) */
  highPassHz?: number;
  /** Low-band peaking gain in dB at 120 Hz (-12..12 dB) */
  eqLowDb?: number;
  /** Mid-band peaking gain in dB at 1 kHz (-12..12 dB) */
  eqMidDb?: number;
  /** High-band peaking gain in dB at 8 kHz (-12..12 dB) */
  eqHighDb?: number;
  /** Up to 6 fully configurable parametric EQ bands */
  parametricEqBands?: ParametricEqBand[];
  /** Downward noise gate */
  noiseGateEnabled?: boolean;
  /** Noise gate threshold in dBFS (-80..-10, default -45 dB) */
  noiseGateThresholdDb?: number;
  /** Noise gate max attenuation floor in dB (-80..-3, default -36 dB) */
  noiseGateRangeDb?: number;
  /** Noise gate attack in ms (1..100, default 5 ms) */
  noiseGateAttackMs?: number;
  /** Noise gate release in ms (20..1000, default 120 ms) */
  noiseGateReleaseMs?: number;
  /** Noise reduction amount (0..1, FFmpeg afftdn + preview tame) */
  denoise?: number;
  compressorEnabled?: boolean;
  /** Compressor threshold in dBFS (-40..-2) */
  compressorThresholdDb?: number;
  /** Compressor ratio (1.5..12) */
  compressorRatio?: number;
  /** 3-band Linkwitz-Riley multiband compressor */
  multibandEnabled?: boolean;
  /** Low/Mid crossover frequency in Hz (80..500, default 200 Hz) */
  multibandLowCrossHz?: number;
  /** Mid/High crossover frequency in Hz (1500..8000, default 3000 Hz) */
  multibandHighCrossHz?: number;
  multibandLowThresholdDb?: number;
  multibandLowRatio?: number;
  multibandMidThresholdDb?: number;
  multibandMidRatio?: number;
  multibandHighThresholdDb?: number;
  multibandHighRatio?: number;
  limiterEnabled?: boolean;
  /** Stereo delay */
  delayEnabled?: boolean;
  /** Delay time in ms (20..1000, default 220 ms) */
  delayTimeMs?: number;
  /** Delay feedback decay (0..0.75, default 0.35) */
  delayFeedback?: number;
  /** Delay wet mix (0..1, default 0.25) */
  delayMix?: number;
  /** Algorithmic room reverb */
  reverbEnabled?: boolean;
  /** Reverb room size scale (0.1..1, default 0.45) */
  reverbRoomSize?: number;
  /** Reverb decay time in sec (0.2..4, default 1.2) */
  reverbDecaySec?: number;
  /** Reverb wet mix (0..1, default 0.25) */
  reverbMix?: number;
  /** EBU R128 loudness normalization */
  normalizeEnabled?: boolean;
  /** Target integrated loudness in LUFS (-24..-9, default -14 LUFS) */
  normalizeTargetLufs?: number;
  /** Max true peak ceiling in dBTP (-3..-0.1, default -1.0 dBTP) */
  normalizeTruePeakDb?: number;
  /** Optional measured/applied linear makeup gain in dB (-24..24) for preview parity */
  normalizeGainDb?: number;
  /** Automatically attenuates gain when dialogue/foreground clips play on other tracks */
  autoDucking?: boolean;
  /** Auto-ducking sidechain threshold in dBFS (-50..-4, default -28 dB) */
  duckingThresholdDb?: number;
  /** Auto-ducking compression ratio (1.5..20, default 6) */
  duckingRatio?: number;
  /** Auto-ducking attack time in ms (1..500, default 20 ms) */
  duckingAttackMs?: number;
  /** Auto-ducking release time in ms (20..2000, default 250 ms) */
  duckingReleaseMs?: number;
}

export interface AudioBusConfig {
  id: string;
  name: string;
  colorTag?: string;
  /** Bus fader linear gain (0..2, default 1) */
  volume: number;
  /** Bus stereo pan (-1..1, default 0) */
  pan: number;
  muted: boolean;
  solo?: boolean;
  audioProcessing?: AudioProcessingConfig;
}

export interface AudioLoudnessReport {
  integratedLufs: number;
  shortTermMaxLufs: number;
  momentaryMaxLufs: number;
  loudnessRangeLu: number;
  truePeakDbtp: number;
  samplePeakDb: number;
  rmsDb: number;
  phaseCorrelation: number;
  durationSec: number;
  recommendedGainDb?: number;
}

export interface TimelineClip {
  id: string;
  trackId: string;
  mediaId?: string;
  kind: ClipKind;
  name: string;
  /** Position on the timeline in seconds */
  startSec: number;
  /** Visible duration on the timeline in seconds */
  durationSec: number;
  /** Source in-point in seconds */
  sourceInSec: number;
  /** Source out-point in seconds */
  sourceOutSec: number;
  /** Linear gain multiplier (0 = silent, 1 = 100%, 2 = 200%) */
  volume: number;
  muted: boolean;
  speed: number;
  speedCurve?: 'linear' | 'ease-in-out' | 'ramp-fast-slow';
  transform: ClipTransform;
  /** Optional animated clip-level Bézier/geometric alpha mask (Fase B6) */
  mask?: LayerMaskConfig;
  /** Optional 2D motion track parenting link driving clip transform (Fase B6) */
  transformTrackLink?: TrackParentingLink;
  textStyle?: TextStyle;
  /** Optional Fase B7 deterministic vector Shape Layer configuration */
  shapeLayer?: ShapeLayerConfig;
  colorCorrection?: ColorCorrection;
  adjustment?: AdjustmentLayerConfig;
  transitionIn?: ClipTransition;
  transitionOut?: ClipTransition;
  audioFadeInSec?: number;
  audioFadeOutSec?: number;
  audioProcessing?: AudioProcessingConfig;
  effects: EffectInstance[];
  keyframes: Keyframe[];
}

export interface TimelineTrack {
  id: string;
  name: string;
  type: TrackType;
  order: number;
  locked: boolean;
  hidden: boolean;
  muted: boolean;
  solo?: boolean;
  volume: number;
  /** Optional track-level stereo panning (-1..1, default 0) */
  pan?: number;
  /** Optional audio submix bus ID (e.g. "bus_dialogue", "bus_music", "bus_sfx") */
  busId?: string;
  colorTag?: string;
  heightPx?: number;
  groupId?: string;
  groupName?: string;
  groupCollapsed?: boolean;
}

export interface TimelineMarker {
  id: string;
  timeSec: number;
  label: string;
  color: string;
}

export interface Scene3DState {
  activeModelSource: 'procedural_vehicle' | 'uploaded' | 'image_relief';
  modelName: string;
  shaderMode: ShaderMode3D;
  rotationY: number;
  scale: number;
  explodeAmount: number;
  lightIntensity: number;
  outlineWidth: number;
  backgroundHex: string;
  reliefDepth: number;
  sourceImageMediaId?: string;
  /** Optional Fase B7 deterministic transparent background mode for alpha compositing */
  transparentBackground?: boolean;
  /** Optional Fase B7 deterministic angular speed (rad/sec) driven by frameIndex/fps */
  animRotationSpeedRadPerSec?: number;
}

export type CompositorNodeKind =
  | 'media_in'
  | 'scene_3d'
  | 'color_grade'
  | 'blur'
  | 'directional_blur'
  | 'sharpen'
  | 'vignette'
  | 'halftone'
  | 'glow'
  | 'chromatic_aberration'
  | 'pixelate'
  | 'film_grain'
  | 'sepia'
  | 'invert'
  | 'posterize'
  | 'threshold'
  | 'mirror'
  | 'mask'
  | 'particles'
  | 'transform_2d'
  | 'merge'
  | 'output';

export type NodePortDataType = 'image' | 'mask' | 'audio' | 'scalar' | 'color' | 'lut';

export interface NodePortSpec {
  name: string;
  label: string;
  dataType: NodePortDataType;
  required?: boolean;
}

export interface NodeParamKeyframe {
  id: string;
  paramKey: string;
  timeSec: number;
  value: number;
  easing: KeyframeEasing;
  /** Optional Fase B7 Graph Editor incoming interpolation mode */
  interpolationIn?: KeyframeInterpolationMode;
  /** Optional Fase B7 Graph Editor outgoing interpolation mode */
  interpolationOut?: KeyframeInterpolationMode;
  /** Optional Fase B7 Graph Editor cubic Bézier tangent handles */
  tangents?: KeyframeBezierTangents;
}

export interface CompositorNode {
  id: string;
  kind: CompositorNodeKind;
  version?: string;
  label: string;
  x: number;
  y: number;
  enabled?: boolean;
  params: Record<string, number | string | boolean>;
  keyframes?: NodeParamKeyframe[];
}

export interface CompositorEdge {
  id: string;
  fromNodeId: string;
  fromPort: string;
  toNodeId: string;
  toPort: string;
}

export interface NodeGraph {
  version?: string;
  enabled: boolean;
  cacheMemoryLimitMb?: number;
  nodes: CompositorNode[];
  edges: CompositorEdge[];
}

export type NodeCompileStatus = 'idle' | 'ready' | 'skipped' | 'pending' | 'error';

export interface NodeCompileDiagnostic {
  status: NodeCompileStatus;
  message?: string;
}

export interface CompiledCompositorGraph {
  orderedActiveNodes: CompositorNode[];
  requiredNodeIds: string[];
  nodeDiagnostics: Record<string, NodeCompileDiagnostic>;
  errors: string[];
  pendingNodeIds: string[];
  migrationNotes?: string[];
  hasErrors: boolean;
  hasPendingActiveNodes: boolean;
}

export interface ProjectSettings {
  width: number;
  height: number;
  fps: number;
  aspectRatio: AspectRatioPreset;
  sampleRate: number;
  backgroundColor: string;
  proxyResolution?: ProxyResolution;
  proxyQuality?: ProxyQuality;
  useProxiesInPreview?: boolean;
  nodeCacheMemoryLimitMb?: number;
  /** Master bus brickwall clipping protection (default true) */
  masterLimiterEnabled?: boolean;
  /** Master bus limiter ceiling in dBFS (-6..-0.1, default -0.5 dBFS) */
  masterLimiterCeilingDb?: number;
  /** Target loudness standard for master metering (e.g. -14, -16, -23, -24 LUFS) */
  masterTargetLufs?: number;
  /** Controlled preview resolution scale (25% / 50% / 75% / 100%) */
  previewQuality?: PreviewQuality;
  /** Bounded RAM frame cache limit in MB (default 32 MB for 4 GB RAM machines) */
  previewMemoryCacheMb?: number;
  /** Bounded disk preview frame cache limit in MB (default 128 MB) */
  previewDiskCacheMb?: number;
  /** Whether disk frame caching is active for preview frames */
  previewDiskCacheEnabled?: boolean;
}

export interface PreviewMemoryCacheStats {
  entries: number;
  maxEntries: number;
  memoryBytesUsed: number;
  maxMemoryBytes: number;
  hits: number;
  misses: number;
  evictions: number;
}

export interface PreviewDiskCacheStats {
  entries: number;
  totalBytes: number;
  maxBytes: number;
  qualities: Record<PreviewQuality, { entries: number; bytes: number }>;
}

export interface NarrativeProject {
  formatVersion: string;
  id: string;
  name: string;
  description: string;
  createdAt: string;
  updatedAt: string;
  workMode?: WorkMode;
  settings: ProjectSettings;
  media: MediaAsset[];
  tracks: TimelineTrack[];
  clips: TimelineClip[];
  markers: TimelineMarker[];
  scene3d?: Scene3DState;
  nodeGraph?: NodeGraph;
  /** Project-saved reusable adjustment layer presets */
  customAdjustmentPresets?: SavedAdjustmentPreset[];
  /** Submix audio buses routed into the Master bus (Dialogue, Music, SFX, custom) */
  audioBuses?: AudioBusConfig[];
  /** Verifiable 2D point & planar motion tracks (Fase B6, optional for .narrative 1.1.0 compatibility) */
  motionTracks?: MotionTrack[];
  metadata: {
    appVersion: string;
    lastSavedBy: string;
    notes?: string;
  };
}

export interface ProjectSummary {
  id: string;
  name: string;
  description: string;
  formatVersion: string;
  updatedAt: string;
  createdAt: string;
  settings: ProjectSettings;
  mediaCount: number;
  clipCount: number;
  durationSec: number;
  hasRecoveryBackup: boolean;
  recoveryUpdatedAt?: string;
  isCorruptedMain?: boolean;
  snapshotCount?: number;
}

export type ProjectSnapshotReason = 'manual' | 'save' | 'autosave' | 'pre-restore';

export interface ProjectSnapshotSummary {
  id: string;
  createdAt: string;
  reason: ProjectSnapshotReason;
  label?: string;
  sizeBytes: number;
  clipCount: number;
  mediaCount: number;
  durationSec: number;
}

export interface ProjectRecoveryInfo {
  projectId: string;
  mainValid: boolean;
  mainError?: string;
  mainUpdatedAt?: string;
  hasNewerAutosave: boolean;
  autosaveValid: boolean;
  autosaveUpdatedAt?: string;
  snapshots: ProjectSnapshotSummary[];
  recommendedSource: 'main' | 'autosave' | 'snapshot' | 'none';
}

export type ExportContainer = 'mp4' | 'mov' | 'webm';
export type ExportVideoCodec = 'libx264' | 'libvpx-vp9';
export type ExportQualityPreset = 'high' | 'medium' | 'fast';

export interface ExportSettings {
  filename: string;
  container: ExportContainer;
  videoCodec: ExportVideoCodec;
  width: number;
  height: number;
  fps: number;
  quality: ExportQualityPreset;
  audioBitrateKbps: number;
}

export type ExportJobState =
  | 'queued'
  | 'running'
  | 'verifying'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted';

export interface ExportJobStatus {
  jobId: string;
  projectId: string;
  state: ExportJobState;
  progress: number;
  elapsedMs: number;
  startedAt?: string;
  updatedAt?: string;
  tempFilename?: string;
  outputFilename?: string;
  outputUrl?: string;
  outputSizeBytes?: number;
  verifiedStreamSummary?: string;
  error?: string;
  logs: string[];
}

export interface SilenceInterval {
  startSec: number;
  endSec: number;
  durationSec: number;
}

export {
  buildBezierTrackFfmpegExpr,
  evaluateBezierKeyframeSpeed,
  evaluateBezierKeyframeTrack,
  evaluateBezierTrackWithDerivative,
  evaluateNormalizedCubicBezier,
  resolveSegmentBezierHandles,
  sampleBezierTrackForGraphUi,
  solveCubicBezierXToU,
  sortAndDedupeKeyframes,
  type BezierKeyframeLike,
  type GraphSamplePoint,
} from './bezierGraph';

export {
  applyRoundCornersToPolyline,
  applyTrimPathsToPolylines,
  evaluateTrimPathsModifier,
  isShapeLayerAnimated,
  renderShapeLayerFrame,
} from './shapeLayerEngine';

export {
  hashParticleSeed,
  normalizeParticleParams,
  PARTICLES_FIXED_DT,
  PARTICLES_SNAPSHOT_INTERVAL_FRAMES,
  ParticleSnapshotCache,
  renderParticlesFrame,
  sharedParticleSnapshotCache,
  type ParticlePreset,
  type ParticleSimulationParams,
  type ParticleSimulationState,
  type SimulatedParticle,
} from './particlesEngine';

export {
  renderScene3DFrame,
  type Scene3DRenderTarget,
} from './scene3dRenderer';

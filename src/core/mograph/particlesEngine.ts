import { cloneRasterFrame, createRasterFrame, type RasterFrame } from '../operators/types';

export type ParticlePreset = 'sparks' | 'dust' | 'snow' | 'confetti' | 'smoke';

export interface ParticleSimulationParams {
  preset: ParticlePreset;
  seed: number;
  /** Particles emitted per second (maps from emissionRate or legacy density) */
  emissionRate: number;
  /** Instantaneous initial burst count at frame 0 */
  bursts: number;
  lifetimeMin: number;
  lifetimeMax: number;
  /** Initial velocity in normalized screen height units per second */
  speed: number;
  /** Emission cone spread in degrees (0..360) */
  spreadDeg: number;
  /** Downward gravity acceleration in normalized screen height units / s^2 */
  gravity: number;
  /** Linear velocity damping per second (0..5) */
  drag: number;
  /** Deterministic curl-noise turbulence strength (0..3) */
  turbulence: number;
  /** Particle base radius in pixels at 1080p height */
  size: number;
  colorHex: string;
  /** Normalized emitter origin X [0..1] */
  emitterX: number;
  /** Normalized emitter origin Y [0..1] */
  emitterY: number;
}

export interface SimulatedParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  maxAge: number;
  size: number;
  rotation: number;
  rotSpeed: number;
  r: number;
  g: number;
  b: number;
  opacity: number;
}

export interface ParticleSimulationState {
  stepIndex: number;
  rngState: number;
  emitAccumulator: number;
  particles: SimulatedParticle[];
}

export const PARTICLES_FIXED_DT = 1 / 120;
export const PARTICLES_SNAPSHOT_INTERVAL_FRAMES = 30;
const MAX_ACTIVE_PARTICLES = 600;

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

/**
 * Deterministic 32-bit FNV-1a string hash for seeding PRNG from (clipId + nodeId + userSeed).
 */
export function hashParticleSeed(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) || 0x9e3779b9;
}

/**
 * Pure stateful Mulberry32 step (returns next uint32 state and float in [0, 1)).
 * Zero Math.random(), zero wall-clock dependencies.
 */
function nextMulberry32(state: number): { nextState: number; value: number } {
  const nextState = (state + 0x6d2b79f5) >>> 0;
  let t = Math.imul(nextState ^ (nextState >>> 15), 1 | nextState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return { nextState, value };
}

function hash2DNoise(ix: number, iy: number, seed: number): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

/**
 * Deterministic 2D smooth value noise for curl-like turbulence without wall-clock or Math.random.
 */
function sampleDeterministicTurbulence(x: number, y: number, stepIndex: number, seed: number): [number, number] {
  const t = stepIndex * PARTICLES_FIXED_DT * 1.4;
  const fx = x * 6 + t;
  const fy = y * 6 - t * 0.7;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  const tx = fx - ix;
  const ty = fy - iy;
  const ux = tx * tx * (3 - 2 * tx);
  const uy = ty * ty * (3 - 2 * ty);

  const sampleChannel = (chSeed: number): number => {
    const a = hash2DNoise(ix, iy, chSeed);
    const b = hash2DNoise(ix + 1, iy, chSeed);
    const c = hash2DNoise(ix, iy + 1, chSeed);
    const d = hash2DNoise(ix + 1, iy + 1, chSeed);
    const ab = a + (b - a) * ux;
    const cd = c + (d - c) * ux;
    return (ab + (cd - ab) * uy) * 2 - 1;
  };

  return [sampleChannel(seed ^ 0x13579bdf), sampleChannel(seed ^ 0x2468ace1)];
}

function parseHexColor(hex: string): [number, number, number] {
  const clean = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex.slice(1) : 'F59E0B';
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

const CONFETTI_PALETTE: ReadonlyArray<[number, number, number]> = [
  [244, 63, 94],
  [56, 189, 248],
  [250, 204, 21],
  [52, 211, 153],
  [168, 85, 247],
];

export function normalizeParticleParams(
  raw: Record<string, number | string | boolean>
): ParticleSimulationParams {
  const presetRaw = String(raw.preset ?? 'sparks');
  const preset: ParticlePreset =
    presetRaw === 'dust' ||
    presetRaw === 'snow' ||
    presetRaw === 'confetti' ||
    presetRaw === 'smoke'
      ? presetRaw
      : 'sparks';

  const densityLegacy = typeof raw.density === 'number' ? raw.density : undefined;
  const emissionRate = clamp(
    typeof raw.emissionRate === 'number'
      ? raw.emissionRate
      : densityLegacy !== undefined
        ? densityLegacy
        : 45,
    0,
    400
  );
  const presetDefaults: Record<
    ParticlePreset,
    { gravity: number; drag: number; spreadDeg: number; size: number; colorHex: string; emitterY: number }
  > = {
    sparks: { gravity: 0.75, drag: 0.45, spreadDeg: 140, size: 7, colorHex: '#F59E0B', emitterY: 0.55 },
    dust: { gravity: -0.04, drag: 0.85, spreadDeg: 360, size: 6, colorHex: '#E2E8F0', emitterY: 0.5 },
    snow: { gravity: 0.22, drag: 0.65, spreadDeg: 110, size: 8, colorHex: '#F8FAFC', emitterY: 0.08 },
    confetti: { gravity: 0.42, drag: 0.9, spreadDeg: 150, size: 11, colorHex: '#38BDF8', emitterY: 0.2 },
    smoke: { gravity: -0.22, drag: 1.1, spreadDeg: 65, size: 22, colorHex: '#CBD5E1', emitterY: 0.75 },
  };
  const def = presetDefaults[preset];

  const lifetimeMin = clamp(typeof raw.lifetimeMin === 'number' ? raw.lifetimeMin : 0.8, 0.1, 12);
  const lifetimeMax = clamp(
    typeof raw.lifetimeMax === 'number' ? raw.lifetimeMax : Math.max(lifetimeMin + 0.5, 2.0),
    lifetimeMin,
    15
  );

  return {
    preset,
    seed: Math.round(clamp(typeof raw.seed === 'number' ? raw.seed : 42, 0, 9999999)),
    emissionRate,
    bursts: Math.round(clamp(typeof raw.bursts === 'number' ? raw.bursts : 16, 0, 200)),
    lifetimeMin,
    lifetimeMax,
    speed: clamp(typeof raw.speed === 'number' ? raw.speed : 0.45, 0.01, 4),
    spreadDeg: clamp(typeof raw.spreadDeg === 'number' ? raw.spreadDeg : def.spreadDeg, 0, 360),
    gravity: clamp(typeof raw.gravity === 'number' ? raw.gravity : def.gravity, -4, 4),
    drag: clamp(typeof raw.drag === 'number' ? raw.drag : def.drag, 0, 5),
    turbulence: clamp(typeof raw.turbulence === 'number' ? raw.turbulence : 0.35, 0, 3),
    size: clamp(typeof raw.size === 'number' ? raw.size : def.size, 1, 80),
    colorHex:
      typeof raw.colorHex === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.colorHex)
        ? raw.colorHex
        : def.colorHex,
    emitterX: clamp(typeof raw.emitterX === 'number' ? raw.emitterX : 0.5, 0, 1),
    emitterY: clamp(typeof raw.emitterY === 'number' ? raw.emitterY : def.emitterY, 0, 1),
  };
}

function spawnSingleParticle(
  state: ParticleSimulationState,
  params: ParticleSimulationParams,
  baseRgb: [number, number, number]
): void {
  if (state.particles.length >= MAX_ACTIVE_PARTICLES) return;

  const r1 = nextMulberry32(state.rngState);
  state.rngState = r1.nextState;
  const r2 = nextMulberry32(state.rngState);
  state.rngState = r2.nextState;
  const r3 = nextMulberry32(state.rngState);
  state.rngState = r3.nextState;
  const r4 = nextMulberry32(state.rngState);
  state.rngState = r4.nextState;
  const r5 = nextMulberry32(state.rngState);
  state.rngState = r5.nextState;
  const r6 = nextMulberry32(state.rngState);
  state.rngState = r6.nextState;

  const baseAngle =
    params.preset === 'snow'
      ? Math.PI / 2
      : params.preset === 'smoke'
        ? -Math.PI / 2
        : -Math.PI / 2;
  const spreadRad = (params.spreadDeg * Math.PI) / 180;
  const angle = baseAngle + (r1.value - 0.5) * spreadRad;
  const speedMag = params.speed * (0.45 + r2.value * 0.9);
  const maxAge = params.lifetimeMin + (params.lifetimeMax - params.lifetimeMin) * r3.value;

  const jitterX = params.preset === 'snow' || params.preset === 'dust' ? (r4.value - 0.5) * 0.85 : (r4.value - 0.5) * 0.04;
  const jitterY = params.preset === 'dust' ? (r5.value - 0.5) * 0.85 : (r5.value - 0.5) * 0.03;

  let pr = baseRgb[0];
  let pg = baseRgb[1];
  let pb = baseRgb[2];
  if (params.preset === 'confetti') {
    const pick = CONFETTI_PALETTE[Math.floor(r6.value * CONFETTI_PALETTE.length) % CONFETTI_PALETTE.length];
    pr = pick[0];
    pg = pick[1];
    pb = pick[2];
  } else if (params.preset === 'sparks') {
    // Subtle deterministic warm tint variation
    pg = Math.round(clamp(pg * (0.7 + r6.value * 0.5), 0, 255));
  }

  state.particles.push({
    x: params.emitterX + jitterX,
    y: params.emitterY + jitterY,
    vx: Math.cos(angle) * speedMag,
    vy: Math.sin(angle) * speedMag,
    age: 0,
    maxAge,
    size: params.size * (0.65 + r5.value * 0.7),
    rotation: r6.value * Math.PI * 2,
    rotSpeed: (r1.value - 0.5) * 8,
    r: pr,
    g: pg,
    b: pb,
    opacity: params.preset === 'smoke' ? 0.55 : 0.95,
  });
}

function stepParticleSimulation(
  state: ParticleSimulationState,
  params: ParticleSimulationParams,
  baseRgb: [number, number, number],
  seedHash: number
): void {
  const dt = PARTICLES_FIXED_DT;

  // Step 0 burst
  if (state.stepIndex === 0 && params.bursts > 0) {
    for (let i = 0; i < params.bursts; i++) {
      spawnSingleParticle(state, params, baseRgb);
    }
  }

  state.emitAccumulator += params.emissionRate * dt;
  while (state.emitAccumulator >= 1) {
    state.emitAccumulator -= 1;
    spawnSingleParticle(state, params, baseRgb);
  }

  const dragFactor = Math.max(0, 1 - params.drag * dt);
  const alive: SimulatedParticle[] = [];

  for (let i = 0; i < state.particles.length; i++) {
    const p = state.particles[i];
    const nextAge = p.age + dt;
    if (nextAge >= p.maxAge) continue;

    let ax = 0;
    let ay = params.gravity;
    if (params.turbulence > 0.001) {
      const [tx, ty] = sampleDeterministicTurbulence(p.x, p.y, state.stepIndex, seedHash);
      ax += tx * params.turbulence * 0.9;
      ay += ty * params.turbulence * 0.9;
    }

    p.vx = (p.vx + ax * dt) * dragFactor;
    p.vy = (p.vy + ay * dt) * dragFactor;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.rotation += p.rotSpeed * dt;
    p.age = nextAge;
    alive.push(p);
  }

  state.particles = alive;
  state.stepIndex += 1;
}

function cloneSimState(st: ParticleSimulationState): ParticleSimulationState {
  return {
    stepIndex: st.stepIndex,
    rngState: st.rngState,
    emitAccumulator: st.emitAccumulator,
    particles: st.particles.map((p) => ({ ...p })),
  };
}

/**
 * Deterministic snapshot cache storing simulation checkpoints every K frames.
 * Automatically invalidates when signature (seed, params, fps) changes.
 */
export class ParticleSnapshotCache {
  private readonly cachesBySignature = new Map<string, Map<number, ParticleSimulationState>>();
  private readonly maxSignatures: number;
  private readonly snapshotIntervalFrames: number;

  constructor(
    snapshotIntervalFrames = PARTICLES_SNAPSHOT_INTERVAL_FRAMES,
    maxSignatures = 16
  ) {
    this.snapshotIntervalFrames = Math.max(1, Math.round(snapshotIntervalFrames));
    this.maxSignatures = Math.max(1, Math.round(maxSignatures));
  }

  clear(): void {
    this.cachesBySignature.clear();
  }

  getStats(): { signatureCount: number; snapshotCount: number } {
    let snapshotCount = 0;
    for (const m of this.cachesBySignature.values()) {
      snapshotCount += m.size;
    }
    return { signatureCount: this.cachesBySignature.size, snapshotCount };
  }

  simulateToFrame(
    params: ParticleSimulationParams,
    frameIndex: number,
    fps: number,
    seedKey: string
  ): ParticleSimulationState {
    const safeFrame = Math.max(0, Math.round(frameIndex));
    const safeFps = Math.max(1, Math.min(120, Math.round(fps)));
    const targetSteps = Math.round((safeFrame / safeFps) / PARTICLES_FIXED_DT);
    const seedHash = hashParticleSeed(`${seedKey}:${params.seed}`);
    const sig = `${seedKey}|${safeFps}|${JSON.stringify(params)}`;

    let frameMap = this.cachesBySignature.get(sig);
    if (!frameMap) {
      if (this.cachesBySignature.size >= this.maxSignatures) {
        const oldestKey = this.cachesBySignature.keys().next().value;
        if (oldestKey !== undefined) this.cachesBySignature.delete(oldestKey);
      }
      frameMap = new Map<number, ParticleSimulationState>();
      this.cachesBySignature.set(sig, frameMap);
    }

    // Find closest cached snapshot <= targetSteps
    let bestSnapSteps = -1;
    let bestSnap: ParticleSimulationState | null = null;
    for (const [snapSteps, snap] of frameMap.entries()) {
      if (snapSteps <= targetSteps && snapSteps > bestSnapSteps) {
        bestSnapSteps = snapSteps;
        bestSnap = snap;
      }
    }

    const state: ParticleSimulationState = bestSnap
      ? cloneSimState(bestSnap)
      : {
          stepIndex: 0,
          rngState: seedHash,
          emitAccumulator: 0,
          particles: [],
        };

    const baseRgb = parseHexColor(params.colorHex);
    const stepsPerSnapshot = Math.max(
      1,
      Math.round((this.snapshotIntervalFrames / safeFps) / PARTICLES_FIXED_DT)
    );

    while (state.stepIndex < targetSteps) {
      stepParticleSimulation(state, params, baseRgb, seedHash);
      if (state.stepIndex % stepsPerSnapshot === 0 && !frameMap.has(state.stepIndex)) {
        frameMap.set(state.stepIndex, cloneSimState(state));
      }
    }

    return state;
  }
}

export const sharedParticleSnapshotCache = new ParticleSnapshotCache();

function blendStraightAlpha(
  dst: Uint8ClampedArray,
  idx: number,
  sr: number,
  sg: number,
  sb: number,
  sa: number
): void {
  if (sa <= 0.001) return;
  const da = dst[idx + 3] / 255;
  const outA = sa + da * (1 - sa);
  if (outA <= 0.001) return;
  const inv = 1 / outA;
  dst[idx] = Math.round((sr * sa + dst[idx] * da * (1 - sa)) * inv);
  dst[idx + 1] = Math.round((sg * sa + dst[idx + 1] * da * (1 - sa)) * inv);
  dst[idx + 2] = Math.round((sb * sa + dst[idx + 2] * da * (1 - sa)) * inv);
  dst[idx + 3] = Math.round(clamp(outA, 0, 1) * 255);
}

/**
 * Pure deterministic CPU particle rasterizer shared identically by Preview and FFmpeg export.
 * Always computes state from integer `frameIndex` and `fps` with zero wall-clock calls.
 */
export function renderParticlesFrame(
  rawParams: Record<string, number | string | boolean>,
  frameIndex: number,
  width: number,
  height: number,
  fps: number,
  seedKey: string,
  baseFrame?: RasterFrame,
  cache: ParticleSnapshotCache = sharedParticleSnapshotCache
): RasterFrame {
  const params = normalizeParticleParams(rawParams);
  const sim = cache.simulateToFrame(params, frameIndex, fps, seedKey);
  const out = baseFrame ? cloneRasterFrame(baseFrame) : createRasterFrame(width, height);
  const sizeScale = height / 1080;

  for (const p of sim.particles) {
    const lifeFrac = clamp(p.age / Math.max(0.01, p.maxAge), 0, 1);
    const fadeIn = clamp(lifeFrac / 0.12, 0, 1);
    const fadeOut = clamp((1 - lifeFrac) / 0.35, 0, 1);
    const alpha = clamp(p.opacity * fadeIn * fadeOut, 0, 1);
    if (alpha <= 0.005) continue;

    const cx = p.x * out.width;
    const cy = p.y * out.height;
    const rad = Math.max(1.2, p.size * sizeScale * (params.preset === 'smoke' ? 0.8 + lifeFrac * 1.1 : 1));
    const pad = Math.ceil(rad + 2);
    const x0 = Math.max(0, Math.floor(cx - pad));
    const y0 = Math.max(0, Math.floor(cy - pad));
    const x1 = Math.min(out.width - 1, Math.ceil(cx + pad));
    const y1 = Math.min(out.height - 1, Math.ceil(cy + pad));
    if (x1 < x0 || y1 < y0) continue;

    if (params.preset === 'confetti') {
      const cosR = Math.cos(p.rotation);
      const sinR = Math.sin(p.rotation);
      const hw = rad;
      const hh = rad * 0.55;
      for (let py = y0; py <= y1; py++) {
        const dy = py + 0.5 - cy;
        const row = py * out.width;
        for (let px = x0; px <= x1; px++) {
          const dx = px + 0.5 - cx;
          const lx = Math.abs(dx * cosR + dy * sinR);
          const ly = Math.abs(-dx * sinR + dy * cosR);
          if (lx <= hw + 0.5 && ly <= hh + 0.5) {
            const covX = clamp(hw + 0.5 - lx, 0, 1);
            const covY = clamp(hh + 0.5 - ly, 0, 1);
            blendStraightAlpha(out.data, (row + px) * 4, p.r, p.g, p.b, alpha * covX * covY);
          }
        }
      }
    } else if (params.preset === 'sparks') {
      const speedMag = Math.hypot(p.vx, p.vy);
      const dirX = speedMag > 1e-4 ? p.vx / speedMag : 0;
      const dirY = speedMag > 1e-4 ? p.vy / speedMag : -1;
      const streak = Math.min(rad * 2.4, speedMag * out.height * 0.025);
      for (let py = y0 - Math.ceil(streak); py <= y1 + Math.ceil(streak); py++) {
        if (py < 0 || py >= out.height) continue;
        const dy = py + 0.5 - cy;
        const row = py * out.width;
        for (let px = x0 - Math.ceil(streak); px <= x1 + Math.ceil(streak); px++) {
          if (px < 0 || px >= out.width) continue;
          const dx = px + 0.5 - cx;
          const along = dx * dirX + dy * dirY;
          const clampedAlong = clamp(along, -streak, 0);
          const dist = Math.hypot(dx - dirX * clampedAlong, dy - dirY * clampedAlong);
          if (dist <= rad) {
            const falloff = 1 - dist / rad;
            const cov = falloff * falloff;
            blendStraightAlpha(out.data, (row + px) * 4, p.r, p.g, p.b, alpha * cov);
          }
        }
      }
    } else {
      // Soft radial disc (snow, dust, smoke)
      for (let py = y0; py <= y1; py++) {
        const dy = py + 0.5 - cy;
        const row = py * out.width;
        for (let px = x0; px <= x1; px++) {
          const dx = px + 0.5 - cx;
          const dist = Math.hypot(dx, dy);
          if (dist <= rad) {
            const norm = dist / rad;
            const falloff =
              params.preset === 'smoke'
                ? Math.pow(1 - norm, 2.2)
                : clamp(1 - norm * norm, 0, 1);
            blendStraightAlpha(out.data, (row + px) * 4, p.r, p.g, p.b, alpha * falloff);
          }
        }
      }
    }
  }

  return out;
}

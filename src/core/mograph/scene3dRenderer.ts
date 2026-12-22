import { createRasterFrame, type RasterFrame } from '../operators/types';
import type { Scene3DState } from '../types';

export interface Scene3DRenderTarget {
  width: number;
  height: number;
  fps: number;
  pixelFormat: 'RGBA8';
  colorSpace: 'rec709';
  alphaMode: 'straight';
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

interface Tri3D {
  a: Vec3;
  b: Vec3;
  c: Vec3;
  color: [number, number, number];
  metallic: number;
  roughness: number;
  partId: number;
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = /^#[0-9a-fA-F]{6}$/.test(hex) ? hex.slice(1) : '0B1120';
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function sub3(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function dot3(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function norm3(v: Vec3): Vec3 {
  const l = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / l, y: v.y / l, z: v.z / l };
}

function addBoxMesh(
  tris: Tri3D[],
  center: Vec3,
  size: Vec3,
  color: [number, number, number],
  metallic: number,
  roughness: number,
  partId: number
): void {
  const hx = size.x * 0.5;
  const hy = size.y * 0.5;
  const hz = size.z * 0.5;
  const cx = center.x;
  const cy = center.y;
  const cz = center.z;

  const v: Vec3[] = [
    { x: cx - hx, y: cy - hy, z: cz + hz }, // 0: front-bottom-left
    { x: cx + hx, y: cy - hy, z: cz + hz }, // 1: front-bottom-right
    { x: cx + hx, y: cy + hy, z: cz + hz }, // 2: front-top-right
    { x: cx - hx, y: cy + hy, z: cz + hz }, // 3: front-top-left
    { x: cx - hx, y: cy - hy, z: cz - hz }, // 4: back-bottom-left
    { x: cx + hx, y: cy - hy, z: cz - hz }, // 5: back-bottom-right
    { x: cx + hx, y: cy + hy, z: cz - hz }, // 6: back-top-right
    { x: cx - hx, y: cy + hy, z: cz - hz }, // 7: back-top-left
  ];

  // Counter-clockwise outward faces
  const faces: Array<[number, number, number, number]> = [
    [0, 1, 2, 3], // front (+Z)
    [5, 4, 7, 6], // back (-Z)
    [4, 0, 3, 7], // left (-X)
    [1, 5, 6, 2], // right (+X)
    [3, 2, 6, 7], // top (+Y)
    [4, 5, 1, 0], // bottom (-Y)
  ];

  for (const [i0, i1, i2, i3] of faces) {
    tris.push({ a: v[i0], b: v[i1], c: v[i2], color, metallic, roughness, partId });
    tris.push({ a: v[i0], b: v[i2], c: v[i3], color, metallic, roughness, partId });
  }
}

function addWheelCylinderX(
  tris: Tri3D[],
  center: Vec3,
  radius: number,
  width: number,
  color: [number, number, number],
  partId: number
): void {
  const segs = 12;
  const hx = width * 0.5;
  const leftC: Vec3 = { x: center.x - hx, y: center.y, z: center.z };
  const rightC: Vec3 = { x: center.x + hx, y: center.y, z: center.z };

  for (let i = 0; i < segs; i++) {
    const a0 = (i / segs) * Math.PI * 2;
    const a1 = ((i + 1) / segs) * Math.PI * 2;
    const y0 = center.y + Math.sin(a0) * radius;
    const z0 = center.z + Math.cos(a0) * radius;
    const y1 = center.y + Math.sin(a1) * radius;
    const z1 = center.z + Math.cos(a1) * radius;

    const l0: Vec3 = { x: center.x - hx, y: y0, z: z0 };
    const l1: Vec3 = { x: center.x - hx, y: y1, z: z1 };
    const r0: Vec3 = { x: center.x + hx, y: y0, z: z0 };
    const r1: Vec3 = { x: center.x + hx, y: y1, z: z1 };

    // Side tread
    tris.push({ a: l0, b: r0, c: r1, color, metallic: 0.1, roughness: 0.8, partId });
    tris.push({ a: l0, b: r1, c: l1, color, metallic: 0.1, roughness: 0.8, partId });
    // Caps
    tris.push({ a: leftC, b: l1, c: l0, color: [148, 163, 184], metallic: 0.8, roughness: 0.25, partId });
    tris.push({ a: rightC, b: r0, c: r1, color: [148, 163, 184], metallic: 0.8, roughness: 0.25, partId });
  }
}

function buildProceduralSceneGeometry(explodeAmount: number): Tri3D[] {
  const ex = clamp(explodeAmount, 0, 5);
  const tris: Tri3D[] = [];

  // 1. Main lower GT chassis
  addBoxMesh(
    tris,
    { x: 0, y: 0.05, z: 0 },
    { x: 1.45, y: 0.42, z: 2.85 },
    [220, 38, 38],
    0.55,
    0.28,
    1
  );

  // 2. Sculpted upper cabin (lifts upward on explode)
  addBoxMesh(
    tris,
    { x: 0, y: 0.46 + ex * 0.55, z: -0.15 },
    { x: 1.12, y: 0.42, z: 1.32 },
    [30, 41, 59],
    0.8,
    0.15,
    2
  );

  // 3. Front hood intake / splitter (moves forward on explode)
  addBoxMesh(
    tris,
    { x: 0, y: 0.14, z: 1.15 + ex * 0.45 },
    { x: 1.36, y: 0.2, z: 0.72 },
    [239, 68, 68],
    0.5,
    0.3,
    3
  );

  // 4. Rear wing / spoiler (moves back & up on explode)
  addBoxMesh(
    tris,
    { x: 0, y: 0.52 + ex * 0.45, z: -1.32 - ex * 0.45 },
    { x: 1.5, y: 0.09, z: 0.34 },
    [15, 23, 42],
    0.4,
    0.35,
    4
  );

  // 5. Headlights (glowing cool white)
  addBoxMesh(
    tris,
    { x: -0.48, y: 0.12, z: 1.44 + ex * 0.48 },
    { x: 0.28, y: 0.12, z: 0.08 },
    [248, 250, 252],
    0.9,
    0.1,
    5
  );
  addBoxMesh(
    tris,
    { x: 0.48, y: 0.12, z: 1.44 + ex * 0.48 },
    { x: 0.28, y: 0.12, z: 0.08 },
    [248, 250, 252],
    0.9,
    0.1,
    5
  );

  // 6. 4 wheels (expand laterally on explode)
  const wheelCoords: Array<[number, number, number]> = [
    [-0.78 - ex * 0.42, -0.16, 0.9],
    [0.78 + ex * 0.42, -0.16, 0.9],
    [-0.78 - ex * 0.42, -0.16, -0.92],
    [0.78 + ex * 0.42, -0.16, -0.92],
  ];
  for (let i = 0; i < wheelCoords.length; i++) {
    const [wx, wy, wz] = wheelCoords[i];
    addWheelCylinderX(tris, { x: wx, y: wy, z: wz }, 0.32, 0.24, [30, 35, 42], 10 + i);
  }

  return tris;
}

function transformVertex(
  v: Vec3,
  scale: number,
  rotY: number,
  pitchX: number,
  camZ: number
): Vec3 {
  const sx = v.x * scale;
  const sy = v.y * scale;
  const sz = v.z * scale;

  // Yaw around Y
  const cy = Math.cos(rotY);
  const syr = Math.sin(rotY);
  const rx = sx * cy + sz * syr;
  const rz1 = -sx * syr + sz * cy;

  // Pitch around X (camera elevated view)
  const cp = Math.cos(pitchX);
  const sp = Math.sin(pitchX);
  const ry = sy * cp - rz1 * sp;
  const rz = sy * sp + rz1 * cp + camZ;

  return { x: rx, y: ry, z: rz };
}

/**
 * Pure deterministic CPU software 3D renderer shared identically by Preview and FFmpeg export.
 * Contract: `renderScene3DFrame(sceneState, frameIndex, targetConfig)`
 * - Single composition clock: `timeSeconds = frameIndex / fps`
 * - Zero wall-clock or WebGL headless GPU variance
 * - Explicit top-down RGBA8 buffer layout (y=0 top -> y=height-1 bottom), Rec.709 color, straight alpha
 */
export function renderScene3DFrame(
  sceneState: Scene3DState,
  frameIndex: number,
  targetConfig: Scene3DRenderTarget
): RasterFrame {
  const w = Math.max(2, Math.round(targetConfig.width));
  const h = Math.max(2, Math.round(targetConfig.height));
  const safeFps = Math.max(1, Math.min(120, Math.round(targetConfig.fps)));
  const safeFrame = Math.max(0, Math.round(frameIndex));
  const timeSeconds = safeFrame / safeFps;

  const transparentBg = Boolean(sceneState.transparentBackground);
  const [bgR, bgG, bgB] = parseHexRgb(sceneState.backgroundHex || '#0B1120');

  const frame = createRasterFrame(
    w,
    h,
    transparentBg ? [0, 0, 0, 0] : [bgR, bgG, bgB, 255]
  );

  // Subtle deterministic studio gradient when background is opaque
  if (!transparentBg) {
    for (let py = 0; py < h; py++) {
      const grad = 1 - (py / Math.max(1, h - 1)) * 0.25;
      const r = Math.round(bgR * grad);
      const g = Math.round(bgG * grad);
      const b = Math.round(bgB * grad);
      const row = py * w;
      for (let px = 0; px < w; px++) {
        const idx = (row + px) * 4;
        frame.data[idx] = r;
        frame.data[idx + 1] = g;
        frame.data[idx + 2] = b;
        frame.data[idx + 3] = 255;
      }
    }
  }

  const zBuffer = new Float32Array(w * h);
  zBuffer.fill(Infinity);
  const partBuffer = new Uint16Array(w * h);

  const scale = clamp(sceneState.scale, 0.1, 8);
  const rotSpeed = Number.isFinite(sceneState.animRotationSpeedRadPerSec)
    ? (sceneState.animRotationSpeedRadPerSec as number)
    : 0;
  const rotY = sceneState.rotationY + rotSpeed * timeSeconds;
  const pitchX = 0.34;
  const camZ = 4.6;
  const focal = Math.min(w, h) * 1.15;
  const halfW = w * 0.5;
  const halfH = h * 0.52;

  const lightDir = norm3({ x: 0.55, y: 0.85, z: -0.65 });
  const rimDir = norm3({ x: -0.7, y: 0.3, z: 0.5 });
  const lightIntensity = clamp(sceneState.lightIntensity, 0.1, 10);
  const shaderMode = sceneState.shaderMode;

  const tris = buildProceduralSceneGeometry(sceneState.explodeAmount);

  for (const tri of tris) {
    const va = transformVertex(tri.a, scale, rotY, pitchX, camZ);
    const vb = transformVertex(tri.b, scale, rotY, pitchX, camZ);
    const vc = transformVertex(tri.c, scale, rotY, pitchX, camZ);

    if (va.z <= 0.2 || vb.z <= 0.2 || vc.z <= 0.2) continue;

    // Face normal in view space
    const ab = sub3(vb, va);
    const ac = sub3(vc, va);
    const normal = norm3(cross3(ab, ac));

    // Perspective projection (top-down screen coordinates: +Y model goes UP -> smaller py)
    const pax = halfW + (va.x / va.z) * focal;
    const pay = halfH - (va.y / va.z) * focal;
    const pbx = halfW + (vb.x / vb.z) * focal;
    const pby = halfH - (vb.y / vb.z) * focal;
    const pcx = halfW + (vc.x / vc.z) * focal;
    const pcy = halfH - (vc.y / vc.z) * focal;

    // Signed screen-space area (backface cull)
    const area = (pbx - pax) * (pcy - pay) - (pby - pay) * (pcx - pax);
    if (area >= -1e-4) continue; // CW in top-down screen space means facing camera

    // Compute deterministic lighting for this face
    const viewDir = norm3({
      x: -(va.x + vb.x + vc.x) / 3,
      y: -(va.y + vb.y + vc.y) / 3,
      z: -(va.z + vb.z + vc.z) / 3,
    });
    const nDotL = Math.max(0, dot3(normal, lightDir));
    const halfVec = norm3({
      x: lightDir.x + viewDir.x,
      y: lightDir.y + viewDir.y,
      z: lightDir.z + viewDir.z,
    });
    const nDotH = Math.max(0, dot3(normal, halfVec));
    const rim = Math.pow(1 - Math.max(0, dot3(normal, viewDir)), 2.5) * Math.max(0, dot3(normal, rimDir));

    let diffuse = 0.22 + nDotL * 0.78 * lightIntensity;
    let spec = 0;

    if (shaderMode === 'cel') {
      if (nDotL > 0.65) diffuse = 1.05 * lightIntensity;
      else if (nDotL > 0.25) diffuse = 0.68 * lightIntensity;
      else diffuse = 0.34 * lightIntensity;
      spec = nDotH > 0.92 ? 0.55 * lightIntensity : 0;
    } else if (shaderMode === 'specular') {
      diffuse = (0.18 + nDotL * 0.65) * lightIntensity;
      spec = Math.pow(nDotH, 48) * 1.15 * lightIntensity + rim * 0.35;
    } else {
      // PBR-inspired Blinn-Phong + metallic Fresnel rim
      const shininess = 8 + (1 - tri.roughness) * 44;
      spec = Math.pow(nDotH, shininess) * (0.25 + tri.metallic * 0.65) * lightIntensity + rim * 0.22;
    }

    const rCol = Math.round(clamp(tri.color[0] * diffuse + 255 * spec, 0, 255));
    const gCol = Math.round(clamp(tri.color[1] * diffuse + 255 * spec, 0, 255));
    const bCol = Math.round(clamp(tri.color[2] * diffuse + 255 * spec, 0, 255));

    const minX = Math.max(0, Math.floor(Math.min(pax, pbx, pcx)));
    const maxX = Math.min(w - 1, Math.ceil(Math.max(pax, pbx, pcx)));
    const minY = Math.max(0, Math.floor(Math.min(pay, pby, pcy)));
    const maxY = Math.min(h - 1, Math.ceil(Math.max(pay, pby, pcy)));
    const invArea = 1 / area;

    for (let py = minY; py <= maxY; py++) {
      const sy = py + 0.5;
      const row = py * w;
      for (let px = minX; px <= maxX; px++) {
        const sx = px + 0.5;
        const w0 = ((pbx - sx) * (pcy - sy) - (pby - sy) * (pcx - sx)) * invArea;
        const w1 = ((pcx - sx) * (pay - sy) - (pcy - sy) * (pax - sx)) * invArea;
        const w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;

        const invZ = w0 / va.z + w1 / vb.z + w2 / vc.z;
        const z = 1 / Math.max(1e-6, invZ);
        const pIdx = row + px;
        if (z < zBuffer[pIdx]) {
          zBuffer[pIdx] = z;
          partBuffer[pIdx] = tri.partId;
          const idx = pIdx * 4;
          frame.data[idx] = rCol;
          frame.data[idx + 1] = gCol;
          frame.data[idx + 2] = bCol;
          frame.data[idx + 3] = 255;
        }
      }
    }
  }

  // Deterministic depth/part-ID silhouette outline when outlineWidth > 0
  const outlinePx = Math.round(clamp(sceneState.outlineWidth, 0, 1) * Math.max(1, h / 240));
  if (outlinePx >= 1) {
    const outlineMask = new Uint8Array(w * h);
    for (let py = 1; py < h - 1; py++) {
      const row = py * w;
      for (let px = 1; px < w - 1; px++) {
        const idx = row + px;
        const pid = partBuffer[idx];
        if (pid === 0) continue;
        const isEdge =
          partBuffer[idx - 1] !== pid ||
          partBuffer[idx + 1] !== pid ||
          partBuffer[idx - w] !== pid ||
          partBuffer[idx + w] !== pid;
        if (isEdge) {
          outlineMask[idx] = 1;
        }
      }
    }
    for (let py = 0; py < h; py++) {
      const row = py * w;
      for (let px = 0; px < w; px++) {
        if (outlineMask[row + px]) {
          const idx = (row + px) * 4;
          frame.data[idx] = 12;
          frame.data[idx + 1] = 16;
          frame.data[idx + 2] = 26;
          frame.data[idx + 3] = 255;
        }
      }
    }
  }

  return frame;
}

import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { OBJExporter } from 'three/addons/exporters/OBJExporter.js';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';
import type { ShaderMode3D } from '../../core/types';

function createToonGradientTexture(): THREE.DataTexture {
  const colors = new Uint8Array([64, 158, 255]);
  const tex = new THREE.DataTexture(colors, 3, 1, THREE.RedFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.needsUpdate = true;
  return tex;
}

const sharedToonGradient = createToonGradientTexture();

export interface BasePartMeta {
  basePos: [number, number, number];
  explodeDir: [number, number, number];
  baseColor: number;
  roughness: number;
  metalness: number;
}

export function buildProceduralVehicleGroup(): THREE.Group {
  const root = new THREE.Group();
  root.name = 'Prototype_GT_Vehicle';

  const registerPart = (
    mesh: THREE.Mesh,
    name: string,
    meta: BasePartMeta
  ) => {
    mesh.name = name;
    mesh.position.set(...meta.basePos);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.partMeta = meta;
    root.add(mesh);
  };

  // 1. Primary Sculpted Chassis Body (ExtrudeGeometry with bevel)
  const bodyShape = new THREE.Shape();
  bodyShape.moveTo(-1.85, 0.25);
  bodyShape.lineTo(1.75, 0.25);
  bodyShape.lineTo(1.9, 0.52);
  bodyShape.lineTo(1.15, 0.72);
  bodyShape.lineTo(0.45, 1.05);
  bodyShape.lineTo(-0.75, 1.05);
  bodyShape.lineTo(-1.45, 0.76);
  bodyShape.lineTo(-1.88, 0.62);
  bodyShape.closePath();

  const bodyGeo = new THREE.ExtrudeGeometry(bodyShape, {
    depth: 1.32,
    bevelEnabled: true,
    bevelThickness: 0.08,
    bevelSize: 0.06,
    bevelSegments: 3,
  });
  bodyGeo.translate(0, 0, -0.66);
  registerPart(
    new THREE.Mesh(
      bodyGeo,
      new THREE.MeshStandardMaterial({ color: 0x1d4ed8, roughness: 0.28, metalness: 0.65 })
    ),
    'Chassis_Body',
    {
      basePos: [0, 0, 0],
      explodeDir: [0, 0.15, 0],
      baseColor: 0x1d4ed8,
      roughness: 0.28,
      metalness: 0.65,
    }
  );

  // 2. Cockpit Glass Canopy
  const canopyGeo = new THREE.BoxGeometry(1.18, 0.34, 1.12);
  registerPart(
    new THREE.Mesh(
      canopyGeo,
      new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.1, metalness: 0.9 })
    ),
    'Cockpit_Canopy',
    {
      basePos: [-0.15, 0.92, 0],
      explodeDir: [0, 0.85, 0],
      baseColor: 0x0f172a,
      roughness: 0.1,
      metalness: 0.9,
    }
  );

  // 3. Front Aero Splitter
  const splitterGeo = new THREE.BoxGeometry(0.45, 0.07, 1.48);
  registerPart(
    new THREE.Mesh(
      splitterGeo,
      new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.72, metalness: 0.15 })
    ),
    'Front_Splitter',
    {
      basePos: [1.82, 0.24, 0],
      explodeDir: [0.65, -0.05, 0],
      baseColor: 0x1e293b,
      roughness: 0.72,
      metalness: 0.15,
    }
  );

  // 4. Rear Spoiler Wing + Struts
  const wingGeo = new THREE.BoxGeometry(0.32, 0.06, 1.5);
  registerPart(
    new THREE.Mesh(
      wingGeo,
      new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.55, metalness: 0.3 })
    ),
    'Rear_Wing',
    {
      basePos: [-1.72, 1.05, 0],
      explodeDir: [-0.55, 0.65, 0],
      baseColor: 0x0f172a,
      roughness: 0.55,
      metalness: 0.3,
    }
  );

  // 5-8. Four Wheels (Tire + Metallic Rim)
  const wheelCoords: Array<[string, [number, number, number], [number, number, number]]> = [
    ['Wheel_FL', [1.15, 0.34, 0.76], [0, 0, 0.65]],
    ['Wheel_FR', [1.15, 0.34, -0.76], [0, 0, -0.65]],
    ['Wheel_RL', [-1.15, 0.34, 0.76], [0, 0, 0.65]],
    ['Wheel_RR', [-1.15, 0.34, -0.76], [0, 0, -0.65]],
  ];

  for (const [wName, pos, exp] of wheelCoords) {
    const tireGeo = new THREE.CylinderGeometry(0.34, 0.34, 0.24, 24);
    tireGeo.rotateX(Math.PI / 2);
    registerPart(
      new THREE.Mesh(
        tireGeo,
        new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.85, metalness: 0.05 })
      ),
      `${wName}_Tire`,
      {
        basePos: pos,
        explodeDir: exp,
        baseColor: 0x111827,
        roughness: 0.85,
        metalness: 0.05,
      }
    );

    const rimGeo = new THREE.CylinderGeometry(0.2, 0.2, 0.25, 16);
    rimGeo.rotateX(Math.PI / 2);
    registerPart(
      new THREE.Mesh(
        rimGeo,
        new THREE.MeshStandardMaterial({ color: 0xcbd5e1, roughness: 0.2, metalness: 0.92 })
      ),
      `${wName}_Rim`,
      {
        basePos: pos,
        explodeDir: [exp[0], exp[1], exp[2] * 1.45],
        baseColor: 0xcbd5e1,
        roughness: 0.2,
        metalness: 0.92,
      }
    );
  }

  // 9-10. Accent Headlights
  for (const [name, zPos] of [
    ['Headlight_L', 0.48],
    ['Headlight_R', -0.48],
  ] as const) {
    const lightGeo = new THREE.BoxGeometry(0.1, 0.09, 0.28);
    registerPart(
      new THREE.Mesh(
        lightGeo,
        new THREE.MeshStandardMaterial({
          color: 0xfef08a,
          emissive: 0xfacc15,
          emissiveIntensity: 0.7,
          roughness: 0.15,
          metalness: 0.1,
        })
      ),
      name,
      {
        basePos: [1.84, 0.47, zPos],
        explodeDir: [0.7, 0.1, zPos > 0 ? 0.2 : -0.2],
        baseColor: 0xfef08a,
        roughness: 0.15,
        metalness: 0.1,
      }
    );
  }

  return root;
}

/**
 * Generates a bounded-memory 3D relief mesh from any 2D PNG/JPG asset.
 * Uses <= 80x80 grid so RAM remains minimal on 4GB hardware.
 */
export async function buildImageReliefGroup(
  imageUrl: string,
  depthScale = 0.4,
  removeDarkBg = true
): Promise<{ group: THREE.Group; vertexCount: number; triangleCount: number }> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.crossOrigin = 'anonymous';
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('No se pudo cargar la imagen para reconstrucción 3D.'));
    el.src = imageUrl;
  });

  const maxGrid = 76;
  const aspect = img.naturalWidth / Math.max(1, img.naturalHeight);
  const cols = aspect >= 1 ? maxGrid : Math.max(16, Math.round(maxGrid * aspect));
  const rows = aspect >= 1 ? Math.max(16, Math.round(maxGrid / aspect)) : maxGrid;

  const sampleCanvas = document.createElement('canvas');
  sampleCanvas.width = cols;
  sampleCanvas.height = rows;
  const ctx = sampleCanvas.getContext('2d')!;
  ctx.drawImage(img, 0, 0, cols, rows);
  const pixels = ctx.getImageData(0, 0, cols, rows).data;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const worldW = aspect >= 1 ? 2.6 : 2.6 * aspect;
  const worldH = aspect >= 1 ? 2.6 / aspect : 2.6;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const idx = (r * cols + c) * 4;
      const red = pixels[idx] / 255;
      const green = pixels[idx + 1] / 255;
      const blue = pixels[idx + 2] / 255;
      const alpha = pixels[idx + 3] / 255;

      const lum = 0.299 * red + 0.587 * green + 0.114 * blue;
      const mask = alpha < 0.15 ? 0 : removeDarkBg && lum < 0.08 ? 0 : 1;
      const z = mask * lum * depthScale;

      const x = (c / (cols - 1) - 0.5) * worldW;
      const y = (1 - r / (rows - 1)) * worldH;
      positions.push(x, y, z);
      uvs.push(c / (cols - 1), 1 - r / (rows - 1));
    }
  }

  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const d = (r + 1) * cols + c;
      const e = d + 1;
      indices.push(a, d, b);
      indices.push(b, d, e);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();

  const texture = new THREE.Texture(img);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;

  const material = new THREE.MeshStandardMaterial({
    map: texture,
    roughness: 0.45,
    metalness: 0.15,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'Image_Relief_Mesh';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.partMeta = {
    basePos: [0, 0, 0],
    explodeDir: [0, 0, 0],
    baseColor: 0xffffff,
    roughness: 0.45,
    metalness: 0.15,
  } satisfies BasePartMeta;

  const group = new THREE.Group();
  group.name = 'ImageTo3D_Relief';
  group.add(mesh);

  return {
    group,
    vertexCount: positions.length / 3,
    triangleCount: indices.length / 3,
  };
}

export function applyShaderAndExplodeToGroup(
  group: THREE.Group,
  shaderMode: ShaderMode3D,
  explodeAmount: number,
  outlineWidth: number
): void {
  group.traverse((child) => {
    if (child.userData.isToonOutline) {
      child.visible = shaderMode === 'cel' && outlineWidth > 0.002;
      child.scale.setScalar(1 + outlineWidth);
      return;
    }

    if (!(child instanceof THREE.Mesh)) return;
    const meta = child.userData.partMeta as BasePartMeta | undefined;

    if (meta) {
      child.position.set(
        meta.basePos[0] + meta.explodeDir[0] * explodeAmount,
        meta.basePos[1] + meta.explodeDir[1] * explodeAmount,
        meta.basePos[2] + meta.explodeDir[2] * explodeAmount
      );
    }

    const prevMat = child.material as THREE.MeshStandardMaterial & {
      map?: THREE.Texture | null;
      emissive?: THREE.Color;
      emissiveIntensity?: number;
    };
    const existingMap = prevMat?.map ?? null;
    const baseHex = meta?.baseColor ?? (prevMat?.color ? prevMat.color.getHex() : 0x94a3b8);

    if (child.userData.appliedShaderMode === shaderMode) return;

    if (prevMat && typeof prevMat.dispose === 'function') {
      prevMat.dispose();
    }

    if (shaderMode === 'cel') {
      child.material = new THREE.MeshToonMaterial({
        color: baseHex,
        map: existingMap,
        gradientMap: sharedToonGradient,
      });

      if (!child.children.some((c) => c.userData.isToonOutline)) {
        const outlineMat = new THREE.MeshBasicMaterial({
          color: 0x05070a,
          side: THREE.BackSide,
        });
        const outlineMesh = new THREE.Mesh(child.geometry, outlineMat);
        outlineMesh.userData.isToonOutline = true;
        outlineMesh.scale.setScalar(1 + outlineWidth);
        child.add(outlineMesh);
      }
    } else if (shaderMode === 'specular') {
      child.material = new THREE.MeshPhysicalMaterial({
        color: baseHex,
        map: existingMap,
        roughness: 0.12,
        metalness: 0.9,
        clearcoat: 1.0,
        clearcoatRoughness: 0.08,
      });
    } else {
      child.material = new THREE.MeshStandardMaterial({
        color: baseHex,
        map: existingMap,
        roughness: meta?.roughness ?? 0.45,
        metalness: meta?.metalness ?? 0.35,
      });
    }

    child.userData.appliedShaderMode = shaderMode;
  });
}

export function disposeThreeGroup(group: THREE.Group): void {
  group.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.geometry.dispose();
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!m) continue;
        const std = m as THREE.MeshStandardMaterial;
        if (std.map) std.map.dispose();
        m.dispose();
      }
    }
  });
}

export async function exportThreeGroupFile(
  group: THREE.Group,
  format: 'glb' | 'gltf' | 'obj' | 'stl',
  baseFilename = 'narrative_model'
): Promise<{ filename: string; sizeBytes: number }> {
  const cleanGroup = group.clone(true);
  // Strip temporary toon outline shells before exporting geometry
  const toRemove: THREE.Object3D[] = [];
  cleanGroup.traverse((o) => {
    if (o.userData.isToonOutline) toRemove.push(o);
  });
  for (const r of toRemove) {
    r.parent?.remove(r);
  }

  let blob: Blob;
  const filename = `${baseFilename}.${format}`;

  if (format === 'glb' || format === 'gltf') {
    const exporter = new GLTFExporter();
    const result = await exporter.parseAsync(cleanGroup, { binary: format === 'glb' });
    if (result instanceof ArrayBuffer) {
      blob = new Blob([result], { type: 'model/gltf-binary' });
    } else {
      blob = new Blob([JSON.stringify(result, null, 2)], { type: 'model/gltf+json' });
    }
  } else if (format === 'obj') {
    const exporter = new OBJExporter();
    const objText = exporter.parse(cleanGroup);
    blob = new Blob([objText], { type: 'text/plain;charset=utf-8' });
  } else {
    const exporter = new STLExporter();
    const stlText = exporter.parse(cleanGroup);
    blob = new Blob([stlText as string], { type: 'model/stl' });
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);

  return { filename, sizeBytes: blob.size };
}

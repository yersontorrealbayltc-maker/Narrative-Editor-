export interface CubeLut3D {
  title: string;
  size: number;
  domainMin: [number, number, number];
  domainMax: [number, number, number];
  data: Float32Array;
}

export interface BuiltinLutPresetInfo {
  id: 'teal_orange' | 'kodak_warm' | 'bleach_bypass' | 'matte_film';
  name: string;
  description: string;
}

export const BUILTIN_LUT_PRESETS: BuiltinLutPresetInfo[] = [
  {
    id: 'teal_orange',
    name: 'Teal & Orange Cine',
    description: 'Sombras azuladas cinematográficas y tonos cálidos en medios/altas luces.',
  },
  {
    id: 'kodak_warm',
    name: 'Kodak Warm 2383',
    description: 'Curva fílmica cálida con contraste clásico y saturación balanceada.',
  },
  {
    id: 'bleach_bypass',
    name: 'Bleach Bypass',
    description: 'Alto contraste plateado y saturación contenida para escenas dramáticas.',
  },
  {
    id: 'matte_film',
    name: 'Matte Pastel Film',
    description: 'Negros suavizados y pastel limpio para documentales y motion design.',
  },
];

const BUILTIN_LUT_IDS = new Set<string>(BUILTIN_LUT_PRESETS.map((p) => p.id));

export function isBuiltinLutPresetId(id: string | undefined): id is BuiltinLutPresetInfo['id'] {
  return typeof id === 'string' && BUILTIN_LUT_IDS.has(id);
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(1e-5, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Generates deterministic 17x17x17 Adobe .cube 3D LUT tables matching standard RGB->(B,G,R) loop ordering.
 */
function transformPresetRgb(
  presetId: BuiltinLutPresetInfo['id'],
  r: number,
  g: number,
  b: number
): [number, number, number] {
  const luma = 0.299 * r + 0.587 * g + 0.114 * b;

  switch (presetId) {
    case 'teal_orange': {
      const shadowWeight = 1 - smoothstep(0.12, 0.58, luma);
      const hiWeight = smoothstep(0.32, 0.85, luma);
      // Contrast S-curve
      const rc = smoothstep(0, 1, clamp01(r * 1.04 - 0.02));
      const gc = smoothstep(0, 1, clamp01(g * 1.02 - 0.01));
      const bc = smoothstep(0, 1, clamp01(b * 1.02 - 0.01));
      const nr = rc * 0.94 + hiWeight * 0.09 - shadowWeight * 0.06;
      const ng = gc * 0.98 + hiWeight * 0.02 + shadowWeight * 0.02;
      const nb = bc * 0.92 + shadowWeight * 0.11 - hiWeight * 0.08;
      return [clamp01(nr), clamp01(ng), clamp01(nb)];
    }
    case 'kodak_warm': {
      const curve = (v: number) => clamp01(Math.pow(v, 0.96) * 0.94 + 0.03 * smoothstep(0.1, 0.9, v));
      const cr = curve(r);
      const cg = curve(g);
      const cb = curve(b);
      const nr = cr * 1.04 + 0.02 * (1 - luma);
      const ng = cg * 1.0 + 0.005;
      const nb = cb * 0.91 + 0.015 * (1 - smoothstep(0.3, 0.9, luma));
      return [clamp01(nr), clamp01(ng), clamp01(nb)];
    }
    case 'bleach_bypass': {
      const desat = 0.52;
      const mr = r + (luma - r) * desat;
      const mg = g + (luma - g) * desat;
      const mb = b + (luma - b) * desat;
      const sc = (v: number) => {
        const s = v < 0.5 ? 2 * v * v : 1 - 2 * (1 - v) * (1 - v);
        return clamp01(v * 0.35 + s * 0.65);
      };
      return [sc(mr) * 0.98, sc(mg) * 0.99, sc(mb) * 1.01].map(clamp01) as [number, number, number];
    }
    case 'matte_film': {
      const liftFloor = 0.045;
      const compress = (v: number) => clamp01(liftFloor + v * (1 - liftFloor * 1.4));
      const cr = compress(r);
      const cg = compress(g);
      const cb = compress(b);
      return [
        clamp01(cr + (luma - cr) * 0.12 + 0.01),
        clamp01(cg + (luma - cg) * 0.1),
        clamp01(cb + (luma - cb) * 0.14 + 0.015),
      ];
    }
  }
}

const parsedPresetCache = new Map<string, CubeLut3D>();
const textPresetCache = new Map<string, string>();

export function getBuiltinCubeLut(presetId: string): CubeLut3D | null {
  if (!isBuiltinLutPresetId(presetId)) return null;
  const cached = parsedPresetCache.get(presetId);
  if (cached) return cached;

  const size = 17;
  const data = new Float32Array(size * size * size * 3);
  const meta = BUILTIN_LUT_PRESETS.find((p) => p.id === presetId)!;
  let ptr = 0;
  for (let b = 0; b < size; b++) {
    const bn = b / (size - 1);
    for (let g = 0; g < size; g++) {
      const gn = g / (size - 1);
      for (let r = 0; r < size; r++) {
        const rn = r / (size - 1);
        const [or, og, ob] = transformPresetRgb(presetId, rn, gn, bn);
        data[ptr++] = or;
        data[ptr++] = og;
        data[ptr++] = ob;
      }
    }
  }

  const lut: CubeLut3D = {
    title: meta.name,
    size,
    domainMin: [0, 0, 0],
    domainMax: [1, 1, 1],
    data,
  };
  parsedPresetCache.set(presetId, lut);
  return lut;
}

export function serializeCubeLut(lut: CubeLut3D): string {
  const lines: string[] = [
    `TITLE "${lut.title.replace(/"/g, "'")}"`,
    `LUT_3D_SIZE ${lut.size}`,
    `DOMAIN_MIN ${lut.domainMin[0].toFixed(4)} ${lut.domainMin[1].toFixed(4)} ${lut.domainMin[2].toFixed(4)}`,
    `DOMAIN_MAX ${lut.domainMax[0].toFixed(4)} ${lut.domainMax[1].toFixed(4)} ${lut.domainMax[2].toFixed(4)}`,
  ];
  for (let i = 0; i < lut.data.length; i += 3) {
    lines.push(
      `${lut.data[i].toFixed(5)} ${lut.data[i + 1].toFixed(5)} ${lut.data[i + 2].toFixed(5)}`
    );
  }
  return `${lines.join('\n')}\n`;
}

export function getBuiltinCubeLutText(presetId: string): string | null {
  if (!isBuiltinLutPresetId(presetId)) return null;
  const cached = textPresetCache.get(presetId);
  if (cached) return cached;
  const lut = getBuiltinCubeLut(presetId);
  if (!lut) return null;
  const text = serializeCubeLut(lut);
  textPresetCache.set(presetId, text);
  return text;
}

/**
 * Parses an Adobe .cube 3D LUT file strictly, validating LUT_3D_SIZE and RGB table length.
 */
export function parseCubeLut(rawText: string): CubeLut3D {
  if (typeof rawText !== 'string' || rawText.trim().length === 0) {
    throw new Error('El archivo .cube está vacío.');
  }

  let title = 'LUT 3D';
  let size = 0;
  let domainMin: [number, number, number] = [0, 0, 0];
  let domainMax: [number, number, number] = [1, 1, 1];
  const values: number[] = [];

  const lines = rawText.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    if (line.startsWith('TITLE')) {
      const m = /^TITLE\s+"?([^"]*)"?$/i.exec(line);
      if (m && m[1].trim()) title = m[1].trim().slice(0, 120);
      continue;
    }
    if (line.startsWith('LUT_1D_SIZE')) {
      throw new Error('Solo se admiten archivos LUT 3D (.cube con LUT_3D_SIZE).');
    }
    if (line.startsWith('LUT_3D_SIZE')) {
      const parts = line.split(/\s+/);
      const parsedSize = Number(parts[1]);
      if (!Number.isInteger(parsedSize) || parsedSize < 2 || parsedSize > 65) {
        throw new Error(`Tamaño LUT_3D_SIZE inválido (${parts[1] ?? ''}). Se admite entre 2 y 65.`);
      }
      size = parsedSize;
      continue;
    }
    if (line.startsWith('DOMAIN_MIN')) {
      const parts = line.split(/\s+/).slice(1).map(Number);
      if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
        domainMin = [parts[0], parts[1], parts[2]];
      }
      continue;
    }
    if (line.startsWith('DOMAIN_MAX')) {
      const parts = line.split(/\s+/).slice(1).map(Number);
      if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
        domainMax = [parts[0], parts[1], parts[2]];
      }
      continue;
    }
    if (/^[A-Z_]+/.test(line)) {
      // Ignore other optional metadata directives like LUT_3D_INPUT_RANGE
      continue;
    }

    const parts = line.split(/\s+/);
    if (parts.length < 3) {
      throw new Error(`Línea de datos inválida en .cube: "${line}"`);
    }
    const r = Number(parts[0]);
    const g = Number(parts[1]);
    const b = Number(parts[2]);
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
      throw new Error(`Valores RGB inválidos en .cube: "${line}"`);
    }
    values.push(r, g, b);
  }

  if (size === 0) {
    throw new Error('Falta la cabecera LUT_3D_SIZE en el archivo .cube.');
  }
  const expectedFloats = size * size * size * 3;
  if (values.length !== expectedFloats) {
    throw new Error(
      `El archivo .cube declara LUT_3D_SIZE ${size} (${size * size * size} entradas) pero contiene ${Math.floor(values.length / 3)}.`
    );
  }

  return {
    title,
    size,
    domainMin,
    domainMax,
    data: Float32Array.from(values),
  };
}

/**
 * Samples a 3D LUT using exact trilinear interpolation matching FFmpeg's lut3d=interp=trilinear.
 */
export function sampleCubeLutTrilinear(
  lut: CubeLut3D,
  rIn: number,
  gIn: number,
  bIn: number
): [number, number, number] {
  const n = lut.size;
  const maxIdx = n - 1;
  const rn = clamp01((rIn - lut.domainMin[0]) / Math.max(1e-5, lut.domainMax[0] - lut.domainMin[0]));
  const gn = clamp01((gIn - lut.domainMin[1]) / Math.max(1e-5, lut.domainMax[1] - lut.domainMin[1]));
  const bn = clamp01((bIn - lut.domainMin[2]) / Math.max(1e-5, lut.domainMax[2] - lut.domainMin[2]));

  const rx = rn * maxIdx;
  const gx = gn * maxIdx;
  const bx = bn * maxIdx;

  const r0 = Math.min(maxIdx - 1, Math.floor(rx));
  const g0 = Math.min(maxIdx - 1, Math.floor(gx));
  const b0 = Math.min(maxIdx - 1, Math.floor(bx));
  const r1 = r0 + 1;
  const g1 = g0 + 1;
  const b1 = b0 + 1;

  const dr = rx - r0;
  const dg = gx - g0;
  const db = bx - b0;

  const idx = (ri: number, gi: number, bi: number) => ((bi * n + gi) * n + ri) * 3;
  const d = lut.data;

  const i000 = idx(r0, g0, b0);
  const i100 = idx(r1, g0, b0);
  const i010 = idx(r0, g1, b0);
  const i110 = idx(r1, g1, b0);
  const i001 = idx(r0, g0, b1);
  const i101 = idx(r1, g0, b1);
  const i011 = idx(r0, g1, b1);
  const i111 = idx(r1, g1, b1);

  const out: [number, number, number] = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const c00 = d[i000 + c] + (d[i100 + c] - d[i000 + c]) * dr;
    const c10 = d[i010 + c] + (d[i110 + c] - d[i010 + c]) * dr;
    const c01 = d[i001 + c] + (d[i101 + c] - d[i001 + c]) * dr;
    const c11 = d[i011 + c] + (d[i111 + c] - d[i011 + c]) * dr;
    const c0 = c00 + (c10 - c00) * dg;
    const c1 = c01 + (c11 - c01) * dg;
    out[c] = clamp01(c0 + (c1 - c0) * db);
  }
  return out;
}

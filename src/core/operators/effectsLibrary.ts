import type { CompositorNodeKind, WorkMode } from '../types';
import { getOperator, isOperatorFullySupported } from './registry';
import type { OperatorDefinition } from './types';

export type VideoEffectCategoryId =
  | 'all'
  | 'blur_sharpen'
  | 'color_tone'
  | 'stylize_optics'
  | 'geometry_distort'
  | 'composite_mask';

export type VideoEffectTier = 'basic' | 'advanced';

export interface VideoEffectCategorySpec {
  id: VideoEffectCategoryId;
  label: string;
  shortLabel: string;
  description: string;
}

export const VIDEO_EFFECT_CATEGORIES: readonly VideoEffectCategorySpec[] = [
  {
    id: 'all',
    label: 'Todos los efectos',
    shortLabel: 'Todos',
    description: 'Catálogo completo de efectos de vídeo con paridad Preview ↔ FFmpeg.',
  },
  {
    id: 'blur_sharpen',
    label: 'Desenfoque y Enfoque',
    shortLabel: 'Desenfoque',
    description: 'Desenfoque gaussiano, desenfoque direccional y enfoque de detalle.',
  },
  {
    id: 'color_tone',
    label: 'Color y Tono',
    shortLabel: 'Color',
    description: 'Corrección de color, virado sepia, negativo, posterización y alto contraste.',
  },
  {
    id: 'stylize_optics',
    label: 'Óptica y Estilización',
    shortLabel: 'Óptica / VFX',
    description: 'Aberración cromática, grano fílmico, glow HDR, viñeta, pixelado y semitonos.',
  },
  {
    id: 'geometry_distort',
    label: 'Geometría y Simetría',
    shortLabel: 'Geometría',
    description: 'Transformaciones 2D, volteo y simetría espejo.',
  },
  {
    id: 'composite_mask',
    label: 'Máscaras y Recorte',
    shortLabel: 'Máscara',
    description: 'Recortes geométricos suaves aplicables en cadena o en grafo nodal.',
  },
];

export interface VideoEffectLibraryItem {
  operatorId: CompositorNodeKind;
  category: Exclude<VideoEffectCategoryId, 'all'>;
  tier: VideoEffectTier;
  tags: string[];
}

export const VIDEO_EFFECT_LIBRARY_ITEMS: readonly VideoEffectLibraryItem[] = [
  // Blur & Sharpen
  {
    operatorId: 'blur',
    category: 'blur_sharpen',
    tier: 'basic',
    tags: ['desenfoque', 'gaussiano', 'suave', 'fondo', 'blur'],
  },
  {
    operatorId: 'sharpen',
    category: 'blur_sharpen',
    tier: 'basic',
    tags: ['nitidez', 'enfoque', 'detalle', 'sharpen', 'unsharp'],
  },
  {
    operatorId: 'directional_blur',
    category: 'blur_sharpen',
    tier: 'advanced',
    tags: ['movimiento', 'motion', 'velocidad', 'direccional', 'horizontal', 'vertical'],
  },

  // Color & Tone
  {
    operatorId: 'color_grade',
    category: 'color_tone',
    tier: 'basic',
    tags: ['color', 'brillo', 'contraste', 'saturacion', 'temperatura', 'gamma', 'lift', 'gain'],
  },
  {
    operatorId: 'sepia',
    category: 'color_tone',
    tier: 'basic',
    tags: ['sepia', 'vintage', 'retro', 'calido', 'antiguo'],
  },
  {
    operatorId: 'invert',
    category: 'color_tone',
    tier: 'basic',
    tags: ['negativo', 'invertir', 'invert', 'rayos x'],
  },
  {
    operatorId: 'posterize',
    category: 'color_tone',
    tier: 'advanced',
    tags: ['posterizar', 'pop', 'comic', 'bandas', 'niveles'],
  },
  {
    operatorId: 'threshold',
    category: 'color_tone',
    tier: 'advanced',
    tags: ['umbral', 'blanco y negro', 'noir', 'alto contraste', 'silueta'],
  },

  // Stylize & Optics
  {
    operatorId: 'vignette',
    category: 'stylize_optics',
    tier: 'basic',
    tags: ['vineta', 'viñeta', 'cine', 'bordes', 'lente'],
  },
  {
    operatorId: 'glow',
    category: 'stylize_optics',
    tier: 'basic',
    tags: ['brillo', 'resplandor', 'bloom', 'glow', 'hdr', 'luces'],
  },
  {
    operatorId: 'film_grain',
    category: 'stylize_optics',
    tier: 'basic',
    tags: ['grano', 'pelicula', '35mm', 'ruido', 'cine', 'analogico'],
  },
  {
    operatorId: 'pixelate',
    category: 'stylize_optics',
    tier: 'basic',
    tags: ['pixelado', 'mosaico', 'censura', '8bit', 'retro'],
  },
  {
    operatorId: 'chromatic_aberration',
    category: 'stylize_optics',
    tier: 'advanced',
    tags: ['aberracion', 'cromatica', 'rgb', 'glitch', 'vhs', 'lente'],
  },
  {
    operatorId: 'halftone',
    category: 'stylize_optics',
    tier: 'advanced',
    tags: ['semitonos', 'puntos', 'comic', 'impresion', 'halftone'],
  },
  {
    operatorId: 'particles',
    category: 'stylize_optics',
    tier: 'advanced',
    tags: ['particulas', 'vfx', 'chispas', 'nieve', 'humo', 'confeti', 'particles'],
  },

  // Geometry & Distort
  {
    operatorId: 'mirror',
    category: 'geometry_distort',
    tier: 'basic',
    tags: ['espejo', 'volteo', 'flip', 'simetria', 'caleidoscopio'],
  },
  {
    operatorId: 'transform_2d',
    category: 'geometry_distort',
    tier: 'advanced',
    tags: ['transformar', 'escala', 'rotacion', 'posicion', 'opacidad'],
  },

  // Composite & Mask
  {
    operatorId: 'mask',
    category: 'composite_mask',
    tier: 'advanced',
    tags: ['mascara', 'recorte', 'elipse', 'rectangulo', 'alfa'],
  },
];

export interface ResolvedVideoEffectLibraryEntry extends VideoEffectLibraryItem {
  operator: OperatorDefinition;
}

export interface VideoEffectRecipeStep {
  operatorId: CompositorNodeKind;
  params: Record<string, number | string | boolean>;
}

export interface VideoEffectRecipe {
  id: string;
  name: string;
  description: string;
  category: Exclude<VideoEffectCategoryId, 'all'>;
  tier: VideoEffectTier;
  steps: VideoEffectRecipeStep[];
}

export const VIDEO_EFFECT_RECIPES: readonly VideoEffectRecipe[] = [
  {
    id: 'cine_retro_35mm',
    name: 'Cine Retro 35mm',
    description: 'Virado cálido suave con grano fílmico monocromático y viñeta óptica.',
    category: 'stylize_optics',
    tier: 'basic',
    steps: [
      { operatorId: 'sepia', params: { intensity: 0.45 } },
      { operatorId: 'film_grain', params: { amount: 0.28, monochrome: true } },
      { operatorId: 'vignette', params: { intensity: 0.45 } },
    ],
  },
  {
    id: 'glitch_rgb',
    name: 'Glitch RGB / VHS',
    description: 'Separación cromática horizontal con grano de color y trama ligera.',
    category: 'stylize_optics',
    tier: 'advanced',
    steps: [
      { operatorId: 'chromatic_aberration', params: { shiftPx: 8, angle: 'horizontal', mix: 1 } },
      { operatorId: 'film_grain', params: { amount: 0.26, monochrome: false } },
      { operatorId: 'halftone', params: { dotSize: 6, intensity: 0.2 } },
    ],
  },
  {
    id: 'censura_mosaico',
    name: 'Censura Mosaico',
    description: 'Pixelado de bloques grandes para ocultar matrículas, rostros o textos.',
    category: 'stylize_optics',
    tier: 'basic',
    steps: [{ operatorId: 'pixelate', params: { blockSize: 18, mix: 1 } }],
  },
  {
    id: 'accion_motion',
    name: 'Barrido de Acción',
    description: 'Desenfoque direccional horizontal para enfatizar velocidad.',
    category: 'blur_sharpen',
    tier: 'basic',
    steps: [{ operatorId: 'directional_blur', params: { radius: 10, angle: 'horizontal' } }],
  },
  {
    id: 'comic_pop',
    name: 'Cómic Pop-Art',
    description: 'Posterización de 4 niveles combinada con semitonos gráficos.',
    category: 'color_tone',
    tier: 'advanced',
    steps: [
      { operatorId: 'posterize', params: { levels: 4, mix: 1 } },
      { operatorId: 'halftone', params: { dotSize: 8, intensity: 0.35 } },
    ],
  },
  {
    id: 'noir_contraste',
    name: 'Noir Alto Contraste',
    description: 'Umbral monocromático dramático con viñeta cinematográfica.',
    category: 'color_tone',
    tier: 'advanced',
    steps: [
      { operatorId: 'threshold', params: { cutoff: 0.48, mix: 0.85 } },
      { operatorId: 'vignette', params: { intensity: 0.55 } },
    ],
  },
  {
    id: 'espejo_simetria',
    name: 'Espejo Simétrico',
    description: 'Refleja la mitad izquierda sobre la derecha con toque cromático sutil.',
    category: 'geometry_distort',
    tier: 'basic',
    steps: [{ operatorId: 'mirror', params: { mode: 'mirror_left' } }],
  },
  {
    id: 'sueno_luminoso',
    name: 'Brillo de Ensueño',
    description: 'Desenfoque muy suave con glow HDR y viñeta ligera.',
    category: 'stylize_optics',
    tier: 'basic',
    steps: [
      { operatorId: 'blur', params: { radius: 2.5 } },
      { operatorId: 'glow', params: { intensity: 0.48, radius: 12 } },
      { operatorId: 'vignette', params: { intensity: 0.28 } },
    ],
  },
];

export function listVideoEffectsLibrary(): ResolvedVideoEffectLibraryEntry[] {
  const results: ResolvedVideoEffectLibraryEntry[] = [];
  for (const item of VIDEO_EFFECT_LIBRARY_ITEMS) {
    const op = getOperator(item.operatorId);
    if (!op) continue;
    if (!op.capabilities.clipEffectSupported || !isOperatorFullySupported(op.id)) continue;
    results.push({ ...item, operator: op });
  }
  return results;
}

export function queryVideoEffectsLibrary(filter?: {
  category?: VideoEffectCategoryId;
  query?: string;
  tier?: VideoEffectTier | 'all';
  workMode?: WorkMode;
  includeAdvancedInSimple?: boolean;
}): ResolvedVideoEffectLibraryEntry[] {
  const all = listVideoEffectsLibrary();
  const category = filter?.category ?? 'all';
  const tier = filter?.tier ?? 'all';
  const q = (filter?.query ?? '').trim().toLowerCase();
  const hideAdvancedForSimple =
    filter?.workMode === 'simple' && !filter?.includeAdvancedInSimple && q.length === 0;

  return all.filter((entry) => {
    if (category !== 'all' && entry.category !== category) return false;
    if (tier !== 'all' && entry.tier !== tier) return false;
    if (hideAdvancedForSimple && entry.tier === 'advanced') return false;
    if (!q) return true;
    const haystack = [
      entry.operator.id,
      entry.operator.label,
      entry.operator.description,
      ...entry.tags,
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

export function getVideoEffectRecipe(recipeId: string): VideoEffectRecipe | undefined {
  return VIDEO_EFFECT_RECIPES.find((r) => r.id === recipeId);
}

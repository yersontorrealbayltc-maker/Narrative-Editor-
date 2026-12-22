import {
  compileCompositorGraph,
  inspectProjectExportCompatibility,
  type ProjectExportCompatibility,
} from '../compositor/nodeGraph';
import { DEFAULT_MAX_CACHE_MEMORY_MB } from '../compositor/surfaceCache';
import {
  NARRATIVE_FORMAT_VERSION,
  type NarrativeProject,
} from '../types';

export type ArchitectureTier = 'core' | 'engine' | 'service' | 'ui';

export type EngineImplementationStatus = 'implemented' | 'partial' | 'pending';

export type EngineModuleId =
  | 'project-system'
  | 'media-management'
  | 'timeline-engine'
  | 'time-engine'
  | 'command-system'
  | 'resource-manager'
  | 'plugin-api'
  | 'video-engine'
  | 'node-compositor'
  | 'image-processing'
  | 'transitions-engine'
  | 'masking-engine'
  | 'transform-engine'
  | 'effects-engine'
  | 'keyframe-engine'
  | 'color-management'
  | 'color-grading'
  | 'video-scopes'
  | 'particle-engine'
  | 'audio-engine'
  | 'audio-dsp'
  | 'scene-3d-engine'
  | 'motion-graphics'
  | 'render-engine'
  | 'ffmpeg-integration'
  | 'project-validator'
  | 'autosave-recovery';

export interface EngineModuleDescriptor {
  id: EngineModuleId;
  tier: ArchitectureTier;
  contractVersion: string;
  status: EngineImplementationStatus;
  sourcePaths: string[];
  responsibility: string;
}

export const SHARED_CONTRACT_VERSION = '1.0.0';

/**
 * Single authoritative map of Narrative Editor's 3-tier engine architecture.
 * Reflects actual implemented, partial, and pending modules in the codebase.
 */
export const ENGINE_ARCHITECTURE_REGISTRY: Record<EngineModuleId, EngineModuleDescriptor> = {
  'project-system': {
    id: 'project-system',
    tier: 'core',
    contractVersion: SHARED_CONTRACT_VERSION,
    status: 'implemented',
    sourcePaths: ['src/server/storage/projectStorage.ts', 'src/core/validation.ts'],
    responsibility: 'Creación, guardado atómico, migración y recuperación de proyectos .narrative.',
  },
  'media-management': {
    id: 'media-management',
    tier: 'core',
    contractVersion: SHARED_CONTRACT_VERSION,
    status: 'implemented',
    sourcePaths: ['src/server/media/ffmpegEngine.ts', 'src/server/storage/projectStorage.ts'],
    responsibility: 'Importación, sondeo FFprobe, miniaturas y proxies bajo demanda.',
  },
  'timeline-engine': {
    id: 'timeline-engine',
    tier: 'core',
    contractVersion: SHARED_CONTRACT_VERSION,
    status: 'implemented',
    sourcePaths: ['src/core/editing/commands.ts', 'src/core/editing/evaluation.ts'],
    responsibility: 'Pistas multipista, clips, divisiones, recortes y evaluación temporal.',
  },
  'time-engine': {
    id: 'time-engine',
    tier: 'core',
    contractVersion: SHARED_CONTRACT_VERSION,
    status: 'implemented',
    sourcePaths: ['src/core/editing/evaluation.ts'],
    responsibility: 'FPS, duración total, velocidades de reproducción y mapeo temporal.',
  },
  'command-system': {
    id: 'command-system',
    tier: 'core',
    contractVersion: SHARED_CONTRACT_VERSION,
    status: 'implemented',
    sourcePaths: ['src/core/editing/commands.ts'],
    responsibility: 'Operaciones inmutables y pila Undo/Redo (HistoryManager).',
  },
  'resource-manager': {
    id: 'resource-manager',
    tier: 'service',
    contractVersion: SHARED_CONTRACT_VERSION,
    status: 'implemented',
    sourcePaths: ['src/core/compositor/surfaceCache.ts', 'src/core/compositor/rasterEngine.ts'],
    responsibility: 'Caché LRU acotada por memoria en MB y liberación determinista de buffers.',
  },
  'plugin-api': {
    id: 'plugin-api',
    tier: 'service',
    contractVersion: SHARED_CONTRACT_VERSION,
    status: 'pending',
    sourcePaths: ['src/core/narrative/interfaces.ts'],
    responsibility: 'Contratos futuros para extensiones con aislamiento de permisos (fase B11).',
  },
  'video-engine': {
    id: 'video-engine',
    tier: 'engine',
    contractVersion: SHARED_CONTRACT_VERSION,
    status: 'implemented',
    sourcePaths: ['src/client/components/PreviewMonitor.tsx', 'src/server/media/ffmpegEngine.ts'],
    responsibility: 'Reproducción de vídeo y sincronización con el motor unificado.',
  },
  'node-compositor': {
    id: 'node-compositor',
    tier: 'engine',
    contractVersion: SHARED_CONTRACT_VERSION,
    status: 'implemented',
    sourcePaths: ['src/core/compositor/nodeGraph.ts', 'src/core/compositor/rasterEngine.ts'],
    responsibility: 'DAG tipado, versionado/migración de grafos, keyframes por nodo y caché selectiva.',
  },
  'image-processing': {
    id: 'image-processing',
    tier: 'engine',
    contractVersion: SHARED_CONTRACT_VERSION,
    status: 'implemented',
    sourcePaths: ['src/core/operators/pixelMath.ts', 'src/core/operators/registry.ts'],
    responsibility: 'Operadores raster CPU de referencia compartidos con Canvas y FFmpeg.',
  },
  'transitions-engine': {
    id: 'transitions-engine',
    tier: 'engine',
    contractVersion: SHARED_CONTRACT_VERSION,
    status: 'implemented',
    sourcePaths: ['src/core/editing/evaluation.ts', 'src/server/media/ffmpegEngine.ts'],
    responsibility: 'Transiciones reales de vídeo/audio y crossfades solapados.',
  },
  'masking-engine': {
    id: 'masking-engine',
    tier: 'engine',
    contractVersion: SHARED_CONTRACT_VERSION,
    status: 'partial',
    sourcePaths: ['src/core/operators/pixelMath.ts', 'src/core/operators/registry.ts'],
    responsibility: 'Máscaras geométricas con pluma (trazado Bézier y tracking pendientes en B1/B6).',
  },
  'transform-engine': {
    id: 'transform-engine',
    tier: 'engine',
    contractVersion: SHARED_CONTRACT_VERSION,
    status: 'implemented',
    sourcePaths: ['src/core/operators/pixelMath.ts', 'src/core/operators/registry.ts'],
    responsibility: 'Posición, escala, rotación, anclaje y opacidad 2D en clips y nodos.',
  },
  'effects-engine': {
    id: 'effects-engine',
    tier: 'engine',
    contractVersion: SHARED_CONTRACT_VERSION,
    status: 'implemented',
    sourcePaths: ['src/core/operators/registry.ts', 'src/core/editing/commands.ts'],
    responsibility: 'Registro unificado de operadores y efectos de clip (EffectInstance) expandibles a nodos.',
  },
  'keyframe-engine': {
    id: 'keyframe-engine',
    tier: 'engine',
    contractVersion: SHARED_CONTRACT_VERSION,
    status: 'implemented',
    sourcePaths: ['src/core/compositor/nodeGraph.ts', 'src/core/editing/evaluation.ts'],
    responsibility: 'Interpolación con curvas easing para clips y parámetros de nodos.',
  },
  'color-management': {
    id: 'color-management',
    tier: 'engine',
    contractVersion: SHARED_CONTRACT_VERSION,
    status: 'pending',
    sourcePaths: ['src/core/color/cubeLut.ts'],
    responsibility: 'Espacios de color Rec.709/sRGB/Rec.2020 y transferencias formales (fase B5).',
  },
  'color-grading': {
    id: 'color-grading',
    tier: 'engine',
    contractVersion: SHARED_CONTRACT_VERSION,
    status: 'partial',
    sourcePaths: ['src/core/operators/registry.ts', 'src/core/color/cubeLut.ts'],
    responsibility: 'Corrección primaria, Lift/Gamma/Gain y LUTs 3D .cube (curvas/qualifiers en B5).',
  },
  'video-scopes': {
    id: 'video-scopes',
    tier: 'engine',
    contractVersion: SHARED_CONTRACT_VERSION,
    status: 'implemented',
    sourcePaths: ['src/client/components/PreviewMonitor.tsx'],
    responsibility: 'Histograma, Forma de Onda, RGB Parade y Vectorscopio en tiempo real.',
  },
  'particle-engine': {
    id: 'particle-engine',
    tier: 'engine',
    contractVersion: SHARED_CONTRACT_VERSION,
    status: 'pending',
    sourcePaths: ['src/core/operators/registry.ts'],
    responsibility: 'Simulador de partículas exportable bloqueado hasta fase B7.',
  },
  'audio-engine': {
    id: 'audio-engine',
    tier: 'engine',
    contractVersion: SHARED_CONTRACT_VERSION,
    status: 'implemented',
    sourcePaths: [
      'src/core/operators/audioRegistry.ts',
      'src/core/operators/audioDsp.ts',
      'src/client/components/PreviewMonitor.tsx',
      'src/server/media/ffmpegEngine.ts',
    ],
    responsibility:
      'Motor de mezcla multipista unificado sobre AUDIO_OPERATOR_REGISTRY con protección anti-clipping en bus maestro.',
  },
  'audio-dsp': {
    id: 'audio-dsp',
    tier: 'engine',
    contractVersion: SHARED_CONTRACT_VERSION,
    status: 'partial',
    sourcePaths: [
      'src/core/operators/audioRegistry.ts',
      'src/core/operators/audioDsp.ts',
      'src/client/components/PreviewMonitor.tsx',
      'src/server/media/ffmpegEngine.ts',
    ],
    responsibility:
      'HPF, EQ peaking 3 bandas, compresor RMS, limitador, auto-ducking editable y bus maestro con paridad verificada; denoise usa aproximación en visor y restauración avanzada/LUFS quedan para B4.',
  },
  'scene-3d-engine': {
    id: 'scene-3d-engine',
    tier: 'engine',
    contractVersion: SHARED_CONTRACT_VERSION,
    status: 'partial',
    sourcePaths: ['src/client/components/Scene3DStudio.tsx'],
    responsibility: 'Estudio 3D Three.js con captura PNG; render cuadro a cuadro en exportación pendiente en B7.',
  },
  'motion-graphics': {
    id: 'motion-graphics',
    tier: 'engine',
    contractVersion: SHARED_CONTRACT_VERSION,
    status: 'partial',
    sourcePaths: ['src/core/editing/evaluation.ts', 'src/server/media/ffmpegEngine.ts'],
    responsibility: 'Tipografía cinética y sombra larga (shape layers y graph editor en B7).',
  },
  'render-engine': {
    id: 'render-engine',
    tier: 'engine',
    contractVersion: SHARED_CONTRACT_VERSION,
    status: 'implemented',
    sourcePaths: ['src/server/media/ffmpegEngine.ts'],
    responsibility: 'Compilación del proyecto completo a filtros FFmpeg con verificación post-exportación.',
  },
  'ffmpeg-integration': {
    id: 'ffmpeg-integration',
    tier: 'service',
    contractVersion: SHARED_CONTRACT_VERSION,
    status: 'implemented',
    sourcePaths: ['src/server/media/ffmpegEngine.ts'],
    responsibility: 'Ejecución segura out-of-process de FFmpeg/FFprobe >= 4.4.0 sin shell.',
  },
  'project-validator': {
    id: 'project-validator',
    tier: 'service',
    contractVersion: SHARED_CONTRACT_VERSION,
    status: 'implemented',
    sourcePaths: ['src/core/validation.ts'],
    responsibility: 'Validación estricta de esquema .narrative, migración y contención de rutas.',
  },
  'autosave-recovery': {
    id: 'autosave-recovery',
    tier: 'service',
    contractVersion: SHARED_CONTRACT_VERSION,
    status: 'implemented',
    sourcePaths: [
      'src/server/storage/projectStorage.ts',
      'src/server/storage/exportJobStore.ts',
    ],
    responsibility:
      'Escritura atómica, autoguardado, snapshots con rotación, recuperación ante corrupción y persistencia en disco de trabajos de exportación.',
  },
};

export interface EngineOrchestratorPlan {
  contractVersion: string;
  projectFormatVersion: string;
  activeEngines: EngineModuleId[];
  exportCompatibility: ProjectExportCompatibility;
  activeNodeCount: number;
  estimatedNodeCacheBytes: number;
  configuredCacheBudgetBytes: number;
  memoryWarning: string | null;
  canPreview: boolean;
  canExport: boolean;
  blockers: string[];
}

/**
 * Pure, React-independent Editor Orchestrator.
 * Inspects a NarrativeProject to determine active specialized engines,
 * validate cross-engine contracts/compatibility, and verify memory budget safety.
 */
export function orchestrateProjectExecution(project: NarrativeProject): EngineOrchestratorPlan {
  const activeSet = new Set<EngineModuleId>([
    'project-system',
    'project-validator',
    'timeline-engine',
    'time-engine',
    'command-system',
    'video-engine',
    'render-engine',
    'ffmpeg-integration',
  ]);

  if (project.media.length > 0) {
    activeSet.add('media-management');
  }

  let activeNodeCount = 0;

  if (project.nodeGraph?.enabled) {
    activeSet.add('node-compositor');
    activeSet.add('image-processing');
    activeSet.add('resource-manager');
    const compiled = compileCompositorGraph(project.nodeGraph);
    activeNodeCount += compiled.orderedActiveNodes.length;
    if (project.nodeGraph.nodes.some((n) => (n.keyframes?.length ?? 0) > 0)) {
      activeSet.add('keyframe-engine');
    }
  }

  for (const clip of project.clips) {
    if (clip.effects.some((e) => e.enabled)) {
      activeSet.add('effects-engine');
      activeSet.add('image-processing');
    }
    if (clip.keyframes.length > 0) {
      activeSet.add('keyframe-engine');
    }
    if (
      (clip.transitionIn && clip.transitionIn.type !== 'none') ||
      (clip.transitionOut && clip.transitionOut.type !== 'none')
    ) {
      activeSet.add('transitions-engine');
    }
    if (
      clip.colorCorrection &&
      (Math.abs(clip.colorCorrection.brightness) > 0.005 ||
        Math.abs(clip.colorCorrection.contrast - 1) > 0.005 ||
        Math.abs(clip.colorCorrection.saturation - 1) > 0.005 ||
        Math.abs(clip.colorCorrection.temperature) > 0.005 ||
        Math.abs(clip.colorCorrection.exposure) > 0.005 ||
        Boolean(clip.colorCorrection.lut3d))
    ) {
      activeSet.add('color-grading');
      activeSet.add('video-scopes');
    }
    if (clip.kind === 'adjustment') {
      activeSet.add('effects-engine');
      if (clip.adjustment?.mask?.enabled) activeSet.add('masking-engine');
      if (clip.adjustment?.nodeGraph?.enabled) {
        activeSet.add('node-compositor');
        activeSet.add('resource-manager');
        const subCompiled = compileCompositorGraph(clip.adjustment.nodeGraph);
        activeNodeCount += subCompiled.orderedActiveNodes.length;
        if (clip.adjustment.nodeGraph.nodes.some((n) => (n.keyframes?.length ?? 0) > 0)) {
          activeSet.add('keyframe-engine');
        }
      }
    }
    if (clip.kind === 'text') {
      activeSet.add('motion-graphics');
    }
    if (clip.kind === 'audio' || clip.kind === 'video') {
      activeSet.add('audio-engine');
      if (clip.audioProcessing) activeSet.add('audio-dsp');
    }
    if (
      Math.abs(clip.transform.x) > 0.001 ||
      Math.abs(clip.transform.y) > 0.001 ||
      Math.abs(clip.transform.scale - 1) > 0.001 ||
      Math.abs(clip.transform.rotationDeg) > 0.05 ||
      clip.transform.opacity < 0.999
    ) {
      activeSet.add('transform-engine');
    }
  }

  const exportCompatibility = inspectProjectExportCompatibility(project);
  const frameBytes = Math.max(2, project.settings.width) * Math.max(2, project.settings.height) * 4;
  const estimatedNodeCacheBytes = activeNodeCount * frameBytes;
  const configuredMb =
    project.nodeGraph?.cacheMemoryLimitMb ??
    project.settings.nodeCacheMemoryLimitMb ??
    DEFAULT_MAX_CACHE_MEMORY_MB;
  const configuredCacheBudgetBytes = Math.max(4, configuredMb) * 1024 * 1024;

  const memoryWarning =
    estimatedNodeCacheBytes > configuredCacheBudgetBytes
      ? `El grafo activo estima ${(estimatedNodeCacheBytes / (1024 * 1024)).toFixed(1)} MB por fotograma y supera el límite configurado de ${configuredMb} MB (se aplicará desalojo LRU automático).`
      : null;

  const blockers: string[] = [
    ...exportCompatibility.errors,
    ...exportCompatibility.pendingNodes.map(
      (p) => `${p.graphLabel}: nodo "${p.label}" (${p.kind}) bloqueado — ${p.reason ?? 'pendiente'}`
    ),
    ...exportCompatibility.unsupportedEffects.map(
      (u) => `Clip "${u.clipName}": efecto "${u.effectType}" bloqueado — ${u.reason}`
    ),
  ];

  return {
    contractVersion: SHARED_CONTRACT_VERSION,
    projectFormatVersion: project.formatVersion || NARRATIVE_FORMAT_VERSION,
    activeEngines: Array.from(activeSet),
    exportCompatibility,
    activeNodeCount,
    estimatedNodeCacheBytes,
    configuredCacheBudgetBytes,
    memoryWarning,
    canPreview: exportCompatibility.errors.length === 0,
    canExport: exportCompatibility.canExport,
    blockers,
  };
}

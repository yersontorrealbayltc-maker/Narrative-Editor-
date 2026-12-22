/**
 * Contrato formal del servicio Image-to-3D (Fase C).
 * En hardware limitado (4 GB RAM), la reconstrucción neuronal completa
 * (TripoSR / Hunyuan3D via ONNX Runtime o Python) debe ejecutarse en un
 * worker separado bajo demanda o mediante backend autorizado.
 * Localmente en navegador, se provee un generador de malla en relieve (Depth-Relief Mesh)
 * acotado a baja memoria para convertir PNG/JPG en geometría 3D exportable (.glb/.obj/.stl).
 */

export type ImageTo3DBackendMode = 'local_relief_cpu' | 'local_onnx_worker' | 'remote_explicit_consent';

export interface ImageTo3DRequest {
  imageMediaId: string;
  mode: ImageTo3DBackendMode;
  resolutionGrid: number; // e.g. 64..128 for 4GB RAM safety
  depthScale: number;
  removeDarkBackground: boolean;
}

export interface ImageTo3DResult {
  modeUsed: ImageTo3DBackendMode;
  vertexCount: number;
  triangleCount: number;
  notes: string;
}

export interface ImageTo3DService {
  readonly supportedModes: ImageTo3DBackendMode[];
  isOnnxWorkerAvailable(): Promise<boolean>;
}

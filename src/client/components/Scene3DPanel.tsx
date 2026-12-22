import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import {
  Box,
  Camera,
  Download,
  ImagePlus,
  Layers,
  Upload,
} from 'lucide-react';
import type { MediaAsset, Scene3DState, ShaderMode3D } from '../../core/types';
import { getProjectFileUrl } from '../api';
import {
  applyShaderAndExplodeToGroup,
  buildImageReliefGroup,
  buildProceduralVehicleGroup,
  disposeThreeGroup,
  exportThreeGroupFile,
} from '../three/sceneBuilder';

interface Scene3DPanelProps {
  projectId: string;
  sceneState: Scene3DState;
  imageAssets: MediaAsset[];
  onChangeSceneState: (patch: Partial<Scene3DState>) => void;
  onCaptureFrameToTimeline: (pngBlob: Blob, filename: string) => Promise<void>;
}

export const Scene3DPanel: React.FC<Scene3DPanelProps> = ({
  projectId,
  sceneState,
  imageAssets,
  onChangeSceneState,
  onCaptureFrameToTimeline,
}) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const modelInputRef = useRef<HTMLInputElement | null>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const activeGroupRef = useRef<THREE.Group | null>(null);
  const keyLightRef = useRef<THREE.DirectionalLight | null>(null);
  const requestRenderRef = useRef<() => void>(() => undefined);

  const [meshInfo, setMeshInfo] = useState<string>('Prototipo GT · 10 piezas');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);

  // Initialize isolated Three.js WebGL renderer & studio rig
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    let disposed = false;

    const isSoftwareGl = (() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      if (!gl) return true;
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
      const gpu = String(gl.getParameter(param));
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    })();

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setSize(container.clientWidth || 640, container.clientHeight || 380);

    container.innerHTML = '';
    container.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(sceneState.backgroundHex || '#0F131C');
    scene.fog = new THREE.FogExp2(sceneState.backgroundHex || '#0F131C', 0.045);
    sceneRef.current = scene;

    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    const camera = new THREE.PerspectiveCamera(
      45,
      (container.clientWidth || 640) / Math.max(1, container.clientHeight || 380),
      0.1,
      100
    );
    camera.position.set(3.6, 2.2, 4.4);
    cameraRef.current = camera;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.08;
    controls.target.set(0, 0.55, 0);
    controls.update();

    // 3-point studio lighting + ground grid
    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 0.75);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfffbeb, sceneState.lightIntensity);
    keyLight.position.set(5, 7, 4);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.bias = -0.0005;
    scene.add(keyLight);
    keyLightRef.current = keyLight;

    const rimLight = new THREE.DirectionalLight(0x60a5fa, 0.85);
    rimLight.position.set(-4, 3, -5);
    scene.add(rimLight);

    const grid = new THREE.GridHelper(12, 24, 0x334155, 0x1e293b);
    grid.position.y = -0.01;
    scene.add(grid);

    const initialModel = buildProceduralVehicleGroup();
    initialModel.rotation.y = sceneState.rotationY;
    initialModel.scale.setScalar(sceneState.scale);
    applyShaderAndExplodeToGroup(
      initialModel,
      sceneState.shaderMode,
      sceneState.explodeAmount,
      sceneState.outlineWidth
    );
    scene.add(initialModel);
    activeGroupRef.current = initialModel;

    let rafId = 0;
    let timerId = 0;
    let renderBusy = false;
    let renderDirty = false;

    const afterDraw = (cb: () => void) => {
      if (disposed) return;
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
      gl.flush();
      if (!sync) {
        timerId = window.setTimeout(cb, 80);
        return;
      }
      const poll = () => {
        if (disposed) {
          gl.deleteSync(sync);
          return;
        }
        const state = gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          timerId = window.setTimeout(poll, 5);
        } else {
          gl.deleteSync(sync);
          timerId = window.setTimeout(cb, 80);
        }
      };
      timerId = window.setTimeout(poll, 5);
    };

    const requestRender = () => {
      if (disposed) return;
      if (renderBusy) {
        renderDirty = true;
        return;
      }
      renderBusy = true;
      rafId = requestAnimationFrame(() => {
        if (disposed) return;
        renderDirty = false;
        controls.update();
        renderer.render(scene, camera);
        const done = () => {
          if (disposed) return;
          renderBusy = false;
          if (renderDirty) requestRender();
        };
        if (isSoftwareGl) afterDraw(done);
        else done();
      });
    };

    requestRenderRef.current = requestRender;
    controls.addEventListener('change', requestRender);

    const onResize = () => {
      if (disposed) return;
      const w = container.clientWidth || 640;
      const h = Math.max(1, container.clientHeight || 380);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      requestRender();
    };
    const resizeObs = new ResizeObserver(onResize);
    resizeObs.observe(container);

    const onContextLost = (e: Event) => {
      e.preventDefault();
      renderBusy = false;
      setStatusMsg('Contexto WebGL pausado por recursos del navegador.');
    };
    const onContextRestored = () => {
      setStatusMsg(null);
      requestRender();
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

    // Honest restoration of saved scene3d source on mount
    if (sceneState.activeModelSource === 'image_relief' && sceneState.sourceImageMediaId) {
      const savedAsset = imageAssets.find((img) => img.id === sceneState.sourceImageMediaId);
      if (savedAsset) {
        const url = getProjectFileUrl(projectId, savedAsset.relativePath);
        void buildImageReliefGroup(url, sceneState.reliefDepth, true)
          .then(({ group, vertexCount, triangleCount }) => {
            if (disposed || !sceneRef.current) {
              disposeThreeGroup(group);
              return;
            }
            if (activeGroupRef.current) {
              sceneRef.current.remove(activeGroupRef.current);
              disposeThreeGroup(activeGroupRef.current);
            }
            group.rotation.y = sceneState.rotationY;
            group.scale.setScalar(sceneState.scale);
            applyShaderAndExplodeToGroup(
              group,
              sceneState.shaderMode,
              sceneState.explodeAmount,
              sceneState.outlineWidth
            );
            sceneRef.current.add(group);
            activeGroupRef.current = group;
            setMeshInfo(
              `Relieve 2D→3D · ${vertexCount.toLocaleString()} vértices · ${triangleCount.toLocaleString()} triángulos`
            );
            requestRender();
          })
          .catch(() => {
            if (!disposed) {
              setStatusMsg('No se pudo restaurar el relieve guardado; mostrando escena base.');
            }
          });
      } else {
        setStatusMsg('La imagen de relieve guardada ya no existe en la biblioteca; mostrando escena base.');
      }
    } else if (sceneState.activeModelSource === 'uploaded') {
      setStatusMsg(
        `El modelo externo "${sceneState.modelName}" no se almacena en el proyecto aún; vuelve a importarlo si deseas editarlo.`
      );
    }

    requestRender();

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      clearTimeout(timerId);
      resizeObs.disconnect();
      controls.removeEventListener('change', requestRender);
      controls.dispose();
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
      if (activeGroupRef.current) {
        disposeThreeGroup(activeGroupRef.current);
      }
      renderer.dispose();
      rendererRef.current = null;
      sceneRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync shader mode, rotation, scale, explode, and lighting to live Three.js group
  useEffect(() => {
    const group = activeGroupRef.current;
    const scene = sceneRef.current;
    if (!group || !scene) return;

    group.rotation.y = sceneState.rotationY;
    group.scale.setScalar(sceneState.scale);
    applyShaderAndExplodeToGroup(
      group,
      sceneState.shaderMode,
      sceneState.explodeAmount,
      sceneState.outlineWidth
    );
    if (keyLightRef.current) {
      keyLightRef.current.intensity = sceneState.lightIntensity;
    }
    scene.background = new THREE.Color(sceneState.backgroundHex || '#0F131C');
    requestRenderRef.current();
  }, [sceneState]);

  const swapActiveGroup = (nextGroup: THREE.Group, label: string) => {
    const scene = sceneRef.current;
    if (!scene) return;
    if (activeGroupRef.current) {
      scene.remove(activeGroupRef.current);
      disposeThreeGroup(activeGroupRef.current);
    }
    // Center and normalize imported scale cleanly
    const box = new THREE.Box3().setFromObject(nextGroup);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 0.001);
    const normScale = 2.6 / maxDim;
    nextGroup.scale.setScalar(normScale);
    nextGroup.position.set(
      -center.x * normScale,
      -box.min.y * normScale,
      -center.z * normScale
    );

    const wrapper = new THREE.Group();
    wrapper.name = label;
    wrapper.add(nextGroup);
    scene.add(wrapper);
    activeGroupRef.current = wrapper;

    applyShaderAndExplodeToGroup(
      wrapper,
      sceneState.shaderMode,
      sceneState.explodeAmount,
      sceneState.outlineWidth
    );
    requestRenderRef.current();
  };

  const handleLoad3DFile = async (file: File) => {
    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    setStatusMsg(`Cargando modelo ${file.name}...`);
    try {
      const buffer = await file.arrayBuffer();
      if (ext === 'glb' || ext === 'gltf') {
        const loader = new GLTFLoader();
        const gltf = await loader.parseAsync(buffer, '');
        swapActiveGroup(gltf.scene, file.name);
      } else if (ext === 'obj') {
        const text = new TextDecoder().decode(buffer);
        const obj = new OBJLoader().parse(text);
        swapActiveGroup(obj, file.name);
      } else if (ext === 'stl') {
        const geo = new STLLoader().parse(buffer);
        geo.computeVertexNormals();
        const mesh = new THREE.Mesh(
          geo,
          new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.45, metalness: 0.4 })
        );
        const g = new THREE.Group();
        g.add(mesh);
        swapActiveGroup(g, file.name);
      } else {
        throw new Error('Formato 3D no soportado. Usa .glb, .gltf, .obj o .stl.');
      }
      onChangeSceneState({ activeModelSource: 'uploaded', modelName: file.name });
      setMeshInfo(`Modelo importado · ${file.name}`);
      setStatusMsg(null);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Error cargando archivo 3D');
    }
  };

  const handleGenerateImageRelief = async (asset: MediaAsset) => {
    setStatusMsg(`Construyendo malla 3D desde ${asset.name}...`);
    try {
      const url = getProjectFileUrl(projectId, asset.relativePath);
      const { group, vertexCount, triangleCount } = await buildImageReliefGroup(
        url,
        sceneState.reliefDepth,
        true
      );
      if (sceneRef.current) {
        if (activeGroupRef.current) {
          sceneRef.current.remove(activeGroupRef.current);
          disposeThreeGroup(activeGroupRef.current);
        }
        sceneRef.current.add(group);
        activeGroupRef.current = group;
      }
      onChangeSceneState({
        activeModelSource: 'image_relief',
        modelName: `Relieve 3D: ${asset.name}`,
        sourceImageMediaId: asset.id,
      });
      setMeshInfo(
        `Relieve 2D→3D · ${vertexCount.toLocaleString()} vértices · ${triangleCount.toLocaleString()} triángulos`
      );
      setStatusMsg(null);
      requestRenderRef.current();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Error generando malla 3D');
    }
  };

  const handleResetProcedural = () => {
    if (!sceneRef.current) return;
    if (activeGroupRef.current) {
      sceneRef.current.remove(activeGroupRef.current);
      disposeThreeGroup(activeGroupRef.current);
    }
    const vehicle = buildProceduralVehicleGroup();
    sceneRef.current.add(vehicle);
    activeGroupRef.current = vehicle;
    onChangeSceneState({
      activeModelSource: 'procedural_vehicle',
      modelName: 'Prototipo Vehículo GT',
    });
    setMeshInfo('Prototipo GT · 10 piezas');
    requestRenderRef.current();
  };

  const handleExport3D = async (format: 'glb' | 'gltf' | 'obj' | 'stl') => {
    if (!activeGroupRef.current) return;
    const base = sceneState.modelName.toLowerCase().replace(/[^a-z0-9_-]+/g, '_') || 'model';
    const res = await exportThreeGroupFile(activeGroupRef.current, format, base);
    setStatusMsg(`Exportado ${res.filename} (${Math.round(res.sizeBytes / 1024)} KB)`);
  };

  const handleCaptureToTimeline = async () => {
    const renderer = rendererRef.current;
    const scene = sceneRef.current;
    const camera = cameraRef.current;
    if (!renderer || !scene || !camera) return;

    setCapturing(true);
    try {
      renderer.render(scene, camera);
      const blob = await new Promise<Blob | null>((resolve) =>
        renderer.domElement.toBlob(resolve, 'image/png')
      );
      if (!blob) throw new Error('No se pudo capturar el frame WebGL.');
      await onCaptureFrameToTimeline(blob, `scene3d_${Date.now()}.png`);
      setStatusMsg('Captura 3D añadida a la biblioteca y línea de tiempo.');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Error capturando frame 3D');
    } finally {
      setCapturing(false);
    }
  };

  return (
    <section
      className="flex-1 min-w-0 bg-[#0B0D12] flex flex-col border-b border-slate-800/80"
      aria-label="Estudio 3D e Image-to-3D"
    >
      {/* Top 3D Toolbar */}
      <div className="h-10 px-3 border-b border-slate-800/80 bg-[#10131A] flex items-center justify-between gap-3 overflow-x-auto">
        <div className="flex items-center gap-2 text-xs shrink-0">
          <Box className="w-4 h-4 text-cyan-400" />
          <span className="font-medium text-white">Estudio 3D</span>
          <span className="text-slate-500">·</span>
          <span className="text-slate-400 tabular-nums">{meshInfo}</span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <input
            ref={modelInputRef}
            type="file"
            accept=".glb,.gltf,.obj,.stl"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleLoad3DFile(f);
              e.target.value = '';
            }}
          />

          <button
            type="button"
            onClick={() => modelInputRef.current?.click()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-700 bg-[#141822] hover:bg-slate-800 text-xs text-slate-200 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            Importar GLB/OBJ/STL
          </button>

          <button
            type="button"
            onClick={handleResetProcedural}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-700 bg-[#141822] hover:bg-slate-800 text-xs text-slate-200 cursor-pointer"
          >
            <Layers className="w-3.5 h-3.5" />
            Modelo GT
          </button>

          <button
            type="button"
            disabled={capturing}
            onClick={() => void handleCaptureToTimeline()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-500 text-xs font-medium text-white disabled:opacity-50 cursor-pointer"
          >
            <Camera className="w-3.5 h-3.5" />
            {capturing ? 'Capturando...' : 'Insertar en Timeline'}
          </button>
        </div>
      </div>

      {/* Main 3D Viewport + Compact Controls */}
      <div className="flex-1 min-h-0 flex">
        <div className="flex-1 relative min-w-0 bg-[#080A0E]">
          <div ref={mountRef} className="w-full h-full" />
          {statusMsg && (
            <div className="absolute top-3 left-3 px-3 py-1.5 rounded bg-[#12161F] border border-slate-700 text-xs text-slate-200">
              {statusMsg}
            </div>
          )}
        </div>

        {/* Right 3D Controls Drawer */}
        <div className="w-64 shrink-0 border-l border-slate-800/80 bg-[#10131A] p-3 overflow-y-auto space-y-4 text-xs">
          <div>
            <p className="font-medium text-slate-300 mb-1.5">Shader en tiempo real</p>
            <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-[#0B0D12] border border-slate-800">
              {(
                [
                  ['pbr', 'PBR'],
                  ['cel', 'Cómic'],
                  ['specular', 'Especular'],
                ] as Array<[ShaderMode3D, string]>
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => onChangeSceneState({ shaderMode: mode })}
                  className={`py-1 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                    sceneState.shaderMode === mode
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2.5">
            <div>
              <div className="flex justify-between text-[11px] text-slate-400 mb-1 tabular-nums">
                <span>Despiece (Explode)</span>
                <span className="font-mono">{sceneState.explodeAmount.toFixed(2)}</span>
              </div>
              <input
                type="range"
                min={0}
                max={1.5}
                step={0.05}
                value={sceneState.explodeAmount}
                onChange={(e) => onChangeSceneState({ explodeAmount: Number(e.target.value) })}
                className="w-full accent-blue-500"
              />
            </div>

            <div>
              <div className="flex justify-between text-[11px] text-slate-400 mb-1 tabular-nums">
                <span>Rotación Y</span>
                <span className="font-mono">
                  {Math.round((sceneState.rotationY * 180) / Math.PI)}°
                </span>
              </div>
              <input
                type="range"
                min={-3.14}
                max={3.14}
                step={0.05}
                value={sceneState.rotationY}
                onChange={(e) => onChangeSceneState({ rotationY: Number(e.target.value) })}
                className="w-full accent-blue-500"
              />
            </div>

            <div>
              <div className="flex justify-between text-[11px] text-slate-400 mb-1 tabular-nums">
                <span>Intensidad luz clave</span>
                <span className="font-mono">{sceneState.lightIntensity.toFixed(1)}</span>
              </div>
              <input
                type="range"
                min={0.2}
                max={3}
                step={0.1}
                value={sceneState.lightIntensity}
                onChange={(e) => onChangeSceneState({ lightIntensity: Number(e.target.value) })}
                className="w-full accent-blue-500"
              />
            </div>
          </div>

          {/* Image-to-3D Relief Builder */}
          <div className="pt-3 border-t border-slate-800 space-y-2">
            <div className="flex items-center gap-1.5 text-slate-200 font-medium">
              <ImagePlus className="w-3.5 h-3.5 text-amber-400" />
              <span>Foto a Malla 3D (Relieve local)</span>
            </div>
            <p className="text-[11px] text-slate-500">
              Convierte imágenes PNG/JPG del proyecto en geometría 3D texturizada usando cuadrícula acotada para 4 GB RAM. (La reconstrucción neuronal multi-vista requiere worker ONNX externo).
            </p>
            {imageAssets.length === 0 ? (
              <p className="text-[11px] text-slate-500 italic">
                Importa una imagen PNG/JPG en la biblioteca de medios.
              </p>
            ) : (
              <div className="space-y-1">
                {imageAssets.map((img) => (
                  <button
                    key={img.id}
                    type="button"
                    onClick={() => void handleGenerateImageRelief(img)}
                    className="w-full text-left px-2.5 py-1.5 rounded bg-[#141821] hover:bg-slate-800 border border-slate-800 text-[11px] text-slate-200 truncate cursor-pointer"
                  >
                    Generar 3D: {img.name}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Real 3D Exports */}
          <div className="pt-3 border-t border-slate-800 space-y-2">
            <p className="font-medium text-slate-300 flex items-center gap-1.5">
              <Download className="w-3.5 h-3.5 text-emerald-400" />
              Exportar malla 3D real
            </p>
            <div className="grid grid-cols-2 gap-1.5">
              {(['glb', 'gltf', 'obj', 'stl'] as const).map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  onClick={() => void handleExport3D(fmt)}
                  className="px-2 py-1.5 rounded border border-slate-700 bg-[#141822] hover:bg-slate-800 text-[11px] font-mono text-slate-200 uppercase cursor-pointer"
                >
                  .{fmt}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

---
name: phase-b7-mograph-vfx
description: Directrices técnicas, contratos de datos y pruebas de paridad para implementar la Fase B7 (Motion Graphics y VFX): shape layers, Graph Editor de curvas Bézier, motor determinista del operador particles y renderizado fotograma a fotograma de scene_3d con paridad exacta Preview ↔ FFmpeg.
---

# Fase B7 — Motion Graphics y VFX

Usa esta skill al diseñar, implementar, depurar o revisar cualquiera de los cuatro subsistemas de la Fase B7:

1. **Shape Layers** (geometría vectorial determinista).
2. **Graph Editor Bézier** (interpolación temporal, tangentes y curvas de velocidad/valor).
3. **Operador `particles`** (simulación determinista desacoplada del FPS de UI).
4. **Operador `scene_3d`** (renderizado *frame-by-frame* con paridad **Preview ↔ FFmpeg**).

---

## Principios Globales Obligatorios

* **Reloj único de composición:** La única fuente de verdad temporal es `frameIndex` (entero $\ge 0$) y `timeSeconds = frameIndex / fps`.
* **Cero dependencias de *wall-clock*:** Prohibido usar `Date.now()`, `performance.now()` o el delta de `requestAnimationFrame` dentro de evaluadores de curvas, simuladores de partículas o renderers de `scene_3d`.
* **Separación UI ↔ Evaluador:** El editor interactivo (gizmos, manejadores Bézier, inspector) solo muta el documento/serialización. Los evaluadores son **funciones puras** dadas `(nodeState, timeSeconds, seed)`.
* **Determinismo ante *scrubbing*:** Evaluar el fotograma `N` directamente tras saltar desde `0` o `M` debe producir el mismo resultado bit a bit (o dentro de la tolerancia numérica definida) que reproducir linealmente desde `0` hasta `N`.

---

## 1. Shape Layers

### Modelo de datos mínimo
* Lista ordenada de formas (`path`, `rect`, `ellipse`, `polystar`, `group`), cada una con:
  * `transform` local (`anchor`, `position`, `scale`, `rotation`, `opacity`).
  * `path` compuesto por vértices con tangentes relativas (`inTangent`, `outTangent`) y flag `closed`.
  * Modificadores opcionales en orden de pila: `trimPaths` (`start`, `end`, `offset`), `roundCorners`, `repeater`, `mergePaths` (operaciones booleanas: `add`, `subtract`, `intersect`, `exclude`).
  * Estilizado: `fill` (`solid` / `gradient`, `fillRule`: `nonzero` / `evenodd`) y `stroke` (`color`, `width`, `lineCap`, `lineJoin`, `miterLimit`, `dashes`).

### Reglas de implementación
* **Rasterizado compartido:** Preview y exportación deben usar el mismo *pipeline* vectorial (mismas reglas de *fill*, *stroke joins/caps*, *dashes* y antialiasing subpixel).
* **Orden fijo de evaluación:** `geometría base -> roundCorners -> trimPaths (normalizado por longitud de arco) -> repeater -> mergePaths -> transform de grupo -> fill/stroke`.
* **Normalización de `trimPaths`:** Calcular por longitud de arco acumulada (`arc-length`) para evitar aceleraciones no lineales en segmentos Bézier de longitud desigual.
* **Compatibilidad `.narrative`:** Integrar `clip.kind === 'shape'` y `shapeLayer?: ShapeLayerConfig` sin romper proyectos `1.1.0` existentes.

---

## 2. Graph Editor Bézier

### Modelo de datos mínimo
* Extensión retrocompatible de `Keyframe` y `NodeParamKeyframe`:
  * `interpolationIn?: 'linear' | 'hold' | 'bezier'`
  * `interpolationOut?: 'linear' | 'hold' | 'bezier'`
  * `tangents?: { inX: number; inY: number; outX: number; outY: number; tangentMode?: 'smooth' | 'broken' | 'auto' }`
* Preservación completa de `easing: 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out'` cuando `interpolationOut`/`tangents` no están presentes.

### Reglas de implementación
* **Monotonicidad temporal:** Clamp estricto de las abscisas `inX`/`outX` dentro de `[x0, x1]` (o espacio normalizado `[0, 1]`) para garantizar una única solución `u(t)`. Permitir *overshoot* vertical en `inY`/`outY` para curvas con rebote/anticipación.
* **Resolución `x -> u`:** Combinar bisección + Newton-Raphson con tolerancia $\le 10^{-6}$ y número máximo acotado de iteraciones.
* **Value Graph y Speed Graph:** Tanto la curva de valor $v(t)$ como la curva de velocidad $dv/dt$ deben derivarse del **mismo evaluador** (nunca una aproximación separada exclusiva de la UI).
* **Paridad Preview ↔ FFmpeg:** Compilar segmentos `bezier` a expresiones FFmpeg muestreadas con fidelidad exacta (sub-segmentos lineales sobre el evaluador real) para que curvas `bezier` pronunciadas y con *overshoot* coincidan entre Graph Editor, Preview y MP4 exportado.

---

## 3. Operador `particles`

### Reglas de implementación
* **PRNG determinista:** Utilizar `Mulberry32` o `Xorshift32` inicializado exclusivamente con `hash(clipId + nodeId + userSeed)`. Prohibido `Math.random()`.
* **Paso fijo (`fixedDt`):** Simular siempre con `fixedDt = 1 / 120` s desacoplado del FPS de UI o reproducción.
* **Caché de snapshots cada `K` fotogramas:** Guardar instantáneas de estado cada `K = 30` fotogramas e invalidar automáticamente al cambiar parámetros, semilla o curvas, logrando *scrubbing* instantáneo con **0 píxeles de diferencia (bit-exact)** respecto a simulación lineal `0..N`.
* **Parámetros soportados:** `preset` (`sparks`, `dust`, `snow`, `confetti`, `smoke`), `seed`, `density`/`emissionRate`, `bursts`, `lifetimeMin`, `lifetimeMax`, `speed`/`initialVelocity`, `spreadDeg`, `gravity`, `drag`, `turbulence` (campo determinista), `size`, `colorHex`, `emitterX`, `emitterY`.
* **Paridad Preview ↔ FFmpeg:** Desbloquear `particles` en `OPERATOR_REGISTRY` (`previewSupported: true`, `exportSupported: true`, `clipEffectSupported: true`). Compartir el rasterizador CPU `RGBA8` con *straight alpha* entre Preview y exportación FFmpeg (`-f rawvideo -pix_fmt rgba -s WxH -r fps` + metadatos `bt709` + limpieza garantizada de caché temporal).

---

## 4. Operador `scene_3d`

### Contrato compartido Preview ↔ FFmpeg
* Función pura `renderScene3DFrame(sceneState, frameIndex, targetConfig)` con configuración explícita:
  `{ width, height, fps, pixelFormat: 'RGBA8', colorSpace: 'rec709', alphaMode: 'straight' }`.
* **Orientación de buffer consistente:** Rasterización *top-down* idéntica en Preview y FFmpeg (cero inversiones verticales por diferencias de convención OpenGL/Canvas).
* **Independencia de GPU headless:** Renderer 3D determinista por software en CPU (proyección perspectiva, Z-buffer de 32 bits, sombreado `pbr` / `cel` / `specular`, contornos `outlineWidth`, animación por `frameIndex / fps`, `explodeAmount`, fondo opaco o alfa transparente) para garantizar bit-exactitud en servidor Node.js sin contexto WebGL.
* **Exportación FFmpeg CFR estricta:** Secuencia *frame-by-frame* `0..totalFrames-1` en raw `RGBA8` con `-r <fps> -vsync cfr` y metadatos explícitos `-colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range pc`, compositada con *straight alpha* y limpieza garantizada de ficheros temporales.

---

## Checklist de Verificación Obligatoria

1. **Determinismo ante *scrubbing* en `particles`:** Simular linealmente `0..120` vs saltar directo a `120` $\rightarrow$ **0 píxeles de diferencia** (`maxAbsDiff === 0`, `PSNR = 99 dB`).
2. **Paridad de Graph Editor Bézier:** Curva `bezier` ease-in-out pronunciada verificada entre evaluador, Preview CPU y fotogramas MP4 decodificados de FFmpeg; Value Graph y Speed Graph (`dv/dt`) consistentes.
3. **Paridad de Shape Layers:** `trimPaths` por longitud de arco, `roundCorners`, `repeater`, `mergePaths` (`add`/`subtract`/`intersect`/`exclude`), `fillRule` y `stroke` verificados Preview CPU ↔ FFmpeg MP4.
4. **4 Golden Frames de `scene_3d`:** Comparar 4 fotogramas clave (inicio, pico de movimiento/partículas, transición de curva, fin) Preview CPU vs MP4 decodificado de FFmpeg reportando `MAE` y `PSNR` reales por fotograma y verificando CFR con `ffprobe`.

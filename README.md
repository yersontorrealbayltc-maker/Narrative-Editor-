# Narrative Editor

**Narrative Editor** es un editor audiovisual no destructivo de arquitectura modular y modelo **OpenCommercial** cuyo núcleo es libre bajo licencia **MPL-2.0**.

> «No solamente te ayudamos a editar videos. Te ayudamos a construir historias audiovisuales.»

## Estado actual (v0.3.0 — Bloque A completado)

Este repositorio implementa un editor multipista local sobre `Node.js 22 + Express + React 19 + Three.js + FFmpeg/FFprobe >= 4.4.0`, diseñado con límites configurables de caché y proxies pensando en equipos modestos (los benchmarks formales de rendimiento en 4 GB de RAM corresponden a la Fase B8).

### Capacidades respaldadas por pruebas automatizadas (`npm test`)

- **Gestión de proyectos, migración y recuperación (`.narrative` v1.1.0)**:
  - Validación estricta de esquema, migración no destructiva `1.0.x -> 1.1.0` conservando propiedades desconocidas y protección contra *path traversal* (`tests/unit/validationAndSecurity.test.ts`, `tests/unit/tracksAndWorkModes.test.ts`).
  - Guardado atómico (`.tmp` + `fsync` + `rename`), autoguardado (`backups/autosave.narrative`), **instantáneas rotativas** (`backups/snapshots/`, hasta 15 copias + respaldo `pre-restore`) y recuperación visible aunque `project.narrative` esté corrupto (`tests/integration/storageAndFfmpeg.test.ts`, `tests/integration/recoveryAndStability.test.ts`).
- **Línea de tiempo multipista y modos de trabajo**:
  - Pistas de `video`, `audio`, `text`, `adjustment` y `markers`; duplicación con/sin clips, renombrado sanitizado, reordenación *drag & drop* y paso a paso, altura configurable `[36..160 px]`, etiquetas de color y grupos colapsables (`tests/unit/editingCore.test.ts`, `tests/unit/tracksAndWorkModes.test.ts`).
  - Modos de trabajo con cuotas verificadas: **Principiante (`simple`)** limitado a 6 pistas de vídeo y 6 de audio; **Creadores (`creator`)** y **Profesional (`pro`)** sin límite; transición no destructiva a `simple` conservando pistas existentes; `text`, `markers` y `adjustment` exentas de cuota (`tests/unit/tracksAndWorkModes.test.ts`).
  - Edición no destructiva (`split`, `trim`, `move`, `duplicate`, `speed`, `snapping`, corte de silencios e historial **Undo/Redo** de 80 estados) (`tests/unit/editingCore.test.ts`, `tests/unit/compositorAndAudio.test.ts`).
- **Registro Unificado de Operadores y paridad Previsualización ↔ FFmpeg**:
  - 11 operadores de vídeo activos (`media_in`, `transform_2d`, `color_grade`, `blur`, `sharpen`, `vignette`, `glow`, `halftone`, `mask`, `merge`, `output`) con paridad CPU ↔ FFmpeg verificada mediante métricas PSNR reales, y bloqueo explícito de los 2 nodos pendientes (`particles`, `scene_3d`) (`tests/unit/operatorRegistry.test.ts`, `tests/integration/operatorParity.test.ts`).
  - Efectos convencionales de clip (`EffectInstance[]`) ejecutados sobre el mismo registro en previsualización y exportación (`tests/integration/operatorParity.test.ts`).
  - Compositor nodal DAG v2.0.0 con 6 tipos de puerto (`image`, `mask`, `audio`, `scalar`, `color`, `lut`), migración de grafos legacy, detección de ciclos, keyframes por parámetro de nodo verificados en CPU y FFmpeg, y caché LRU acotada por memoria configurable en MB (`tests/unit/nodeCompositorA4.test.ts`, `tests/integration/nodeKeyframesParity.test.ts`).
- **Motor de Audio DSP Unificado**:
  - Registro de 8 operadores (`audio_gain`, `audio_highpass`, `audio_eq_3band`, `audio_denoise`, `audio_compressor`, `audio_limiter`, `audio_auto_ducking`, `audio_master_limiter`) con paridad CPU/Web Audio ↔ FFmpeg medida en RMS, pico, respuesta en frecuencia, sincronización/latencia, auto-ducking editable y protección anti-clipping en bus maestro (`tests/unit/audioOperatorRegistry.test.ts`, `tests/integration/audioParity.test.ts`).
  - Extracción real de picos de forma de onda con FFmpeg (`tests/integration/storageAndFfmpeg.test.ts`).
- **Medios, proxies y exportación verificada (`MP4`)**:
  - Verificación de `ffmpeg`/`ffprobe >= 4.4.0` y detección automática de perfil de licencia (`lgpl` / `gpl` / `nonfree`) (`tests/unit/ffmpegEnvironment.test.ts`, `tests/unit/licensesAndDocsAccuracy.test.ts`).
  - Sondeo `ffprobe`, rechazo de medios corruptos, miniaturas JPEG, generación/validación de proxy `360p` sin modificar originales y exportación siempre sobre originales (`tests/integration/storageAndFfmpeg.test.ts`).
  - Exportación real `MP4` (`libx264` + `aac`) con transiciones (`dissolve`, `fade`, `wipeleft`, `slideup`, `afade` + crossfade), keyframes de clip (`x`, `y`, `scale`, `rotationDeg`, `opacity`, `volume`), capas de ajuste `all_below` (máscara elíptica, blur/vignette/color, LUT `.cube`), LUT 3D preset y `.cube`, halftone, sombra larga y tipografía cinética (`typewriter`, `bounce`) (`tests/integration/storageAndFfmpeg.test.ts`).
  - Persistencia en disco de trabajos de exportación (`.export_jobs/`), rehidratación honesta (`interrupted`) tras reinicios, bloqueo HTTP `403` de `.tmp_*` y limpieza garantizada cuando FFmpeg falla (`tests/integration/recoveryAndStability.test.ts`).

### Capacidades parciales o sin pruebas automatizadas aún

- **Exportación `MOV` y `WebM` (`libvpx-vp9` + `libopus`)** y **proxies `540p`/`720p`**: implementados en `src/server/media/ffmpeg/`, pero las pruebas de integración actuales verifican únicamente `MP4` y proxy `360p`.
- **Variantes de transición `wiperight`, `slideleft`, `slideright`, `slidedown` y tipografía cinética `slide-up`**: comparten el generador probado, sin caso de prueba individual todavía.
- **Capas de ajuste**: probadas `all_below` + máscara elíptica + LUT `.cube` en exportación y saneamiento de `targetTrackIds` al borrar pistas; faltan presets guardables, máscaras Bézier/animadas, modos de fusión avanzados y cobertura completa de `selected`/`exclude` en integración (Fase B1).
- **Scopes en vivo (Histograma, Forma de Onda, RGB Parade, Vectorscopio)** y **Estudio 3D (`Three.js` + Foto-a-3D + captura PNG)**: operativos en la interfaz React, sin pruebas automatizadas de navegador/WebGL todavía. El Estudio 3D inserta capturas PNG en el timeline y no renderiza secuencias 3D cuadro a cuadro en exportación (Fase B7).
- **Aproximación en `audio_denoise`**: en previsualización en vivo (Web Audio) aplica atenuación paso-bajo ligera, mientras que la exportación FFmpeg aplica reducción espectral `afftdn` (declarado explícitamente en el inspector y el registro).

## Requisitos del sistema

- **Node.js `>= 22.0.0`**
- **FFmpeg `>= 4.4.0` y FFprobe `>= 4.4.0`** disponibles en `PATH` (verificado con `4.4.2`). El servidor comprueba ambos binarios y su versión mínima al iniciar y falla de forma explícita si faltan o son inferiores a `4.4.0`.

## Instalación y ejecución

```bash
npm install
npm run dev
```

La aplicación escucha en `http://localhost:3000`.

## Compilación, pruebas e inventario de licencias

```bash
npm run lint                 # Verificación estricta de TypeScript (tsc --noEmit)
npm run build                # Compilación de producción con Vite
npm test                     # Pruebas unitarias e integración real con FFmpeg/FFprobe (Vitest)
npm run check                # Ejecuta lint, pruebas y build en secuencia (usado en CI)
npm run licenses:inventory   # Regenera docs/THIRD_PARTY_LICENSES.md desde package.json y node_modules
```

## Documentación técnica y legal

- [`ARCHITECTURE.md`](./ARCHITECTURE.md) — Arquitectura modular, motores y contratos compartidos.
- [`ROADMAP.md`](./ROADMAP.md) — Estado honesto por fase (`IMPLEMENTADO / PARCIAL / PENDIENTE`) con trazabilidad de pruebas.
- [`CHANGELOG.md`](./CHANGELOG.md) — Historial de cambios verificados por fase.
- [`docs/PROJECT_FORMAT.md`](./docs/PROJECT_FORMAT.md) — Especificación completa del formato `.narrative` v1.1.0.
- [`docs/FFMPEG_LICENSING_POLICY.md`](./docs/FFMPEG_LICENSING_POLICY.md) — Política FFmpeg: build GPL actual frente a build LGPL comercial y códecs/filtros que se pierden.
- [`docs/THIRD_PARTY_LICENSES.md`](./docs/THIRD_PARTY_LICENSES.md) — Inventario automático de licencias de dependencias npm.

## Alcance pendiente (Bloque B)

- **B1**: completar capas de ajuste (presets guardables, máscaras Bézier animadas, cadena de efectos propia, más modos de fusión).
- **B2–B3**: biblioteca ampliada de efectos verificados y previsualización con renderizado en segundo plano y caché en disco.
- **B4–B5**: medición LUFS/True Peak, restauración espectral con algoritmos especializados, curvas RGB/Hue, Power Windows y gestión formal de espacios de color (`Rec.709`, `sRGB`, `Rec.2020`).
- **B6–B7**: máscaras Bézier, tracking 2D, motor real para `particles` y renderizado secuencial para `scene_3d`.
- **B8–B11**: benchmarks medidos en hardware modesto (4 GB RAM), paneles/atajos configurables, esquema `.narrative` `1.2.0`, Plugin Manager, Narrative Intelligence Engine con aprobación manual y empaquetado de escritorio (Tauri/Electron o cliente nativo Windows `C++20 + Qt6`).

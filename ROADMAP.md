# Hoja de Ruta — Narrative Editor

Este documento clasifica cada fase con criterio estricto de evidencia: **solo se marca como «Completada y probada» lo que está respaldado por pruebas automatizadas reales** en `tests/`. Todo lo que carece de cobertura automatizada suficiente se clasifica como **PARCIAL** o **PENDIENTE**.

---

## 1. Estado del Bloque A — Correcciones y cierre de brechas de base

| Fase | Alcance | Estado | Pruebas reales que la respaldan |
| :--- | :--- | :--- | :--- |
| **A1** | Línea base del repositorio (`narrative-editor`, `MPL-2.0`, `devDependencies`, `npm run check`, CI, validación FFmpeg `>= 4.4.0`) | **Completada y probada** | `tests/unit/ffmpegEnvironment.test.ts` + CI `.github/workflows/ci.yml` |
| **A2** | Registro Unificado de Operadores (`src/core/operators/`) y paridad CPU ↔ FFmpeg con métricas PSNR (11 activos + 2 bloqueados) | **Completada y probada** | `tests/unit/operatorRegistry.test.ts`, `tests/integration/operatorParity.test.ts` |
| **A3** | Efectos convencionales (`EffectInstance[]`) conectados al registro en preview, exportación y validación estricta | **Completada y probada** | `tests/integration/operatorParity.test.ts`, `tests/unit/validationAndSecurity.test.ts` |
| **A4** | Compositor nodal DAG v2.0.0 (6 tipos de puerto, versionado/migración, keyframes por parámetro, caché LRU acotada por RAM, bloqueo de `particles`/`scene_3d`) | **Completada y probada** | `tests/unit/compositorAndAudio.test.ts`, `tests/unit/nodeCompositorA4.test.ts`, `tests/integration/nodeKeyframesParity.test.ts` |
| **A5** | Motor de Audio DSP unificado (8 operadores, paridad RMS/pico/frecuencia/sincronización, auto-ducking editable y anti-clipping en bus maestro) | **Completada y probada** | `tests/unit/audioOperatorRegistry.test.ts`, `tests/integration/audioParity.test.ts` |
| **A6** | Estabilidad y recuperación (persistencia de trabajos `.export_jobs/`, snapshots rotativos, recuperación ante proyecto corrupto, limpieza `.tmp_*` y bloqueo HTTP `403`) | **Completada y probada** | `tests/integration/recoveryAndStability.test.ts`, `tests/integration/storageAndFfmpeg.test.ts` |
| **A7** | Modularización de archivos gigantes (`ffmpegEngine`, `commands`, `InspectorPanel`, `PreviewMonitor`, `EditorWorkspace`, `TimelinePanel`) sin regresiones | **Completada y probada** | Suite completa (`npm run check`) |
| **A8** | Pistas y modos de trabajo (duplicar, renombrar, drag & drop, altura, color, grupos, cuotas 6V/6A en `simple`, ilimitado en `creator`/`pro`, transición no destructiva y exención para `text`/`markers`/`adjustment`) | **Completada y probada** | `tests/unit/tracksAndWorkModes.test.ts`, `tests/unit/editingCore.test.ts` |
| **A9** | Licencias y distribución (política FFmpeg GPL vs LGPL, detección automática de perfil de licencia e inventario automático de licencias npm) | **Completada y probada** | `tests/unit/licensesAndDocsAccuracy.test.ts`, `tests/unit/ffmpegEnvironment.test.ts`, `docs/FFMPEG_LICENSING_POLICY.md`, `docs/THIRD_PARTY_LICENSES.md` |
| **A10** | Documentación y exactitud (`README.md`, `ARCHITECTURE.md`, `ROADMAP.md`, `CHANGELOG.md`, `docs/PROJECT_FORMAT.md` alineados a evidencia real) | **Completada y probada** | `tests/unit/licensesAndDocsAccuracy.test.ts` |

---

## 2. Estado de hitos históricos (v0.1 – v0.3)

### Fase 0 — Auditoría y planificación (`Completada`)
- Auditoría del entorno de ejecución, requisitos de FFmpeg/FFprobe, arquitectura desacoplada, política de licencias y especificación del formato `.narrative`.

### Fase 1 — Núcleo de edición y almacenamiento (`Completada y probada`)
- Respaldada por `tests/unit/editingCore.test.ts`, `tests/unit/validationAndSecurity.test.ts`, `tests/unit/tracksAndWorkModes.test.ts`, `tests/integration/storageAndFfmpeg.test.ts` y `tests/integration/recoveryAndStability.test.ts`.
- Modelo no destructivo (`Project`, `Track`, `Clip`, `MediaAsset`, `Marker`), `.narrative` v1.1.0 con migración desde `1.0.x`, `HistoryManager` (Undo/Redo), split, trim, move, duplicate, snapping, pistas y modos de trabajo, guardado atómico, autosave y snapshots rotativos.

### Fase 2 — Motor audiovisual, paridad y proxies (`PARCIAL`)
- **Probado en integración real**: sondeo `ffprobe`, rechazo de medios corruptos, miniaturas JPEG, generación y validación de proxy `360p` sin alterar originales, exportación `MP4` (`libx264` + `aac`), transiciones (`fade`, `dissolve`, `wipeleft`, `slideup`, `afade` y crossfade solapado) y keyframes de clip (`x`, `y`, `scale`, `rotationDeg`, `opacity`, `volume`) (`tests/integration/storageAndFfmpeg.test.ts`).
- **Pendiente de cobertura automatizada** (motivo por el que baja a **PARCIAL**): exportación real a contenedores `MOV` y `WebM` (`libvpx-vp9` + `libopus`), proxies `540p`/`720p`, variantes `wiperight`/`slideleft`/`slideright`/`slidedown` y prueba de integración de cancelación `SIGTERM` en curso.

### Fase 3 — Color Pro, Audio DSP, Capas de Ajuste, Nodos y Motion Graphics (`PARCIAL`)
- **Probado**:
  - Registro unificado de 11 operadores con paridad PSNR (`tests/integration/operatorParity.test.ts`), compositor nodal v2.0.0 con keyframes y caché LRU (`tests/unit/nodeCompositorA4.test.ts`, `tests/integration/nodeKeyframesParity.test.ts`).
  - Audio DSP de 8 operadores con paridad sintética CPU ↔ FFmpeg y formas de onda reales (`tests/integration/audioParity.test.ts`, `tests/integration/storageAndFfmpeg.test.ts`).
  - Capas de ajuste `all_below` con máscara elíptica, LUT 3D preset y `.cube` personalizado, halftone, sombra larga y tipografía cinética `typewriter`/`bounce` en exportación real (`tests/integration/storageAndFfmpeg.test.ts`).
- **Parcial / Pendiente de pruebas** (motivo por el que baja a **PARCIAL**):
  - 4 scopes en vivo (`colorScopes.ts` / `VideoScopesPanel.tsx`) y Estudio 3D (`Scene3DPanel.tsx` WebGL + Foto-a-3D + captura PNG): operativos en UI pero sin pruebas automatizadas de navegador/WebGL.
  - Tipografía cinética `slide-up` sin caso de integración dedicado; nodos `particles` y `scene_3d` bloqueados explícitamente (Fase B7).

---

## 3. Bloque B — Evolución profesional (en orden de ejecución)

- **B1. Capas de ajuste (completar)** (`Completada y probada` — `tests/integration/adjustmentLayersB1.test.ts`): presets guardables en `.narrative`, copiar/pegar completo, agrupación de capas con activación en bloque, máscaras geométricas + trazado libre Bézier + keyframes animados, cadena de efectos propia convertible a grafo nodal, 10 modos de fusión (`over`, `screen`, `multiply`, `add`, `overlay`, `soft_light`, `hard_light`, `difference`, `color`, `luminosity`) con paridad CPU/Preview ↔ FFmpeg verificada (PSNR > 28 dB), corrección de alineación temporal PTS en alcances `selected`/`exclude` y aplicación no destructiva a varios clips desde Principiante.
- **B3. Previsualización confiable** (`Completada y probada` — `tests/unit/previewEngineB3.test.ts`, `tests/integration/previewCacheB3.test.ts`): calidad controlada `25/50/75/100 %` (`computePreviewDimensions` + firma por contenido `computePreviewFrameSignature`), comparación A/B unificada (`off`, `bypass`, `split_vertical`, `split_horizontal`, `side_by_side` con divisor interactivo y paridad CPU/Canvas), renderizado en segundo plano cooperativo con cancelación `AbortController` (`PreviewRenderScheduler`), indicador real de FPS y fotogramas perdidos (`PlaybackPerformanceTracker`), y caché LRU acotada en RAM (`PreviewFrameMemoryCache`) + disco atómico (`cache/preview/`, cuota LRU, API segura y render de referencia FFmpeg cancelable).
- **B2. Biblioteca de efectos de vídeo** (`Completada y probada` — `tests/unit/operatorRegistry.test.ts`, `tests/integration/videoEffectsLibraryB2.test.ts`): biblioteca estructurada sobre el registro unificado (`src/core/operators/effectsLibrary.ts`, `videoEffectsMath.ts`, `videoEffectsOperators.ts`) con 17 operadores de efecto de clip activos (20 activos totales + 2 bloqueados `particles`/`scene_3d`), incluyendo 9 efectos nuevos con paridad CPU/Preview ↔ FFmpeg verificada por PSNR (`directional_blur`, `chromatic_aberration`, `pixelate`, `film_grain`, `sepia`, `invert`, `posterize`, `threshold`, `mirror`), 5 categorías, niveles básico/avanzado, 8 recetas multipaso aplicables en un clic (`applyEffectRecipeToClip`), reordenamiento de cadena (`reorderClipEffect`), navegador de biblioteca (`EffectsLibraryBrowser.tsx`) y controles dinámicos por esquema en el Compositor Nodal.
- **B4. Motor profesional de audio** (`Completada y probada` — `tests/unit/audioOperatorRegistry.test.ts`, `tests/integration/audioParity.test.ts`, `tests/integration/audioEngineB4.test.ts`): registro unificado ampliado a 15 operadores de audio (`audio_pan`, `audio_noise_gate`, `audio_parametric_eq`, `audio_multiband_compressor`, `audio_delay`, `audio_reverb`, `audio_loudness_norm` sumados a los 8 de Fase A5), EQ paramétrico de hasta 6 bandas (`peaking`/`lowshelf`/`highshelf`), puerta de ruido RMS (`agate`), compresor multibanda LR4 de 3 bandas (`acrossover`), delay y reverberación multi-tap (`aecho`), paneo equal-power y automatización por envolventes (`volume` y `pan` keyframes), normalización y medición ITU-R BS.1770-4 / EBU R128 (`loudnorm`/`ebur128`, LUFS, True Peak 4× `dBTP`, correlación de fase mono y espectro logarítmico de 32 bandas), ruteo de buses de submezcla (`audioBuses[]` en Web Audio, CPU y exportación FFmpeg), consola de mezcla en vivo (`AudioMixerPanel.tsx`) y 6 skills especializadas en ingeniería de audio bajo `.agents/skills/`.
- **B5. Corrección de color profesional** (`Completada y probada` — `tests/unit/colorGradingB5.test.ts`, `tests/integration/colorGradingB5.test.ts`): motor científico de 8 etapas (`src/core/color/proColorGrading.ts`, `frameAnalysis.ts`) con ruedas primarias de 4 vías (`Lift`, `Gamma`, `Gain`, `Offset`), ruedas de zonas HDR (`Shadows`, `Midtones`, `Highlights` con pivotes configurables), curvas monótonas cúbicas Fritsch-Carlson RGB/Luma y Hue/Sat/Lum (`hueVsHue`, `hueVsSat`, `hueVsLum`, `lumVsSat`), mezclador RGB 3×3 con preservación de luminancia Rec.709, Qualifier HSL secundario con `Ver Máscara` e inversión, Power Windows rotables (elipse/rectángulo + suavizado + inversión), transformaciones formales de espacio de color (`Rec.709`, `sRGB`, `Rec.2020`, `ACEScct` con `soft_rolloff`/`clip`), scopes calibrados (graticula IRE 0–100, línea de tono de piel I-line, objetivos Rec.709 75% y telemetría de clipping), balance de blancos automático Gray-World, horneado y exportación de LUTs `.cube` 33³ con paridad CPU/Preview ↔ FFmpeg 4.4.2 verificada por PSNR (> 34 dB), Estudio dedicado `Color Pro` (`ColorGradingStudioPanel.tsx`) y 6 skills especializadas en color y vídeo bajo `.agents/skills/`.
- **B6. Máscaras y tracking** (`PENDIENTE`): máscaras Bézier animadas y tracking de punto/plano 2D verificable (rotoscopia/IA queda pendiente).
- **B7. Motion Graphics y VFX** (`PENDIENTE`): shape layers, graph editor con curvas Bézier, motor real para desbloquear `particles` y renderizado cuadro a cuadro para desbloquear `scene_3d`.
- **B8. Rendimiento a escala** (`PENDIENTE`): caché inteligente en memoria/disco, procesamiento por bloques, aceleración GPU con fallback CPU equivalente y benchmarks reales en equipo modesto (4 GB RAM).
- **B9. Interfaz y espacios de trabajo** (`PENDIENTE`): pestañas dedicadas por modo, paneles acoplables/guardables y atajos configurables.
- **B10. Formato `.narrative` `1.2.0`** (`PENDIENTE`): migración explícita `1.1.0 -> 1.2.0` con fixtures versionados de versiones anteriores.
- **B11. Distribución y ecosistema** (`PENDIENTE`): Plugin Manager con aislamiento de permisos, empaquetado de escritorio (Tauri/Electron con FFmpeg LGPL) como paso intermedio hacia objetivo Windows `C++20/Qt6`, y Narrative Intelligence Engine con aprobación manual explícita.

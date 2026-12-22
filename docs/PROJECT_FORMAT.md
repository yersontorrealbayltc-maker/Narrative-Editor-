# Especificación del Formato de Proyecto `.narrative` (v1.1.0)

Cada proyecto se almacena en su propio directorio bajo `workspace_data/projects/<projectId>/`:

```
workspace_data/projects/
├── .export_jobs/                  # Estado, progreso y registro persistido de exportaciones (<jobId>.json)
└── <projectId>/
    ├── project.narrative          # Archivo principal de proyecto (JSON v1.1.0)
    ├── media/                     # Archivos multimedia originales (solo lectura en edición)
    ├── luts/                      # LUTs 3D personalizados (.cube) validados en memoria
    ├── proxies/                   # Proxies ligeros (360p/540p/720p) para previsualización fluida
    ├── cache/                     # Caché temporal acotada (presets .cube, máscaras, cache/vfx/*.rgba temporales y cache/preview/ LRU)
    ├── thumbnails/                # Miniaturas JPEG y picos de forma de onda (*_wave.json)
    ├── backups/
    │   ├── autosave.narrative     # Instantánea de recuperación automática más reciente
    │   └── snapshots/             # Historial rotativo (hasta 15 archivos snap_*.narrative + index.json)
    └── exports/                   # Videos exportados y validados con ffprobe (.tmp_* se eliminan en fallo/reinicio)
```

---

## 1. Esquema completo de `project.narrative` (v1.1.0)

Definido en `src/core/types.ts` y validado estrictamente en `src/core/validation.ts` (`validateNarrativeProject` / `migrateNarrativeProject`).

### 1.1 Raíz del proyecto
- `formatVersion`: cadena semver (`"1.1.0"`). Los proyectos `1.0.x` se migran automáticamente a `1.1.0` completando valores seguros por defecto y **conservando propiedades desconocidas**; las versiones mayores incompatibles (`>= 2.0.0` o `< 1.0.0`) se rechazan explícitamente (`UNSUPPORTED_VERSION`).
- `id`: identificador alfanumérico (`^[a-zA-Z0-9_-]{3,64}$`).
- `name`: nombre no vacío (`1..200` caracteres).
- `description`: texto descriptivo (opcional, normalizado a `""`).
- `createdAt`, `updatedAt`: marcas de tiempo ISO-8601.
- `workMode`: modo de interfaz y cuotas de pistas (`'simple' | 'creator' | 'pro'`, por defecto `'creator'`).
  - **Principiante (`simple`)**: límite máximo de **6 pistas de vídeo** y **6 pistas de audio**.
  - **Creadores (`creator`)** y **Profesional (`pro`)**: creación de pistas sin límite.
  - **Regla de transición no destructiva**: cambiar un proyecto con > 6 pistas de vídeo o audio a `simple` **nunca elimina pistas ni clips existentes**; el archivo `.narrative` sigue pasando validación y solo se bloquea la creación o duplicación de nuevas pistas de vídeo/audio hasta bajar del límite o regresar a `creator`/`pro`.
- `metadata`: `{ appVersion: string, lastSavedBy: string, notes?: string }`.

### 1.2 Configuración técnica (`settings`)
- `width`: entero/número en `[120..7680]`.
- `height`: entero/número en `[120..4320]`.
- `fps`: número en `[1..120]`.
- `aspectRatio`: `'16:9' | '9:16' | '1:1'`.
- `sampleRate`: frecuencia de muestreo en `[8000..192000]` (por defecto `48000`).
- `backgroundColor`: color hexadecimal `#RRGGBB` (por defecto `#000000`).
- `proxyResolution`: `'360p' | '540p' | '720p'` (por defecto `'540p'`).
- `proxyQuality`: `'fast' | 'balanced'` (por defecto `'fast'`).
- `useProxiesInPreview`: booleano (por defecto `true`). La exportación final **siempre** lee el archivo original en `media/`.
- `nodeCacheMemoryLimitMb?`: presupuesto máximo en MB para la caché LRU del compositor nodal (`[4..2048]`, por defecto `64`).
- `masterLimiterEnabled?`: activa el limitador anti-clipping en bus maestro (booleano, por defecto `true`).
- `masterLimiterCeilingDb?`: techo del limitador maestro en dBFS (`[-6..-0.1]`, por defecto `-0.5`).
- `masterTargetLufs?`: objetivo de sonoridad maestro de referencia en LUFS (`[-24..-9]`, por defecto `-14`).
- `previewQuality?`: escala de resolución del visor (`'quarter' | 'half' | 'threeQuarter' | 'full'`, 25/50/75/100 %).
- `previewMemoryCacheMb?`: presupuesto máximo en MB para la caché LRU de fotogramas en RAM (`[4..1024]`, por defecto `32`).
- `previewDiskCacheMb?`: presupuesto máximo en MB para la caché LRU de fotogramas en disco bajo `cache/preview/` (`[8..4096]`, por defecto `128`).
- `previewDiskCacheEnabled?`: activa o desactiva la persistencia de fotogramas de previsualización en disco (booleano, por defecto `true`).

### 1.3 Inventario multimedia (`media[]`)
Cada `MediaAsset` contiene:
- `id`, `name`, `originalName`, `kind` (`'video' | 'audio' | 'image'`), `mimeType`, `createdAt`.
- `relativePath`: ruta relativa segura bajo `media/`.
- `proxyRelativePath?` (bajo `proxies/`), `proxyStatus?` (`'none' | 'ready' | 'invalid'`), `proxyResolution?`, `proxyWidth?`, `proxyHeight?`.
- `thumbnailRelativePath?` (bajo `thumbnails/`).
- `sizeBytes` (`[0..50_000_000_000]`), `durationSec` (`[0..86400]`), `width?`, `height?`, `fps?`, `videoCodec?`, `audioCodec?`, `sampleRate?`, `channels?`, `hasVideo`, `hasAudio`.

### 1.4 Pistas (`tracks[]`)
Cada `TimelineTrack` contiene:
- `id`, `name` (`1..120` caracteres), `type` (`'video' | 'audio' | 'text' | 'adjustment' | 'markers'`), `order` (`[0..1000]`).
- `locked`, `hidden`, `muted`, `solo?` (booleanos), `volume` (`[0..2]`), `pan?` (`[-1..1]`, equal-power).
- `busId?`: identificador opcional de bus de submezcla en `audioBuses[]` (si se omite, la pista va directa al Bus Maestro).
- `colorTag?`: color hexadecimal `#RRGGBB`.
- `heightPx?`: altura configurable en píxeles (`[36..160]`, por defecto `56`).
- `groupId?` (`<= 128` caracteres), `groupName?` (`<= 120` caracteres), `groupCollapsed?` (booleano).
- Las pistas `text`, `markers` y `adjustment` **nunca consumen cuota de vídeo ni de audio** en ningún modo de trabajo. Las propiedades desconocidas en objetos de pista se preservan durante la normalización.

### 1.5 Clips (`clips[]`)
Cada `TimelineClip` contiene:
- `id`, `trackId` (debe existir en `tracks[]`), `mediaId?` (obligatorio y existente en `media[]` cuando `kind !== 'text' && kind !== 'adjustment' && kind !== 'shape'`), `kind` (`'video' | 'audio' | 'image' | 'text' | 'adjustment' | 'shape'`), `name`.
- Tiempos no destructivos: `startSec` (`[0..86400]`), `durationSec` (`[0.01..86400]`), `sourceInSec` (`[0..86400]`), `sourceOutSec` (`>= sourceInSec`), `speed` (`[0.25..4]`), `volume` (`[0..2]`), `muted`.
- `transform`: `{ x [-10..10], y [-10..10], scale [0.05..10], rotationDeg [-3600..3600], opacity [0..1] }`.
- `transformTrackLink?` (`TrackParentingLink`): acoplamiento opcional de la transformación del clip a un `MotionTrack` en `motionTracks[]` (`{ trackId, enabled, applyPosition, applyScale, applyRotation, applyPerspective?, offsetX?, offsetY?, offsetRotationDeg?, scaleMultiplier? }`).
- `mask?` (`LayerMaskConfig`): máscara alfa 2D opcional sobre clips de vídeo o imagen (`{ enabled, shape ('rectangle' | 'ellipse' | 'bezier'), x [0..1], y [0..1], width [0.05..1], height [0.05..1], rotationDeg? [-3600..3600], feather [0..0.4], invert, points?: MaskBezierPoint[], keyframes?: MaskKeyframe[], trackLink?: TrackParentingLink }`).
- `keyframes[]`: `{ id, property ('opacity' | 'scale' | 'x' | 'y' | 'rotationDeg' | 'volume' | 'pan'), timeSec [0..86400], value, easing ('linear' | 'ease-in' | 'ease-out' | 'ease-in-out'), interpolationIn? ('linear' | 'hold' | 'bezier'), interpolationOut? ('linear' | 'hold' | 'bezier'), tangents? ({ inX [0..1], inY [-5..5], outX [0..1], outY [-5..5], tangentMode ('smooth' | 'broken' | 'auto') }) }`. Retrocompatible: los campos Bézier opcionales pueden omitirse sin alterar proyectos previos.
- `effects[]` (`EffectInstance[]`): `{ id, type (id de operador en src/core/operators/ con clipEffectSupported: blur, sharpen, directional_blur, color_grade, sepia, invert, posterize, threshold, vignette, glow, film_grain, pixelate, chromatic_aberration, halftone, mirror, transform_2d, mask, particles), enabled, params }` con validación estricta de rangos, enumerados y tipos por operador.
- `transitionIn?`, `transitionOut?`: `{ type ('none' | 'fade' | 'dissolve' | 'wipeleft' | 'wiperight' | 'slideleft' | 'slideright' | 'slideup' | 'slidedown'), durationSec [0..15] }`.
- `audioFadeInSec?`, `audioFadeOutSec?` (`[0..15]`).
- `audioProcessing?`: `{ pan? [-1..1], highPassHz [0..500], eqLowDb [-12..12], eqMidDb [-12..12], eqHighDb [-12..12], parametricEqBands?[] (hasta 6 bandas { id, enabled, type ('peaking' | 'lowshelf' | 'highshelf'), frequencyHz [20..20000], gainDb [-18..18], q [0.3..10] }), noiseGateEnabled?, noiseGateThresholdDb? [-80..-10], noiseGateRangeDb? [-80..-3], noiseGateAttackMs? [1..100], noiseGateReleaseMs? [20..1000], denoise [0..1], compressorEnabled, compressorThresholdDb [-40..-2], compressorRatio [1.5..12], multibandEnabled?, multibandLowCrossHz? [80..500], multibandHighCrossHz? [1500..8000], multibandLowThresholdDb?/Mid/High [-40..-2], multibandLowRatio?/Mid/High [1.5..12], limiterEnabled, delayEnabled?, delayTimeMs? [20..1000], delayFeedback? [0..0.75], delayMix? [0..1], reverbEnabled?, reverbRoomSize? [0.1..1], reverbDecaySec? [0.2..4], reverbMix? [0..1], normalizeEnabled?, normalizeTargetLufs? [-24..-9], normalizeTruePeakDb? [-3..-0.1], normalizeGainDb? [-24..24], autoDucking, duckingThresholdDb [-50..-4], duckingRatio [1.5..20], duckingAttackMs [1..500], duckingReleaseMs [20..2000] }`.
- `colorCorrection?`: `{ brightness [-1..1], contrast [0..5], saturation [0..5], temperature [-1..1], exposure [-2..2], halftone [0..1], glow [0..1], blur? [0..40], sharpen? [0..3], vignette? [0..1], lift? [-0.5..0.5], gamma? [0.3..3], gain? [0.3..3], lut3d? { name, source ('preset' | 'file'), presetId?, relativePath? ('luts/*.cube'), intensity [0..1] }, proGrading? { enabled, wheels: { lift, gamma, gain, offset { r, g, b, master [-1..1] } }, hdrZones: { enabled, shadowPivot [0.05..0.5], highlightPivot [0.5..0.95], shadows/midtones/highlights { r, g, b [-1..1], exposure [-3..3] } }, curves: { enabled, master/red/green/blue/hueVsHue/hueVsSat/hueVsLum/lumVsSat: { x [0..1], y [0..1] }[] (2..24 puntos con x no decreciente) }, rgbMixer: { enabled, preserveLuminance, rr..bb [-2..2] }, qualifier: { enabled, showMask, invert, hueCenter [0..360], hueWidth [5..180], satMin/satMax/lumMin/lumMax [0..1], softness [0..0.5], hueShiftDeg [-180..180], saturation [0..2.5], brightness [-0.5..0.5], tintR/G/B [-0.5..0.5] }, powerWindow: { enabled, shape ('ellipse' | 'rectangle'), x/y [0..1], width/height [0.05..1], rotationDeg [-180..180], feather [0..0.5], invert, trackLink?: TrackParentingLink }, colorSpace: { enabled, inputSpace/outputSpace ('rec709' | 'srgb' | 'rec2020' | 'aces_cct'), toneMapMode ('clip' | 'soft_rolloff') } } }`. Retrocompatible: `proGrading` es opcional y se omite/inactiva en proyectos previos sin alterar su renderizado.
- `textStyle?`: `{ text, fontFamily ('Sans' | 'Sans Bold' | 'Mono'), fontSize [8..400], color, backgroundColor, backgroundOpacity [0..1], shadow, longShadow?, kineticPreset? ('none' | 'bounce' | 'slide-up' | 'typewriter'), x [0..1], y [0..1], align ('left' | 'center' | 'right') }`.
- `shapeLayer?` (cuando `kind === 'shape'`): `{ blendMode? ('over' | ...), shapes[] ({ id, name, kind ('path' | 'rect' | 'ellipse' | 'polystar' | 'group'), enabled, transform (anchorX/Y, positionX/Y, scaleX/Y, rotationDeg, opacity), rect?, ellipse?, polystar?, path? ({ closed, vertices[] con x/y/inTangentX/Y/outTangentX/Y }), children?[], modifiers[] ('trimPaths' con keyframes Bézier opcionales | 'roundCorners' | 'repeater' | 'mergePaths' ('add'|'subtract'|'intersect'|'exclude')), fill ({ enabled, type ('solid'|'gradient'), color, gradientEndColor?, gradientAngleDeg?, opacity, fillRule ('nonzero'|'evenodd') }), stroke ({ enabled, color, width, opacity, lineCap, lineJoin, miterLimit, dashes?, dashOffset? }) }) }`.
- `adjustment?`: `{ enabled, blendMode ('over' | 'screen' | 'multiply' | 'add' | 'overlay' | 'soft_light' | 'hard_light' | 'difference' | 'color' | 'luminosity'), influenceMode ('all_below' | 'selected' | 'exclude'), targetTrackIds[] (IDs válidos existentes), presetName?, groupId?, groupName?, blurAmount? [0..40], sharpenAmount? [0..3], vignetteAmount? [0..1], glowAmount? [0..1], mask? { enabled, shape ('rectangle' | 'ellipse' | 'bezier'), x [0..1], y [0..1], width [0.05..1], height [0.05..1], rotationDeg? [-3600..3600], feather [0..0.4], invert, points?: MaskBezierPoint[], keyframes?: MaskKeyframe[], trackLink?: TrackParentingLink }, nodeGraph? }`.

### 1.6 Buses de Audio, Motion Tracks, Marcadores, Presets de Ajuste, Estudio 3D y Compositor Nodal
- `audioBuses?[]`: buses de submezcla (`{ id, name, color (#RRGGBB), volume [0..2], pan [-1..1], muted, solo, audioProcessing? }`). Retrocompatible: si el campo se omite, el proyecto funciona directamente hacia el Bus Maestro.
- `motionTracks?[]`: pistas de tracking 2D verificables (`{ id, name, sourceClipId, mode ('point' | 'planar'), referenceTimeSec, referenceBox { x, y, width, height }, referenceQuad?: PlanarQuad, searchRadiusNorm [0.02..0.35], keyframes[] ({ timeSec, x, y, scale, rotationDeg, quad?, homography? (9 números finitos), confidence [0..1], reprojectionErrorPx, inlierRatio? [0..1], isManualAnchor?, status ('ok' | 'degraded' | 'lost'), failureReason? }), quality? ({ frameCount, okFrames, degradedFrames, lostFrames, avgConfidence, minConfidence, avgReprojectionErrorPx, maxReprojectionErrorPx, avgInlierRatio?, segments[] }) }`). Retrocompatible: si el campo se omite, el proyecto se valida y renderiza sin cambios.
- `customAdjustmentPresets?[]`: presets de capa de ajuste guardados en el proyecto (`{ id, name, description?, createdAt, blendMode, opacity [0..1], colorCorrection, mask?, effects[] }`).
- `markers[]`: `{ id, timeSec [0..86400], label, color }`.
- `scene3d`: `{ activeModelSource ('procedural_vehicle' | 'uploaded' | 'image_relief'), modelName, shaderMode ('pbr' | 'cel' | 'specular'), rotationY [-100..100], scale [0.05..20], explodeAmount [0..5], lightIntensity [0..20], outlineWidth [0..1], backgroundHex (#RRGGBB), reliefDepth [0..5], sourceImageMediaId?, transparentBackground?, animRotationSpeedRadPerSec? [-100..100] }`.
- `nodeGraph`: grafo acíclico dirigido (DAG) versión `2.0.0` (`version`, `enabled`, `cacheMemoryLimitMb? [4..2048]`, `nodes[]`, `edges[]`).
  - Cada nodo incluye `id`, `kind` (operador registrado; 22/22 activos incluyendo `particles` y `scene_3d`), `version?`, `label`, `x`, `y`, `enabled?`, `params` y `keyframes?` (`{ id, paramKey, timeSec, value, easing, interpolationIn?, interpolationOut?, tangents? }[]`).
  - Cada enlace incluye `id`, `fromNodeId`, `fromPort`, `toNodeId`, `toPort` (validado contra auto-bucles, ciclos DAG y compatibilidad de los 6 tipos de puerto). `migrateNodeGraph` actualiza grafos antiguos conservando propiedades desconocidas.

---

## 2. Guardado atómico, snapshots, trabajos de exportación y seguridad
1. **Escritura atómica**: toda escritura de proyecto o estado se realiza en `<archivo>.<pid>.<ts>.<rand>.tmp`, fuerza volcado (`fsync`) y renombra atómicamente sobre el destino; ante fallo se elimina el `.tmp` sin dañar el archivo previo.
2. **Snapshots rotativos y recuperación**: cada guardado explícito respalda la versión previa en `backups/snapshots/snap_<ts>_save_<rand>.narrative` (hasta 15 copias rotativas); el autoguardado escribe `backups/autosave.narrative` y genera instantáneas `autosave` cada 60 s; las restauraciones crean previamente un respaldo `pre-restore`. Si `project.narrative` resulta corrupto, el proyecto permanece visible en biblioteca (`isCorruptedMain: true`) si existe un respaldo recuperable.
3. **Trabajos de exportación persistidos**: cada exportación se persiste en `.export_jobs/<jobId>.json` (`queued`, `running`, `verifying`, `completed`, `failed`, `cancelled`, `interrupted`). Ningún temporal `.tmp_<jobId>.*` es accesible por HTTP (`403`) ni se renombra al destino final sin superar la verificación `ffprobe` (tamaño > 0 + pista de vídeo con duración > 0).
4. **Seguridad de rutas y LUTs**: las rutas relativas (`media/`, `luts/`, `proxies/`, `thumbnails/`, `exports/`) se validan sintácticamente (`isSafeProjectRelativePath`) y con `realpath` contra escapes `..` o enlaces simbólicos. Los `.cube` se validan en memoria (`<= 5 MB`, `LUT_3D_SIZE` 2..65) y se reserializan de forma canónica.

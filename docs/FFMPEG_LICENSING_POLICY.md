# Política de Licencias y Distribución de FFmpeg — Narrative Editor

Este documento establece la política técnica y legal de uso de **FFmpeg / FFprobe** dentro del modelo **OpenCommercial** de **Narrative Editor** (núcleo bajo **MPL-2.0**), comparando el **build GPL actual del entorno de desarrollo/CI** frente a un **build LGPL puro para distribución comercial binaria**.

---

## 1. Diagnóstico del entorno actual (Desarrollo / CI)

El binario disponible actualmente en el entorno de ejecución y CI es:

- **Binario detectado**: `ffmpeg 4.4.2-0ubuntu0.22.04.1+esm17` (paquete del sistema Ubuntu 22.04).
- **Flags de licencia presentes**: `--enable-gpl`, `--enable-shared`, `--enable-libx264`, `--enable-libx265`, `--enable-libxvid`, `--enable-libvidstab`, `--enable-frei0r`, `--enable-librubberband`, `--enable-libcdio`.
- **Perfil detectado automáticamente**: `gpl` (verificable en ejecución mediante `detectFfmpegBuildLicenseProfile()` en `src/server/media/ffmpeg/probe.ts`).
- **Forma de integración actual**: Narrative Editor **no enlaza** `libav*` ni distribuye binarios de FFmpeg en este repositorio; invoca el ejecutable `ffmpeg`/`ffprobe` instalado en el `PATH` del sistema como **subproceso CLI independiente** (`child_process.spawn` / `execFile`).

> **Regla crítica de distribución**: Aunque invocar un binario externo ya instalado por el usuario no convierte el código fuente MPL-2.0 de Narrative Editor en GPL, **empaquetar o redistribuir un instalador comercial** (Windows/macOS/Linux) que incluya un binario de FFmpeg compilado con `--enable-gpl` sometería la distribución del conjunto a las obligaciones de **GPL v2/v3** (y con `--enable-nonfree` sería directamente no redistribuible). Por ello, cualquier distribución binaria comercial **DEBE** empaquetar únicamente un **build LGPL v2.1+ puro** (sin `--enable-gpl` y sin `--enable-nonfree`).

---

## 2. Comparativa: Build GPL actual vs. Build LGPL comercial

| Dimensión | Build GPL actual (Ubuntu/CI) | Build LGPL comercial (objetivo distribución) |
| :--- | :--- | :--- |
| Flags de compilación | `--enable-gpl` (+ librerías GPL) | `--disable-gpl` (sin `--enable-gpl`, sin `--enable-nonfree`), `--enable-shared` |
| Licencia efectiva de FFmpeg | **GPL v2 / v3** | **LGPL v2.1+** |
| Apto para empaquetado comercial con módulos propietarios | **No** (obliga a GPL si se redistribuye enlazado/empaquetado como obra combinada) | **Sí**, cumpliendo obligaciones LGPL (enlace dinámico, avisos y oferta de código fuente de FFmpeg) |
| Detección en Narrative Editor | `ffmpegLicenseInfo.profile === 'gpl'` (`lgplCommercialReady: false`) | `ffmpegLicenseInfo.profile === 'lgpl'` (`lgplCommercialReady: true`) |

---

## 3. Qué códecs y filtros se pierden al pasar a un build LGPL

Al eliminar `--enable-gpl`, **dejan de estar disponibles** en FFmpeg los siguientes componentes:

### 3.1 Códecs de vídeo que se pierden (GPL)
| Componente | Uso / Formato | Impacto actual en Narrative Editor |
| :--- | :--- | :--- |
| **`libx264`** | Codificación H.264 por software | **Alto (requiere migración antes de empaquetar en LGPL)**: hoy se usa por defecto en `exportJobs.ts` (`MP4`/`MOV`), `proxies.ts` (generación de proxies) y `thumbnails.ts` (clip de calibración). |
| **`libx265`** | Codificación HEVC / H.265 por software | Bajo (no usado actualmente por el motor). |
| **`libxvid`** | Codificación MPEG-4 Part 2 (Xvid) | Nulo (no usado). |
| **`x264rgb`** | H.264 RGB sin pérdida | Nulo (no usado). |

### 3.2 Filtros y librerías auxiliares que se pierden (GPL)
| Componente | Función | Impacto actual en Narrative Editor |
| :--- | :--- | :--- |
| **`eq` (`vf_eq`)** | Ajuste rápido de brillo, contraste, saturación y gamma | **Medio (requiere sustitución en build LGPL)**: `eq` es un filtro marcado como `gpl` en FFmpeg. Actualmente se utiliza en `src/server/media/ffmpeg/videoFilters.ts` (capas/clips) mientras que el operador nodal `color_grade` en `src/core/operators/registry.ts` ya emplea `lutrgb`/`geq`/`hue` compatibles con LGPL. Para un build LGPL puro, las llamadas residuales a `eq=` deben migrarse a `lutrgb` + `hue` (LGPL). |
| **`vidstabdetect` / `vidstabtransform` (`libvidstab`)** | Estabilización de vídeo 2-pass | Futuro (si se implementa estabilización en fases posteriores, no podrá depender de `libvidstab` en el build LGPL). |
| **`frei0r`** | Plugins de efectos Frei0r | Nulo (no usado). |
| **`postproc` (`pp`, `pp7`, `spp`, `fspp`)** | Posprocesado de bloques MPEG | Nulo (no usado). |
| **`librubberband`** | Time-stretching de audio con preservación de tono | Nulo (hoy se usa `atempo`, que es LGPL). |
| **`libcdio`** | Lectura de CD de audio | Nulo (no usado). |

> **Nota sobre decodificación**: La decodificación de H.264, HEVC, VP8, VP9, AV1 (`libdav1d`), ProRes, PNG, JPEG, WebP, AAC, MP3, Opus, Vorbis, FLAC y WAV **permanece disponible en LGPL**.

---

## 4. Alternativas LGPL y permisivas para distribución comercial

Para mantener exportación, proxies y filtros 100 % operativos sobre un **build LGPL** sin códecs GPL:

| Necesidad | Reemplazo en build LGPL | Licencia | Notas técnicas |
| :--- | :--- | :--- | :--- |
| **Exportación H.264 / MP4 (Windows)** | **`h264_mf`** (Media Foundation nativo de Windows) o **`h264_nvenc` / `h264_qsv` / `h264_amf`** | LGPL + API del SO | Aprovecha hardware/SO sin licencia GPL; revisar acuerdos de patentes H.264 del distribuidor según jurisdicción. |
| **Exportación H.264 por software (fallback)** | **`libopenh264`** (Cisco OpenH264) | BSD 2-Clause | Binario OpenH264 de Cisco o compilación BSD compatible con LGPL. |
| **Exportación abierta libre de regalías (WebM / MP4)** | **`libvpx-vp9` + `libopus`** (ya implementado en `exportJobs.ts` para `WebM`) o **`libsvtav1` / `libaom-av1`** | BSD 3-Clause / AOM | Sin GPL y sin regalías de patentes; ideal como formato principal y para proxies locales (`webm` o `mp4` con AV1/VP9). |
| **Audio en MP4/MOV** | **`aac`** (codificador nativo de FFmpeg) | LGPL v2.1+ | Ya en uso en `exportJobs.ts`, `proxies.ts` y `thumbnails.ts`. |
| **Audio en WebM** | **`libopus`** | BSD 3-Clause | Ya en uso en `exportJobs.ts`. |
| **Filtros de vídeo/audio actuales** | `gblur`, `unsharp`, `vignette`, `geq`, `lutrgb`, `hue`, `lut3d`, `alphamerge`, `overlay`, `blend`, `drawtext` (FreeType), `scale`, `rotate`, `pad`, `fade`, `afade`, `atempo`, `highpass`, `equalizer`, `afftdn`, `acompressor`, `alimiter`, `sidechaincompress`, `amix` | **LGPL v2.1+** (FreeType: FTL/BSD) | Todos son compatibles con LGPL salvo `eq` (ver §3.2). |

---

## 5. Checklist de cumplimiento para distribución binaria comercial (LGPL + MPL-2.0)

Antes de publicar un instalador comercial (Fase B11 — Tauri/Electron o cliente nativo Windows C++20/Qt6):

1. Compilar FFmpeg **sin `--enable-gpl` y sin `--enable-nonfree`**, y **con `--enable-shared`** (bibliotecas dinámicas `.dll`/`.so`/`.dylib`).
2. Sustituir las invocaciones a `libx264` por selección automática de codificador LGPL (`h264_mf` / `libopenh264` / `libvpx-vp9` / `libsvtav1`) y reemplazar el filtro `eq=` por `lutrgb` + `hue` (LGPL) verificando paridad PSNR.
3. Incluir en el instalador:
   - Copia del texto de **MPL-2.0** (`LICENSE`) para el núcleo de Narrative Editor.
   - Copia del texto de **LGPL v2.1** para FFmpeg y enlace al código fuente exacto de la versión de FFmpeg empaquetada (incluyendo parches y flags `./configure`).
   - El inventario generado automáticamente de licencias de terceros (`docs/THIRD_PARTY_LICENSES.md`).
4. Verificar en CI que `checkFfmpegEnvironment().ffmpegLicenseInfo.lgplCommercialReady === true` sobre el artefacto binario destinado a distribución comercial.

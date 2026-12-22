# PRD — Narrative Editor

## 1. Visión del producto
Narrative Editor combina edición audiovisual no destructiva multipista, corrección de color profesional, procesamiento de audio DSP, composición nodal y gráficos en movimiento bajo un modelo **OpenCommercial** (núcleo libre MPL 2.0) preparado para futura asistencia narrativa transparente.

## 2. Principios de diseño
1. **Edición no destructiva estricta**: los archivos originales en `media/` y `luts/` nunca se sobrescriben durante la edición ni se degradan al usar proxies en previsualización.
2. **Eficiencia en 4 GB de RAM**: cachés LRU acotadas, ventana máxima de elementos multimedia activos en el monitor, miniaturas ligeras (`320px`), proxies (`360p/540p/720p`) y límite `-threads 2` en subprocesos FFmpeg.
3. **Honestidad funcional y paridad**: cada parámetro expuesto en los modos *Simple*, *Creador* y *Pro* ejecuta código real tanto en previsualización (`Canvas 2D` + `Web Audio`) como en exportación (`FFmpeg`), bloqueando nodos explícitamente pendientes (`particles`, `scene_3d`).
4. **Independencia de red**: todas las funciones implementadas operan íntegramente en local sin dependencias externas en la nube.

## 3. Capacidades completadas (v0.3.0)
- **Biblioteca y persistencia**: creación, duplicación, borrado confirmado, guardado atómico `.narrative` v1.1.0 (con migración `1.0.x -> 1.1.0`) y recuperación automática.
- **Línea de tiempo multipista ilimitada**: pistas de Video, Audio, Texto, Capas de Ajuste y Marcadores; silencio, ocultación, bloqueo, **Solo**, agrupación, ajuste magnético, corte de silencios, detección de picos rítmicos y Undo/Redo.
- **Composición, efectos y color**: keyframes animados con curvas *easing*, transiciones reales y crossfades A/V, capas de ajuste selectivas/excluyentes con máscaras y modos de fusión, 4 scopes de color en vivo, **LUTs 3D (`.cube`)**, **Halftone**, **Tipografía cinética** (`bounce`, `slide-up`, `typewriter`) y **Sombra larga**.
- **Audio DSP Pro**: paso alto, EQ de 3 bandas, denoise, compresor, limitador, **Auto-Ducking** por sidechain, vúmetro dBFS en vivo y formas de onda extraídas con FFmpeg.
- **Compositor Nodal DAG y Estudio 3D**: grafo acíclico desacoplado con 11 nodos ejecutables en tiempo real y FFmpeg, más Estudio 3D interactivo (`Three.js`) con captura PNG al timeline.
- **Exportación verificada**: `MP4`, `MOV` y `WebM` mediante `ffmpeg` con progreso real, cancelación segura y validación posterior con `ffprobe`.

## 4. Criterios de aceptación medibles
- **Integridad de guardado**: las escrituras usan `.tmp` + `fsync` + `rename`; un fallo intermedio nunca corrompe `project.narrative`.
- **Seguridad de rutas y archivos**: rechazo de traversal (`../`), contención por `realpath`, validación estricta de `.cube` en memoria (<= 5 MB) y validación de esquema antes de persistir o abrir proyectos.
- **Exportación verificable**: todo archivo exportado debe existir, superar 0 bytes y pasar `ffprobe` con stream de video válido.
- **Consumo de memoria**: el proceso Node/Express mantiene baja huella y FFmpeg limita subprocesos a `-threads 2`.


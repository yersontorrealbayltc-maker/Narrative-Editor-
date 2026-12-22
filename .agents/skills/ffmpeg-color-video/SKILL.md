---
name: ffmpeg-color-video
description: Procesamiento de vídeo, transcodificación, aplicación de LUTs (.cube) y conversiones de espacio de color con FFmpeg en Narrative Editor.
upstream: skills.sh/ffmpeg-video-processing
installCli: npx skills find ffmpeg
---

# FFmpeg Video Processing & Color Grading Skill

## Propósito
Guiar la construcción de grafos `-filter_complex` deterministas en FFmpeg 4.4+ para edición básica, corrección de color primaria/secundaria, aplicación de tablas LUT 3D (`.cube`) y manejo formal de espacios de color (`Rec.709`, `sRGB`, `Rec.2020`).

## Reglas de implementación en Narrative Editor
1. **Paridad exacta con Preview**:
   - Toda corrección puntual compleja (Ruedas Primarias + Offset, Ruedas HDR, Curvas RGB/HSL, RGB Mixer, Qualifier HSL y CST) se compila a una tabla LUT 3D `33x33x33` (`.cube`) en `cache/` y se ejecuta en FFmpeg mediante `lut3d=file='...':interp=trilinear`.
   - Evitar filtros heurísticos que difieran en rango (TV vs PC) o coeficientes luma respecto al motor CPU.
2. **Power Windows y máscaras espaciales**:
   - Mezclar la rama con grado (`[graded]`) sobre la rama original (`[base]`) usando una máscara alfa rasterizada exacta (`alphamerge` + `overlay=eof_action=pass`).
   - Limpiar siempre los archivos temporales (`.cube` / `.png`) al finalizar el trabajo de exportación (`tempCacheFiles`).
3. **Metadatos y espacios de color**:
   - Señalizar siempre `-pix_fmt yuv420p` para entrega Rec.709 compatible y etiquetar explícitamente `bt709` o `bt2020nc` cuando se usa CST hacia `Rec.2020`.
4. **Seguridad y estabilidad**:
   - Escapar rutas en filtros (`:` y `'`), validar rutas con `resolveWithinRealpathSync` y no invocar nunca `exec` con shell interpolado.

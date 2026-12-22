---
name: opencv-color-science
description: Análisis técnico de fotogramas, scopes de vídeo (Histograma, Waveform, RGB Parade, Vectorscopio), detección de clipping, auto balance de blancos y generación programática de LUTs .cube.
upstream: skills.sh/opencv-color-science
installCli: npx skills find color-grading
---

# OpenCV / Color Science Technical Analysis Skill

## Capacidades técnicas cubiertas en Narrative Editor
1. **Análisis cuantitativo de fotogramas (`src/core/color/frameAnalysis.ts`)**:
   - Histograma RGB de 64–256 contenedores.
   - Luminancia media Rec.709 (`0.2126 R + 0.7152 G + 0.0722 B`).
   - **Detección de clipping**: porcentaje exacto de píxeles aplastados en negros (`<= 2/255`) y recortados en altas luces (`>= 253/255`).
   - **Auto Balance de Blancos (Gray World / White-Patch robusto)**: calcula un desplazamiento compensatorio seguro (`offset.r/g/b`) ignorando píxeles recortados.
2. **Scopes de ingeniería en tiempo real (`src/client/components/preview/colorScopes.ts`)**:
   - **Histograma RGB**: distribución tonal con rejilla 25/50/75 %.
   - **Luma Waveform (0–100 IRE)**: distribución espacial horizontal de luminancia con líneas de referencia 0/25/50/75/100 IRE.
   - **RGB Parade**: separación horizontal R, G y B para equilibrar dominantes cromáticas en sombras y altas luces.
   - **Vectorscopio (Cb/Cr Rec.709)**: incluye línea de referencia de tono de piel (**I-line / Skin Tone Line**) y dianas de calibración (R, Mg, B, Cy, G, Yl).
3. **Generación programática de LUTs `.cube`**:
   - Muestreo uniforme en malla `N x N x N` (orden estándar R rápido → G → B lento) y serialización Adobe `.cube` válida para interoperabilidad con herramientas externas.

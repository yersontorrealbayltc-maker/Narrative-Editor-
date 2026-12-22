---
name: remotion-programmatic-video
description: Composición audiovisual programática determinista basada en React/TypeScript para títulos, transiciones, vistas comparativas y renderizado reproducible cuadro a cuadro.
upstream: skills.sh/remotion-programmatic-video
installCli: npx skills find remotion
---

# Remotion / Programmatic Video Composition Skill

## Principios aplicados a Narrative Editor
1. **Determinismo puro por timestamp (`t`)**:
   - Todo estado visual (transformaciones, keyframes, máscaras, Power Windows, color grading y tipografía cinética) se evalúa como función pura de `(project, playheadSec)`, sin depender de mutaciones acumulativas entre fotogramas.
2. **Composición declarativa y previsualización confiable**:
   - El visor Canvas 2D y los controles interactivos de React (ruedas cromáticas, editor de curvas SVG, scopes en vivo y comparación A/B) leen exactamente el mismo estado del modelo `.narrative`.
3. **Paridad de renderizado**:
   - Cualquier composición visual interactiva debe tener correspondencia verificable mediante métricas PSNR frente al motor de exportación FFmpeg.

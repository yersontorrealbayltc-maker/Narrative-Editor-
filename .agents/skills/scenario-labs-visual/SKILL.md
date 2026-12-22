---
name: scenario-labs-visual
description: Consistencia visual, looks estéticos reproducibles y gestión de paletas de color entre escenas en proyectos multimedia.
upstream: scenario-labs/skills
installCli: npx skills add scenario-labs/skills
---

# Scenario Labs Visual Consistency & Look Management Skill

## Enfoque en Narrative Editor
Complementa `scenario-labs-audio` aportando disciplina para mantener coherencia visual entre múltiples clips, capas de ajuste y recursos generados o importados:

1. **Separación entre corrección técnica y look creativo**:
   - Corregir primero exposición, balance de blancos y contraste técnico por clip (Primarias / Offset / Auto-WB).
   - Aplicar looks estilísticos (LUTs 3D `.cube`, Curvas HSL o RGB Mixer) sobre capas de ajuste o presets guardables para uniformidad entre planos.
2. **Validación por scopes**:
   - Verificar que el tono de piel caiga sobre la línea *I-line* del vectorscopio y que el nivel de negros sea consistente entre planos consecutivos.
3. **Intercambio portable**:
   - Exportar el look maestro en formato `.cube` `33x33x33` para garantizar idéntico resultado visual en otros motores (Unreal, Unity, DaVinci Resolve o FFmpeg).

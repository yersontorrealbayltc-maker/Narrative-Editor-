---
name: davinci-resolve-automation
description: Arquitectura de orden de nodos de etalonaje, gestión de color CST/ACES, Power Windows, Qualifiers y automatización de LUTs al estilo DaVinci Resolve.
upstream: skills.sh/davinci-resolve-automation
installCli: npx skills find color-grading
---

# DaVinci Resolve Color Grading & Pipeline Automation Skill

## Orden canónico de procesamiento de color
En etalonaje profesional no destructivo, el orden de operaciones importa para preservar rango dinámico y evitar artefactos de cuantización:

1. **Input Color Space Transform (CST)**: convierte la entrada (`Rec.709`, `sRGB`, `Rec.2020`, `ACEScct`) al espacio de trabajo lineal/normalizado.
2. **Primarias (Lift / Gamma / Gain / Offset)**: balance global de sombras, medios, altas luces y desplazamiento uniforme (`Offset`, equivalente a exposición lineal/impresora de luz).
3. **Ruedas HDR por zonas tonales**: ajuste fino separado de `Shadows`, `Midtones` y `Highlights` con transiciones *smoothstep* sin bandas.
4. **Curvas RGB y Luma**: contraste en S y balance por canal mediante interpolación cúbica monótona (Fritsch-Carlson, cero *overshoot*).
5. **RGB Mixer (3×3)**: modelado de paleta cromática y conversión monocroma ponderada con preservación opcional de luminancia.
6. **Curvas Hue/Sat/Lum**: control selectivo (`Hue vs Hue`, `Hue vs Sat`, `Hue vs Lum`, `Lum vs Sat`) para tonos de piel, cielos y follaje.
7. **Qualifier HSL secundario**: aislamiento preciso de un rango de tono/saturación/luminancia con suavizado y vista de máscara (`Highlight`) para corrección localizada.
8. **Output CST + LUT 3D creativa**: mapeo al espacio de salida objetivo (`Rec.709 Gamma 2.4` por defecto) con *soft roll-off* de altas luces antes del recorte final.
9. **Power Windows**: acotación espacial (elipse/rectángulo rotado con `feather` e `invert`) para guiar la mirada sin afectar el resto del encuadre.

## Buenas prácticas de automatización
- Exportar cualquier grado completo como archivo Adobe `.cube` `33x33x33` reutilizable en DaVinci Resolve, Premiere Pro o FFmpeg.
- Mantener separación estricta entre el estado serializable en `.narrative` y los artefactos cacheados.

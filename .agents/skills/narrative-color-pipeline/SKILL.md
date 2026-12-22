---
name: narrative-color-pipeline
description: Estándar interno de gestión de color de Narrative Editor (Rec. 709 Gamma 2.4, exposición, protección de clipping y criterios de paridad PSNR en exportación).
upstream: narrative-editor/internal-standard
---

# Narrative Editor — Estándar Oficial de Color (Rec. 709 Gamma 2.4)

## 1. Espacio de color objetivo por defecto
- **Espacio de entrega web/broadcast estándar**: **ITU-R BT.709 (Rec. 709)** con punto blanco **D65** y curva electro-óptica de referencia **Gamma 2.4** (compatible con sRGB en navegadores).
- **Espacios soportados en Transformación Formal (CST)**:
  - `rec709`: Rec. 709 / Gamma 2.4 (estándar principal de exportación).
  - `srgb`: IEC 61966-2-1 sRGB (gráficos, capturas de pantalla e imágenes web).
  - `rec2020`: ITU-R BT.2020 gamut amplio (conversión bidireccional Rec.2020 ↔ Rec.709 con compresión suave de gamut).
  - `aces_cct`: ACEScct (AP1 logarítmico con *toe* suave para etalonaje cinematográfico).

## 2. Estándares de exposición y rango seguro
- **Tonos medios / piel**: objetivo 45–68 IRE en Luma Waveform; saturación alineada a la *I-line* en Vectorscopio.
- **Protección de altas luces y sombras**: mantener clipping de blancos (`>= 253/255`) y negros (`<= 2/255`) por debajo del **2 %** del área del fotograma salvo intención creativa explícita.
- **Compresión suave (*Soft Roll-off*)**: al transformar desde espacios amplios (`Rec.2020`, `ACEScct`) o elevar `Gain`/`Offset`, emplear compresión suave en altas luces para evitar saltos cromáticos bruscos.

## 3. Estándares de exportación y paridad
- Toda corrección de Fase B5 debe ser **100 % no destructiva** en `.narrative` `1.1.0` y verificarse con pruebas reales CPU ↔ FFmpeg exigiendo **PSNR >= 32 dB** (y típicamente > 38 dB) en exportación MP4/PNG.
- El usuario puede exportar cualquier grado activo como LUT 3D `.cube` `33x33x33` y probar antes/después instantáneamente con la comparación A/B (Split / Bypass / Lado a Lado).

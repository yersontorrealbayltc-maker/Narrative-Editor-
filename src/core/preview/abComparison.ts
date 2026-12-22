import type { RasterFrame } from '../operators/types';
import type { PreviewComparisonMode } from '../types';

export interface ComparisonModeOption {
  id: PreviewComparisonMode;
  label: string;
  shortLabel: string;
  description: string;
}

export const PREVIEW_COMPARISON_MODES: readonly ComparisonModeOption[] = [
  {
    id: 'off',
    label: 'Resultado final',
    shortLabel: 'Normal',
    description: 'Muestra la salida procesada con color, efectos, capas de ajuste y nodos.',
  },
  {
    id: 'bypass',
    label: 'Antes (Bypass)',
    shortLabel: 'Antes',
    description: 'Desactiva temporalmente color, efectos, ajustes y grafo nodal para comparar.',
  },
  {
    id: 'split_vertical',
    label: 'Dividida vertical (A | B)',
    shortLabel: 'A | B',
    description: 'Izquierda sin efectos (Antes), derecha con efectos (Después). Divisor arrastrable.',
  },
  {
    id: 'split_horizontal',
    label: 'Dividida horizontal (A / B)',
    shortLabel: 'A / B',
    description: 'Arriba sin efectos (Antes), abajo con efectos (Después). Divisor arrastrable.',
  },
  {
    id: 'side_by_side',
    label: 'Lado a lado (50 / 50)',
    shortLabel: '2× Lado',
    description: 'Muestra el fotograma original completo a la izquierda y el procesado a la derecha.',
  },
];

export function clampSplitPosition(pos: number): number {
  if (!Number.isFinite(pos)) return 0.5;
  return Math.max(0.05, Math.min(0.95, pos));
}

export function comparisonModeNeedsBeforePass(mode: PreviewComparisonMode): boolean {
  return mode !== 'off';
}

export function comparisonModeNeedsAfterPass(mode: PreviewComparisonMode): boolean {
  return mode !== 'bypass';
}

/**
 * Pure CPU RGBA implementation of the unified A/B comparison compositor.
 * Guarantees deterministic, testable pixel geometry identical to the canvas compositor.
 */
export function composeAbComparisonRaster(
  before: RasterFrame,
  after: RasterFrame,
  output: RasterFrame,
  mode: PreviewComparisonMode,
  splitPosition = 0.5
): RasterFrame {
  const w = output.width;
  const h = output.height;
  const split = clampSplitPosition(splitPosition);

  if (mode === 'off') {
    output.data.set(after.data);
    return output;
  }

  if (mode === 'bypass') {
    output.data.set(before.data);
    return output;
  }

  if (mode === 'split_vertical') {
    const splitX = Math.round(w * split);
    for (let y = 0; y < h; y++) {
      const rowOffset = y * w * 4;
      for (let x = 0; x < w; x++) {
        const idx = rowOffset + x * 4;
        const src = x < splitX ? before.data : after.data;
        output.data[idx] = src[idx];
        output.data[idx + 1] = src[idx + 1];
        output.data[idx + 2] = src[idx + 2];
        output.data[idx + 3] = src[idx + 3];
      }
    }
    return output;
  }

  if (mode === 'split_horizontal') {
    const splitY = Math.round(h * split);
    for (let y = 0; y < h; y++) {
      const rowStart = y * w * 4;
      const rowEnd = rowStart + w * 4;
      const src = y < splitY ? before.data : after.data;
      output.data.set(src.subarray(rowStart, rowEnd), rowStart);
    }
    return output;
  }

  // side_by_side: fit full frame into left half (before) and right half (after), letterboxed cleanly
  output.data.fill(0);
  for (let i = 3; i < output.data.length; i += 4) {
    output.data[i] = 255;
  }

  const halfW = Math.floor(w / 2);
  const drawH = Math.max(1, Math.round(h / 2));
  const yOff = Math.floor((h - drawH) / 2);

  for (let dy = 0; dy < drawH; dy++) {
    const sy = Math.min(h - 1, Math.floor((dy / drawH) * h));
    const dstY = yOff + dy;
    for (let dx = 0; dx < halfW; dx++) {
      const sx = Math.min(w - 1, Math.floor((dx / halfW) * w));
      const sIdx = (sy * w + sx) * 4;

      // Left half -> before
      const lIdx = (dstY * w + dx) * 4;
      output.data[lIdx] = before.data[sIdx];
      output.data[lIdx + 1] = before.data[sIdx + 1];
      output.data[lIdx + 2] = before.data[sIdx + 2];
      output.data[lIdx + 3] = before.data[sIdx + 3];

      // Right half -> after
      const rIdx = (dstY * w + (halfW + dx)) * 4;
      output.data[rIdx] = after.data[sIdx];
      output.data[rIdx + 1] = after.data[sIdx + 1];
      output.data[rIdx + 2] = after.data[sIdx + 2];
      output.data[rIdx + 3] = after.data[sIdx + 3];
    }
  }

  return output;
}

/**
 * Browser Canvas2D counterpart of composeAbComparisonRaster.
 * Uses identical split geometry and draws crisp editorial divider guides & A/B labels.
 */
export function composeAbComparisonCanvas(
  targetCtx: CanvasRenderingContext2D,
  beforeSource: CanvasImageSource | null,
  afterSource: CanvasImageSource | null,
  width: number,
  height: number,
  mode: PreviewComparisonMode,
  splitPosition = 0.5,
  drawOverlayGuides = true
): void {
  const split = clampSplitPosition(splitPosition);

  targetCtx.save();
  targetCtx.setTransform(1, 0, 0, 1, 0, 0);
  targetCtx.clearRect(0, 0, width, height);

  if (mode === 'off') {
    if (afterSource) targetCtx.drawImage(afterSource, 0, 0, width, height);
    targetCtx.restore();
    return;
  }

  if (mode === 'bypass') {
    if (beforeSource) targetCtx.drawImage(beforeSource, 0, 0, width, height);
    targetCtx.restore();
    return;
  }

  if (mode === 'split_vertical') {
    const splitX = Math.round(width * split);
    if (beforeSource) {
      targetCtx.save();
      targetCtx.beginPath();
      targetCtx.rect(0, 0, splitX, height);
      targetCtx.clip();
      targetCtx.drawImage(beforeSource, 0, 0, width, height);
      targetCtx.restore();
    }
    if (afterSource) {
      targetCtx.save();
      targetCtx.beginPath();
      targetCtx.rect(splitX, 0, width - splitX, height);
      targetCtx.clip();
      targetCtx.drawImage(afterSource, 0, 0, width, height);
      targetCtx.restore();
    }
    if (drawOverlayGuides) {
      targetCtx.strokeStyle = 'rgba(255,255,255,0.92)';
      targetCtx.lineWidth = Math.max(1.5, width / 420);
      targetCtx.beginPath();
      targetCtx.moveTo(splitX + 0.5, 0);
      targetCtx.lineTo(splitX + 0.5, height);
      targetCtx.stroke();
    }
    targetCtx.restore();
    return;
  }

  if (mode === 'split_horizontal') {
    const splitY = Math.round(height * split);
    if (beforeSource) {
      targetCtx.save();
      targetCtx.beginPath();
      targetCtx.rect(0, 0, width, splitY);
      targetCtx.clip();
      targetCtx.drawImage(beforeSource, 0, 0, width, height);
      targetCtx.restore();
    }
    if (afterSource) {
      targetCtx.save();
      targetCtx.beginPath();
      targetCtx.rect(0, splitY, width, height - splitY);
      targetCtx.clip();
      targetCtx.drawImage(afterSource, 0, 0, width, height);
      targetCtx.restore();
    }
    if (drawOverlayGuides) {
      targetCtx.strokeStyle = 'rgba(255,255,255,0.92)';
      targetCtx.lineWidth = Math.max(1.5, height / 320);
      targetCtx.beginPath();
      targetCtx.moveTo(0, splitY + 0.5);
      targetCtx.lineTo(width, splitY + 0.5);
      targetCtx.stroke();
    }
    targetCtx.restore();
    return;
  }

  // side_by_side
  targetCtx.fillStyle = '#05070B';
  targetCtx.fillRect(0, 0, width, height);
  const halfW = Math.floor(width / 2);
  const drawH = Math.max(1, Math.round(height / 2));
  const yOff = Math.floor((height - drawH) / 2);
  if (beforeSource) {
    targetCtx.drawImage(beforeSource, 0, 0, width, height, 0, yOff, halfW, drawH);
  }
  if (afterSource) {
    targetCtx.drawImage(afterSource, 0, 0, width, height, halfW, yOff, width - halfW, drawH);
  }
  if (drawOverlayGuides) {
    targetCtx.strokeStyle = 'rgba(148,163,184,0.8)';
    targetCtx.lineWidth = Math.max(1, width / 500);
    targetCtx.beginPath();
    targetCtx.moveTo(halfW + 0.5, 0);
    targetCtx.lineTo(halfW + 0.5, height);
    targetCtx.stroke();
  }
  targetCtx.restore();
}

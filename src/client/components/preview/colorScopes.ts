export type ColorScopeMode = 'histogram' | 'waveform' | 'parade' | 'vectorscope';

interface VectorTarget {
  label: string;
  r: number;
  g: number;
  b: number;
  color: string;
}

// 75% Rec.709 color bar calibration targets
const REC709_VECTOR_TARGETS: VectorTarget[] = [
  { label: 'R', r: 191, g: 0, b: 0, color: '#ef4444' },
  { label: 'Mg', r: 191, g: 0, b: 191, color: '#e879f9' },
  { label: 'B', r: 0, g: 0, b: 191, color: '#3b82f6' },
  { label: 'Cy', r: 0, g: 191, b: 191, color: '#22d3ee' },
  { label: 'G', r: 0, g: 191, b: 0, color: '#22c55e' },
  { label: 'Yl', r: 191, g: 191, b: 0, color: '#facc15' },
];

function rgbToRec709CbCr(r: number, g: number, b: number): [number, number] {
  // Rec.709 Pb/Pr normalized to [-1, 1] (scaled by 2 so full-chroma hits ~1.0 radius)
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const y = 0.2126 * rn + 0.7152 * gn + 0.0722 * bn;
  const cb = ((bn - y) / 1.8556) * 2;
  const cr = ((rn - y) / 1.5748) * 2;
  return [cb, cr];
}

export function renderColorScope(
  scopeCanvas: HTMLCanvasElement,
  imgData: Uint8ClampedArray,
  renderWidth: number,
  renderHeight: number,
  scopeMode: ColorScopeMode
): void {
  const sCtx = scopeCanvas.getContext('2d');
  if (!sCtx) return;

  const sw = scopeCanvas.width;
  const sh = scopeCanvas.height;

  sCtx.fillStyle = '#080A0E';
  sCtx.fillRect(0, 0, sw, sh);

  if (scopeMode === 'histogram') {
    // Vertical 25 / 50 / 75% markers
    sCtx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    sCtx.lineWidth = 1;
    for (const frac of [0.25, 0.5, 0.75]) {
      const x = Math.round(sw * frac) + 0.5;
      sCtx.beginPath();
      sCtx.moveTo(x, 0);
      sCtx.lineTo(x, sh);
      sCtx.stroke();
      const y = Math.round(sh * frac) + 0.5;
      sCtx.beginPath();
      sCtx.moveTo(0, y);
      sCtx.lineTo(sw, y);
      sCtx.stroke();
    }

    const binsR = new Uint32Array(64);
    const binsG = new Uint32Array(64);
    const binsB = new Uint32Array(64);
    const binsY = new Uint32Array(64);
    const step = Math.max(1, Math.floor((renderWidth * renderHeight) / 24000));
    let maxBin = 1;
    for (let p = 0; p < renderWidth * renderHeight; p += step) {
      const i = p * 4;
      const r = imgData[i];
      const g = imgData[i + 1];
      const b = imgData[i + 2];
      const y = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
      binsR[r >> 2]++;
      binsG[g >> 2]++;
      binsB[b >> 2]++;
      binsY[Math.min(63, y >> 2)]++;
      maxBin = Math.max(maxBin, binsR[r >> 2], binsG[g >> 2], binsB[b >> 2], binsY[Math.min(63, y >> 2)]);
    }

    const drawChannel = (bins: Uint32Array, stroke: string, fill: string) => {
      sCtx.beginPath();
      sCtx.moveTo(0, sh - 2);
      for (let i = 0; i < 64; i++) {
        const x = (i / 63) * sw;
        const y = sh - 2 - (bins[i] / maxBin) * (sh - 8);
        sCtx.lineTo(x, y);
      }
      sCtx.lineTo(sw, sh - 2);
      sCtx.closePath();
      sCtx.fillStyle = fill;
      sCtx.fill();

      sCtx.beginPath();
      sCtx.strokeStyle = stroke;
      sCtx.lineWidth = 1.4;
      for (let i = 0; i < 64; i++) {
        const x = (i / 63) * sw;
        const y = sh - 2 - (bins[i] / maxBin) * (sh - 8);
        if (i === 0) sCtx.moveTo(x, y);
        else sCtx.lineTo(x, y);
      }
      sCtx.stroke();
    };

    drawChannel(binsY, 'rgba(226, 232, 240, 0.45)', 'rgba(226, 232, 240, 0.08)');
    drawChannel(binsR, 'rgba(239, 68, 68, 0.85)', 'rgba(239, 68, 68, 0.14)');
    drawChannel(binsG, 'rgba(34, 197, 94, 0.85)', 'rgba(34, 197, 94, 0.14)');
    drawChannel(binsB, 'rgba(59, 130, 246, 0.85)', 'rgba(59, 130, 246, 0.14)');
  } else if (scopeMode === 'waveform' || scopeMode === 'parade') {
    const padTop = 8;
    const padBot = 8;
    const usableH = Math.max(10, sh - padTop - padBot);

    // IRE 0 / 25 / 50 / 75 / 100 graticule lines + numeric labels
    sCtx.font = '8px ui-monospace, SFMono-Regular, monospace';
    sCtx.textBaseline = 'middle';
    const ireLevels = [100, 75, 50, 25, 0];
    for (const ire of ireLevels) {
      const frac = 1 - ire / 100;
      const y = Math.round(padTop + frac * usableH) + 0.5;
      sCtx.strokeStyle =
        ire === 0 || ire === 100
          ? 'rgba(248, 113, 113, 0.25)'
          : 'rgba(148, 163, 184, 0.16)';
      sCtx.lineWidth = 1;
      sCtx.beginPath();
      sCtx.moveTo(0, y);
      sCtx.lineTo(sw, y);
      sCtx.stroke();

      sCtx.fillStyle = 'rgba(148, 163, 184, 0.55)';
      sCtx.fillText(String(ire), 2, y - 4);
    }

    if (scopeMode === 'waveform') {
      const stepX = Math.max(1, Math.floor(renderWidth / sw));
      const stepY = Math.max(1, Math.floor(renderHeight / 80));
      sCtx.fillStyle = 'rgba(110, 231, 183, 0.3)';
      for (let x = 0; x < renderWidth; x += stepX) {
        const sx = Math.min(sw - 1, Math.floor((x / renderWidth) * sw));
        for (let y = 0; y < renderHeight; y += stepY) {
          const idx = (y * renderWidth + x) * 4;
          const luma = 0.2126 * imgData[idx] + 0.7152 * imgData[idx + 1] + 0.0722 * imgData[idx + 2];
          const sy = padTop + (1 - luma / 255) * usableH;
          sCtx.fillRect(sx, sy, 1.5, 1.5);
        }
      }
    } else {
      const thirdW = Math.floor(sw / 3);
      const stepX = Math.max(1, Math.floor(renderWidth / Math.max(1, thirdW)));
      const stepY = Math.max(1, Math.floor(renderHeight / 80));
      const colors = [
        'rgba(239, 68, 68, 0.36)',
        'rgba(34, 197, 94, 0.36)',
        'rgba(59, 130, 246, 0.36)',
      ];
      // Subtle dividers between R | G | B columns
      sCtx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
      for (let c = 1; c < 3; c++) {
        const dx = c * thirdW + 0.5;
        sCtx.beginPath();
        sCtx.moveTo(dx, 0);
        sCtx.lineTo(dx, sh);
        sCtx.stroke();
      }
      for (let c = 0; c < 3; c++) {
        sCtx.fillStyle = colors[c];
        const baseX = c * thirdW;
        for (let x = 0; x < renderWidth; x += stepX) {
          const sx = baseX + Math.min(thirdW - 2, Math.floor((x / renderWidth) * thirdW));
          for (let y = 0; y < renderHeight; y += stepY) {
            const idx = (y * renderWidth + x) * 4;
            const val = imgData[idx + c];
            const sy = padTop + (1 - val / 255) * usableH;
            sCtx.fillRect(sx, sy, 1.5, 1.5);
          }
        }
      }
    }
  } else {
    // Vectorscope (Rec.709 Cb horizontal, Cr vertical) + Skin Tone I-line + 75% targets
    const cx = sw / 2;
    const cy = sh / 2;
    const radius = Math.min(sw, sh) * 0.44;

    sCtx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
    sCtx.lineWidth = 1;
    sCtx.beginPath();
    sCtx.arc(cx, cy, radius, 0, Math.PI * 2);
    sCtx.stroke();

    sCtx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
    sCtx.beginPath();
    sCtx.arc(cx, cy, radius * 0.5, 0, Math.PI * 2);
    sCtx.stroke();

    sCtx.beginPath();
    sCtx.moveTo(cx - radius, cy);
    sCtx.lineTo(cx + radius, cy);
    sCtx.moveTo(cx, cy - radius);
    sCtx.lineTo(cx, cy + radius);
    sCtx.stroke();

    // Skin tone I-line (standard ~123 deg in Cb/Cr polar coordinates)
    const iLineAngleRad = (123 * Math.PI) / 180;
    sCtx.save();
    sCtx.strokeStyle = 'rgba(251, 191, 36, 0.55)';
    sCtx.setLineDash([3, 2]);
    sCtx.beginPath();
    sCtx.moveTo(cx, cy);
    sCtx.lineTo(cx + Math.cos(iLineAngleRad) * radius, cy - Math.sin(iLineAngleRad) * radius);
    sCtx.stroke();
    sCtx.restore();

    // 75% Rec.709 target markers
    sCtx.font = '8px ui-monospace, SFMono-Regular, monospace';
    sCtx.textAlign = 'center';
    sCtx.textBaseline = 'middle';
    for (const t of REC709_VECTOR_TARGETS) {
      const [cb, cr] = rgbToRec709CbCr(t.r, t.g, t.b);
      const tx = cx + cb * radius;
      const ty = cy - cr * radius;
      sCtx.strokeStyle = t.color;
      sCtx.lineWidth = 1;
      sCtx.strokeRect(tx - 3, ty - 3, 6, 6);
      sCtx.fillStyle = t.color;
      sCtx.fillText(t.label, tx, ty - 7);
    }

    const stepPx = Math.max(2, Math.floor((renderWidth * renderHeight) / 4800));
    for (let p = 0; p < renderWidth * renderHeight; p += stepPx) {
      const idx = p * 4;
      const r = imgData[idx];
      const g = imgData[idx + 1];
      const b = imgData[idx + 2];
      const [cb, cr] = rgbToRec709CbCr(r, g, b);
      const vx = cx + cb * radius;
      const vy = cy - cr * radius;
      sCtx.fillStyle = `rgba(${r},${g},${b},0.65)`;
      sCtx.fillRect(vx, vy, 1.5, 1.5);
    }
  }
}

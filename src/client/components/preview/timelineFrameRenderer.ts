import type { CubeLut3D } from '../../../core/color/cubeLut';
import { hasActiveProColorGrading } from '../../../core/color/proColorGrading';
import {
  computeFitDimensions,
  doesAdjustmentAffectTrack,
  evaluateClipParityState,
  getActiveClipsAtTime,
  type EvaluatedParityColor,
} from '../../../core/editing/evaluation';
import { renderShapeLayerFrame } from '../../../core/mograph';
import { resolveTrackedClipTransform } from '../../../core/tracking';
import type {
  Lut3DConfig,
  MediaAsset,
  MotionTrack,
  NarrativeProject,
  TimelineClip,
  TimelineTrack,
} from '../../../core/types';
import {
  applyBlendedLayerToCanvas,
  applyCubeLutToCanvas,
  applyEffectsChainToCanvas,
  applyGlowToCanvas,
  applyHalftoneToCanvas,
  applyLayerMaskToCanvas,
  applyLiftGammaGainToCanvas,
  applyProColorGradingToCanvas,
  applySharpenToCanvas,
  applyVignetteToCanvas,
  type CanvasCompositor,
  type MediaSourceLookup,
} from '../../compositor/canvasCompositor';

export function applyParityEffectsToCanvas(
  canvas: HTMLCanvasElement,
  scratchCanvas: HTMLCanvasElement,
  cc: EvaluatedParityColor | null,
  resolveLut?: (lut?: Lut3DConfig) => CubeLut3D | null,
  trackingContext?: { timelineSec: number; motionTracks?: readonly MotionTrack[] }
): void {
  if (!cc) return;
  applyLiftGammaGainToCanvas(canvas, cc.lift, cc.gamma, cc.gain);
  if (cc.proGrading && hasActiveProColorGrading(cc.proGrading)) {
    applyProColorGradingToCanvas(canvas, cc.proGrading, {
      allowShowQualifierMask: true,
      timelineSec: trackingContext?.timelineSec,
      motionTracks: trackingContext?.motionTracks,
    });
  }
  if (cc.lut3d && cc.lut3d.intensity > 0.01 && resolveLut) {
    const cube = resolveLut(cc.lut3d);
    if (cube) {
      applyCubeLutToCanvas(canvas, cube, cc.lut3d.intensity);
    }
  }
  if (cc.sharpen > 0.02) {
    applySharpenToCanvas(canvas, cc.sharpen);
  }
  if (cc.glow > 0.01) {
    applyGlowToCanvas(canvas, scratchCanvas, cc.glow, 12);
  }
  if (cc.vignette > 0.01) {
    applyVignetteToCanvas(canvas, cc.vignette);
  }
  if (cc.halftone > 0.01) {
    applyHalftoneToCanvas(canvas, cc.halftone, 8);
  }
}

export function buildCssFilterForColor(cc: EvaluatedParityColor | null): string {
  if (!cc) return 'none';
  const brightPct = Math.round((1 + cc.effectiveBrightness) * 100);
  const contrastPct = Math.round(cc.contrast * 100);
  const satPct = Math.round(cc.saturation * 100);
  const hueDeg = Math.round(cc.temperature * -14);
  const blurPart = cc.blur > 0.1 ? ` blur(${cc.blur.toFixed(1)}px)` : '';
  return `brightness(${brightPct}%) contrast(${contrastPct}%) saturate(${satPct}%) hue-rotate(${hueDeg}deg)${blurPart}`;
}

export function hasAnyVisualEffect(cc: EvaluatedParityColor | null): boolean {
  if (!cc) return false;
  return (
    Math.abs(cc.effectiveBrightness) > 0.005 ||
    Math.abs(cc.contrast - 1) > 0.005 ||
    Math.abs(cc.saturation - 1) > 0.005 ||
    Math.abs(cc.temperature) > 0.005 ||
    Math.abs(cc.lift) > 0.005 ||
    Math.abs(cc.gamma - 1) > 0.005 ||
    Math.abs(cc.gain - 1) > 0.005 ||
    cc.blur > 0.1 ||
    cc.sharpen > 0.02 ||
    cc.vignette > 0.01 ||
    cc.glow > 0.01 ||
    cc.halftone > 0.01 ||
    Boolean(cc.lut3d && cc.lut3d.intensity > 0.01) ||
    Boolean(cc.proGrading && hasActiveProColorGrading(cc.proGrading))
  );
}

export interface TimelineFrameRenderOptions {
  project: NarrativeProject;
  playheadSec: number;
  scaleFactor: number;
  bypassEffects: boolean;
  activeItems: ReturnType<typeof getActiveClipsAtTime>;
  selectiveAdjustments: Array<{ clip: TimelineClip; track: TimelineTrack }>;
  assetMap: Map<string, MediaAsset>;
  compositor: CanvasCompositor;
  clipScratch: HTMLCanvasElement;
  adjScratch: HTMLCanvasElement;
  getVideoElement: (clipId: string) => HTMLVideoElement | undefined;
  getImageElement: (assetId: string) => HTMLImageElement | undefined;
  resolveMediaSource: (mediaId: string) => MediaSourceLookup | null;
  resolveCubeLut: (lut?: Lut3DConfig) => CubeLut3D | null;
  signal: AbortSignal;
}

export function renderTimelineFrameToCanvas(
  targetCtx: CanvasRenderingContext2D,
  w: number,
  h: number,
  opts: TimelineFrameRenderOptions
): void {
  const {
    project,
    playheadSec,
    scaleFactor,
    bypassEffects,
    activeItems,
    selectiveAdjustments,
    assetMap,
    compositor,
    clipScratch,
    adjScratch,
    getVideoElement,
    getImageElement,
    resolveMediaSource,
    resolveCubeLut,
    signal,
  } = opts;

  targetCtx.save();
  targetCtx.setTransform(1, 0, 0, 1, 0, 0);
  targetCtx.fillStyle = project.settings.backgroundColor || '#000000';
  targetCtx.fillRect(0, 0, w, h);

  const drawTransformedMedia = (
    source: CanvasImageSource,
    srcW: number,
    srcH: number,
    clipObj: TimelineClip,
    clipTrack: TimelineTrack,
    parity: ReturnType<typeof evaluateClipParityState>
  ) => {
    if (srcW <= 0 || srcH <= 0 || !parity.isVisuallyVisible) return;
    const resolvedTransform = resolveTrackedClipTransform(
      parity.transform,
      clipObj.transformTrackLink,
      project.motionTracks,
      playheadSec
    );
    const { drawW, drawH, evenW, evenH } = computeFitDimensions(
      srcW,
      srcH,
      w,
      h,
      resolvedTransform.scale
    );

    const matchingSelectives = !bypassEffects
      ? selectiveAdjustments.filter((adj) =>
          doesAdjustmentAffectTrack(adj.clip, adj.track.order, clipTrack)
        )
      : [];

    const hasEnabledClipEffects = clipObj.effects.some((e) => e.enabled);
    const hasClipMask = Boolean(clipObj.mask?.enabled);
    const needsOffscreenEffects =
      !bypassEffects &&
      (hasAnyVisualEffect(parity.colorCorrection) ||
        hasEnabledClipEffects ||
        hasClipMask ||
        matchingSelectives.length > 0);

    const cx =
      w / 2 +
      resolvedTransform.x * (w / 2) +
      parity.transition.slideShiftXNorm * w;
    const cy =
      h / 2 +
      resolvedTransform.y * (h / 2) +
      parity.transition.slideShiftYNorm * h;

    const applyWipeClipIfNeeded = () => {
      const wr = parity.transition.wipeRectNorm;
      if (!wr) return;
      targetCtx.beginPath();
      targetCtx.rect(
        -drawW / 2 + wr.x * drawW,
        -drawH / 2 + wr.y * drawH,
        Math.max(0, wr.w * drawW),
        Math.max(0, wr.h * drawH)
      );
      targetCtx.clip();
    };

    if (needsOffscreenEffects) {
      const cw = Math.max(2, Math.min(w * 2, evenW));
      const ch = Math.max(2, Math.min(h * 2, evenH));
      clipScratch.width = cw;
      clipScratch.height = ch;
      const cCtx = clipScratch.getContext('2d');
      if (cCtx) {
        cCtx.save();
        cCtx.clearRect(0, 0, cw, ch);
        cCtx.filter = buildCssFilterForColor(parity.colorCorrection);
        cCtx.drawImage(source, 0, 0, cw, ch);
        cCtx.restore();

        applyParityEffectsToCanvas(
          clipScratch,
          compositor.getScratchCanvas(cw, ch),
          parity.colorCorrection,
          resolveCubeLut,
          { timelineSec: playheadSec, motionTracks: project.motionTracks }
        );

        if (hasEnabledClipEffects) {
          applyEffectsChainToCanvas(clipScratch, clipObj.effects, {
            timeSec: Math.max(0, playheadSec - clipObj.startSec),
            fps: project.settings.fps,
            clipId: clipObj.id,
          });
        }

        for (const sel of matchingSelectives) {
          if (!sel.clip.adjustment?.enabled) continue;
          const selLocalSec = Math.max(0, playheadSec - sel.clip.startSec);
          const adjParity = evaluateClipParityState(
            sel.clip,
            sel.track,
            project.tracks,
            selLocalSec
          );
          if (!adjParity.isVisuallyVisible) continue;

          adjScratch.width = cw;
          adjScratch.height = ch;
          const selCtx = adjScratch.getContext('2d');
          if (!selCtx) continue;

          if (sel.clip.adjustment.nodeGraph?.enabled) {
            const subRes = compositor.executeGraph({
              graph: sel.clip.adjustment.nodeGraph,
              cacheNamespace: `seladj_${sel.clip.id}_${clipObj.id}`,
              width: cw,
              height: ch,
              evalTimeSec: selLocalSec,
              fps: project.settings.fps,
              scene3d: project.scene3d,
              timelineSignature: `sel:${playheadSec.toFixed(2)}:${clipObj.id}:${sel.clip.id}`,
              renderTimelineFrame: (subCtx, sw, sh) => {
                subCtx.drawImage(clipScratch, 0, 0, sw, sh);
              },
              resolveMediaSource,
              signal,
            });
            selCtx.clearRect(0, 0, cw, ch);
            if (!subRes.cancelled && subRes.outputCanvas) {
              selCtx.drawImage(subRes.outputCanvas, 0, 0, cw, ch);
            } else {
              selCtx.drawImage(clipScratch, 0, 0, cw, ch);
            }
          } else {
            selCtx.save();
            selCtx.clearRect(0, 0, cw, ch);
            selCtx.filter = buildCssFilterForColor(adjParity.colorCorrection);
            selCtx.drawImage(clipScratch, 0, 0, cw, ch);
            selCtx.restore();

            applyParityEffectsToCanvas(
              adjScratch,
              compositor.getScratchCanvas(cw, ch),
              adjParity.colorCorrection,
              resolveCubeLut,
              { timelineSec: playheadSec, motionTracks: project.motionTracks }
            );
            if (sel.clip.effects.some((e) => e.enabled)) {
              applyEffectsChainToCanvas(adjScratch, sel.clip.effects, {
                timeSec: selLocalSec,
                fps: project.settings.fps,
                clipId: sel.clip.id,
              });
            }
          }

          if (sel.clip.adjustment.mask?.enabled) {
            applyLayerMaskToCanvas(
              adjScratch,
              compositor.getMaskCanvas(cw, ch),
              sel.clip.adjustment.mask,
              selLocalSec,
              playheadSec,
              project.motionTracks
            );
          }

          applyBlendedLayerToCanvas(
            clipScratch,
            adjScratch,
            sel.clip.adjustment.blendMode,
            adjParity.transform.opacity
          );
        }

        if (clipObj.mask?.enabled) {
          const clipLocalSec = Math.max(0, playheadSec - clipObj.startSec);
          applyLayerMaskToCanvas(
            clipScratch,
            compositor.getMaskCanvas(cw, ch),
            clipObj.mask,
            clipLocalSec,
            playheadSec,
            project.motionTracks
          );
        }
      }

      targetCtx.save();
      targetCtx.globalAlpha = resolvedTransform.opacity;
      targetCtx.translate(cx, cy);
      if (Math.abs(resolvedTransform.rotationDeg) > 0.05) {
        targetCtx.rotate((resolvedTransform.rotationDeg * Math.PI) / 180);
      }
      applyWipeClipIfNeeded();
      targetCtx.drawImage(clipScratch, -drawW / 2, -drawH / 2, drawW, drawH);
      targetCtx.restore();
      return;
    }

    targetCtx.save();
    targetCtx.globalAlpha = resolvedTransform.opacity;
    targetCtx.translate(cx, cy);
    if (Math.abs(resolvedTransform.rotationDeg) > 0.05) {
      targetCtx.rotate((resolvedTransform.rotationDeg * Math.PI) / 180);
    }
    applyWipeClipIfNeeded();
    targetCtx.drawImage(source, -drawW / 2, -drawH / 2, drawW, drawH);
    targetCtx.restore();
  };

  for (const { clip, track, localTimeSec } of activeItems) {
    const parity = evaluateClipParityState(clip, track, project.tracks, localTimeSec);

    if (clip.kind === 'adjustment') {
      if (
        bypassEffects ||
        !parity.isVisuallyVisible ||
        !clip.adjustment?.enabled ||
        clip.adjustment.influenceMode !== 'all_below'
      ) {
        continue;
      }

      adjScratch.width = w;
      adjScratch.height = h;
      const aCtx = adjScratch.getContext('2d');
      if (!aCtx) continue;

      if (clip.adjustment.nodeGraph?.enabled) {
        const subRes = compositor.executeGraph({
          graph: clip.adjustment.nodeGraph,
          cacheNamespace: `adj_${clip.id}`,
          width: w,
          height: h,
          evalTimeSec: localTimeSec,
          fps: project.settings.fps,
          scene3d: project.scene3d,
          timelineSignature: `base:${playheadSec.toFixed(2)}:${activeItems.map((i) => i.clip.id).join(',')}`,
          renderTimelineFrame: (subCtx, sw, sh) => {
            subCtx.drawImage(targetCtx.canvas, 0, 0, sw, sh);
          },
          resolveMediaSource,
          signal,
        });
        aCtx.clearRect(0, 0, w, h);
        if (!subRes.cancelled && subRes.outputCanvas) {
          aCtx.drawImage(subRes.outputCanvas, 0, 0, w, h);
        } else {
          aCtx.drawImage(targetCtx.canvas, 0, 0, w, h);
        }
      } else {
        aCtx.save();
        aCtx.clearRect(0, 0, w, h);
        aCtx.filter = buildCssFilterForColor(parity.colorCorrection);
        aCtx.drawImage(targetCtx.canvas, 0, 0, w, h);
        aCtx.restore();
        applyParityEffectsToCanvas(
          adjScratch,
          compositor.getScratchCanvas(w, h),
          parity.colorCorrection,
          resolveCubeLut,
          { timelineSec: playheadSec, motionTracks: project.motionTracks }
        );
        if (clip.effects.some((e) => e.enabled)) {
          applyEffectsChainToCanvas(adjScratch, clip.effects, {
            timeSec: localTimeSec,
            fps: project.settings.fps,
            clipId: clip.id,
          });
        }
      }

      if (clip.adjustment.mask?.enabled) {
        applyLayerMaskToCanvas(
          adjScratch,
          compositor.getMaskCanvas(w, h),
          clip.adjustment.mask,
          localTimeSec,
          playheadSec,
          project.motionTracks
        );
      }

      applyBlendedLayerToCanvas(
        targetCtx.canvas,
        adjScratch,
        clip.adjustment.blendMode,
        parity.transform.opacity
      );
      continue;
    }

    if (clip.kind === 'text') {
      if (!parity.isVisuallyVisible || !parity.textStyle) continue;
      const st = parity.textStyle;
      const fontSize = Math.max(
        10,
        Math.round(st.fontSize * (w / Math.max(1, project.settings.width)))
      );
      const fontName =
        st.fontFamily === 'Mono'
          ? 'JetBrains Mono, monospace'
          : 'Plus Jakarta Sans, sans-serif';
      const weight = st.fontFamily === 'Sans Bold' || st.fontFamily === 'Mono' ? '700' : '500';

      targetCtx.save();
      if (parity.transition.wipeRectNorm) {
        const wr = parity.transition.wipeRectNorm;
        targetCtx.beginPath();
        targetCtx.rect(wr.x * w, wr.y * h, wr.w * w, wr.h * h);
        targetCtx.clip();
      }
      const finalTextAlpha = Math.max(
        0,
        Math.min(1, parity.transform.opacity * st.kineticAlphaFactor)
      );
      targetCtx.globalAlpha = finalTextAlpha;
      targetCtx.font = `${weight} ${fontSize}px ${fontName}`;
      targetCtx.textAlign = st.align;
      targetCtx.textBaseline = 'middle';

      const tx = st.x * w + parity.transition.slideShiftXNorm * w;
      const ty =
        st.y * h +
        parity.transition.slideShiftYNorm * h +
        st.kineticOffsetYNorm * h;
      const drawLabel = st.visibleText;
      const metrics = targetCtx.measureText(drawLabel || ' ');
      const padX = Math.round(12 * scaleFactor);
      const padY = Math.round(8 * scaleFactor);
      const boxW = metrics.width + padX * 2;
      const boxH = fontSize * 1.25 + padY * 2;

      let boxX = tx - boxW / 2;
      if (st.align === 'left') boxX = tx - padX;
      if (st.align === 'right') boxX = tx - boxW + padX;
      const boxY = ty - boxH / 2;

      if (st.effectiveBoxOpacity > 0 && drawLabel.length > 0) {
        targetCtx.save();
        targetCtx.globalAlpha = st.effectiveBoxOpacity;
        targetCtx.fillStyle = st.backgroundColor;
        targetCtx.fillRect(boxX, boxY, boxW, boxH);
        targetCtx.restore();
      }

      if (st.longShadow && drawLabel.length > 0) {
        targetCtx.save();
        targetCtx.shadowColor = 'transparent';
        targetCtx.shadowBlur = 0;
        targetCtx.fillStyle = 'rgba(0,0,0,0.24)';
        for (let step = 8; step >= 1; step--) {
          const off = step * 1.8 * scaleFactor;
          targetCtx.fillText(drawLabel, tx + off, ty + off);
        }
        targetCtx.restore();
      }

      if (st.shadow) {
        targetCtx.shadowColor = 'rgba(0,0,0,0.85)';
        targetCtx.shadowBlur = 3 * scaleFactor;
        targetCtx.shadowOffsetX = 2 * scaleFactor;
        targetCtx.shadowOffsetY = 2 * scaleFactor;
      }

      targetCtx.fillStyle = st.color;
      if (drawLabel.length > 0) {
        targetCtx.fillText(drawLabel, tx, ty);
      }
      targetCtx.restore();
      continue;
    }

    if (clip.kind === 'shape') {
      if (!parity.isVisuallyVisible || !clip.shapeLayer) continue;
      const shapeFrame = renderShapeLayerFrame(clip.shapeLayer, localTimeSec, w, h);
      const shpCanvas = compositor.getScratchCanvas(w, h);
      const sCtx = shpCanvas.getContext('2d');
      if (sCtx) {
        const imgData = sCtx.createImageData(w, h);
        imgData.data.set(shapeFrame.data);
        sCtx.putImageData(imgData, 0, 0);
        drawTransformedMedia(shpCanvas, w, h, clip, track, parity);
      }
      continue;
    }

    if (!clip.mediaId) continue;
    const asset = assetMap.get(clip.mediaId);
    if (!asset) continue;

    if (clip.kind === 'image') {
      if (!parity.isVisuallyVisible) continue;
      const imgEl = getImageElement(asset.id);
      if (imgEl && imgEl.complete && imgEl.naturalWidth > 0) {
        drawTransformedMedia(
          imgEl,
          imgEl.naturalWidth,
          imgEl.naturalHeight,
          clip,
          track,
          parity
        );
      }
    } else if (clip.kind === 'video') {
      const videoEl = getVideoElement(clip.id);
      if (videoEl && parity.isVisuallyVisible && videoEl.readyState >= 2) {
        drawTransformedMedia(
          videoEl,
          videoEl.videoWidth,
          videoEl.videoHeight,
          clip,
          track,
          parity
        );
      }
    }
  }

  targetCtx.restore();
}

export function drawSafeZonesOverlay(
  ctx: CanvasRenderingContext2D,
  renderWidth: number,
  renderHeight: number,
  scaleFactor: number
): void {
  ctx.save();
  ctx.strokeStyle = 'rgba(245, 158, 11, 0.55)';
  ctx.lineWidth = Math.max(1, scaleFactor);
  ctx.setLineDash([6, 4]);
  ctx.strokeRect(
    renderWidth * 0.05,
    renderHeight * 0.05,
    renderWidth * 0.9,
    renderHeight * 0.9
  );
  ctx.strokeStyle = 'rgba(59, 130, 246, 0.55)';
  ctx.strokeRect(
    renderWidth * 0.1,
    renderHeight * 0.1,
    renderWidth * 0.8,
    renderHeight * 0.8
  );
  ctx.restore();
}

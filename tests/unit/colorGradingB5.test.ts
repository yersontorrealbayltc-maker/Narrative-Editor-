import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseCubeLut, sampleCubeLutTrilinear } from '../../src/core/color/cubeLut';
import { analyzeFrameColorTechnical } from '../../src/core/color/frameAnalysis';
import {
  applyProColorGradingToRasterFrame,
  bakeProColorGradingToCubeLut,
  bakeProColorGradingToCubeText,
  computeProColorGradingSignature,
  evaluateHslQualifierMatte,
  evaluateMonotoneCurve,
  evaluatePowerWindowAlpha,
  evaluateProColorPixel,
  hasActiveProColorGrading,
  rasterizePowerWindowAlpha,
  transformColorSpaceToWorkingRec709,
  transformWorkingRec709ToOutputSpace,
} from '../../src/core/color/proColorGrading';
import {
  addClipFromAssetToProject,
  cloneProColorGrading,
  createEmptyProject,
  defaultColorCorrection,
  defaultProColorGrading,
  updateClipInProject,
} from '../../src/core/editing/commands';
import { createRasterFrame } from '../../src/core/operators';
import type { MediaAsset, ProColorGradingConfig } from '../../src/core/types';
import { validateNarrativeProject } from '../../src/core/validation';

function makeEnabledPro(mutator?: (pro: ProColorGradingConfig) => void): ProColorGradingConfig {
  const pro = defaultProColorGrading();
  pro.enabled = true;
  mutator?.(pro);
  return pro;
}

describe('Fase B5 — Motor Científico de Corrección de Color Profesional (Unit Tests)', () => {
  it('1. Identity / disabled proGrading is exact pass-through and hasActiveProColorGrading detects neutral state', () => {
    const neutral = defaultProColorGrading();
    expect(hasActiveProColorGrading(neutral)).toBe(false);

    const enabledNeutral = makeEnabledPro();
    expect(hasActiveProColorGrading(enabledNeutral)).toBe(false);

    const [r, g, b] = evaluateProColorPixel(0.27, 0.54, 0.81, enabledNeutral);
    expect(r).toBeCloseTo(0.27, 5);
    expect(g).toBeCloseTo(0.54, 5);
    expect(b).toBeCloseTo(0.81, 5);
  });

  it('2. Primary 4-Way Color Wheels (Lift, Gamma, Gain, Offset) act on their respective tonal ranges', () => {
    // Lift raises shadows far more than highlights
    const liftPro = makeEnabledPro((p) => {
      p.wheels.lift.master = 0.2;
      p.wheels.lift.b = 0.15;
    });
    expect(hasActiveProColorGrading(liftPro)).toBe(true);
    const [darkR, , darkB] = evaluateProColorPixel(0.1, 0.1, 0.1, liftPro);
    const [brightR, , brightB] = evaluateProColorPixel(0.95, 0.95, 0.95, liftPro);
    expect(darkB).toBeGreaterThan(0.2);
    expect(darkB).toBeGreaterThan(darkR + 0.04);
    expect(brightB - brightR).toBeLessThan(0.05);

    // Gain scales highlights without lifting black
    const gainPro = makeEnabledPro((p) => {
      p.wheels.gain.r = 0.35;
      p.wheels.gain.master = 0.1;
    });
    const [blkR] = evaluateProColorPixel(0, 0, 0, gainPro);
    const [hiR, hiG] = evaluateProColorPixel(0.7, 0.7, 0.7, gainPro);
    expect(blkR).toBeCloseTo(0, 4);
    expect(hiR).toBeGreaterThan(hiG + 0.15);

    // Gamma bends midtones while anchoring 0 and 1
    const gammaPro = makeEnabledPro((p) => {
      p.wheels.gamma.master = 0.25;
    });
    const [g0] = evaluateProColorPixel(0, 0, 0, gammaPro);
    const [gMid] = evaluateProColorPixel(0.5, 0.5, 0.5, gammaPro);
    const [g1] = evaluateProColorPixel(1, 1, 1, gammaPro);
    expect(g0).toBeCloseTo(0, 4);
    expect(gMid).toBeGreaterThan(0.55);
    expect(g1).toBeCloseTo(1, 4);

    // Offset shifts globally across the entire tonal scale
    const offsetPro = makeEnabledPro((p) => {
      p.wheels.offset.r = 0.2;
      p.wheels.offset.b = -0.2;
    });
    const [offR, offG, offB] = evaluateProColorPixel(0.5, 0.5, 0.5, offsetPro);
    expect(offR).toBeGreaterThan(offG + 0.06);
    expect(offB).toBeLessThan(offG - 0.06);
  });

  it('3. HDR Zone Wheels (Shadows / Midtones / Highlights) isolate exposure stops by luminance pivot', () => {
    const hdrPro = makeEnabledPro((p) => {
      p.hdrZones.enabled = true;
      p.hdrZones.shadowPivot = 0.28;
      p.hdrZones.highlightPivot = 0.72;
      p.hdrZones.shadows.exposure = 1.0; // brighten shadows strongly
      p.hdrZones.highlights.exposure = -0.8; // darken highlights
      p.hdrZones.highlights.b = 0.2; // cool highlights
    });

    const [shR] = evaluateProColorPixel(0.12, 0.12, 0.12, hdrPro);
    const [hiR, , hiB] = evaluateProColorPixel(0.88, 0.88, 0.88, hdrPro);
    expect(shR).toBeGreaterThan(0.18);
    expect(hiR).toBeLessThan(0.82);
    expect(hiB).toBeGreaterThan(hiR);
  });

  it('4. Fritsch-Carlson monotone cubic spline curves guarantee zero overshoot and HSL curves modulate Hue/Sat/Lum', () => {
    // Monotonic flat plateau must NEVER overshoot > 0.5
    const plateau = [
      { x: 0, y: 0 },
      { x: 0.4, y: 0.5 },
      { x: 0.6, y: 0.5 },
      { x: 1, y: 1 },
    ];
    for (let i = 0; i <= 40; i++) {
      const x = 0.4 + (i / 40) * 0.2;
      const y = evaluateMonotoneCurve(plateau, x);
      expect(y).toBeCloseTo(0.5, 4);
    }

    // S-curve darkens 0.25 and brightens 0.75
    const sCurvePro = makeEnabledPro((p) => {
      p.curves.enabled = true;
      p.curves.master = [
        { x: 0, y: 0 },
        { x: 0.25, y: 0.16 },
        { x: 0.5, y: 0.5 },
        { x: 0.75, y: 0.84 },
        { x: 1, y: 1 },
      ];
    });
    const [darkY] = evaluateProColorPixel(0.25, 0.25, 0.25, sCurvePro);
    const [brightY] = evaluateProColorPixel(0.75, 0.75, 0.75, sCurvePro);
    expect(darkY).toBeLessThan(0.2);
    expect(brightY).toBeGreaterThan(0.8);

    // Hue vs Sat curve selectively desaturates pure green (hue ~ 120 deg -> x = 0.333)
    const hslPro = makeEnabledPro((p) => {
      p.curves.enabled = true;
      p.curves.hueVsSat = [
        { x: 0, y: 0.5 },
        { x: 0.333, y: 0.05 },
        { x: 0.667, y: 0.5 },
        { x: 1, y: 0.5 },
      ];
    });
    const [gr, gg, gb] = evaluateProColorPixel(0.1, 0.85, 0.1, hslPro);
    const greenSpread = Math.max(gr, gg, gb) - Math.min(gr, gg, gb);
    expect(greenSpread).toBeLessThan(0.15);

    // Pure blue remains saturated
    const [br, bg, bb] = evaluateProColorPixel(0.1, 0.1, 0.85, hslPro);
    const blueSpread = Math.max(br, bg, bb) - Math.min(br, bg, bb);
    expect(blueSpread).toBeGreaterThan(0.65);
  });

  it('5. RGB Mixer 3x3 swaps channels and preserves Rec.709 luminance when enabled', () => {
    const swapPro = makeEnabledPro((p) => {
      p.rgbMixer.enabled = true;
      p.rgbMixer.preserveLuminance = false;
      p.rgbMixer.rr = 0;
      p.rgbMixer.rb = 1;
      p.rgbMixer.br = 1;
      p.rgbMixer.bb = 0;
    });
    const [sr, sg, sb] = evaluateProColorPixel(0.8, 0.3, 0.2, swapPro);
    expect(sr).toBeCloseTo(0.2, 4);
    expect(sg).toBeCloseTo(0.3, 4);
    expect(sb).toBeCloseTo(0.8, 4);

    // Preserve luminance keeps Rec.709 Y virtually unchanged
    const lumaPro = makeEnabledPro((p) => {
      p.rgbMixer.enabled = true;
      p.rgbMixer.preserveLuminance = true;
      p.rgbMixer.rr = 1.4;
      p.rgbMixer.rg = 0.2;
      p.rgbMixer.bb = 0.6;
    });
    const inR = 0.45;
    const inG = 0.52;
    const inB = 0.35;
    const inLuma = 0.2126 * inR + 0.7152 * inG + 0.0722 * inB;
    const [or, og, ob] = evaluateProColorPixel(inR, inG, inB, lumaPro);
    const outLuma = 0.2126 * or + 0.7152 * og + 0.0722 * ob;
    expect(outLuma).toBeCloseTo(inLuma, 2);
  });

  it('6. HSL Secondary Qualifier isolates red cleanly without affecting blue, and supports invert & showMask', () => {
    const qualPro = makeEnabledPro((p) => {
      p.qualifier.enabled = true;
      p.qualifier.hueCenter = 0; // red
      p.qualifier.hueWidth = 28;
      p.qualifier.satMin = 0.35;
      p.qualifier.satMax = 1.0;
      p.qualifier.lumMin = 0.15;
      p.qualifier.lumMax = 0.85;
      p.qualifier.softness = 0.08;
      p.qualifier.hueShiftDeg = 120; // rotate red -> green
      p.qualifier.saturation = 1.0;
    });

    const redMatte = evaluateHslQualifierMatte(0.9, 0.15, 0.15, qualPro.qualifier);
    const blueMatte = evaluateHslQualifierMatte(0.15, 0.15, 0.9, qualPro.qualifier);
    expect(redMatte).toBeGreaterThan(0.9);
    expect(blueMatte).toBeLessThan(0.05);

    const [rr, rg] = evaluateProColorPixel(0.9, 0.15, 0.15, qualPro);
    expect(rg).toBeGreaterThan(rr + 0.4); // red became green

    const [br, bg, bb] = evaluateProColorPixel(0.15, 0.15, 0.9, qualPro);
    expect(bb).toBeCloseTo(0.9, 2);
    expect(br).toBeCloseTo(0.15, 2);
    expect(bg).toBeCloseTo(0.15, 2);

    // showMask raster preview dims unselected blue and highlights selected red
    qualPro.qualifier.showMask = true;
    const src = createRasterFrame(2, 1);
    src.data.set([230, 38, 38, 255, 38, 38, 230, 255]);
    const dst = createRasterFrame(2, 1);
    applyProColorGradingToRasterFrame(src, dst, qualPro, { allowShowQualifierMask: true });
    expect(dst.data[0]).toBeGreaterThan(200); // selected red stays bright
    expect(dst.data[6]).toBeLessThan(40); // unselected blue dimmed to dark grayscale
  });

  it('7. Power Window evaluates rotated ellipse/rectangle matte accurately with feather and invert', () => {
    const ellipse = {
      enabled: true,
      shape: 'ellipse' as const,
      x: 0.5,
      y: 0.5,
      width: 0.4,
      height: 0.4,
      rotationDeg: 30,
      feather: 0.1,
      invert: false,
    };
    expect(evaluatePowerWindowAlpha(0.5, 0.5, ellipse)).toBe(1);
    expect(evaluatePowerWindowAlpha(0.05, 0.05, ellipse)).toBe(0);

    const inverted = { ...ellipse, invert: true };
    expect(evaluatePowerWindowAlpha(0.5, 0.5, inverted)).toBe(0);
    expect(evaluatePowerWindowAlpha(0.05, 0.05, inverted)).toBe(1);

    const alphaBytes = rasterizePowerWindowAlpha(64, 36, ellipse);
    expect(alphaBytes.length).toBe(64 * 36);
    expect(alphaBytes[18 * 64 + 32]).toBe(255); // center
    expect(alphaBytes[0]).toBe(0); // top-left corner
  });

  it('8. Formal Color Space Transforms (Rec.709, sRGB, Rec.2020, ACEScct) round-trip cleanly', () => {
    const spaces = ['rec709', 'srgb', 'rec2020', 'aces_cct'] as const;
    for (const sp of spaces) {
      const work = transformColorSpaceToWorkingRec709(0.35, 0.42, 0.28, sp, 'clip');
      const back = transformWorkingRec709ToOutputSpace(work[0], work[1], work[2], sp, 'clip');
      expect(back[0]).toBeCloseTo(0.35, 2);
      expect(back[1]).toBeCloseTo(0.42, 2);
      expect(back[2]).toBeCloseTo(0.28, 2);
    }

    // Rec.2020 wide gamut -> Rec.709 produces a noticeable gamut transform
    const cstPro = makeEnabledPro((p) => {
      p.colorSpace.enabled = true;
      p.colorSpace.inputSpace = 'rec2020';
      p.colorSpace.outputSpace = 'rec709';
      p.colorSpace.toneMapMode = 'soft_rolloff';
    });
    expect(hasActiveProColorGrading(cstPro)).toBe(true);
    const [r709, g709, b709] = evaluateProColorPixel(0.85, 0.2, 0.15, cstPro);
    expect(r709).toBeGreaterThan(0.85);
    expect(g709).toBeGreaterThanOrEqual(0);
    expect(b709).toBeGreaterThanOrEqual(0);
  });

  it('9. 33^3 Adobe .cube LUT baking round-trips via parseCubeLut and matches direct pixel evaluation', () => {
    const pro = makeEnabledPro((p) => {
      p.wheels.lift.b = 0.08;
      p.wheels.gain.r = 0.18;
      p.wheels.offset.master = 0.04;
      p.curves.enabled = true;
      p.curves.master = [
        { x: 0, y: 0 },
        { x: 0.25, y: 0.2 },
        { x: 0.75, y: 0.82 },
        { x: 1, y: 1 },
      ];
    });

    const sig1 = computeProColorGradingSignature(pro);
    const sig2 = computeProColorGradingSignature(cloneProColorGrading(pro));
    expect(sig1).toBe(sig2);

    const cubeText = bakeProColorGradingToCubeText(pro, 33, 'UnitTest_B5');
    expect(cubeText).toContain('LUT_3D_SIZE 33');
    const parsed = parseCubeLut(cubeText);
    expect(parsed.size).toBe(33);

    const bakedLut = bakeProColorGradingToCubeLut(pro, 33);
    const [dr, dg, db] = evaluateProColorPixel(0.37, 0.61, 0.44, pro);
    const [lr, lg, lb] = sampleCubeLutTrilinear(bakedLut, 0.37, 0.61, 0.44);
    const [pr, pg, pb] = sampleCubeLutTrilinear(parsed, 0.37, 0.61, 0.44);
    expect(lr).toBeCloseTo(dr, 2);
    expect(lg).toBeCloseTo(dg, 2);
    expect(lb).toBeCloseTo(db, 2);
    expect(pr).toBeCloseTo(lr, 3);
    expect(pg).toBeCloseTo(lg, 3);
    expect(pb).toBeCloseTo(lb, 3);

    // Raster frame apply with Power Window leaves corners untouched
    pro.powerWindow.enabled = true;
    pro.powerWindow.width = 0.4;
    pro.powerWindow.height = 0.4;
    pro.powerWindow.feather = 0.02;
    const src = createRasterFrame(32, 32);
    for (let i = 0; i < src.data.length; i += 4) {
      src.data[i] = 110;
      src.data[i + 1] = 110;
      src.data[i + 2] = 110;
      src.data[i + 3] = 255;
    }
    const dst = createRasterFrame(32, 32);
    applyProColorGradingToRasterFrame(src, dst, pro);
    // Corner (0,0) unchanged
    expect(dst.data[0]).toBe(110);
    // Center (16,16) graded
    const cIdx = (16 * 32 + 16) * 4;
    expect(dst.data[cIdx]).not.toBe(110);
  });

  it('10. analyzeFrameColorTechnical detects clipping accurately and computes Gray-World Auto-WB cast neutralization', () => {
    const w = 20;
    const h = 10;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let p = 0; p < w * h; p++) {
      const idx = p * 4;
      if (p < 20) {
        // 10% shadow clip
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 1;
      } else if (p < 40) {
        // 10% highlight clip
        rgba[idx] = 255;
        rgba[idx + 1] = 254;
        rgba[idx + 2] = 255;
      } else {
        // Warm red cast on mid-gray
        rgba[idx] = 180;
        rgba[idx + 1] = 120;
        rgba[idx + 2] = 90;
      }
      rgba[idx + 3] = 255;
    }

    const stats = analyzeFrameColorTechnical(rgba, w, h);
    expect(stats.clippedBlacksPct).toBeCloseTo(10, 1);
    expect(stats.clippedWhitesPct).toBeCloseTo(10, 1);
    // Auto-WB must push Red down and Blue up to neutralize warm cast
    expect(stats.autoWhiteBalanceOffset.r).toBeLessThan(0);
    expect(stats.autoWhiteBalanceOffset.b).toBeGreaterThan(0);
  });

  it('11. validateNarrativeProject strictly validates proGrading while preserving .narrative 1.1.0 backwards compatibility', () => {
    const proj = createEmptyProject({
      id: 'proj_b5_val',
      name: 'B5 Validation Test',
      aspectRatio: '16:9',
      width: 1280,
      height: 720,
      fps: 30,
    });
    const asset: MediaAsset = {
      id: 'med_b5_1',
      name: 'clip.png',
      originalName: 'clip.png',
      kind: 'image',
      relativePath: 'media/clip.png',
      sizeBytes: 1024,
      mimeType: 'image/png',
      durationSec: 3,
      width: 1280,
      height: 720,
      hasVideo: true,
      hasAudio: false,
      createdAt: new Date().toISOString(),
    };
    const vTrack = proj.tracks.find((t) => t.type === 'video')!;
    const added = addClipFromAssetToProject({ ...proj, media: [asset] }, vTrack.id, asset, 0);

    // Legacy project without proGrading passes cleanly
    expect(validateNarrativeProject(added.project).ok).toBe(true);

    // Valid proGrading passes cleanly
    const validPro = makeEnabledPro((p) => {
      p.wheels.offset.r = 0.1;
      p.colorSpace.enabled = true;
      p.colorSpace.inputSpace = 'rec2020';
      p.colorSpace.outputSpace = 'rec709';
    });
    const withValid = updateClipInProject(added.project, added.clip.id, {
      colorCorrection: { ...defaultColorCorrection(), proGrading: validPro },
    });
    expect(validateNarrativeProject(withValid).ok).toBe(true);

    // Invalid color space fails validation
    const badSpace = cloneProColorGrading(validPro);
    (badSpace.colorSpace as { inputSpace: string }).inputSpace = 'p3_invalid';
    const withBadSpace = updateClipInProject(added.project, added.clip.id, {
      colorCorrection: { ...defaultColorCorrection(), proGrading: badSpace },
    });
    expect(validateNarrativeProject(withBadSpace).ok).toBe(false);

    // Non-monotonic curve points fail validation
    const badCurve = cloneProColorGrading(validPro);
    badCurve.curves.master = [
      { x: 0, y: 0 },
      { x: 0.7, y: 0.6 },
      { x: 0.4, y: 0.3 },
      { x: 1, y: 1 },
    ];
    const withBadCurve = updateClipInProject(added.project, added.clip.id, {
      colorCorrection: { ...defaultColorCorrection(), proGrading: badCurve },
    });
    expect(validateNarrativeProject(withBadCurve).ok).toBe(false);
  });

  it('12. Skills catalog registers all 6 new B5 color/video skills alongside the 6 B4 audio skills', () => {
    const catalogPath = path.resolve(process.cwd(), '.agents/skills/CATALOG.json');
    expect(existsSync(catalogPath)).toBe(true);
    const catalog = JSON.parse(readFileSync(catalogPath, 'utf8')) as {
      skills: Array<{ id: string; path: string }>;
    };
    const ids = catalog.skills.map((s) => s.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'ffmpeg-color-video',
        'davinci-resolve-automation',
        'opencv-color-science',
        'scenario-labs-visual',
        'remotion-programmatic-video',
        'narrative-color-pipeline',
      ])
    );
    expect(catalog.skills.length).toBeGreaterThanOrEqual(12);
    for (const skill of catalog.skills) {
      expect(existsSync(path.resolve(process.cwd(), skill.path))).toBe(true);
    }
  });
});

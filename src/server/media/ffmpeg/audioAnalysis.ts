import { execFileAsync } from './probe';

export async function detectAudioSilences(
  filePath: string,
  noiseDb = -35,
  minSilenceSec = 0.45
): Promise<Array<{ startSec: number; endSec: number; durationSec: number }>> {
  const { stderr } = await execFileAsync('ffmpeg', [
    '-hide_banner',
    '-i',
    filePath,
    '-af',
    `silencedetect=noise=${noiseDb}dB:d=${minSilenceSec}`,
    '-f',
    'null',
    '-',
  ]);

  const silences: Array<{ startSec: number; endSec: number; durationSec: number }> = [];
  let currentStart: number | null = null;

  for (const line of stderr.split('\n')) {
    const startMatch = /silence_start:\s*([0-9.]+)/.exec(line);
    if (startMatch) {
      currentStart = Number(startMatch[1]);
      continue;
    }
    const endMatch = /silence_end:\s*([0-9.]+)\s*\|\s*silence_duration:\s*([0-9.]+)/.exec(line);
    if (endMatch) {
      const endSec = Number(endMatch[1]);
      const durationSec = Number(endMatch[2]);
      const startSec = currentStart ?? Math.max(0, endSec - durationSec);
      if (Number.isFinite(startSec) && Number.isFinite(endSec) && durationSec > 0) {
        silences.push({
          startSec: Math.round(startSec * 1000) / 1000,
          endSec: Math.round(endSec * 1000) / 1000,
          durationSec: Math.round(durationSec * 1000) / 1000,
        });
      }
      currentStart = null;
    }
  }

  return silences;
}

export async function detectAudioPeakMarkers(
  filePath: string,
  minSpacingSec = 0.75
): Promise<number[]> {
  // Downsample to 2000 Hz mono s16le via FFmpeg so memory footprint stays tiny (< 1 MB)
  const { stdout } = await execFileAsync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      filePath,
      '-ac',
      '1',
      '-ar',
      '2000',
      '-f',
      's16le',
      'pipe:1',
    ],
    { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 }
  );

  const sampleRate = 2000;
  const windowSamples = 100; // 50ms windows
  const totalSamples = Math.floor(stdout.length / 2);
  const windowEnergies: number[] = [];

  for (let i = 0; i < totalSamples; i += windowSamples) {
    let sumSq = 0;
    const end = Math.min(totalSamples, i + windowSamples);
    for (let j = i; j < end; j++) {
      const sample = stdout.readInt16LE(j * 2) / 32768;
      sumSq += sample * sample;
    }
    windowEnergies.push(Math.sqrt(sumSq / Math.max(1, end - i)));
  }

  if (windowEnergies.length === 0) return [];
  const mean = windowEnergies.reduce((a, b) => a + b, 0) / windowEnergies.length;
  const threshold = Math.max(0.08, mean * 1.45);

  const peaks: number[] = [];
  let lastPeakSec = -minSpacingSec;
  for (let w = 1; w < windowEnergies.length - 1; w++) {
    const val = windowEnergies[w];
    const timeSec = Math.round(((w * windowSamples) / sampleRate) * 100) / 100;
    if (
      val >= threshold &&
      val >= windowEnergies[w - 1] &&
      val >= windowEnergies[w + 1] &&
      timeSec - lastPeakSec >= minSpacingSec
    ) {
      peaks.push(timeSec);
      lastPeakSec = timeSec;
    }
  }
  return peaks;
}

export async function extractAudioWaveformPeaks(
  filePath: string,
  bucketCount = 240
): Promise<number[]> {
  const safeBuckets = Math.max(16, Math.min(480, Math.round(bucketCount)));
  const { stdout } = await execFileAsync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-threads',
      '2',
      '-i',
      filePath,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '2000',
      '-f',
      's16le',
      'pipe:1',
    ],
    { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 }
  );

  const totalSamples = Math.floor(stdout.length / 2);
  if (totalSamples === 0) return [];

  const peaks: number[] = [];
  for (let b = 0; b < safeBuckets; b++) {
    const startIdx = Math.floor((b * totalSamples) / safeBuckets);
    const endIdx = Math.max(startIdx + 1, Math.floor(((b + 1) * totalSamples) / safeBuckets));
    let maxAbs = 0;
    for (let i = startIdx; i < endIdx && i < totalSamples; i++) {
      const sample = Math.abs(stdout.readInt16LE(i * 2) / 32768);
      if (sample > maxAbs) maxAbs = sample;
    }
    peaks.push(Math.round(Math.min(1, maxAbs) * 1000) / 1000);
  }
  return peaks;
}

export interface FfmpegLoudnessAnalysis {
  integratedLufs: number;
  shortTermMaxLufs: number;
  momentaryMaxLufs: number;
  loudnessRangeLu: number;
  truePeakDbtp: number;
  phaseCorrelation: number;
}

/**
 * Measures real ITU-R BS.1770-4 / EBU R128 loudness (Integrated LUFS, LRA, True Peak dBTP,
 * Momentary & Short-Term max) using FFmpeg `ebur128=peak=true`.
 */
export async function analyzeAudioLoudnessWithFfmpeg(
  filePath: string
): Promise<FfmpegLoudnessAnalysis> {
  const { stderr } = await execFileAsync(
    'ffmpeg',
    [
      '-hide_banner',
      '-nostats',
      '-i',
      filePath,
      '-vn',
      '-af',
      'ebur128=peak=true',
      '-f',
      'null',
      '-',
    ],
    { maxBuffer: 16 * 1024 * 1024 }
  );

  let integratedLufs = -70;
  let loudnessRangeLu = 0;
  let truePeakDbtp = -96;
  let momentaryMaxLufs = -70;
  let shortTermMaxLufs = -70;

  let inSummary = false;
  let inTruePeakSection = false;

  for (const rawLine of stderr.split('\n')) {
    const line = rawLine.trim().replace(/^\[[^\]]+\]\s*/, '');
    if (line.startsWith('Summary:')) {
      inSummary = true;
      continue;
    }
    if (!inSummary) {
      // Frame lines look like: [Parsed_ebur128_0 ...] t: 0.4  M: -14.2 S: -14.5 ...
      const mMatch = /\bM:\s*(-?[0-9]+(?:\.[0-9]+)?)/.exec(line);
      if (mMatch) {
        const val = Number(mMatch[1]);
        if (Number.isFinite(val) && val > momentaryMaxLufs) momentaryMaxLufs = val;
      }
      const sMatch = /\bS:\s*(-?[0-9]+(?:\.[0-9]+)?)/.exec(line);
      if (sMatch) {
        const val = Number(sMatch[1]);
        if (Number.isFinite(val) && val > shortTermMaxLufs) shortTermMaxLufs = val;
      }
      continue;
    }

    if (line.startsWith('True peak:')) {
      inTruePeakSection = true;
      continue;
    }
    if (line.startsWith('Integrated loudness:') || line.startsWith('Loudness range:')) {
      inTruePeakSection = false;
    }

    const iMatch = /^I:\s*(-?[0-9]+(?:\.[0-9]+)?)\s*LUFS/i.exec(line);
    if (iMatch) {
      const val = Number(iMatch[1]);
      if (Number.isFinite(val)) integratedLufs = val;
      continue;
    }
    const lraMatch = /^LRA:\s*(-?[0-9]+(?:\.[0-9]+)?)\s*LU/i.exec(line);
    if (lraMatch) {
      const val = Number(lraMatch[1]);
      if (Number.isFinite(val)) loudnessRangeLu = Math.max(0, val);
      continue;
    }
    if (inTruePeakSection) {
      const peakMatch = /^Peak:\s*(-?[0-9]+(?:\.[0-9]+)?)\s*dBFS/i.exec(line);
      if (peakMatch) {
        const val = Number(peakMatch[1]);
        if (Number.isFinite(val)) truePeakDbtp = val;
      }
    }
  }

  // Extract lightweight 8 kHz stereo PCM to compute real stereo mono phase correlation [-1..+1]
  let phaseCorrelation = 1;
  try {
    const { stdout } = await execFileAsync(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        filePath,
        '-vn',
        '-ac',
        '2',
        '-ar',
        '8000',
        '-f',
        's16le',
        'pipe:1',
      ],
      { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 }
    );
    const frameCount = Math.floor(stdout.length / 4);
    let dot = 0;
    let sumL = 0;
    let sumR = 0;
    for (let i = 0; i < frameCount; i++) {
      const l = stdout.readInt16LE(i * 4) / 32768;
      const r = stdout.readInt16LE(i * 4 + 2) / 32768;
      dot += l * r;
      sumL += l * l;
      sumR += r * r;
    }
    const denom = Math.sqrt(sumL * sumR);
    phaseCorrelation = denom > 1e-12 ? Math.max(-1, Math.min(1, dot / denom)) : 1;
  } catch {
    phaseCorrelation = 1;
  }

  return {
    integratedLufs: Math.round(integratedLufs * 100) / 100,
    shortTermMaxLufs: Math.round(
      (shortTermMaxLufs <= -69.5 ? integratedLufs : shortTermMaxLufs) * 100
    ) / 100,
    momentaryMaxLufs: Math.round(
      (momentaryMaxLufs <= -69.5 ? integratedLufs : momentaryMaxLufs) * 100
    ) / 100,
    loudnessRangeLu: Math.round(loudnessRangeLu * 100) / 100,
    truePeakDbtp: Math.round(truePeakDbtp * 100) / 100,
    phaseCorrelation: Math.round(phaseCorrelation * 1000) / 1000,
  };
}

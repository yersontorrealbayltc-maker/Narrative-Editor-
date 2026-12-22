import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export const execFileAsync = promisify(execFile);

export interface ProbedMediaInfo {
  durationSec: number;
  width?: number;
  height?: number;
  fps?: number;
  videoCodec?: string;
  audioCodec?: string;
  sampleRate?: number;
  channels?: number;
  hasVideo: boolean;
  hasAudio: boolean;
  formatName?: string;
}

export const MIN_FFMPEG_VERSION = { major: 4, minor: 4, patch: 0 } as const;
export const MIN_FFMPEG_VERSION_STRING = '4.4.0';

export interface ParsedFfmpegVersion {
  raw: string;
  major: number;
  minor: number;
  patch: number;
}

export type FfmpegLicenseProfile = 'lgpl' | 'gpl' | 'nonfree' | 'unknown';

export interface FfmpegBuildLicenseInfo {
  profile: FfmpegLicenseProfile;
  gplEnabled: boolean;
  nonfreeEnabled: boolean;
  gplComponents: string[];
  lgplCommercialReady: boolean;
}

export interface FfmpegEnvironmentStatus {
  ffmpegAvailable: boolean;
  ffprobeAvailable: boolean;
  ffmpegVersion: string;
  ffprobeVersion: string;
  ffmpegVersionParsed: ParsedFfmpegVersion | null;
  ffprobeVersionParsed: ParsedFfmpegVersion | null;
  ffmpegLicenseInfo: FfmpegBuildLicenseInfo;
  minimumRequiredVersion: string;
  meetsMinimumVersion: boolean;
  issues: string[];
  errorMessage?: string;
}

export function detectFfmpegBuildLicenseProfile(rawOutput: string): FfmpegBuildLicenseInfo {
  const text = rawOutput || '';
  const hasConfig = /configuration:/i.test(text);
  if (!hasConfig) {
    return {
      profile: 'unknown',
      gplEnabled: false,
      nonfreeEnabled: false,
      gplComponents: [],
      lgplCommercialReady: false,
    };
  }

  const gplEnabled = /--enable-gpl\b/.test(text);
  const nonfreeEnabled = /--enable-nonfree\b/.test(text);
  const knownGplFlags = [
    'libx264',
    'libx265',
    'libxvid',
    'libvidstab',
    'frei0r',
    'librubberband',
    'libcdio',
  ];
  const gplComponents = knownGplFlags.filter((flag) =>
    new RegExp(`--enable-${flag}\\b`).test(text)
  );

  const profile: FfmpegLicenseProfile = nonfreeEnabled
    ? 'nonfree'
    : gplEnabled || gplComponents.length > 0
      ? 'gpl'
      : 'lgpl';

  return {
    profile,
    gplEnabled: gplEnabled || gplComponents.length > 0,
    nonfreeEnabled,
    gplComponents,
    lgplCommercialReady: profile === 'lgpl',
  };
}

export function parseFfmpegVersionOutput(rawOutput: string): ParsedFfmpegVersion | null {
  const firstLine = rawOutput.split('\n')[0]?.trim() ?? '';
  if (!firstLine) return null;
  const match = firstLine.match(/(?:ffmpeg|ffprobe)\s+version\s+n?(\d+)\.(\d+)(?:\.(\d+))?/i);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3] ?? 0);
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) {
    return null;
  }
  return { raw: firstLine, major, minor, patch };
}

export function isMinimumVersionSatisfied(
  parsed: ParsedFfmpegVersion | null,
  minimum: { major: number; minor: number; patch: number } = MIN_FFMPEG_VERSION
): boolean {
  if (!parsed) return false;
  if (parsed.major !== minimum.major) return parsed.major > minimum.major;
  if (parsed.minor !== minimum.minor) return parsed.minor > minimum.minor;
  return parsed.patch >= minimum.patch;
}

export type CommandVersionRunner = (
  command: 'ffmpeg' | 'ffprobe',
  args: string[]
) => Promise<{ stdout: string; stderr?: string }>;

export async function checkFfmpegEnvironment(options?: {
  minVersion?: { major: number; minor: number; patch: number };
  runner?: CommandVersionRunner;
}): Promise<FfmpegEnvironmentStatus> {
  const minVersion = options?.minVersion ?? MIN_FFMPEG_VERSION;
  const minimumRequiredVersion = `${minVersion.major}.${minVersion.minor}.${minVersion.patch}`;
  const runner: CommandVersionRunner =
    options?.runner ?? ((cmd, args) => execFileAsync(cmd, args));

  const [ffRes, fpRes] = await Promise.allSettled([
    runner('ffmpeg', ['-version']),
    runner('ffprobe', ['-version']),
  ]);

  const ffmpegAvailable = ffRes.status === 'fulfilled' && ffRes.value.stdout.trim().length > 0;
  const ffprobeAvailable = fpRes.status === 'fulfilled' && fpRes.value.stdout.trim().length > 0;

  const ffmpegVersion = ffmpegAvailable
    ? ffRes.value.stdout.split('\n')[0]?.trim() || 'ffmpeg'
    : 'unavailable';
  const ffprobeVersion = ffprobeAvailable
    ? fpRes.value.stdout.split('\n')[0]?.trim() || 'ffprobe'
    : 'unavailable';

  const ffmpegVersionParsed = ffmpegAvailable
    ? parseFfmpegVersionOutput(ffRes.value.stdout)
    : null;
  const ffprobeVersionParsed = ffprobeAvailable
    ? parseFfmpegVersionOutput(fpRes.value.stdout)
    : null;

  const ffmpegLicenseInfo = ffmpegAvailable
    ? detectFfmpegBuildLicenseProfile(ffRes.value.stdout)
    : {
        profile: 'unknown' as const,
        gplEnabled: false,
        nonfreeEnabled: false,
        gplComponents: [],
        lgplCommercialReady: false,
      };

  const issues: string[] = [];

  if (!ffmpegAvailable) {
    issues.push(
      `No se encontró el binario 'ffmpeg' en PATH (mínimo requerido: ${minimumRequiredVersion}).`
    );
  } else if (!ffmpegVersionParsed) {
    issues.push(
      `No se pudo verificar la versión de ffmpeg ('${ffmpegVersion}'); se requiere FFmpeg >= ${minimumRequiredVersion}.`
    );
  } else if (!isMinimumVersionSatisfied(ffmpegVersionParsed, minVersion)) {
    issues.push(
      `FFmpeg ${ffmpegVersionParsed.major}.${ffmpegVersionParsed.minor}.${ffmpegVersionParsed.patch} es inferior a la versión mínima requerida (${minimumRequiredVersion}).`
    );
  }

  if (!ffprobeAvailable) {
    issues.push(
      `No se encontró el binario 'ffprobe' en PATH (mínimo requerido: ${minimumRequiredVersion}).`
    );
  } else if (!ffprobeVersionParsed) {
    issues.push(
      `No se pudo verificar la versión de ffprobe ('${ffprobeVersion}'); se requiere FFprobe >= ${minimumRequiredVersion}.`
    );
  } else if (!isMinimumVersionSatisfied(ffprobeVersionParsed, minVersion)) {
    issues.push(
      `FFprobe ${ffprobeVersionParsed.major}.${ffprobeVersionParsed.minor}.${ffprobeVersionParsed.patch} es inferior a la versión mínima requerida (${minimumRequiredVersion}).`
    );
  }

  const meetsMinimumVersion =
    ffmpegAvailable &&
    ffprobeAvailable &&
    isMinimumVersionSatisfied(ffmpegVersionParsed, minVersion) &&
    isMinimumVersionSatisfied(ffprobeVersionParsed, minVersion);

  const errorMessage =
    issues.length > 0
      ? `Requisitos de FFmpeg/FFprobe no cumplidos: ${issues.join(' ')} Instala FFmpeg y FFprobe >= ${minimumRequiredVersion} y asegúrate de que estén disponibles en PATH.`
      : undefined;

  return {
    ffmpegAvailable,
    ffprobeAvailable,
    ffmpegVersion,
    ffprobeVersion,
    ffmpegVersionParsed,
    ffprobeVersionParsed,
    ffmpegLicenseInfo,
    minimumRequiredVersion,
    meetsMinimumVersion,
    issues,
    errorMessage,
  };
}

export async function assertFfmpegEnvironment(
  options?: Parameters<typeof checkFfmpegEnvironment>[0]
): Promise<FfmpegEnvironmentStatus> {
  const status = await checkFfmpegEnvironment(options);
  if (!status.ffmpegAvailable || !status.ffprobeAvailable || !status.meetsMinimumVersion) {
    throw new Error(
      status.errorMessage ??
        `FFmpeg/FFprobe >= ${status.minimumRequiredVersion} es obligatorio para iniciar el servidor.`
    );
  }
  return status;
}

function parseFrameRate(raw?: string): number | undefined {
  if (!raw || raw === '0/0') return undefined;
  if (raw.includes('/')) {
    const [numStr, denStr] = raw.split('/');
    const num = Number(numStr);
    const den = Number(denStr);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) {
      return Math.round((num / den) * 100) / 100;
    }
    return undefined;
  }
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : undefined;
}

export async function probeMediaFile(filePath: string): Promise<ProbedMediaInfo> {
  const { stdout } = await execFileAsync('ffprobe', [
    '-v',
    'quiet',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    filePath,
  ]);

  const parsed = JSON.parse(stdout) as {
    format?: { duration?: string; format_name?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      r_frame_rate?: string;
      avg_frame_rate?: string;
      sample_rate?: string;
      channels?: number;
      duration?: string;
    }>;
  };

  const streams = parsed.streams ?? [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStream = streams.find((s) => s.codec_type === 'audio');

  const rawDuration =
    Number(parsed.format?.duration) ||
    Number(videoStream?.duration) ||
    Number(audioStream?.duration) ||
    0;

  return {
    durationSec:
      Number.isFinite(rawDuration) && rawDuration > 0
        ? Math.round(rawDuration * 1000) / 1000
        : 0,
    width: videoStream?.width,
    height: videoStream?.height,
    fps: parseFrameRate(videoStream?.avg_frame_rate) ?? parseFrameRate(videoStream?.r_frame_rate),
    videoCodec: videoStream?.codec_name,
    audioCodec: audioStream?.codec_name,
    sampleRate: audioStream?.sample_rate ? Number(audioStream.sample_rate) : undefined,
    channels: audioStream?.channels,
    hasVideo: Boolean(videoStream),
    hasAudio: Boolean(audioStream),
    formatName: parsed.format?.format_name,
  };
}

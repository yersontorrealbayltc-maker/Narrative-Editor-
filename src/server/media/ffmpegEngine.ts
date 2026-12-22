/**
 * Public facade for the modularized FFmpeg/FFprobe media engine.
 * Preserves 100% backwards-compatible imports across server routes and tests.
 */
export {
  assertFfmpegEnvironment,
  checkFfmpegEnvironment,
  detectFfmpegBuildLicenseProfile,
  isMinimumVersionSatisfied,
  MIN_FFMPEG_VERSION,
  MIN_FFMPEG_VERSION_STRING,
  parseFfmpegVersionOutput,
  probeMediaFile,
  type CommandVersionRunner,
  type FfmpegBuildLicenseInfo,
  type FfmpegEnvironmentStatus,
  type FfmpegLicenseProfile,
  type ParsedFfmpegVersion,
  type ProbedMediaInfo,
} from './ffmpeg/probe';

export { generateMediaProxy, validateProxyFile } from './ffmpeg/proxies';
export { generateAssetThumbnail, generateCalibrationClip } from './ffmpeg/thumbnails';
export {
  analyzeAudioLoudnessWithFfmpeg,
  detectAudioPeakMarkers,
  detectAudioSilences,
  extractAudioWaveformPeaks,
  type FfmpegLoudnessAnalysis,
} from './ffmpeg/audioAnalysis';
export {
  buildFfmpegArgsForProject,
  cancelActiveExportJob,
  startExportJob,
  type ActiveExportJob,
} from './ffmpeg/exportJobs';
export {
  renderAndCachePreviewFrame,
  type ServerPreviewFrameResult,
} from './ffmpeg/previewFrameRender';

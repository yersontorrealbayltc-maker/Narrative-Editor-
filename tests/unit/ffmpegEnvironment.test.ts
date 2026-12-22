import { describe, expect, it } from 'vitest';
import { createApp } from '../../server';
import {
  assertFfmpegEnvironment,
  checkFfmpegEnvironment,
  isMinimumVersionSatisfied,
  MIN_FFMPEG_VERSION_STRING,
  parseFfmpegVersionOutput,
  type CommandVersionRunner,
} from '../../src/server/media/ffmpegEngine';

describe('FFmpeg / FFprobe Environment & Minimum Version Validation (A1)', () => {
  it('parses ffmpeg and ffprobe version headers accurately', () => {
    const ubuntuFfmpeg = parseFfmpegVersionOutput(
      'ffmpeg version 4.4.2-0ubuntu0.22.04.1+esm17 Copyright (c) 2000-2021 the FFmpeg developers'
    );
    expect(ubuntuFfmpeg).toMatchObject({ major: 4, minor: 4, patch: 2 });

    const prefixedProbe = parseFfmpegVersionOutput(
      'ffprobe version n6.1.1-2-g12345 Copyright (c) 2007-2023'
    );
    expect(prefixedProbe).toMatchObject({ major: 6, minor: 1, patch: 1 });

    const twoPart = parseFfmpegVersionOutput('ffmpeg version 5.1');
    expect(twoPart).toMatchObject({ major: 5, minor: 1, patch: 0 });

    expect(parseFfmpegVersionOutput('')).toBeNull();
    expect(parseFfmpegVersionOutput('ffmpeg version git-snapshot')).toBeNull();
  });

  it('enforces minimum version >= 4.4.0 boundary comparisons', () => {
    expect(isMinimumVersionSatisfied({ raw: '4.4.0', major: 4, minor: 4, patch: 0 })).toBe(true);
    expect(isMinimumVersionSatisfied({ raw: '4.4.2', major: 4, minor: 4, patch: 2 })).toBe(true);
    expect(isMinimumVersionSatisfied({ raw: '5.0.0', major: 5, minor: 0, patch: 0 })).toBe(true);
    expect(isMinimumVersionSatisfied({ raw: '4.3.9', major: 4, minor: 3, patch: 9 })).toBe(false);
    expect(isMinimumVersionSatisfied({ raw: '3.4.12', major: 3, minor: 4, patch: 12 })).toBe(false);
    expect(isMinimumVersionSatisfied(null)).toBe(false);
  });

  it('reports clear errors when ffmpeg or ffprobe binary is missing', async () => {
    const missingProbeRunner: CommandVersionRunner = async (cmd) => {
      if (cmd === 'ffmpeg') {
        return { stdout: 'ffmpeg version 4.4.2 Copyright (c) 2000-2021' };
      }
      throw new Error('spawn ffprobe ENOENT');
    };

    const status = await checkFfmpegEnvironment({ runner: missingProbeRunner });
    expect(status.ffmpegAvailable).toBe(true);
    expect(status.ffprobeAvailable).toBe(false);
    expect(status.meetsMinimumVersion).toBe(false);
    expect(status.minimumRequiredVersion).toBe(MIN_FFMPEG_VERSION_STRING);
    expect(status.errorMessage).toContain('ffprobe');
    expect(status.errorMessage).toContain(MIN_FFMPEG_VERSION_STRING);

    await expect(assertFfmpegEnvironment({ runner: missingProbeRunner })).rejects.toThrow(
      /ffprobe.*4\.4\.0/i
    );
  });

  it('reports clear errors when FFmpeg/FFprobe version is below 4.4.0', async () => {
    const outdatedRunner: CommandVersionRunner = async (cmd) => ({
      stdout: `${cmd} version 4.2.7 Copyright (c) 2000-2020`,
    });

    const status = await checkFfmpegEnvironment({ runner: outdatedRunner });
    expect(status.ffmpegAvailable).toBe(true);
    expect(status.ffprobeAvailable).toBe(true);
    expect(status.meetsMinimumVersion).toBe(false);
    expect(status.issues).toHaveLength(2);
    expect(status.errorMessage).toContain('4.2.7');
    expect(status.errorMessage).toContain('4.4.0');

    await expect(assertFfmpegEnvironment({ runner: outdatedRunner })).rejects.toThrow(/4\.2\.7/);
  });

  it('fails createApp() immediately with clear error when FFmpeg check fails', async () => {
    await expect(
      createApp({
        verifyFfmpeg: () =>
          assertFfmpegEnvironment({
            runner: async () => {
              throw new Error('ENOENT');
            },
          }),
      })
    ).rejects.toThrow(/Requisitos de FFmpeg\/FFprobe no cumplidos/);
  });

  it('confirms real system FFmpeg and FFprobe satisfy >= 4.4.0', async () => {
    const status = await assertFfmpegEnvironment();
    expect(status.ffmpegAvailable).toBe(true);
    expect(status.ffprobeAvailable).toBe(true);
    expect(status.meetsMinimumVersion).toBe(true);
    expect(status.ffmpegVersionParsed).not.toBeNull();
    expect(status.ffprobeVersionParsed).not.toBeNull();
  });
});

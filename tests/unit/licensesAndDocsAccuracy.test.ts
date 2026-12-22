import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkFfmpegEnvironment,
  detectFfmpegBuildLicenseProfile,
} from '../../src/server/media/ffmpegEngine';

const ROOT_DIR = path.resolve(__dirname, '../..');

describe('Fases A9 y A10 — Licencias, política FFmpeg y exactitud documental', () => {
  describe('A9: Detección de perfil de licencia FFmpeg (GPL vs LGPL vs nonfree)', () => {
    it('identifica correctamente builds GPL, LGPL comercial, nonfree y salidas desconocidas', () => {
      const gplOut = [
        'ffmpeg version 4.4.2-0ubuntu0.22.04.1 Copyright (c) 2000-2021 the FFmpeg developers',
        'configuration: --prefix=/usr --enable-gpl --enable-libx264 --enable-libx265 --enable-shared',
      ].join('\n');
      const gplInfo = detectFfmpegBuildLicenseProfile(gplOut);
      expect(gplInfo.profile).toBe('gpl');
      expect(gplInfo.gplEnabled).toBe(true);
      expect(gplInfo.lgplCommercialReady).toBe(false);
      expect(gplInfo.gplComponents).toEqual(expect.arrayContaining(['libx264', 'libx265']));

      const lgplOut = [
        'ffmpeg version 6.1.1 Copyright (c) 2000-2023 the FFmpeg developers',
        'configuration: --prefix=/usr --enable-shared --enable-libvpx --enable-libopus --enable-libopenh264',
      ].join('\n');
      const lgplInfo = detectFfmpegBuildLicenseProfile(lgplOut);
      expect(lgplInfo.profile).toBe('lgpl');
      expect(lgplInfo.gplEnabled).toBe(false);
      expect(lgplInfo.nonfreeEnabled).toBe(false);
      expect(lgplInfo.gplComponents).toEqual([]);
      expect(lgplInfo.lgplCommercialReady).toBe(true);

      const nonfreeOut = [
        'ffmpeg version 6.1.1',
        'configuration: --enable-gpl --enable-nonfree --enable-libfdk-aac',
      ].join('\n');
      const nonfreeInfo = detectFfmpegBuildLicenseProfile(nonfreeOut);
      expect(nonfreeInfo.profile).toBe('nonfree');
      expect(nonfreeInfo.nonfreeEnabled).toBe(true);
      expect(nonfreeInfo.lgplCommercialReady).toBe(false);

      const unknownInfo = detectFfmpegBuildLicenseProfile('ffmpeg version 4.4.2');
      expect(unknownInfo.profile).toBe('unknown');
      expect(unknownInfo.lgplCommercialReady).toBe(false);
    });

    it('detecta el perfil de licencia real del FFmpeg instalado en el entorno', async () => {
      const env = await checkFfmpegEnvironment();
      expect(env.ffmpegAvailable).toBe(true);
      expect(['gpl', 'lgpl', 'nonfree']).toContain(env.ffmpegLicenseInfo.profile);
    });
  });

  describe('A9: Inventario automático de licencias de dependencias npm', () => {
    it('inventaria todas las dependencias directas e instaladas sin licencias GPL/AGPL incompatibles y coincide con docs/THIRD_PARTY_LICENSES.md', async () => {
      const mod = (await import('../../scripts/generate-license-inventory.mjs')) as {
        collectDependencyLicenses: (rootDir?: string) => {
          project: { name: string; version: string; license: string };
          production: Array<{ name: string; version: string; license: string; compatibility: string }>;
          development: Array<{ name: string; version: string; license: string; compatibility: string }>;
          transitive: Array<{ name: string; version: string; license: string; compatibility: string }>;
          all: Array<{ name: string; version: string; license: string; compatibility: string }>;
        };
        classifyLicenseCompatibility: (spdx: string) => string;
      };

      const pkgJson = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')) as {
        name: string;
        license: string;
        dependencies: Record<string, string>;
        devDependencies: Record<string, string>;
      };

      expect(pkgJson.name).toBe('narrative-editor');
      expect(pkgJson.license).toBe('MPL-2.0');

      const inventory = mod.collectDependencyLicenses(ROOT_DIR);
      const prodNames = new Set(inventory.production.map((d) => d.name));
      const devNames = new Set(inventory.development.map((d) => d.name));

      for (const depName of Object.keys(pkgJson.dependencies)) {
        expect(prodNames.has(depName)).toBe(true);
      }
      for (const depName of Object.keys(pkgJson.devDependencies)) {
        expect(devNames.has(depName)).toBe(true);
      }

      // No npm dependency in production, dev, or transitive may carry incompatible GPL/AGPL
      const incompatible = inventory.all.filter((d) => d.compatibility === 'incompatibilidad-gpl');
      expect(incompatible).toEqual([]);

      // Verify classifier behavior on edge cases
      expect(mod.classifyLicenseCompatibility('MIT')).toBe('compatible');
      expect(mod.classifyLicenseCompatibility('MPL-2.0')).toBe('copyleft-debil');
      expect(mod.classifyLicenseCompatibility('(MIT OR GPL-3.0)')).toBe('compatible');
      expect(mod.classifyLicenseCompatibility('GPL-3.0-only')).toBe('incompatibilidad-gpl');

      // Verify docs/THIRD_PARTY_LICENSES.md exists and lists every direct dependency
      const inventoryDocPath = path.join(ROOT_DIR, 'docs', 'THIRD_PARTY_LICENSES.md');
      expect(fs.existsSync(inventoryDocPath)).toBe(true);
      const docContent = fs.readFileSync(inventoryDocPath, 'utf8');
      expect(docContent).toContain('MPL-2.0');
      expect(docContent).toContain('docs/FFMPEG_LICENSING_POLICY.md');
      for (const depName of [
        ...Object.keys(pkgJson.dependencies),
        ...Object.keys(pkgJson.devDependencies),
      ]) {
        expect(docContent).toContain(`\`${depName}\``);
      }
    });
  });

  describe('A10: Exactitud documental y trazabilidad contra pruebas reales', () => {
    it('documenta la política FFmpeg GPL vs LGPL y los códecs/filtros que se pierden', () => {
      const policyPath = path.join(ROOT_DIR, 'docs', 'FFMPEG_LICENSING_POLICY.md');
      expect(fs.existsSync(policyPath)).toBe(true);
      const content = fs.readFileSync(policyPath, 'utf8');

      expect(content).toContain('--enable-gpl');
      expect(content).toContain('LGPL');
      expect(content).toContain('libx264');
      expect(content).toContain('libx265');
      expect(content).toContain('libxvid');
      expect(content).toContain('vf_eq');
      expect(content).toContain('libvpx-vp9');
      expect(content).toContain('libopus');
      expect(content).toContain('libopenh264');
      expect(content).toContain('h264_mf');
    });

    it('verifica que ROADMAP.md clasifica honestamente Fases 2 y 3 como PARCIAL y que todos los archivos de prueba citados existen', () => {
      const roadmapPath = path.join(ROOT_DIR, 'ROADMAP.md');
      const roadmap = fs.readFileSync(roadmapPath, 'utf8');

      expect(roadmap).toMatch(/### Fase 2 .*PARCIAL/);
      expect(roadmap).toMatch(/### Fase 3 .*PARCIAL/);

      // Every test file path referenced in ROADMAP.md must exist on disk
      const citedTests = Array.from(roadmap.matchAll(/tests\/(?:unit|integration)\/[a-zA-Z0-9_.-]+\.test\.ts/g)).map(
        (m) => m[0]
      );
      expect(citedTests.length).toBeGreaterThanOrEqual(10);
      for (const relTestPath of new Set(citedTests)) {
        expect(fs.existsSync(path.join(ROOT_DIR, relTestPath))).toBe(true);
      }
    });

    it('verifica que docs/PROJECT_FORMAT.md cubre todos los campos vigentes del esquema .narrative v1.1.0', () => {
      const formatPath = path.join(ROOT_DIR, 'docs', 'PROJECT_FORMAT.md');
      const content = fs.readFileSync(formatPath, 'utf8');

      const requiredSchemaTerms = [
        'formatVersion',
        'workMode',
        'nodeCacheMemoryLimitMb',
        'masterLimiterEnabled',
        'masterLimiterCeilingDb',
        'colorTag',
        'heightPx',
        'groupId',
        'groupCollapsed',
        'markers',
        'effects[]',
        'duckingThresholdDb',
        'duckingRatio',
        'duckingAttackMs',
        'duckingReleaseMs',
        'lut3d',
        'nodeGraph',
        'scene3d',
        'backups/snapshots/',
        '.export_jobs/',
      ];

      for (const term of requiredSchemaTerms) {
        expect(content).toContain(term);
      }
    });
  });
});

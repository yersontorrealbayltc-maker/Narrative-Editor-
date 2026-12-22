#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT_DIR = path.resolve(__dirname, '..');

function normalizeLicenseField(pkg) {
  if (typeof pkg.license === 'string' && pkg.license.trim()) {
    return pkg.license.trim();
  }
  if (pkg.license && typeof pkg.license === 'object' && typeof pkg.license.type === 'string') {
    return pkg.license.type.trim();
  }
  if (Array.isArray(pkg.licenses) && pkg.licenses.length > 0) {
    const names = pkg.licenses
      .map((entry) => (typeof entry === 'string' ? entry : entry?.type))
      .filter(Boolean);
    if (names.length > 0) {
      return `(${names.join(' OR ')})`;
    }
  }
  return 'UNKNOWN';
}

function normalizeRepository(repo) {
  if (!repo) return '—';
  const raw = typeof repo === 'string' ? repo : repo.url;
  if (!raw || typeof raw !== 'string') return '—';
  return raw
    .replace(/^git\+/, '')
    .replace(/^git:\/\//, 'https://')
    .replace(/\.git$/, '')
    .trim();
}

function normalizeAuthor(author) {
  if (!author) return '—';
  if (typeof author === 'string') return author.trim() || '—';
  if (typeof author === 'object' && typeof author.name === 'string') {
    return author.name.trim() || '—';
  }
  return '—';
}

export function classifyLicenseCompatibility(spdx) {
  const upper = String(spdx || 'UNKNOWN').toUpperCase();
  if (upper === 'UNKNOWN') return 'revisar';

  // Dual licenses using OR are compatible if at least one permissive/weak-copyleft option exists
  if (/\bOR\b/.test(upper)) {
    const tokens = upper
      .replace(/[()]/g, ' ')
      .split(/\bOR\b/)
      .map((t) => t.trim())
      .filter(Boolean);
    if (tokens.some((t) => classifyLicenseCompatibility(t) === 'compatible')) {
      return 'compatible';
    }
    if (tokens.some((t) => classifyLicenseCompatibility(t) === 'copyleft-debil')) {
      return 'copyleft-debil';
    }
  }

  if (/\b(AGPL|GPL)\b/.test(upper) && !/\bLGPL\b/.test(upper)) {
    return 'incompatibilidad-gpl';
  }
  if (/\b(MPL|LGPL|EPL)\b/.test(upper)) {
    return 'copyleft-debil';
  }
  if (
    /\b(MIT|APACHE-2\.0|APACHE|ISC|BSD-2-CLAUSE|BSD-3-CLAUSE|BSD|0BSD|CC0-1\.0|CC-BY-4\.0|BLUEOAK-1\.0\.0|UNLICENSE|ZLIB|WTFPL|PYTHON-2\.0|ARTISTIC-2\.0)\b/.test(
      upper
    )
  ) {
    return 'compatible';
  }
  return 'revisar';
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function collectDependencyLicenses(rootDir = DEFAULT_ROOT_DIR) {
  const rootPkgPath = path.join(rootDir, 'package.json');
  const rootPkg = readJsonSafe(rootPkgPath);
  if (!rootPkg) {
    throw new Error(`No se pudo leer ${rootPkgPath}`);
  }

  const prodDirect = new Set(Object.keys(rootPkg.dependencies ?? {}));
  const devDirect = new Set(Object.keys(rootPkg.devDependencies ?? {}));
  const nodeModulesDir = path.join(rootDir, 'node_modules');

  const records = new Map();

  const inspectPackageDir = (pkgDir) => {
    const pkgJsonPath = path.join(pkgDir, 'package.json');
    if (!fs.existsSync(pkgJsonPath)) return;
    const pkg = readJsonSafe(pkgJsonPath);
    if (!pkg || typeof pkg.name !== 'string') return;

    const license = normalizeLicenseField(pkg);
    const scope = prodDirect.has(pkg.name)
      ? 'production'
      : devDirect.has(pkg.name)
        ? 'development'
        : 'transitive';

    const key = `${pkg.name}@${pkg.version ?? '0.0.0'}`;
    if (!records.has(key)) {
      records.set(key, {
        name: pkg.name,
        version: String(pkg.version ?? '0.0.0'),
        declaredRange:
          scope === 'production'
            ? String(rootPkg.dependencies[pkg.name] ?? '')
            : scope === 'development'
              ? String(rootPkg.devDependencies[pkg.name] ?? '')
              : '',
        scope,
        license,
        compatibility: classifyLicenseCompatibility(license),
        author: normalizeAuthor(pkg.author),
        repository: normalizeRepository(pkg.repository),
      });
    }
  };

  if (fs.existsSync(nodeModulesDir)) {
    const entries = fs.readdirSync(nodeModulesDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      if (entry.name.startsWith('.')) continue;

      const fullPath = path.join(nodeModulesDir, entry.name);
      if (entry.name.startsWith('@')) {
        const scopedEntries = fs.readdirSync(fullPath, { withFileTypes: true });
        for (const scoped of scopedEntries) {
          if (!scoped.isDirectory() && !scoped.isSymbolicLink()) continue;
          inspectPackageDir(path.join(fullPath, scoped.name));
        }
      } else {
        inspectPackageDir(fullPath);
      }
    }
  }

  const all = Array.from(records.values()).sort((a, b) => a.name.localeCompare(b.name));
  const production = all.filter((r) => r.scope === 'production');
  const development = all.filter((r) => r.scope === 'development');
  const transitive = all.filter((r) => r.scope === 'transitive');

  const summaryCounts = new Map();
  for (const item of all) {
    summaryCounts.set(item.license, (summaryCounts.get(item.license) ?? 0) + 1);
  }
  const licenseSummary = Array.from(summaryCounts.entries())
    .map(([license, count]) => ({
      license,
      count,
      compatibility: classifyLicenseCompatibility(license),
    }))
    .sort((a, b) => b.count - a.count || a.license.localeCompare(b.license));

  return {
    project: {
      name: String(rootPkg.name ?? 'narrative-editor'),
      version: String(rootPkg.version ?? '0.0.0'),
      license: String(rootPkg.license ?? 'MPL-2.0'),
    },
    production,
    development,
    transitive,
    all,
    licenseSummary,
  };
}

function escapeCell(value) {
  return String(value ?? '—').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function compatibilityLabel(code) {
  switch (code) {
    case 'compatible':
      return 'Compatible (permisiva)';
    case 'copyleft-debil':
      return 'Compatible (copyleft débil)';
    case 'incompatibilidad-gpl':
      return 'Incompatible GPL (revisar)';
    default:
      return 'Revisar manualmente';
  }
}

export function renderLicenseInventoryMarkdown(inventory) {
  const lines = [
    '# Inventario de Licencias de Dependencias de Terceros',
    '',
    '> Archivo generado automáticamente mediante `npm run licenses:inventory` (`scripts/generate-license-inventory.mjs`) a partir de `package.json` y `node_modules`. No editar manualmente.',
    '',
    `- **Proyecto**: \`${inventory.project.name}\` v\`${inventory.project.version}\``,
    `- **Licencia del núcleo**: **${inventory.project.license}** (modelo OpenCommercial)`,
    `- **Dependencias directas de producción**: ${inventory.production.length}`,
    `- **Dependencias directas de desarrollo**: ${inventory.development.length}`,
    `- **Dependencias transitivas instaladas en \`node_modules\`**: ${inventory.transitive.length}`,
    `- **Total de paquetes inventariados**: ${inventory.all.length}`,
    '- **Herramienta externa FFmpeg / FFprobe**: ver política detallada en [`docs/FFMPEG_LICENSING_POLICY.md`](./FFMPEG_LICENSING_POLICY.md).',
    '',
    '## 1. Resumen por licencia SPDX',
    '',
    '| Licencia SPDX | Paquetes | Evaluación MPL-2.0 / OpenCommercial |',
    '| :--- | ---: | :--- |',
  ];

  for (const row of inventory.licenseSummary) {
    lines.push(
      `| \`${escapeCell(row.license)}\` | ${row.count} | ${compatibilityLabel(row.compatibility)} |`
    );
  }

  lines.push(
    '',
    '## 2. Dependencias directas de producción (`dependencies`)',
    '',
    '| Paquete | Versión instalada | Rango declarado | Licencia | Evaluación |',
    '| :--- | :--- | :--- | :--- | :--- |'
  );

  for (const dep of inventory.production) {
    lines.push(
      `| \`${escapeCell(dep.name)}\` | \`${escapeCell(dep.version)}\` | \`${escapeCell(dep.declaredRange)}\` | \`${escapeCell(dep.license)}\` | ${compatibilityLabel(dep.compatibility)} |`
    );
  }

  lines.push(
    '',
    '## 3. Dependencias directas de desarrollo (`devDependencies`)',
    '',
    '| Paquete | Versión instalada | Rango declarado | Licencia | Evaluación |',
    '| :--- | :--- | :--- | :--- | :--- |'
  );

  for (const dep of inventory.development) {
    lines.push(
      `| \`${escapeCell(dep.name)}\` | \`${escapeCell(dep.version)}\` | \`${escapeCell(dep.declaredRange)}\` | \`${escapeCell(dep.license)}\` | ${compatibilityLabel(dep.compatibility)} |`
    );
  }

  lines.push(
    '',
    '## 4. Dependencias transitivas instaladas (`node_modules`)',
    '',
    '| Paquete | Versión | Licencia | Evaluación |',
    '| :--- | :--- | :--- | :--- |'
  );

  for (const dep of inventory.transitive) {
    lines.push(
      `| \`${escapeCell(dep.name)}\` | \`${escapeCell(dep.version)}\` | \`${escapeCell(dep.license)}\` | ${compatibilityLabel(dep.compatibility)} |`
    );
  }

  lines.push('');
  return lines.join('\n');
}

function main() {
  const args = new Set(process.argv.slice(2));
  const checkOnly = args.has('--check');
  const outPath = path.join(DEFAULT_ROOT_DIR, 'docs', 'THIRD_PARTY_LICENSES.md');

  const inventory = collectDependencyLicenses(DEFAULT_ROOT_DIR);
  const rendered = renderLicenseInventoryMarkdown(inventory);

  if (checkOnly) {
    if (!fs.existsSync(outPath)) {
      console.error(`Falta el archivo de inventario: ${outPath}. Ejecuta 'npm run licenses:inventory'.`);
      process.exit(1);
    }
    const existing = fs.readFileSync(outPath, 'utf8');
    if (existing !== rendered) {
      console.error(
        `El inventario ${outPath} está desactualizado respecto a package.json/node_modules. Ejecuta 'npm run licenses:inventory'.`
      );
      process.exit(1);
    }
    console.log(
      `Inventario de licencias verificado (${inventory.all.length} paquetes: ${inventory.production.length} prod, ${inventory.development.length} dev, ${inventory.transitive.length} transitivos).`
    );
    return;
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, rendered, 'utf8');
  console.log(
    `Generado ${outPath} (${inventory.all.length} paquetes: ${inventory.production.length} prod, ${inventory.development.length} dev, ${inventory.transitive.length} transitivos).`
  );
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectExecution) {
  main();
}

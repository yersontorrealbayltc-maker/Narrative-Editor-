import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isValidProjectId } from '../../core/validation';

export class SecurityPathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SecurityPathError';
  }
}

export function getProjectsRoot(): string {
  const configured = process.env.NARRATIVE_PROJECTS_DIR;
  return configured
    ? path.resolve(configured)
    : path.resolve(process.cwd(), 'workspace_data', 'projects');
}

function isInsideResolved(baseResolved: string, targetResolved: string): boolean {
  const relative = path.relative(baseResolved, targetResolved);
  return (
    relative === '' ||
    (!relative.startsWith('..') && !path.isAbsolute(relative))
  );
}

export function resolveWithin(baseDir: string, ...segments: string[]): string {
  for (const seg of segments) {
    if (typeof seg !== 'string' || seg.includes('\0')) {
      throw new SecurityPathError('Acceso denegado: segmento de ruta inválido.');
    }
  }
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);

  if (isInsideResolved(resolvedBase, resolvedTarget)) {
    return resolvedTarget;
  }

  throw new SecurityPathError(
    `Acceso denegado: la ruta solicitada escapa del directorio permitido.`
  );
}

async function realpathNearestAncestor(targetPath: string): Promise<string> {
  let current = path.resolve(targetPath);
  while (true) {
    try {
      return await fs.realpath(current);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) {
        return current;
      }
      current = parent;
    }
  }
}

/**
 * Resolves a path within baseDir both lexically AND by resolving symlinks
 * along existing ancestors and the target itself, blocking symlink escapes.
 */
export async function resolveWithinRealpath(
  baseDir: string,
  ...segments: string[]
): Promise<string> {
  const lexicalTarget = resolveWithin(baseDir, ...segments);
  const realBase = await realpathNearestAncestor(baseDir);

  // Reject if an existing target or intermediate component resolves outside realBase
  const realTargetAncestor = await realpathNearestAncestor(lexicalTarget);
  if (!isInsideResolved(realBase, realTargetAncestor)) {
    throw new SecurityPathError(
      'Acceso denegado: enlace simbólico fuera del directorio permitido.'
    );
  }

  // Also verify every existing path component from baseDir down to lexicalTarget is not a symlink escaping baseDir
  const relFromBase = path.relative(path.resolve(baseDir), lexicalTarget);
  if (relFromBase) {
    const parts = relFromBase.split(path.sep).filter(Boolean);
    let cursor = path.resolve(baseDir);
    for (const part of parts) {
      cursor = path.join(cursor, part);
      try {
        const stat = await fs.lstat(cursor);
        if (stat.isSymbolicLink()) {
          const resolvedLink = await fs.realpath(cursor);
          if (!isInsideResolved(realBase, resolvedLink)) {
            throw new SecurityPathError(
              'Acceso denegado: enlace simbólico apunta fuera del proyecto.'
            );
          }
        }
      } catch (err) {
        if (err instanceof SecurityPathError) throw err;
        // Stop checking once path segment does not yet exist on disk
        break;
      }
    }
  }

  return lexicalTarget;
}

function realpathNearestAncestorSync(targetPath: string): string {
  let current = path.resolve(targetPath);
  while (true) {
    try {
      return fsSync.realpathSync(current);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) {
        return current;
      }
      current = parent;
    }
  }
}

export function resolveWithinRealpathSync(baseDir: string, ...segments: string[]): string {
  const lexicalTarget = resolveWithin(baseDir, ...segments);
  const realBase = realpathNearestAncestorSync(baseDir);

  const realTargetAncestor = realpathNearestAncestorSync(lexicalTarget);
  if (!isInsideResolved(realBase, realTargetAncestor)) {
    throw new SecurityPathError(
      'Acceso denegado: enlace simbólico fuera del directorio permitido.'
    );
  }

  const relFromBase = path.relative(path.resolve(baseDir), lexicalTarget);
  if (relFromBase) {
    const parts = relFromBase.split(path.sep).filter(Boolean);
    let cursor = path.resolve(baseDir);
    for (const part of parts) {
      cursor = path.join(cursor, part);
      try {
        const stat = fsSync.lstatSync(cursor);
        if (stat.isSymbolicLink()) {
          const resolvedLink = fsSync.realpathSync(cursor);
          if (!isInsideResolved(realBase, resolvedLink)) {
            throw new SecurityPathError(
              'Acceso denegado: enlace simbólico apunta fuera del proyecto.'
            );
          }
        }
      } catch (err) {
        if (err instanceof SecurityPathError) throw err;
        break;
      }
    }
  }

  return lexicalTarget;
}

export function resolveProjectDir(projectId: string, rootDir = getProjectsRoot()): string {
  if (!isValidProjectId(projectId)) {
    throw new SecurityPathError(`Identificador de proyecto inválido: "${projectId}"`);
  }
  return resolveWithin(rootDir, projectId);
}

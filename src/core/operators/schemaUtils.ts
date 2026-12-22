import { buildBezierTrackFfmpegExpr } from '../mograph/bezierGraph';
import type { NodeParamKeyframe } from '../types';
import type { OperatorParamSchema } from './types';

export function validateParamsBySchema(
  schema: OperatorParamSchema[],
  params: Record<string, number | string | boolean>,
  ownerLabel: string
): string[] {
  const errors: string[] = [];
  for (const field of schema) {
    const val = params[field.key];
    if (val === undefined) {
      if (field.required) {
        errors.push(`Falta parámetro obligatorio "${field.key}" en "${ownerLabel}".`);
      }
      continue;
    }
    if (field.kind === 'number') {
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        errors.push(`Parámetro "${field.key}" debe ser un número finito en "${ownerLabel}".`);
        continue;
      }
      if (field.min !== undefined && val < field.min) {
        errors.push(
          `Parámetro "${field.key}" fuera de rango [${field.min}..${field.max ?? '∞'}] en "${ownerLabel}".`
        );
      } else if (field.max !== undefined && val > field.max) {
        errors.push(
          `Parámetro "${field.key}" fuera de rango [${field.min ?? '-∞'}..${field.max}] en "${ownerLabel}".`
        );
      }
    } else if (field.kind === 'boolean') {
      if (typeof val !== 'boolean') {
        errors.push(`Parámetro "${field.key}" debe ser booleano en "${ownerLabel}".`);
      }
    } else if (field.kind === 'enum') {
      const allowed = field.options?.map((o) => o.value) ?? [];
      if (typeof val !== 'string' || !allowed.includes(val)) {
        errors.push(
          `Parámetro "${field.key}" inválido ("${String(val)}") en "${ownerLabel}". Valores permitidos: ${allowed.join(', ')}.`
        );
      }
    } else if (field.kind === 'string') {
      if (typeof val !== 'string') {
        errors.push(`Parámetro "${field.key}" debe ser texto en "${ownerLabel}".`);
      }
    }
  }
  return errors;
}

export function defaultsFromSchema(
  schema: OperatorParamSchema[]
): Record<string, number | string | boolean> {
  const defaults: Record<string, number | string | boolean> = {};
  for (const field of schema) {
    defaults[field.key] = field.defaultValue;
  }
  return defaults;
}

/**
 * Compiles a piecewise FFmpeg time expression for a NodeParamKeyframe track,
 * matching evaluateNodeParamAtTime (including Fase B7 cubic Bézier curves & hold) exactly.
 */
export function buildNodeParamTimeExpr(
  keyframes: NodeParamKeyframe[] | undefined,
  paramKey: string,
  timeVar: 't' | 'T',
  minVal?: number,
  maxVal?: number
): string | null {
  if (!keyframes || keyframes.length === 0) return null;
  const matching = keyframes.filter(
    (k) => k.paramKey === paramKey && Number.isFinite(k.timeSec) && Number.isFinite(k.value)
  );
  if (matching.length === 0) return null;
  return buildBezierTrackFfmpegExpr(matching, timeVar, minVal, maxVal);
}

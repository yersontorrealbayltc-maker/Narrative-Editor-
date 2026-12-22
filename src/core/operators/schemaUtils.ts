import { clamp } from '../editing/evaluation';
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
 * matching evaluateNodeParamAtTime easing curves exactly.
 */
export function buildNodeParamTimeExpr(
  keyframes: NodeParamKeyframe[] | undefined,
  paramKey: string,
  timeVar: 't' | 'T',
  minVal?: number,
  maxVal?: number
): string | null {
  if (!keyframes || keyframes.length === 0) return null;
  const sorted = keyframes
    .filter((k) => k.paramKey === paramKey && Number.isFinite(k.timeSec) && Number.isFinite(k.value))
    .sort((a, b) => a.timeSec - b.timeSec);
  if (sorted.length === 0) return null;

  const deduped: NodeParamKeyframe[] = [];
  for (const k of sorted) {
    const val =
      minVal !== undefined && maxVal !== undefined ? clamp(k.value, minVal, maxVal) : k.value;
    const prev = deduped[deduped.length - 1];
    if (prev && Math.abs(prev.timeSec - k.timeSec) < 0.001) {
      deduped[deduped.length - 1] = { ...k, value: val };
    } else {
      deduped.push({ ...k, value: val });
    }
  }

  if (deduped.length === 1) {
    return deduped[0].value.toFixed(4);
  }

  const buildSeg = (a: NodeParamKeyframe, b: NodeParamKeyframe): string => {
    const span = Math.max(0.0001, b.timeSec - a.timeSec);
    const u = `min(max(((${timeVar})-${a.timeSec.toFixed(4)})/${span.toFixed(4)},0),1)`;
    let eased: string;
    switch (b.easing) {
      case 'ease-in':
        eased = `pow(${u},2)`;
        break;
      case 'ease-out':
        eased = `(1-pow(1-${u},2))`;
        break;
      case 'ease-in-out':
        eased = `if(lt(${u},0.5),2*pow(${u},2),1-pow(-2*${u}+2,2)/2)`;
        break;
      case 'linear':
      default:
        eased = u;
        break;
    }
    const delta = b.value - a.value;
    if (Math.abs(delta) < 1e-6) return a.value.toFixed(4);
    return `(${a.value.toFixed(4)}+(${delta.toFixed(4)})*${eased})`;
  };

  let expr = deduped[deduped.length - 1].value.toFixed(4);
  for (let i = deduped.length - 2; i >= 0; i--) {
    const a = deduped[i];
    const b = deduped[i + 1];
    expr = `if(lt(${timeVar},${b.timeSec.toFixed(4)}),${buildSeg(a, b)},${expr})`;
  }
  expr = `if(lte(${timeVar},${deduped[0].timeSec.toFixed(4)}),${deduped[0].value.toFixed(4)},${expr})`;

  if (minVal !== undefined && maxVal !== undefined) {
    return `min(max(${expr},${minVal}),${maxVal})`;
  }
  return expr;
}

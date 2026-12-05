import { createHash } from 'node:crypto';

export class InputError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export function obj(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || ![null, Object.prototype].includes(Object.getPrototypeOf(value))) {
    throw new InputError('object', label + '须为对象');
  }
  return value as Record<string, unknown>;
}

export function keys(row: Record<string, unknown>, accepted: readonly string[], label: string): void {
  for (const key of Object.keys(row)) {
    if (!accepted.includes(key)) {
      throw new InputError('key', label + '含未知字段 ' + key);
    }
  }
}

export function list(value: unknown, min: number, max: number, label: string): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    throw new InputError('list', label + '的数组长度不合规');
  }
  return value;
}

export function text(value: unknown, max: number, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max
      || /[\p{Cc}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/u.test(value)) {
    throw new InputError('text', label + '须为有效的非空文本');
  }
  return value;
}

export function id(value: unknown, label: string): string {
  const s = text(value, 64, label);
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/u.test(s)) {
    throw new InputError('id', label + '包含非法标识');
  }
  return s;
}

export function int(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new InputError('number', label + '不在整数范围内');
  }
  return value;
}

export function one<T extends string>(value: unknown, options: readonly T[], label: string): T {
  if (!options.includes(value as T)) {
    throw new InputError('enum', label + '不在允许值内');
  }
  return value as T;
}

export function unique<T>(rows: readonly T[], key: (row: T) => string, label: string): void {
  const ids = new Set<string>();
  for (const row of rows) {
    const value = key(row);
    if (ids.has(value)) {
      throw new InputError('duplicate', label + '重复 ' + value);
    }
    ids.add(value);
  }
}

export function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const body = JSON.stringify(value);
    if (body === undefined || (typeof value === 'number' && !Number.isFinite(value))) {
      throw new InputError('json', '不能编码非 JSON 值');
    }
    return body;
  }
  if (Array.isArray(value)) {
    return '[' + value.map(canonical).join(',') + ']';
  }
  const row = value as Record<string, unknown>;
  return '{' + Object.keys(row).sort().map(k => JSON.stringify(k) + ':' + canonical(row[k])).join(',') + '}';
}

export function sha(value: unknown): string {
  return digest(canonical(value));
}

export function digest(body: string | Uint8Array): string {
  return createHash('sha256').update(body).digest('hex');
}

export function hash(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value)) {
    throw new InputError('hash', label + '需要完整 SHA-256');
  }
  return value;
}

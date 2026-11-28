import crypto from 'node:crypto';
import { argon2id } from '@noble/hashes/argon2';

const DEFAULT_MEMORY_KB = process.env.VITEST ? 1024 : 8192;
const DEFAULT_TIME_COST = process.env.VITEST ? 1 : 2;
const DEFAULT_PARALLELISM = 1;

/**
 * Hashes a plaintext password using RFC 9106 Argon2id and encodes in standard PHC format:
 * $argon2id$v=19$m=...,t=...,p=...$<salt_b64>$<hash_b64>
 */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const m = DEFAULT_MEMORY_KB;
  const t = DEFAULT_TIME_COST;
  const p = DEFAULT_PARALLELISM;
  const derived = argon2id(password, salt, { m, t, p, dkLen: 32 });
  const saltB64 = Buffer.from(salt).toString('base64').replace(/=+$/, '');
  const hashB64 = Buffer.from(derived).toString('base64').replace(/=+$/, '');
  return `$argon2id$v=19$m=${m},t=${t},p=${p}$${saltB64}$${hashB64}`;
}

export function verifyPassword(password: string, storedPhc: string): boolean {
  try {
    const parts = storedPhc.split('$');
    // ['', 'argon2id', 'v=19', 'm=...,t=...,p=...', saltB64, hashB64]
    if (parts.length !== 6 || parts[1] !== 'argon2id') {
      return false;
    }
    const paramMap = new Map<string, number>();
    for (const kv of parts[3].split(',')) {
      const [k, v] = kv.split('=');
      if (k && v) paramMap.set(k, Number.parseInt(v, 10));
    }
    const m = paramMap.get('m') ?? DEFAULT_MEMORY_KB;
    const t = paramMap.get('t') ?? DEFAULT_TIME_COST;
    const p = paramMap.get('p') ?? DEFAULT_PARALLELISM;
    const salt = Buffer.from(parts[4], 'base64');
    const expected = Buffer.from(parts[5], 'base64');
    const actual = Buffer.from(
      argon2id(password, salt, { m, t, p, dkLen: expected.length })
    );
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

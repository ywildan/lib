import crypto from 'node:crypto';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * Generates a 26-char lexicographically sortable ULID-compatible identifier.
 */
export function newId(): string {
  let time = Date.now();
  let timePart = '';
  for (let i = 9; i >= 0; i--) {
    const mod = time % 32;
    timePart = CROCKFORD[mod] + timePart;
    time = Math.floor(time / 32);
  }

  const rand = crypto.randomBytes(16);
  let randPart = '';
  for (let i = 0; i < 16; i++) {
    randPart += CROCKFORD[rand[i] & 31];
  }
  return timePart + randPart;
}

export function newToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

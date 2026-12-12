import { randomBytes } from 'crypto';

export const PUBLIC_ID_LENGTH = 11;
const PUBLIC_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;

// 8 random bytes → 11 base64url characters: short for URLs and not
// enumerable, which Phase 04's unlisted videos rely on.
export function generatePublicId(): string {
  return randomBytes(8).toString('base64url');
}

export function isValidPublicId(value: string): boolean {
  return PUBLIC_ID_PATTERN.test(value);
}

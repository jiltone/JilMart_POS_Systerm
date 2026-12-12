import crypto from 'crypto';

// PINs are stored as "scrypt$<salt>$<hash>" — never in plain text.
export function hashPin(pin: string | number): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pin), salt, 32).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPin(pin: string | number, stored: string | null | undefined): boolean {
  if (!stored || !stored.startsWith('scrypt$')) return false;
  const [, salt, hash] = stored.split('$');
  const test = crypto.scryptSync(String(pin), salt, 32);
  return crypto.timingSafeEqual(test, Buffer.from(hash, 'hex'));
}

export function isHashed(stored: unknown): boolean {
  return typeof stored === 'string' && stored.startsWith('scrypt$');
}

export function validPinFormat(pin: unknown): boolean {
  return /^\d{4}$/.test(String(pin || ''));
}

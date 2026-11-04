const crypto = require('crypto');

// PINs are stored as "scrypt$<salt>$<hash>" — never in plain text.
function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(pin), salt, 32).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

function verifyPin(pin, stored) {
  if (!stored || !stored.startsWith('scrypt$')) return false;
  const [, salt, hash] = stored.split('$');
  const test = crypto.scryptSync(String(pin), salt, 32);
  return crypto.timingSafeEqual(test, Buffer.from(hash, 'hex'));
}

function isHashed(stored) { return typeof stored === 'string' && stored.startsWith('scrypt$'); }

function validPinFormat(pin) { return /^\d{4}$/.test(String(pin || '')); }

module.exports = { hashPin, verifyPin, isHashed, validPinFormat };

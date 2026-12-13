// Locks and unlocks cloud backups with the shop's backup password.
// File format (.jmb): "JMB1" | salt(16) | iv(12) | tag(16) | AES-256-GCM(gzip(db))
// No database access here, so restore tools and tests can use it on their own.
const zlib   = require('zlib');
const crypto = require('crypto');

const MAGIC = Buffer.from('JMB1');

function keyFor(password, salt) { return crypto.scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 }); }

function encrypt(plain, password) {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyFor(password, salt), iv);
  const body = Buffer.concat([cipher.update(zlib.gzipSync(plain, { level: 9 })), cipher.final()]);
  return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), body]);
}

function decrypt(buf, password) {
  if (buf.length < 48 || !buf.subarray(0, 4).equals(MAGIC)) throw new Error('This is not a JilMart cloud backup file');
  const salt = buf.subarray(4, 20), iv = buf.subarray(20, 32), tag = buf.subarray(32, 48);
  const d = crypto.createDecipheriv('aes-256-gcm', keyFor(password, salt), iv);
  d.setAuthTag(tag);
  try { return zlib.gunzipSync(Buffer.concat([d.update(buf.subarray(48)), d.final()])); }
  catch { throw new Error('Wrong backup password, or the file is damaged'); }
}

module.exports = { encrypt, decrypt };

// Cloud backup: every local backup is compressed, locked with the shop's own
// password (AES-256-GCM) and uploaded to S3-compatible storage — Cloudflare R2,
// Backblaze B2, AWS S3, Wasabi … The storage company only ever sees scrambled
// bytes; without the password nobody (including us) can open a backup.
//
// File format (.jmb): "JMB1" | salt(16) | iv(12) | tag(16) | gzip(db) encrypted
const fs     = require('fs');
const path   = require('path');
const { AwsClient } = require('aws4fetch');
const db = require('../db');

const MIN_KEEP = 7;               // never prune below this many cloud copies
const STALE_MS = 48 * 60 * 60 * 1000;

const KEYS = ['cloud_enabled', 'cloud_endpoint', 'cloud_region', 'cloud_bucket', 'cloud_folder',
  'cloud_access_key', 'cloud_secret_key', 'cloud_password', 'cloud_keep_days',
  'cloud_last_ok_at', 'cloud_last_file', 'cloud_last_size', 'cloud_last_error', 'cloud_last_fail_at'];
const SECRETS = ['cloud_secret_key', 'cloud_password'];

function cfg() {
  const c = {};
  for (const r of db.prepare(`SELECT key,value FROM settings WHERE key IN (${KEYS.map(() => '?').join(',')})`).all(...KEYS)) c[r.key] = r.value;
  return c;
}
function setStatus(obj) {
  const st = db.prepare('INSERT OR REPLACE INTO settings (key,value,updated_at) VALUES (?,?,CURRENT_TIMESTAMP)');
  db.transaction(() => { for (const [k, v] of Object.entries(obj)) st.run(k, String(v ?? '')); })();
}

const configured = (c = cfg()) => !!(c.cloud_endpoint && c.cloud_bucket && c.cloud_access_key && c.cloud_secret_key && c.cloud_password);
const enabled = (c = cfg()) => c.cloud_enabled === '1' && configured(c);

const { encrypt, decrypt } = require('./backupCrypto');

// ── Storage (S3 API, path-style URLs) ────────────────────────────────────────
function regionFor(c) {
  if (c.cloud_region) return c.cloud_region;
  const m = /s3[.-]([a-z0-9-]+)\.(?:backblazeb2|amazonaws|wasabisys)\.com/.exec(c.cloud_endpoint || '');
  return m ? m[1] : 'auto';
}
const folder = c => (c.cloud_folder || 'jilmart').replace(/^\/+|\/+$/g, '') + '/';
const enc = k => k.split('/').map(encodeURIComponent).join('/');

// Cloudflare shows the S3 address with the bucket on the end; accept that too
function cleanEndpoint(endpoint, bucket) {
  let e = String(endpoint || '').trim().replace(/\/+$/, '');
  const b = String(bucket || '').trim();
  if (b && e.toLowerCase().endsWith('/' + b.toLowerCase())) e = e.slice(0, -(b.length + 1));
  return e.replace(/\/+$/, '');
}

function store(c) {
  const endpoint = cleanEndpoint(c.cloud_endpoint, c.cloud_bucket);
  if (!/^https?:\/\//.test(endpoint)) throw new Error('The endpoint must start with https://');
  const aws = new AwsClient({ accessKeyId: c.cloud_access_key.trim(), secretAccessKey: c.cloud_secret_key.trim(),
    service: 's3', region: regionFor(c), retries: 2 });
  const base = `${endpoint}/${encodeURIComponent(c.cloud_bucket.trim())}`;

  async function call(method, url, body) {
    const r = await aws.fetch(url, { method, body, headers: body ? { 'Content-Type': 'application/octet-stream' } : {} });
    if (!r.ok) throw new Error(explain(r.status, await r.text().catch(() => '')));
    return r;
  }
  return {
    put: (key, body) => call('PUT', `${base}/${enc(key)}`, body),
    get: async key => Buffer.from(await (await call('GET', `${base}/${enc(key)}`)).arrayBuffer()),
    del: key => call('DELETE', `${base}/${enc(key)}`),
    async list(prefix) {
      const out = [];
      let token = '';
      do {
        const q = new URLSearchParams({ 'list-type': '2', prefix });
        if (token) q.set('continuation-token', token);
        const xml = await (await call('GET', `${base}?${q}`)).text();
        for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
          const tag = t => (new RegExp(`<${t}>([\\s\\S]*?)</${t}>`).exec(m[1]) || [])[1] || '';
          out.push({ key: unxml(tag('Key')), size: Number(tag('Size')) || 0, modified: tag('LastModified') });
        }
        token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? unxml((/<NextContinuationToken>([\s\S]*?)<\//.exec(xml) || [])[1] || '') : '';
      } while (token);
      return out;
    },
  };
}
const unxml = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

function explain(status, text) {
  const code = (/<Code>([^<]+)<\/Code>/.exec(text) || [])[1] || '';
  if (code === 'NoSuchBucket' || status === 404) return `Bucket not found (${code || status}). Check the bucket name and endpoint.`;
  if (/SignatureDoesNotMatch|InvalidAccessKeyId|InvalidToken/.test(code) || status === 401)
    return `The access key or secret key is wrong (${code || status}).`;
  if (status === 403) return `Access denied (${code || 403}). Give the key read and write access to this bucket.`;
  return `Cloud storage error ${status}${code ? ' ' + code : ''}`;
}

// ── Upload, prune, list, download ────────────────────────────────────────────
let running = null;     // one upload at a time

function uploadFile(file) {
  const job = (running || Promise.resolve()).then(() => doUpload(file));
  const tail = job.catch(() => { /* the caller gets the error; the queue just moves on */ });
  running = tail;
  void tail.then(() => { if (running === tail) running = null; });
  return job;
}

async function doUpload(file) {
  const c = cfg();
  if (!configured(c)) throw new Error('Cloud backup is not set up');
  const name = path.basename(file) + '.jmb';
  try {
    const s = store(c);
    const body = encrypt(fs.readFileSync(file), c.cloud_password);
    await s.put(folder(c) + name, body);
    setStatus({ cloud_last_ok_at: new Date().toISOString(), cloud_last_file: path.basename(file), cloud_last_size: body.length, cloud_last_error: '' });
    console.log(`  ☁️  Cloud backup uploaded: ${name} (${Math.round(body.length / 1024)} KB)`);
    await prune(s, c).catch(e => console.error('  ⚠️  Cloud prune failed:', e.message));
    return { file: name, size: body.length };
  } catch (e) {
    setStatus({ cloud_last_error: e.message, cloud_last_fail_at: new Date().toISOString() });
    console.error('  ❌ Cloud backup failed:', e.message);
    throw e;
  }
}

// Keeps cloud copies for N days (default 30), and never fewer than 7
async function prune(s, c) {
  const days = Math.max(1, Number(c.cloud_keep_days) || 30);
  const cutoff = Date.now() - days * 86400000;
  const all = (await s.list(folder(c))).filter(o => /jilmart-.*\.db\.jmb$/.test(o.key)).sort((a, b) => b.key.localeCompare(a.key));
  for (const o of all.slice(MIN_KEEP)) {
    const t = Date.parse(o.modified);
    if (t && t < cutoff) await s.del(o.key);
  }
}

async function listCloud() {
  const c = cfg();
  const s = store(c);
  return (await s.list(folder(c))).filter(o => /\.jmb$/.test(o.key))
    .map(o => ({ file: o.key.slice(folder(c).length), size: o.size, created_at: o.modified }))
    .sort((a, b) => b.file.localeCompare(a.file));
}

async function download(file) {
  if (!/^[\w.-]+\.jmb$/.test(file)) throw new Error('Bad file name');
  const c = cfg();
  return decrypt(await store(c).get(folder(c) + file), c.cloud_password);
}

// Round trip with a tiny file: write, list, read back, unlock, delete
async function test() {
  const c = cfg();
  if (!configured(c)) throw new Error('Fill in the endpoint, bucket, both keys and the backup password first');
  const s = store(c);
  const key = folder(c) + `connection-test-${Date.now()}.jmb`;
  const sample = Buffer.from('JilMart cloud backup test ' + new Date().toISOString());
  await s.put(key, encrypt(sample, c.cloud_password));
  try {
    const listed = await s.list(folder(c));
    if (!listed.some(o => o.key === key)) throw new Error('The test file was written but does not show in the list');
    if (!decrypt(await s.get(key), c.cloud_password).equals(sample)) throw new Error('The test file came back different');
  } finally { await s.del(key).catch(() => {}); }
  return { ok: true, region: regionFor(c) };
}

function status() {
  const c = cfg();
  const last = c.cloud_last_ok_at ? Date.parse(c.cloud_last_ok_at) : 0;
  const on = enabled(c);
  return {
    enabled: on, configured: configured(c),
    last_ok_at: c.cloud_last_ok_at || null, last_file: c.cloud_last_file || null, last_size: Number(c.cloud_last_size) || null,
    last_error: c.cloud_last_error || null, last_fail_at: c.cloud_last_fail_at || null,
    stale: on && (!last || Date.now() - last > STALE_MS),
  };
}

module.exports = { cleanEndpoint, SECRETS, cfg, enabled, configured, encrypt, decrypt, uploadFile, listCloud, download, test, status };

// Cloud backup against a fake S3 server: settings stay secret, uploads are
// locked (not readable SQLite), downloads unlock to a working database,
// wrong keys and passwords fail clearly, old copies are pruned, and the
// owner is warned when backups stop working.
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type TestServer } from './helpers/server';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

// ── Fake S3: path-style bucket, signed requests only ────────────────────────
const objects = new Map<string, { body: Buffer; modified: string }>();
const seen: { method: string; url: string; auth: string }[] = [];
let failNext = 0;
const s3 = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', d => chunks.push(d));
  req.on('end', () => {
    const u = new URL(req.url!, 'http://x');
    const auth = String(req.headers.authorization || '');
    seen.push({ method: req.method!, url: req.url!, auth });
    const [, bucket, ...rest] = u.pathname.split('/');
    const key = decodeURIComponent(rest.join('/'));
    const xmlErr = (status: number, code: string) => { res.writeHead(status, { 'Content-Type': 'application/xml' }); res.end(`<Error><Code>${code}</Code></Error>`); };
    if (failNext > 0) { failNext--; return xmlErr(403, 'AccessDenied'); }
    if (!auth.startsWith('AWS4-HMAC-SHA256 Credential=GOODKEY/')) return xmlErr(403, 'InvalidAccessKeyId');
    if (bucket !== 'shop-backups') return xmlErr(404, 'NoSuchBucket');
    if (req.method === 'PUT') { objects.set(key, { body: Buffer.concat(chunks), modified: new Date().toISOString() }); return res.end(); }
    if (req.method === 'DELETE') { objects.delete(key); res.writeHead(204); return res.end(); }
    if (req.method === 'GET' && !key) {
      const prefix = u.searchParams.get('prefix') || '';
      const items = [...objects].filter(([k]) => k.startsWith(prefix))
        .map(([k, o]) => `<Contents><Key>${k}</Key><LastModified>${o.modified}</LastModified><Size>${o.body.length}</Size></Contents>`).join('');
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      return res.end(`<ListBucketResult><IsTruncated>false</IsTruncated>${items}</ListBucketResult>`);
    }
    if (req.method === 'GET') { const o = objects.get(key); if (!o) return xmlErr(404, 'NoSuchKey'); return res.end(o.body); }
    xmlErr(400, 'Bad');
  });
});

let s: TestServer, admin: string, mary: string, endpoint: string;
const cloudSettings = (over: Record<string, string> = {}) => ({
  cloud_enabled: '1', cloud_endpoint: endpoint, cloud_bucket: 'shop-backups', cloud_folder: 'jilmart-main',
  cloud_access_key: 'GOODKEY', cloud_secret_key: 'top-secret-value', cloud_password: 'correct horse battery', ...over,
});

beforeAll(async () => {
  await new Promise<void>(r => s3.listen(0, '127.0.0.1', r));
  endpoint = `http://127.0.0.1:${(s3.address() as net.AddressInfo).port}`;
  s = await startServer();
  admin = await s.login('Admin', '1234');
  mary = await s.login('Mary', '2222');
});
afterAll(async () => { await s?.stop(); s3.close(); });

const waitFor = async (fn: () => boolean, ms = 8000) => {
  const t = Date.now();
  while (!fn()) { if (Date.now() - t > ms) throw new Error('timed out'); await new Promise(r => setTimeout(r, 100)); }
};

describe('cloud backup', () => {
  it('is admin only, and off until set up', async () => {
    expect((await s.api('GET', '/api/admin/cloud', undefined, mary)).status).toBe(403);
    const r = await s.api('GET', '/api/admin/cloud', undefined, admin);
    expect(r.body).toMatchObject({ enabled: false, configured: false, stale: false, files: [] });
    const b = await s.api('POST', '/api/admin/backups', undefined, admin);
    expect(b.status).toBe(201);
    expect(b.body.cloud).toBeNull();
    expect(objects.size).toBe(0);
  });

  it('explains a wrong key or bucket in the connection test', async () => {
    await s.api('PUT', '/api/inventory/settings', cloudSettings({ cloud_enabled: '0', cloud_access_key: 'BADKEY' }), admin);
    let t = await s.api('POST', '/api/admin/cloud/test', undefined, admin);
    expect(t.status).toBe(400);
    expect(t.body.error).toMatch(/access key or secret key is wrong/);
    await s.api('PUT', '/api/inventory/settings', { cloud_access_key: 'GOODKEY', cloud_bucket: 'nope' }, admin);
    t = await s.api('POST', '/api/admin/cloud/test', undefined, admin);
    expect(t.body.error).toMatch(/Bucket not found/);
  });

  it('keeps the keys and password secret', async () => {
    await s.api('PUT', '/api/inventory/settings', cloudSettings({ cloud_enabled: '0' }), admin);
    const st = (await s.api('GET', '/api/inventory/settings', undefined, admin)).body;
    expect(st.cloud_secret_key).toBeUndefined();
    expect(st.cloud_password).toBeUndefined();
    expect(st).toMatchObject({ cloud_secret_key_set: '1', cloud_password_set: '1' });
    expect(JSON.stringify(st)).not.toMatch(/top-secret-value|correct horse/);
    // blank = keep; and status keys can't be faked from the browser
    await s.api('PUT', '/api/inventory/settings', { cloud_secret_key: '', cloud_last_ok_at: '2099-01-01' }, admin);
    expect((await s.api('GET', '/api/inventory/settings', undefined, admin)).body.cloud_last_ok_at).toBeUndefined();
    const t = await s.api('POST', '/api/admin/cloud/test', undefined, admin);
    expect(t.status).toBe(200);
    expect(t.body.ok).toBe(true);
    expect(objects.size).toBe(0);                         // the test file is cleaned up
  });

  it('accepts the endpoint copied with the bucket on the end (as Cloudflare shows it)', async () => {
    await s.api('PUT', '/api/inventory/settings', { cloud_endpoint: endpoint + '/shop-backups/' }, admin);
    const t = await s.api('POST', '/api/admin/cloud/test', undefined, admin);
    expect(t.status).toBe(200);
    expect(seen.at(-1)!.url).toMatch(/^\/shop-backups\/jilmart-main\/connection-test-/);
    await s.api('PUT', '/api/inventory/settings', { cloud_endpoint: endpoint }, admin);
  });

  it('uploads as soon as it is switched on, locked', async () => {
    await s.api('PUT', '/api/inventory/settings', { cloud_enabled: '1' }, admin);
    await waitFor(() => objects.size === 1);
    const [key, obj] = [...objects][0];
    expect(key).toMatch(/^jilmart-main\/jilmart-.*\.db\.jmb$/);
    expect(obj.body.subarray(0, 4).toString()).toBe('JMB1');
    expect(obj.body.includes(Buffer.from('SQLite format 3'))).toBe(false);
    expect(obj.body.includes(Buffer.from('Coca'))).toBe(false);
    expect(seen.every(r => r.auth.startsWith('AWS4-HMAC-SHA256'))).toBe(true);
    const st = (await s.api('GET', '/api/admin/cloud', undefined, admin)).body;
    expect(st).toMatchObject({ enabled: true, stale: false, last_error: null });
    expect(st.files).toHaveLength(1);
  });

  it('Back up now also uploads, and the download opens as the shop database', async () => {
    await new Promise(r => setTimeout(r, 1100));          // backup names are per second
    const b = await s.api('POST', '/api/admin/backups', undefined, admin);
    expect(b.body.cloud).toMatchObject({ ok: true });
    const files = (await s.api('GET', '/api/admin/cloud', undefined, admin)).body.files;
    expect(files).toHaveLength(2);

    expect((await fetch(`${s.base}/api/admin/cloud/download?file=${files[0].file}`, { headers: { Authorization: 'Bearer ' + mary } })).status).toBe(403);
    const r = await fetch(`${s.base}/api/admin/cloud/download?file=${files[0].file}`, { headers: { Authorization: 'Bearer ' + admin } });
    expect(r.status).toBe(200);
    const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'jm-restore-')), 'restored.db');
    fs.writeFileSync(out, Buffer.from(await r.arrayBuffer()));
    const rdb = new Database(out, { readonly: true });
    expect(rdb.prepare('SELECT COUNT(*) as n FROM products').get().n).toBeGreaterThan(5);
    rdb.close();

    const bad = await s.api('GET', '/api/admin/cloud/download?file=../../etc/passwd', undefined, admin);
    expect(bad.status).toBe(400);
  });

  it('a wrong password cannot open the backups', async () => {
    const enc = require('../src/lib/backupCrypto.js');
    const [, obj] = [...objects][0];
    expect(() => enc.decrypt(obj.body, 'wrong password!!')).toThrow(/Wrong backup password/);
    expect(enc.decrypt(enc.encrypt(Buffer.from('hello'), 'pw-1234567'), 'pw-1234567').toString()).toBe('hello');
  });

  it('keeps old copies for the set days but never fewer than 7', async () => {
    const old = new Date(Date.now() - 90 * 86400000).toISOString();
    for (let i = 1; i <= 8; i++) objects.set(`jilmart-main/jilmart-2020-01-0${i}_000000.db.jmb`, { body: Buffer.from('x'), modified: old });
    objects.set('other-shop/jilmart-2020-01-01_000000.db.jmb', { body: Buffer.from('x'), modified: old });
    await new Promise(r => setTimeout(r, 1100));
    await s.api('POST', '/api/admin/backups', undefined, admin);
    const mine = [...objects.keys()].filter(k => k.startsWith('jilmart-main/'));
    expect(mine).toHaveLength(7);                              // 3 new + the 4 newest old ones
    expect(mine.filter(k => k.includes('2020-01-0')).sort()[0]).toBe('jilmart-main/jilmart-2020-01-05_000000.db.jmb');
    expect(objects.has('other-shop/jilmart-2020-01-01_000000.db.jmb')).toBe(true);   // other folders untouched
  });

  it('a failed upload is reported, then retried, and the owner sees it', async () => {
    failNext = 5;
    await new Promise(r => setTimeout(r, 1100));
    const b = await s.api('POST', '/api/admin/backups', undefined, admin);
    expect(b.status).toBe(201);                               // the local backup still worked
    expect(b.body.cloud).toMatchObject({ ok: false });
    expect(b.body.cloud.error).toMatch(/Access denied/);
    const st = (await s.api('GET', '/api/admin/cloud', undefined, admin)).body;
    expect(st.last_error).toMatch(/Access denied/);

    // Pretend the last good upload was 3 days ago: the owner view warns
    const db = new Database(s.dbPath);
    db.prepare("UPDATE settings SET value=? WHERE key='cloud_last_ok_at'").run(new Date(Date.now() - 3 * 86400000).toISOString());
    db.close();
    const owner = (await s.api('GET', '/api/owner/summary', undefined, admin)).body;
    expect(owner.alerts.cloud_backup).toMatchObject({ enabled: true, stale: true });

    failNext = 0;
    const again = await s.api('POST', '/api/admin/backups', undefined, admin);
    expect(again.body.cloud).toMatchObject({ ok: true });
    expect((await s.api('GET', '/api/admin/cloud', undefined, admin)).body).toMatchObject({ stale: false, last_error: null });
  });
});

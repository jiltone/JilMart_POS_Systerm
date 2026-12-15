// Staff attendance: an option that is off by default; clock in / out with a
// PIN, hours per person, forgotten clock-outs, and logged corrections.
import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type TestServer } from './helpers/server';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

let s: TestServer;
let admin: string, john: string, johnId: number, maryId: number;
const clock = (cashier_id: number, pin: string) => s.api('POST', '/api/auth/clock', { cashier_id, pin });
const utc = (msAgo: number) => new Date(Date.now() - msAgo).toISOString().slice(0, 19).replace('T', ' ');
const H = 3600e3;

beforeAll(async () => {
  s = await startServer();
  admin = await s.login('Admin', '1234');
  john = await s.login('John', '1111');
  johnId = await s.userId('John');
  maryId = await s.userId('Mary');
});
afterAll(async () => { await s?.stop(); });

describe('while the option is off (the default)', () => {
  it('the login screen offers no clock, and nothing can be clocked or read', async () => {
    expect((await s.api('GET', '/api/auth/options')).body).toEqual({ attendance: false });
    expect((await clock(johnId, '1111')).status).toBe(403);
    expect((await s.api('GET', '/api/attendance', undefined, admin)).status).toBe(403);
    expect((await s.api('GET', '/api/attendance/me', undefined, john)).status).toBe(403);
  });
});

describe('with staff attendance turned on', () => {
  beforeAll(async () => {
    expect((await s.api('PUT', '/api/inventory/settings', { attendance_enabled: '1', attendance_max_hours: '14' }, admin)).status).toBe(200);
  });

  it('a cashier cannot turn it on or off', async () => {
    expect((await s.api('PUT', '/api/inventory/settings', { attendance_enabled: '0' }, john)).status).toBe(403);
    expect((await s.api('GET', '/api/auth/options')).body).toEqual({ attendance: true });
  });

  it('the same PIN punch clocks in, then out', async () => {
    const a = await clock(johnId, '1111');
    expect(a.status).toBe(200);
    expect(a.body).toMatchObject({ action: 'IN', name: 'John Silva' });
    expect((await s.api('GET', '/api/attendance/me', undefined, john)).body.open.id).toBe(a.body.record.id);
    const b = await clock(johnId, '1111');
    expect(b.body.action).toBe('OUT');
    expect(b.body.record.clock_out).toBeTruthy();
    expect((await s.api('GET', '/api/attendance/me', undefined, john)).body.open).toBeNull();
  });

  it('a wrong PIN does nothing, and five lock the person out', async () => {
    expect((await clock(maryId, '0000')).status).toBe(401);
    for (let i = 0; i < 4; i++) await clock(maryId, '0000');
    expect((await clock(maryId, '2222')).status).toBe(429);
    const list = (await s.api('GET', '/api/attendance', undefined, admin)).body;
    expect(list.rows.some((r: any) => r.cashier_id === maryId)).toBe(false);
  });

  it('only supervisors see the list; it shows who is in now and hours per person', async () => {
    expect((await s.api('GET', '/api/attendance', undefined, john)).status).toBe(403);
    await clock(johnId, '1111');                                          // John is in again
    const r = (await s.api('GET', '/api/attendance', undefined, admin)).body;
    expect(r.in_now.map((x: any) => x.name)).toContain('John Silva');
    const john1 = r.summary.find((x: any) => x.cashier_id === johnId);
    expect(john1).toMatchObject({ days: 1, open: 1, forgot: 0 });
    expect(r.rows.filter((x: any) => x.cashier_id === johnId)).toHaveLength(2);
  });

  it('a clock-in left open too long is a forgotten clock-out; the next punch starts a new day', async () => {
    const db = new Database(s.dbPath);
    db.prepare('UPDATE attendance SET clock_in=? WHERE cashier_id=? AND clock_out IS NULL').run(utc(20 * H), johnId);
    db.close();
    const r = await clock(johnId, '1111');
    expect(r.body.action).toBe('IN');                 // not OUT after 20 hours
    expect(r.body.forgot).toBeTruthy();
    const list = (await s.api('GET', '/api/attendance?from=2000-01-01&to=2100-01-01', undefined, admin)).body;
    expect(list.forgotten).toBe(1);
    const bad = list.rows.find((x: any) => x.forgot);
    expect(bad.id).toBe(r.body.forgot.id);

    // A supervisor fixes it; the reason is required and logged
    expect((await s.api('PUT', `/api/attendance/${bad.id}`, { clock_out: utc(12 * H) }, admin)).status).toBe(400);
    expect((await s.api('PUT', `/api/attendance/${bad.id}`, { clock_out: utc(21 * H), note: 'x' }, admin)).status).toBe(400);   // before clock-in
    const fixed = await s.api('PUT', `/api/attendance/${bad.id}`, { clock_out: utc(12 * H), note: 'Forgot to clock out — left at 6' }, admin);
    expect(fixed.status).toBe(200);
    const after = (await s.api('GET', '/api/attendance?from=2000-01-01&to=2100-01-01', undefined, admin)).body;
    expect(after.forgotten).toBe(0);
    const row = after.rows.find((x: any) => x.id === bad.id);
    expect(row.minutes).toBe(480);
    expect(row.edited_by_name).toBe('Administrator');
    const log = (await s.api('GET', '/api/admin/audit?limit=20', undefined, admin)).body;
    const entries = Array.isArray(log) ? log : log.rows || log.entries || [];
    expect(entries.some((e: any) => e.action === 'ATTENDANCE_EDIT')).toBe(true);
  });

  it('a supervisor adds a missed day by hand; times must make sense', async () => {
    const add = (b: object) => s.api('POST', '/api/attendance', { cashier_id: maryId, ...b }, admin);
    expect((await add({ clock_in: utc(30 * H), clock_out: utc(22 * H) })).status).toBe(400);            // no reason
    expect((await add({ clock_in: utc(-H), note: 'x' })).status).toBe(400);                              // future
    expect((await add({ clock_in: utc(60 * H), clock_out: utc(30 * H), note: 'x' })).status).toBe(400);  // > 24 h
    const ok = await add({ clock_in: utc(30 * H), clock_out: utc(22 * H), note: 'Clock was broken' });
    expect(ok.status).toBe(201);
    expect(ok.body.source).toBe('MANUAL');
  });

  it('only the admin can delete a record, with a reason', async () => {
    const list = (await s.api('GET', '/api/attendance?from=2000-01-01&to=2100-01-01', undefined, admin)).body;
    const id = list.rows.find((x: any) => x.cashier_id === maryId).id;
    const sup = await s.login('Mary', '2222').catch(() => null);
    if (sup) expect((await s.api('DELETE', `/api/attendance/${id}`, { reason: 'x' }, sup)).status).toBe(403);
    expect((await s.api('DELETE', `/api/attendance/${id}`, {}, admin)).status).toBe(400);
    expect((await s.api('DELETE', `/api/attendance/${id}`, { reason: 'Added twice' }, admin)).status).toBe(200);
  });

  it('turning it off again hides everything but keeps the records', async () => {
    await s.api('PUT', '/api/inventory/settings', { attendance_enabled: '0' }, admin);
    expect((await clock(johnId, '1111')).status).toBe(403);
    await s.api('PUT', '/api/inventory/settings', { attendance_enabled: '1' }, admin);
    const list = (await s.api('GET', '/api/attendance?from=2000-01-01&to=2100-01-01', undefined, admin)).body;
    expect(list.rows.length).toBeGreaterThanOrEqual(3);
  });
});

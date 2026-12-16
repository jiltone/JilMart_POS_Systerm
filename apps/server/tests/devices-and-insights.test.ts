// Live events, printers & drawer, till launcher, forecasting, owner view,
// SMS e-receipts, the public receipt page, secrets, and the AI guard.
import http from 'node:http';
import net from 'node:net';
import { createRequire } from 'node:module';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type TestServer } from './helpers/server';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');

let s: TestServer;
let admin: string, mary: string, adminId: number;

// Fake network receipt printer and fake SMS gateway
const jobs: Buffer[] = [];
const printer = net.createServer(sock => {
  const parts: Buffer[] = [];
  sock.on('data', d => parts.push(d));
  sock.on('end', () => jobs.push(Buffer.concat(parts)));
  sock.on('error', () => { /* client hung up — fine for a fake printer */ });
});
const sms: URLSearchParams[] = [];
const gateway = http.createServer((req, res) => { sms.push(new URL(req.url!, 'http://x').searchParams); res.end('OK'); });
const listen = (srv: net.Server | http.Server) => new Promise<number>(r => srv.listen(0, '127.0.0.1', () => r((srv.address() as net.AddressInfo).port)));
let printerPort: number, gatewayPort: number;

beforeAll(async () => {
  printerPort = await listen(printer);
  gatewayPort = await listen(gateway);
  s = await startServer();
  admin = await s.login('Admin', '1234');
  mary = await s.login('Mary', '2222');
  adminId = await s.userId('Admin');
  await s.api('POST', '/api/shifts/open', { opening_float: 1000 }, mary);
});
afterAll(async () => { await s?.stop(); printer.close(); gateway.close(); });

describe('live updates', () => {
  it('pushes stock and sale events to other screens', async () => {
    const ctrl = new AbortController();
    let stream = '';
    const res = await fetch(`${s.base}/api/events?token=${admin}`, { signal: ctrl.signal });
    const reader = res.body!.getReader();
    const reading = (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) break; stream += new TextDecoder().decode(value); } } catch { /* aborted */ } })();
    const p = (await s.api('GET', '/api/products', undefined, mary)).body.find((x: any) => x.stock_quantity > 3 && !x.is_weighed);
    await s.api('POST', '/api/transactions', { items: [{ product_id: p.id, quantity: 1 }], payment_method: 'CARD', till: 'T2' }, mary);
    await new Promise(r => setTimeout(r, 400));
    ctrl.abort(); await reading;
    expect(stream).toMatch(/event: stock/);
    expect(stream).toContain(`"id":${p.id}`);
    expect(stream).toMatch(/event: sale/);
    expect((await fetch(`${s.base}/api/events`)).status).toBe(401);
  });
});

describe('printers & drawer', () => {
  it('only admins set printers, and only listed printers are used', async () => {
    expect((await s.api('PUT', '/api/inventory/settings', { printers: JSON.stringify([{ id: 'x', name: 'bad', host: 'evil host;rm', port: 9100 }]) }, admin)).status).toBe(400);
    expect((await s.api('PUT', '/api/inventory/settings', { printers: '[]' }, mary)).status).toBe(403);
    await s.api('PUT', '/api/inventory/settings', { printers: JSON.stringify([{ id: 'test', name: 'Test', host: '127.0.0.1', port: printerPort }]) }, admin);
    const r = await s.api('POST', '/api/print', { printer_id: 'test', data: Buffer.from('\x1b@HELLO PRINTER\n').toString('base64') }, mary);
    expect(r.status).toBe(200);
    await new Promise(r2 => setTimeout(r2, 200));
    expect(Buffer.concat(jobs).toString('latin1')).toContain('HELLO PRINTER');
    expect((await s.api('POST', '/api/print', { printer_id: 'nope', data: 'AA==' }, mary)).status).toBe(404);
  });

  it('opening the drawer without a sale needs a supervisor', async () => {
    expect((await s.api('POST', '/api/print/drawer', { reason: 'change' }, mary)).body.needs_approval).toBe(true);
    expect((await s.api('POST', '/api/print/drawer', { reason: 'change', approver_id: adminId, approver_pin: '1234' }, mary)).status).toBe(200);
  });

  it('serves the till launcher and refuses odd host headers', async () => {
    const bat = await (await fetch(s.base + '/till-launcher.bat')).text();
    expect(bat).toContain('--kiosk-printing');
    // Either a 400 or a dropped connection is a refusal
    const status = await new Promise<number>(r => {
      http.get(s.base + '/till-launcher.bat', { headers: { Host: 'evil"&calc' } }, res => { res.resume(); r(res.statusCode!); })
        .on('error', () => r(400));
    });
    expect(status).toBe(400);
  });
});

describe('forecast & insights', () => {
  let rice: any, peanuts: any;

  beforeAll(() => {
    // Six weeks of history: 5 a day on weekdays, 10 at weekends
    const db = new Database(s.dbPath);
    rice = db.prepare("SELECT * FROM products WHERE barcode='1001001001'").get();
    peanuts = db.prepare("SELECT * FROM products WHERE barcode='8001001003'").get();
    const insT = db.prepare(`INSERT INTO transactions (receipt_number,subtotal,discount_applied,total_amount,payment_method,cashier_id,created_at)
                             VALUES (?,?,0,?,'CASH',?,?)`);
    const insI = db.prepare('INSERT INTO transaction_items (transaction_id,product_id,quantity,price_at_sale,discount_amount) VALUES (?,?,?,?,0)');
    db.transaction(() => {
      for (let d = 42; d >= 1; d--) {
        const day = new Date(Date.now() - d * 86400000);
        const q = day.getDay() === 0 || day.getDay() === 6 ? 10 : 5;
        const t = insT.run(`HIST-${d}`, q * rice.retail_price, q * rice.retail_price, adminId, day.toISOString().slice(0, 10) + ' 06:00:00');
        insI.run(t.lastInsertRowid, rice.id, q, rice.retail_price);
      }
    })();
    db.prepare('UPDATE products SET stock_quantity=10 WHERE id=?').run(rice.id);
    db.prepare('UPDATE products SET stock_quantity=60 WHERE id=?').run(peanuts.id);
    db.close();
  });

  it('forecasts demand, flags urgent reorders, counts goods on order', async () => {
    expect((await s.api('GET', '/api/insights/forecast', undefined, mary)).status).toBe(403);
    const f = (await s.api('GET', '/api/insights/forecast', undefined, admin)).body.find((x: any) => x.id === rice.id);
    expect(f.avg_daily).toBeGreaterThan(5);
    expect(f.avg_daily).toBeLessThan(8);
    expect(f.status).toBe('urgent');
    expect(f.next_7_days).toBeGreaterThan(40);
    const sup = (await s.api('POST', '/api/purchasing/suppliers', { name: 'Rice Mills' }, admin)).body;
    const po = (await s.api('POST', '/api/purchasing/orders', { supplier_id: sup.id, items: [{ product_id: rice.id, qty_ordered: 50, unit_cost: 650 }] }, admin)).body;
    await s.api('POST', `/api/purchasing/orders/${po.id}/send`, undefined, admin);
    const f2 = (await s.api('GET', '/api/insights/forecast', undefined, admin)).body.find((x: any) => x.id === rice.id);
    expect(f2.on_order).toBe(50);
    expect(f2.suggested_qty).toBe(Math.max(0, f.suggested_qty - 50));
  });

  it('finds dead stock and best sellers', async () => {
    const slow = (await s.api('GET', '/api/insights/slow?days=30', undefined, admin)).body;
    expect(slow.some((x: any) => x.id === peanuts.id && x.stock_value === 60 * peanuts.cost_price)).toBe(true);
    const abc = (await s.api('GET', '/api/insights/abc?days=90', undefined, admin)).body;
    expect(abc.products.find((x: any) => x.id === rice.id).class).toBe('A');
  });

  it('owner view summarises the day (supervisors only)', async () => {
    expect((await s.api('GET', '/api/owner/summary', undefined, mary)).status).toBe(403);
    const o = (await s.api('GET', '/api/owner/summary', undefined, admin)).body;
    expect(o.hourly.today).toHaveLength(24);
    expect(o.alerts.urgent_reorders).toBeGreaterThanOrEqual(1);
    expect(o.ai.configured).toBe(false);
  });
});

describe('messages & e-receipts', () => {
  let sale: any;

  it('never sends the SMS API key to the browser', async () => {
    await s.api('PUT', '/api/inventory/settings', { notify_api_key: 'SECRET-KEY-123' }, admin);
    const st = (await s.api('GET', '/api/inventory/settings', undefined, mary)).body;
    expect(JSON.stringify(st)).not.toContain('SECRET-KEY-123');
    expect(st.notify_api_key_set).toBe('1');
  });

  it('sends a receipt by SMS with a link, and makes WhatsApp links', async () => {
    await s.api('PUT', '/api/inventory/settings', {
      sms_provider: 'http', sms_http_url: `http://127.0.0.1:${gatewayPort}/send?to={to}&msg={message}`,
      public_url: 'https://pos.jilmart.lk', owner_phone: '0711111111',
    }, admin);
    const cust = (await s.api('POST', '/api/customers', { name: 'Ruwan <b>F</b>', phone: '0765554444', consent: true }, mary)).body;
    const p = (await s.api('GET', '/api/products', undefined, mary)).body.find((x: any) => x.barcode === '8001001003');
    const r = await s.api('POST', '/api/transactions', { items: [{ product_id: p.id, quantity: 1 }], payment_method: 'CARD',
      payment_ref: 'AUTH-1', card_last4: '4242', customer_id: cust.id }, mary);
    sale = r.body;
    expect(sale).toMatchObject({ payment_ref: 'AUTH-1', card_last4: '4242' });
    expect(sale.receipt_token).toMatch(/^[a-f0-9]{24}$/);
    expect((await s.api('POST', `/api/notify/receipt/${sale.id}`, { channel: 'sms' }, mary)).status).toBe(200);
    const last = sms[sms.length - 1];
    expect(last.get('to')).toBe('94765554444');
    expect(last.get('msg')).toContain('https://pos.jilmart.lk/r/' + sale.receipt_token);
    // The full bill, not just the total
    const msg = last.get('msg')!;
    expect(msg).toContain(`Bill ${sale.receipt_number}`);
    expect(msg).toContain(`${p.name} ${Number(p.retail_price).toFixed(2)}`);
    expect(msg).toMatch(/TOTAL LKR [\d,]+\.\d\d/);
    expect(msg).toContain('Paid by card');
    expect(msg).toMatch(/Points \+\d+, balance \d+/);
    const wa = (await s.api('POST', `/api/notify/receipt/${sale.id}`, { channel: 'whatsapp', phone: '077 123 4567' }, mary)).body;
    expect(wa.url).toMatch(/^https:\/\/wa\.me\/94771234567\?text=/);
    expect((await s.api('POST', `/api/notify/receipt/${sale.id}`, { channel: 'sms', phone: '123' }, mary)).status).toBe(400);
  });

  it('a long bill is shortened to fit one SMS, keeping the total and link', async () => {
    const all = (await s.api('GET', '/api/products', undefined, mary)).body
      .filter((x: any) => !x.is_weighed && x.stock_quantity > 2 && x.barcode !== 'MISC').slice(0, 25);
    expect(all.length).toBeGreaterThan(15);
    const r = await s.api('POST', '/api/transactions', { items: all.map((x: any) => ({ product_id: x.id, quantity: 1 })),
      payment_method: 'CASH', cash_given: 100000 }, mary);
    expect(r.status).toBe(201);
    expect((await s.api('POST', `/api/notify/receipt/${r.body.id}`, { channel: 'sms', phone: '0771234567' }, mary)).status).toBe(200);
    const msg = sms[sms.length - 1].get('msg')!;
    expect(msg.length).toBeLessThanOrEqual(621);
    expect(msg).toMatch(/\+\d+ more items/);
    expect(msg).toMatch(/TOTAL LKR [\d,]+\.\d\d\nCash 100,000\.00 Change [\d,]+\.\d\d/);
    expect(msg).toContain('https://pos.jilmart.lk/r/');
    // WhatsApp has no length limit: every item is listed
    const wa = (await s.api('POST', `/api/notify/receipt/${r.body.id}`, { channel: 'whatsapp', phone: '0771234567' }, mary)).body;
    const text = decodeURIComponent(wa.url.split('?text=')[1]);
    for (const x of all) expect(text).toContain(String(x.name).slice(0, 24));
    expect(text).not.toContain('more items');
  });

  it('sends the owner summary', async () => {
    expect((await s.api('POST', '/api/notify/summary-now', undefined, admin)).status).toBe(200);
    expect(sms[sms.length - 1].get('to')).toBe('94711111111');
  });

  it('public receipt page works, escapes names, hides unknown codes', async () => {
    const page = await s.api('GET', '/r/' + sale.receipt_token);
    expect(page.status).toBe(200);
    expect(page.body).toContain(sale.receipt_number);
    expect(page.body).not.toContain('<b>F</b>');
    expect((await s.api('GET', '/r/' + 'f'.repeat(24))).status).toBe(404);
  });

  it('AI briefing stays off without a setting and a key', async () => {
    const r1 = await s.api('POST', '/api/insights/ai-briefing', undefined, admin);
    expect(r1.body.error).toMatch(/turned off/);
    await s.api('PUT', '/api/inventory/settings', { ai_enabled: '1' }, admin);
    const r2 = await s.api('POST', '/api/insights/ai-briefing', undefined, admin);
    expect(r2.status).toBe(400);
    expect(r2.body.error).toMatch(/ANTHROPIC_API_KEY/);
  });
});

// Logins, roles, server-side pricing, shifts, returns and voids.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { c2, startServer, type TestServer } from './helpers/server';

let s: TestServer;
let admin: string, john: string;
let adminId: number, johnId: number;
let p: any;           // a product with stock
let shiftId: number;
let sale1: any, sale3: any;

beforeAll(async () => {
  s = await startServer();
  adminId = await s.userId('Admin');
  johnId = await s.userId('John');
  admin = await s.login('Admin', '1234');
});
afterAll(() => s?.stop());

describe('security', () => {
  it('blocks the API without a login', async () => {
    expect((await s.api('GET', '/api/products')).status).toBe(401);
  });

  it('login list never shows PINs or usernames', async () => {
    const users = (await s.api('GET', '/api/auth/users')).body;
    expect(users.length).toBeGreaterThan(0);
    expect(users[0]).not.toHaveProperty('pin');
    expect(users[0]).not.toHaveProperty('username');
  });

  it('rejects a wrong PIN and accepts the right one', async () => {
    expect((await s.api('POST', '/api/auth/login', { cashier_id: johnId, pin: '9999' })).status).toBe(401);
    john = await s.login('John', '1111');
    expect(john).toMatch(/^[a-f0-9]{64}$/);
  });

  it('cashiers cannot manage users, edit products or see reports', async () => {
    expect((await s.api('GET', '/api/inventory/cashiers', undefined, john)).status).toBe(403);
    expect((await s.api('PUT', '/api/products/1', { name: 'x' }, john)).status).toBe(403);
    expect((await s.api('GET', '/api/reports/daily', undefined, john)).status).toBe(403);
    expect((await s.api('GET', '/api/reports/dashboard', undefined, john)).status).toBe(200);
  });

  it('keeps at least one admin and enforces 4-digit PINs', async () => {
    expect((await s.api('PUT', `/api/inventory/cashiers/${adminId}`, { role: 'cashier' }, admin)).status).toBe(400);
    expect((await s.api('POST', '/api/inventory/cashiers', { name: 'T', username: 'tt', pin: '12' }, admin)).status).toBe(400);
  });
});

describe('selling', () => {
  it('needs an open shift', async () => {
    const prods = (await s.api('GET', '/api/products', undefined, john)).body;
    p = prods.find((x: any) => x.stock_quantity >= 5 && !x.is_weighed);
    const r = await s.api('POST', '/api/transactions', { items: [{ product_id: p.id, quantity: 1 }], payment_method: 'CASH' }, john);
    expect(r.status).toBe(409);
    expect(r.body.needs_shift).toBe(true);
    const o = await s.api('POST', '/api/shifts/open', { opening_float: 5000 }, john);
    expect(o.status).toBe(201);
    shiftId = o.body.id;
    expect((await s.api('POST', '/api/shifts/open', { opening_float: 1 }, john)).status).toBe(409);
  });

  it('prices sales on the server and ignores prices sent by the till', async () => {
    const r = await s.api('POST', '/api/transactions', {
      items: [{ product_id: p.id, quantity: 2, price_at_sale: 1 }], payment_method: 'CASH',
      cash_given: 100000, total_amount: 1, client_ref: 'test-1',
    }, john);
    expect(r.status).toBe(201);
    expect(r.body.total_amount).toBe(c2(p.retail_price * 2));
    expect(r.body.change_given).toBe(c2(100000 - r.body.total_amount));
    sale1 = r.body;
  });

  it('a repeated submit returns the same sale (no double charge)', async () => {
    const r = await s.api('POST', '/api/transactions', { items: [{ product_id: p.id, quantity: 2 }], payment_method: 'CASH', cash_given: 100000, client_ref: 'test-1' }, john);
    expect(r.body.id).toBe(sale1.id);
    const prod = (await s.api('GET', `/api/products/${p.id}`, undefined, john)).body;
    expect(prod.stock_quantity).toBe(p.stock_quantity - 2);
  });

  it('refuses underpaid cash and overselling', async () => {
    expect((await s.api('POST', '/api/transactions', { items: [{ product_id: p.id, quantity: 1 }], payment_method: 'CASH', cash_given: 1 }, john)).status).toBe(400);
    const r = await s.api('POST', '/api/transactions', { items: [{ product_id: p.id, quantity: 100000 }], payment_method: 'CARD' }, john);
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/stock/i);
  });

  it('big discounts need a supervisor PIN (wrong PIN is 403, not a logout)', async () => {
    const sale = { items: [{ product_id: p.id, quantity: 1, discount_pct: 50 }], payment_method: 'CARD' };
    const r1 = await s.api('POST', '/api/transactions', sale, john);
    expect(r1.status).toBe(403);
    expect(r1.body.needs_approval).toBe(true);
    expect((await s.api('POST', '/api/transactions', { ...sale, approver_id: adminId, approver_pin: '0000' }, john)).status).toBe(403);
    const r3 = await s.api('POST', '/api/transactions', { ...sale, approver_id: adminId, approver_pin: '1234' }, john);
    expect(r3.status).toBe(201);
    expect(r3.body.card_amount).toBe(r3.body.total_amount);
  });

  it('custom items, cart discount and split payment', async () => {
    const r = await s.api('POST', '/api/transactions', {
      items: [{ product_id: null, custom_name: 'Pol', custom_price: 120, quantity: 3 }, { product_id: p.id, quantity: 1 }],
      discount_pct: 5, payment_method: 'SPLIT', card_amount: 100, mobile_amount: 50, cash_given: 5000,
    }, john);
    expect(r.status).toBe(201);
    expect(r.body.items.some((i: any) => i.name === 'Pol')).toBe(true);
    expect(Math.abs(r.body.total_amount - c2((360 + p.retail_price) * 0.95))).toBeLessThan(0.011);
    expect(r.body.change_given).toBe(c2(5000 - (r.body.total_amount - 150)));
    sale3 = r.body;
  });
});

describe('returns and voids', () => {
  it('refunds need approval and cannot exceed what was sold', async () => {
    const item = { transaction_item_id: sale1.items[0].id, quantity: 1 };
    expect((await s.api('POST', `/api/transactions/${sale1.id}/refund`, { items: [item], reason: 'damaged' }, john)).body.needs_approval).toBe(true);
    const r = await s.api('POST', `/api/transactions/${sale1.id}/refund`, { items: [item], reason: 'damaged', approver_id: adminId, approver_pin: '1234' }, john);
    expect(r.status).toBe(201);
    expect(r.body.amount).toBe(p.retail_price);
    expect((await s.api('POST', `/api/transactions/${sale1.id}/refund`,
      { items: [{ ...item, quantity: 2 }], reason: 'x', approver_id: adminId, approver_pin: '1234' }, john)).status).toBe(400);
    const t = (await s.api('GET', '/api/transactions/receipt/' + sale1.receipt_number.toLowerCase(), undefined, john)).body;
    expect(t.status).toBe('PARTIAL_REFUND');
  });

  it('voids a whole sale and restores stock', async () => {
    expect((await s.api('POST', `/api/transactions/${sale1.id}/void`, { reason: 'x', approver_id: adminId, approver_pin: '1234' }, john)).status).toBe(409);
    const r = await s.api('POST', `/api/transactions/${sale3.id}/void`, { reason: 'customer left', approver_id: adminId, approver_pin: '1234' }, john);
    expect(r.body.status).toBe('VOIDED');
    const prod = (await s.api('GET', `/api/products/${p.id}`, undefined, john)).body;
    expect(prod.stock_quantity).toBe(p.stock_quantity - 2 + 1 - 1);
  });

  it('closing the shift computes expected cash and the variance', async () => {
    const sm = (await s.api('GET', '/api/shifts/current', undefined, john)).body.summary;
    expect(sm.sales_count).toBe(2);
    expect(sm.voids.count).toBe(1);
    expect(sm.expected_cash).toBe(c2(5000 + sale1.total_amount - p.retail_price));
    const r = await s.api('POST', `/api/shifts/${shiftId}/close`, { counted_cash: sm.expected_cash - 20 }, john);
    expect(r.body.summary.variance).toBe(-20);
  });

  it('everything is in the audit log and reports', async () => {
    const log = (await s.api('GET', '/api/admin/audit', undefined, admin)).body;
    expect(log.some((a: any) => a.action === 'SALE_VOIDED')).toBe(true);
    expect(log.some((a: any) => a.action === 'REFUND')).toBe(true);
    const daily = (await s.api('GET', '/api/reports/daily', undefined, admin)).body;
    expect(daily.refunds.total).toBeGreaterThanOrEqual(p.retail_price);
    expect(daily.voids.count).toBe(1);
  });
});

describe('sessions', () => {
  it('manual backup works', async () => {
    expect((await s.api('POST', '/api/admin/backups', undefined, admin)).status).toBe(201);
  });

  it('a logged-out token stops working', async () => {
    await s.api('POST', '/api/auth/logout', undefined, john);
    expect((await s.api('GET', '/api/products', undefined, john)).status).toBe(401);
  });

  it('locks a user out after 5 wrong PINs', async () => {
    for (let i = 0; i < 5; i++) await s.api('POST', '/api/auth/login', { cashier_id: johnId, pin: '0000' });
    expect((await s.api('POST', '/api/auth/login', { cashier_id: johnId, pin: '1111' })).status).toBe(429);
  });
});

// Weighed items, packs, promotions, loyalty, purchasing, batches & expiry, offline sales.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { c2, startServer, type TestServer } from './helpers/server';

let s: TestServer;
let admin: string, mary: string, adminId: number, maryId: number;
let byBarcode: (bc: string) => any;

beforeAll(async () => {
  s = await startServer();
  admin = await s.login('Admin', '1234');
  mary = await s.login('Mary', '2222');
  adminId = await s.userId('Admin');
  maryId = await s.userId('Mary');
  await s.api('POST', '/api/shifts/open', { opening_float: 1000 }, mary);
  const products = (await s.api('GET', '/api/products', undefined, admin)).body;
  byBarcode = bc => products.find((x: any) => x.barcode === bc);
});
afterAll(() => s?.stop());

const sell = (body: any, token = mary) => s.api('POST', '/api/transactions', body, token);

describe('weighed items & scale labels', () => {
  it('sells 1.25 kg from a scale label', async () => {
    const carrot = byBarcode('7001001001');
    expect(carrot.is_weighed).toBe(1);
    await s.api('PUT', `/api/products/${carrot.id}`, { ...carrot, plu: '123' }, admin);
    const scan = (await s.api('GET', '/api/products/barcode/2000123012507', undefined, mary)).body;
    expect(scan).toMatchObject({ id: carrot.id, scale_qty: 1.25 });
    const r = await sell({ items: [{ product_id: carrot.id, quantity: 1.25 }], payment_method: 'CARD' });
    expect(r.body.total_amount).toBe(c2(carrot.retail_price * 1.25));
    const after = (await s.api('GET', `/api/products/${carrot.id}`, undefined, mary)).body;
    expect(after.stock_quantity).toBeCloseTo(carrot.stock_quantity - 1.25, 6);
  });

  it('refuses part-units for normal items', async () => {
    expect((await sell({ items: [{ product_id: byBarcode('2001001004').id, quantity: 1.5 }], payment_method: 'CARD' })).status).toBe(400);
  });
});

describe('packs', () => {
  it('sells a case at its own price and takes 24 units from stock', async () => {
    const coke = byBarcode('2001001004');
    await s.api('POST', '/api/inventory/adjust-stock', { product_id: coke.id, adjustment: 100, reason: 'Goods received' }, admin);
    expect((await s.api('POST', `/api/products/${coke.id}/packs`, { barcode: 'COKE-24', name: 'Case of 24', qty: 24, price: 2400 }, admin)).status).toBe(201);
    expect((await s.api('POST', `/api/products/${coke.id}/packs`, { barcode: 'COKE-24', name: 'dup', qty: 6 }, admin)).status).toBe(409);
    const scan = (await s.api('GET', '/api/products/barcode/COKE-24', undefined, mary)).body;
    expect(scan.pack.qty).toBe(24);
    const before = (await s.api('GET', `/api/products/${coke.id}`, undefined, mary)).body.stock_quantity;
    const r = await sell({ items: [{ product_id: coke.id, pack_id: scan.pack.id, quantity: 1 }], payment_method: 'CARD' });
    expect(r.body.total_amount).toBe(2400);
    const after = (await s.api('GET', `/api/products/${coke.id}`, undefined, mary)).body.stock_quantity;
    expect(after).toBe(before - 24);
  });
});

describe('promotions', () => {
  it('only supervisors create promotions; bad ones are refused', async () => {
    const coke = byBarcode('2001001004');
    const promo = { name: 'Coke B2G1', type: 'multibuy', scope: 'products', product_ids: [coke.id], buy_qty: 2, get_qty: 1 };
    expect((await s.api('POST', '/api/promotions', promo, mary)).status).toBe(403);
    expect((await s.api('POST', '/api/promotions', promo, admin)).status).toBe(201);
    expect((await s.api('POST', '/api/promotions', { ...promo, type: 'bundle', bundle_qty: 1, price: 10 }, admin)).status).toBe(400);
    await s.api('POST', '/api/promotions', { name: 'Bakery 10%', type: 'percent', scope: 'category', category: 'Bakery', percent: 10 }, admin);
  });

  it('the server applies promotions; packs are excluded', async () => {
    const coke = byBarcode('2001001004'), bread = byBarcode('4001001001');
    const r = await sell({ items: [{ product_id: coke.id, quantity: 3 }, { product_id: bread.id, quantity: 2 }], payment_method: 'CARD' });
    expect(r.body.total_amount).toBe(c2(coke.retail_price * 2 + bread.retail_price * 2 * 0.9));
    expect(r.body.items[0].promo_name).toBe('Coke B2G1');
    const pack = (await s.api('GET', '/api/products/barcode/COKE-24', undefined, mary)).body.pack;
    const p2 = await sell({ items: [{ product_id: coke.id, pack_id: pack.id, quantity: 1 }], payment_method: 'CARD' });
    expect(p2.status).toBe(201);
    expect(p2.body.promo_savings).toBe(0);
  });
});

describe('customers & loyalty', () => {
  let cust: any;
  const rice = () => byBarcode('1001001001');

  it('signs up a customer with a normalised phone', async () => {
    const r = await s.api('POST', '/api/customers', { name: 'Nimal Perera', phone: '+94 77 123 4567', consent: true }, mary);
    expect(r.body.phone).toBe('0771234567');
    cust = r.body;
    expect((await s.api('POST', '/api/customers', { name: 'Dup', phone: '0771234567', consent: true }, mary)).status).toBe(409);
    expect((await s.api('GET', '/api/customers?q=077123', undefined, mary)).body.some((c: any) => c.id === cust.id)).toBe(true);
  });

  it('earns and spends points; a void gives them back', async () => {
    const r = await sell({ items: [{ product_id: rice().id, quantity: 2 }], payment_method: 'CARD', customer_id: cust.id });
    expect(r.body.points_earned).toBe(Math.floor(rice().retail_price * 2 / 100));
    expect((await sell({ items: [{ product_id: rice().id, quantity: 1 }], payment_method: 'CARD', customer_id: cust.id, points_redeem: 5 })).status).toBe(400);
    await s.api('POST', `/api/customers/${cust.id}/points`, { change: 200, reason: 'test' }, admin);
    const red = await sell({ items: [{ product_id: rice().id, quantity: 1 }], payment_method: 'CASH', cash_given: 1000, customer_id: cust.id, points_redeem: 150 });
    expect(red.body.points_value).toBe(150);
    expect(red.body.total_amount).toBe(c2(rice().retail_price - 150));
    const before = (await s.api('GET', `/api/customers/${cust.id}`, undefined, mary)).body.points;
    await s.api('POST', `/api/transactions/${red.body.id}/void`, { reason: 'test', approver_id: adminId, approver_pin: '1234' }, mary);
    const after = (await s.api('GET', `/api/customers/${cust.id}`, undefined, mary)).body.points;
    expect(after).toBe(before + 150 - red.body.points_earned);
  });
});

describe('purchasing, batches & expiry', () => {
  it('orders, part-receives with a batch, and sells the earliest-expiring batch first', async () => {
    const rice = byBarcode('1001001001');
    expect((await s.api('POST', '/api/purchasing/suppliers', { name: 'X' }, mary)).status).toBe(403);
    const sup = (await s.api('POST', '/api/purchasing/suppliers', { name: 'Ceylon Foods', lead_time_days: 4 }, admin)).body;
    expect(sup.lead_time_days).toBe(4);
    const po = (await s.api('POST', '/api/purchasing/orders', { supplier_id: sup.id, items: [{ product_id: rice.id, qty_ordered: 20, unit_cost: 660 }] }, admin)).body;
    expect(po.po_number).toMatch(/^PO-\d{8}-\d{4}$/);
    await s.api('POST', `/api/purchasing/orders/${po.id}/send`, undefined, admin);
    const stock0 = (await s.api('GET', `/api/products/${rice.id}`, undefined, admin)).body.stock_quantity;
    // Local date, like the server (a UTC date is a day behind before 5:30 AM in Sri Lanka)
    const soon = new Date(Date.now() + 5 * 86400e3).toLocaleDateString('en-CA');
    const rcv = await s.api('POST', `/api/purchasing/orders/${po.id}/receive`,
      { items: [{ po_item_id: po.items[0].id, qty: 15, batch_no: 'B-77', expiry_date: soon, unit_cost: 665 }] }, admin);
    expect(rcv.body.status).toBe('PARTIAL');
    const rice2 = (await s.api('GET', `/api/products/${rice.id}`, undefined, admin)).body;
    expect(rice2.stock_quantity).toBe(stock0 + 15);
    expect(rice2.cost_price).toBe(665);
    await sell({ items: [{ product_id: rice.id, quantity: 4 }], payment_method: 'CARD' });
    const batch = (await s.api('GET', `/api/products/${rice.id}/batches`, undefined, admin)).body.find((b: any) => b.batch_no === 'B-77');
    expect(batch.qty_remaining).toBe(11);
    const exp = (await s.api('GET', '/api/inventory/expiry?days=7', undefined, admin)).body;
    expect(exp.batches.some((b: any) => b.batch_no === 'B-77' && b.days_left === 5)).toBe(true);
    expect((await s.api('POST', `/api/inventory/batches/${batch.id}/write-off`, { reason: 'Expired' }, admin)).body.qty).toBe(11);
    const done = await s.api('POST', `/api/purchasing/orders/${po.id}/receive`, { items: [{ po_item_id: po.items[0].id, qty: 5 }] }, admin);
    expect(done.body.status).toBe('RECEIVED');
    expect((await s.api('POST', `/api/purchasing/orders/${po.id}/cancel`, undefined, admin)).status).toBe(409);
  });
});

describe('offline sales', () => {
  it('uploads a sale made offline: keeps its time and price, beyond stock, no duplicates', async () => {
    const coke = byBarcode('2001001004');
    const when = new Date(Date.now() - 2 * 3600e3).toISOString();
    const sale = {
      offline: true, offline_receipt: 'OFF-T2-261104-001', created_at: when, till: 'T2', client_ref: 'off-' + Date.now(),
      cashier_id: maryId, payment_method: 'CASH', cash_given: 1e7,
      items: [{ product_id: coke.id, name: coke.name, unit_price: coke.retail_price - 10, quantity: 5000 }],
    };
    const r = await sell(sale);
    expect(r.status).toBe(201);
    expect(r.body.is_offline).toBe(1);
    expect(r.body.created_at).toBe(when.slice(0, 19).replace('T', ' '));
    expect(r.body.items[0].price_at_sale).toBe(coke.retail_price - 10);
    expect((await sell(sale)).body.id).toBe(r.body.id);
    expect((await s.api('GET', '/api/transactions/receipt/off-t2-261104-001', undefined, mary)).body.id).toBe(r.body.id);
    const log = (await s.api('GET', '/api/admin/audit', undefined, admin)).body;
    expect(log.find((a: any) => a.action === 'OFFLINE_SALE_SYNCED').details).toMatch(/price_differs/);
  });
});

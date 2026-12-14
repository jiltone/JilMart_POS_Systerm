// Wholesale (quantity) prices, shelf-label price dates, returns to
// suppliers, and gift vouchers.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type TestServer } from './helpers/server';

let s: TestServer;
let admin: string, john: string, adminId: number;
let p: any;
const r2 = (n: number) => Math.round(n * 100) / 100;
const product = async (id = p.id) => (await s.api('GET', `/api/products/${id}`, undefined, admin)).body;
const shiftSummary = async () => (await s.api('GET', '/api/shifts/current', undefined, john)).body.summary;

beforeAll(async () => {
  s = await startServer();
  admin = await s.login('Admin', '1234');
  john = await s.login('John', '1111');
  adminId = await s.userId('Admin');
  await s.api('POST', '/api/shifts/open', { opening_float: 1000 }, john);
  await s.api('PUT', '/api/inventory/settings', { loyalty_enabled: '0' }, admin);
  const prods = (await s.api('GET', '/api/products', undefined, admin)).body;
  p = prods.find((x: any) => !x.is_weighed && x.track_stock && x.stock_quantity >= 60 && x.retail_price >= 100)
   || prods.find((x: any) => !x.is_weighed && x.track_stock);
  // a clean starting point: price 100, plenty of stock
  await s.api('PUT', `/api/products/${p.id}`, { ...p, retail_price: 100, cost_price: 70, stock_quantity: 200 }, admin);
  p = await product();
});
afterAll(async () => { await s?.stop(); });

describe('wholesale prices', () => {
  it('checks the prices make sense', async () => {
    const put = (tiers: unknown) => s.api('PUT', `/api/products/${p.id}`, { ...p, price_tiers: tiers }, admin);
    expect((await put([{ min_qty: 1, price: 90 }])).status).toBe(400);
    expect((await put([{ min_qty: 12, price: 100 }])).status).toBe(400);
    expect((await put([{ min_qty: 12, price: 90 }, { min_qty: 12, price: 85 }])).status).toBe(400);
    const ok = await put([{ min_qty: 24, price: 85 }, { min_qty: 12, price: 90 }]);
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.body.price_tiers)).toEqual([{ min_qty: 12, price: 90 }, { min_qty: 24, price: 85 }]);
    p = ok.body;
  });

  it('charges the wholesale price for big quantities only', async () => {
    const sell = (qty: number) => s.api('POST', '/api/transactions', { items: [{ product_id: p.id, quantity: qty }], payment_method: 'CASH', cash_given: 100000 }, john);
    const small = (await sell(5)).body;
    expect(small.total_amount).toBe(500);
    expect(small.items[0].list_price).toBeNull();
    const dozen = (await sell(12)).body;
    expect(dozen.total_amount).toBe(1080);
    expect(dozen.items[0]).toMatchObject({ price_at_sale: 90, list_price: 100 });
    expect((await sell(30)).body.total_amount).toBe(2550);
  });

  it('returns pay back what was charged', async () => {
    const t = (await s.api('POST', '/api/transactions', { items: [{ product_id: p.id, quantity: 12 }], payment_method: 'CASH', cash_given: 2000 }, john)).body;
    const ref = await s.api('POST', `/api/transactions/${t.id}/refund`, { reason: 'x', method: 'CARD', items: [{ transaction_item_id: t.items[0].id, quantity: 2 }] }, admin);
    expect(ref.body.amount).toBe(180);
  });

  it('remembers when the price changed (for shelf labels)', async () => {
    const before = (await product()).price_changed_at;
    await new Promise(r => setTimeout(r, 1100));
    await s.api('PUT', `/api/products/${p.id}`, { ...p, name: p.name }, admin);           // no price change
    expect((await product()).price_changed_at).toBe(before);
    await s.api('PUT', `/api/products/${p.id}`, { ...p, retail_price: 105 }, admin);
    const after = (await product()).price_changed_at;
    expect(after > before).toBe(true);
    await s.api('PUT', `/api/products/${p.id}`, { ...p, retail_price: 100 }, admin);
  });
});

describe('returns to suppliers', () => {
  let supplier: any, batchId: number;
  it('sends goods back: stock down, supplier owes us', async () => {
    supplier = (await s.api('POST', '/api/purchasing/suppliers', { name: 'Return Test Supplies' }, admin)).body;
    // a delivery with a batch, so one batch can be sent back
    const po = (await s.api('POST', '/api/purchasing/orders', { supplier_id: supplier.id, items: [{ product_id: p.id, qty_ordered: 10, unit_cost: 72 }] }, admin)).body;
    await s.api('POST', `/api/purchasing/orders/${po.id}/send`, {}, admin);
    await s.api('POST', `/api/purchasing/orders/${po.id}/receive`, { items: [{ po_item_id: po.items[0].id, qty: 10, batch_no: 'B-RET', expiry_date: '2030-01-01' }] }, admin);
    batchId = (await s.api('GET', `/api/products/${p.id}/batches`, undefined, admin)).body.find((b: any) => b.batch_no === 'B-RET').id;

    expect((await s.api('POST', '/api/purchasing/returns', { supplier_id: supplier.id, items: [{ product_id: p.id, qty: 1 }] }, john)).status).toBe(403);
    expect((await s.api('POST', '/api/purchasing/returns', { supplier_id: supplier.id, items: [{ product_id: p.id, qty: 11, batch_id: batchId }] }, admin)).status).toBe(400);
    const stock = (await product()).stock_quantity;
    const r = await s.api('POST', '/api/purchasing/returns', { supplier_id: supplier.id, notes: 'Damaged in delivery',
      items: [{ product_id: p.id, qty: 4, batch_id: batchId, reason: 'Crushed' }] }, admin);
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: 'CREDIT_DUE', total: 288 });       // 4 × 72 (the batch cost)
    expect(r.body.return_number).toMatch(/^SRN-\d{8}-0001$/);
    expect(r.body.items[0]).toMatchObject({ batch_no: 'B-RET', qty: 4, reason: 'Crushed' });
    expect((await product()).stock_quantity).toBe(stock - 4);
    const b = (await s.api('GET', `/api/products/${p.id}/batches`, undefined, admin)).body.find((x: any) => x.id === batchId);
    expect(b.qty_remaining).toBe(6);
    const sup = (await s.api('GET', '/api/purchasing/suppliers', undefined, admin)).body.find((x: any) => x.id === supplier.id);
    expect(sup.credit_due).toBe(288);
  });

  it('is settled with a credit note', async () => {
    const list = (await s.api('GET', '/api/purchasing/returns?status=CREDIT_DUE', undefined, admin)).body;
    expect(list).toHaveLength(1);
    expect((await s.api('POST', `/api/purchasing/returns/${list[0].id}/credited`, {}, admin)).status).toBe(400);
    const c = await s.api('POST', `/api/purchasing/returns/${list[0].id}/credited`, { credit_note: 'CN-5521' }, admin);
    expect(c.body).toMatchObject({ status: 'CREDITED', credit_note: 'CN-5521' });
    expect((await s.api('POST', `/api/purchasing/returns/${list[0].id}/credited`, { credit_note: 'again' }, admin)).status).toBe(409);
    const sup = (await s.api('GET', '/api/purchasing/suppliers', undefined, admin)).body.find((x: any) => x.id === supplier.id);
    expect(sup.credit_due).toBe(0);
  });
});

describe('gift vouchers', () => {
  let code: string, vid: number;
  const sale = (extra: Record<string, unknown>, qty = 3) =>
    s.api('POST', '/api/transactions', { items: [{ product_id: p.id, quantity: qty }], payment_method: 'SPLIT', ...extra }, john);

  it('sells a voucher for cash; the cash is in the drawer but not in sales', async () => {
    const before = await shiftSummary();
    const r = await s.api('POST', '/api/vouchers', { amount: 1000, method: 'CASH', issued_to: 'For Amma' }, john);
    expect(r.status).toBe(201);
    code = r.body.code; vid = r.body.id;
    expect(code).toMatch(/^29\d{11}$/);
    expect(r.body).toMatchObject({ balance: 1000, usable: true, status: 'ACTIVE' });
    const after = await shiftSummary();
    expect(after.expected_cash).toBe(r2(before.expected_cash + 1000));
    expect(after.gross_sales).toBe(before.gross_sales);
    expect(after.vouchers_sold).toMatchObject({ count: 1, cash: 1000 });
  });

  it('a free voucher needs a supervisor and a reason', async () => {
    expect((await s.api('POST', '/api/vouchers', { amount: 500, method: 'FREE' }, john)).status).toBe(400);
    const r = await s.api('POST', '/api/vouchers', { amount: 500, method: 'FREE', note: 'Raffle prize' }, john);
    expect(r.status).toBe(403);
    expect(r.body.approval_reason).toMatch(/supervisor/);
    expect((await s.api('POST', '/api/vouchers', { amount: 500, method: 'FREE', note: 'Raffle prize', approver_id: adminId, approver_pin: '1234' }, john)).status).toBe(201);
  });

  it('pays part of a bill, bit by bit, never more than is left', async () => {
    expect((await s.api('GET', `/api/vouchers/check/${code}`, undefined, john)).body.balance).toBe(1000);
    expect((await s.api('GET', '/api/vouchers/check/2900000000000', undefined, john)).status).toBe(404);
    const r = await sale({ voucher_code: code, voucher_amount: 300 });      // 3 × 100 = 300
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ voucher_amount: 300, cash_given: 0, voucher: { code, balance: 700 } });
    const mixed = await sale({ voucher_code: code, voucher_amount: 200, cash_given: 100 });
    expect(mixed.body.voucher.balance).toBe(500);
    expect((await sale({ voucher_code: code, voucher_amount: 600, cash_given: 400 }, 10)).body.error).toMatch(/only has 500/);
    expect((await sale({ voucher_code: '2912345678901', voucher_amount: 100, cash_given: 200 })).status).toBe(400);
    expect((await shiftSummary()).voucher_sales).toBe(500);
  });

  it('a voided sale gives the money back to the voucher', async () => {
    const r = await sale({ voucher_code: code, voucher_amount: 300 });
    expect(r.body.voucher.balance).toBe(200);
    await s.api('POST', `/api/transactions/${r.body.id}/void`, { reason: 'mistake' }, admin);
    expect((await s.api('GET', `/api/vouchers/check/${code}`, undefined, john)).body.balance).toBe(500);
  });

  it('back office: list, history and cancel', async () => {
    expect((await s.api('GET', '/api/vouchers', undefined, john)).status).toBe(403);
    const list = (await s.api('GET', '/api/vouchers', undefined, admin)).body;
    expect(list.outstanding).toMatchObject({ n: 2, total: 1000 });         // 500 left + the 500 free one
    const h = (await s.api('GET', `/api/vouchers/${vid}/history`, undefined, admin)).body;
    expect(h.rows.map((x: any) => x.kind)).toEqual(['ISSUE', 'REDEEM', 'REDEEM', 'REDEEM', 'VOID']);
    expect(h.rows.at(-1).balance_after).toBe(500);
    const c = await s.api('POST', `/api/vouchers/${vid}/cancel`, { reason: 'Lost, replaced' }, admin);
    expect(c.body).toMatchObject({ status: 'CANCELLED', balance: 0, usable: false });
    expect((await sale({ voucher_code: code, voucher_amount: 100, cash_given: 200 })).body.error).toMatch(/cancelled/);
  });
});

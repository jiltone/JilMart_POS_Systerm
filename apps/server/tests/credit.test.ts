// Customer credit accounts: limits, on-account sales (whole and split),
// supervisor approval over the limit, payments into the cash drawer, voids,
// refunds back to the account, opening balances, statements and reminders.
import http from 'node:http';
import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type TestServer } from './helpers/server';

let s: TestServer;
let admin: string, john: string, adminId: number;
let p: { id: number; retail_price: number };
let cust: { id: number; name: string };

const sms: URLSearchParams[] = [];
const gateway = http.createServer((req, res) => { sms.push(new URL(req.url!, 'http://x').searchParams); res.end('OK'); });

const r2 = (n: number) => Math.round(n * 100) / 100;
const account = async () => (await s.api('GET', `/api/customers/${cust.id}`, undefined, admin)).body;
const sale = (extra: Record<string, unknown>, qty = 1) =>
  s.api('POST', '/api/transactions', { items: [{ product_id: p.id, quantity: qty }], customer_id: cust.id, ...extra }, john);

beforeAll(async () => {
  await new Promise<void>(r => gateway.listen(0, '127.0.0.1', r));
  s = await startServer();
  admin = await s.login('Admin', '1234');
  john = await s.login('John', '1111');
  adminId = await s.userId('Admin');
  await s.api('POST', '/api/shifts/open', { opening_float: 1000 }, john);
  await s.api('PUT', '/api/inventory/settings', { loyalty_enabled: '0' }, admin);   // keep the sums simple
  const prods = (await s.api('GET', '/api/products', undefined, admin)).body;
  p = prods.filter((x: any) => !x.is_weighed && x.stock_quantity >= 50 && x.retail_price >= 100).sort((a: any, b: any) => a.retail_price - b.retail_price)[0];
  if (!p) {
    const any = prods.find((x: any) => !x.is_weighed);
    await s.api('PUT', `/api/products/${any.id}`, { retail_price: 200 }, admin);
    await s.api('POST', `/api/inventory/adjust`, { product_id: any.id, change: 100, reason: 'test stock' }, admin);
    p = { id: any.id, retail_price: 200 };
  }
  cust = (await s.api('POST', '/api/customers', { name: 'Book Customer', phone: '0771112233', consent: true }, john)).body;
});
afterAll(async () => { await s?.stop(); gateway.close(); });

describe('credit accounts', () => {
  it('a customer without a credit limit cannot buy on account', async () => {
    const r = await sale({ payment_method: 'CREDIT' });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/Set a credit limit/);
    const noCust = await s.api('POST', '/api/transactions', { items: [{ product_id: p.id, quantity: 1 }], payment_method: 'CREDIT' }, john);
    expect(noCust.body.error).toMatch(/Choose the customer/);
  });

  it('only supervisors set the limit; it is checked', async () => {
    expect((await s.api('PUT', `/api/customers/${cust.id}`, { credit_limit: 5000 }, john)).status).toBe(403);
    expect((await s.api('PUT', `/api/customers/${cust.id}`, { credit_limit: -1 }, admin)).status).toBe(400);
    const r = await s.api('PUT', `/api/customers/${cust.id}`, { credit_limit: p.retail_price * 3, credit_days: 30 }, admin);
    expect(r.status).toBe(200);
    expect(r.body.account).toMatchObject({ limit: r2(p.retail_price * 3), balance: 0, available: r2(p.retail_price * 3), overdue: false });
  });

  it('puts the whole bill on account, and the receipt knows the new balance', async () => {
    const r = await sale({ payment_method: 'CREDIT' });
    expect(r.status).toBe(201);
    expect(r.body.credit_amount).toBe(p.retail_price);
    expect(r.body.credit_balance_after).toBe(p.retail_price);
    expect(r.body.cash_given).toBe(0);
    const a = (await account()).account;
    expect(a.balance).toBe(p.retail_price);
    expect(a.owing_since).toBeTruthy();
  });

  it('split: part cash, part on account', async () => {
    const half = r2(p.retail_price / 2);
    const r = await sale({ payment_method: 'SPLIT', credit_amount: half, cash_given: 1000 }, 1);
    expect(r.status).toBe(201);
    expect(r.body.credit_amount).toBe(half);
    expect(r.body.change_given).toBe(r2(1000 - (p.retail_price - half)));
    expect((await account()).account.balance).toBe(r2(p.retail_price + half));
    const bad = await sale({ payment_method: 'SPLIT', credit_amount: p.retail_price * 2, cash_given: 0 });
    expect(bad.status).toBe(400);
  });

  it('going over the limit needs a supervisor', async () => {
    const before = (await account()).account.balance;
    const r = await sale({ payment_method: 'CREDIT' }, 2);
    expect(r.status).toBe(403);
    expect(r.body.needs_approval).toBe(true);
    expect(r.body.approval_reason).toMatch(/over their credit limit/);
    expect((await sale({ payment_method: 'CREDIT', approver_id: adminId, approver_pin: '0000' }, 2)).status).toBe(403);
    const ok = await sale({ payment_method: 'CREDIT', approver_id: adminId, approver_pin: '1234' }, 2);
    expect(ok.status).toBe(201);
    expect((await account()).account.balance).toBe(r2(before + p.retail_price * 2));
    const audit = (await s.api('GET', '/api/admin/audit?action=CREDIT_OVER_LIMIT', undefined, admin)).body;
    expect(audit).toHaveLength(1);
  });

  it('a cash payment goes into the drawer and the Z-report', async () => {
    const shiftBefore = (await s.api('GET', '/api/shifts/current', undefined, john)).body.summary;
    const bal = (await account()).account.balance;
    expect((await s.api('POST', `/api/customers/${cust.id}/payments`, { amount: bal + 1, method: 'CASH' }, john)).status).toBe(400);
    expect((await s.api('POST', `/api/customers/${cust.id}/payments`, { amount: 10 }, john)).status).toBe(400);
    const r = await s.api('POST', `/api/customers/${cust.id}/payments`, { amount: 100, method: 'CASH' }, john);
    expect(r.status).toBe(201);
    expect(r.body.payment).toMatchObject({ kind: 'PAYMENT', amount: -100, method: 'CASH', balance_after: r2(bal - 100) });
    const card = await s.api('POST', `/api/customers/${cust.id}/payments`, { amount: 50, method: 'CARD', reference: 'A1' }, john);
    expect(card.body.customer.account.balance).toBe(r2(bal - 150));

    const shift = (await s.api('GET', '/api/shifts/current', undefined, john)).body.summary;
    expect(shift.expected_cash).toBe(r2(shiftBefore.expected_cash + 100));        // card doesn't go in the drawer
    expect(shift.credit_payments).toMatchObject({ count: 2, total: 150, cash: 100, card: 50 });
    expect(shift.credit_sales).toBe(r2(p.retail_price + p.retail_price / 2 + p.retail_price * 2));
  });

  it('voiding an on-account sale takes it off the balance', async () => {
    const r = await sale({ payment_method: 'CREDIT', approver_id: adminId, approver_pin: '1234' });   // over the limit by now
    expect(r.status).toBe(201);
    const bal = (await account()).account.balance;
    const v = await s.api('POST', `/api/transactions/${r.body.id}/void`, { reason: 'wrong customer' }, admin);
    expect(v.status).toBe(200);
    expect((await account()).account.balance).toBe(r2(bal - p.retail_price));
  });

  it('returned items can go back on the account', async () => {
    const r = await sale({ payment_method: 'CREDIT', approver_id: adminId, approver_pin: '1234' });   // over the limit by now
    expect(r.status).toBe(201);
    const bal = (await account()).account.balance;
    const ref = await s.api('POST', `/api/transactions/${r.body.id}/refund`, {
      reason: 'damaged', method: 'CREDIT', items: [{ transaction_item_id: r.body.items[0].id, quantity: 1 }] }, admin);
    expect(ref.status).toBe(201);
    expect(ref.body.method).toBe('CREDIT');
    expect((await account()).account.balance).toBe(r2(bal - p.retail_price));
    // a sale with no customer can't be refunded to an account
    const plain = await s.api('POST', '/api/transactions', { items: [{ product_id: p.id, quantity: 1 }], payment_method: 'CASH' }, john);
    const bad = await s.api('POST', `/api/transactions/${plain.body.id}/refund`, {
      reason: 'x', method: 'CREDIT', items: [{ transaction_item_id: plain.body.items[0].id, quantity: 1 }] }, admin);
    expect(bad.status).toBe(400);
  });

  it('opening balance from the paper book, and the statement adds up', async () => {
    expect((await s.api('POST', `/api/customers/${cust.id}/credit-adjust`, { amount: 500, note: 'Book' }, john)).status).toBe(403);
    expect((await s.api('POST', `/api/customers/${cust.id}/credit-adjust`, { amount: 500 }, admin)).status).toBe(400);
    const r = await s.api('POST', `/api/customers/${cust.id}/credit-adjust`, { amount: 500, note: 'Old book balance' }, admin);
    expect(r.status).toBe(201);

    const st = (await s.api('GET', `/api/customers/${cust.id}/ledger`, undefined, admin)).body;
    expect(st.opening).toBe(0);
    const sum = r2(st.rows.reduce((t: number, x: any) => t + x.amount, 0));
    expect(sum).toBe(st.closing);
    expect(st.closing).toBe(r.body.account.balance);
    expect(st.rows.map((x: any) => x.kind)).toEqual(expect.arrayContaining(['SALE', 'PAYMENT', 'VOID', 'REFUND', 'ADJUST']));
    for (let i = 1; i < st.rows.length; i++) expect(st.rows[i].balance_after).toBe(r2(st.rows[i - 1].balance_after + st.rows[i].amount));

    const tomorrow = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
    const later = (await s.api('GET', `/api/customers/${cust.id}/ledger?from=${tomorrow}`, undefined, admin)).body;
    expect(later.rows).toHaveLength(0);
    expect(later.opening).toBe(st.closing);
  });

  it('lists who owes money, and the owner sees the total', async () => {
    const owes = (await s.api('GET', '/api/customers?owes=1', undefined, admin)).body;
    expect(owes.map((c: any) => c.id)).toContain(cust.id);
    const ov = (await s.api('GET', '/api/customers/credit/overview', undefined, admin)).body;
    expect(ov.customers_owing).toBe(1);
    expect(ov.total_owed).toBe((await account()).account.balance);
    expect((await s.api('GET', '/api/customers/credit/overview', undefined, john)).status).toBe(403);
    const owner = (await s.api('GET', '/api/owner/summary', undefined, admin)).body;
    expect(owner.alerts.credit.total_owed).toBe(ov.total_owed);
  });

  it('sends an SMS reminder with the balance', async () => {
    const port = (gateway.address() as net.AddressInfo).port;
    await s.api('PUT', '/api/inventory/settings', { sms_provider: 'http', sms_http_url: `http://127.0.0.1:${port}/send?to={to}&msg={message}` }, admin);
    const r = await s.api('POST', `/api/customers/${cust.id}/remind`, undefined, admin);
    expect(r.status).toBe(200);
    const bal = (await account()).account.balance;
    expect(sms.at(-1)!.get('msg')).toContain(bal.toLocaleString('en-US', { minimumFractionDigits: 2 }));
    expect(sms.at(-1)!.get('to')).toMatch(/771112233/);
  });
});

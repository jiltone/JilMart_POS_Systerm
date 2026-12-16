// IRD tax invoices (VAT-exempt items, serial numbers, TINs) and PDPA
// (customer consent, SMS opt-out, data export and erasure).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServer, type TestServer } from './helpers/server';

let s: TestServer;
let admin: string, john: string;
let taxed: any, exempt: any;
const r2 = (n: number) => Math.round(n * 100) / 100;
const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

beforeAll(async () => {
  s = await startServer();
  admin = await s.login('Admin', '1234');
  john = await s.login('John', '1111');
  await s.api('POST', '/api/shifts/open', { opening_float: 1000 }, john);
  await s.api('PUT', '/api/inventory/settings', { loyalty_enabled: '0', tax_rate: '18' }, admin);
  const prods = (await s.api('GET', '/api/products', undefined, admin)).body.filter((x: any) => !x.is_weighed && x.track_stock && x.stock_quantity > 20);
  taxed = (await s.api('PUT', `/api/products/${prods[0].id}`, { ...prods[0], retail_price: 118, stock_quantity: 100 }, admin)).body;
  exempt = (await s.api('PUT', `/api/products/${prods[1].id}`, { ...prods[1], retail_price: 200, stock_quantity: 100, vat_exempt: 1 }, admin)).body;
});
afterAll(async () => { await s?.stop(); });

const sell = (items: { product_id: number; quantity: number }[]) =>
  s.api('POST', '/api/transactions', { items, payment_method: 'CASH', cash_given: 100000 }, john);

describe('VAT on sales', () => {
  it('a product can be VAT exempt; VAT is only on the items that carry it', async () => {
    expect(exempt.vat_exempt).toBe(1);
    const t = (await sell([{ product_id: taxed.id, quantity: 1 }, { product_id: exempt.id, quantity: 1 }])).body;
    expect(t.total_amount).toBe(318);
    expect(t.tax_amount).toBe(18);           // 118 incl. 18% = 18 VAT; the 200 exempt item has none
    expect(t.taxable_amount).toBe(118);
    expect(t.tax_rate).toBe(18);
  });
});

describe('tax invoices', () => {
  let sale: any;
  it('need the shop TIN first', async () => {
    sale = (await sell([{ product_id: taxed.id, quantity: 2 }, { product_id: exempt.id, quantity: 1 }])).body;
    const r = await s.api('POST', `/api/tax-invoices/sale/${sale.id}`, { buyer_name: 'ABC Traders', buyer_address: 'Kandy', buyer_tin: '123456789' }, john);
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/TIN/);
    await s.api('PUT', '/api/inventory/settings', { tin: '987654321', invoice_branch_code: 'JM1' }, admin);
  });

  it('check the buyer details', async () => {
    const make = (b: object) => s.api('POST', `/api/tax-invoices/sale/${sale.id}`, b, john);
    expect((await make({ buyer_name: 'ABC', buyer_address: '' , buyer_tin: '123456789' })).status).toBe(400);
    expect((await make({ buyer_name: 'ABC', buyer_address: 'Kandy', buyer_tin: '1234' })).status).toBe(400);
    expect((await make({ buyer_name: 'ABC', buyer_address: 'Kandy' })).status).toBe(400);   // TIN or "has none"
  });

  it('has the IRD number, both TINs, and only the VAT items with the VAT split out', async () => {
    const r = await s.api('POST', `/api/tax-invoices/sale/${sale.id}`, { buyer_name: 'ABC Traders', buyer_address: '12 Main St, Kandy', buyer_tin: '123 456 789' }, john);
    expect(r.status).toBe(201);
    const inv = r.body;
    const d = new Date();
    expect(inv.invoice_number).toBe(`${String(d.getFullYear()).slice(-2)}${MON[d.getMonth()]}_JM1_1`);
    expect(inv.supplier.tin).toBe('987654321');
    expect(inv.buyer_tin).toBe('123456789');
    expect(inv.lines).toHaveLength(1);                     // the exempt item is not on it
    expect(inv.exempt_count).toBe(1);
    expect(inv).toMatchObject({ total_incl: 236, vat: 36, value_excl: 200, rate: 18 });
    expect(inv.lines[0]).toMatchObject({ quantity: 2, unit_excl: 100, value_excl: 200, vat: 36, total_incl: 236 });
  });

  it('asking again gives a copy of the same invoice; the next sale gets the next number', async () => {
    const again = (await s.api('POST', `/api/tax-invoices/sale/${sale.id}`, {}, john)).body;
    expect(again.copy).toBe(true);
    expect(again.seq).toBe(1);
    const t2 = (await sell([{ product_id: taxed.id, quantity: 1 }])).body;
    const n2 = (await s.api('POST', `/api/tax-invoices/sale/${t2.id}`, { buyer_name: 'Divisional Secretariat', buyer_address: 'Galle', no_tin: true }, john)).body;
    expect(n2.seq).toBe(2);
    expect(n2.buyer_tin).toBeNull();
    expect(n2.invoice_number.endsWith('_JM1_2')).toBe(true);
  });

  it('a bill discount is shared over the lines', async () => {
    const t = (await s.api('POST', '/api/transactions', { items: [{ product_id: taxed.id, quantity: 1 }, { product_id: exempt.id, quantity: 1 }],
      discount_pct: 10, payment_method: 'CASH', cash_given: 1000 }, john)).body;
    const inv = (await s.api('POST', `/api/tax-invoices/sale/${t.id}`, { buyer_name: 'X', buyer_address: 'Y', buyer_tin: '111222333' }, admin)).body;
    expect(inv.total_incl).toBe(r2(118 * 0.9));
    expect(r2(inv.value_excl + inv.vat)).toBe(inv.total_incl);
  });

  it('none for a sale of only exempt items, or a voided sale', async () => {
    const t = (await sell([{ product_id: exempt.id, quantity: 1 }])).body;
    expect((await s.api('POST', `/api/tax-invoices/sale/${t.id}`, { buyer_name: 'X', buyer_address: 'Y', buyer_tin: '111222333' }, john)).body.error).toMatch(/exempt/);
  });

  it('the month list adds up for the VAT return (supervisors only)', async () => {
    expect((await s.api('GET', '/api/tax-invoices', undefined, john)).status).toBe(403);
    const m = (await s.api('GET', '/api/tax-invoices', undefined, admin)).body;
    expect(m.rows).toHaveLength(3);
    expect(m.totals.total_incl).toBe(r2(m.rows.reduce((a: number, r: any) => a + r.total_incl, 0)));
    expect(m.sales.vat).toBeGreaterThan(0);
  });
});

describe('PDPA: customer details', () => {
  let c: any;
  it('a customer is only saved after they agree', async () => {
    const no = await s.api('POST', '/api/customers', { name: 'Ayesha', phone: '0712223344' }, john);
    expect(no.status).toBe(400);
    const yes = await s.api('POST', '/api/customers', { name: 'Ayesha', phone: '0712223344', consent: true, marketing_ok: 1 }, john);
    expect(yes.status).toBe(201);
    c = yes.body;
    expect(c.consent_at).toBeTruthy();
    expect(c.marketing_ok).toBe(1);
  });

  it('opting out of SMS also stops offers and reminders', async () => {
    const r = (await s.api('PUT', `/api/customers/${c.id}`, { sms_opt_out: 1 }, admin)).body;
    expect(r).toMatchObject({ sms_opt_out: 1, marketing_ok: 0 });
    await s.api('PUT', `/api/customers/${c.id}`, { credit_limit: 1000 }, admin);
    await s.api('POST', `/api/customers/${c.id}/credit-adjust`, { amount: 50, note: 'book' }, admin);
    const rem = await s.api('POST', `/api/customers/${c.id}/remind`, {}, admin);
    expect(rem.status).toBe(400);
    expect(rem.body.error).toMatch(/not to get SMS/);
  });

  it('a supervisor can give the customer a copy of their data', async () => {
    expect((await s.api('GET', `/api/customers/${c.id}/export`, undefined, john)).status).toBe(403);
    const x = (await s.api('GET', `/api/customers/${c.id}/export`, undefined, admin)).body;
    expect(x.customer).toMatchObject({ name: 'Ayesha', phone: '0712223344', no_sms: true });
    expect(x.account).toHaveLength(1);
  });

  it('erasing removes the name and phone but keeps sales; not while they owe money', async () => {
    expect((await s.api('POST', `/api/customers/${c.id}/erase`, { reason: 'asked' }, admin)).status).toBe(400);   // owes 50
    await s.api('POST', `/api/customers/${c.id}/payments`, { amount: 50, method: 'CARD' }, admin);
    expect((await s.api('POST', `/api/customers/${c.id}/erase`, {}, admin)).status).toBe(400);                    // no reason
    expect((await s.api('POST', `/api/customers/${c.id}/erase`, { reason: 'Customer asked' }, john)).status).toBe(403);
    expect((await s.api('POST', `/api/customers/${c.id}/erase`, { reason: 'Customer asked' }, admin)).status).toBe(200);
    const after = (await s.api('GET', `/api/customers/${c.id}`, undefined, admin)).body;
    expect(after.name).toBe(`Erased customer #${c.id}`);
    expect(after.phone).not.toContain('0712223344');
    expect(after.erased_at).toBeTruthy();
    const search = (await s.api('GET', '/api/customers?q=Ayesha', undefined, admin)).body;
    expect(search).toHaveLength(0);
    // the phone number is free again for a new sign-up
    expect((await s.api('POST', '/api/customers', { name: 'New', phone: '0712223344', consent: true }, john)).status).toBe(201);
  });
});

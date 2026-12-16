// IRD tax invoices (VAT Act s.20, Gazette 2481/22 — mandatory from 1 Oct 2026).
// A till receipt is not a tax invoice; when a buyer asks for one, it is made
// from the sale: serial YYMMM_QQQQ_XXXXX, both TINs, value without VAT, VAT,
// total — and only the items that carry VAT.
const express = require('express');
const router  = express.Router();
const db      = require('../db');
const audit   = require('../lib/audit');
const { requireRole } = require('../lib/auth');
const { r2 }  = require('../lib/money');

const fail = (status, error) => ({ status, error });
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const setting = k => db.prepare('SELECT value FROM settings WHERE key=?').get(k)?.value || '';
const isTin = v => /^\d{9}$/.test(String(v || ''));

// The lines and amounts of a sale's tax invoice (exempt items left out).
// The bill discount and points are shared over the lines like the VAT is.
function linesOf(t, rate) {
  const items = db.prepare(`SELECT ti.*, COALESCE(ti.description, p.name) as name, p.unit, p.is_weighed
      FROM transaction_items ti JOIN products p ON p.id=ti.product_id WHERE ti.transaction_id=? ORDER BY ti.id`).all(t.id);
  const net = i => r2(i.price_at_sale * i.quantity - (i.discount_amount || 0));
  const all = items.reduce((s, i) => s + net(i), 0);
  const share = all > 0 ? t.total_amount / all : 0;
  const taxed = items.filter(i => !i.vat_exempt);
  const lines = taxed.map(i => {
    const incl = r2(net(i) * share);
    const excl = r2(incl * 100 / (100 + rate));
    return { name: i.name, quantity: i.quantity, unit: i.is_weighed ? 'kg' : (i.unit || 'pcs'),
             unit_excl: i.quantity ? r2(excl / i.quantity) : excl, value_excl: excl, vat: r2(incl - excl), total_incl: incl };
  });
  const total_incl = r2(lines.reduce((s, l) => s + l.total_incl, 0));
  const vat = r2(total_incl * rate / (100 + rate));
  const value_excl = r2(total_incl - vat);
  // Make the line values add up exactly to the totals (rounding)
  const diff = r2(value_excl - lines.reduce((s, l) => s + l.value_excl, 0));
  if (lines.length && diff) { const l = lines[lines.length - 1]; l.value_excl = r2(l.value_excl + diff); l.vat = r2(l.total_incl - l.value_excl); }
  return { lines, total_incl, vat, value_excl, exempt_count: items.length - taxed.length };
}

function full(inv) {
  const t = db.prepare('SELECT * FROM transactions WHERE id=?').get(inv.transaction_id);
  const x = linesOf(t, inv.rate);
  const cashier = inv.cashier_id ? db.prepare('SELECT name FROM cashiers WHERE id=?').get(inv.cashier_id)?.name : null;
  return { ...inv, receipt_number: t.receipt_number, supply_date: t.created_at, lines: x.lines, exempt_count: x.exempt_count,
    cashier_name: cashier,
    supplier: { name: setting('store_name') || 'JilMart Supermarket', address: setting('store_address'), tin: setting('tin'),
                vat_number: setting('vat_number'), phone: setting('store_phone') } };
}

function nextNumber() {
  const now = new Date();
  const seq = (db.prepare('SELECT MAX(seq) as m FROM tax_invoices').get().m || 0) + 1;
  const code = (setting('invoice_branch_code') || 'MAIN').replace(/[^A-Za-z0-9]/g, '').slice(0, 15) || 'MAIN';
  return { seq, number: `${String(now.getFullYear()).slice(-2)}${MONTHS[now.getMonth()]}_${code}_${seq}` };
}

// The tax invoice already made for a sale (or 404)
router.get('/sale/:txnId', (req, res) => {
  const inv = db.prepare('SELECT * FROM tax_invoices WHERE transaction_id=?').get(req.params.txnId);
  if (!inv) throw fail(404, 'No tax invoice for this sale yet');
  res.json(full(inv));
});

// Make the tax invoice for a sale. Asking again returns the same invoice (a copy).
router.post('/sale/:txnId', (req, res) => {
  const existing = db.prepare('SELECT * FROM tax_invoices WHERE transaction_id=?').get(req.params.txnId);
  if (existing) return res.json({ ...full(existing), copy: true });

  const tin = setting('tin');
  const rate = Number(setting('tax_rate')) || 0;
  if (!isTin(tin) || !(rate > 0)) throw fail(400, "Tax invoices need the shop's 9-digit TIN and the VAT rate (Settings → Store)");
  const t = db.prepare('SELECT * FROM transactions WHERE id=?').get(req.params.txnId);
  if (!t) throw fail(404, 'Sale not found');
  if (t.status === 'VOIDED') throw fail(400, 'This sale was voided');
  const saleRate = t.tax_rate ?? rate;
  if (!(saleRate > 0)) throw fail(400, 'No VAT was charged on this sale');

  const b = req.body || {};
  const name = String(b.buyer_name || '').trim().slice(0, 120);
  const address = String(b.buyer_address || '').trim().slice(0, 250);
  const btin = String(b.buyer_tin || '').replace(/\s/g, '');
  if (!name || !address) throw fail(400, "Enter the buyer's name and address");
  if (btin && !isTin(btin)) throw fail(400, "The buyer's TIN must be 9 digits");
  if (!btin && !b.no_tin) throw fail(400, "Enter the buyer's 9-digit TIN (or tick that they have none, e.g. a government office)");

  const x = linesOf(t, saleRate);
  if (!x.lines.length) throw fail(400, 'Every item in this sale is VAT exempt — no tax invoice is needed');

  const id = db.transaction(() => {
    const n = nextNumber();
    return db.prepare(`INSERT INTO tax_invoices (invoice_number,seq,transaction_id,buyer_name,buyer_address,buyer_tin,rate,value_excl,vat,total_incl,cashier_id)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(n.number, n.seq, t.id, name, address, btin || null, saleRate, x.value_excl, x.vat, x.total_incl, req.user.id).lastInsertRowid;
  })();
  const inv = db.prepare('SELECT * FROM tax_invoices WHERE id=?').get(id);
  audit(req, 'TAX_INVOICE', 'transaction', t.id, { invoice: inv.invoice_number, receipt: t.receipt_number, buyer: name, buyer_tin: btin || null, total: inv.total_incl });
  res.status(201).json(full(inv));
});

// For the VAT return: invoices in a month (?month=YYYY-MM)
router.get('/', requireRole('supervisor'), (req, res) => {
  const month = /^\d{4}-\d\d$/.test(String(req.query.month || '')) ? req.query.month
    : db.prepare("SELECT strftime('%Y-%m','now','localtime') as m").get().m;
  const rows = db.prepare(`SELECT i.*, t.receipt_number, t.created_at as supply_date, c.name as cashier_name FROM tax_invoices i
      JOIN transactions t ON t.id=i.transaction_id LEFT JOIN cashiers c ON c.id=i.cashier_id
      WHERE strftime('%Y-%m',i.issued_at,'localtime')=? ORDER BY i.seq`).all(month);
  const totals = rows.reduce((s, r) => ({ value_excl: r2(s.value_excl + r.value_excl), vat: r2(s.vat + r.vat), total_incl: r2(s.total_incl + r.total_incl) }),
    { value_excl: 0, vat: 0, total_incl: 0 });
  // All VAT charged on sales in the month (receipts too), for comparison
  const sales = db.prepare(`SELECT COALESCE(ROUND(SUM(tax_amount),2),0) as vat, COALESCE(ROUND(SUM(COALESCE(taxable_amount,total_amount)),2),0) as taxable
      FROM transactions WHERE status!='VOIDED' AND strftime('%Y-%m',created_at,'localtime')=?`).get(month);
  res.json({ month, rows, totals, sales });
});

router.get('/:id', (req, res) => {
  const inv = db.prepare('SELECT * FROM tax_invoices WHERE id=?').get(req.params.id);
  if (!inv) throw fail(404, 'Tax invoice not found');
  res.json(full(inv));
});

module.exports = router;

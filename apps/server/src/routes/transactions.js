const express = require('express');
const router  = express.Router();
const db      = require('../db');
const audit   = require('../lib/audit');
const { r2 }  = require('../lib/money');
const { approve } = require('../lib/auth');
const { openShiftFor } = require('./shifts');
const { emit, emitStock } = require('../lib/events');
const Pricing = require('@jilmart/shared/pricing');
const { r3, consumeBatches } = require('../lib/stock');
const crypto = require('crypto');
const notify = require('../lib/notify');
const credit = require('../lib/credit');
const vouchers = require('./vouchers');

// Offline sales keep the time they really happened (within reason)
function offlineTime(v) {
  const t = Date.parse(v);
  if (!Number.isFinite(t) || t > Date.now() + 10 * 60000 || t < Date.now() - 14 * 86400000) return null;
  return new Date(t).toISOString().slice(0, 19).replace('T', ' ');
}

const METHODS = ['CASH', 'CARD', 'MOBILE', 'SPLIT', 'CREDIT'];   // CREDIT = whole bill on the customer's account

function settings() {
  const o = {};
  db.prepare('SELECT key,value FROM settings').all().forEach(r => o[r.key] = r.value);
  return o;
}

function localDateCode() {
  const d = new Date();
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}

function nextNumber(table, column, prefix) {
  const d = localDateCode();
  const last = db.prepare(`SELECT ${column} as n FROM ${table} WHERE ${column} LIKE ? ORDER BY id DESC LIMIT 1`)
    .get(`${prefix}-${d}-%`);
  const seq = last ? parseInt(last.n.split('-').pop()) + 1 : 1;
  return `${prefix}-${d}-${String(seq).padStart(4, '0')}`;
}

function fail(status, error, extra = {}) { return { status, error, ...extra }; }

function loadTxn(id) {
  const t = db.prepare(`SELECT t.*,c.name as cashier_name FROM transactions t
    LEFT JOIN cashiers c ON t.cashier_id=c.id WHERE t.id=?`).get(id);
  if (!t) return null;
  if (t.customer_id) t.customer = db.prepare('SELECT id,name,phone,points,credit_limit,credit_balance FROM customers WHERE id=?').get(t.customer_id);
  if (t.voucher_id) t.voucher = db.prepare('SELECT code, balance FROM gift_vouchers WHERE id=?').get(t.voucher_id);
  if (t.credit_amount > 0) t.credit_balance_after = db.prepare(
    "SELECT balance_after FROM credit_ledger WHERE transaction_id=? AND kind='SALE' ORDER BY id LIMIT 1").get(t.id)?.balance_after ?? null;
  t.items = db.prepare(`SELECT ti.*, COALESCE(ti.description,p.name) as name, p.barcode, p.unit, p.is_weighed
    FROM transaction_items ti LEFT JOIN products p ON ti.product_id=p.id
    WHERE ti.transaction_id=? ORDER BY ti.id`).all(id);
  t.refunds = db.prepare(`SELECT r.*, c.name as cashier_name FROM refunds r
    LEFT JOIN cashiers c ON c.id=r.cashier_id WHERE r.transaction_id=? ORDER BY r.id`).all(id);
  return t;
}

// ── New sale ─────────────────────────────────────────────────────────────────
// The browser only says WHAT is being bought; every price, discount, tax and
// change amount is worked out here from the database.
router.post('/', (req, res) => {
  const b = req.body || {};

  if (b.client_ref) {
    const dup = db.prepare('SELECT id FROM transactions WHERE client_ref=?').get(String(b.client_ref));
    if (dup) return res.json(loadTxn(dup.id)); // retry of a sale already saved
  }

  const cfg = settings();
  if (!Array.isArray(b.items) || b.items.length === 0) throw fail(400, 'No items in transaction');
  if (!METHODS.includes(b.payment_method)) throw fail(400, 'Invalid payment method');

  // A sale made while the till was offline is already done — the customer has
  // left with the goods. Record it as it happened, and flag anything unusual.
  const offline = b.offline === true;
  let cashierId = req.user.id, shift;
  if (offline) {
    const c = b.cashier_id && db.prepare('SELECT id FROM cashiers WHERE id=?').get(b.cashier_id);
    if (c) cashierId = c.id;
    shift = (b.shift_id && db.prepare('SELECT * FROM shifts WHERE id=? AND cashier_id=?').get(b.shift_id, cashierId))
         || openShiftFor(cashierId);
  } else {
    shift = openShiftFor(req.user.id);
    if (cfg.require_shift !== '0' && !shift) throw fail(409, 'Open your shift before selling', { needs_shift: true });
  }
  const flags = [];

  const misc = db.prepare("SELECT * FROM products WHERE barcode='MISC'").get();
  const pct  = v => { const n = Number(v) || 0; if (n < 0 || n > 100) throw fail(400, 'Discount must be 0–100%'); return n; };

  // Price every line from the database
  const lines = b.items.map(it => {
    let product, listPrice, description = null, pack = null;
    if (it.product_id == null) {
      listPrice = r2(it.custom_price);
      description = String(it.custom_name || 'Misc Item').slice(0, 60);
      if (!(listPrice > 0)) throw fail(400, `Enter a price for "${description}"`);
      product = misc;
    } else {
      product = offline
        ? db.prepare('SELECT * FROM products WHERE id=?').get(it.product_id)
        : db.prepare('SELECT * FROM products WHERE id=? AND is_active=1').get(it.product_id);
      if (!product) {
        if (!offline) throw fail(400, `Product #${it.product_id} not found`);
        product = misc; description = String(it.name || `Product #${it.product_id}`).slice(0, 60);
      }
      listPrice = r2(product.retail_price);
      if (it.pack_id != null && product !== misc) {
        pack = db.prepare('SELECT * FROM product_packs WHERE id=? AND product_id=?').get(it.pack_id, product.id);
        if (!pack) throw fail(400, 'That pack size no longer exists');
        listPrice = pack.price != null ? r2(pack.price) : r2(product.retail_price * pack.qty);
        description = `${product.name} (${pack.name})`.slice(0, 60);
      }
    }
    // Offline sales keep the price the customer actually paid
    let price = listPrice;
    if (offline && it.unit_price != null && product !== misc) {
      price = r2(it.unit_price);
      if (price !== listPrice) flags.push({ price_differs: description || product.name, charged: price, current: listPrice });
    }
    const weighed = !!product.is_weighed && !pack;
    const qty = weighed ? r3(it.quantity) : Number(it.quantity);
    if (!(qty > 0) || (!weighed && !Number.isInteger(qty)))
      throw fail(400, weighed ? `Enter the weight for ${product.name}` : 'Quantity must be a whole number above 0');
    return { product, qty, price, discPct: pct(it.discount_pct), description, pack,
             unitsPer: pack ? pack.qty : 1, weighed };
  });

  // Promotions, line discounts and the cart discount — same engine as the tills
  const globalPct = pct(b.discount_pct);
  const saleTime  = offline && offlineTime(b.created_at) ? new Date(Date.parse(b.created_at)) : new Date();
  const priced = Pricing.price({
    lines: lines.map(l => ({ product_id: l.product === misc ? null : l.product.id, category: l.product.category,
                             price: l.price, qty: l.qty, weighed: l.weighed, pack: !!l.pack, discount_pct: l.discPct,
                             tiers: l.product === misc ? null : l.product.price_tiers })),
    promos: db.prepare('SELECT * FROM promotions WHERE is_active=1').all(),
    globalPct, now: saleTime,
  });
  lines.forEach((l, i) => Object.assign(l, priced.lines[i]));
  const subtotal   = priced.subtotal;
  const globalDisc = priced.globalDisc;

  // Loyalty: points can pay for part of the bill; points are earned on what's paid
  let customer = null, pointsRedeemed = 0, pointsValue = 0;
  if (b.customer_id) {
    customer = db.prepare('SELECT * FROM customers WHERE id=? AND is_active=1').get(b.customer_id);
    if (!customer && !offline) throw fail(400, 'Customer not found');
  }
  const loyaltyOn = cfg.loyalty_enabled !== '0';
  const afterDisc = r2(subtotal - globalDisc);
  if (customer && loyaltyOn && Number(b.points_redeem) > 0) {
    const want  = Math.floor(Number(b.points_redeem));
    const value = Number(cfg.loyalty_point_value) || 1;
    const min   = Number(cfg.loyalty_min_redeem) || 0;
    const problem = want > customer.points ? `${customer.name} only has ${customer.points} points`
                  : want < min ? `At least ${min} points must be used at a time` : null;
    if (problem) {
      if (!offline) throw fail(400, problem);
      flags.push({ points_refused: want, reason: problem });
    } else {
      pointsRedeemed = Math.min(want, Math.floor(afterDisc / value));
      pointsValue    = r2(pointsRedeemed * value);
    }
  }
  const total = r2(afterDisc - pointsValue);
  const pointsEarned = customer && loyaltyOn
    ? Math.floor(total * (Number(cfg.loyalty_points_per_100) || 0) / 100) : 0;

  // Discounts above the cashier limit need a supervisor
  const maxPct = Math.max(globalPct, ...lines.map(l => l.discPct));
  let approvedBy = null;
  if (maxPct > (Number(cfg.max_cashier_discount) || 0)) {
    if (offline) flags.push({ discount_over_limit: maxPct });
    else {
      try { approvedBy = approve(req); }
      catch (e) { throw { ...e, approval_reason: `A ${maxPct}% discount is above the cashier limit of ${Number(cfg.max_cashier_discount) || 0}%.` }; }
    }
  }

  // Payment split
  let cash_given = 0, change_given = 0, card_amount = 0, mobile_amount = 0, credit_amount = 0, voucher_amount = 0;
  if (b.payment_method === 'CREDIT') {
    credit_amount = total;
  } else if (b.payment_method === 'CASH') {
    cash_given = b.cash_given == null ? total : r2(b.cash_given);
    if (cash_given < total) throw fail(400, 'Cash given is less than the total');
    change_given = r2(cash_given - total);
  } else if (b.payment_method === 'CARD') {
    card_amount = total;
  } else if (b.payment_method === 'MOBILE') {
    mobile_amount = total;
  } else {
    card_amount   = r2(b.card_amount);
    mobile_amount = r2(b.mobile_amount);
    credit_amount = r2(b.credit_amount);
    voucher_amount = r2(b.voucher_amount);
    cash_given    = r2(b.cash_given);
    if (card_amount < 0 || mobile_amount < 0 || cash_given < 0 || credit_amount < 0 || voucher_amount < 0) throw fail(400, 'Amounts cannot be negative');
    if (r2(card_amount + mobile_amount + credit_amount + voucher_amount) > total) throw fail(400, 'The payments add up to more than the total');
    const cashPart = r2(total - card_amount - mobile_amount - credit_amount - voucher_amount);
    if (cash_given < cashPart) throw fail(400, 'Split amounts are less than the total');
    change_given = r2(cash_given - cashPart);
  }

  // On account: only for customers with a credit limit; going over it needs a supervisor
  let creditApprovedBy = null;
  if (credit_amount > 0) {
    if (!customer) throw fail(400, offline ? 'On-account sale without a customer' : 'Choose the customer first to put the bill on their account');
    const after = r2(customer.credit_balance + credit_amount);
    if (offline) {
      if (customer.credit_limit <= 0 || after > customer.credit_limit) flags.push({ credit_over_limit: after, limit: customer.credit_limit });
    } else {
      if (customer.credit_limit <= 0)
        throw fail(400, `${customer.name} can't buy on credit yet. Set a credit limit for them in Customers.`);
      if (after > customer.credit_limit) {
        try { creditApprovedBy = approve(req); }
        catch (e) {
          throw { ...e, approval_reason: `${customer.name} would owe ${after.toFixed(2)}, over their credit limit of ${Number(customer.credit_limit).toFixed(2)}.` };
        }
      }
    }
  }

  // Gift voucher: check it can pay this much
  let voucher = null;
  if (voucher_amount > 0) {
    voucher = db.prepare('SELECT * FROM gift_vouchers WHERE code=?').get(String(b.voucher_code || '').trim());
    const st = vouchers.state(voucher);
    if (!st.usable) {
      if (!offline || !voucher) throw fail(400, st.reason);
      flags.push({ voucher_problem: st.reason, code: voucher.code });
    }
    if (!offline && voucher_amount > r2(voucher.balance)) throw fail(400, `The voucher only has ${r2(voucher.balance).toFixed(2)} left`);
  }

  const rate = Number(cfg.tax_rate) || 0;           // prices include VAT; exempt items carry none
  const { taxable, tax } = Pricing.vat(lines.map(l => ({ net: l.net, vat_exempt: l.product.vat_exempt })), total, rate);

  const id = db.transaction(() => {
    // Stock check inside the DB transaction so two tills can't oversell
    if (!offline && cfg.allow_negative_stock !== '1') {
      const need = new Map();
      for (const l of lines) if (l.product.track_stock) need.set(l.product.id, r3((need.get(l.product.id) || 0) + l.qty * l.unitsPer));
      const short = [];
      for (const [pid, q] of need) {
        const p = db.prepare('SELECT name,stock_quantity FROM products WHERE id=?').get(pid);
        if (p.stock_quantity < q) short.push(`${p.name} (have ${p.stock_quantity}, need ${q})`);
      }
      if (short.length) throw fail(409, 'Not enough stock: ' + short.join(', '));
    }

    const txn = db.prepare(`INSERT INTO transactions
      (receipt_number,subtotal,discount_applied,total_amount,tax_amount,payment_method,
       cash_given,change_given,card_amount,mobile_amount,cashier_id,shift_id,client_ref,notes,
       is_offline,offline_receipt,till,customer_id,points_earned,points_redeemed,points_value,promo_savings,
       receipt_token,payment_ref,card_last4,credit_amount,voucher_amount,voucher_id,tax_rate,taxable_amount,created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,COALESCE(?,CURRENT_TIMESTAMP))`
    ).run(nextNumber('transactions', 'receipt_number', 'RCP'), subtotal, globalDisc, total, tax,
          b.payment_method, cash_given, change_given, card_amount, mobile_amount,
          cashierId, shift?.id ?? null, b.client_ref ? String(b.client_ref) : null,
          String(b.notes || '').slice(0, 200),
          offline ? 1 : 0, offline && b.offline_receipt ? String(b.offline_receipt).slice(0, 40) : null,
          b.till ? String(b.till).slice(0, 20) : null,
          customer?.id ?? null, pointsEarned, pointsRedeemed, pointsValue, priced.promoSavings,
          crypto.randomBytes(12).toString('hex'),
          b.payment_ref ? String(b.payment_ref).trim().slice(0, 40) || null : null,
          /^\d{4}$/.test(String(b.card_last4 || '')) ? String(b.card_last4) : null,
          credit_amount, voucher_amount, voucher?.id ?? null, rate, taxable,
          offline ? offlineTime(b.created_at) : null);

    const insItem = db.prepare(`INSERT INTO transaction_items
      (transaction_id,product_id,quantity,price_at_sale,discount_amount,description,pack_id,units_per,promo_discount,promo_name,list_price,vat_exempt)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
    const decStock = db.prepare('UPDATE products SET stock_quantity=ROUND(stock_quantity-?,3) WHERE id=?');
    for (const l of lines) {
      insItem.run(txn.lastInsertRowid, l.product.id, l.qty, l.unit_price, l.discount, l.description,
                  l.pack?.id ?? null, l.unitsPer, l.promo_discount, l.promo_name, l.tier_min ? l.price : null,
                  l.product.vat_exempt ? 1 : 0);
      if (l.product.track_stock) {
        decStock.run(r3(l.qty * l.unitsPer), l.product.id);
        consumeBatches(l.product.id, l.qty * l.unitsPer);
      }
    }
    if (customer) {
      // Guard against another till spending the same points at the same moment
      const upd = db.prepare(`UPDATE customers SET points=points-?+?, total_spent=ROUND(total_spent+?,2),
        visits=visits+1, last_visit=CURRENT_TIMESTAMP WHERE id=? AND points>=?`)
        .run(pointsRedeemed, pointsEarned, total, customer.id, pointsRedeemed);
      if (!upd.changes) throw fail(409, `${customer.name}'s points changed — please try again`);
    }
    if (voucher) {
      // Another till may be spending the same voucher right now
      const left = db.prepare('SELECT balance FROM gift_vouchers WHERE id=?').get(voucher.id).balance;
      if (!offline && r2(left) < voucher_amount) throw fail(409, 'The voucher was just used on another till — check it again');
      vouchers.ledger(voucher, { kind: 'REDEEM', amount: -voucher_amount, transaction_id: txn.lastInsertRowid,
        cashier_id: cashierId, shift_id: shift?.id ?? null });
    }
    if (credit_amount > 0) {
      // Another till may have just added to the same account: check again inside the transaction
      const now = db.prepare('SELECT credit_balance, credit_limit FROM customers WHERE id=?').get(customer.id);
      if (!offline && !creditApprovedBy && r2(now.credit_balance + credit_amount) > now.credit_limit)
        throw fail(409, `${customer.name}'s account just changed — please try again`);
      credit.post(customer.id, { kind: 'SALE', amount: credit_amount, transaction_id: txn.lastInsertRowid,
        cashier_id: cashierId, shift_id: shift?.id ?? null });
    }
    return txn.lastInsertRowid;
  })();

  if (approvedBy && approvedBy !== req.user.id)
    audit(req, 'DISCOUNT_APPROVED', 'transaction', id, { approved_by: approvedBy, max_pct: maxPct });
  if (creditApprovedBy) audit(req, 'CREDIT_OVER_LIMIT', 'transaction', id,
    { customer: customer.name, amount: credit_amount, limit: customer.credit_limit, approved_by: creditApprovedBy });
  if (offline) audit(req, 'OFFLINE_SALE_SYNCED', 'transaction', id,
    { offline_receipt: b.offline_receipt, till: b.till, total, ...(flags.length ? { flags } : {}) });
  emitStock(lines.map(l => l.product.track_stock && l.product.id));
  emit('sale', { total, till: b.till || null });
  if (!offline) notify.autoReceipt(id);
  res.status(201).json(loadTxn(id));
});

// ── Lists & lookups ──────────────────────────────────────────────────────────
router.get('/', (req, res) => {
  const { date, cashier_id, limit = 50, offset = 0 } = req.query;
  let sql = `SELECT t.*,c.name as cashier_name FROM transactions t
             LEFT JOIN cashiers c ON t.cashier_id=c.id WHERE 1=1`;
  const p = [];
  if (date)       { sql += " AND DATE(t.created_at,'localtime')=?"; p.push(date); }
  if (cashier_id) { sql += ' AND t.cashier_id=?'; p.push(cashier_id); }
  sql += ' ORDER BY t.id DESC LIMIT ? OFFSET ?';
  p.push(Math.min(+limit || 50, 500), +offset || 0);
  res.json(db.prepare(sql).all(...p));
});

router.get('/receipt/:number', (req, res) => {
  const no = req.params.number.trim().toUpperCase();
  const t = db.prepare('SELECT id FROM transactions WHERE receipt_number=? OR offline_receipt=?').get(no, no);
  if (!t) return res.status(404).json({ error: 'Receipt not found' });
  res.json(loadTxn(t.id));
});

router.get('/:id', (req, res) => {
  const t = loadTxn(req.params.id);
  if (!t) return res.status(404).json({ error: 'Not found' });
  res.json(t);
});

// ── Void: cancel a whole sale from a shift that is still open ────────────────
router.post('/:id/void', (req, res) => {
  const t = db.prepare('SELECT * FROM transactions WHERE id=?').get(req.params.id);
  if (!t) throw fail(404, 'Sale not found');
  if (t.status !== 'COMPLETED') throw fail(409, `This sale is already ${t.status.toLowerCase().replace('_', ' ')}`);
  if (t.shift_id) {
    const s = db.prepare('SELECT status FROM shifts WHERE id=?').get(t.shift_id);
    if (s && s.status !== 'OPEN') throw fail(409, 'That shift is closed — use Return instead of Void');
  }
  const reason = String(req.body.reason || '').trim();
  if (!reason) throw fail(400, 'Enter a reason');
  const approvedBy = approve(req);

  db.transaction(() => {
    const items = db.prepare(`SELECT ti.product_id, ti.quantity, ti.units_per, p.track_stock FROM transaction_items ti
      JOIN products p ON p.id=ti.product_id WHERE ti.transaction_id=?`).all(t.id);
    const inc = db.prepare('UPDATE products SET stock_quantity=ROUND(stock_quantity+?,3) WHERE id=?');
    for (const i of items) if (i.track_stock) inc.run(r3(i.quantity * (i.units_per || 1)), i.product_id);
    if (t.customer_id) {
      db.prepare(`UPDATE customers SET points=MAX(0,points+?-?), total_spent=MAX(0,ROUND(total_spent-?,2)),
                  visits=MAX(0,visits-1) WHERE id=?`).run(t.points_redeemed, t.points_earned, t.total_amount, t.customer_id);
      if (t.credit_amount > 0) credit.post(t.customer_id, { kind: 'VOID', amount: -t.credit_amount, transaction_id: t.id,
        note: reason.slice(0, 200), cashier_id: req.user.id, shift_id: t.shift_id });
    }
    if (t.voucher_id && t.voucher_amount > 0) {
      const v = db.prepare('SELECT * FROM gift_vouchers WHERE id=?').get(t.voucher_id);
      if (v) vouchers.ledger(v, { kind: 'VOID', amount: t.voucher_amount, transaction_id: t.id, cashier_id: req.user.id,
        shift_id: t.shift_id, note: reason.slice(0, 200) });
    }
    db.prepare(`UPDATE transactions SET status='VOIDED', void_reason=?, voided_by=?, voided_at=CURRENT_TIMESTAMP
                WHERE id=?`).run(reason, approvedBy, t.id);
  })();
  audit(req, 'SALE_VOIDED', 'transaction', t.id, { receipt: t.receipt_number, total: t.total_amount, reason, approved_by: approvedBy });
  emitStock(db.prepare('SELECT product_id FROM transaction_items WHERE transaction_id=?').all(t.id).map(i => i.product_id));
  emit('sale', { voided: t.id });
  res.json(loadTxn(t.id));
});

// ── Return / refund some or all items ────────────────────────────────────────
router.post('/:id/refund', (req, res) => {
  const t = db.prepare('SELECT * FROM transactions WHERE id=?').get(req.params.id);
  if (!t) throw fail(404, 'Sale not found');
  if (!['COMPLETED', 'PARTIAL_REFUND'].includes(t.status)) throw fail(409, `Cannot return items from a ${t.status.toLowerCase()} sale`);

  const reason = String(req.body.reason || '').trim();
  if (!reason) throw fail(400, 'Enter a reason');
  const method = ['CASH', 'CARD', 'MOBILE', 'CREDIT'].includes(req.body.method) ? req.body.method : 'CASH';
  if (method === 'CREDIT' && !t.customer_id) throw fail(400, 'This sale has no customer, so it can\'t go back on an account');
  const wanted = (req.body.items || []).filter(i => Number(i.quantity) > 0);
  if (!wanted.length) throw fail(400, 'Choose at least one item to return');

  const cfg   = settings();
  const shift = openShiftFor(req.user.id);
  if (method === 'CASH' && cfg.require_shift !== '0' && !shift)
    throw fail(409, 'Open your shift before giving a cash refund', { needs_shift: true });

  const approvedBy = approve(req);
  const ratio = t.subtotal > 0 ? t.total_amount / t.subtotal : 1; // spreads the global discount

  const refundId = db.transaction(() => {
    const lines = wanted.map(w => {
      const ti = db.prepare(`SELECT ti.*, p.track_stock, p.is_weighed FROM transaction_items ti JOIN products p ON p.id=ti.product_id
                             WHERE ti.id=? AND ti.transaction_id=?`).get(w.transaction_item_id, t.id);
      if (!ti) throw fail(400, 'Item is not on this receipt');
      const weighed = ti.is_weighed && !ti.pack_id;
      const qty = weighed ? r3(w.quantity) : Number(w.quantity);
      const left = r3(ti.quantity - ti.refunded_qty);
      if (!(qty > 0) || (!weighed && !Number.isInteger(qty)) || qty > left)
        throw fail(400, `Only ${left} can be returned for that item`);
      const lineNet = r2((ti.price_at_sale * ti.quantity - ti.discount_amount) * ratio);
      const already = db.prepare('SELECT COALESCE(SUM(amount),0) as a FROM refund_items WHERE transaction_item_id=?').get(ti.id).a;
      // Returning the last units gets whatever is left, so cents always add up
      const amount = qty === left ? r2(lineNet - already) : r2(lineNet / ti.quantity * qty);
      return { ti, qty, amount, restock: w.restock !== false && ti.track_stock };
    });
    const amount = r2(lines.reduce((s, l) => s + l.amount, 0));

    const r = db.prepare(`INSERT INTO refunds (refund_number,transaction_id,amount,method,reason,cashier_id,approved_by,shift_id)
                          VALUES (?,?,?,?,?,?,?,?)`)
      .run(nextNumber('refunds', 'refund_number', 'RFD'), t.id, amount, method, reason.slice(0, 200),
           req.user.id, approvedBy, shift?.id ?? null);
    for (const l of lines) {
      db.prepare(`INSERT INTO refund_items (refund_id,transaction_item_id,product_id,quantity,amount,restock)
                  VALUES (?,?,?,?,?,?)`).run(r.lastInsertRowid, l.ti.id, l.ti.product_id, l.qty, l.amount, l.restock ? 1 : 0);
      db.prepare('UPDATE transaction_items SET refunded_qty=ROUND(refunded_qty+?,3) WHERE id=?').run(l.qty, l.ti.id);
      if (l.restock) db.prepare('UPDATE products SET stock_quantity=ROUND(stock_quantity+?,3) WHERE id=?')
        .run(r3(l.qty * (l.ti.units_per || 1)), l.ti.product_id);
    }
    // Back on the account: takes it off what the customer owes
    if (method === 'CREDIT') credit.post(t.customer_id, { kind: 'REFUND', amount: -amount, transaction_id: t.id,
      refund_id: r.lastInsertRowid, note: reason.slice(0, 200), cashier_id: req.user.id, shift_id: shift?.id ?? null });
    // Take back the points this part of the sale earned
    if (t.customer_id && t.points_earned > 0 && t.total_amount > 0) {
      const back = Math.floor(t.points_earned * amount / t.total_amount);
      if (back > 0) db.prepare('UPDATE customers SET points=MAX(0,points-?) WHERE id=?').run(back, t.customer_id);
    }
    const left = r3(db.prepare('SELECT SUM(quantity-refunded_qty) as q FROM transaction_items WHERE transaction_id=?').get(t.id).q);
    db.prepare('UPDATE transactions SET refunded_amount=refunded_amount+?, status=? WHERE id=?')
      .run(amount, left > 0 ? 'PARTIAL_REFUND' : 'REFUNDED', t.id);
    return r.lastInsertRowid;
  })();

  const refund = db.prepare(`SELECT r.*, c.name as cashier_name, t.receipt_number FROM refunds r
    JOIN cashiers c ON c.id=r.cashier_id JOIN transactions t ON t.id=r.transaction_id WHERE r.id=?`).get(refundId);
  refund.items = db.prepare(`SELECT ri.*, COALESCE(ti.description,p.name) as name FROM refund_items ri
    JOIN transaction_items ti ON ti.id=ri.transaction_item_id JOIN products p ON p.id=ri.product_id
    WHERE ri.refund_id=?`).all(refundId);
  audit(req, 'REFUND', 'transaction', t.id, { refund: refund.refund_number, amount: refund.amount, method, reason, approved_by: approvedBy });
  emitStock(refund.items.filter(i => i.restock).map(i => i.product_id));
  emit('sale', { refund: refund.amount });
  res.status(201).json(refund);
});

module.exports = router;

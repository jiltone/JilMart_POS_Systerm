// Customer credit accounts ("the book"). Every change to what a customer owes
// goes through post(), which updates the balance and writes a ledger line in
// the same step, so the statement always adds up to the balance.
const db = require('../db');
const { r2 } = require('./money');

const KINDS = ['SALE', 'PAYMENT', 'REFUND', 'VOID', 'ADJUST'];

// Call inside a db.transaction(). amount: + adds to what they owe, − takes off.
function post(customerId, { kind, amount, method = null, reference = null, note = null,
                            transaction_id = null, refund_id = null, cashier_id = null, shift_id = null }) {
  if (!KINDS.includes(kind)) throw new Error('Bad ledger kind ' + kind);
  const a = r2(amount);
  if (!a) return null;
  db.prepare('UPDATE customers SET credit_balance=ROUND(credit_balance+?,2) WHERE id=?').run(a, customerId);
  const balance = db.prepare('SELECT credit_balance FROM customers WHERE id=?').get(customerId).credit_balance;
  const r = db.prepare(`INSERT INTO credit_ledger (customer_id,kind,amount,balance_after,method,reference,note,
                          transaction_id,refund_id,cashier_id,shift_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(customerId, kind, a, balance, method, reference, note, transaction_id, refund_id, cashier_id, shift_id);
  return { id: r.lastInsertRowid, balance_after: balance };
}

// The oldest purchase not yet paid off (payments pay the oldest first)
function owingSince(customerId) {
  const rows = db.prepare('SELECT amount, created_at FROM credit_ledger WHERE customer_id=? ORDER BY id').all(customerId);
  let paid = rows.filter(r => r.amount < 0).reduce((s, r) => s - r.amount, 0);
  for (const r of rows) {
    if (r.amount <= 0) continue;
    if (paid >= r.amount - 0.005) { paid -= r.amount; continue; }
    return r.created_at;
  }
  return null;
}

const DAY = 86400000;
const ts = v => Date.parse(String(v).replace(' ', 'T') + (/[zZ+]/.test(String(v)) ? '' : 'Z'));

// What the till and the back office show about one customer's account
function account(c) {
  const balance = r2(c.credit_balance);
  const since = balance > 0.005 ? owingSince(c.id) : null;
  const days = since ? Math.floor((Date.now() - ts(since)) / DAY) : 0;
  return {
    limit: r2(c.credit_limit), balance, days: c.credit_days,
    available: r2(Math.max(0, c.credit_limit - balance)),
    owing_since: since, owing_days: days,
    overdue: !!since && days > (c.credit_days || 30),
  };
}

function overview() {
  const owing = db.prepare('SELECT * FROM customers WHERE credit_balance>0.005').all();
  const accounts = owing.map(c => ({ c, a: account(c) }));
  return {
    total_owed: r2(owing.reduce((s, c) => s + c.credit_balance, 0)),
    customers_owing: owing.length,
    overdue_count: accounts.filter(x => x.a.overdue).length,
    overdue_total: r2(accounts.filter(x => x.a.overdue).reduce((s, x) => s + x.a.balance, 0)),
    credit_customers: db.prepare('SELECT COUNT(*) as n FROM customers WHERE credit_limit>0 AND is_active=1').get().n,
  };
}

module.exports = { post, owingSince, account, overview };

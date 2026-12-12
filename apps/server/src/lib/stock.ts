// Batch / expiry bookkeeping. products.stock_quantity stays the master count;
// batches record what's left of each delivery and when it expires.
import db from '../db';

export const r3 = (n: unknown) => Math.round(((Number(n) || 0) + Number.EPSILON) * 1000) / 1000;

// Sold goods come out of the batch that expires first (FEFO)
export function consumeBatches(productId: number, qty: number) {
  let left = r3(qty);
  if (left <= 0) return;
  const rows = db.prepare(`SELECT id, qty_remaining FROM product_batches
    WHERE product_id=? AND qty_remaining>0 ORDER BY expiry_date IS NULL, expiry_date, id`)
    .all(productId) as { id: number; qty_remaining: number }[];
  const upd = db.prepare('UPDATE product_batches SET qty_remaining=? WHERE id=?');
  for (const b of rows) {
    if (left <= 0) break;
    const take = Math.min(left, b.qty_remaining);
    upd.run(r3(b.qty_remaining - take), b.id);
    left = r3(left - take);
  }
}

export interface NewBatch {
  product_id: number;
  qty: number;
  batch_no?: string | null;
  expiry_date?: string | null;
  unit_cost?: number | null;
  po_id?: number | null;
}

export function addBatch({ product_id, qty, batch_no = '', expiry_date = null, unit_cost = null, po_id = null }: NewBatch) {
  if (!(qty > 0)) return null;
  const exp = expiry_date && /^\d{4}-\d{2}-\d{2}$/.test(expiry_date) ? expiry_date : null;
  return db.prepare(`INSERT INTO product_batches (product_id,batch_no,expiry_date,qty_received,qty_remaining,unit_cost,po_id)
                     VALUES (?,?,?,?,?,?,?)`)
    .run(product_id, String(batch_no || '').slice(0, 40), exp, r3(qty), r3(qty), unit_cost, po_id).lastInsertRowid;
}

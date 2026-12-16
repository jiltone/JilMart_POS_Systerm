/* ── JilMart POS — Pricing engine ──────────────────────────────────────────────
   One piece of code used by BOTH the server (to charge) and the tills (to show
   the cart and to sell offline), so the two can never disagree.

   price({ lines, promos, globalPct, now }) →
     lines[i]: { unit_price, tier_min, gross, promo_discount, promo_name, manual_discount, discount, net }
     subtotal, globalDisc, promoSavings, total

   A line is { product_id, category, price, qty, weighed, pack, discount_pct, tiers }.
   Order: wholesale (quantity) price first, then promotion, then the
   cashier's line discount on what is left, then the whole-cart discount.
   ─────────────────────────────────────────────────────────────────────────── */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Pricing = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const r2 = n => Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;
  const r3 = n => Math.round(((Number(n) || 0) + Number.EPSILON) * 1000) / 1000;
  const pad = n => String(n).padStart(2, '0');
  const localDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const localTime = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

  // ── Wholesale prices: buy at least min_qty, pay `price` per unit ──────────
  // tiers: [{ min_qty, price }] as an array or the JSON text kept on a product
  // VAT inside a VAT-inclusive total, counting only the lines that carry VAT.
  // lines: [{ net, vat_exempt }]; the bill discount and points are shared out
  // over the lines in proportion to their value.
  function vat(lines, total, rate) {
    const all = lines.reduce((s, l) => s + (Number(l.net) || 0), 0);
    const taxed = lines.reduce((s, l) => s + (l.vat_exempt ? 0 : Number(l.net) || 0), 0);
    const taxable = all > 0 ? r2(total * taxed / all) : 0;
    const tax = rate > 0 ? r2(taxable * rate / (100 + rate)) : 0;
    return { taxable, tax };
  }

  function parseTiers(t) {
    let a = t;
    if (typeof t === 'string') { try { a = JSON.parse(t || '[]'); } catch { return []; } }
    if (!Array.isArray(a)) return [];
    return a.map(x => ({ min_qty: Number(x && x.min_qty), price: r2(x && x.price) }))
      .filter(x => x.min_qty > 0 && x.price > 0)
      .sort((x, y) => x.min_qty - y.min_qty);
  }

  // The best wholesale price for this quantity (never more than the normal price)
  function tierPrice(price, qty, tiers) {
    let best = null;
    for (const t of parseTiers(tiers)) {
      if (Number(qty) + 1e-9 >= t.min_qty && t.price < price && (!best || t.price < best.price)) best = t;
    }
    return best ? { price: best.price, min_qty: best.min_qty } : { price: r2(price), min_qty: null };
  }

  // ── Is a promotion running right now? ──────────────────────────────────────
  function isActive(p, now) {
    if (!p || !Number(p.is_active)) return false;
    const day = localDate(now);
    if (p.starts_on && day < p.starts_on) return false;
    if (p.ends_on && day > p.ends_on) return false;
    if (p.days && !String(p.days).includes(String(now.getDay()))) return false;
    if (p.time_from && p.time_to) {
      const t = localTime(now);
      const inside = p.time_from <= p.time_to
        ? t >= p.time_from && t < p.time_to
        : t >= p.time_from || t < p.time_to;        // runs past midnight
      if (!inside) return false;
    }
    return true;
  }

  function productIds(p) {
    if (Array.isArray(p.product_ids)) return p.product_ids.map(Number);
    try { return (JSON.parse(p.product_ids || '[]') || []).map(Number); } catch { return []; }
  }

  function matches(p, line) {
    if (line.product_id == null || line.pack) return false;   // packs are already priced
    if (p.scope === 'all') return true;
    if (p.scope === 'category') return !!p.category && line.category === p.category;
    return productIds(p).includes(Number(line.product_id));
  }

  function addPromo(o, amount, name) {
    o.promo_discount = r2(o.promo_discount + amount);
    if (!o.promo_name) o.promo_name = name;
    else if (!o.promo_name.split(', ').includes(name)) o.promo_name += ', ' + name;
  }

  // Each unit can be used by one promotion only; higher priority goes first.
  function applyPromotions(lines, promos, now) {
    const out  = lines.map(() => ({ promo_discount: 0, promo_name: null }));
    const free = lines.map(l => Number(l.qty) || 0);
    const running = (promos || []).filter(p => isActive(p, now))
      .sort((a, b) => (b.priority || 0) - (a.priority || 0) || a.id - b.id);

    for (const p of running) {
      const idx = lines.map((l, i) => i).filter(i => free[i] > 0 && matches(p, lines[i]));
      if (!idx.length) continue;

      if (p.type === 'percent' || p.type === 'special_price') {
        for (const i of idx) {
          const l = lines[i], q = free[i];
          const d = p.type === 'percent'
            ? r2(r2(l.price * q) * (Number(p.percent) || 0) / 100)
            : r2(Math.max(0, l.price - (Number(p.price) || 0)) * q);
          if (d > 0) { addPromo(out[i], Math.min(d, r2(l.price * q)), p.name); free[i] = 0; }
        }
        continue;
      }

      // Unit deals: Buy N get M free, or N for a fixed price. Whole units only.
      const size = p.type === 'multibuy'
        ? (Number(p.buy_qty) || 0) + (Number(p.get_qty) || 0)
        : Number(p.bundle_qty) || 0;
      if (size < 2) continue;
      const units = [];
      for (const i of idx) {
        if (lines[i].weighed) continue;
        for (let k = 0; k < Math.floor(free[i]); k++) units.push({ i, price: Number(lines[i].price) || 0 });
      }
      units.sort((a, b) => b.price - a.price);           // the cheapest ones go free
      const groups = Math.floor(units.length / size);
      for (let g = 0; g < groups; g++) {
        const grp = units.slice(g * size, (g + 1) * size);
        let disc;
        if (p.type === 'multibuy') {
          const getN = Number(p.get_qty) || 0;
          disc = grp.map((u, k) => (k >= size - getN ? u.price : 0));
        } else {
          const sum = grp.reduce((s, u) => s + u.price, 0);
          const off = r2(sum - (Number(p.price) || 0));
          if (off <= 0) continue;
          let left = off;
          disc = grp.map((u, k) => {
            if (k === grp.length - 1) return r2(left);
            const d = r2(off * u.price / sum);
            left = r2(left - d);
            return d;
          });
        }
        grp.forEach((u, k) => {
          free[u.i] -= 1;
          if (disc[k] > 0) addPromo(out[u.i], disc[k], p.name);
        });
      }
    }
    return out;
  }

  function price({ lines, promos = [], globalPct = 0, now = new Date() }) {
    const tiered = lines.map(l => (l.pack || !l.tiers ? { price: r2(l.price), min_qty: null } : tierPrice(Number(l.price) || 0, l.qty, l.tiers)));
    const atPrice = lines.map((l, i) => Object.assign({}, l, { price: tiered[i].price }));
    const promo = applyPromotions(atPrice, promos, now);
    const priced = atPrice.map((l, i) => {
      const gross  = r2((Number(l.price) || 0) * (Number(l.qty) || 0));
      const pd     = Math.min(promo[i].promo_discount, gross);
      const manual = r2((gross - pd) * (Number(l.discount_pct) || 0) / 100);
      const discount = r2(pd + manual);
      return { unit_price: tiered[i].price, tier_min: tiered[i].min_qty, gross, promo_discount: pd, promo_name: promo[i].promo_name,
               manual_discount: manual, discount, net: r2(gross - discount) };
    });
    const subtotal     = r2(priced.reduce((s, l) => s + l.net, 0));
    const globalDisc   = r2(subtotal * (Number(globalPct) || 0) / 100);
    const promoSavings = r2(priced.reduce((s, l) => s + l.promo_discount, 0));
    return { lines: priced, subtotal, globalDisc, promoSavings, total: r2(subtotal - globalDisc) };
  }

  // ── Weighing-scale labels ──────────────────────────────────────────────────
  // EAN-13 "<prefix><PLU><value><check>", e.g. 20 01234 01250 7
  // value = grams (weight labels) or the price (price labels; whole rupees
  // unless scale_price_decimals says otherwise).
  function parseScale(code, cfg = {}) {
    const s = String(code || '').trim();
    const prefix = String(cfg.scale_prefix ?? '20');
    const pluLen = Number(cfg.scale_plu_digits) || 5;
    if (!/^\d{13}$/.test(s) || !prefix || !s.startsWith(prefix)) return null;
    const valueLen = 13 - prefix.length - pluLen - 1;
    if (valueLen < 3) return null;
    const plu   = s.substr(prefix.length, pluLen);
    const value = Number(s.substr(prefix.length + pluLen, valueLen));
    if (!(value > 0)) return null;
    return cfg.scale_value === 'price'
      ? { plu, kind: 'price', amount: value / Math.pow(10, Number(cfg.scale_price_decimals) || 0) }
      : { plu, kind: 'weight', kg: r3(value / 1000) };
  }

  // Quantity to sell for a scanned scale label
  function scaleQty(parsed, unitPrice) {
    if (!parsed) return 0;
    if (parsed.kind === 'weight') return parsed.kg;
    return unitPrice > 0 ? r3(parsed.amount / unitPrice) : 0;
  }

  const samePlu = (a, b) => String(a || '').replace(/^0+/, '') === String(b || '').replace(/^0+/, '') && String(a || '') !== '';

  return { r2, r3, isActive, applyPromotions, price, vat, parseTiers, tierPrice, parseScale, scaleQty, samePlu };
});

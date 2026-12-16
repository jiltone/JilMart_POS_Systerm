// Cart totals with the shared pricing engine — the same maths the server
// uses to charge, so the screen and the receipt always agree.
import type { Customer, Settings } from '../api/types';
import { Pricing, type PricedLine, type Promotion } from './shared';

// Kept in the same shape as the older checkout so parked carts move between them
export interface CartLine {
  product_id: number | null;   // null = custom-priced "Misc" item
  barcode: string;
  name: string;
  unit: string;
  category: string | null;
  unit_price: number;
  quantity: number;
  weighed: boolean;
  pack_id: number | null;
  units_per: number;
  item_discount: number;       // %
  stock?: number;              // units in stock when added (for warnings)
  tiers?: string | null;       // wholesale prices of the product
  vat_exempt?: boolean;        // no VAT on this item
}

export interface CartTotals {
  lines: PricedLine[];
  subtotal: number;
  discountAmt: number;
  promoSavings: number;
  points: number;
  pointsValue: number;
  total: number;
  units: number;
}

export function pointsToUse(totalBefore: number, customer: Customer | null, usePoints: boolean, st: Settings, online: boolean) {
  if (!customer || !usePoints || st.loyalty_enabled === '0' || !online) return { points: 0, value: 0 };
  const value = Number(st.loyalty_point_value) || 1;
  const points = Math.min(customer.points, Math.floor(totalBefore / value));
  if (points <= 0 || points < (Number(st.loyalty_min_redeem) || 0)) return { points: 0, value: 0 };
  return { points, value: Pricing.r2(points * value) };
}

export function cartTotals(opts: {
  cart: CartLine[]; discountPct: number; promos: Promotion[];
  customer: Customer | null; usePoints: boolean; settings: Settings; online: boolean; now?: Date;
}): CartTotals {
  const p = Pricing.price({
    lines: opts.cart.map(i => ({
      product_id: i.product_id, category: i.category, price: i.unit_price, qty: i.quantity,
      weighed: i.weighed, pack: !!i.pack_id, discount_pct: i.item_discount, tiers: i.tiers ?? null,
    })),
    promos: opts.promos, globalPct: opts.discountPct, now: opts.now,
  });
  const pts = pointsToUse(p.total, opts.customer, opts.usePoints, opts.settings, opts.online);
  return {
    lines: p.lines, subtotal: p.subtotal, discountAmt: p.globalDisc, promoSavings: p.promoSavings,
    points: pts.points, pointsValue: pts.value, total: Pricing.r2(p.total - pts.value),
    units: opts.cart.reduce((s, i) => s + (i.weighed ? 1 : i.quantity * (i.units_per || 1)), 0),
  };
}

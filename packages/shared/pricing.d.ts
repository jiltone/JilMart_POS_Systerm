// Types for pricing.js — the one pricing engine shared by server and tills.

export interface Promotion {
  id: number;
  name: string;
  type: 'percent' | 'special_price' | 'multibuy' | 'bundle';
  scope: 'products' | 'category' | 'all';
  product_ids?: string | number[] | null;
  category?: string | null;
  percent?: number | null;
  price?: number | null;
  buy_qty?: number | null;
  get_qty?: number | null;
  bundle_qty?: number | null;
  starts_on?: string | null;
  ends_on?: string | null;
  days?: string | null;
  time_from?: string | null;
  time_to?: string | null;
  priority?: number | null;
  is_active: number | boolean;
}

export interface PriceLineInput {
  product_id: number | null;
  category?: string | null;
  price: number;
  qty: number;
  weighed?: boolean;
  pack?: boolean;
  discount_pct?: number;
}

export interface PricedLine {
  gross: number;
  promo_discount: number;
  promo_name: string | null;
  manual_discount: number;
  discount: number;
  net: number;
}

export interface PriceResult {
  lines: PricedLine[];
  subtotal: number;
  globalDisc: number;
  promoSavings: number;
  total: number;
}

export interface ScaleSettings {
  scale_prefix?: string;
  scale_plu_digits?: string | number;
  scale_value?: 'weight' | 'price' | string;
  scale_price_decimals?: string | number;
}

export type ScaleLabel =
  | { plu: string; kind: 'weight'; kg: number }
  | { plu: string; kind: 'price'; amount: number };

export function r2(n: unknown): number;
export function r3(n: unknown): number;
export function isActive(promo: Promotion, now: Date): boolean;
export function applyPromotions(lines: PriceLineInput[], promos: Promotion[], now: Date):
  { promo_discount: number; promo_name: string | null }[];
export function price(input: { lines: PriceLineInput[]; promos?: Promotion[]; globalPct?: number; now?: Date }): PriceResult;
export function parseScale(code: string, cfg?: ScaleSettings): ScaleLabel | null;
export function scaleQty(parsed: ScaleLabel | null, unitPrice: number): number;
export function samePlu(a: unknown, b: unknown): boolean;

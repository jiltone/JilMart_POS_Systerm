// Unit tests for the shared pricing engine and LankaQR (no server needed).
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import type * as PricingT from '@jilmart/shared/pricing';
import type * as LankaQrT from '@jilmart/shared/lankaqr';

const require = createRequire(import.meta.url);
const Pricing: typeof PricingT = require('@jilmart/shared/pricing');
const LankaQR: typeof LankaQrT = require('@jilmart/shared/lankaqr');

const now = new Date(2026, 10, 4, 18, 30); // Wednesday 18:30
const promos: PricingT.Promotion[] = [
  { id: 1, name: 'Buy 2 Get 1', type: 'multibuy', scope: 'products', product_ids: '[1]', buy_qty: 2, get_qty: 1, is_active: 1 },
  { id: 2, name: '3 for 500', type: 'bundle', scope: 'products', product_ids: [2], bundle_qty: 3, price: 500, is_active: 1 },
  { id: 3, name: 'Happy hour', type: 'percent', scope: 'category', category: 'Bakery', percent: 10, time_from: '18:00', time_to: '20:00', is_active: 1 },
  { id: 4, name: 'Weekend', type: 'percent', scope: 'all', percent: 50, days: '06', is_active: 1 },
  { id: 5, name: 'Expired', type: 'percent', scope: 'all', percent: 50, ends_on: '2026-11-01', is_active: 1 },
  { id: 6, name: 'Milk 300', type: 'special_price', scope: 'products', product_ids: [4], price: 300, is_active: 1 },
];

describe('pricing engine', () => {
  it('Buy 2 get 1: 7 units → 2 free', () => {
    const r = Pricing.price({ lines: [{ product_id: 1, price: 110, qty: 7 }], promos, now });
    expect(r.lines[0].promo_discount).toBe(220);
    expect(r.total).toBe(550);
  });

  it('3 for 500 works across lines', () => {
    const r = Pricing.price({ lines: [{ product_id: 2, price: 180, qty: 2 }, { product_id: 2, price: 180, qty: 1 }], promos, now });
    expect(r.promoSavings).toBe(40);
    expect(r.total).toBe(500);
  });

  it('happy hour only inside its time window', () => {
    const line = [{ product_id: 3, category: 'Bakery', price: 95, qty: 2 }];
    expect(Pricing.price({ lines: line, promos, now }).lines[0].promo_discount).toBe(19);
    expect(Pricing.price({ lines: line, promos, now: new Date(2026, 10, 4, 21, 0) }).lines[0].promo_discount).toBe(0);
  });

  it('promo, then line discount, then cart discount', () => {
    const r = Pricing.price({ lines: [{ product_id: 4, price: 340, qty: 2, discount_pct: 10 }], promos, globalPct: 5, now });
    expect(r.lines[0].promo_discount).toBe(80);
    expect(r.lines[0].manual_discount).toBe(60);
    expect(r.subtotal).toBe(540);
    expect(r.globalDisc).toBe(27);
    expect(r.total).toBe(513);
  });

  it('packs are not discounted; weighed items price by kg', () => {
    expect(Pricing.price({ lines: [{ product_id: 1, price: 110, qty: 3, pack: true }], promos, now }).promoSavings).toBe(0);
    const w = Pricing.price({ lines: [{ product_id: 7, price: 160, qty: 1.25, weighed: true }],
      promos: [{ id: 9, name: 'Veg', type: 'percent', scope: 'all', percent: 10, is_active: 1 }], now });
    expect(w.lines[0].gross).toBe(200);
    expect(w.total).toBe(180);
  });

  it('reads scale labels', () => {
    expect(Pricing.parseScale('2001234012507', {})).toEqual({ plu: '01234', kind: 'weight', kg: 1.25 });
    expect(Pricing.scaleQty(Pricing.parseScale('2001234002004', { scale_value: 'price' }), 160)).toBe(1.25);
    expect(Pricing.parseScale('4791234567890', {})).toBeNull();
  });
});

describe('LankaQR', () => {
  const tlv = (id: string, v: string) => id + String(v.length).padStart(2, '0') + v;
  const body = tlv('00', '01') + tlv('01', '11') + tlv('26', tlv('00', 'LK.LANKAQR') + tlv('01', '1234567890123')) +
    tlv('52', '5411') + tlv('53', '144') + tlv('58', 'LK') + tlv('59', 'JILMART') + tlv('60', 'COLOMBO') + '6304';
  const stat = body + LankaQR.crc16(body);

  it('CRC matches the standard test vector', () => {
    expect(LankaQR.crc16('123456789')).toBe('29B1');
  });

  it('accepts a valid static code', () => {
    const i = LankaQR.inspect(stat);
    expect(i.ok).toBe(true);
    expect(i.merchant).toBe('JILMART');
  });

  it('builds a dynamic code with the amount', () => {
    const i = LankaQR.inspect(LankaQR.withAmount(stat, 821.25));
    expect(i).toMatchObject({ ok: true, dynamic: true, amount: '821.25' });
  });

  it('spots a damaged code', () => {
    const bad = stat.slice(0, -1) + (stat.endsWith('0') ? '1' : '0');
    expect(LankaQR.inspect(bad).problems).toContain('CRC does not match — the text may be incomplete');
  });
});

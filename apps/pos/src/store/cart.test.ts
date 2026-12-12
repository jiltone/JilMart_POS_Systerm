import { beforeEach, describe, expect, it } from 'vitest';
import { cartTotals } from '../lib/totals';
import { carrot, product } from '../test/fixtures';
import { useCart } from './cart';

const totals = (over: Partial<Parameters<typeof cartTotals>[0]> = {}) => {
  const c = useCart.getState();
  return cartTotals({ cart: c.lines, discountPct: c.discountPct, promos: [], customer: c.customer,
    usePoints: c.usePoints, settings: {}, online: true, ...over });
};

beforeEach(() => { localStorage.clear(); useCart.getState().reset(); });

describe('cart', () => {
  it('adds up the same product, keeps one line', () => {
    const cart = useCart.getState();
    cart.add(product());
    const r = cart.add(product());
    expect(r).toMatchObject({ ok: true, merged: true });
    expect(useCart.getState().lines).toHaveLength(1);
    expect(useCart.getState().lines[0].quantity).toBe(2);
  });

  it('asks for a weight, and keeps each weighing on its own line', () => {
    const cart = useCart.getState();
    expect(cart.add(carrot())).toMatchObject({ ok: false, reason: 'needs_weight' });
    cart.add(carrot({ scale_qty: 1.25 }));
    cart.add(carrot({ scale_qty: 0.5 }));
    expect(useCart.getState().lines.map(l => l.quantity)).toEqual([1.25, 0.5]);
    expect(totals().total).toBe(280);
  });

  it('prices packs at the pack price and checks stock in units', () => {
    const cart = useCart.getState();
    const pack = { id: 3, name: 'Case of 24', qty: 24, price: 2400 };
    expect(cart.add(product({ pack, stock_quantity: 10 }))).toMatchObject({ ok: false, reason: 'low_stock' });
    expect(cart.add(product({ pack }))).toMatchObject({ ok: true });
    expect(useCart.getState().lines[0]).toMatchObject({ unit_price: 2400, units_per: 24, name: 'Coca-Cola 330ml (Case of 24)' });
  });

  it('refuses out-of-stock items unless the shop allows it', () => {
    const cart = useCart.getState();
    expect(cart.add(product({ stock_quantity: 0 }))).toMatchObject({ ok: false, reason: 'out_of_stock' });
    expect(cart.add(product({ stock_quantity: 0 }), 1, true)).toMatchObject({ ok: true });
  });

  it('applies promotions, line and cart discounts, and points', () => {
    const cart = useCart.getState();
    cart.add(product()); cart.setQty(0, 3);
    const promos = [{ id: 1, name: 'B2G1', type: 'multibuy' as const, scope: 'products' as const, product_ids: [1], buy_qty: 2, get_qty: 1, is_active: 1 }];
    expect(totals({ promos }).total).toBe(220);
    cart.setDiscount(10);
    expect(totals({ promos }).total).toBe(198);
    cart.setCustomer({ id: 5, name: 'Kamala', phone: '0711111111', points: 150 });
    cart.setUsePoints(true);
    const t = totals({ promos, settings: { loyalty_min_redeem: '100', loyalty_point_value: '1' } });
    expect(t).toMatchObject({ points: 150, pointsValue: 150, total: 48 });
    expect(totals({ promos, settings: { loyalty_min_redeem: '100' }, online: false }).points).toBe(0);
  });

  it('parks a cart and brings it back', () => {
    const cart = useCart.getState();
    cart.add(product()); cart.setDiscount(5);
    cart.hold('blue shirt', 'Mary');
    expect(useCart.getState().lines).toHaveLength(0);
    const held = useCart.getState().held();
    expect(held[0]).toMatchObject({ label: 'blue shirt', discount: 5 });
    expect(useCart.getState().recall(held[0].id)).toBe(true);
    expect(useCart.getState()).toMatchObject({ discountPct: 5 });
    expect(useCart.getState().lines).toHaveLength(1);
    expect(useCart.getState().held()).toHaveLength(0);
  });

  it('starts every sale with a new reference', () => {
    const before = useCart.getState().clientRef;
    useCart.getState().reset();
    expect(useCart.getState().clientRef).not.toBe(before);
  });
});

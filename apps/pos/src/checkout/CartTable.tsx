import type { CartTotals } from '../lib/totals';
import { money, qtyText } from '../lib/format';
import { useCart } from '../store/cart';

export function CartTable({ totals }: { totals: CartTotals }) {
  const lines = useCart(s => s.lines);
  const { setQty, setLineDiscount, remove } = useCart.getState();

  if (!lines.length) {
    return (
      <div className="empty-cart">
        <div className="empty-icon">🛒</div>
        <h3>Cart is empty</h3>
        <p>Scan a barcode or search for a product</p>
        <div className="hints">
          <span><kbd>F3</kbd> Search</span><span><kbd>F4</kbd> Cash</span><span><kbd>F5</kbd> Card</span>
          <span><kbd>F6</kbd> Mobile</span><span><kbd>F9</kbd> Hold</span><span><kbd>F10</kbd> Recall</span>
        </div>
      </div>
    );
  }

  return (
    <table className="cart-table">
      <thead>
        <tr>
          <th className="c-num">#</th>
          <th>Product</th>
          <th className="c-qty">Qty</th>
          <th className="c-money">Price</th>
          <th className="c-disc">Disc %</th>
          <th className="c-money">Total</th>
          <th className="c-del" aria-label="Remove" />
        </tr>
      </thead>
      <tbody>
        {lines.map((l, i) => {
          const p = totals.lines[i];
          return (
            <tr key={i}>
              <td className="c-num">{i + 1}</td>
              <td>
                <div className="item-name">{l.name}</div>
                <div className="item-sub">{l.weighed ? 'per kg' : l.unit} · {l.barcode}</div>
                {p && p.tier_min != null && <div className="promo-tag wholesale-tag">📦 Wholesale price ({p.tier_min}+)</div>}
                {p && p.promo_discount > 0 && <div className="promo-tag">🏷 {p.promo_name} −{p.promo_discount.toFixed(2)}</div>}
              </td>
              <td className="c-qty">
                {l.weighed ? (
                  <span className="qty-kg">
                    <input type="number" min="0.001" step="0.001" defaultValue={qtyText(l.quantity, true)} key={l.quantity}
                      onBlur={e => setQty(i, Number(e.target.value))} aria-label={`Weight of ${l.name} in kg`} /> kg
                  </span>
                ) : (
                  <span className="qty-ctl">
                    <button onClick={() => setQty(i, l.quantity - 1)} aria-label="One less">−</button>
                    <input type="number" min="1" value={l.quantity} onChange={e => setQty(i, Number(e.target.value))} aria-label={`Quantity of ${l.name}`} />
                    <button onClick={() => setQty(i, l.quantity + 1)} aria-label="One more">+</button>
                  </span>
                )}
              </td>
              <td className="c-money">{p && p.unit_price !== l.unit_price
                ? <><div className="was">{money(l.unit_price)}</div>{money(p.unit_price)}</> : money(l.unit_price)}</td>
              <td className="c-disc">
                <input type="number" min="0" max="100" value={l.item_discount} onChange={e => setLineDiscount(i, Number(e.target.value))}
                  aria-label={`Discount % on ${l.name}`} />
              </td>
              <td className="c-money">
                {p && p.discount > 0 && <div className="was">{money(p.gross)}</div>}
                <strong>{money(p ? p.net : 0)}</strong>
              </td>
              <td className="c-del"><button className="del-btn" onClick={() => remove(i)} aria-label={`Remove ${l.name}`}>✕</button></td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

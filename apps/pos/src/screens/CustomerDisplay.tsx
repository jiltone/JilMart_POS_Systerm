// The customer-facing screen. Opened from ⚙ Till on the same computer as the
// till and moved to the second monitor. The checkout sends it the cart over a
// BroadcastChannel; it makes no server calls and needs no login.
import { useEffect, useRef, useState } from 'react';
import { money } from '../lib/format';
import { qrSvg } from '../lib/qr';

interface Item { name: string; qty: number | string; price: number; total: number; promo?: string | null }
interface CartMsg { type: 'cart'; items: Item[]; subtotal: number; discount: number; total: number; savings: number; customer?: string | null }
interface PaidMsg { type: 'paid'; total: number; cash: number; change: number }
interface QrMsg { type: 'qr'; payload: string; amount: number }
type Msg = (CartMsg | PaidMsg | QrMsg | { type: 'hello' }) & { store?: string; welcome?: string };

type View = { kind: 'welcome' } | { kind: 'cart'; m: CartMsg } | { kind: 'paid'; m: PaidMsg } | { kind: 'qr'; m: QrMsg };

export function CustomerDisplay() {
  const [view, setView] = useState<View>({ kind: 'welcome' });
  const [store, setStore] = useState('JilMart Supermarket');
  const [welcome, setWelcome] = useState('Welcome!');
  const [clock, setClock] = useState('');
  const paidUntil = useRef(0);

  useEffect(() => {
    document.title = 'Customer display';
    document.body.classList.add('cd-body');
    const tick = () => setClock(new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }));
    tick();
    const t = setInterval(tick, 10000);
    if (typeof BroadcastChannel === 'undefined') return () => clearInterval(t);
    const ch = new BroadcastChannel('jilmart-display');
    ch.onmessage = (e: MessageEvent<Msg>) => {
      const m = e.data || ({} as Msg);
      if (m.store) setStore(m.store);
      if (m.welcome) setWelcome(m.welcome);
      if (m.type === 'cart') {
        if (!m.items?.length) { if (Date.now() >= paidUntil.current) setView({ kind: 'welcome' }); return; }
        paidUntil.current = 0;
        setView({ kind: 'cart', m });
      } else if (m.type === 'paid') {
        paidUntil.current = Date.now() + 8000;
        setView({ kind: 'paid', m });
        setTimeout(() => { if (Date.now() >= paidUntil.current) setView({ kind: 'welcome' }); }, 8100);
      } else if (m.type === 'qr') setView({ kind: 'qr', m });
    };
    ch.postMessage({ type: 'hello' });   // ask the till for the current cart
    return () => { clearInterval(t); ch.close(); document.body.classList.remove('cd-body'); };
  }, []);

  if (view.kind === 'cart') {
    const m = view.m, items = m.items.slice(-12);
    return (
      <div className="cd cd-cart">
        <div className="cd-items">
          <h2>Your items</h2>
          <div className="cd-list">{items.map((i, n) => (
            <div key={n} className={n === items.length - 1 ? 'cd-row latest' : 'cd-row'}>
              <span className="name">{i.name}{i.promo && <small className="promo">🏷 {i.promo}</small>}</span>
              <span className="qty">{i.qty} × {money(i.price).replace('LKR ', '')}</span>
              <span className="amt">{money(i.total)}</span>
            </div>))}</div>
        </div>
        <div className="cd-summary">
          <div className="store-sm">{store}</div>
          <div className="line"><span>Subtotal</span><strong>{money(m.subtotal)}</strong></div>
          {m.discount > 0 && <div className="line"><span>Discount</span><strong>- {money(m.discount)}</strong></div>}
          <div className="total-label">Total</div>
          <div className="total">{money(m.total)}</div>
          <div className="count">{m.items.length} item{m.items.length === 1 ? '' : 's'}</div>
          {m.savings > 0 && <div className="save">You save {money(m.savings)} today 🎉</div>}
          {m.customer && <div className="count">Welcome back, {m.customer}!</div>}
        </div>
      </div>
    );
  }
  if (view.kind === 'paid') {
    const m = view.m;
    return (
      <div className="cd cd-center">
        <div className="tick">✅</div>
        <div className="thanks">Thank you!</div>
        <div className="paid-line">Total <strong>{money(m.total)}</strong></div>
        {m.cash > 0 && <><div className="paid-line">Cash <strong>{money(m.cash)}</strong></div>
          <div className="paid-line">Your change <strong>{money(m.change)}</strong></div></>}
      </div>
    );
  }
  if (view.kind === 'qr') {
    return (
      <div className="cd cd-center">
        <div className="qr-title">Scan to pay with LankaQR</div>
        <div className="qr-code" dangerouslySetInnerHTML={{ __html: qrSvg(view.m.payload, 6) }} />
        <div className="qr-amount">{money(view.m.amount)}</div>
        <div className="qr-note">Open your banking app → Scan QR → confirm the amount</div>
      </div>
    );
  }
  return (
    <div className="cd cd-center">
      <div className="logo">🛒</div>
      <div className="store">{store}</div>
      <div className="welcome-msg">{welcome}</div>
      <div className="clock">{clock}</div>
    </div>
  );
}

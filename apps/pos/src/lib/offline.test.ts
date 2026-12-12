import { beforeEach, describe, expect, it, vi } from 'vitest';
import { carrot, product } from '../test/fixtures';
import {
  nextOfflineReceipt, offlineLookup, offlineSearch, queueSale, refreshCatalog, syncOutbox, takeLocalStock, useOutbox,
} from './offline';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => { localStorage.clear(); vi.unstubAllGlobals(); useOutbox.getState().refresh(); });

describe('product copy for offline use', () => {
  beforeEach(async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      url === '/api/products' ? json([product(), carrot({ plu: '123' })])
      : json([{ id: 5, product_id: 1, barcode: 'COKE-6', name: '6-pack', qty: 6, price: 600 }])));
    await refreshCatalog();
  });

  it('finds products, pack barcodes and scale labels like the server does', () => {
    expect(offlineLookup('2001001004', {})?.name).toBe('Coca-Cola 330ml');
    expect(offlineLookup('COKE-6', {})).toMatchObject({ id: 1, pack: { qty: 6, price: 600 } });
    expect(offlineLookup('2000123012507', {})).toMatchObject({ id: 7, scale_qty: 1.25 });
    expect(offlineLookup('nope', {})).toBeNull();
    expect(offlineSearch('carr').map(p => p.id)).toEqual([7]);
  });

  it('counts down local stock for offline sales', () => {
    takeLocalStock([{ product_id: 1, units: 6 }]);
    expect(offlineLookup('2001001004', {})?.stock_quantity).toBe(44);
  });
});

describe('outbox', () => {
  const sale = (n: number) => ({ client_ref: 'c' + n, offline_receipt: 'OFF-T1-261212-00' + n });

  it('numbers offline receipts per till and per day', () => {
    const d = new Date(2026, 11, 12);
    expect(nextOfflineReceipt('t1', d)).toBe('OFF-T1-261212-001');
    expect(nextOfflineReceipt('t1', d)).toBe('OFF-T1-261212-002');
    expect(nextOfflineReceipt('', new Date(2026, 11, 13))).toBe('OFF-T-261213-001');
  });

  it('keeps sales while the server is down, then uploads them in order', async () => {
    queueSale(sale(1)); queueSale(sale(2));
    expect(useOutbox.getState().pending).toBe(2);

    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    expect(await syncOutbox()).toBe(0);
    expect(useOutbox.getState().pending).toBe(2);

    const sent: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_u: string, init: RequestInit) => { sent.push(JSON.parse(String(init.body)).client_ref); return json({ id: 1 }, 201); }));
    expect(await syncOutbox()).toBe(2);
    expect(sent).toEqual(['c1', 'c2']);
    expect(useOutbox.getState()).toMatchObject({ pending: 0, failed: 0, syncing: false });
  });

  it('sets aside a sale the server refuses so the others still upload', async () => {
    queueSale(sale(1)); queueSale(sale(2));
    let n = 0;
    vi.stubGlobal('fetch', vi.fn(async () => (++n === 1 ? json({ error: 'bad' }, 400) : json({ id: 2 }, 201))));
    expect(await syncOutbox()).toBe(1);
    expect(useOutbox.getState()).toMatchObject({ pending: 0, failed: 1 });
  });
});

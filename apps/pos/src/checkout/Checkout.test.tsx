// A full sale on the screen: scan → cart → cash → receipt, with the server
// replaced by a stand-in that answers like the real one.
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { session } from '../api/client';
import { App } from '../App';
import { useCart } from '../store/cart';
import { usePos } from '../store/pos';
import { carrot, product } from '../test/fixtures';

let posted: any = null;

function fakeServer(url: string, init?: RequestInit): Response {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  if (url === '/api/inventory/settings') return json({ store_name: 'JilMart', printer_width: '48', require_shift: '1' });
  if (url === '/api/promotions/active') return json([]);
  if (url === '/api/inventory/quick-keys') return json([]);
  if (url === '/api/shifts/current') return json({ id: 3, cashier_id: 2, opened_at: '2026-12-12 03:00:00', opening_float: 1000, status: 'OPEN' });
  if (url === '/api/products/barcode/2001001004') return json(product());
  if (url === '/api/products/barcode/7001001001') return json(carrot());
  if (url.startsWith('/api/products/barcode/')) return json({ error: 'Product not found' }, 404);
  if (url.startsWith('/api/products/search')) return json([]);
  if (url === '/api/transactions' && init?.method === 'POST') {
    posted = JSON.parse(String(init.body));
    return json({
      id: 77, receipt_number: 'RCP-20261212-0042', created_at: '2026-12-12 05:00:00', cashier_name: 'Mary', status: 'COMPLETED',
      subtotal: 220, discount_applied: 0, total_amount: 220, tax_amount: 0, payment_method: 'CASH', cash_given: 500, change_given: 280,
      card_amount: 0, mobile_amount: 0, refunded_amount: 0, promo_savings: 0, points_earned: 0, points_redeemed: 0, points_value: 0,
      items: [{ id: 1, name: 'Coca-Cola 330ml', quantity: 2, price_at_sale: 110, discount_amount: 0, promo_discount: 0, promo_name: null }],
    }, 201);
  }
  return json({ error: 'not in fake server: ' + url }, 404);
}

beforeEach(() => {
  posted = null;
  localStorage.clear();
  session.save('t0ken', { id: 2, name: 'Mary', role: 'cashier' });
  usePos.setState({ user: { id: 2, name: 'Mary', role: 'cashier' }, settings: {}, promos: [], shift: null, shiftChecked: false, online: true });
  useCart.getState().reset();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => fakeServer(url, init)));
});
afterEach(() => { vi.unstubAllGlobals(); sessionStorage.clear(); });

describe('checkout screen', () => {
  it('scans, pays cash, shows change and the receipt', async () => {
    const user = userEvent.setup();
    render(<App />);
    const search = await screen.findByLabelText('Scan or search');
    await waitFor(() => expect(screen.getByText(/Shift #3/)).toBeInTheDocument());

    await user.type(search, '2001001004{Enter}');
    await user.type(search, '2001001004{Enter}');
    expect(await screen.findByText('Coca-Cola 330ml')).toBeInTheDocument();
    expect(screen.getByLabelText('Quantity of Coca-Cola 330ml')).toHaveValue(2);
    expect(screen.getByLabelText('Total due')).toHaveTextContent('LKR 220.00');

    await user.keyboard('{F4}');
    await user.type(await screen.findByLabelText('Cash received'), '500');
    expect(screen.getByText('Change').nextSibling).toHaveTextContent('LKR 280.00');
    await user.click(screen.getByRole('button', { name: /Confirm payment/ }));

    expect(await screen.findByText(/RCP-20261212-0042/)).toBeInTheDocument();
    expect(posted).toMatchObject({ payment_method: 'CASH', cash_given: 500, items: [{ product_id: 1, quantity: 2 }] });
    expect(posted).not.toHaveProperty('total_amount');   // the server prices the sale, not the till

    await user.keyboard('{Enter}');                       // new sale
    await waitFor(() => expect(screen.getByText('Cart is empty')).toBeInTheDocument());
  });

  it('asks for the weight of loose produce', async () => {
    const user = userEvent.setup();
    render(<App />);
    const search = await screen.findByLabelText('Scan or search');
    await user.type(search, '7001001001{Enter}');
    await user.type(await screen.findByLabelText('Weight (kg)'), '1.25{Enter}');
    expect(await screen.findByLabelText('Weight of Carrot 1kg in kg')).toHaveValue(1.25);
    expect(screen.getByLabelText('Total due')).toHaveTextContent('LKR 200.00');
  });

  it('makes the cashier open a shift first', async () => {
    (fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (url: string, init?: RequestInit) =>
      url === '/api/shifts/current' ? new Response('null', { status: 200 }) : fakeServer(url, init));
    render(<App />);
    expect(await screen.findByText('🟢 Start your shift')).toBeInTheDocument();
    await act(async () => { await usePos.getState().loadShift(); });
  });
});

// The new React checkout against the real server, in Chrome.
import { expect, test } from '@playwright/test';
import { apiLogin, auth, cartItem, ensureShift, scan, totalDue, uiLogin } from './helpers';

let admin: string;
const ids: Record<string, number> = {};

test.beforeAll(async ({ request }) => {
  admin = await apiLogin(request, 'Admin', '1234');
  const products = await (await request.get('/api/products', { headers: auth(admin) })).json();
  for (const p of products) ids[p.barcode] = p.id;
  // A promotion, a scale PLU for carrots, a loyalty customer with points
  await request.post('/api/promotions', { headers: auth(admin), data: {
    name: 'Coke B2G1', type: 'multibuy', scope: 'products', product_ids: [ids['2001001004']], buy_qty: 2, get_qty: 1 } });
  const carrot = products.find((p: { barcode: string }) => p.barcode === '7001001001');
  await request.put(`/api/products/${carrot.id}`, { headers: auth(admin), data: { ...carrot, plu: '123' } });
  const cust = await (await request.post('/api/customers', { headers: auth(admin), data: { name: 'Kamala Silva', phone: '0719876543', consent: true } })).json();
  await request.post(`/api/customers/${cust.id}/points`, { headers: auth(admin), data: { change: 300, reason: 'e2e' } });
});

test('a cashier logs in, opens a shift and makes a full sale', async ({ page }) => {
  await uiLogin(page, 'Mary', '2222');
  await expect(page.getByText('Start your shift')).toBeVisible();
  await page.getByLabel(/Opening cash/).fill('2000');
  await page.getByRole('button', { name: 'Start shift' }).click();
  await expect(page.getByText(/Shift #\d+/)).toBeVisible();

  // Three Cokes: the promotion makes one free
  await scan(page, '2001001004');
  await scan(page, '2001001004');
  await scan(page, '2001001004');
  await expect(page.getByLabel('Quantity of Coca-Cola 330ml')).toHaveValue('3');
  await expect(page.getByText(/Coke B2G1 −110\.00/)).toBeVisible();

  // A scale label: PLU 123, 1.250 kg of carrots
  await scan(page, '2000123012507');
  await expect(page.getByLabel('Weight of Carrot 1kg in kg')).toHaveValue('1.250');

  // Loose potatoes: typed weight
  await scan(page, '7001001003');
  await page.getByLabel('Weight (kg)').fill('0.750');
  await page.getByLabel('Weight (kg)').press('Enter');
  await expect(totalDue(page)).toHaveText(/LKR 521\.25/);   // 220 + 200 + 101.25

  // Loyalty customer spends 300 points
  await page.getByRole('button', { name: /Add customer/ }).click();
  await page.getByLabel('Find customer').fill('0719876');
  await page.getByRole('button', { name: /Kamala Silva/ }).click();
  await page.getByLabel('Use points').check();
  await expect(totalDue(page)).toHaveText(/LKR 221\.25/);

  await page.screenshot({ path: 'e2e/screenshots/react-checkout-cart.png' });

  await page.keyboard.press('F4');
  await page.getByLabel('Cash received').fill('500');
  await expect(page.locator('.change')).toContainText('LKR 278.75');
  await page.getByRole('button', { name: /Confirm payment/ }).click();

  const receipt = page.locator('.receipt-paper');
  await expect(receipt).toContainText('Coke B2G1');
  await expect(receipt).toContainText('1.250 kg x 160.00/kg');
  await expect(receipt).toContainText('Points used (300)');
  await expect(receipt).toContainText('YOU SAVED LKR 110.00');
  await page.screenshot({ path: 'e2e/screenshots/react-checkout-receipt.png' });

  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Cart is empty' })).toBeVisible();   // the empty cart, not a warning
});

test('a big discount needs a supervisor PIN', async ({ page, request }) => {
  await ensureShift(request, 'Mary', '2222');
  await uiLogin(page, 'Mary', '2222');
  await scan(page, '1001001001');
  await page.getByLabel('Discount % on Samba Rice 5kg').fill('50');
  await page.keyboard.press('F5');
  await page.getByRole('button', { name: /Confirm payment/ }).click();
  await expect(page.getByText('Supervisor approval')).toBeVisible();
  await page.getByLabel('PIN').fill('0000');
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Supervisor PIN is incorrect')).toBeVisible();
  await page.getByLabel('PIN').fill('1234');
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.locator('.receipt-paper')).toContainText('discount');
});

test('LankaQR shows a QR code with the amount', async ({ page, request }) => {
  await ensureShift(request, 'Mary', '2222');
  // A static LankaQR code like the one a bank issues
  const tlv = (id: string, v: string) => id + String(v.length).padStart(2, '0') + v;
  const body = tlv('00', '01') + tlv('01', '11') + tlv('26', tlv('00', 'LK.LANKAQR') + tlv('01', '1234567890123')) +
    tlv('52', '5411') + tlv('53', '144') + tlv('58', 'LK') + tlv('59', 'JILMART') + tlv('60', 'COLOMBO') + '6304';
  let crc = 0xffff;
  for (const ch of body) { crc ^= ch.charCodeAt(0) << 8; for (let b = 0; b < 8; b++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff; }
  await request.put('/api/inventory/settings', { headers: auth(admin), data: { lankaqr_payload: body + crc.toString(16).toUpperCase().padStart(4, '0') } });

  await uiLogin(page, 'Mary', '2222');
  await scan(page, '2001001004');
  await page.keyboard.press('F6');
  await expect(page.locator('.lankaqr svg')).toBeVisible();
  await page.screenshot({ path: 'e2e/screenshots/react-checkout-lankaqr.png' });
  await page.getByLabel('Reference (optional)').fill('LQR-1');
  await page.getByRole('button', { name: /Confirm payment/ }).click();
  await expect(page.locator('.receipt-paper')).toContainText('Payment : MOBILE');
});

test('hold a cart and bring it back', async ({ page, request }) => {
  await ensureShift(request, 'Mary', '2222');
  await uiLogin(page, 'Mary', '2222');
  await scan(page, '3001001001');
  await expect(cartItem(page, 'Highland Milk 1L')).toBeVisible();     // in the cart before parking it
  page.once('dialog', d => d.accept('blue shirt'));
  await page.keyboard.press('F9');
  await expect(page.getByRole('heading', { name: 'Cart is empty' })).toBeVisible();   // the empty cart, not a warning
  await page.keyboard.press('F10');
  await page.getByRole('button', { name: 'Recall', exact: true }).click();
  await expect(cartItem(page, 'Highland Milk 1L')).toBeVisible();
});

test('fast scanning: every scan counts, none are joined together', async ({ page, request }) => {
  await ensureShift(request, 'Mary', '2222');
  await uiLogin(page, 'Mary', '2222');
  await page.getByLabel('Scan or search').click();
  // Like a USB scanner: the code and Enter in a few milliseconds, back to back
  for (const code of ['3001001001', '3001001001', '1001001001', '3001001001', '1001001001', '3001001001'])
    await page.keyboard.type(code + '\n', { delay: 2 });
  await expect(page.getByLabel('Quantity of Highland Milk 1L')).toHaveValue('4');
  await expect(page.getByLabel('Quantity of Samba Rice 5kg')).toHaveValue('2');
  await expect(page.getByLabel('Scan or search')).toHaveValue('');
  await expect(page.getByText('No product found')).toHaveCount(0);
});

test('the shop address and old bookmarks open the app', async ({ page, request }) => {
  await ensureShift(request, 'Mary', '2222');
  await uiLogin(page, 'Mary', '2222');
  await expect(page.getByText(/Shift #\d+/)).toBeVisible();
  await page.goto('/');
  await expect(page).toHaveURL(/\/app\/$/);
  await expect(page.getByText(/Shift #\d+/)).toBeVisible();
  // Old back-office addresses forward to the same screen in the app
  await page.goto('/inventory?filter=lowstock');
  await expect(page).toHaveURL(/\/app\/inventory\?filter=lowstock$/);
  await expect(page.getByRole('heading', { name: 'Products' })).toBeVisible();
  // ...and back to the till without logging in again
  await page.getByRole('link', { name: /Checkout/ }).click();
  await expect(page.getByText(/Shift #\d+/)).toBeVisible();
});

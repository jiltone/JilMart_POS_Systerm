// Wholesale prices, gift vouchers, returns to suppliers and shelf labels in Chrome.
import { expect, test } from '@playwright/test';
import { apiLogin, auth, ensureShift, scan, totalDue, uiLogin } from './helpers';

let admin: string;
let item: { id: number; barcode: string; name: string; retail_price: number };
const toNum = (s: string) => Number(s.replace(/[^\d.]/g, ''));

test.beforeAll(async ({ request }) => {
  admin = await apiLogin(request, 'Admin', '1234');
  const products = await (await request.get('/api/products', { headers: auth(admin) })).json();
  item = products.find((x: { is_weighed: number; stock_quantity: number; retail_price: number; barcode: string }) =>
    !x.is_weighed && x.stock_quantity > 30 && x.retail_price >= 100 && x.retail_price < 1000 && x.barcode !== '2001001004');
  await ensureShift(request, 'John', '1111');
});

test('the wholesale price kicks in at the till, set from the product form', async ({ page }) => {
  await uiLogin(page, 'Admin', '1234');
  await page.waitForFunction(() => !!sessionStorage.getItem('jm_token'));
  await page.goto('/app/inventory');
  await page.getByLabel('Search products').fill(item.barcode);
  await page.getByRole('button', { name: `Edit ${item.name}` }).click();
  await page.getByRole('button', { name: '+ Add a wholesale price' }).click();
  await page.getByLabel('Wholesale quantity 1').fill('3');
  const wholesale = Math.floor(item.retail_price * 0.9);
  await page.getByLabel('Wholesale price 1').fill(String(wholesale));
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Product updated')).toBeVisible();
  await expect(page.locator('tr', { hasText: item.name }).getByText('📦 wholesale')).toBeVisible();

  // Shelf labels: this product's price just changed
  await page.getByRole('button', { name: '🏷 Shelf labels' }).click();
  const labels = page.getByRole('dialog');
  await expect(labels.locator('tr', { hasText: item.name })).toContainText(`3+ @`);
  await expect(labels.getByRole('button', { name: /Print labels/ })).toBeEnabled();
  await page.screenshot({ path: 'e2e/screenshots/shelf-labels.png' });
  await labels.getByText('Close', { exact: true }).click();

  // At the till: 2 at the normal price, the 3rd makes all 3 wholesale
  await page.evaluate(() => sessionStorage.clear());
  await uiLogin(page, 'John', '1111');
  page.on('dialog', d => void d.accept());
  await scan(page, item.barcode);
  await scan(page, item.barcode);
  await expect(page.locator('.wholesale-tag')).toHaveCount(0);
  await scan(page, item.barcode);
  await expect(page.locator('.wholesale-tag')).toBeVisible();
  expect(toNum(await totalDue(page).locator('.total-amount').innerText())).toBe(3 * wholesale);
  await page.getByRole('button', { name: /Clear/ }).click();
  await expect(page.locator('.wholesale-tag')).toHaveCount(0);
});

test('sell a gift voucher, then pay with it by scanning it', async ({ page }) => {
  await uiLogin(page, 'John', '1111');
  await expect(page.getByLabel('Scan or search')).toBeVisible();
  await page.getByRole('button', { name: '🎁 Voucher' }).click();
  await page.getByRole('button', { name: 'LKR 2,000.00' }).click();
  await page.getByRole('button', { name: /Sell voucher/ }).click();
  const paper = page.locator('.receipt-paper');
  await expect(paper).toContainText('GIFT VOUCHER');
  await expect(paper.locator('svg')).toBeVisible();
  const code = (await paper.innerText()).match(/29\d{11}/)![0];
  await page.screenshot({ path: 'e2e/screenshots/gift-voucher.png' });
  await page.getByRole('button', { name: 'Done' }).click();

  await scan(page, item.barcode);
  await expect.poll(async () => toNum(await totalDue(page).locator('.total-amount').innerText())).toBeGreaterThan(0);
  const total = toNum(await totalDue(page).locator('.total-amount').innerText());
  await scan(page, code);                             // the voucher barcode
  await expect(page.getByLabel('Voucher amount')).toHaveValue(String(total));
  await page.getByRole('button', { name: /Confirm payment/ }).click();
  const receipt = page.locator('.receipt-paper');
  await expect(receipt).toContainText('Gift voucher:');
  await expect(receipt).toContainText(`…${code.slice(-4)} left:`);
  await page.keyboard.press('Enter');

  const v = await (await page.request.get('/api/vouchers/check/' + code, { headers: auth(admin) })).json();
  expect(v.balance).toBeCloseTo(2000 - total, 2);
});

test('return damaged goods to a supplier and mark the credit settled', async ({ page, request }) => {
  const sup = await (await request.post('/api/purchasing/suppliers', { headers: auth(admin), data: { name: 'Lanka Foods Returns', phone: '0112000111' } })).json();
  const before = (await (await request.get('/api/products', { headers: auth(admin) })).json()).find((p: { id: number }) => p.id === item.id).stock_quantity;

  await uiLogin(page, 'Admin', '1234');
  await page.waitForFunction(() => !!sessionStorage.getItem('jm_token'));
  await page.goto('/app/purchasing');
  await page.getByRole('tab', { name: /Returns to suppliers/ }).click();
  await page.getByRole('button', { name: '+ New return' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Supplier').selectOption(String(sup.id));
  await d.getByLabel('Find product to return').fill(item.name.slice(0, 6));
  await d.getByRole('button', { name: new RegExp(item.name) }).first().click();
  await d.getByLabel(`Quantity of ${item.name}`).fill('2');
  await d.getByRole('button', { name: /Save return/ }).click();
  await expect(page.getByRole('dialog')).toContainText('Credit due');
  await page.screenshot({ path: 'e2e/screenshots/supplier-return.png' });
  await page.getByLabel(/Credit note no/).fill('CN-5521');
  await page.getByRole('button', { name: /Mark settled/ }).click();
  await expect(page.getByRole('dialog')).toContainText('Settled — CN-5521');

  const after = (await (await request.get('/api/products', { headers: auth(admin) })).json()).find((p: { id: number }) => p.id === item.id).stock_quantity;
  expect(after).toBe(before - 2);
});

test('the back office lists gift vouchers and what is still owed on them', async ({ page }) => {
  await uiLogin(page, 'Admin', '1234');
  await page.waitForFunction(() => !!sessionStorage.getItem('jm_token'));
  await page.goto('/app/promotions?tab=vouchers');
  await expect(page.locator('.stat', { hasText: 'Still to be spent' })).toBeVisible();
  const row = page.locator('tr', { hasText: /29\d{11}/ }).first();
  await row.getByRole('button', { name: 'History' }).click();
  await expect(page.getByRole('dialog')).toContainText('🛒 Spent');
  await page.screenshot({ path: 'e2e/screenshots/gift-vouchers.png' });
});

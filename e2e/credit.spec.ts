// Customer credit accounts in Chrome: buy on account at the till, take a
// payment, then see the balance and statement in the back office.
import { expect, test } from '@playwright/test';
import { apiLogin, auth, ensureShift, scan, totalDue, uiLogin } from './helpers';

let admin: string;
let custId: number;
let barcode: string;

test.beforeAll(async ({ request }) => {
  admin = await apiLogin(request, 'Admin', '1234');
  const products = await (await request.get('/api/products', { headers: auth(admin) })).json();
  const p = products.find((x: { is_weighed: number; stock_quantity: number; retail_price: number; barcode: string }) =>
    !x.is_weighed && x.stock_quantity > 20 && x.retail_price >= 100 && x.barcode !== '2001001004');
  barcode = p.barcode;
  const c = await (await request.post('/api/customers', { headers: auth(admin), data: { name: 'Sunil Fernando', phone: '0777000999', consent: true } })).json();
  custId = c.id;
  await request.put(`/api/customers/${custId}`, { headers: auth(admin), data: { credit_limit: 5000, credit_days: 30 } });
  // What he already owed in the paper book
  await request.post(`/api/customers/${custId}/credit-adjust`, { headers: auth(admin), data: { amount: 300, note: 'Old book' } });
  await ensureShift(request, 'John', '1111');
});

const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const toNum = (s: string) => Number(s.replace(/[^\d.]/g, ''));

test('a regular buys on account, then pays part of it off', async ({ page }) => {
  await uiLogin(page, 'John', '1111');
  await expect(page.getByLabel('Scan or search')).toBeVisible();

  await page.getByRole('button', { name: /Add customer/ }).click();
  await page.getByLabel('Find customer').fill('0777000999');
  await page.getByRole('button', { name: /Sunil Fernando/ }).click();
  await expect(page.locator('.customer-credit')).toContainText('Owes LKR 300.00');

  await scan(page, barcode);
  // Wait for the item to reach the cart (slow CI machines)
  await expect.poll(async () => toNum(await totalDue(page).locator('.total-amount').innerText())).toBeGreaterThan(0);
  const total = toNum(await totalDue(page).locator('.total-amount').innerText());

  await page.getByRole('button', { name: /On account · Sunil/ }).click();
  await expect(page.locator('.credit-box')).toContainText(`LKR ${money(300 + total)}`);
  await page.getByRole('button', { name: /Confirm payment/ }).click();

  const receipt = page.locator('.receipt-paper');
  await expect(receipt).toContainText('Payment : ON ACCOUNT');
  await expect(receipt).toContainText(new RegExp(`Balance owed:\\s+${money(300 + total).replace('.', '\\.')}`));
  await page.screenshot({ path: 'e2e/screenshots/credit-receipt.png' });
  await page.keyboard.press('Enter');

  // Next visit: he pays 200 in cash
  await page.getByRole('button', { name: /Add customer/ }).click();
  await page.getByLabel('Find customer').fill('Sunil');
  await page.getByRole('button', { name: /Sunil Fernando/ }).click();
  await page.getByRole('button', { name: 'Receive payment' }).click();
  await page.getByLabel('Amount paid').fill('200');
  await page.getByRole('button', { name: /✔ Receive payment/ }).click();
  const slip = page.locator('.receipt-paper');
  await expect(slip).toContainText('ACCOUNT PAYMENT RECEIVED');
  await expect(slip).toContainText(new RegExp(`Still owed:\\s+${money(100 + total).replace('.', '\\.')}`));
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.locator('.customer-credit')).toContainText(`Owes LKR ${money(100 + total)}`);

  // The cash went into the drawer
  const shift = await (await page.request.get('/api/shifts/current', {
    headers: { Authorization: 'Bearer ' + await page.evaluate(() => sessionStorage.getItem('jm_token')) } })).json();
  expect(shift.summary.credit_payments.cash).toBe(200);
});

test('the back office shows who owes what, with the statement', async ({ page }) => {
  await uiLogin(page, 'Admin', '1234');
  await page.waitForFunction(() => !!sessionStorage.getItem('jm_token'));
  await page.goto('/app/customers');
  await expect(page.locator('.stat', { hasText: 'Owed by customers' })).toBeVisible();
  await page.getByRole('tab', { name: /Owe money/ }).click();
  await expect(page.getByRole('cell', { name: 'Sunil Fernando', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Open Sunil Fernando' }).click();

  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('📒 Credit account')).toBeVisible();
  await expect(dialog.locator('.mini-table').first()).toContainText('Payment (cash)');
  await expect(dialog.locator('.mini-table').first()).toContainText('Bought on account');
  await expect(dialog.locator('.mini-table').first()).toContainText('Adjustment · Old book');
  await page.screenshot({ path: 'e2e/screenshots/credit-customer.png' });

  // Raise the limit, check it was saved
  await dialog.getByLabel(/Credit limit/).fill('8000');
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'LKR 8,000.00' })).toBeVisible();
});

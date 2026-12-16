// IRD tax invoice from the till, and PDPA consent when adding a customer at the till.
import { expect, test } from '@playwright/test';
import { apiLogin, auth, cartItem, ensureShift, scan, uiLogin } from './helpers';

let admin: string;
test.beforeAll(async ({ request }) => {
  admin = await apiLogin(request, 'Admin', '1234');
  await request.put('/api/inventory/settings', { headers: auth(admin), data: { tax_rate: '18', tin: '987654321', invoice_branch_code: 'JM' } });
  await ensureShift(request, 'Mary', '2222');
});
test.afterAll(async ({ request }) => {
  await request.put('/api/inventory/settings', { headers: auth(admin), data: { tax_rate: '0', tin: '' } });
});

test('a business asks for a tax invoice after paying', async ({ page }) => {
  await uiLogin(page, 'Mary', '2222');
  await scan(page, '3001001001');
  await expect(cartItem(page, 'Highland Milk 1L')).toBeVisible();
  await page.keyboard.press('F4');
  await page.getByRole('button', { name: 'LKR 500.00' }).click();
  await page.getByRole('button', { name: /Confirm payment/ }).click();
  const receipt = page.locator('.receipt-paper');
  await expect(receipt).toContainText('incl. VAT 18%');
  await expect(receipt).toContainText('Need a TAX INVOICE? Ask us.');

  await page.getByRole('button', { name: '🧾 Tax invoice' }).click();
  await page.getByLabel('Buyer name').fill('ABC Traders (Pvt) Ltd');
  await page.getByLabel('Buyer address').fill('12 Main Street, Kandy');
  await page.getByLabel('Buyer TIN').fill('12345');
  await page.getByRole('button', { name: /Make tax invoice/ }).click();
  await expect(page.getByText('must be 9 digits')).toBeVisible();
  await page.getByLabel('Buyer TIN').fill('123456789');
  await page.getByRole('button', { name: /Make tax invoice/ }).click();
  const inv = page.locator('.receipt-paper').last();
  await expect(inv).toContainText('*** TAX INVOICE ***');
  await expect(inv).toContainText(/Invoice No: \d\d[A-Z]{3}_JM_\d+/);
  await expect(inv).toContainText('TIN: 987654321');
  await expect(inv).toContainText('TIN: 123456789');
  await page.screenshot({ path: 'e2e/screenshots/tax-invoice.png' });
});

test('a new customer at the till must agree before being saved', async ({ page }) => {
  await uiLogin(page, 'Mary', '2222');
  await page.getByRole('button', { name: /Add customer/ }).click();
  await page.getByLabel('New customer name').fill('Chamari Perera');
  await page.getByLabel('New customer phone').fill('0753334455');
  await page.getByRole('button', { name: '+ Add' }).click();
  await expect(page.getByText('Ask the customer if we may keep their details')).toBeVisible();
  await page.getByLabel(/The customer agrees/).check();
  await page.getByRole('button', { name: '+ Add' }).click();
  await expect(page.getByText('Welcome, Chamari Perera!')).toBeVisible();
});

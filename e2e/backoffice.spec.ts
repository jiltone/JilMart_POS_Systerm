// The React back office against the real server, in Chrome.
import { expect, test, type Page } from '@playwright/test';
import { apiLogin, auth, uiLogin } from './helpers';

// Log in as admin and open a back-office screen from the menu
async function openScreen(page: Page, name: string) {
  await page.getByRole('navigation').getByRole('link', { name }).click();
  await expect(page.locator('.bo-title')).toHaveText(name);
}

async function loggedIn(page: Page, name: string, pin: string) {
  await uiLogin(page, name, pin);
  await page.waitForFunction(() => !!sessionStorage.getItem('jm_token'));
}

async function adminIn(page: Page, screen: string) {
  await loggedIn(page, 'Admin', '1234');
  await page.goto('/app/inventory');
  if (screen !== 'Inventory') await openScreen(page, screen);
}

test('inventory: add a product, adjust stock, add a pack barcode', async ({ page }) => {
  await adminIn(page, 'Inventory');
  await expect(page.getByRole('cell', { name: 'Samba Rice 5kg', exact: true }).first()).toBeVisible();

  await page.getByRole('button', { name: '+ Add product' }).click();
  await page.getByLabel('Barcode *').fill('9990001112');
  await page.getByLabel('Product name *').fill('E2E Biscuits');
  await page.getByLabel('Cost price (LKR) *').fill('80');
  await page.getByLabel('Retail price (LKR) *').fill('100');
  await expect(page.getByText('20.0% margin')).toBeVisible();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('cell', { name: 'E2E Biscuits', exact: true })).toBeVisible();

  await page.getByLabel('Search products').fill('E2E Bisc');
  await page.getByRole('button', { name: 'Adjust stock of E2E Biscuits' }).click();
  await page.getByLabel('Add (+) or remove (−)').fill('24');
  await page.getByLabel('Reason').selectOption('Delivery received');
  await page.getByLabel('Expiry date (optional)').fill('2030-01-31');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('tr', { hasText: 'E2E Biscuits' }).locator('.tag-green')).toHaveText('24');

  await page.getByTitle('Pack sizes (box / case barcodes)').click();
  await page.getByLabel('Barcode', { exact: true }).fill('9990001113');
  await page.getByLabel('Name', { exact: true }).fill('Box of 12');
  await page.getByRole('dialog').getByRole('button', { name: '+ Add', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'Box of 12', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: /1,200\.00/ })).toBeVisible();
  await page.screenshot({ path: 'e2e/screenshots/bo-inventory.png' });
});

test('promotions: create an offer the tills pick up', async ({ page, request }) => {
  await adminIn(page, 'Promotions');
  await page.getByRole('button', { name: '+ New promotion' }).click();
  await page.getByLabel('Name (printed on receipts) *').fill('E2E Milk 10%');
  await page.getByLabel('Percent off').fill('10');
  await page.getByLabel('Search a product to add').fill('Highland');
  await page.getByRole('button', { name: /Highland Milk 1L/ }).click();
  await expect(page.locator('.chip', { hasText: 'Highland Milk 1L' })).toBeVisible();
  await page.getByRole('button', { name: 'Save' }).click();
  const row = page.locator('tr', { hasText: 'E2E Milk 10%' });
  await expect(row.getByText('10% off')).toBeVisible();
  await expect(row.getByText('Running now')).toBeVisible();

  const token = await apiLogin(request, 'Mary', '2222');
  const active = await (await request.get('/api/promotions/active', { headers: auth(token) })).json();
  expect(active.some((p: { name: string }) => p.name === 'E2E Milk 10%')).toBeTruthy();

  await row.getByRole('button', { name: 'Turn off' }).click();
  await expect(row.getByText('Off', { exact: true })).toBeVisible();
});

test('customers: add one and give points', async ({ page }) => {
  await adminIn(page, 'Customers');
  await page.getByRole('button', { name: '+ Add customer' }).click();
  await page.getByLabel('Name *').fill('Nimal Perera');
  await page.getByLabel('Phone *').fill('0771112223');
  // PDPA: can't save until the customer agrees
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Ask the customer if we may keep their details')).toBeVisible();
  await page.getByLabel(/The customer agrees we keep/).check();
  await page.getByLabel(/OK to send them offers/).check();
  await page.getByRole('button', { name: 'Save' }).click();
  const row = page.locator('tr', { hasText: 'Nimal Perera' });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Open' }).click();
  await page.getByLabel('Add / remove points').fill('50');
  await page.getByLabel('Reason').fill('welcome gift');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByText('Loyalty points: ⭐ 50')).toBeVisible();
  await expect(page.getByRole('dialog')).toContainText('Agreed we keep their details on');
});

test('purchasing: supplier, order, receive goods into stock', async ({ page, request }) => {
  await adminIn(page, 'Purchasing');
  await page.getByRole('tab', { name: /Suppliers/ }).click();
  await page.getByRole('button', { name: '+ Add supplier' }).click();
  await page.getByLabel('Name *').fill('E2E Dairies');
  await page.getByLabel('Phone').fill('0112223334');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('cell', { name: 'E2E Dairies', exact: true })).toBeVisible();

  await page.getByRole('tab', { name: /Purchase orders/ }).click();
  await page.getByRole('button', { name: '+ New order' }).click();
  await page.getByLabel('Search a product to add').fill('Highland');
  await page.getByRole('button', { name: /Highland Milk 1L/ }).click();
  await page.getByLabel('Quantity of Highland Milk 1L').fill('10');
  await page.getByRole('button', { name: 'Save draft' }).click();

  await expect(page.getByRole('dialog')).toContainText('Draft');
  await page.getByRole('button', { name: /Mark as ordered/ }).click();
  await expect(page.getByRole('dialog')).toContainText('Ordered');

  const token = await apiLogin(request, 'Admin', '1234');
  const before = (await (await request.get('/api/products', { headers: auth(token) })).json())
    .find((p: { name: string }) => p.name === 'Highland Milk 1L').stock_quantity;
  await page.getByLabel('Batch for Highland Milk 1L').fill('B-77');
  await page.getByRole('button', { name: /Receive goods/ }).click();
  await expect(page.getByRole('dialog')).toContainText('Received');
  const after = (await (await request.get('/api/products', { headers: auth(token) })).json())
    .find((p: { name: string }) => p.name === 'Highland Milk 1L').stock_quantity;
  expect(after).toBe(before + 10);
});

test('reports, insights and the owner view load', async ({ page }) => {
  await adminIn(page, 'Reports');
  await expect(page.getByText("Today's sales")).toBeVisible();
  await expect(page.getByRole('img', { name: 'Sales by hour' })).toBeVisible();
  await page.getByRole('tab', { name: /Last 7 days/ }).click();
  await expect(page.getByRole('img', { name: 'Sales in the last 7 days' })).toBeVisible();
  await page.getByRole('tab', { name: /Bills/ }).click();
  await expect(page.locator('.bo-body')).toContainText(/bills/);
  await page.screenshot({ path: 'e2e/screenshots/bo-reports.png' });

  await openScreen(page, 'Insights');
  await expect(page.getByText('Stock value (cost)')).toBeVisible();
  await page.getByRole('tab', { name: /ABC/ }).click();
  await expect(page.getByLabel('Period')).toBeVisible();

  await page.getByRole('navigation').getByRole('link', { name: 'Owner view' }).click();
  await expect(page.getByText("Today's sales")).toBeVisible();
  await expect(page.getByText('Needs attention')).toBeVisible();
  await expect(page.locator('.o-sub')).toContainText('Live');
});

test('settings: store details, users, audit log', async ({ page }) => {
  await adminIn(page, 'Settings');
  await page.getByLabel('Phone').fill('011 555 0000');
  await page.getByRole('button', { name: 'Save store settings' }).click();
  await expect(page.getByText('Store settings saved')).toBeVisible();

  await page.getByRole('tab', { name: /Receipt/ }).click();
  await expect(page.locator('.receipt-paper')).toContainText('011 555 0000');

  await page.getByRole('tab', { name: /Users/ }).click();
  await expect(page.locator('td.mono', { hasText: /^admin$/ })).toBeVisible();

  await page.getByRole('tab', { name: /Audit log/ }).click();
  await expect(page.getByText('⚙️ Settings changed').first()).toBeVisible();
  await page.screenshot({ path: 'e2e/screenshots/bo-settings.png' });

  // Cloud backup: off by default, and it won't switch on half filled in
  await page.getByRole('tab', { name: /Backups/ }).click();
  await expect(page.getByRole('heading', { name: /Cloud backup/ })).toContainText('Off');
  await page.getByRole('combobox', { name: /^Cloud backup/ }).selectOption('1');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(/Fill in every box/)).toBeVisible();
  await page.getByLabel(/^Backup password/).first().fill('short');
  await page.getByLabel('Backup password again').fill('short');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText(/at least 10 characters/)).toBeVisible();
  await page.screenshot({ path: 'e2e/screenshots/bo-backups.png', fullPage: true });
});

test('a cashier sees only Inventory, read-only', async ({ page }) => {
  await loggedIn(page, 'Mary', '2222');
  await page.goto('/app/inventory');
  const nav = page.getByRole('navigation');
  await expect(nav.getByRole('link', { name: 'Inventory' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Settings' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '+ Add product' })).toHaveCount(0);
  await page.goto('/app/settings');
  await expect(page.getByText('No access')).toBeVisible();
});

test('the customer display opens without a login', async ({ page }) => {
  await page.goto('/display');
  await expect(page).toHaveURL(/\/app\/display$/);
  await expect(page.locator('.cd .store')).toBeVisible();
});

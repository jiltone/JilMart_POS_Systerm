// Till operations in the new checkout: offline selling, returns & voids,
// network printer + cash drawer, adding a product, closing the shift.
import net from 'node:net';
import { expect, test, type Page } from '@playwright/test';
import { apiLogin, auth, cartItem, ensureShift, scan, uiLogin } from './helpers';

// The service worker is tested by hand; here it would only hide network changes
test.use({ serviceWorkers: 'block' });

// A pretend network receipt printer (raw TCP, like port 9100 on a real one)
const jobs: Buffer[] = [];
const printer = net.createServer(sock => {
  const parts: Buffer[] = [];
  sock.on('data', d => parts.push(d));
  sock.on('end', () => jobs.push(Buffer.concat(parts)));
  sock.on('error', () => {});
});
let admin: string;

test.beforeAll(async ({ request }) => {
  const port = await new Promise<number>(r => printer.listen(0, '127.0.0.1', () => r((printer.address() as net.AddressInfo).port)));
  admin = await apiLogin(request, 'Admin', '1234');
  await request.put('/api/inventory/settings', { headers: auth(admin), data: {
    printers: JSON.stringify([{ id: 'counter-1', name: 'Counter 1', host: '127.0.0.1', port }]) } });
  await ensureShift(request, 'John', '1111');
  await ensureShift(request, 'Admin', '1234');
});
test.afterAll(() => { printer.close(); });

// Pay cash for what's in the cart; returns the receipt text on screen
async function payCash(page: Page, given: string) {
  await expect(page.locator('.cart-table .item-name').first()).toBeVisible();   // the scan has landed
  await page.keyboard.press('F4');
  await page.getByLabel('Cash received').fill(given);
  await page.getByRole('button', { name: /Confirm payment/ }).click();
  const paper = page.locator('.receipt-paper');
  await expect(paper).toBeVisible();
  return (await paper.innerText());
}

async function approveAs(page: Page, pin: string) {
  await expect(page.getByText('Supervisor approval')).toBeVisible();
  await page.getByLabel('PIN').fill(pin);
  await page.getByRole('button', { name: 'Approve' }).click();
}

test('keeps selling when the server goes down, then uploads the sale', async ({ page, context, request }) => {
  await uiLogin(page, 'John', '1111');
  await expect(page.getByText(/Shift #\d+/)).toBeVisible();
  await page.waitForFunction(() => !!localStorage.getItem('jm_catalog'));   // product copy ready

  await context.setOffline(true);
  await scan(page, '3001001001');
  await expect(cartItem(page, 'Highland Milk 1L')).toBeVisible();
  await expect(page.getByRole('button', { name: /Offline/ })).toBeVisible();

  const text = await payCash(page, '1000');
  expect(text).toContain('** OFFLINE SALE **');
  const offNo = text.match(/OFF-[A-Z0-9]+-\d{6}-\d{3}/)![0];
  await expect(page.getByText('(saved offline)')).toBeVisible();
  await page.screenshot({ path: 'e2e/screenshots/react-offline-receipt.png' });
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: /Offline · 1 waiting/ })).toBeVisible();

  // Back online: the till notices by itself and uploads the waiting sale
  await context.setOffline(false);
  await expect(page.getByRole('button', { name: '● Online' })).toBeVisible({ timeout: 20_000 });
  const r = await request.get('/api/transactions/receipt/' + offNo, { headers: auth(admin) });
  expect(r.ok()).toBeTruthy();
  expect((await r.json()).items[0].name).toBe('Highland Milk 1L');
});

test('return one item, then void a whole sale (supervisor approves)', async ({ page }) => {
  await uiLogin(page, 'John', '1111');
  await scan(page, '2001001004');
  await scan(page, '2001001004');
  await scan(page, '3001001001');
  const receiptNo = (await payCash(page, '1000')).match(/RCP-\d{8}-\d{4}/)![0];
  await page.keyboard.press('Enter');

  // Return one Coke
  await page.keyboard.press('F8');
  await page.getByLabel('Receipt number').fill(receiptNo);
  await page.getByLabel('Receipt number').press('Enter');
  await page.getByLabel('Return quantity of Coca-Cola 330ml').fill('1');
  await page.getByPlaceholder(/damaged, expired/).fill('damaged can');
  await page.getByRole('button', { name: /Refund selected/ }).click();
  await approveAs(page, '1234');
  const slip = page.locator('.receipt-paper');
  await expect(slip).toContainText('REFUND / RETURN');
  await expect(slip).toContainText(/REFUNDED \(CASH\):\s+110\.00/);
  await page.screenshot({ path: 'e2e/screenshots/react-refund-slip.png' });
  await page.getByRole('button', { name: 'Done' }).click();

  // The same receipt now shows the return
  await page.keyboard.press('F8');
  await page.getByLabel('Receipt number').fill(receiptNo);
  await page.getByLabel('Receipt number').press('Enter');
  await expect(page.locator('.status')).toHaveText('PARTIAL REFUND');
  await page.getByRole('button', { name: 'Close', exact: true }).click();

  // A new sale, voided completely
  await scan(page, '1001001001');
  const voidNo = (await payCash(page, '5000')).match(/RCP-\d{8}-\d{4}/)![0];
  await page.keyboard.press('Enter');
  await page.keyboard.press('F8');
  await page.getByLabel('Receipt number').fill(voidNo);
  await page.getByLabel('Receipt number').press('Enter');
  await page.getByPlaceholder(/damaged, expired/).fill('customer changed mind');
  page.once('dialog', d => d.accept());
  await page.getByRole('button', { name: /Void whole sale/ }).click();
  await approveAs(page, '1234');
  await expect(page.locator('.receipt-paper')).toContainText('*** VOID ***');
});

test('Returns opened straight after New sale keeps the cursor (a scanned receipt lands there)', async ({ page }) => {
  await uiLogin(page, 'John', '1111');
  for (let i = 0; i < 5; i++) {
    await scan(page, '3001001001');
    const no = (await payCash(page, '500')).match(/RCP-\d{8}-\d{4}/)![0];
    await page.keyboard.press('Enter');          // New sale…
    await page.keyboard.press('F8');             // …and Returns at once
    await page.waitForTimeout(120);              // past the scan box's delayed focus
    await expect(page.getByLabel('Receipt number')).toBeFocused();
    await page.keyboard.type(no + '\n', { delay: 5 });   // like a barcode scanner
    await expect(page.locator('.txn-head')).toContainText(no);
    await page.getByRole('button', { name: 'Close', exact: true }).click();
  }
});

test('network printer: receipts print and the drawer opens on cash sales', async ({ page }) => {
  await uiLogin(page, 'Admin', '1234');
  await page.getByRole('button', { name: '⚙ Till' }).click();
  await page.getByLabel('Till name').fill('t2');
  await page.getByLabel('Print receipts with').selectOption('network');
  await page.getByLabel('Network printer', { exact: true }).selectOption('counter-1');
  await page.getByLabel(/Print the receipt automatically/).check();
  await page.getByLabel(/Open the cash drawer on cash sales/).check();
  await page.screenshot({ path: 'e2e/screenshots/react-till-setup.png' });
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.till-tag')).toHaveText('T2');

  jobs.length = 0;
  await scan(page, '3001001001');
  const receiptNo = (await payCash(page, '500')).match(/RCP-\d{8}-\d{4}/)![0];
  await expect.poll(() => Buffer.concat(jobs).toString('latin1')).toContain(receiptNo);
  const job = Buffer.concat(jobs).toString('latin1');
  expect(job).toContain('\x1dVB\x00');          // paper cut
  expect(job).toContain('\x1bp\x00');           // drawer kick
  await page.keyboard.press('Enter');

  // Opening the drawer without a sale is recorded
  jobs.length = 0;
  await page.getByRole('button', { name: '⚙ Till' }).click();
  page.once('dialog', d => d.accept('change for 5000 note'));
  await page.getByRole('button', { name: /Open drawer \(no sale\)/ }).click();
  await expect(page.getByText('Drawer opened')).toBeVisible();
  await expect.poll(() => Buffer.concat(jobs).toString('latin1')).toContain('\x1bp\x00');
});

test('F2 adds a new product and puts it in the cart', async ({ page }) => {
  await uiLogin(page, 'Admin', '1234');
  await expect(page.getByText(/Shift #\d+/)).toBeVisible();
  await page.keyboard.press('F2');
  await page.getByLabel('Barcode *').fill('4790001112223');
  await page.getByLabel('Product name *').fill('Kithul Treacle 750ml');
  await page.getByLabel('Cost price (LKR) *').fill('600');
  await page.getByLabel('Selling price (LKR) *').fill('850');
  await page.getByLabel('Stock', { exact: true }).fill('20');
  await page.getByRole('button', { name: 'Save product' }).click();
  await expect(cartItem(page, 'Kithul Treacle 750ml')).toBeVisible();
  await scan(page, '4790001112223');
  await expect(page.getByLabel('Quantity of Kithul Treacle 750ml')).toHaveValue('2');
});

test('closing the shift prints a Z-report that balances', async ({ page, request }) => {
  const john = await apiLogin(request, 'John', '1111');
  const shift = await (await request.get('/api/shifts/current', { headers: auth(john) })).json();
  const expected = String(shift.summary.expected_cash);

  await uiLogin(page, 'John', '1111');
  await page.getByRole('button', { name: /Close shift/ }).click();
  await page.getByLabel(/Counted cash/).fill(expected);
  await page.getByRole('button', { name: /Close shift & print Z-report/ }).click();
  const z = page.locator('.receipt-paper');
  await expect(z).toContainText('Z-REPORT');
  await expect(z).toContainText('BALANCED');
  await expect(z).toContainText(/Refunds \(1\):\s+-110\.00/);
  await page.screenshot({ path: 'e2e/screenshots/react-z-report.png' });
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('heading', { name: 'JilMart POS' })).toBeVisible();   // back to the login screen
});

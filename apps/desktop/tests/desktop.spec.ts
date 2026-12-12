// The desktop app itself, driven by Playwright: setup wizard → shop server →
// checkout; a second copy as an extra till; importing an existing database.
// Each run uses throw-away data folders and ports far from the shop's 3000.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';

const APP = path.resolve(__dirname, '..', 'build', 'app');
const ROOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jilmart-desktop-'));
const SERVER_DATA = path.join(ROOT_DIR, 'server');
const TILL_DATA = path.join(ROOT_DIR, 'till');
const PORT = 3170 + Math.floor(Math.random() * 20);

async function launch(dataDir: string): Promise<ElectronApplication> {
  // JILMART_APP_EXE=release/win-unpacked/JilMart POS.exe tests the packaged app
  const exe = process.env.JILMART_APP_EXE;
  const app = await electron.launch({
    ...(exe ? { executablePath: path.resolve(exe), args: [] } : { args: [APP] }),
    env: { ...process.env, JILMART_DESKTOP_DATA: dataDir, JILMART_NO_RELAUNCH: '1', JILMART_NO_UPDATES: '1' },
  });
  if (process.env.DEBUG_DESKTOP) {
    const tag = path.basename(dataDir);
    app.process().stdout?.on('data', d => console.log(`[${tag}]`, String(d).trim()));
    app.process().stderr?.on('data', d => console.log(`[${tag} err]`, String(d).trim()));
    app.process().on('exit', c => console.log(`[${tag}] exited`, c));
  }
  return app;
}

// The wizard saves, then the app closes itself (in real use it restarts)
async function finishWizard(app: ElectronApplication, wizard: Page) {
  const closed = app.waitForEvent('close');
  await wizard.getByRole('button', { name: /Start JilMart|Save and restart/ }).click();
  await closed;
}

// The checkout window (it opens once the shop server is up)
async function mainWindow(app: ElectronApplication): Promise<Page> {
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    const win = app.windows().find(w => /\/app\/$/.test(w.url()));
    if (win) return win;
    await new Promise(r => setTimeout(r, 250));
  }
  const open = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(w => w.webContents.getURL()));
  throw new Error(`Checkout window did not open. Windows: ${JSON.stringify(open)}; pages: ${JSON.stringify(app.windows().map(w => w.url()))}`);
}

test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);

test('first start: the wizard sets up the main computer', async () => {
  const app = await launch(SERVER_DATA);
  const wizard = await app.firstWindow();
  await expect(wizard.getByText('Welcome to JilMart POS')).toBeVisible();
  await expect(wizard.getByRole('button', { name: 'Start JilMart' })).toBeDisabled();
  await wizard.getByRole('button', { name: /Main computer/ }).click();
  await wizard.locator('#port').fill(String(PORT));
  await expect(wizard.locator('#addresses')).toContainText(`:${PORT}`);
  await wizard.screenshot({ path: path.join(__dirname, 'screenshots', 'setup-main-computer.png') });
  await finishWizard(app, wizard);
  const cfg = JSON.parse(fs.readFileSync(path.join(SERVER_DATA, 'desktop.json'), 'utf8'));
  expect(cfg).toMatchObject({ mode: 'server', port: PORT, autostart: true });
});

test('main computer: starts the shop server and opens the checkout', async () => {
  const app = await launch(SERVER_DATA);
  const win = await mainWindow(app);
  await expect(win.getByRole('button', { name: /Mary Fernando/ })).toBeVisible();
  // The shop's data is in the app's data folder, not in the project
  expect(fs.existsSync(path.join(SERVER_DATA, 'jilmart.db'))).toBe(true);
  expect(fs.readFileSync(path.join(SERVER_DATA, 'logs', 'server.log'), 'utf8')).toContain('JilMart POS is running');

  // Sell something
  await win.getByRole('button', { name: /Mary Fernando/ }).click();
  await win.keyboard.type('2222');
  await win.getByLabel(/Opening cash/).fill('1000');
  await win.getByRole('button', { name: 'Start shift' }).click();
  const box = win.getByLabel('Scan or search');
  await box.fill('3001001001');
  await box.press('Enter');
  await expect(win.locator('.cart-table .item-name', { hasText: 'Highland Milk 1L' })).toBeVisible();
  await win.screenshot({ path: path.join(__dirname, 'screenshots', 'desktop-cart.png') });
  await win.keyboard.press('F4');
  await win.getByLabel('Cash received').fill('500');
  await win.getByRole('button', { name: /Confirm payment/ }).click();
  await expect(win.locator('.receipt-paper')).toContainText('Highland Milk 1L');
  await win.screenshot({ path: path.join(__dirname, 'screenshots', 'desktop-checkout.png') });

  // The page can see the desktop app, list Windows printers, and silent
  // printing reaches Windows (a made-up printer name is refused, so no paper)
  const desk = await win.evaluate(async () => {
    const d = window.jmDesktop!;
    const info = await d.info();
    const printers = await d.printers();
    let printError = '';
    try { await d.print('<pre>test</pre>', { deviceName: 'No Such Printer 123' }); } catch (e) { printError = String(e); }
    return { info, printers: Array.isArray(printers), printError, serial: 'serial' in navigator };
  });
  expect(desk.info).toMatchObject({ mode: 'server', port: PORT });
  expect(desk.printers).toBe(true);
  expect(desk.printError).not.toBe('');
  expect(desk.serial).toBe(true);

  await app.close();
});

test('extra till: finds the main computer and opens its checkout', async () => {
  const server = await launch(SERVER_DATA);
  await mainWindow(server);

  const till = await launch(TILL_DATA);
  const wizard = await till.firstWindow();
  await wizard.getByRole('button', { name: /Extra till/ }).click();
  await wizard.locator('#server-url').fill(`127.0.0.1:${PORT}`);
  await wizard.getByRole('button', { name: 'Test' }).click();
  await expect(wizard.locator('#test-result')).toContainText('Connected to JilMart Supermarket');
  await finishWizard(till, wizard);

  const till2 = await launch(TILL_DATA);
  const win = await mainWindow(till2);
  expect(win.url()).toBe(`http://127.0.0.1:${PORT}/app/`);
  await expect(win.getByRole('button', { name: /John Silva/ })).toBeVisible();
  // Offline mode needs a secure page: the till's address is treated as one
  expect(await win.evaluate(() => window.isSecureContext)).toBe(true);
  await till2.close();

  // Main computer stopped: the till says so instead of a blank screen
  await server.close();
  const till3 = await launch(TILL_DATA);
  const w3 = await till3.firstWindow();
  await expect(w3.getByText("Can't reach the shop server").or(w3.getByRole('button', { name: /John Silva/ }))).toBeVisible({ timeout: 30_000 });
  await till3.close();
});

test('main computer: takes over an existing shop database', async () => {
  const fresh = path.join(ROOT_DIR, 'server2');
  const app = await launch(fresh);
  const wizard = await app.firstWindow();
  // Stand in for the Windows "open file" window
  const source = path.join(SERVER_DATA, 'jilmart.db');
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [file] })) as typeof dialog.showOpenDialog;
  }, source);
  await wizard.getByRole('button', { name: /Main computer/ }).click();
  await wizard.locator('#port').fill(String(PORT + 1));
  await wizard.getByRole('button', { name: /Use existing data/ }).click();
  await expect(wizard.locator('#db-info')).toContainText(/products and 1 sales will be copied/);
  await finishWizard(app, wizard);

  const again = await launch(fresh);
  const win = await mainWindow(again);
  const sales = await win.evaluate(async () => {
    const users = await (await fetch('/api/auth/users')).json();
    const admin = users.find((u: { role: string }) => u.role === 'admin');
    const { token } = await (await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cashier_id: admin.id, pin: '1234' }) })).json();
    return (await (await fetch('/api/transactions?limit=10', { headers: { Authorization: 'Bearer ' + token } })).json());
  });
  expect(JSON.stringify(sales)).toContain('RCP-');
  await again.close();
});

test.afterAll(() => {
  if (process.env.KEEP_DESKTOP_TEST) { console.log('Test data kept in', ROOT_DIR); return; }
  try { fs.rmSync(ROOT_DIR, { recursive: true, force: true }); } catch { /* Windows may still hold a file */ }
});

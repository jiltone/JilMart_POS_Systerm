import { expect, type APIRequestContext, type Page } from '@playwright/test';

// Log in through the API (for setting up test data as an admin)
export async function apiLogin(request: APIRequestContext, name: string, pin: string): Promise<string> {
  const users = await (await request.get('/api/auth/users')).json();
  const u = users.find((x: { name: string }) => x.name.startsWith(name));
  const r = await request.post('/api/auth/login', { data: { cashier_id: u.id, pin } });
  expect(r.ok()).toBeTruthy();
  return (await r.json()).token;
}

export const auth = (token: string) => ({ Authorization: 'Bearer ' + token });

// Make sure a cashier has an open shift (so a test can run on its own)
export async function ensureShift(request: APIRequestContext, name: string, pin: string) {
  const token = await apiLogin(request, name, pin);
  await request.post('/api/shifts/open', { headers: auth(token), data: { opening_float: 1000 } }); // 409 if already open: fine
}

// A product row in the cart (not a toast or a search result)
export const cartItem = (page: Page, name: string) => page.locator('.cart-table .item-name', { hasText: name });

// Log in on the screen like a cashier: tap your name, type your PIN
export async function uiLogin(page: Page, name: string, pin: string) {
  await page.goto('/app/');
  await page.getByRole('button', { name: new RegExp(name) }).click();
  await page.keyboard.type(pin);
}

export async function scan(page: Page, code: string) {
  const box = page.getByLabel('Scan or search');
  await box.fill(code);
  await box.press('Enter');
}

export const totalDue = (page: Page) => page.getByLabel('Total due');

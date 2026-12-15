// Staff attendance in Chrome: off by default; the admin turns it on, staff
// clock in on the login screen, a supervisor sees and fixes the hours.
import { expect, test } from '@playwright/test';
import { apiLogin, auth, uiLogin } from './helpers';

let admin: string;
test.beforeAll(async ({ request }) => { admin = await apiLogin(request, 'Admin', '1234'); });
// Leave the shop as it was for the other tests
test.afterAll(async ({ request }) => {
  await request.put('/api/inventory/settings', { headers: auth(admin), data: { attendance_enabled: '0' } });
});

test('off by default: no clock button and no Attendance menu', async ({ page }) => {
  await page.goto('/app/');
  await expect(page.getByRole('button', { name: /John Silva/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Clock in \/ out/ })).toHaveCount(0);
  await uiLogin(page, 'Admin', '1234');
  await page.waitForFunction(() => !!sessionStorage.getItem('jm_token'));
  await page.goto('/app/inventory');
  await expect(page.getByRole('link', { name: /Inventory/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /Attendance/ })).toHaveCount(0);
});

test('the admin turns it on; staff clock in and out; the supervisor fixes a record', async ({ page }) => {
  await uiLogin(page, 'Admin', '1234');
  await page.waitForFunction(() => !!sessionStorage.getItem('jm_token'));
  await page.goto('/app/settings');
  await page.getByLabel('Staff attendance').selectOption('1');
  await page.getByRole('button', { name: 'Save store settings' }).click();
  await expect(page.getByText('Store settings saved')).toBeVisible();
  await expect(page.getByRole('link', { name: /Attendance/ })).toBeVisible();

  // On the login screen (a fresh tab, nobody logged in)
  const tab = await page.context().newPage();
  await tab.goto('/app/');
  await tab.evaluate(() => sessionStorage.clear());
  await tab.reload();
  await tab.getByRole('button', { name: /Clock in \/ out/ }).click();
  await tab.getByRole('button', { name: /Mary Fernando/ }).click();
  await tab.keyboard.type('2222');
  await expect(tab.locator('.clock-done')).toContainText('Clocked in at');
  await tab.screenshot({ path: 'e2e/screenshots/attendance-clock-in.png' });
  await tab.getByRole('button', { name: 'OK' }).click();
  // a wrong PIN clocks nobody
  await tab.getByRole('button', { name: /Clock in \/ out/ }).click();
  await tab.getByRole('button', { name: /John Silva/ }).click();
  await tab.keyboard.type('9999');
  await expect(tab.getByText('Incorrect PIN')).toBeVisible();
  await tab.close();

  // The supervisor's view
  await page.goto('/app/attendance');
  await expect(page.locator('.stat', { hasText: 'In now' })).toContainText('Mary Fernando');
  await expect(page.getByRole('cell', { name: 'Mary Fernando' }).first()).toBeVisible();
  await page.screenshot({ path: 'e2e/screenshots/attendance.png' });

  // Add a missed shift by hand
  await page.getByRole('button', { name: '+ Add by hand' }).click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Person').selectOption({ label: 'John Silva' });
  const y = new Date(Date.now() - 86400e3);
  const day = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`;
  await d.getByLabel('Clock in').fill(`${day}T08:00`);
  await d.getByLabel('Clock out').fill(`${day}T16:30`);
  await expect(d).toContainText('8h 30m worked');
  await d.getByLabel('Reason').fill('Clock was not set up yet');
  await d.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Record added')).toBeVisible();
  await page.getByRole('button', { name: 'This week' }).click();
  await page.getByLabel('From').fill(day);
  await expect(page.locator('tr', { hasText: 'Clock was not set up yet' })).toContainText('8h 30m');
});

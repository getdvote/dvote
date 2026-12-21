import { expect, test } from '@playwright/test';
import { DASHBOARD } from '../playwright.config';
import { staffMe } from '../lib/fixtures';
import { mockApi, setLanguage, signIn } from '../lib/mock-api';

/** A new shop: what sign-in returned must not stay on screen after a branch and a rule are added. */
test('the Scan page notices a branch and a points rule added after sign-in', async ({ page }) => {
  await mockApi(page, 'vendor_admin');
  await signIn(page);
  await setLanguage(page, 'en');
  const full = staffMe('vendor_admin');
  let me: unknown = { ...full, branches: [], activeRule: null };
  await page.route('http://api.mock/api/vendor/staff/me', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(me) }),
  );

  await page.goto(`${DASHBOARD}/scan`);
  await expect(page.getByText('You have no active branch yet.')).toBeVisible();

  me = full; // added meanwhile
  await page.getByRole('link', { name: 'Branches', exact: true }).first().click();
  await expect(page.getByRole('heading', { name: 'Branches' }).first()).toBeVisible();
  await page.getByRole('link', { name: 'Scan', exact: true }).first().click();
  await expect(page.getByRole('heading', { name: /Scan/ }).first()).toBeVisible();
  await expect(page.getByText('You have no active branch yet.')).toHaveCount(0);
  await expect(page.getByText(/no points rule yet/)).toHaveCount(0);
});

test('saving a change reads the account again at once, without leaving the page', async ({ page }) => {
  await mockApi(page, 'vendor_admin');
  await signIn(page);
  await setLanguage(page, 'en');
  await page.goto(`${DASHBOARD}/branches`);
  const reopen = page.getByRole('button', { name: 'Reopen' }).first();
  await expect(reopen).toBeVisible();

  const again = page.waitForRequest((r) => r.method() === 'GET' && r.url().endsWith('/api/vendor/staff/me'));
  await reopen.click();
  await again;
});

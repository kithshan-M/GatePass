import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { PASSWORD, api, verifyByEmail, watchErrors } from './helpers';

/**
 * Phase 14 in a real browser: two-step sign-in with an authenticator app,
 * the language picker, downloading your data, and deleting the account.
 */

const run = `${Date.now().toString(36)}t`;

/** RFC 6238, as an authenticator app computes it (the test plays the phone). */
function totp(secret: string, step: number): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const key: number[] = [];
  for (const char of secret.replace(/\s/g, '')) {
    value = (value << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      key.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', Buffer.from(key)).update(counter).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/**
 * Each code is accepted once, so every use needs a newer 30-second step than
 * the last. The server accepts one step ahead, so no waiting is needed.
 */
function codes(secret: string) {
  let last = 0;
  return () => {
    const step = Math.max(Math.floor(Date.now() / 30_000), last + 1);
    last = step;
    return totp(secret, step);
  };
}

test('two-step sign-in, language, data download and account deletion', async ({
  page,
  context,
}) => {
  const errors: string[] = [];
  // A wrong code is answered 422; that one is expected.
  watchErrors(page, errors, [/\/auth\/login\/two-factor$/]);
  const email = `tara-${run}@example.com`;
  await api(context.request, 'post', '/auth/register', {
    email,
    name: 'Tara Two-Step',
    password: PASSWORD,
  });
  await verifyByEmail(context.request, email);

  // --- Turning it on -------------------------------------------------------------
  await page.goto('/account');
  await expect(page.getByRole('heading', { name: /Two-step sign-in\s*Off/ })).toBeVisible();
  await page.getByRole('button', { name: 'Turn on two-step sign-in' }).click();
  const setup = page.locator('form', { has: page.getByRole('button', { name: 'Continue' }) });
  await setup.getByLabel('Your password').fill(PASSWORD);
  await setup.getByRole('button', { name: 'Continue' }).click();

  await expect(page.getByRole('img', { name: /QR code to add GatePass/ })).toBeVisible();
  const secret = (await page.locator('.secret-key').textContent())!.replace(/\s/g, '');
  expect(secret).toMatch(/^[A-Z2-7]{32}$/);
  const nextCode = codes(secret);
  await page.getByLabel('Code from the app').fill(nextCode());
  await page.getByRole('button', { name: 'Turn on', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Save your recovery codes' })).toBeVisible();
  const recoveryCodes = await page.locator('.code-list code').allTextContents();
  expect(recoveryCodes).toHaveLength(10);
  await page.getByRole('button', { name: "I've saved them" }).click();
  await expect(page.getByText('10 recovery codes left.')).toBeVisible();

  // --- Signing in again needs a code ----------------------------------------------
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Two-step sign-in' })).toBeVisible();

  await page.getByLabel('Code', { exact: true }).fill('000000');
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByRole('alert')).toContainText('incorrect');
  await page.getByLabel('Code', { exact: true }).fill(nextCode());
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByRole('link', { name: /Your account \(Tara Two-Step\)/ })).toBeVisible();

  // --- Language: the whole app switches, and it is saved to the account ----------
  await page.goto('/events');
  await page.getByRole('combobox', { name: 'Language' }).selectOption('ta');
  await expect(page.getByRole('heading', { name: 'வரவிருக்கும் நிகழ்வுகள்' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'ta');
  await page.reload();
  await expect(page.getByRole('link', { name: 'எனது டிக்கெட்டுகள்' })).toBeVisible();
  expect((await api(context.request, 'get', '/auth/me')).user.locale).toBe('ta');
  await page.getByRole('combobox', { name: 'மொழி' }).selectOption('en');
  await expect(page.getByRole('heading', { name: 'Upcoming events' })).toBeVisible();

  // --- A copy of their data -------------------------------------------------------
  await page.goto('/account');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download your data' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^gatepass-data-\d{4}-\d{2}-\d{2}\.json$/);
  const data = JSON.parse(await readFile((await download.path())!, 'utf8'));
  expect(data.account).toMatchObject({ email, name: 'Tara Two-Step' });
  expect(JSON.stringify(data)).not.toContain('passwordHash');

  // --- Deleting the account (a recovery code stands in for the phone) -------------
  await page.getByRole('button', { name: 'Delete your account' }).click();
  const form = page.locator('form', {
    has: page.getByRole('button', { name: 'Delete my account' }),
  });
  await form.getByLabel('Your password').fill(PASSWORD);
  await form.getByLabel('Code from your authenticator app').fill(recoveryCodes[0]!);
  await form.getByLabel('I understand this cannot be undone').check();
  page.once('dialog', (dialog) => void dialog.accept());
  await form.getByRole('button', { name: 'Delete my account' }).click();

  await expect(page.getByText('Your account was deleted.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sign in' })).toBeVisible();
  const login = await context.request.post('/api/v1/auth/login', {
    data: { email, password: PASSWORD },
  });
  expect(login.status()).toBe(401);

  expect(errors, errors.join('\n')).toEqual([]);
});

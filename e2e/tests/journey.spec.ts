import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from '@playwright/test';

/**
 * The whole GatePass journey through a real browser:
 *   organizer publishes an event → buyer finds it, picks a seat and pays →
 *   another visitor sees the seat taken live → buyer opens the ticket →
 *   staff check it in at the door, and a second scan is refused.
 *
 * Organizer setup uses the API (the seat-map editor is drag-and-drop); every
 * step a buyer or door staff takes uses the UI. Any Content-Security-Policy
 * violation or browser error fails the test.
 */

const run = Date.now().toString(36);
const PASSWORD = 'correct-horse-battery';
const TITLE = `E2E Jazz Night ${run}`;

/** Collects browser errors, including CSP violations, for the final assertion. */
function watchErrors(page: Page, errors: string[], expected: RegExp[] = []) {
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    // Browsers log every 4xx response; a test may expect a specific one.
    if (expected.some((re) => re.test(msg.location().url))) return;
    errors.push(`[console] ${msg.text()}`);
  });
  page.on('pageerror', (err) => errors.push(`[pageerror] ${err.message}`));
}

async function api(
  request: APIRequestContext,
  method: 'get' | 'post' | 'put',
  path: string,
  data?: object,
) {
  const res = await request[method](`/api/v1${path}`, data ? { data } : undefined);
  expect(res.ok(), `${method.toUpperCase()} ${path}: ${res.status()} ${await res.text()}`).toBe(
    true,
  );
  return res.json();
}

/** The test stack's Mailpit, which catches every email the app sends. */
const MAILPIT = process.env.E2E_MAILPIT_URL ?? 'http://localhost:8126';

/**
 * Waits for the newest email to `to` whose subject matches, and returns the
 * account link in it (".../verify-email#token=..."), read from the real email.
 */
async function emailedLink(
  request: APIRequestContext,
  to: string,
  subject: RegExp,
): Promise<string> {
  let link: string | undefined;
  await expect
    .poll(
      async () => {
        const search = await request.get(`${MAILPIT}/api/v1/search`, {
          params: { query: `to:"${to}"` },
        });
        const { messages } = (await search.json()) as {
          messages: { ID: string; Subject: string }[];
        };
        const message = messages.find((m) => subject.test(m.Subject)); // newest first
        if (!message) return undefined;
        const detail = await request.get(`${MAILPIT}/api/v1/message/${message.ID}`);
        const { Text } = (await detail.json()) as { Text: string };
        link = /https?:\/\/\S+#token=[A-Za-z0-9_-]+/.exec(Text)?.[0];
        return link;
      },
      { message: `an email to ${to} matching ${subject}`, timeout: 20_000 },
    )
    .toBeTruthy();
  return link!;
}

/** Confirms an account's email through the API, using the link from the real email. */
async function verifyByEmail(request: APIRequestContext, to: string) {
  const link = await emailedLink(request, to, /Confirm your email/);
  await api(request, 'post', '/auth/email/verify', { token: link.split('#token=')[1] });
}

test('organizer publishes, buyer books and pays, staff check the ticket in', async ({
  browser,
}) => {
  const errors: string[] = [];
  const inDays = (d: number, h = 0) =>
    new Date(Date.now() + d * 86_400_000 + h * 3_600_000).toISOString();

  // --- Organizer: set up and publish an event (API) --------------------------------
  const organizer: BrowserContext = await browser.newContext();
  const org = organizer.request;
  await api(org, 'post', '/auth/register', {
    email: `organizer-${run}@example.com`,
    name: 'Olivia Organizer',
    password: PASSWORD,
  });
  // Creating an organization needs a confirmed email.
  await verifyByEmail(org, `organizer-${run}@example.com`);
  const orgId: string = (await api(org, 'post', '/orgs', { name: `E2E Org ${run}` })).org.id;
  const venueId: string = (
    await api(org, 'post', `/orgs/${orgId}/venues`, {
      name: 'E2E Hall',
      address: { line1: '1 Test Street', city: 'Colombo', country: 'LK' },
      timezone: 'Asia/Colombo',
      seatMap: {
        width: 1000,
        height: 700,
        stage: { x: 350, y: 20, width: 300, height: 60 },
        sections: [
          { kind: 'seated', id: 'front', name: 'Front', x: 100, y: 150, rows: 2, seatsPerRow: 5 },
        ],
      },
    })
  ).venue.id;
  const eventId: string = (
    await api(org, 'post', `/orgs/${orgId}/events`, {
      venueId,
      title: TITLE,
      category: 'music',
      startsAt: inDays(10),
      endsAt: inDays(10, 3),
      currency: 'USD',
      tiers: [{ id: 'front', name: 'Front', price: 5000, sectionIds: ['front'] }],
    })
  ).event.id;
  await api(org, 'post', `/orgs/${orgId}/events/${eventId}/publish`);
  // 10% off for this run's buyer.
  await api(org, 'post', `/orgs/${orgId}/promo-codes`, {
    code: `E2E${run}`,
    kind: 'percent',
    percentBps: 1000,
    maxUses: 1,
  });

  // --- Buyer: register, find the event, pick a seat (UI) -----------------------------
  const buyerContext = await browser.newContext();
  const buyer = await buyerContext.newPage();
  // The deliberately wrong promo code is answered with a 422.
  watchErrors(buyer, errors, [/\/quote\?promoCode=nope$/]);
  await buyer.goto('/register');
  await buyer.getByLabel('Name').fill('Bea Buyer');
  await buyer.getByLabel('Email').fill(`buyer-${run}@example.com`);
  await buyer.getByLabel('Password').fill(PASSWORD);
  await buyer.getByRole('button', { name: 'Create account' }).click();
  await expect(buyer.getByRole('link', { name: 'My tickets', exact: true })).toBeVisible();

  // Buying needs a confirmed email: open the link from the real verification email.
  await expect(buyer.getByText('Confirm your email address', { exact: true })).toBeVisible();
  await buyer.goto(
    await emailedLink(buyerContext.request, `buyer-${run}@example.com`, /Confirm your email/),
  );
  await expect(buyer.getByText(`buyer-${run}@example.com is confirmed`)).toBeVisible();
  // The one-time token doesn't stay in the address bar.
  expect(buyer.url()).not.toContain('token=');
  await expect(buyer.getByText('Confirm your email address', { exact: true })).toBeHidden();

  await buyer.goto('/events');
  await buyer.getByLabel('Search').fill(run);
  await buyer.getByRole('button', { name: 'Search' }).click();
  await buyer.getByRole('link', { name: TITLE }).click();
  await expect(buyer.getByRole('heading', { name: 'Choose your seats' })).toBeVisible();
  await expect(buyer.getByText('Live', { exact: true })).toBeVisible();

  // A second visitor (signed out) watches the same seat map.
  const viewerContext = await browser.newContext();
  const viewer = await viewerContext.newPage();
  watchErrors(viewer, errors);
  await viewer.goto(`/events/${eventId}`);
  await expect(viewer.getByText('Live', { exact: true })).toBeVisible();
  const viewerSeat = viewer.locator('[data-seat-id="front/A-1"]');
  await expect(viewerSeat).toHaveClass(/status--available/);

  await buyer.locator('[data-seat-id="front/A-1"]').click();
  await expect(buyer.getByText('Front · Row A, Seat 1')).toBeVisible();
  await expect(viewerSeat).toHaveClass(/status--held/); // pushed live over the socket

  // --- A promo code: rejected when wrong, then applied before checkout ------------------
  await buyer.getByLabel('Promo code').fill('nope');
  await buyer.getByRole('button', { name: 'Apply' }).click();
  await expect(buyer.getByText("That promo code isn't valid")).toBeVisible();
  await buyer.getByLabel('Promo code').fill(`e2e${run}`);
  await buyer.getByRole('button', { name: 'Apply' }).click();
  await expect(buyer.getByText(`Discount (E2E${run.toUpperCase()})`)).toBeVisible();
  await expect(buyer.locator('.price-breakdown')).toContainText('Total$45');

  // --- Checkout and pay (simulated provider in the test stack) -----------------------
  await buyer.getByRole('button', { name: 'Continue to checkout' }).click();
  await expect(buyer.getByRole('heading', { name: 'Checkout' })).toBeVisible();
  await buyer.getByRole('button', { name: /^Pay \$45(\.00)? \(simulated\)$/ }).click();
  await expect(buyer.getByRole('heading', { name: "You're going!" })).toBeVisible();
  await expect(viewerSeat).toHaveClass(/status--sold/);

  // --- The ticket --------------------------------------------------------------------
  await buyer.getByRole('link', { name: 'My tickets', exact: true }).click();
  await buyer.getByRole('link', { name: /Front · Row A, Seat 1/ }).click();
  const qr = buyer.getByRole('img', { name: /^QR code for ticket T-/ });
  await expect(qr).toBeVisible();
  // The QR image actually loads (same-origin, allowed by the CSP).
  await expect
    .poll(() => qr.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  const code = (await buyer.locator('.ticket-code').first().textContent())!.trim();
  expect(code).toMatch(/^T-[2-9A-HJ-NP-Z]{10}$/);

  // --- Door: staff check the ticket in by code (UI) ----------------------------------
  const door = await organizer.newPage();
  watchErrors(door, errors);
  await door.goto(`/orgs/${orgId}/events/${eventId}/check-in`);
  await expect(door.getByRole('heading', { name: 'Check-in' })).toBeVisible();
  await door.getByLabel('Or type a ticket code').fill(code.toLowerCase());
  await door.getByRole('button', { name: 'Check in' }).click();
  const result = door.getByRole('status').filter({ hasText: 'Admit' });
  await expect(result).toContainText('Front · Row A, Seat 1');
  await expect(door.getByRole('progressbar', { name: 'Checked in' })).toHaveAttribute(
    'aria-valuenow',
    '1',
  );

  await door.getByLabel('Or type a ticket code').fill(code);
  await door.getByRole('button', { name: 'Check in' }).click();
  await expect(door.getByRole('status').filter({ hasText: 'Already checked in' })).toBeVisible();

  // The buyer's ticket now shows as used.
  await buyer.reload();
  await expect(buyer.getByText('Used')).toBeVisible();

  expect(errors, errors.join('\n')).toEqual([]);
  await Promise.all([organizer.close(), buyerContext.close(), viewerContext.close()]);
});

test('a forgotten password is reset from the emailed link', async ({ page, request }) => {
  const errors: string[] = [];
  watchErrors(page, errors);
  const email = `forgetful-${run}@example.com`;
  await api(request, 'post', '/auth/register', {
    email,
    name: 'Fran Forgetful',
    password: PASSWORD,
  });

  await page.goto('/login');
  await page.getByRole('link', { name: 'Forgot your password?' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();

  await page.goto(await emailedLink(request, email, /Reset your GatePass password/));
  expect(page.url()).not.toContain('token=');
  await page.getByLabel('New password').fill('a-brand-new-passphrase');
  await page.getByRole('button', { name: 'Set new password' }).click();
  await expect(page.getByRole('heading', { name: 'Password changed' })).toBeVisible();
  // Signed in straight away, and the reset also confirmed the email.
  await expect(page.getByRole('link', { name: /Your account/ })).toBeVisible();
  await expect(page.getByText('Confirm your email address', { exact: true })).toBeHidden();

  // The old password no longer works; the new one does.
  const old = await request.post('/api/v1/auth/login', { data: { email, password: PASSWORD } });
  expect(old.status()).toBe(401);
  const fresh = await request.post('/api/v1/auth/login', {
    data: { email, password: 'a-brand-new-passphrase' },
  });
  expect(fresh.status()).toBe(200);
  expect(errors, errors.join('\n')).toEqual([]);
});

test('an owner connects a payout account', async ({ page }) => {
  const errors: string[] = [];
  watchErrors(page, errors);
  const request = page.context().request;
  const email = `payee-${run}@example.com`;
  await api(request, 'post', '/auth/register', { email, name: 'Pat Payee', password: PASSWORD });
  await verifyByEmail(request, email);
  const orgId: string = (await api(request, 'post', '/orgs', { name: `Payout Org ${run}` })).org.id;

  await page.goto(`/orgs/${orgId}`);
  await page.getByRole('link', { name: 'Payouts' }).click();
  await page.getByLabel('Country of your bank account').selectOption('GB');
  await page.getByRole('button', { name: 'Set up payouts' }).click();
  // The test stack simulates payments, so this stands in for Stripe's form.
  await expect(page.getByRole('heading', { name: 'Payout account set-up' })).toBeVisible();
  await page.getByRole('button', { name: 'Complete set-up' }).click();

  await expect(page.getByText('Welcome back.')).toBeVisible();
  await expect(page.getByText('Ready to sell', { exact: true })).toBeVisible();
  await expect(page.getByText('United Kingdom')).toBeVisible();
  expect(errors, errors.join('\n')).toEqual([]);
});

test('the browser enforces the security headers on the app', async ({ page }) => {
  const res = await page.goto('/');
  const headers = res!.headers();
  // Only meaningful behind nginx (the Docker stack), not the Vite dev server.
  test.skip(!headers['content-security-policy'], 'served without security headers (dev server)');
  expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(headers['content-security-policy']).toContain("script-src 'self' https://js.stripe.com");
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['permissions-policy']).toContain('camera=(self)');

  // An injected inline script is blocked by the policy.
  const violation = page.waitForEvent('console', (m) => /Content Security Policy/i.test(m.text()));
  await page.evaluate(() => {
    const s = document.createElement('script');
    s.textContent = 'window.__pwned = true';
    document.body.appendChild(s);
  });
  await violation;
  expect(
    await page.evaluate(() => (window as unknown as { __pwned?: boolean }).__pwned),
  ).toBeUndefined();
});

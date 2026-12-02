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
function watchErrors(page: Page, errors: string[]) {
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`[console] ${msg.text()}`);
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

  // --- Buyer: register, find the event, pick a seat (UI) -----------------------------
  const buyerContext = await browser.newContext();
  const buyer = await buyerContext.newPage();
  watchErrors(buyer, errors);
  await buyer.goto('/register');
  await buyer.getByLabel('Name').fill('Bea Buyer');
  await buyer.getByLabel('Email').fill(`buyer-${run}@example.com`);
  await buyer.getByLabel('Password').fill(PASSWORD);
  await buyer.getByRole('button', { name: 'Create account' }).click();
  await expect(buyer.getByRole('link', { name: 'My tickets', exact: true })).toBeVisible();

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

  // --- Checkout and pay (simulated provider in the test stack) -----------------------
  await buyer.getByRole('button', { name: 'Continue to checkout' }).click();
  await expect(buyer.getByRole('heading', { name: 'Checkout' })).toBeVisible();
  await buyer.getByRole('button', { name: /^Pay \$50(\.00)? \(simulated\)$/ }).click();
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

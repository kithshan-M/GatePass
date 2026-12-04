import { expect, test, type APIRequestContext } from '@playwright/test';
import { PASSWORD, api, emailedLink, verifyByEmail, watchErrors } from './helpers';

/**
 * Phase 13 in a real browser: door staff keep scanning with no connection
 * (the installable app opens offline and syncs afterwards), and a ticket
 * changes hands with a new QR code.
 */

const run = `${Date.now().toString(36)}d`;
const inDays = (d: number, h = 0) =>
  new Date(Date.now() + d * 86_400_000 + h * 3_600_000).toISOString();

/** A verified organizer with a published event, holding paid tickets for `seats`. */
async function organizerWithTickets(request: APIRequestContext, who: string, seats: string[]) {
  const email = `${who}-${run}@example.com`;
  await api(request, 'post', '/auth/register', { email, name: `Door ${who}`, password: PASSWORD });
  await verifyByEmail(request, email);
  const orgId: string = (await api(request, 'post', '/orgs', { name: `Door Org ${who} ${run}` }))
    .org.id;
  const venueId: string = (
    await api(request, 'post', `/orgs/${orgId}/venues`, {
      name: 'Door Hall',
      address: { line1: '1 Gate Road', city: 'Colombo', country: 'LK' },
      timezone: 'Asia/Colombo',
      seatMap: {
        width: 1000,
        height: 700,
        sections: [
          { kind: 'seated', id: 'front', name: 'Front', x: 100, y: 150, rows: 2, seatsPerRow: 5 },
        ],
      },
    })
  ).venue.id;
  const eventId: string = (
    await api(request, 'post', `/orgs/${orgId}/events`, {
      venueId,
      title: `Door Night ${who} ${run}`,
      category: 'music',
      startsAt: inDays(7),
      endsAt: inDays(7, 3),
      currency: 'USD',
      tiers: [{ id: 'front', name: 'Front', price: 2500, sectionIds: ['front'] }],
    })
  ).event.id;
  await api(request, 'post', `/orgs/${orgId}/events/${eventId}/publish`);

  await api(request, 'post', `/events/${eventId}/hold/seats`, { seatIds: seats });
  const res = await request.post(`/api/v1/events/${eventId}/checkout`, {
    headers: { 'Idempotency-Key': `door-${who}-${run}` },
    data: {},
  });
  expect(res.ok(), await res.text()).toBe(true);
  const { order } = await res.json();
  await api(request, 'post', `/orders/${order.id}/simulate`, { outcome: 'succeed' });
  const { tickets } = (await api(request, 'get', '/tickets')) as {
    tickets: { id: string; code: string; qr: string; eventId: string }[];
  };
  return { orgId, eventId, tickets: tickets.filter((t) => t.eventId === eventId) };
}

test('door staff keep scanning without a connection, and it syncs afterwards', async ({
  page,
  context,
}) => {
  // No error watch here: while offline the browser logs every failed request.
  const { orgId, eventId, tickets } = await organizerWithTickets(context.request, 'staff', [
    'front/A-1',
    'front/A-2',
  ]);
  const checkIn = `/orgs/${orgId}/events/${eventId}/check-in`;

  // Online once: the app installs its service worker and the door list is stored.
  await page.goto(checkIn);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload(); // now served through the service worker, which caches the app
  await expect(page.getByText(/2 tickets on this device/)).toBeVisible();

  // The connection drops. The app still opens, signed in, with the door list.
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Check-in' })).toBeVisible();
  await expect(page.getByText(/2 tickets on this device/)).toBeVisible();

  await page.getByLabel('Or type a ticket code').fill(tickets[0]!.code);
  await page.getByRole('button', { name: 'Check in' }).click();
  await expect(page.getByText('Offline · will sync when back online')).toBeVisible();
  await expect(page.locator('.scan-headline')).toHaveText('Admit');
  await expect(page.getByText('1 scan waiting to sync')).toBeVisible();

  // The same ticket again: refused on the device too.
  await page.getByLabel('Or type a ticket code').fill(tickets[0]!.code);
  await page.getByRole('button', { name: 'Check in' }).click();
  await expect(page.locator('.scan-headline')).toHaveText('Already checked in');

  // Back online: the queue syncs by itself, and the server has the check-in.
  await context.setOffline(false);
  await expect(page.getByText(/waiting to sync/)).toBeHidden({ timeout: 20_000 });
  const overview = await api(context.request, 'get', `${checkIn}`);
  expect(overview.stats).toEqual({ total: 2, checkedIn: 1 });
  await expect(page.getByText('Check these offline admissions:')).toBeHidden();
});

test('a ticket is transferred, and its old QR code stops working', async ({ browser }) => {
  const errors: string[] = [];
  const sender = await browser.newContext();
  const { orgId, eventId, tickets } = await organizerWithTickets(sender.request, 'sender', [
    'front/B-1',
  ]);
  const [ticket] = tickets;

  const friendEmail = `friend-${run}@example.com`;
  const friend = await browser.newContext();
  await api(friend.request, 'post', '/auth/register', {
    email: friendEmail,
    name: 'Fran Friend',
    password: PASSWORD,
  });
  await verifyByEmail(friend.request, friendEmail);

  // The holder sends the ticket from its page.
  const page = await sender.newPage();
  watchErrors(page, errors);
  await page.goto(`/tickets/${ticket!.id}`);
  await page.getByLabel('Their email').fill(friendEmail);
  await page.getByRole('button', { name: 'Send ticket' }).click();
  await expect(page.getByText(`On its way to ${friendEmail}`)).toBeVisible();

  // The friend claims it from the real email.
  const friendPage = await friend.newPage();
  watchErrors(friendPage, errors);
  await friendPage.goto(await emailedLink(friend.request, friendEmail, /sent you a ticket/));
  expect(friendPage.url()).not.toContain('token=');
  await friendPage.getByRole('button', { name: 'Claim ticket' }).click();
  await expect(friendPage.getByText('Fran Friend')).toBeVisible();
  await expect(friendPage.getByRole('img', { name: /^QR code for ticket T-/ })).toBeVisible();

  // At the door, the sender's old code is refused.
  const scan = await api(sender.request, 'post', `/orgs/${orgId}/events/${eventId}/check-in/scan`, {
    qr: ticket!.qr,
  });
  expect(scan.result).toBe('void');
  expect(scan.message).toMatch(/transferred/);

  expect(errors, errors.join('\n')).toEqual([]);
  await Promise.all([sender.close(), friend.close()]);
});

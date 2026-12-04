// k6 load test for the booking path: hold → checkout → pay, many buyers at once.
//
// Run against the isolated test stack with rate limits and email verification
// off (it registers many buyers from one address, and they can't open emails):
//   RATE_LIMITS=false EMAIL_VERIFICATION_REQUIRED=false docker compose -p gatepass-test -f docker-compose.yml -f docker-compose.test.yml --profile full up -d --build --wait
//   docker run --rm -i --network host -v "$PWD/load:/load" grafana/k6:1.8.3 run /load/booking.js
// (On Docker Desktop for Windows/macOS use -e BASE_URL=http://host.docker.internal:8180 instead of --network host.)
//
// Pass/fail: latency thresholds below, and teardown fails the run if any seat
// was sold twice or the sold count doesn't match the tickets issued.
import http from 'k6/http';
import { check, fail, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';
import exec from 'k6/execution';

const BASE = __ENV.BASE_URL || 'http://localhost:8180';
const API = `${BASE}/api/v1`;
const PASSWORD = 'correct-horse-battery';
const ROWS = 10;
const SEATS_PER_ROW = 20;
const STANDING = 300;

const registerLatency = new Trend('booking_register_duration', true);
const holdLatency = new Trend('booking_hold_duration', true);
const checkoutLatency = new Trend('booking_checkout_duration', true);
const payLatency = new Trend('booking_pay_duration', true);
const seatsTaken = new Counter('booking_seat_collisions');
const ordersPaid = new Counter('booking_orders_paid');
const ticketsPaid = new Counter('booking_tickets_paid');

export const options = {
  scenarios: {
    rush: {
      // An on-sale rush: buyers arrive quickly and all want the front rows.
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '20s', target: 150 },
        { duration: '40s', target: 150 },
        { duration: '10s', target: 0 },
      ],
      gracefulRampDown: '10s',
    },
  },
  thresholds: {
    // Collisions (409) are expected answers, not failures.
    http_req_failed: ['rate<0.01'],
    booking_hold_duration: ['p(95)<300'],
    booking_checkout_duration: ['p(95)<800'],
    booking_pay_duration: ['p(95)<800'],
  },
};

const expected = { responseCallback: http.expectedStatuses(200, 201, 409) };

function post(path, body, extra = {}) {
  const res = http.post(`${API}${path}`, JSON.stringify(body ?? {}), {
    headers: { 'Content-Type': 'application/json', ...(extra.headers || {}) },
    ...extra,
  });
  return res;
}

export function setup() {
  const run = Date.now().toString(36);
  const reg = post('/auth/register', {
    email: `load-organizer-${run}@example.com`,
    name: 'Load Organizer',
    password: PASSWORD,
  });
  if (reg.status !== 201) fail(`organizer register: ${reg.status} ${reg.body}`);
  const orgId = post('/orgs', { name: `Load Test ${run}` }).json('org.id');
  const venueId = post(`/orgs/${orgId}/venues`, {
    name: 'Load Arena',
    address: { line1: '1 Load Street', city: 'Colombo', country: 'LK' },
    timezone: 'Asia/Colombo',
    seatMap: {
      width: 1200,
      height: 800,
      stage: { x: 450, y: 20, width: 300, height: 60 },
      sections: [
        {
          kind: 'seated',
          id: 'floor',
          name: 'Floor',
          x: 50,
          y: 120,
          rows: ROWS,
          seatsPerRow: SEATS_PER_ROW,
        },
        {
          kind: 'ga',
          id: 'pit',
          name: 'Pit',
          x: 650,
          y: 120,
          width: 400,
          height: 200,
          capacity: STANDING,
        },
      ],
    },
  }).json('venue.id');
  const start = new Date(Date.now() + 7 * 86400000);
  const eventId = post(`/orgs/${orgId}/events`, {
    venueId,
    title: `Load Test Night ${run}`,
    category: 'music',
    startsAt: start.toISOString(),
    endsAt: new Date(start.getTime() + 3 * 3600000).toISOString(),
    currency: 'USD',
    maxTicketsPerOrder: 4,
    tiers: [
      { id: 'floor', name: 'Floor', price: 5000, sectionIds: ['floor'] },
      { id: 'pit', name: 'Pit', price: 2000, sectionIds: ['pit'] },
    ],
  }).json('event.id');
  const published = post(`/orgs/${orgId}/events/${eventId}/publish`);
  if (published.status !== 200) fail(`publish: ${published.status} ${published.body}`);
  // The organizer's session, so teardown can read the attendee list.
  const jar = http.cookieJar().cookiesForURL(`${API}/orgs`);
  return { run, orgId, eventId, access: jar.gp_access && jar.gp_access[0] };
}

export default function (data) {
  const vu = exec.vu.idInTest;
  const iter = exec.vu.iterationInScenario;
  const ev = `/events/${data.eventId}`;

  // A fresh buyer per iteration (each VU has its own cookie jar).
  http.cookieJar().clear(BASE);
  const reg = post('/auth/register', {
    email: `load-${data.run}-${vu}-${iter}@example.com`,
    name: `Buyer ${vu}-${iter}`,
    password: PASSWORD,
  });
  registerLatency.add(reg.timings.duration);
  if (!check(reg, { registered: (r) => r.status === 201 })) return;

  let held = 0;
  if (Math.random() < 0.7) {
    // Most people want the front rows: maximum contention.
    for (let attempt = 0; attempt < 4 && held === 0; attempt++) {
      const row = String.fromCharCode(
        65 + Math.min(ROWS - 1, Math.floor(Math.random() ** 2 * ROWS)),
      );
      const first = 1 + Math.floor(Math.random() * (SEATS_PER_ROW - 1));
      const seatIds = [`floor/${row}-${first}`, `floor/${row}-${first + 1}`];
      const res = post(`${ev}/hold/seats`, { seatIds }, expected);
      holdLatency.add(res.timings.duration);
      if (res.status === 200) held = seatIds.length;
      else if (res.status === 409) seatsTaken.add(1);
      else check(res, { 'hold ok or taken': () => false });
    }
  } else {
    const res = http.put(`${API}${ev}/hold/standing/pit`, JSON.stringify({ quantity: 2 }), {
      headers: { 'Content-Type': 'application/json' },
      ...expected,
    });
    holdLatency.add(res.timings.duration);
    if (res.status === 200) held = 2;
  }
  if (held === 0) return; // sold out for this buyer

  const checkout = post(
    `${ev}/checkout`,
    {},
    { headers: { 'Idempotency-Key': `load-${data.run}-${vu}-${iter}` }, ...expected },
  );
  checkoutLatency.add(checkout.timings.duration);
  if (!check(checkout, { 'checkout created': (r) => r.status === 201 })) return;

  const pay = post(`/orders/${checkout.json('order.id')}/simulate`, { outcome: 'succeed' });
  payLatency.add(pay.timings.duration);
  if (check(pay, { paid: (r) => r.status === 200 && r.json('order.status') === 'paid' })) {
    ordersPaid.add(1);
    ticketsPaid.add(held);
  }
}

/** Minimal RFC 4180 parser: seat labels like "Floor · Row A, Seat 1" are quoted. */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const endCell = () => {
    row.push(cell);
    cell = '';
  };
  const endRow = () => {
    endCell();
    rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"'; // escaped quote
        i++;
      } else if (c === '"') {
        quoted = false;
      } else {
        cell += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === ',') {
      endCell();
    } else if (c === '\n') {
      endRow();
    } else if (c !== '\r') {
      cell += c;
    }
  }
  if (cell !== '' || row.length > 0) endRow();
  return rows;
}

export function teardown(data) {
  const headers = { Cookie: `gp_access=${data.access}` };
  const base = `${API}/orgs/${data.orgId}/events/${data.eventId}`;
  const BOM = String.fromCharCode(0xfeff);

  // Tickets are issued by the background worker after payment: wait for it.
  let report;
  let tickets = [];
  for (let attempt = 0; attempt < 30; attempt++) {
    report = http.get(`${base}/report`, { headers }).json();
    const csv = http.get(`${base}/attendees.csv`, { headers });
    if (csv.status !== 200) fail(`attendee list: ${csv.status}`);
    const body = csv.body.startsWith(BOM) ? csv.body.slice(1) : csv.body;
    tickets = parseCsv(body).slice(1);
    if (tickets.length === report.totals.ticketsSold) break;
    sleep(1);
  }

  const seat = (t) => t[3];
  const seated = tickets.map(seat).filter((label) => label.includes(', Seat '));
  const standing = tickets.length - seated.length;
  const duplicates = seated.filter((label, i) => seated.indexOf(label) !== i);
  console.log(
    `sold ${report.totals.ticketsSold} tickets in ${report.totals.orders} orders: ` +
      `${seated.length}/${ROWS * SEATS_PER_ROW} seats, ${standing}/${STANDING} standing; ` +
      `${tickets.length} on the attendee list`,
  );
  if (duplicates.length > 0) fail(`DOUBLE-SOLD SEATS: ${duplicates.join(' | ')}`);
  if (seated.length > ROWS * SEATS_PER_ROW)
    fail(`sold ${seated.length} seats, only ${ROWS * SEATS_PER_ROW} exist`);
  if (standing > STANDING) fail(`oversold the standing area: ${standing}`);
  if (report.totals.ticketsSold !== tickets.length) {
    fail(`report says ${report.totals.ticketsSold} sold, attendee list has ${tickets.length}`);
  }
}

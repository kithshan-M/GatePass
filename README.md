# GatePass

GatePass is a multi-tenant event ticketing and booking platform built on the MERN stack. Organizers create events and seat maps, attendees book seats in real time and pay securely, and staff check in guests by scanning QR tickets. Designed with scalable architecture, clean code, Redis, background jobs, Docker, automated testing and CI/CD.

See [docs/ROADMAP.md](docs/ROADMAP.md) for the phased build plan.

## Stack

| Layer    | Tech                                                                                            |
| -------- | ----------------------------------------------------------------------------------------------- |
| API      | Node.js 20, TypeScript, Express 5, Mongoose, ioredis, BullMQ, Socket.IO, Zod, Pino, prom-client |
| Web      | React 19, React Router, Vite, TypeScript                                                        |
| Data     | MongoDB 7, Redis 7                                                                              |
| Tests    | Vitest, Supertest, Testing Library, Playwright (end-to-end), k6 (load)                          |
| Delivery | Docker, Docker Compose, GitHub Actions, GitHub Container Registry                               |

## Repository layout

```
apps/
  api/       Express API (src/, test/, Dockerfile)
  web/       React single-page app (src/, Dockerfile, nginx.conf)
packages/
  seatmap/   Seat map schema, geometry and validation, shared by api and web
e2e/         Playwright end-to-end tests (a real browser against the Docker stack)
load/        k6 load test of the booking path
deploy/      Production Docker Compose + Caddy for a single server
docs/        Roadmap and design notes
```

## Getting started

Requires Node.js 20+ and Docker.

```bash
npm install
cp apps/api/.env.example apps/api/.env

docker compose up -d               # MongoDB :27017, Redis :6380, Mailpit (email inbox) :8025
npm run dev:api                    # http://localhost:4000
npm run dev:web                    # http://localhost:5173 (proxies /api to the API)
```

Or run the whole stack in containers. Stop the `npm run dev:*` servers first, because the containers need ports 4000 and 8080:

```bash
docker compose --profile full up --build   # web on http://localhost:8080, API on :4000
```

## Scripts

| Command             | What it does                                                             |
| ------------------- | ------------------------------------------------------------------------ |
| `npm test`          | Run all workspace tests                                                  |
| `npm run lint`      | ESLint across the repo                                                   |
| `npm run typecheck` | TypeScript checks for all workspaces                                     |
| `npm run build`     | Production builds                                                        |
| `npm run format`    | Format with Prettier                                                     |
| `npm run test:e2e`  | Playwright end-to-end tests (needs a running stack, see [Tests](#tests)) |

## API

All routes are under `/api/v1`. Authentication uses httpOnly cookies: a short-lived access token (`gp_access`, 15 min) and a rotating refresh token (`gp_refresh`, 7 days, sent only to `/api/v1/auth`). Errors always have the shape `{ "error": { "code", "message", "details?", "requestId" } }`.

| Method | Path                                                | Who                    | What                                                                                        |
| ------ | --------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------- |
| POST   | `/auth/register`                                    | anyone                 | Create an account, sign in, and email a verification link                                   |
| POST   | `/auth/login`                                       | anyone                 | Sign in (with two-step sign-in on: `{ twoFactorRequired, challenge }`, no session yet)      |
| POST   | `/auth/login/two-factor`                            | anyone                 | `{ challenge, code }`: an app code or a recovery code finishes signing in                   |
| POST   | `/auth/refresh`                                     | signed in              | Rotate the refresh token, issue a new access token                                          |
| POST   | `/auth/logout`                                      | anyone                 | End this session                                                                            |
| GET    | `/auth/me`                                          | signed in              | Current user and their org memberships                                                      |
| POST   | `/auth/password/forgot`                             | anyone                 | Email a reset link (same answer whether or not the account exists)                          |
| POST   | `/auth/password/reset`                              | anyone                 | New password from a reset link; signs out every device, signs this one in                   |
| POST   | `/auth/password/change`                             | signed in              | Needs the current password; signs out other devices                                         |
| POST   | `/auth/email/verify`                                | anyone                 | Confirm the email from a verification link                                                  |
| POST   | `/auth/email/verify/resend`                         | signed in              | Send the verification link again                                                            |
| POST   | `/auth/email/change`                                | signed in              | Needs the password; emails a confirmation link to the new address                           |
| POST   | `/auth/email/change/confirm`                        | anyone                 | Switch to the new address from that link                                                    |
| POST   | `/auth/logout-everywhere`                           | signed in              | End every session on every device                                                           |
| PATCH  | `/auth/me`                                          | signed in              | Save the web app's language (`{ locale: "en" \| "si" \| "ta" \| null }`)                    |
| GET    | `/auth/two-factor`                                  | signed in              | Two-step sign-in on or off, recovery codes left                                             |
| POST   | `/auth/two-factor/setup`                            | signed in              | Needs the password; a new authenticator key with its QR code                                |
| POST   | `/auth/two-factor/enable`                           | signed in              | The first code from the app turns it on; returns 10 recovery codes, signs out other devices |
| POST   | `/auth/two-factor/disable`                          | signed in              | Needs the password and a code                                                               |
| POST   | `/auth/two-factor/recovery-codes`                   | signed in              | Needs the password and a code; new codes replace the old                                    |
| GET    | `/auth/account/export`                              | signed in              | Everything held about the account, as a JSON download                                       |
| GET    | `/auth/account/deletion`                            | signed in              | What blocks deleting the account, and upcoming tickets that would be lost                   |
| POST   | `/auth/account/delete`                              | signed in              | Needs the password (and a code with two-step sign-in on); deletes the account               |
| POST   | `/orgs`                                             | verified               | Create an org (you become its owner)                                                        |
| GET    | `/orgs/:orgId`                                      | staff+                 | Org details and your role                                                                   |
| PATCH  | `/orgs/:orgId`                                      | admin+                 | Rename the org; owners also set `requireTwoFactor`                                          |
| GET    | `/orgs/:orgId/audit?action=&before=&limit=`         | admin+                 | The audit log, newest first                                                                 |
| GET    | `/orgs/:orgId/members`                              | admin+                 | List members                                                                                |
| POST   | `/orgs/:orgId/members`                              | admin+                 | Add an existing user by email                                                               |
| PATCH  | `/orgs/:orgId/members/:userId`                      | admin+                 | Change a role (only owners manage owners)                                                   |
| DELETE | `/orgs/:orgId/members/:userId`                      | staff+ (self) / admin+ | Leave, or remove a member                                                                   |
| GET    | `/orgs/:orgId/venues`                               | staff+                 | List venues with capacity summaries                                                         |
| POST   | `/orgs/:orgId/venues`                               | admin+                 | Create a venue (optionally with a seat map)                                                 |
| GET    | `/orgs/:orgId/venues/:venueId`                      | staff+                 | Venue with its full seat map                                                                |
| PATCH  | `/orgs/:orgId/venues/:venueId`                      | admin+                 | Update name, address or time zone                                                           |
| PUT    | `/orgs/:orgId/venues/:venueId/seat-map`             | admin+                 | Replace the seat map; send `expectedVersion`, 409 if someone saved first                    |
| DELETE | `/orgs/:orgId/venues/:venueId`                      | admin+                 | Delete a venue (refused while it has events)                                                |
| GET    | `/orgs/:orgId/events?status=`                       | staff+                 | List the org's events                                                                       |
| POST   | `/orgs/:orgId/events`                               | admin+                 | Create a draft (copies the venue's seat map)                                                |
| GET    | `/orgs/:orgId/events/:eventId`                      | staff+                 | Event with tiers, seat map and `publishIssues`                                              |
| PATCH  | `/orgs/:orgId/events/:eventId`                      | admin+                 | Edit; tiers and currency lock once published                                                |
| POST   | `/orgs/:orgId/events/:eventId/sync-seat-map`        | admin+                 | Re-copy the venue's seat map into a draft                                                   |
| POST   | `/orgs/:orgId/events/:eventId/publish`              | admin+                 | Publish (422 with the reasons if not ready)                                                 |
| POST   | `/orgs/:orgId/events/:eventId/cancel`               | admin+                 | Cancel a published event (`reason` required)                                                |
| DELETE | `/orgs/:orgId/events/:eventId`                      | admin+                 | Delete a draft                                                                              |
| GET    | `/events?q=&category=&city=&from=&to=&page=&limit=` | anyone                 | Public catalog of upcoming published events                                                 |
| GET    | `/events/:eventId`                                  | anyone                 | Public event page (published or cancelled)                                                  |
| GET    | `/events/:eventId/seats`                            | anyone                 | Live seat state: held and sold seats, standing places left                                  |
| GET    | `/events/:eventId/hold`                             | signed in              | Your held seats, priced, with `expiresAt`                                                   |
| POST   | `/events/:eventId/hold/seats`                       | signed in              | Hold seats, all or nothing (`SEATS_UNAVAILABLE`, `HOLD_LIMIT`, `NOT_ON_SALE`)               |
| POST   | `/events/:eventId/hold/seats/release`               | signed in              | Release some of your seats                                                                  |
| PUT    | `/events/:eventId/hold/standing/:sectionId`         | signed in              | Set how many standing tickets you hold                                                      |
| DELETE | `/events/:eventId/hold`                             | signed in              | Release everything you hold                                                                 |
| POST   | `/events/:eventId/checkout`                         | verified               | Turn your hold into an order awaiting payment (`Idempotency-Key` header required)           |
| GET    | `/orders`                                           | signed in              | Your orders                                                                                 |
| GET    | `/orders/:orderId`                                  | signed in              | One order; while pending, also checks the payment with the provider                         |
| POST   | `/orders/:orderId/cancel`                           | signed in              | Abandon an unpaid order                                                                     |
| POST   | `/orders/:orderId/simulate`                         | signed in              | Simulated payments only: `{ "outcome": "succeed" \| "decline" }`                            |
| GET    | `/payments/config`                                  | anyone                 | Which payment provider the browser should load                                              |
| POST   | `/payments/webhook`                                 | Stripe                 | Signed Stripe webhooks (`payment_intent.succeeded` / `payment_failed`)                      |

Health checks (outside `/api/v1`):

- `GET /health/live` — process is running
- `GET /health/ready` — MongoDB and Redis are reachable (503 otherwise)

### Accounts

- **Email verification.** Signing up emails a confirmation link. Until it's opened, the user can browse and pick seats but not check out or create an organization: those answer `403 EMAIL_NOT_VERIFIED` ("verified" above), and the web app shows a banner with a resend button. Accounts created before verification existed count as verified (a one-time migration at startup). `EMAIL_VERIFICATION_REQUIRED=false` turns the requirement off, for isolated load tests only.
- **Forgotten password.** "Forgot your password?" emails a link that works once, for 1 hour. The request always gets the same answer, so it can't be used to discover who has an account. Resetting signs out every device and confirms the email (the link proved access to the inbox).
- **Account page** (`/account`): change the password (needs the current one; other devices are signed out), change the email (needs the password; the new address must confirm from its inbox, and the old address is told), and sign out everywhere.
- **Links** carry a 256-bit random token after `#`, so it never reaches server logs or `Referer` headers, and the web app removes it from the address bar on arrival. Only a SHA-256 hash is stored. Each link works once, and asking for a new one cancels the previous. Verification links last 48 hours, email-change links 24 hours.
- **Security notices** go to the account's address whenever its password or email changes.
- **Rate limits:** reset requests are capped per address and per targeted account (3 an hour), so nobody can flood an inbox; password and email changes are capped per user, so a stolen session can't be used to guess the password.
- Signing out (anywhere) revokes refresh tokens at once. An access token already issued keeps working until it expires, at most 15 minutes.

Locally every email lands in Mailpit: http://localhost:8025.

### Two-step sign-in, audit log, your data and languages

- **Two-step sign-in** (`/account`). Any account can add an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…): turning it on needs the password, then the first 6-digit code from the app, which proves the app holds the key. Signing in then takes the password and a code. The password alone only earns a challenge that lasts 5 minutes and allows 5 tries; the code turns it into a session.
  - Each code works once (the last accepted 30-second step is stored), and one step of clock drift either way is allowed.
  - **Recovery codes:** 10 single-use codes, shown once, stored only as hashes. Using one emails a notice with how many are left. New codes need the password and a code.
  - Turning it on signs out every other device. A password-reset link never gets past the second step: it sets the password, then they sign in with it and a code.
  - The authenticator key is stored encrypted (AES-256-GCM) with `DATA_ENCRYPTION_KEY`. Without that setting, a key is derived from `JWT_ACCESS_SECRET`, so rotating that secret would make every stored key unreadable (only recovery codes would still work). Set `DATA_ENCRYPTION_KEY` in production and keep it stable.
- **Requiring it in an organization.** An owner who uses two-step sign-in can require it for every owner and admin (Security, on the organization page). Until they turn it on, those people can only do what staff can (such as check-in): routes that need more answer `403 TWO_FACTOR_REQUIRED`, and the page tells them why. The member list shows who has it on. Staff are not affected.
- **Audit log** (`/orgs/:orgId/audit`, admins and owners). Records refunds (amount, tickets, reason), event cancellations, members added or removed, role changes, people leaving, renames and the two-step rule: who did it, when, and from which address. Entries can't be edited or deleted through the API. People are stored by id and named when the log is read, so a deleted account shows as "Deleted user" everywhere. Refunds that run on their own after a cancellation aren't separate entries: the cancellation is.
- **Your data.** "Download your data" on the account page returns everything held about the account as JSON: profile, memberships, orders, tickets, transfers and sign-in sessions. Secrets (password hash, two-step key, recovery codes, payment internals) are never included.
- **Deleting an account** needs the password, and a code when two-step sign-in is on. It removes the name, email, password, two-step keys, sessions, links and memberships, takes the name off their tickets, and cancels tickets they were sending. Orders stay, because organizers must keep sales records for tax; an order holds no personal details, only the id of an account that now has none. The email address becomes free to sign up again. It is refused while they are the only owner of an organization (make someone else an owner first), and the page warns about tickets for upcoming events.
- **Languages.** The web app is in English, Sinhala (සිංහල) and Tamil (தமிழ்), picked from the header. A choice is remembered in the browser and, when signed in, saved to the account so it follows them to other devices; otherwise the browser's language decides. Dates, numbers and prices follow the language. Translated: sign-in and account pages, event browsing, tickets and orders. Still in English: checkout and payment, organizer tools, and emails. Messages live in [apps/web/src/i18n](apps/web/src/i18n); a test checks every language has every message with the same placeholders. The Sinhala and Tamil text should be reviewed by a native speaker before launch.

### Roles and tenancy

An organization is a tenant. A user can belong to many organizations with a different role in each:

- **owner** — everything, including managing other owners
- **admin** — manage the org and non-owner members (and, in later phases, venues and events)
- **staff** — day-of-event work such as check-in

An org always keeps at least one owner. Non-members get `404` for an org's routes so org ids can't be probed.
Tenant-owned models use the `tenantScoped` plugin ([apps/api/src/lib/tenantScope.ts](apps/api/src/lib/tenantScope.ts)), which rejects any query that doesn't filter by `orgId`.

### Seat maps

A seat map is stored as section definitions, not individual seats. A seated section is a grid (`rows` × `seatsPerRow`, row-label style, numbering direction) plus its exceptions (`removedSeats`, `accessibleSeats`). A general-admission section is an area with a `capacity`.

`@gatepass/seatmap` expands sections into seats and enforces the layout rules: unique ids and names, everything inside the canvas, no overlaps with each other or the stage, and at most 50,000 seats. The API validates every save with it, and the web editor uses the same code for live feedback.

Every seat has a stable id, `<sectionId>/<row>-<number>` (e.g. `stalls/B-12`). Section ids never change once created, so seat ids stay valid when a section is renamed.

The shared package compiles to `packages/seatmap/dist`, which `npm install` builds automatically. If you change it while the dev servers are running, also run `npm run dev -w @gatepass/seatmap` to rebuild on save.

### Events

Only `draft`, `published` and `cancelled` are stored. The phase people see is derived from the clock: a published event is _announced_ until sales open, then _on sale_, then _sales closed_ when sales end (by default when it starts), then _ended_. Nothing has to flip statuses on a schedule.

- Each event keeps its own copy of the venue seat map. Drafts can re-copy it after venue edits; once published it is frozen, so changing a venue never changes seats already on sale.
- Ticket tiers price whole sections. To publish, every section must be in exactly one tier. Prices are integers in the currency's minor unit (cents), as payment providers expect.
- The API computes what still blocks publishing (`publishIssues`), and the web app shows that list as a checklist.
- Times are stored in UTC and entered and displayed in the venue's time zone.
- The catalog is cross-tenant by design: it opts out of the tenant guard explicitly and only ever returns published events. Search uses a MongoDB text index, so it matches whole words (with stemming), not prefixes.

### Seat holds and live updates

Picking a seat puts a short **hold** on it in Redis, so two people can never buy the same seat.

- Every hold operation is a single Lua script, so it is atomic: if two shoppers click the same seat at the same instant, exactly one gets it. Holding several seats is all or nothing.
- Each shopper gets one timer per event (`HOLD_TTL_SECONDS`, default 10 minutes), started by their first pick and never extended. When it runs out, everything they hold is released.
- Expiry is enforced twice: every script first releases expired holds itself, and a sweeper (every 2 seconds, safe to run on every API instance) releases them proactively so viewers find out promptly.
- The per-order limit (`maxTicketsPerOrder`) counts seats and standing tickets together. Standing areas are held by quantity and can never exceed their capacity.
- Socket.IO only **pushes**. Viewers emit `event:watch` with an event id and get the current state back, then `seats:changed` messages (`held`, `released`, standing places left). Holding and releasing always go through the REST API above. The Redis adapter relays broadcasts between API instances.
- Viewers never learn who holds a seat, only that it is taken.

Hold tests run against a real Redis (default `redis://localhost:6380`, override with `TEST_REDIS_URL`), using their own key prefix and deleting only their own keys. Start it with `docker compose up -d` before `npm test`.

### Checkout and payments

Checkout turns the shopper's hold into an **order**, and payment turns the order's seats into **sold** seats.

```
pending_payment ──paid──▶ paid
   ├──expiry────▶ expired     a payment that succeeds anyway still completes the
   └──buyer─────▶ cancelled   order if the seats are free; otherwise it is refunded
                                ──▶ failed
```

- **Idempotent checkout.** The browser sends an `Idempotency-Key`; retrying returns the same order, even when two requests race. A new checkout for the same event replaces the buyer's unpaid one.
- **No overselling at payment time.** One atomic Redis script sells the order's seats if the buyer still holds them or nobody does, and fails, changing nothing, if anyone else holds or bought them. A failed paid order is refunded automatically. Starting checkout extends the hold once (`CHECKOUT_GRACE_SECONDS`, default 5 minutes), so this is rare.
- **Every transition is conditional on the current status**, and commits are idempotent per order, so duplicate webhooks or an expiry racing a payment can't apply twice.
- **Webhooks only verify and enqueue.** BullMQ processes each provider event once (job id = event id) with retries. While the checkout page waits, `GET /orders/:id` also asks the provider directly, so a missed webhook can't strand a paid order.
- Prices come from the hold, frozen on the order. Totals are in the currency's minor unit, as Stripe expects. There are no fees yet.

**Payment providers.** With no Stripe keys, payments are **simulated**: the checkout page shows "Pay (simulated)" and "Simulate a declined card" instead of a card form, and no money moves. The API refuses to start with simulated payments in production unless `ALLOW_SIMULATED_PAYMENTS=true`, which only the local Docker stack sets.

To use **Stripe test mode**, set these in `apps/api/.env` and restart the API:

```bash
STRIPE_SECRET_KEY=sk_test_...        # dashboard.stripe.com/test/apikeys
STRIPE_PUBLISHABLE_KEY=pk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...      # printed by the command below
stripe listen --forward-to localhost:4000/api/v1/payments/webhook
```

Card numbers such as `4242 4242 4242 4242` (success) and `4000 0000 0000 0002` (declined) work in test mode.

### Background jobs

BullMQ queues in Redis (`gp:bull:*`):

| Queue           | Job             | What it does                                         |
| --------------- | --------------- | ---------------------------------------------------- |
| `orders`        | `payment`       | Process a verified payment webhook (once per event)  |
| `orders`        | `expire`        | Expire an order still unpaid when its window ends    |
| `orders`        | `issue-tickets` | Issue a paid order's tickets, then queue the email   |
| `notifications` | `email-tickets` | Email an order's tickets (once; resends on request)  |
| `maintenance`   | `sweep-holds`   | Job scheduler, every 2 s: release expired seat holds |

By default the API process runs the workers (`RUN_WORKERS=true`). To scale them separately, run `npm run start:worker -w @gatepass/api` (or `dev:worker`) and set `RUN_WORKERS=false` on the API. The full Docker stack does exactly this, with a `worker` container.

### Tickets

When an order is paid, a job issues its **tickets**: one per seat, and one per standing place. Then a second job emails them.

- **Issuing is idempotent.** A unique index on (order, line) means retries and concurrent runs never duplicate a ticket. If the job hasn't run when the buyer opens their tickets, the API issues them (and queues the email) on the spot.
- **QR codes are signed.** Each holds `GP1.<ticketId>.<signature>`: an HMAC-SHA256 over the version and id with `TICKET_SIGNING_SECRET`, truncated to 128 bits. Forgeries and garbage are rejected without a database lookup, and knowing a ticket id isn't enough to make a valid code. Keep the secret stable: changing it invalidates every issued ticket. Each ticket also has a short code (e.g. `T-7KQ2M9XD3P`) that staff can type in.
- **Email** (`SMTP_URL`, `MAIL_FROM`) sends one message per order, with each QR as an inline PNG (mail clients block `data:` URLs and SVG). Event details come from users, so they are HTML-escaped. Times are in the venue's time zone. The first email is sent at most once; buyers can ask for it again, at most once a minute per order. Links point at `APP_URL`.
- **Locally, [Mailpit](https://mailpit.axllent.org/) catches all email** (it starts with `docker compose up -d`): read it at http://localhost:8025. Without `SMTP_URL`, emails are only logged, which isn't allowed in production.

| Method | Path                              | Who       | What                                                       |
| ------ | --------------------------------- | --------- | ---------------------------------------------------------- |
| GET    | `/tickets?orderId=`               | signed in | Your tickets (optionally one order's), soonest event first |
| GET    | `/tickets/:ticketId`              | signed in | One ticket with its QR payload                             |
| GET    | `/tickets/:ticketId/qr.svg`       | signed in | The QR code image                                          |
| POST   | `/orders/:orderId/resend-tickets` | signed in | Email the tickets again (once a minute)                    |

### Check-in

Any member of the organization (staff, admin or owner) can open **Check-in** on a published event and scan tickets with the device camera, or type a ticket's code.

- **The signature is checked first.** Forged codes and random QR codes are rejected without a database lookup.
- **Admission is one conditional update:** "mark checked in if this ticket is valid, for this event, and not checked in yet". If two doors scan the same ticket at the same instant, exactly one admits it; the other sees _already checked in_, with when and by whom.
- **Every outcome is a result, not an error:** `admitted`, `already_checked_in`, `void`, `wrong_event`, `not_found` or `invalid`. Tickets from other organizations are simply `not_found`, revealing nothing. Every scan is logged.
- **Admins can undo a check-in** made by mistake.
- **Live counts:** staff screens join a Socket.IO room (`checkin:watch`), authenticated by the same access-token cookie as the API, with organization membership checked on every watch. Each admission or undo pushes the new counts and the scan to every door.
- **The camera needs https or localhost.** On a phone on your local network (`http://192.168.x.x`), browsers block the camera: use a tunnel with https, or type codes instead.

| Method | Path                                                   | Who    | What                                      |
| ------ | ------------------------------------------------------ | ------ | ----------------------------------------- |
| GET    | `/orgs/:orgId/events/:eventId/check-in`                | staff+ | Counts and the 20 most recent scans       |
| POST   | `/orgs/:orgId/events/:eventId/check-in/scan`           | staff+ | `{ "qr": "GP1…" }` or `{ "code": "T-…" }` |
| POST   | `/orgs/:orgId/events/:eventId/check-in/:ticketId/undo` | admin+ | Reverse a check-in                        |

### Reports and refunds

Admins and owners get a **Reports** tab: every event's sales, revenue and check-in rate, and per event a report with tickets sold per day, a meter per tier, check-ins per 15 minutes, and the order list.

- **Revenue counts paid orders; refunds are reported separately.** Days are the venue's calendar days. Revenue is never added across currencies: an organization selling in LKR and USD sees one figure per currency.
- **The order list** filters by status and searches buyer name, email or order reference. Search text is matched literally, never as a pattern.
- **The attendee list** downloads as CSV (UTF-8 with a byte-order mark for Excel). Cells starting with `=`, `+`, `-` or `@` are prefixed with `'`, so a buyer named `=HYPERLINK(...)` can't run a formula in the organizer's spreadsheet.
- **Refunding an order** (in full) returns the money through the payment provider, voids the tickets, puts the seats back on sale (live), and emails the buyer the reason. The order is claimed first, so two refunds can't run at once. It only becomes `refunded` after the provider confirms, so a provider failure leaves it paid and retryable. Orders whose tickets were already used at the door can't be refunded.
- **Cancelling an event** queues a job that refunds every paid order (used tickets included: the event isn't happening) and cancels unpaid ones. It is idempotent, so retries skip orders already refunded.

| Method | Path                                                   | Who    | What                                        |
| ------ | ------------------------------------------------------ | ------ | ------------------------------------------- |
| GET    | `/orgs/:orgId/reports`                                 | admin+ | Every event's headline numbers              |
| GET    | `/orgs/:orgId/events/:eventId/report`                  | admin+ | Sales, tiers, sales per day, check-ins      |
| GET    | `/orgs/:orgId/events/:eventId/orders?status=&q=&page=` | admin+ | The event's orders and buyers               |
| GET    | `/orgs/:orgId/events/:eventId/attendees.csv`           | admin+ | Valid tickets as CSV                        |
| POST   | `/orgs/:orgId/orders/:orderId/refund`                  | admin+ | Refund an order in full (`reason` required) |

### At the door and after purchase

**Offline check-in.** The scanner keeps working when venue Wi-Fi drops:

- **Door list:** while online, the check-in page keeps the event's door list on the device (IndexedDB) and refreshes it every minute. For each ticket it holds a SHA-256 **fingerprint of its QR code**, its manual code and the holder's name; never the QR codes themselves or any signing secret, so a lost phone can't be used to make tickets.
- **Scanning offline:** if the server can't be reached, each scan is decided on the device. A ticket is admitted once, a repeat is refused, and anything not on the list is "not found". The result is marked _Offline_, and admissions queue up.
- **Syncing:** the queue syncs automatically when the connection returns (or on "Sync now"). It's idempotent: every scan has a device-generated id, so a re-sent batch counts once. Tickets are recorded as checked in **at the time they were scanned**.
- **Conflicts:** anything the device let in that the server wouldn't have is listed for staff. For example, a ticket another offline device also admitted (possibly a copy), one refunded meanwhile, or an old code from before a transfer.
- **Installable app:** GatePass installs as a home-screen app (web app manifest and icons). A service worker caches the app's files, so the scanner opens with no connection. Staff stay signed in, because the last confirmed profile is remembered (no tokens are stored). API calls are never cached.

**Ticket transfers.** On a ticket's page, the holder can give it to someone by email:

- The recipient gets a link (valid for a week, or until the event starts) and claims the ticket with an account using that verified address.
- Claiming **re-issues the ticket**: a new QR code (a version is added to the signed code) and a new manual code. The sender's copy, including any wallet pass, stops working at the door ("this code was replaced").
- The sender can cancel until it's claimed and is emailed when it is. Transfers close when the event starts, and used or refunded tickets can't be transferred.
- Refunds still go to the original buyer's payment method.

**Wallet passes.** "Add to Apple Wallet" and "Add to Google Wallet" appear on a ticket once configured. Each pass carries the ticket's current QR code, so it scans at the door like the ticket itself.

| Wallet        | What you need                                                                                                           | Settings                                                                                                                                                   |
| ------------- | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Google Wallet | A [Google Wallet issuer account](https://pay.google.com/business/console) and a service account allowed to issue passes | `GOOGLE_WALLET_ISSUER_ID`, `GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_WALLET_PRIVATE_KEY`                                                              |
| Apple Wallet  | An Apple Developer account: a Pass Type ID certificate and its key, plus Apple's WWDR certificate                       | `APPLE_WALLET_PASS_TYPE_ID`, `APPLE_WALLET_TEAM_ID`, `APPLE_WALLET_CERT`, `APPLE_WALLET_KEY` (and `APPLE_WALLET_KEY_PASSPHRASE`), `APPLE_WALLET_WWDR_CERT` |

PEM values can be given on one line with `\n` for line breaks. Each wallet needs all of its settings; the API refuses to start with only some of them.

| Method | Path                                              | Who       | What                                          |
| ------ | ------------------------------------------------- | --------- | --------------------------------------------- |
| GET    | `/orgs/:orgId/events/:eventId/check-in/door-list` | staff+    | Every valid ticket, for scanning offline      |
| POST   | `/orgs/:orgId/events/:eventId/check-in/sync`      | staff+    | Scans made offline (`{ scans }`, idempotent)  |
| GET    | `/tickets/:ticketId/transfer`                     | holder    | The ticket's pending transfer, or null        |
| POST   | `/tickets/:ticketId/transfer`                     | holder    | Send it to `{ email }`                        |
| DELETE | `/tickets/:ticketId/transfer`                     | holder    | Cancel before it's claimed                    |
| POST   | `/transfers/preview`                              | anyone    | What a claim link offers (`{ token }`)        |
| POST   | `/transfers/claim`                                | recipient | Take the ticket (`{ token }`)                 |
| GET    | `/wallet`                                         | anyone    | Which wallets are set up                      |
| GET    | `/tickets/:ticketId/google-wallet`                | holder    | `{ url }` to save the ticket to Google Wallet |
| GET    | `/tickets/:ticketId/wallet.pkpass`                | holder    | The ticket as an Apple Wallet pass            |

### Pricing, promo codes and partial refunds

**How an order is priced** ([pricing.ts](apps/api/src/modules/orders/pricing.ts)), frozen at checkout and shown to the buyer before they pay:

```
  ticket prices      each ticket's tier price, or its early-bird price until the cutoff
− discount           promo code; on ticket prices only, never below zero
+ booking fees       per paid ticket, set per event (the organizer's money)
= taxable amount
+ tax                set per event (name and rate); only added when prices exclude it
= total
```

The total is split across the tickets, so each ticket knows exactly what it cost (fees, discount and tax included), and the shares always add up to the total.

- **Early bird:** a tier can have a lower price until a cutoff, which must be before the event starts. The catalog, event page and seat picker show the current price, with the regular one struck through.
- **Booking fee and tax** are set with the tiers, in the event's Tickets section. Like prices, they lock once the event is published.
- **Promo codes** (Organization → **Promo codes**, admins and owners):
  - **Discount:** a percentage, or a fixed amount in one currency.
  - **Scope and limits:** every event or chosen ones, an optional maximum number of uses, and optional start and end dates.
  - **For buyers:** they apply a code before checkout and see the new total straight away. Codes that don't work say why: not valid, expired, used up, or not for this event.
  - **Counting uses:** a use is taken atomically at checkout, so a "first 100" code can't go over, and given back if the order expires, is cancelled or fails.
  - **Changing codes:** used codes can be switched off but not deleted.
  - **Rate limit:** quotes are limited per user, so codes can't be guessed by brute force.
- **Partial refunds:** in the event report, **Refund…** lists the order's tickets with what each returns. Tickets already used at the door, or already refunded, can't be picked.
  - Refunded tickets are voided and go back on sale, and the buyer is emailed the amount.
  - The order stays paid until its last ticket is refunded.
  - With Stripe, the refunded share and the matching part of the platform fee come back out of the organizer's account.
  - Each refund's id depends on its tickets, so a retried refund reuses the payment provider's idempotency key and can't pay out twice.
- **Reports and earnings** count revenue after refunds, partial ones included.

| Method | Path                                  | Who       | What                                                     |
| ------ | ------------------------------------- | --------- | -------------------------------------------------------- |
| GET    | `/events/:eventId/quote?promoCode=`   | signed in | What your held seats cost: discount, fees, tax, total    |
| POST   | `/events/:eventId/checkout`           | verified  | As before, with an optional `{ "promoCode": "EARLY10" }` |
| GET    | `/orgs/:orgId/promo-codes`            | admin+    | Every code, with its uses                                |
| POST   | `/orgs/:orgId/promo-codes`            | admin+    | Create a code (`percentBps`, or `amount` + `currency`)   |
| PATCH  | `/orgs/:orgId/promo-codes/:promoId`   | admin+    | Change limits, dates or events, or switch it off/on      |
| DELETE | `/orgs/:orgId/promo-codes/:promoId`   | admin+    | Delete a code that was never used                        |
| GET    | `/orgs/:orgId/orders/:orderId`        | admin+    | An order's tickets with each one's refundable amount     |
| POST   | `/orgs/:orgId/orders/:orderId/refund` | admin+    | Refund `ticketIds`, or everything not yet refunded       |

### Organizer payouts

How organizers get their money depends on the payment provider:

- **Stripe:** each organization connects its own payout account (below), and Stripe sends each order's share there.
- **PayHere:** GatePass receives every payment and pays organizers by bank transfer (see [PayHere (Sri Lanka)](#payhere-sri-lanka)).

With Stripe, each organization connects a payout account (Organization → **Payouts**), and the money from its ticket sales goes there.

- **How the money moves: Stripe Connect destination charges.** The buyer pays the platform; when the payment succeeds, Stripe transfers the organizer's share to their Express account automatically, and pays it out to their bank on their payout schedule. The buyer's flow is unchanged (same PaymentIntent, same webhooks).
- **Platform fee:** `PLATFORM_FEE_BPS` (basis points: 250 = 2.5%) of each paid order is kept from the organizer's share. With destination charges **the platform pays Stripe's processing fees**, so set the fee to at least cover them. Default 0.
- **Refunds come out of the organizer's account:** the transfer is reversed and the platform fee returned, so the buyer gets everything back.
- **Onboarding is hosted by Stripe** (identity checks, bank details): GatePass never sees them. Only owners can set up payouts or open the Stripe dashboard; admins can see the status. Stripe Connect pays out in about 45 countries, listed in [payouts.routes.ts](apps/api/src/modules/payouts/payouts.routes.ts). **Sri Lanka is not one of them**: use [PayHere](#payhere-sri-lanka) there.
- **Required with real money.** With Stripe, a paid event can't be published, and checkout answers `409 PAYOUTS_NOT_READY`, until the organization's account can receive transfers. Free events never need one.
- **With simulated payments** payouts are optional (existing data keeps working), and onboarding is a simulated page with "Complete set-up" and "Leave it unfinished", so the whole flow can be tried without Stripe.
- **Status** is refreshed whenever the payouts page opens. For instant updates (an account verified, or restricted), add a Connect webhook endpoint in Stripe for events on connected accounts (`account.updated`) pointing at `/api/v1/payments/connect-webhook`, and set `STRIPE_CONNECT_WEBHOOK_SECRET`.
- **The payouts page** shows the set-up status, the Stripe balance and recent payouts, and earnings per currency from GatePass's own orders (sales, refunds, platform fees, what's left). Orders paid before payouts were set up are flagged: the platform holds that money.

| Method | Path                                        | Who    | What                                                           |
| ------ | ------------------------------------------- | ------ | -------------------------------------------------------------- |
| GET    | `/orgs/:orgId/payouts`                      | admin+ | Status, balance, recent payouts, earnings                      |
| POST   | `/orgs/:orgId/payouts/onboarding`           | owner  | Start or continue set-up (`country` the first time): `{ url }` |
| POST   | `/orgs/:orgId/payouts/dashboard`            | owner  | One-time link to the organizer's Stripe dashboard              |
| POST   | `/orgs/:orgId/payouts/simulated-onboarding` | owner  | Simulated payments only: `{ "outcome": "complete"              | "incomplete" }` |
| POST   | `/payments/connect-webhook`                 | Stripe | Signed Connect webhooks (`account.updated`)                    |

### PayHere (Sri Lanka)

Stripe Connect can't pay organizers in Sri Lanka, so GatePass also takes payments through [PayHere](https://www.payhere.lk). PayHere has no split payments, so **GatePass collects every payment and owes each organizer their share**, paid by bank transfer. `PAYMENT_PROVIDER=payhere` (or setting `PAYHERE_MERCHANT_ID` with no Stripe key) turns it on; see the `.env.example` files for every setting.

- **Checkout.** The buyer enters a mobile number (PayHere requires one) and is sent to PayHere's payment page with a form the API signs with the merchant secret, which never reaches the browser. Cards and Sri Lankan wallets are handled there. PayHere takes **LKR and USD** only: events in other currencies can't be published.
- **Payment notifications** arrive at `POST /api/v1/payments/payhere/notify`, form-encoded and signed (`md5sig`). A bad signature or another merchant's id gets `400`. A notification whose amount or currency differs from the order is logged and never fulfils it. Success pays the order and issues tickets; a decline leaves the order open to try again; a chargeback marks the order for review (`payment.chargedBackAt`) and takes it out of the organizer's balance. PayHere can't reach `localhost`: test from a laptop through a tunnel and `PAYHERE_NOTIFY_URL`.
- **Late or lost notifications:** the order page asks PayHere's Retrieval API, at most once every 15 seconds per order (the Merchant API allows 20 requests per 10 seconds).
- **Refunds** (whole or partial) use the Merchant API with the order's PayHere payment. A partial refund PayHere confirmed is remembered, so retrying the same refund never sends the money twice. Live Merchant API calls need the server's IP address whitelisted by PayHere support.
- **The ledger.** Each paid order owes the organizer what the buyer paid, less refunds and the platform fee (`PLATFORM_FEE_BPS`, which should cover PayHere's processing fee, since GatePass pays it). Money from an event becomes payable `PAYOUT_DELAY_DAYS` (default 3) after it starts, so refunds before then come out of money GatePass still holds. Refunds after a payout make the balance negative, and the next payout is smaller.
- **Bank details** (Organization → Payouts, owners only): bank, branch, account name and number. The number is stored encrypted with `DATA_ENCRYPTION_KEY`, and organizers only ever see its last four digits. Every change emails **every owner** and is written to the audit log, because a changed bank account is how payouts get stolen. Paid events can't be published until bank details are on file.
- **Recording payouts** (`/admin/payouts`, for the people in `PLATFORM_ADMIN_EMAILS` who have confirmed that address; everyone else gets `404`): it lists every organization owed money with its full bank details. Make the transfer from GatePass's bank first, then record it with the bank's reference. A payout can't exceed what is payable. The organization's owners are emailed, and it appears in their audit log.
- **Demo sites:** `DEMO_MODE=true` puts a banner on every page saying payments are test-only, with PayHere's sandbox test card (Visa 4916 2175 0161 1292, any name, expiry and CVV), and repeats the card on the payment step. Use it with `PAYHERE_ENV=sandbox`. It changes nothing else.
- **Before going live,** check the legal side of holding organizers' money in Sri Lanka (payment facilitation and trust-account rules) with an accountant or lawyer. This is a business decision, not something code settles.

| Method | Path                                | Who            | What                                                 |
| ------ | ----------------------------------- | -------------- | ---------------------------------------------------- |
| POST   | `/orders/:orderId/hosted-checkout`  | buyer          | `{ phone }`: the signed form to post to PayHere      |
| POST   | `/payments/payhere/notify`          | PayHere        | Signed payment notifications                         |
| PUT    | `/orgs/:orgId/payouts/bank-account` | owner          | Where GatePass sends the organizer's money           |
| GET    | `/admin/payouts`                    | platform admin | Every organization's balance and bank details        |
| POST   | `/admin/orgs/:orgId/payouts`        | platform admin | Record a transfer: `{ currency, amount, reference }` |

### Rate limits

Limits are counted in Redis (a sliding window per key), so they hold across every API instance. A refused request gets `429` with a `Retry-After` header and a message saying how long to wait. If Redis is unreachable the limiter lets requests through rather than taking the API down with it.

| Rule                                | Limit                               | Counted per                                                             |
| ----------------------------------- | ----------------------------------- | ----------------------------------------------------------------------- |
| Any API request                     | 1200 / minute                       | IP address                                                              |
| Sign in                             | 30 / 15 min                         | IP address                                                              |
| Sign in                             | 10 / 15 min                         | account (email), so one account can't be guessed at from many addresses |
| Register                            | 10 / hour                           | IP address                                                              |
| Token refresh                       | 120 / 15 min                        | IP address                                                              |
| Event catalog                       | 300 / minute                        | IP address                                                              |
| Seat holds                          | 120 / minute                        | user                                                                    |
| Checkout                            | 20 / minute                         | user                                                                    |
| Payments                            | 30 / minute                         | user                                                                    |
| Check-in scans                      | 600 / minute                        | user                                                                    |
| Password reset requests             | 10 / hour; 3 / hour per account     | IP address; account (email)                                             |
| Reset, verify and confirm links     | 30 / 15 min                         | IP address                                                              |
| Resend verification email           | 5 / hour                            | user                                                                    |
| Password and email changes          | 10 / 15 min                         | user                                                                    |
| Payout set-up and dashboard links   | 20 / 15 min                         | user                                                                    |
| Price quotes (promo code checks)    | 60 / 15 min                         | user                                                                    |
| Ticket transfers                    | 10 / hour                           | user                                                                    |
| Offline sync                        | 600 / minute                        | user                                                                    |
| Two-step sign-in codes              | 30 / 15 min (and 5 per sign-in)     | IP address (and sign-in attempt)                                        |
| Two-step settings, account deletion | 10 / 15 min (with password changes) | user                                                                    |
| Data downloads                      | 5 / hour                            | user                                                                    |
| Bank details changes                | 20 / 15 min (with payout links)     | user                                                                    |
| PayHere checkout forms              | 30 / minute (with payments)         | user                                                                    |

Set `RATE_LIMITS=false` to turn them off (load tests do, since they register thousands of buyers from one address). Behind a reverse proxy the client address comes from `X-Forwarded-For`: `TRUST_PROXY` is the number of proxies in front of the API (`1` for the bundled nginx). Set it too high and clients can fake their address to dodge the limits.

### Security

- **Passwords** are hashed with scrypt at OWASP's cost (N=2^17). That is deliberately slow: one API instance hashes roughly 6 passwords a second, which caps sign-ups and sign-ins per instance during a rush. Scale out API instances for bigger on-sales rather than lowering the cost.
- **Access tokens** are HS256 JWTs signed with synchronous HMAC. WebCrypto (which JWT libraries such as jose use) runs on Node's libuv threadpool, the same four threads that hash passwords; under a burst of sign-ins every seat hold waited seconds to verify its token. Signing inline brought hold latency under load from 8.8 s to 26 ms (p95).
- **Logs** never contain passwords, tokens, cookies, `Set-Cookie` headers, Stripe signatures or payment client secrets (redacted by the logger, covered by a test).
- **Free text** (names, titles, addresses) must be a single line: control characters are rejected.
- **An organization always keeps an owner.** The owner count is updated atomically, so two admins demoting each other at the same moment can't both succeed.
- **The web container** sends a Content-Security-Policy (scripts only from the app and Stripe, no inline scripts, no framing), `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy` (camera only for the app itself, for the check-in scanner) and `Cross-Origin-Opener-Policy`, from [apps/web/security-headers.conf](apps/web/security-headers.conf). Add `Strict-Transport-Security` where TLS terminates.
- **Dependencies** are audited in CI (`npm audit --audit-level=high`).

### Observability

- **Logs** are JSON (pino), one line per request with a request id that is also returned in error bodies.
- **Metrics** in Prometheus format at `GET /metrics`, only when `METRICS_TOKEN` is set, and only with `Authorization: Bearer <token>` (otherwise 404). Scrape the API directly, not through the public web container.

| Metric                                   | What                                                           |
| ---------------------------------------- | -------------------------------------------------------------- |
| `gatepass_http_request_duration_seconds` | Latency by method, route pattern (ids folded) and status class |
| `gatepass_rate_limited_total`            | Refused requests by rule                                       |
| `gatepass_orders_total`                  | Orders by outcome: paid, failed, expired, cancelled, refunded  |
| `gatepass_checkin_scans_total`           | Scans by result: admitted, already checked in, invalid…        |
| `gatepass_queue_jobs`                    | Background jobs by queue and state (waiting, active, failed…)  |
| `gatepass_socket_clients`                | Connected live-update clients                                  |

Plus Node's default process metrics (CPU, memory, event-loop lag, GC).

### Tests

API tests run against an in-memory MongoDB (`mongodb-memory-server`). The first run downloads a MongoDB binary, which can take a few minutes.

**End-to-end tests** run a real browser (Playwright, Chromium) through the whole journey: an organizer publishes an event, a buyer finds it, picks a seat while a second visitor watches it turn held and then sold live, pays, opens the ticket, and staff check it in at the door (a second scan is refused). Any browser error or Content-Security-Policy violation fails the test. They run against an isolated copy of the Docker stack with its own databases, so your development data is never touched:

```bash
docker compose -p gatepass-test -f docker-compose.yml -f docker-compose.test.yml --profile full up -d --build --wait
npx playwright install chromium    # once
npm run test:e2e                   # against http://localhost:8180 (E2E_BASE_URL to change)
docker compose -p gatepass-test -f docker-compose.yml -f docker-compose.test.yml --profile full down -v
```

The suite signs up 8 accounts per run, and sign-up is rate-limited to 10 an hour per address, so against the same stack only one run fits in an hour. To rerun more often, restart the stack (`down -v`, then `up`) or start it with `RATE_LIMITS=false`.

**Load test** ([load/booking.js](load/booking.js), k6): 150 buyers at once, most wanting the same front rows, each registering, holding seats (or standing places), checking out and paying. It fails if p95 latency exceeds 300 ms for holds or 800 ms for checkout and payment, if more than 1% of requests error, or if any seat is sold twice, any area oversold, or the report disagrees with the attendee list. Run it against the isolated stack with rate limits and email verification off (its buyers can't open emails):

```bash
RATE_LIMITS=false EMAIL_VERIFICATION_REQUIRED=false docker compose -p gatepass-test -f docker-compose.yml -f docker-compose.test.yml --profile full up -d --build --wait
docker run --rm -i -e BASE_URL=http://host.docker.internal:8180 -v "$PWD/load:/load" grafana/k6:1.8.3 run /load/booking.js
```

(On Linux use `--network host` and leave `BASE_URL` at its default.) A recent run on a laptop: p95 26 ms to hold seats, 102 ms to check out and 106 ms to pay; 464 tickets sold with 982 seat collisions correctly refused, no seat sold twice.

## Delivery

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs on every pull request and push: dependency audit, formatting, lint, typecheck, unit and integration tests, production builds, a Docker smoke test (health checks and security headers) and the Playwright suite against the Docker stack.

**Images** are published to GitHub Container Registry once all of that passes, for pushes to `main` and version tags:

| Image                                         | Tags                                                                  |
| --------------------------------------------- | --------------------------------------------------------------------- |
| `ghcr.io/<owner>/<repo>-api` (API and worker) | `sha-<commit>`, `main`, `latest`; `1.2.3` and `1.2` from tag `v1.2.3` |
| `ghcr.io/<owner>/<repo>-web`                  | same                                                                  |

Each image carries build provenance and an SBOM.

**Deploying to a server:** [deploy/](deploy/) has a ready-to-use Docker Compose setup for a single server, with Caddy for automatic HTTPS, plus a [step-by-step guide](deploy/README.md) covering first deployment, updates, rollbacks and backups. CI validates those files on every run, and once a server is configured it **deploys every passing push to `main` automatically** over SSH, rolling back by itself if the new build doesn't become healthy ([setup](deploy/README.md#automatic-deploys)).

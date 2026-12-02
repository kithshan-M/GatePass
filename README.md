# GatePass

GatePass is a multi-tenant event ticketing and booking platform built on the MERN stack. Organizers create events and seat maps, attendees book seats in real time and pay securely, and staff check in guests by scanning QR tickets. Designed with scalable architecture, clean code, Redis, background jobs, Docker, automated testing and CI/CD.

See [docs/ROADMAP.md](docs/ROADMAP.md) for the phased build plan.

## Stack

| Layer    | Tech                                                                  |
| -------- | --------------------------------------------------------------------- |
| API      | Node.js 20, TypeScript, Express 5, Mongoose, ioredis, Zod, Pino, jose |
| Web      | React 19, React Router, Vite, TypeScript                              |
| Data     | MongoDB 7, Redis 7                                                    |
| Tests    | Vitest, Supertest, Testing Library                                    |
| Delivery | Docker, Docker Compose, GitHub Actions                                |

## Repository layout

```
apps/
  api/       Express API (src/, test/, Dockerfile)
  web/       React single-page app (src/, Dockerfile, nginx.conf)
packages/
  seatmap/   Seat map schema, geometry and validation, shared by api and web
docs/        Roadmap and design notes
```

## Getting started

Requires Node.js 20+ and Docker.

```bash
npm install
cp apps/api/.env.example apps/api/.env

docker compose up -d               # databases only (MongoDB :27017, Redis :6380)
npm run dev:api                    # http://localhost:4000
npm run dev:web                    # http://localhost:5173 (proxies /api to the API)
```

Or run the whole stack in containers. Stop the `npm run dev:*` servers first, because the containers need ports 4000 and 8080:

```bash
docker compose --profile full up --build   # web on http://localhost:8080, API on :4000
```

## Scripts

| Command             | What it does                         |
| ------------------- | ------------------------------------ |
| `npm test`          | Run all workspace tests              |
| `npm run lint`      | ESLint across the repo               |
| `npm run typecheck` | TypeScript checks for all workspaces |
| `npm run build`     | Production builds                    |
| `npm run format`    | Format with Prettier                 |

## API

All routes are under `/api/v1`. Authentication uses httpOnly cookies: a short-lived access token (`gp_access`, 15 min) and a rotating refresh token (`gp_refresh`, 7 days, sent only to `/api/v1/auth`). Errors always have the shape `{ "error": { "code", "message", "details?", "requestId" } }`.

| Method | Path                                                | Who                    | What                                                                          |
| ------ | --------------------------------------------------- | ---------------------- | ----------------------------------------------------------------------------- |
| POST   | `/auth/register`                                    | anyone                 | Create an account and sign in                                                 |
| POST   | `/auth/login`                                       | anyone                 | Sign in                                                                       |
| POST   | `/auth/refresh`                                     | signed in              | Rotate the refresh token, issue a new access token                            |
| POST   | `/auth/logout`                                      | anyone                 | End this session                                                              |
| GET    | `/auth/me`                                          | signed in              | Current user and their org memberships                                        |
| POST   | `/orgs`                                             | signed in              | Create an org (you become its owner)                                          |
| GET    | `/orgs/:orgId`                                      | staff+                 | Org details and your role                                                     |
| PATCH  | `/orgs/:orgId`                                      | admin+                 | Rename the org                                                                |
| GET    | `/orgs/:orgId/members`                              | admin+                 | List members                                                                  |
| POST   | `/orgs/:orgId/members`                              | admin+                 | Add an existing user by email                                                 |
| PATCH  | `/orgs/:orgId/members/:userId`                      | admin+                 | Change a role (only owners manage owners)                                     |
| DELETE | `/orgs/:orgId/members/:userId`                      | staff+ (self) / admin+ | Leave, or remove a member                                                     |
| GET    | `/orgs/:orgId/venues`                               | staff+                 | List venues with capacity summaries                                           |
| POST   | `/orgs/:orgId/venues`                               | admin+                 | Create a venue (optionally with a seat map)                                   |
| GET    | `/orgs/:orgId/venues/:venueId`                      | staff+                 | Venue with its full seat map                                                  |
| PATCH  | `/orgs/:orgId/venues/:venueId`                      | admin+                 | Update name, address or time zone                                             |
| PUT    | `/orgs/:orgId/venues/:venueId/seat-map`             | admin+                 | Replace the seat map; send `expectedVersion`, 409 if someone saved first      |
| DELETE | `/orgs/:orgId/venues/:venueId`                      | admin+                 | Delete a venue (refused while it has events)                                  |
| GET    | `/orgs/:orgId/events?status=`                       | staff+                 | List the org's events                                                         |
| POST   | `/orgs/:orgId/events`                               | admin+                 | Create a draft (copies the venue's seat map)                                  |
| GET    | `/orgs/:orgId/events/:eventId`                      | staff+                 | Event with tiers, seat map and `publishIssues`                                |
| PATCH  | `/orgs/:orgId/events/:eventId`                      | admin+                 | Edit; tiers and currency lock once published                                  |
| POST   | `/orgs/:orgId/events/:eventId/sync-seat-map`        | admin+                 | Re-copy the venue's seat map into a draft                                     |
| POST   | `/orgs/:orgId/events/:eventId/publish`              | admin+                 | Publish (422 with the reasons if not ready)                                   |
| POST   | `/orgs/:orgId/events/:eventId/cancel`               | admin+                 | Cancel a published event (`reason` required)                                  |
| DELETE | `/orgs/:orgId/events/:eventId`                      | admin+                 | Delete a draft                                                                |
| GET    | `/events?q=&category=&city=&from=&to=&page=&limit=` | anyone                 | Public catalog of upcoming published events                                   |
| GET    | `/events/:eventId`                                  | anyone                 | Public event page (published or cancelled)                                    |
| GET    | `/events/:eventId/seats`                            | anyone                 | Live seat state: held and sold seats, standing places left                    |
| GET    | `/events/:eventId/hold`                             | signed in              | Your held seats, priced, with `expiresAt`                                     |
| POST   | `/events/:eventId/hold/seats`                       | signed in              | Hold seats, all or nothing (`SEATS_UNAVAILABLE`, `HOLD_LIMIT`, `NOT_ON_SALE`) |
| POST   | `/events/:eventId/hold/seats/release`               | signed in              | Release some of your seats                                                    |
| PUT    | `/events/:eventId/hold/standing/:sectionId`         | signed in              | Set how many standing tickets you hold                                        |
| DELETE | `/events/:eventId/hold`                             | signed in              | Release everything you hold                                                   |

Health checks (outside `/api/v1`):

- `GET /health/live` — process is running
- `GET /health/ready` — MongoDB and Redis are reachable (503 otherwise)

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

### Tests

API tests run against an in-memory MongoDB (`mongodb-memory-server`). The first run downloads a MongoDB binary, which can take a few minutes.

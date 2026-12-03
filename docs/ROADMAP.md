# GatePass Roadmap

Each phase ends in a working, tested, mergeable state. Phases build on each other in order.

| #   | Phase                                  | Outcome                                                                                                                                                                                                                        |
| --- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0   | ✅ **Foundation**                      | Monorepo, TypeScript tooling, API skeleton (config, logging, errors, health checks), web skeleton, Docker Compose (Mongo + Redis), tests, CI                                                                                   |
| 1   | ✅ **Auth & multi-tenancy**            | Users, organizations (tenants), memberships with roles (`owner`, `admin`, `staff`), JWT access + rotating refresh tokens, tenant-scoped data access, RBAC middleware                                                           |
| 2   | ✅ **Venues & seat maps**              | Venue model, seat map schema (sections → rows → seats, plus general-admission zones), organizer seat-map editor in the web app                                                                                                 |
| 3   | ✅ **Events & ticket tiers**           | Event lifecycle (`draft → published → on_sale → ended / cancelled`), price tiers mapped to sections, public event catalog with search and pagination                                                                           |
| 4   | ✅ **Real-time seat holds**            | Seat holds in Redis with TTL via atomic Lua scripts, Socket.IO broadcasts of seat state per event, hold expiry, oversell protection                                                                                            |
| 5   | ✅ **Checkout & payments**             | Order state machine, Stripe PaymentIntents, signed webhooks, idempotency keys, BullMQ jobs (release expired holds, finalize orders)                                                                                            |
| 6   | ✅ **Tickets & QR delivery**           | Ticket issuance, signed QR payloads, email delivery job, attendee "My tickets" page                                                                                                                                            |
| 7   | ✅ **Check-in**                        | Staff scanner (camera QR scan in the browser), atomic validation, duplicate-scan protection, live check-in counts                                                                                                              |
| 8   | ✅ **Organizer dashboard**             | Sales, revenue and attendance reports, refunds and cancellations                                                                                                                                                               |
| 9   | ✅ **Hardening & delivery**            | Rate limiting, security review, structured observability, Playwright end-to-end tests, load tests on the booking path, container image publishing / CD                                                                         |
| 10  | ✅ **Account recovery & verification** | Forgot-password flow with single-use expiring reset links, email verification required before buying or creating an organization, sign-out everywhere after a password change, change password and email from account settings |
| 11  | **Organizer payouts**                  | Stripe Connect onboarding per organization, payments routed to the organizer's account, optional platform fee per ticket, payout status on the dashboard, refunds charged to the organizer                                     |
| 12  | **Pricing & selling tools**            | Promo and discount codes (percent or fixed, usage limits, expiry), partial refunds, booking fees and taxes shown at checkout, sales windows (early bird → regular price)                                                       |
| 13  | **Door & ticket experience**           | Offline-capable check-in scanner (installable PWA that syncs later), Apple Wallet and Google Wallet passes, ticket transfer to another person                                                                                  |
| 14  | **Operations & trust**                 | Audit log (refunds, cancellations, role changes), two-factor sign-in for owners and admins, personal data export and account deletion, multiple languages                                                                      |

## Architecture principles

- **Modular monolith** API: one deployable, code split by domain module (`auth`, `orgs`, `venues`, `events`, `bookings`, `payments`, `tickets`, `checkin`). Each module owns its routes, service, model and tests.
- **Tenant isolation** enforced in one place (request context + query scoping), never by convention in individual handlers.
- **Redis** for hot, short-lived state (seat holds, rate limits, sessions-adjacent data) and as the **BullMQ** job backend.
- **MongoDB** as the source of truth; anything in Redis can be rebuilt or expires.
- Configuration validated at startup; the process refuses to boot with bad config.
- Every phase ships with tests that run in CI.

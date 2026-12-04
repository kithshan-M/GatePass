# Deploying GatePass

Runs GatePass on one Linux server with Docker Compose, using the images CI publishes to GitHub Container Registry. Caddy in front provides HTTPS with automatic Let's Encrypt certificates.

```
Internet ──HTTPS──▶ caddy ─┬─ /api, /socket.io, /health ─▶ api
                           └─ everything else ──────────▶ web (React app + security headers)
                    worker   background jobs: tickets, emails, hold expiry, refunds
                    redis    seat holds, job queues, rate limits
                    MongoDB  Atlas (recommended) or the optional mongo container
```

| File           | What it is                                              |
| -------------- | ------------------------------------------------------- |
| `compose.yml`  | The services                                            |
| `Caddyfile`    | HTTPS and routing                                       |
| `.env.example` | Every setting, explained; copy to `.env` and fill it in |

## What you need

- **A server:** 2 CPUs and 4 GB RAM is a good start (each sign-in's password check briefly uses about 128 MB), running Ubuntu 24.04 or similar with Docker installed.
- **A domain name** whose DNS A record points at the server. It must resolve before the first start, or Caddy can't get a certificate.
- **MongoDB:** a [MongoDB Atlas](https://www.mongodb.com/atlas) cluster (it handles backups), or run it on the server by setting `COMPOSE_PROFILES=mongo` in `.env`.
- **An SMTP provider** for ticket emails. The API refuses to start in production without one.
- **Stripe keys.** Start with test keys (`sk_test_…`) and a test purchase, then switch to live keys.
- **Published images:** a push to `main` that passes CI publishes them.

## First deployment

1. **Firewall:** allow only SSH, HTTP and HTTPS.

   ```bash
   sudo ufw allow OpenSSH && sudo ufw allow 80 && sudo ufw allow 443 && sudo ufw enable
   ```

2. **Let the server pull the images.** They are private by default. Create a GitHub personal access token (classic) with only the `read:packages` scope, then:

   ```bash
   echo <token> | docker login ghcr.io -u <github-username> --password-stdin
   ```

   Or make both packages public on GitHub (Packages → package → Package settings → Change visibility) and skip this.

3. **Copy this folder to the server**, for example to `/opt/gatepass`, and create the settings file:

   ```bash
   cd /opt/gatepass
   cp .env.example .env && chmod 600 .env
   nano .env
   ```

   Fill in every value. For `IMAGE_TAG`, use the full commit SHA of a successful CI run on `main` (`sha-<sha>`), or a release such as `1.2.0`. Generate the two secrets with `openssl rand -base64 48`.

4. **Start it.**

   ```bash
   docker compose pull
   docker compose up -d
   docker compose ps                                  # all running; api "healthy"
   curl https://tickets.example.com/health/ready      # {"status":"ok",...}
   ```

5. **Connect Stripe.** In the Stripe dashboard, open Developers → Webhooks → Add endpoint:
   - URL: `https://<DOMAIN>/api/v1/payments/webhook`
   - Events: `payment_intent.succeeded`, `payment_intent.payment_failed`

   Copy the endpoint's signing secret into `STRIPE_WEBHOOK_SECRET`, then apply it with `docker compose up -d`.

   **Organizer payouts use Stripe Connect.** Turn it on under Connect → Get started, choosing a marketplace/platform with Express accounts. Set `PLATFORM_FEE_BPS` in `.env`: the platform pays Stripe's processing fees, so the fee should at least cover them. Optionally, add a second endpoint listening to events **on connected accounts** (`account.updated`) at `https://<DOMAIN>/api/v1/payments/connect-webhook`, with its secret in `STRIPE_CONNECT_WEBHOOK_SECRET`; it makes payout status update instantly.

6. **Create your account:** open the site, register, create your organization (you become its owner), then set up payouts under Organization → Payouts. Paid events can only be published once payouts are ready.

Before selling for real, buy a ticket end to end with Stripe test keys: check that the payment confirms, the organizer's share shows in their Stripe Express dashboard, the ticket email arrives, the QR code scans at check-in, and a refund takes the money back out of the organizer's account.

## Updating

Once [automatic deploys](#automatic-deploys) are set up, every push to `main` that passes CI deploys itself. By hand:

```bash
sh deploy.sh sha-<full commit sha>      # or a release such as 1.2.0
```

The script points `IMAGE_TAG` in `.env` at the new build, pulls it, restarts what changed, reloads Caddy, and waits for the API to report ready. **If the new build never becomes ready, it rolls back to the previous one by itself** and exits with an error. It keeps the current and previous images and removes older ones.

The API restarts in a few seconds. Seat holds and queued jobs live in Redis, so they survive the restart. A broken release means up to two minutes of downtime before the rollback finishes (`READY_TIMEOUT=60 sh deploy.sh …` shortens the wait).

**Rolling back by hand:** run `sh deploy.sh <previous tag>`. Pin exact tags rather than `latest`, so you always know what is running.

## Automatic deploys

CI's `deploy` job runs after the images are published, for pushes to `main` only:

1. It copies `compose.yml`, `Caddyfile` and `deploy.sh` to the server.
2. It runs `deploy.sh sha-<commit>` over SSH.
3. It checks `https://<DOMAIN>/health/ready` from outside.

A failed deploy rolls back and turns the CI run red. Until `DEPLOY_HOST` is set the job is skipped, so CI stays green before you have a server.

One-time setup:

1. **A deploy user on the server**, allowed to run Docker, owning the deploy folder:

   ```bash
   sudo adduser --disabled-password --gecos "" deploy
   sudo usermod -aG docker deploy
   sudo mkdir -p /opt/gatepass && sudo chown deploy: /opt/gatepass
   ```

   Put `.env` in `/opt/gatepass` (step 3 of the first deployment) and log in to the registry **as this user** (step 2), so it can pull the images. Membership of the `docker` group is root-equivalent: use this user only for deploys.

2. **An SSH key just for CI.** On your own computer:

   ```bash
   ssh-keygen -t ed25519 -N "" -C "gatepass-ci" -f gatepass_deploy
   ssh-copy-id -i gatepass_deploy.pub deploy@<server>   # or append the .pub file to ~deploy/.ssh/authorized_keys
   ssh-keyscan -t ed25519 <server>                      # the server's host key, for the next step
   ```

   Check that the `ssh-keyscan` fingerprint matches the one your hosting provider shows for the server.

3. **On GitHub**, go to Settings → Environments → New environment and name it `production`. Add:

   | Kind     | Name                 | Value                                               |
   | -------- | -------------------- | --------------------------------------------------- |
   | Secret   | `DEPLOY_SSH_KEY`     | the private key file `gatepass_deploy` (whole file) |
   | Secret   | `DEPLOY_KNOWN_HOSTS` | the `ssh-keyscan` output line                       |
   | Variable | `DEPLOY_HOST`        | the server's IP or hostname                         |
   | Variable | `DEPLOY_DOMAIN`      | the site's domain, e.g. `tickets.example.com`       |

   Add `DEPLOY_HOST` and `DEPLOY_DOMAIN` under Settings → Secrets and variables → Actions → **Variables** too. The job checks `DEPLOY_HOST` before the environment is loaded.

   Optional variables: `DEPLOY_USER` (default `deploy`), `DEPLOY_PATH` (default `/opt/gatepass`), `DEPLOY_SSH_PORT` (default `22`).

   Then delete the private key from your computer: GitHub has it now.

4. **Optional approval:** add required reviewers to the `production` environment. Every deploy then waits for one of them to click Approve.

Deploys run one at a time. A push that lands during a deploy waits for it, then deploys the newer build.

## Day to day

| Task              | Command                                                 |
| ----------------- | ------------------------------------------------------- |
| Status            | `docker compose ps`                                     |
| Logs (JSON)       | `docker compose logs -f --tail=100 api worker`          |
| Restart a service | `docker compose restart api`                            |
| More job capacity | `docker compose up -d --scale worker=2`                 |
| Stop everything   | `docker compose down` (keeps data; never add `-v` here) |

Logs never contain passwords, tokens or payment secrets. Each container keeps at most 50 MB of logs.

**Uptime:** point a monitor (UptimeRobot, Better Stack…) at `https://<DOMAIN>/health/ready`. It fails if MongoDB or Redis is unreachable.

**Metrics:** set `METRICS_TOKEN`, then scrape the API from inside the server's Docker network (`http://api:4000/metrics` with `Authorization: Bearer <token>`). Caddy doesn't route `/metrics`, so it is never public.

## Backups

- **Atlas:** turn on its scheduled backups. Nothing else is needed.
- **The mongo container:** dump daily and copy the file off the server.

  ```bash
  docker compose --profile mongo exec -T mongo mongodump --archive --gzip --db gatepass > gatepass-$(date +%F).archive.gz
  # restore:
  docker compose --profile mongo exec -T mongo mongorestore --archive --gzip --drop < gatepass-YYYY-MM-DD.archive.gz
  ```

- **`.env`:** keep a copy somewhere safe. Losing `TICKET_SIGNING_SECRET` makes every issued ticket unscannable. Losing `DATA_ENCRYPTION_KEY` turns off two-step sign-in for everyone who uses it (they would need their recovery codes).
- **Redis** holds short-lived data (holds, queues, rate limits) and doesn't need backups.

## Trying it on your own machine

You can run this exact setup locally before renting a server:

- Build the images and tag them with an `IMAGE_PREFIX` and `IMAGE_TAG` of your choice.
- Set `DOMAIN=localhost`. Caddy then uses its own local certificate.
- Set `HTTP_PORT` and `HTTPS_PORT` to free ports.
- Set `COMPOSE_PROFILES=mongo`.

To skip SMTP and Stripe for such a trial only, set `SMTP_URL=smtp://localhost:1025`, leave the `STRIPE_*` lines out and set `ALLOW_SIMULATED_PAYMENTS=true`. Never do that on a public server.

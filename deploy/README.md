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
- **MongoDB:** a [MongoDB Atlas](https://www.mongodb.com/atlas) cluster (it handles backups), or run it on the server with `--profile mongo`.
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

4. **Start it.** If MongoDB runs on this server, add `--profile mongo` to every `docker compose` command.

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

6. **Create your account:** open the site, register, and create your organization. You become its owner.

Before selling for real, buy a ticket end to end with Stripe test keys: check that the payment confirms, the ticket email arrives, and the QR code scans at check-in.

## Updating

Set `IMAGE_TAG` in `.env` to the new build, then:

```bash
docker compose pull && docker compose up -d
```

The API restarts in a few seconds. Seat holds and queued jobs live in Redis, so they survive the restart.

**Rolling back:** put the previous `IMAGE_TAG` back and run the same command. Pin exact tags rather than `latest`, so you always know what is running.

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

- **`.env`:** keep a copy somewhere safe. Losing `TICKET_SIGNING_SECRET` makes every issued ticket unscannable.
- **Redis** holds short-lived data (holds, queues, rate limits) and doesn't need backups.

## Trying it on your own machine

You can run this exact setup locally before renting a server:

- Build the images and tag them with an `IMAGE_PREFIX` and `IMAGE_TAG` of your choice.
- Set `DOMAIN=localhost`. Caddy then uses its own local certificate.
- Set `HTTP_PORT` and `HTTPS_PORT` to free ports.
- Use `--profile mongo`.

To skip SMTP and Stripe for such a trial only, set `SMTP_URL=smtp://localhost:1025`, leave the `STRIPE_*` lines out and set `ALLOW_SIMULATED_PAYMENTS=true`. Never do that on a public server.

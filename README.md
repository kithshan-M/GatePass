# GatePass

GatePass is a multi-tenant event ticketing and booking platform built on the MERN stack. Organizers create events and seat maps, attendees book seats in real time and pay securely, and staff check in guests by scanning QR tickets. Designed with scalable architecture, clean code, Redis, background jobs, Docker, automated testing and CI/CD.

See [docs/ROADMAP.md](docs/ROADMAP.md) for the phased build plan.

## Stack

| Layer    | Tech                                                            |
| -------- | --------------------------------------------------------------- |
| API      | Node.js 20, TypeScript, Express 5, Mongoose, ioredis, Zod, Pino |
| Web      | React 19, Vite, TypeScript                                      |
| Data     | MongoDB 7, Redis 7                                              |
| Tests    | Vitest, Supertest, Testing Library                              |
| Delivery | Docker, Docker Compose, GitHub Actions                          |

## Repository layout

```
apps/
  api/   Express API (src/, test/, Dockerfile)
  web/   React single-page app (src/, Dockerfile, nginx.conf)
docs/    Roadmap and design notes
```

## Getting started

Requires Node.js 20+ and Docker.

```bash
npm install
cp apps/api/.env.example apps/api/.env

docker compose up -d mongo redis   # databases only
npm run dev:api                    # http://localhost:4000
npm run dev:web                    # http://localhost:5173 (proxies /api to the API)
```

Or run the whole stack in containers:

```bash
docker compose up --build          # web on http://localhost:8080, API on :4000
```

## Scripts

| Command             | What it does                         |
| ------------------- | ------------------------------------ |
| `npm test`          | Run all workspace tests              |
| `npm run lint`      | ESLint across the repo               |
| `npm run typecheck` | TypeScript checks for all workspaces |
| `npm run build`     | Production builds                    |
| `npm run format`    | Format with Prettier                 |

## API health

- `GET /health/live` — process is running
- `GET /health/ready` — MongoDB and Redis are reachable (503 otherwise)

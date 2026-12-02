import { Router } from 'express';

export type HealthCheck = () => Promise<void>;

/**
 * - /live:  process is up (used by container liveness probes)
 * - /ready: all dependencies respond (used by readiness probes / load balancers)
 */
export function healthRouter(checks: Record<string, HealthCheck>): Router {
  const router = Router();

  router.get('/live', (_req, res) => {
    res.json({ status: 'ok' });
  });

  router.get('/ready', async (_req, res) => {
    const entries = await Promise.all(
      Object.entries(checks).map(async ([name, check]) => {
        try {
          await withTimeout(check(), 2_000);
          return [name, 'up'] as const;
        } catch {
          return [name, 'down'] as const;
        }
      }),
    );
    const dependencies = Object.fromEntries(entries);
    const ready = entries.every(([, state]) => state === 'up');
    res.status(ready ? 200 : 503).json({ status: ready ? 'ok' : 'unavailable', dependencies });
  });

  return router;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

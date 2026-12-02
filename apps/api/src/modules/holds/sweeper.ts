import type { Logger } from '../../lib/logger.js';
import type { HoldStore } from './holdStore.js';
import type { HoldsService } from './holds.service.js';

/**
 * Releases expired holds promptly and tells viewers, even when nobody is
 * interacting with the event. Correctness never depends on it: every hold
 * operation also expires stale holds itself. Safe to run on every API
 * instance at once; each expiry is released (and announced) exactly once
 * because the release happens inside an atomic script.
 *
 * Phase 5 moves this onto a BullMQ repeatable job.
 */
export function startHoldSweeper(opts: {
  store: HoldStore;
  holds: HoldsService;
  logger: Logger;
  intervalMs?: number;
}): () => void {
  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      for (const eventId of await opts.store.dueEvents(Date.now())) {
        const changes = await opts.store.sweep(eventId);
        await opts.holds.announce(eventId, changes);
      }
    } catch (err) {
      opts.logger.error({ err }, 'Hold sweeper failed');
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => void tick(), opts.intervalMs ?? 2000);
  timer.unref();
  return () => clearInterval(timer);
}

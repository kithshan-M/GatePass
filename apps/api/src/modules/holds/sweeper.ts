import type { HoldStore } from './holdStore.js';
import type { HoldsService } from './holds.service.js';

/**
 * Releases expired holds and tells viewers, even when nobody is interacting
 * with the event. Runs as a BullMQ job scheduler (see jobs/queues.ts), so it
 * runs once per interval across all instances. Correctness never depends on
 * it: every hold operation also expires stale holds itself.
 */
export async function sweepDueHolds(store: HoldStore, holds: HoldsService): Promise<number> {
  const due = await store.dueEvents(Date.now());
  for (const eventId of due) {
    await holds.announce(eventId, await store.sweep(eventId));
  }
  return due.length;
}

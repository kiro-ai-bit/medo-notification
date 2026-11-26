import { purgeUserNotificationData } from "@infrastructure/Persistence/repositories.js";
import type { Db } from "@infrastructure/Persistence/db.js";
import type { Metrics } from "@core/metrics.js";

export interface AccountDeletionDeps {
  db: Db;
  metrics?: Metrics;
}

// LLD §8.7 — AccountDeleted single-tx purge across the 4 user-scoped tables
// (push_subscriptions, feed_rows, notification_preferences, delivery_ledger).
// processed_event_markers carry no user PII and are NOT purged (LD-NOT-14).
// Idempotent — redelivery finds nothing.
export async function handleAccountDeleted(
  deps: AccountDeletionDeps,
  event: { userId: string },
): Promise<void> {
  await deps.db.transaction(async (tx) => {
    await purgeUserNotificationData(tx, event.userId);
  });
  deps.metrics?.incr("medo_notification_events_consumed_total", {
    type: "AccountDeleted",
    result: "ok",
  });
}

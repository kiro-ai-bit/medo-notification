import type { Queryable } from "@kiro-ai-bit/eventing";
import { countOutboxBacklog } from "@kiro-ai-bit/eventing";

// broker_db access for watchdog — Infrastructure owns all broker SQL.
export async function purgeExpiredDeadLetters(
  broker: Queryable,
  now: Date,
): Promise<number> {
  const cutoff = new Date(now.getTime() - 30 * 24 * 3600 * 1000);
  const res = await broker.query<{ id: string }>(
    `DELETE FROM dead_letters WHERE created_at < $1::timestamptz RETURNING id`,
    [cutoff.toISOString()],
  );
  return res.rows.length;
}

// FR-NTF-026 — total outbox backlog. Notification owns no outbox; the count
// targets broker_db outbox if present, else 0 (sibling outboxes live in
// their own DBs and are not this service's watchdog scope).
export async function countBrokerOutboxBacklog(
  broker: Queryable,
): Promise<number> {
  try {
    return await countOutboxBacklog(broker, "outbox");
  } catch {
    return 0;
  }
}

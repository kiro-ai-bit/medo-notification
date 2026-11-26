import type { BrokerEvent } from "@kiro-ai-bit/eventing";
import { handleAccountDeleted } from "@application/AccountDeletion/handleAccountDeleted.js";
import type { Db } from "@infrastructure/Persistence/db.js";
import type { Metrics } from "@core/metrics.js";

// LLD §8.6 — event-type router. Ticket 19 wires the consumer machinery and the
// AccountDeleted purge; the remaining 8 reactions land in tickets 20/21 and
// currently throw so events retry → dead_letters (manual replay after impl).
export interface ConsumerDeps {
  db: Db;
  metrics?: Metrics;
}

export class EventNotImplementedError extends Error {}

export async function dispatchEvent(
  deps: ConsumerDeps,
  event: BrokerEvent,
): Promise<void> {
  try {
    switch (event.type) {
      case "AccountDeleted":
        await handleAccountDeleted(deps, {
          userId: event.userId as string,
        });
        return;
      default:
        throw new EventNotImplementedError(
          `event reaction not implemented yet: ${event.type}`,
        );
    }
  } catch (err) {
    deps.metrics?.incr("medo_notification_events_consumed_total", {
      type: event.type,
      result: "failed",
    });
    throw err;
  }
}

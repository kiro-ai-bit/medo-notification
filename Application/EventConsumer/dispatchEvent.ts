import {
  EVENT_SCHEMAS,
  type BrokerEvent,
  type EventType,
} from "@kiro-ai-bit/eventing";
import { handleAccountDeleted } from "@application/AccountDeletion/handleAccountDeleted.js";
import {
  reactAuthEmailEvents,
  reactCareLinkEvents,
  reactRefillThresholdCrossed,
  type EventConsumerDeps,
} from "./reactions.js";
import type { Db } from "@infrastructure/Persistence/db.js";
import type { Metrics } from "@core/metrics.js";

// LLD §7.2/§8.6 — event-type router. Zod re-parse at dispatch boundary;
// offset advances only after dispatchEvent resolves (consumer worker).
export interface ConsumerDeps extends EventConsumerDeps {
  db: Db;
  metrics?: Metrics;
}

export async function dispatchEvent(
  deps: ConsumerDeps,
  event: BrokerEvent,
): Promise<void> {
  try {
    const type = event.type as EventType;
    const schema = EVENT_SCHEMAS[type];
    if (!schema) throw new Error(`unknown event type: ${event.type}`);
    schema.parse(event); // fail → counted attempt → DLQ after 5
    switch (type) {
      case "AccountDeleted":
        await handleAccountDeleted(
          { db: deps.db, metrics: deps.metrics },
          { userId: event.userId as string },
        );
        return;
      case "RefillThresholdCrossed":
        await reactRefillThresholdCrossed(
          deps,
          event as Parameters<typeof reactRefillThresholdCrossed>[1],
        );
        return;
      case "CareLinkInviteCreated":
      case "CareLinkInviteDeclined":
      case "CareLinkInviteExpired":
      case "CareLinkCreated":
      case "CareLinkEnded":
        await reactCareLinkEvents(deps, event);
        return;
      case "EmailVerificationRequested":
      case "PasswordResetRequested":
        await reactAuthEmailEvents(
          deps,
          event as Parameters<typeof reactAuthEmailEvents>[1],
        );
        return;
      default:
        // subscribed types not handled here (defensive — subscribe list is fixed)
        deps.metrics?.incr("medo_notification_events_consumed_total", {
          type: event.type,
          result: "skipped",
        });
        return;
    }
    deps.metrics?.incr("medo_notification_events_consumed_total", {
      type: event.type,
      result: "ok",
    });
  } catch (err) {
    deps.metrics?.incr("medo_notification_events_consumed_total", {
      type: event.type,
      result: "failed",
    });
    throw err;
  }
}

import { countDeadLetters, type Queryable } from "@kiro-ai-bit/eventing";
import {
  countBrokerOutboxBacklog,
  purgeExpiredDeadLetters,
} from "@infrastructure/Eventing/deadLetters.js";
import type { Metrics } from "@core/metrics.js";

// broker-watchdog tick (FR-NTF-026): count unreplayed dead letters + outbox
// backlog; alert on non-zero; purge dead_letters older than 30 days
// (sole platform writer).
export async function runBrokerWatchdog(
  deps: {
    broker: Queryable;
    metrics?: Metrics;
    onAlert?: (msg: string, meta: Record<string, unknown>) => void;
    logger?: { warn: (m: string, meta?: Record<string, unknown>) => void };
  },
  now: Date,
): Promise<{
  deadLetters: number;
  outboxBacklog: number;
  purged: number;
}> {
  const deadLetters = await countDeadLetters(deps.broker, {
    unreplayedOnly: true,
  });
  const outboxBacklog = await countBrokerOutboxBacklog(deps.broker);
  if (deadLetters > 0 || outboxBacklog > 0) {
    deps.onAlert?.("medo-notification broker backlog detected", {
      deadLetters,
      outboxBacklog,
    });
    deps.logger?.warn("broker watchdog: backlog detected", {
      deadLetters,
      outboxBacklog,
    });
  }
  const purged = await purgeExpiredDeadLetters(deps.broker, now);
  return { deadLetters, outboxBacklog, purged };
}

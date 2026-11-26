import type { PushSubscriptionDeps } from "@core/PushSubscription/pushSubscription.js";
import {
  deleteById,
  isOrphanCandidate,
} from "@core/PushSubscription/pushSubscription.js";
import type { PushSubscriptionRow } from "@infrastructure/Persistence/schema/index.js";
import { PeerNotFoundError } from "@infrastructure/Clients/http.js";
import { DependencyError } from "@core/errors.js";
import type { Metrics } from "@core/metrics.js";

// push-orphan-purge tick (FR-NTF-025): delete subs whose userId no longer
// resolves via directory. PeerNotFoundError (404) → orphan → delete;
// any other lookup failure → skip rest of batch (never delete on failure,
// LLD §8.8); next weekly run retries.
export async function runPushOrphanPurge(deps: {
  pushSubs: PushSubscriptionDeps;
  resolveUser: (userId: string) => Promise<unknown>;
  metrics?: Metrics;
  logger?: { warn: (m: string, meta?: Record<string, unknown>) => void };
}): Promise<{ scanned: number; deleted: number; skipped: number }> {
  const subs = (await deps.pushSubs.pushSubs.listAll(
    deps.pushSubs.db,
  )) as PushSubscriptionRow[];
  let deleted = 0;
  let skipped = 0;
  for (let i = 0; i < subs.length; i++) {
    const sub = subs[i];
    try {
      // isOrphanCandidate: resolver true = user exists → keep.
      const orphan = await isOrphanCandidate(deps.pushSubs, sub, async () => {
        try {
          await deps.resolveUser(sub.userId);
          return true;
        } catch (e) {
          if (e instanceof PeerNotFoundError) return false;
          throw new DependencyError(
            e instanceof Error ? e.message : "directory lookup failed",
          );
        }
      });
      if (!orphan) continue;
      await deleteById(deps.pushSubs, sub.id);
      deleted += 1;
    } catch {
      skipped += subs.length - i;
      deps.logger?.warn(
        "orphan purge skipped batch — directory lookup failed",
        {
          subscriptionId: sub.id,
          userId: sub.userId,
        },
      );
      break;
    }
  }
  deps.metrics?.incr("medo_notification_push_orphan_purge_total", {
    result: "ok",
  });
  return { scanned: subs.length, deleted, skipped };
}

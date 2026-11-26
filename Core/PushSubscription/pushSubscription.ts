import { isPushEndpointHostAllowed } from "@kiro-ai-bit/contracts";
import type { PushSubscriptionDto } from "@kiro-ai-bit/contracts";
import { NotFoundError, ValidationError } from "../errors.js";
import type { PushSubsRepo } from "@infrastructure/Persistence/repositories.js";
import type { PushSubscriptionRow } from "@infrastructure/Persistence/schema/index.js";
import type { Db, DbTx } from "@infrastructure/Persistence/db.js";
import type { Metrics } from "../metrics.js";

export interface PushSubscriptionDeps {
  db: Db | DbTx;
  pushSubs: PushSubsRepo;
  allowlist: readonly string[];
  metrics?: Metrics;
}

export interface RegisterSubscriptionCommand {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

// LD-NOT-08 — HTTPS, port 443, no userinfo, host ∈ allowlist (write-time guard;
// infra-push-provider-client re-checks at send time).
export function validatePushEndpoint(
  endpoint: string,
  allowlist: readonly string[],
): string {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new ValidationError("endpoint must be a valid URL");
  }
  if (url.protocol !== "https:") {
    throw new ValidationError("endpoint must use HTTPS");
  }
  if (url.port !== "" && url.port !== "443") {
    throw new ValidationError("endpoint must use port 443");
  }
  if (url.username !== "" || url.password !== "") {
    throw new ValidationError("endpoint must not contain userinfo");
  }
  if (!isPushEndpointHostAllowed(url.hostname, allowlist)) {
    throw new ValidationError("endpoint host is not in the push allowlist");
  }
  return url.hostname;
}

function toDto(row: PushSubscriptionRow): PushSubscriptionDto {
  return {
    id: row.id,
    endpoint: row.endpoint,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function registerSubscription(
  deps: PushSubscriptionDeps,
  userId: string,
  cmd: RegisterSubscriptionCommand,
): Promise<{ dto: PushSubscriptionDto; reassigned: boolean }> {
  validatePushEndpoint(cmd.endpoint, deps.allowlist);
  const existing = await deps.pushSubs.findByEndpoint(deps.db, cmd.endpoint);
  const reassigned = existing !== null && existing.userId !== userId;
  const row = await deps.pushSubs.upsert(deps.db, {
    userId,
    endpoint: cmd.endpoint,
    p256dh: cmd.keys.p256dh,
    auth: cmd.keys.auth,
  });
  deps.metrics?.incr("medo_notification_push_subs_total", {
    op: reassigned ? "reassigned" : "registered",
  });
  return { dto: toDto(row), reassigned };
}

export async function unregisterSubscription(
  deps: PushSubscriptionDeps,
  userId: string,
  subscriptionId: string,
): Promise<void> {
  const deleted = await deps.pushSubs.deleteOwn(
    deps.db,
    userId,
    subscriptionId,
  );
  if (!deleted) throw new NotFoundError("subscription not found");
  deps.metrics?.incr("medo_notification_push_subs_total", { op: "deleted" });
}

export async function listActiveForUser(
  deps: PushSubscriptionDeps,
  userId: string,
): Promise<PushSubscriptionRow[]> {
  return deps.pushSubs.listForUser(deps.db, userId);
}

// Unconditional delete — inline prune + purge paths (FR-NTF-010a).
export async function deleteById(
  deps: PushSubscriptionDeps,
  subscriptionId: string,
): Promise<void> {
  await deps.pushSubs.deleteById(deps.db, subscriptionId);
  deps.metrics?.incr("medo_notification_push_subs_total", { op: "pruned" });
}

export async function deleteForUser(
  deps: PushSubscriptionDeps,
  userId: string,
): Promise<number> {
  return deps.pushSubs.deleteForUser(deps.db, userId);
}

// FR-NTF-025 — orphan classification for push-orphan-purge: subscription whose
// userId no longer resolves via directory. Never deletes on lookup failure —
// resolver throws DependencyError which propagates (skip batch upstream).
export async function isOrphanCandidate(
  deps: PushSubscriptionDeps,
  sub: PushSubscriptionRow,
  resolver: (userId: string) => Promise<boolean>,
): Promise<boolean> {
  return !(await resolver(sub.userId));
}

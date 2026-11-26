import type { CareLinkRef } from "@infrastructure/CareClient/index.js";
import type { DirectoryUser } from "@infrastructure/IdentityClient/index.js";
import type { PushSubscriptionRow } from "@infrastructure/Persistence/schema/index.js";
import type { PushSubscriptionDeps } from "@core/PushSubscription/pushSubscription.js";
import { listActiveForUser } from "@core/PushSubscription/pushSubscription.js";
import { DependencyError } from "@core/errors.js";
import { PeerUnavailableError } from "@infrastructure/Clients/http.js";

export interface Recipient {
  userId: string;
  role: "patient" | "caregiver";
  displayName: string;
  email: string | null;
  subscriptions: PushSubscriptionRow[];
}

export interface RecipientSet {
  patient: Recipient | null;
  caregivers: Recipient[];
}

export interface RecipientDeps {
  care: { listActiveLinks(patientId: string): Promise<CareLinkRef[]> };
  identity: { getUser(userId: string): Promise<DirectoryUser> };
  pushSubs: PushSubscriptionDeps;
  logger?: {
    warn: (msg: string, meta?: Record<string, unknown>) => void;
  };
}

export class RecipientResolutionError extends Error {}

// §8.2 — directory failure → email-unresolvable only, push proceeds.
export async function resolveMember(
  deps: RecipientDeps,
  userId: string,
  role: "patient" | "caregiver",
): Promise<Recipient> {
  let displayName = userId;
  let email: string | null = null;
  try {
    const u = await deps.identity.getUser(userId);
    displayName = u.displayName || userId;
    email = u.email ?? null;
  } catch (e) {
    if (
      !(e instanceof DependencyError) &&
      !(e instanceof PeerUnavailableError)
    ) {
      throw e;
    }
    deps.logger?.warn("directory lookup failed — email unresolvable", {
      userId,
      error: e instanceof Error ? e.message : "unknown",
    });
  }
  let subscriptions: PushSubscriptionRow[];
  try {
    subscriptions = await listActiveForUser(deps.pushSubs, userId);
  } catch (e) {
    throw new RecipientResolutionError(
      e instanceof Error ? e.message : "subscriptions unavailable",
    );
  }
  return { userId, role, displayName, email, subscriptions };
}

// Patient + all active caregivers (uncached links — fresh per call).
export async function resolveRecipientSet(
  deps: RecipientDeps,
  patientId: string,
): Promise<RecipientSet> {
  let links: CareLinkRef[];
  try {
    links = await deps.care.listActiveLinks(patientId);
  } catch (e) {
    throw new RecipientResolutionError(
      e instanceof Error ? e.message : "care links unavailable",
    );
  }
  const patient = await resolveMember(deps, patientId, "patient");
  const caregivers: Recipient[] = [];
  for (const l of links) {
    caregivers.push(await resolveMember(deps, l.caregiverId, "caregiver"));
  }
  return { patient, caregivers };
}

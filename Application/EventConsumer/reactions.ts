import { createHash } from "node:crypto";
import type { BrokerEvent } from "@kiro-ai-bit/eventing";
import type { Db, DbTx } from "@infrastructure/Persistence/db.js";
import type { Metrics } from "@core/metrics.js";
import type { FeedDeps } from "@core/Feed/feed.js";
import { insertFeedRow } from "@core/Feed/feed.js";
import type { PrefsDeps } from "@core/Prefs/prefs.js";
import { evaluateAtSend } from "@core/Prefs/prefs.js";
import type { PushSubscriptionDeps } from "@core/PushSubscription/pushSubscription.js";
import { deleteById } from "@core/PushSubscription/pushSubscription.js";
import type { LedgerDeps } from "@core/DeliveryLedger/ledger.js";
import {
  hasEventAction,
  markEventAction,
  hasEventPush,
  recordEventPush,
  hasEventEmail,
  recordEventEmail,
} from "@core/DeliveryLedger/ledger.js";
import type {
  CareClientLike,
  IdentityClientLike,
  MedicineClientLike,
} from "@application/ReminderEngine/reminderEngine.js";
import {
  resolveRecipientSet,
  resolveMember,
  type Recipient,
  type RecipientSet,
} from "@application/Shared/recipients.js";
import type {
  PushPayload,
  PushSendOptions,
  PushSendResult,
  PushSubscriptionLike,
} from "@infrastructure/PushProviderClient/index.js";
import type {
  EmailSender,
  OutboundEmail,
} from "@infrastructure/EmailProviderClient/index.js";
import {
  careLinkInviteEmail,
  emailVerificationEmail,
  passwordResetEmail,
} from "@infrastructure/EmailProviderClient/templates.js";

export type EventPushProvider = {
  sendPush: (
    sub: PushSubscriptionLike,
    payload: PushPayload,
    opts: PushSendOptions,
  ) => Promise<PushSendResult>;
};

export type EventEmailProvider = EmailSender;

export interface EventConsumerDeps {
  db: Db;
  metrics?: Metrics;
  logger?: {
    warn: (msg: string, meta?: Record<string, unknown>) => void;
    error: (msg: string, meta?: Record<string, unknown>) => void;
  };
  feed: FeedDeps;
  prefs: PrefsDeps;
  pushSubs: PushSubscriptionDeps;
  ledger: LedgerDeps;
  care: CareClientLike;
  identity: IdentityClientLike;
  medicine: MedicineClientLike;
  push: EventPushProvider;
  email: EventEmailProvider;
  now?: () => Date;
}

const EVENT_PUSH_OPTS: PushSendOptions = {
  ttl: 3600,
  urgency: "normal",
  topic: "medo-event",
};

function now(deps: EventConsumerDeps): Date {
  return deps.now ? deps.now() : new Date();
}

function eventPushPayload(
  eventId: string,
  title: string,
  body: string,
): PushPayload {
  return {
    title,
    body,
    tag: `medo-event-${eventId.slice(0, 8)}`,
    data: { url: "/notifications" },
  };
}

async function fanOutEventPush(
  deps: EventConsumerDeps,
  eventId: string,
  recipients: Recipient[],
  payload: PushPayload,
  prefCategory: "refillAlerts" | "careLinkNotifications" | null,
  report?: { pushesSent: number },
): Promise<void> {
  for (const r of recipients) {
    if (
      prefCategory &&
      !(await evaluateAtSend(deps.prefs, r.userId, prefCategory))
    ) {
      continue;
    }
    if (r.subscriptions.length === 0) continue;
    for (const sub of r.subscriptions) {
      if (await hasEventPush(deps.ledger, eventId, r.userId)) continue;
      const result = await deps.push.sendPush(sub, payload, EVENT_PUSH_OPTS);
      if (result.status === "ok") {
        await recordEventPush(deps.ledger, eventId, r.userId, now(deps));
        if (report) report.pushesSent += 1;
        deps.metrics?.incr("medo_notification_push_sends_total", {
          result: "ok",
        });
      } else if (result.status === "prune") {
        await deleteById(deps.pushSubs, sub.id);
        deps.metrics?.incr("medo_notification_push_sends_total", {
          result: "pruned",
        });
      } else {
        deps.metrics?.incr("medo_notification_push_sends_total", {
          result: result.status === "retryExhausted" ? "dropped" : "error",
        });
        deps.logger?.warn("event push send did not complete", {
          eventId,
          userId: r.userId,
          result: result.status,
        });
      }
    }
  }
}

function allRecipients(rs: RecipientSet): Recipient[] {
  return [...(rs.patient ? [rs.patient] : []), ...rs.caregivers];
}

// FR-NTF-020 — refill push + feed rows, pref-gated, per-eventId dedup.
export async function reactRefillThresholdCrossed(
  deps: EventConsumerDeps,
  event: BrokerEvent & {
    medicineId: string;
    patientId: string;
    dosesRemaining: number;
    threshold: number;
  },
): Promise<void> {
  if (await hasEventAction(deps.ledger, event.eventId, "feed:refill")) return;
  const medicine = await deps.medicine.getMedicineDisplay(event.medicineId);
  const recipients = await resolveRecipientSet(deps, event.patientId);
  const targets = allRecipients(recipients);
  const title = `Refill alert: ${medicine.displayName}`;
  const body = `${event.dosesRemaining} doses remaining (threshold ${event.threshold}). Time to refill.`;
  await deps.db.transaction(async (tx: DbTx) => {
    const feedTx: FeedDeps = { ...deps.feed, db: tx };
    const ledgerTx: LedgerDeps = { ...deps.ledger, db: tx };
    for (const r of targets) {
      await insertFeedRow(feedTx, {
        userId: r.userId,
        type: "refill",
        title,
        body,
        createdAt: new Date(event.occurredAt),
      });
    }
    await markEventAction(ledgerTx, event.eventId, "feed:refill");
  });
  if (await hasEventAction(deps.ledger, event.eventId, "push:refill")) return;
  await fanOutEventPush(
    deps,
    event.eventId,
    targets,
    eventPushPayload(event.eventId, title, body),
    "refillAlerts",
  );
  await markEventAction(deps.ledger, event.eventId, "push:refill");
}

async function sendEventEmail(
  deps: EventConsumerDeps,
  eventId: string,
  recipientKey: string,
  recipientUserId: string,
  msg: OutboundEmail,
): Promise<boolean> {
  if (await hasEventEmail(deps.ledger, eventId, recipientKey)) return true;
  const result = await deps.email.sendEmail(msg);
  if (result.sent) {
    await recordEventEmail(
      deps.ledger,
      eventId,
      recipientKey,
      recipientUserId,
      now(deps),
    );
    return true;
  }
  deps.logger?.warn("event email send failed — fail-open", {
    eventId,
    error: result.error,
  });
  return false;
}

const emailKey = (email: string) =>
  createHash("sha256").update(email).digest("hex").slice(0, 32);

// FR-NTF-017/021 — care-link reactions.
export async function reactCareLinkEvents(
  deps: EventConsumerDeps,
  event: BrokerEvent & Record<string, unknown>,
): Promise<void> {
  const type = event.type;
  const patientId = event.patientId as string;
  const caregiverId = event.caregiverId as string | undefined;

  if (type === "CareLinkInviteCreated") {
    // email only — zero feed rows, non-mutable (FR-NTF-017/021b)
    if (await hasEventAction(deps.ledger, event.eventId, "email:invite"))
      return;
    const patient = await deps.identity.getUser(patientId);
    const rendered = careLinkInviteEmail({
      patientDisplayName: patient.displayName || "A Medo user",
      inviteLink: event.inviteLink as string,
      expiresAt: event.expiresAt as string,
    });
    const sent = await sendEventEmail(
      deps,
      event.eventId,
      emailKey(event.caregiverEmail as string),
      patientId,
      {
        to: event.caregiverEmail as string,
        kind: "invite",
        ...rendered,
      },
    );
    if (sent) await markEventAction(deps.ledger, event.eventId, "email:invite");
    return;
  }

  // feed-producing care events
  const feedAction =
    type === "CareLinkInviteDeclined"
      ? "feed:invite-declined"
      : type === "CareLinkInviteExpired"
        ? "feed:invite-expired"
        : type === "CareLinkCreated"
          ? "feed:link-created"
          : "feed:link-ended";
  if (!(await hasEventAction(deps.ledger, event.eventId, feedAction))) {
    const patient = await deps.identity.getUser(patientId);
    const caregiver =
      caregiverId !== undefined
        ? await deps.identity.getUser(caregiverId)
        : null;
    const TITLES: Record<string, string> = {
      CareLinkInviteDeclined: "Care link invite declined",
      CareLinkInviteExpired: "Care link invite expired",
      CareLinkCreated: "Care link created",
      CareLinkEnded: "Care link ended",
    };
    const BODIES: Record<string, string> = {
      CareLinkInviteDeclined: `${caregiver?.displayName ?? "The invited caregiver"} declined your care link invite.`,
      CareLinkInviteExpired:
        "Your care link invite expired before it was accepted.",
      CareLinkCreated: `${caregiver?.displayName ?? "A caregiver"} is now linked to help manage medicines.`,
      CareLinkEnded: `The care link with ${caregiver?.displayName ?? "the caregiver"} has ended.`,
    };
    const rows: { userId: string; title: string; body: string }[] = [
      { userId: patientId, title: TITLES[type]!, body: BODIES[type]! },
    ];
    if (caregiver) {
      const caregiverBody =
        type === "CareLinkInviteDeclined"
          ? `You declined the care link invite from ${patient.displayName || "the patient"}.`
          : type === "CareLinkInviteExpired"
            ? "The care link invite expired."
            : type === "CareLinkCreated"
              ? `You are now linked to ${patient.displayName || "a patient"} on Medo.`
              : `Your care link with ${patient.displayName || "the patient"} has ended.`;
      rows.push({
        userId: caregiverId!,
        title: TITLES[type]!,
        body: caregiverBody,
      });
    }
    await deps.db.transaction(async (tx: DbTx) => {
      const feedTx: FeedDeps = { ...deps.feed, db: tx };
      const ledgerTx: LedgerDeps = { ...deps.ledger, db: tx };
      for (const r of rows) {
        await insertFeedRow(feedTx, {
          userId: r.userId,
          type: "care_link",
          title: r.title,
          body: r.body,
          createdAt: new Date(event.occurredAt),
        });
      }
      await markEventAction(ledgerTx, event.eventId, feedAction);
    });
  }

  // post-link push only for Created/Ended, pref-gated (FR-NTF-015)
  if (type === "CareLinkCreated" || type === "CareLinkEnded") {
    const pushAction =
      type === "CareLinkCreated" ? "push:link-created" : "push:link-ended";
    if (!(await hasEventAction(deps.ledger, event.eventId, pushAction))) {
      const rs = await resolveRecipientSet(deps, patientId);
      const targets = allRecipients(rs);
      // Ended link: the caregiver is no longer active → resolve explicitly so
      // they still get the "link ended" push (FR-NTF-021).
      if (caregiverId && !targets.some((t) => t.userId === caregiverId)) {
        targets.push(await resolveMember(deps, caregiverId, "caregiver"));
      }
      const title =
        type === "CareLinkCreated" ? "Care link created" : "Care link ended";
      const body =
        type === "CareLinkCreated"
          ? "A caregiver is now linked to help manage medicines."
          : "A care link has ended.";
      await fanOutEventPush(
        deps,
        event.eventId,
        targets,
        eventPushPayload(event.eventId, title, body),
        "careLinkNotifications",
      );
      await markEventAction(deps.ledger, event.eventId, pushAction);
    }
  }
}

// FR-NTF-018 — auth emails, non-mutable, fail-open.
export async function reactAuthEmailEvents(
  deps: EventConsumerDeps,
  event: BrokerEvent & {
    userId: string;
    email: string;
    verifyLink?: string;
    resetLink?: string;
  },
): Promise<void> {
  const isVerify = event.type === "EmailVerificationRequested";
  const action = isVerify ? "email:verify" : "email:reset";
  if (await hasEventAction(deps.ledger, event.eventId, action)) return;
  const rendered = isVerify
    ? emailVerificationEmail({
        verifyLink: event.verifyLink!,
        expiryHint: "in 24 hours",
      })
    : passwordResetEmail({
        resetLink: event.resetLink!,
        expiryHint: "in 1 hour",
      });
  const sent = await sendEventEmail(
    deps,
    event.eventId,
    emailKey(event.email),
    event.userId,
    {
      to: event.email,
      kind: isVerify ? "verify" : "reset",
      ...rendered,
    },
  );
  if (sent) await markEventAction(deps.ledger, event.eventId, action);
}

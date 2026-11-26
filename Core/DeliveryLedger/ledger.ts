import type { DueWindow } from "@infrastructure/Persistence/schema/index.js";
import type { LedgerRepo } from "@infrastructure/Persistence/repositories.js";
import type { Db, DbTx } from "@infrastructure/Persistence/db.js";

// LD-NOT-03 — canonical dedup_key encodings (single UNIQUE column).
export interface ReminderLedgerKey {
  doseId: string;
  windowClass: DueWindow;
  recipientUserId: string;
  channel: "push";
}

export interface EmailLedgerKey {
  doseId: string;
  emailSeq: 1 | 2;
  recipientUserId: string;
  channel: "email";
}

export type EventAction =
  `feed:${string}` | `push:${string}` | `email:${string}`;

export interface LedgerDeps {
  db: Db | DbTx;
  ledger: LedgerRepo;
  dedup: {
    hasAction: (
      e: Db | DbTx,
      eventId: string,
      action: string,
    ) => Promise<boolean>;
    markAction: (
      e: Db | DbTx,
      eventId: string,
      action: string,
    ) => Promise<void>;
    purgeExpired: (e: Db | DbTx, now: Date) => Promise<number>;
  };
}

export function reminderDedupKey(k: ReminderLedgerKey): string {
  return `reminder-push:${k.doseId}:${k.windowClass}:${k.recipientUserId}`;
}

export function emailDedupKey(k: EmailLedgerKey): string {
  return `fallback-email:${k.doseId}:${k.emailSeq}:${k.recipientUserId}`;
}

export function eventPushDedupKey(
  eventId: string,
  recipientUserId: string,
): string {
  return `event-push:${eventId}:${recipientUserId}`;
}

export function eventEmailDedupKey(
  eventId: string,
  recipientKey: string,
): string {
  return `event-email:${eventId}:${recipientKey}`;
}

export async function hasReminderSend(
  deps: LedgerDeps,
  key: ReminderLedgerKey,
): Promise<boolean> {
  return deps.ledger.hasDedupKey(deps.db, reminderDedupKey(key));
}

export async function recordReminderSend(
  deps: LedgerDeps,
  key: ReminderLedgerKey,
  sentAt: Date,
): Promise<void> {
  await deps.ledger.insert(deps.db, {
    dedupKey: reminderDedupKey(key),
    kind: "reminder-push",
    doseId: key.doseId,
    windowClass: key.windowClass,
    recipientUserId: key.recipientUserId,
    channel: "push",
    sentAt,
  });
}

// Returns count of existing email rows for (doseId, recipient): 0,1,2.
export async function nextEmailSeq(
  deps: LedgerDeps,
  doseId: string,
  recipientUserId: string,
): Promise<0 | 1 | 2> {
  const n = await deps.ledger.countEmailForDoseRecipient(
    deps.db,
    doseId,
    recipientUserId,
  );
  return Math.min(n, 2) as 0 | 1 | 2;
}

export async function hasEmailSend(
  deps: LedgerDeps,
  key: EmailLedgerKey,
): Promise<boolean> {
  return deps.ledger.hasDedupKey(deps.db, emailDedupKey(key));
}

export async function recordEmailSend(
  deps: LedgerDeps,
  key: EmailLedgerKey,
  sentAt: Date,
): Promise<void> {
  await deps.ledger.insert(deps.db, {
    dedupKey: emailDedupKey(key),
    kind: "fallback-email",
    doseId: key.doseId,
    emailSeq: key.emailSeq,
    recipientUserId: key.recipientUserId,
    channel: "email",
    sentAt,
  });
}

export async function hasEventAction(
  deps: LedgerDeps,
  eventId: string,
  action: EventAction,
): Promise<boolean> {
  return deps.dedup.hasAction(deps.db, eventId, action);
}

export async function markEventAction(
  deps: LedgerDeps,
  eventId: string,
  action: EventAction,
): Promise<void> {
  await deps.dedup.markAction(deps.db, eventId, action);
}

export async function recordEventPush(
  deps: LedgerDeps,
  eventId: string,
  recipientUserId: string,
  sentAt: Date,
): Promise<void> {
  await deps.ledger.insert(deps.db, {
    dedupKey: eventPushDedupKey(eventId, recipientUserId),
    kind: "event-push",
    recipientUserId,
    channel: "push",
    eventId,
    sentAt,
  });
}

export async function recordEventEmail(
  deps: LedgerDeps,
  eventId: string,
  recipientKey: string,
  recipientUserId: string,
  sentAt: Date,
): Promise<void> {
  await deps.ledger.insert(deps.db, {
    dedupKey: eventEmailDedupKey(eventId, recipientKey),
    kind: "event-email",
    recipientUserId,
    channel: "email",
    eventId,
    sentAt,
  });
}

export async function hasEventPush(
  deps: LedgerDeps,
  eventId: string,
  recipientUserId: string,
): Promise<boolean> {
  return deps.ledger.hasDedupKey(
    deps.db,
    eventPushDedupKey(eventId, recipientUserId),
  );
}

export async function hasEventEmail(
  deps: LedgerDeps,
  eventId: string,
  recipientKey: string,
): Promise<boolean> {
  return deps.ledger.hasDedupKey(
    deps.db,
    eventEmailDedupKey(eventId, recipientKey),
  );
}

export async function purgeExpiredLedger(
  deps: LedgerDeps,
  now: Date,
): Promise<{ deleted: number }> {
  return { deleted: await deps.ledger.purgeExpired(deps.db, now) };
}

export async function purgeLedgerForUser(
  deps: LedgerDeps,
  userId: string,
): Promise<number> {
  return deps.ledger.purgeForUser(deps.db, userId);
}

export async function purgeExpiredMarkers(
  deps: LedgerDeps,
  now: Date,
): Promise<number> {
  // LD-NOT-09 — marker retention piggybacks feed-retention tick (t21).
  return deps.dedup.purgeExpired(deps.db, now);
}

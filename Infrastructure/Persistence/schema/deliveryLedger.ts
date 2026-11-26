import { sql } from "drizzle-orm";
import {
  check,
  index,
  pgTable,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

export const LEDGER_KINDS = [
  "reminder-push",
  "fallback-email",
  "event-push",
  "event-email",
] as const;
export type LedgerKind = (typeof LEDGER_KINDS)[number];

export const LEDGER_CHANNELS = ["push", "email"] as const;
export type LedgerChannel = (typeof LEDGER_CHANNELS)[number];

export const DUE_WINDOWS = [
  "early",
  "on-time",
  "late",
  "hourly",
  "missed-lock",
] as const;
export type DueWindow = (typeof DUE_WINDOWS)[number];

export const deliveryLedger = pgTable(
  "delivery_ledger",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    dedupKey: text("dedup_key").notNull(),
    kind: text("kind").notNull(),
    doseId: uuid("dose_id"),
    windowClass: text("window_class"),
    emailSeq: smallint("email_seq"),
    recipientUserId: uuid("recipient_user_id").notNull(),
    channel: text("channel").notNull(),
    eventId: uuid("event_id"),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("uq_delivery_ledger_dedup_key").on(t.dedupKey),
    index("idx_ledger_recipient").on(t.recipientUserId),
    index("idx_ledger_sent_at").on(t.sentAt),
    index("idx_ledger_dose")
      .on(t.doseId)
      .where(sql`${t.doseId} IS NOT NULL`),
    check(
      "delivery_ledger_kind",
      sql`${t.kind} IN ('reminder-push','fallback-email','event-push','event-email')`,
    ),
    check(
      "delivery_ledger_window_class",
      sql`${t.windowClass} IS NULL OR ${t.windowClass} IN ('early','on-time','late','hourly','missed-lock')`,
    ),
    check(
      "delivery_ledger_email_seq",
      sql`${t.emailSeq} IS NULL OR ${t.emailSeq} IN (1,2)`,
    ),
    check("delivery_ledger_channel", sql`${t.channel} IN ('push','email')`),
  ],
);

export type DeliveryLedgerRow = typeof deliveryLedger.$inferSelect;
export type NewDeliveryLedgerRow = typeof deliveryLedger.$inferInsert;

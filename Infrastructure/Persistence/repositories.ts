import { and, desc, eq, isNull, lt, or, sql } from "drizzle-orm";
import {
  deliveryLedger,
  feedRows,
  notificationPreferences,
  processedEventMarkers,
  pushSubscriptions,
} from "./schema/index.js";
import type {
  FeedRow,
  NewDeliveryLedgerRow,
  NewFeedRow,
  NewNotificationPreferencesRow,
  NewPushSubscriptionRow,
  NotificationPreferencesRow,
  PushSubscriptionRow,
} from "./schema/index.js";
import type { Db, DbTx } from "./db.js";

// Repos bind to any drizzle executor — pass the tx object (cast as Db) for
// in-transaction work; PGlite is single-connection so mixing db+tx deadlocks.
const exec = (e: Db | DbTx) => e as unknown as Db;

export function createFeedRowsRepo() {
  return {
    // LD-NOT-04 keyset: (created_at, id) < (cursor.createdAt, cursor.id) DESC.
    async listPage(
      e: Db | DbTx,
      userId: string,
      opts: {
        cursorCreatedAt: Date | null;
        cursorId: string | null;
        limit: number;
      },
    ): Promise<FeedRow[]> {
      const conds = [eq(feedRows.userId, userId)];
      if (opts.cursorCreatedAt !== null && opts.cursorId !== null) {
        conds.push(
          or(
            lt(feedRows.createdAt, opts.cursorCreatedAt),
            and(
              eq(feedRows.createdAt, opts.cursorCreatedAt),
              lt(feedRows.id, opts.cursorId),
            ),
          )!,
        );
      }
      return exec(e)
        .select()
        .from(feedRows)
        .where(and(...conds))
        .orderBy(desc(feedRows.createdAt), desc(feedRows.id))
        .limit(opts.limit + 1);
    },
    async unreadCount(e: Db | DbTx, userId: string): Promise<number> {
      const rows = await exec(e)
        .select({ c: sql<number>`count(*)::int` })
        .from(feedRows)
        .where(and(eq(feedRows.userId, userId), isNull(feedRows.readAt)));
      return Number(rows[0]?.c ?? 0);
    },
    // Idempotent mark-read: guarded UPDATE only touches unread rows; repeat
    // calls fall through to findById and return the row unchanged (200 no-op).
    async markRead(
      e: Db | DbTx,
      userId: string,
      id: string,
      now: Date,
    ): Promise<FeedRow | null> {
      const rows = await exec(e)
        .update(feedRows)
        .set({ readAt: now })
        .where(
          and(
            eq(feedRows.id, id),
            eq(feedRows.userId, userId),
            isNull(feedRows.readAt),
          ),
        )
        .returning();
      if (rows[0]) return rows[0];
      const existing = await exec(e)
        .select()
        .from(feedRows)
        .where(and(eq(feedRows.id, id), eq(feedRows.userId, userId)))
        .limit(1);
      return existing[0] ?? null;
    },
    async markAllRead(
      e: Db | DbTx,
      userId: string,
      now: Date,
    ): Promise<number> {
      const rows = await exec(e)
        .update(feedRows)
        .set({ readAt: now })
        .where(and(eq(feedRows.userId, userId), isNull(feedRows.readAt)))
        .returning({ id: feedRows.id });
      return rows.length;
    },
    async insert(e: Db | DbTx, row: NewFeedRow): Promise<FeedRow> {
      const rows = await exec(e).insert(feedRows).values(row).returning();
      return rows[0];
    },
    async findById(
      e: Db | DbTx,
      userId: string,
      id: string,
    ): Promise<FeedRow | null> {
      const rows = await exec(e)
        .select()
        .from(feedRows)
        .where(and(eq(feedRows.id, id), eq(feedRows.userId, userId)))
        .limit(1);
      return rows[0] ?? null;
    },
    async purgeExpired(e: Db | DbTx, now: Date): Promise<number> {
      const readCutoff = new Date(now.getTime() - 30 * 24 * 3600 * 1000);
      const unreadCutoff = new Date(now.getTime() - 90 * 24 * 3600 * 1000);
      const rows = await exec(e)
        .delete(feedRows)
        .where(
          or(
            and(isNull(feedRows.readAt), lt(feedRows.createdAt, unreadCutoff)),
            and(
              sql`${feedRows.readAt} IS NOT NULL`,
              lt(feedRows.readAt, readCutoff),
            ),
          ),
        )
        .returning({ id: feedRows.id });
      return rows.length;
    },
    async deleteForUser(e: Db | DbTx, userId: string): Promise<number> {
      const rows = await exec(e)
        .delete(feedRows)
        .where(eq(feedRows.userId, userId))
        .returning({ id: feedRows.id });
      return rows.length;
    },
  };
}
export type FeedRowsRepo = ReturnType<typeof createFeedRowsRepo>;

export function createPrefsRepo() {
  return {
    async findByUserId(
      e: Db | DbTx,
      userId: string,
    ): Promise<NotificationPreferencesRow | null> {
      const rows = await exec(e)
        .select()
        .from(notificationPreferences)
        .where(eq(notificationPreferences.userId, userId))
        .limit(1);
      return rows[0] ?? null;
    },
    async upsert(
      e: Db | DbTx,
      row: NewNotificationPreferencesRow,
    ): Promise<NotificationPreferencesRow> {
      const rows = await exec(e)
        .insert(notificationPreferences)
        .values(row)
        .onConflictDoUpdate({
          target: notificationPreferences.userId,
          set: {
            refillAlerts: sql`COALESCE(${row.refillAlerts ?? null}, ${notificationPreferences.refillAlerts})`,
            careLinkNotifications: sql`COALESCE(${row.careLinkNotifications ?? null}, ${notificationPreferences.careLinkNotifications})`,
            updatedAt: new Date(),
          },
        })
        .returning();
      return rows[0];
    },
    async deleteForUser(e: Db | DbTx, userId: string): Promise<void> {
      await exec(e)
        .delete(notificationPreferences)
        .where(eq(notificationPreferences.userId, userId));
    },
  };
}
export type PrefsRepo = ReturnType<typeof createPrefsRepo>;

export function createPushSubsRepo() {
  return {
    async findByEndpoint(
      e: Db | DbTx,
      endpoint: string,
    ): Promise<PushSubscriptionRow | null> {
      const rows = await exec(e)
        .select()
        .from(pushSubscriptions)
        .where(eq(pushSubscriptions.endpoint, endpoint))
        .limit(1);
      return rows[0] ?? null;
    },
    async upsert(
      e: Db | DbTx,
      row: NewPushSubscriptionRow,
    ): Promise<PushSubscriptionRow> {
      // UNIQUE endpoint → cross-user reassignment = UPDATE user_id on conflict (HD-NTF-08)
      const rows = await exec(e)
        .insert(pushSubscriptions)
        .values(row)
        .onConflictDoUpdate({
          target: pushSubscriptions.endpoint,
          set: {
            userId: row.userId,
            p256dh: row.p256dh,
            auth: row.auth,
            lastSeenAt: new Date(),
          },
        })
        .returning();
      return rows[0];
    },
    async findById(
      e: Db | DbTx,
      id: string,
    ): Promise<PushSubscriptionRow | null> {
      const rows = await exec(e)
        .select()
        .from(pushSubscriptions)
        .where(eq(pushSubscriptions.id, id))
        .limit(1);
      return rows[0] ?? null;
    },
    async listForUser(
      e: Db | DbTx,
      userId: string,
    ): Promise<PushSubscriptionRow[]> {
      return exec(e)
        .select()
        .from(pushSubscriptions)
        .where(eq(pushSubscriptions.userId, userId))
        .orderBy(pushSubscriptions.createdAt, pushSubscriptions.id);
    },
    async listAll(e: Db | DbTx): Promise<PushSubscriptionRow[]> {
      return exec(e).select().from(pushSubscriptions);
    },
    async deleteById(e: Db | DbTx, id: string): Promise<void> {
      await exec(e)
        .delete(pushSubscriptions)
        .where(eq(pushSubscriptions.id, id));
    },
    async deleteOwn(
      e: Db | DbTx,
      userId: string,
      id: string,
    ): Promise<boolean> {
      const rows = await exec(e)
        .delete(pushSubscriptions)
        .where(
          and(
            eq(pushSubscriptions.id, id),
            eq(pushSubscriptions.userId, userId),
          ),
        )
        .returning({ id: pushSubscriptions.id });
      return rows.length > 0;
    },
    async deleteForUser(e: Db | DbTx, userId: string): Promise<number> {
      const rows = await exec(e)
        .delete(pushSubscriptions)
        .where(eq(pushSubscriptions.userId, userId))
        .returning({ id: pushSubscriptions.id });
      return rows.length;
    },
  };
}
export type PushSubsRepo = ReturnType<typeof createPushSubsRepo>;

export function createLedgerRepo() {
  return {
    async hasDedupKey(e: Db | DbTx, dedupKey: string): Promise<boolean> {
      const rows = await exec(e)
        .select({ id: deliveryLedger.id })
        .from(deliveryLedger)
        .where(eq(deliveryLedger.dedupKey, dedupKey))
        .limit(1);
      return rows.length > 0;
    },
    async insert(e: Db | DbTx, row: NewDeliveryLedgerRow): Promise<void> {
      await exec(e).insert(deliveryLedger).values(row);
    },
    async countEmailForDoseRecipient(
      e: Db | DbTx,
      doseId: string,
      recipientUserId: string,
    ): Promise<number> {
      const rows = await exec(e)
        .select({ c: sql<number>`count(*)::int` })
        .from(deliveryLedger)
        .where(
          and(
            eq(deliveryLedger.doseId, doseId),
            eq(deliveryLedger.recipientUserId, recipientUserId),
            eq(deliveryLedger.channel, "email"),
          ),
        );
      return Number(rows[0]?.c ?? 0);
    },
    async purgeExpired(e: Db | DbTx, now: Date): Promise<number> {
      const cutoff = new Date(now.getTime() - 30 * 24 * 3600 * 1000);
      const rows = await exec(e)
        .delete(deliveryLedger)
        .where(lt(deliveryLedger.sentAt, cutoff))
        .returning({ id: deliveryLedger.id });
      return rows.length;
    },
    async purgeForUser(e: Db | DbTx, userId: string): Promise<number> {
      const rows = await exec(e)
        .delete(deliveryLedger)
        .where(eq(deliveryLedger.recipientUserId, userId))
        .returning({ id: deliveryLedger.id });
      return rows.length;
    },
  };
}
export type LedgerRepo = ReturnType<typeof createLedgerRepo>;

export function createDedupRepo() {
  return {
    async hasAction(
      e: Db | DbTx,
      eventId: string,
      action: string,
    ): Promise<boolean> {
      const rows = await exec(e)
        .select({ eventId: processedEventMarkers.eventId })
        .from(processedEventMarkers)
        .where(
          and(
            eq(processedEventMarkers.eventId, eventId),
            eq(processedEventMarkers.action, action),
          ),
        )
        .limit(1);
      return rows.length > 0;
    },
    async markAction(
      e: Db | DbTx,
      eventId: string,
      action: string,
    ): Promise<void> {
      await exec(e)
        .insert(processedEventMarkers)
        .values({ eventId, action })
        .onConflictDoNothing();
    },
    async purgeExpired(e: Db | DbTx, now: Date): Promise<number> {
      const cutoff = new Date(now.getTime() - 30 * 24 * 3600 * 1000);
      const rows = await exec(e)
        .delete(processedEventMarkers)
        .where(lt(processedEventMarkers.processedAt, cutoff))
        .returning({ eventId: processedEventMarkers.eventId });
      return rows.length;
    },
  };
}
export type DedupRepo = ReturnType<typeof createDedupRepo>;

export function createConsumerOffsetsRepo() {
  return {
    async getOffset(e: Db | DbTx, consumer: string): Promise<number> {
      const rows = await exec(e).execute(
        sql`SELECT last_event_id::bigint AS v FROM consumer_offsets WHERE consumer_name = ${consumer}`,
      );
      return Number((rows.rows[0] as { v?: number } | undefined)?.v ?? 0);
    },
    async advanceOffset(
      e: Db | DbTx,
      consumer: string,
      eventId: number,
    ): Promise<void> {
      await exec(e).execute(sql`
        INSERT INTO consumer_offsets (consumer_name, last_event_id, updated_at)
        VALUES (${consumer}, ${eventId}::bigint, now())
        ON CONFLICT (consumer_name) DO UPDATE
          SET last_event_id = GREATEST(consumer_offsets.last_event_id, EXCLUDED.last_event_id),
              updated_at = now()`);
    },
  };
}
export type ConsumerOffsetsRepo = ReturnType<typeof createConsumerOffsetsRepo>;

// AccountDeleted single-tx purge across the 4 user-scoped tables (LD-NOT-14 —
// processed_event_markers carry no user PII and are NOT purged).
export async function purgeUserNotificationData(
  tx: DbTx,
  userId: string,
): Promise<void> {
  await createPushSubsRepo().deleteForUser(tx, userId);
  await createFeedRowsRepo().deleteForUser(tx, userId);
  await createPrefsRepo().deleteForUser(tx, userId);
  await createLedgerRepo().purgeForUser(tx, userId);
}

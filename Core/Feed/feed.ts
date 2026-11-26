import type { FeedItemDto, FeedListResponse } from "@kiro-ai-bit/contracts";
import { ValidationError, NotFoundError } from "../errors.js";
import type { FeedRowsRepo } from "@infrastructure/Persistence/repositories.js";
import type { Db, DbTx } from "@infrastructure/Persistence/db.js";
import type { Metrics } from "../metrics.js";

export const FEED_DEFAULT_LIMIT = 20;
export const FEED_MAX_LIMIT = 50;

export interface FeedDeps {
  db: Db | DbTx;
  feedRows: FeedRowsRepo;
  metrics?: Metrics;
}

// LD-NOT-04 — opaque keyset cursor = base64url JSON {c: ISO-8601, i: uuid}.
interface FeedCursor {
  c: string;
  i: string;
}

export function encodeFeedCursor(createdAt: Date, id: string): string {
  return Buffer.from(
    JSON.stringify({ c: createdAt.toISOString(), i: id }),
    "utf8",
  ).toString("base64url");
}

export function decodeFeedCursor(cursor: string): FeedCursor {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw new ValidationError("malformed cursor");
  }
  const p = parsed as Partial<FeedCursor>;
  if (
    typeof p.c !== "string" ||
    typeof p.i !== "string" ||
    Number.isNaN(Date.parse(p.c)) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(p.i)
  ) {
    throw new ValidationError("malformed cursor");
  }
  return { c: p.c, i: p.i };
}

function toDto(row: {
  id: string;
  type: string;
  title: string;
  body: string;
  createdAt: Date;
  readAt: Date | null;
}): FeedItemDto {
  return {
    id: row.id,
    type: row.type as FeedItemDto["type"],
    title: row.title,
    body: row.body,
    createdAt: row.createdAt.toISOString(),
    readAt: row.readAt ? row.readAt.toISOString() : null,
  };
}

export async function listFeed(
  deps: FeedDeps,
  userId: string,
  cursor: string | null,
  limit: number,
): Promise<FeedListResponse> {
  const decoded = cursor ? decodeFeedCursor(cursor) : null;
  const rows = await deps.feedRows.listPage(deps.db, userId, {
    cursorCreatedAt: decoded ? new Date(decoded.c) : null,
    cursorId: decoded?.i ?? null,
    limit,
  });
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const last = page[page.length - 1];
  deps.metrics?.incr("medo_notification_feed_rows_total", { op: "list" });
  return {
    items: page.map(toDto),
    nextCursor:
      hasMore && last ? encodeFeedCursor(last.createdAt, last.id) : null,
  };
}

export async function unreadCount(
  deps: FeedDeps,
  userId: string,
): Promise<{ unread: number }> {
  deps.metrics?.incr("medo_notification_unread_count_calls_total");
  return { unread: await deps.feedRows.unreadCount(deps.db, userId) };
}

export async function markRead(
  deps: FeedDeps,
  userId: string,
  notificationId: string,
): Promise<FeedItemDto> {
  const row = await deps.feedRows.markRead(
    deps.db,
    userId,
    notificationId,
    new Date(),
  );
  if (!row) throw new NotFoundError("notification not found");
  deps.metrics?.incr("medo_notification_feed_rows_total", { op: "mark_read" });
  return toDto(row);
}

export async function markAllRead(
  deps: FeedDeps,
  userId: string,
): Promise<{ marked: number }> {
  const marked = await deps.feedRows.markAllRead(deps.db, userId, new Date());
  deps.metrics?.incr("medo_notification_feed_rows_total", {
    op: "mark_all_read",
  });
  return { marked };
}

// feed-retention job — 90d unread / 30d-after-read (FR-NTF-024).
export async function purgeExpiredFeed(
  deps: FeedDeps,
  now: Date,
): Promise<{ deleted: number }> {
  return { deleted: await deps.feedRows.purgeExpired(deps.db, now) };
}

// Called by app-event-consumer reactions only — WebAPI never writes feed rows.
export async function insertFeedRow(
  deps: FeedDeps,
  row: {
    userId: string;
    type: "care_link" | "refill" | "system";
    title: string;
    body: string;
    createdAt?: Date;
  },
) {
  return deps.feedRows.insert(deps.db, {
    userId: row.userId,
    type: row.type,
    title: row.title,
    body: row.body,
    createdAt: row.createdAt ?? new Date(),
  });
}

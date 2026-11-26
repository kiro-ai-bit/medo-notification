import {
  check,
  index,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const FEED_TYPES = ["care_link", "refill", "system"] as const;
export type FeedType = (typeof FEED_TYPES)[number];

export const feedRows = pgTable(
  "feed_rows",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull(),
    type: text("type").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    readAt: timestamp("read_at", { withTimezone: true }),
  },
  (t) => [
    index("idx_feed_user_created").on(
      t.userId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    index("idx_feed_user_unread")
      .on(t.userId)
      .where(sql`${t.readAt} IS NULL`),
    index("idx_feed_retention").on(t.readAt),
    index("idx_feed_retention_unread")
      .on(t.createdAt)
      .where(sql`${t.readAt} IS NULL`),
    check("feed_rows_type", sql`${t.type} IN ('care_link','refill','system')`),
    check("feed_rows_title_len", sql`char_length(${t.title}) <= 200`),
    check("feed_rows_body_len", sql`char_length(${t.body}) <= 1000`),
  ],
);

export type FeedRow = typeof feedRows.$inferSelect;
export type NewFeedRow = typeof feedRows.$inferInsert;

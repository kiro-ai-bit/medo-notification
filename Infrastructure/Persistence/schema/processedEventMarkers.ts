import {
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

export const processedEventMarkers = pgTable(
  "processed_event_markers",
  {
    eventId: uuid("event_id").notNull(),
    action: text("action").notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.eventId, t.action] }),
    index("idx_markers_processed").on(t.processedAt),
  ],
);

export type ProcessedEventMarkerRow = typeof processedEventMarkers.$inferSelect;
export type NewProcessedEventMarkerRow =
  typeof processedEventMarkers.$inferInsert;

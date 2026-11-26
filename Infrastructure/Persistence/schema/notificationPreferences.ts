import { boolean, pgTable, timestamp, uuid } from "drizzle-orm/pg-core";

export const notificationPreferences = pgTable("notification_preferences", {
  userId: uuid("user_id").primaryKey(),
  refillAlerts: boolean("refill_alerts").notNull().default(true),
  careLinkNotifications: boolean("care_link_notifications")
    .notNull()
    .default(true),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export type NotificationPreferencesRow =
  typeof notificationPreferences.$inferSelect;
export type NewNotificationPreferencesRow =
  typeof notificationPreferences.$inferInsert;

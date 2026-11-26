CREATE TABLE "consumer_offsets" (
	"consumer_name" text PRIMARY KEY NOT NULL,
	"last_event_id" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "delivery_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"dedup_key" text NOT NULL,
	"kind" text NOT NULL,
	"dose_id" uuid,
	"window_class" text,
	"email_seq" smallint,
	"recipient_user_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"event_id" uuid,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_delivery_ledger_dedup_key" UNIQUE("dedup_key"),
	CONSTRAINT "delivery_ledger_kind" CHECK ("delivery_ledger"."kind" IN ('reminder-push','fallback-email','event-push','event-email')),
	CONSTRAINT "delivery_ledger_window_class" CHECK ("delivery_ledger"."window_class" IS NULL OR "delivery_ledger"."window_class" IN ('early','on-time','late','hourly','missed-lock')),
	CONSTRAINT "delivery_ledger_email_seq" CHECK ("delivery_ledger"."email_seq" IS NULL OR "delivery_ledger"."email_seq" IN (1,2)),
	CONSTRAINT "delivery_ledger_channel" CHECK ("delivery_ledger"."channel" IN ('push','email'))
);
--> statement-breakpoint
CREATE TABLE "feed_rows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"type" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone,
	CONSTRAINT "feed_rows_type" CHECK ("feed_rows"."type" IN ('care_link','refill','system')),
	CONSTRAINT "feed_rows_title_len" CHECK (char_length("feed_rows"."title") <= 200),
	CONSTRAINT "feed_rows_body_len" CHECK (char_length("feed_rows"."body") <= 1000)
);
--> statement-breakpoint
CREATE TABLE "notification_preferences" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"refill_alerts" boolean DEFAULT true NOT NULL,
	"care_link_notifications" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "processed_event_markers" (
	"event_id" uuid NOT NULL,
	"action" text NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "processed_event_markers_event_id_action_pk" PRIMARY KEY("event_id","action")
);
--> statement-breakpoint
CREATE TABLE "push_subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_push_subscriptions_endpoint" UNIQUE("endpoint")
);
--> statement-breakpoint
CREATE INDEX "idx_ledger_recipient" ON "delivery_ledger" USING btree ("recipient_user_id");--> statement-breakpoint
CREATE INDEX "idx_ledger_sent_at" ON "delivery_ledger" USING btree ("sent_at");--> statement-breakpoint
CREATE INDEX "idx_ledger_dose" ON "delivery_ledger" USING btree ("dose_id") WHERE "delivery_ledger"."dose_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_feed_user_created" ON "feed_rows" USING btree ("user_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_feed_user_unread" ON "feed_rows" USING btree ("user_id") WHERE "feed_rows"."read_at" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_feed_retention" ON "feed_rows" USING btree ("read_at");--> statement-breakpoint
CREATE INDEX "idx_feed_retention_unread" ON "feed_rows" USING btree ("created_at") WHERE "feed_rows"."read_at" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_markers_processed" ON "processed_event_markers" USING btree ("processed_at");--> statement-breakpoint
CREATE INDEX "idx_pushsubs_user" ON "push_subscriptions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "idx_pushsubs_last_seen" ON "push_subscriptions" USING btree ("last_seen_at");
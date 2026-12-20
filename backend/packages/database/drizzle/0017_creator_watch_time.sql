ALTER TABLE "playback_sessions" ADD COLUMN IF NOT EXISTS "last_progress_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "creator_analytics_daily" ADD COLUMN IF NOT EXISTS "watch_time_ms" bigint DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE "creator_analytics_daily" ADD CONSTRAINT "creator_analytics_daily_watch_time_nonnegative" CHECK ("creator_analytics_daily"."watch_time_ms" >= 0);
--> statement-breakpoint
INSERT INTO "analytics_projection_state" ("projection_name", "collection_started_at")
VALUES ('creator_watch_time', now())
ON CONFLICT ("projection_name") DO NOTHING;

CREATE TABLE "creator_analytics_daily" (
	"media_id" uuid NOT NULL,
	"day" date NOT NULL,
	"play_count" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "creator_analytics_daily_media_id_day_pk" PRIMARY KEY("media_id","day"),
	CONSTRAINT "creator_analytics_daily_play_count_nonnegative" CHECK ("creator_analytics_daily"."play_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "creator_analytics_processed_events" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "creator_analytics_daily" ADD CONSTRAINT "creator_analytics_daily_media_id_media_id_fk" FOREIGN KEY ("media_id") REFERENCES "public"."media"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "creator_analytics_daily_day_media_idx" ON "creator_analytics_daily" USING btree ("day","media_id");--> statement-breakpoint
CREATE INDEX "creator_analytics_processed_events_occurred_idx" ON "creator_analytics_processed_events" USING btree ("occurred_at");
--> statement-breakpoint
INSERT INTO "analytics_projection_state" ("projection_name", "collection_started_at")
VALUES ('creator_analytics', now())
ON CONFLICT ("projection_name") DO NOTHING;

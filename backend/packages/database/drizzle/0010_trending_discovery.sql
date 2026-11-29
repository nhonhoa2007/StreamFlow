CREATE TABLE "analytics_projection_state" (
	"projection_name" varchar(64) PRIMARY KEY NOT NULL,
	"collection_started_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "discovery_events" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"view_id" uuid NOT NULL,
	"source" varchar(20) NOT NULL,
	"event_type" varchar(20) NOT NULL,
	"media_id" uuid,
	"session_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "discovery_events_source_valid" CHECK ("discovery_events"."source" in ('trending', 'recent')),
	CONSTRAINT "discovery_events_shape_valid" CHECK ((
        ("discovery_events"."event_type" = 'impression' and "discovery_events"."media_id" is null and "discovery_events"."session_id" is null)
        or ("discovery_events"."event_type" = 'selection' and "discovery_events"."media_id" is not null and "discovery_events"."session_id" is null)
        or ("discovery_events"."event_type" = 'playback' and "discovery_events"."media_id" is not null and "discovery_events"."session_id" is not null)
      ))
);
--> statement-breakpoint
CREATE TABLE "media_playback_daily" (
	"media_id" uuid NOT NULL,
	"day" date NOT NULL,
	"play_count" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "media_playback_daily_media_id_day_pk" PRIMARY KEY("media_id","day"),
	CONSTRAINT "media_playback_daily_play_count_nonnegative" CHECK ("media_playback_daily"."play_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "trending_processed_events" (
	"event_id" uuid PRIMARY KEY NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "media_playback_daily" ADD CONSTRAINT "media_playback_daily_media_id_media_id_fk" FOREIGN KEY ("media_id") REFERENCES "public"."media"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "discovery_events_impression_view_idx" ON "discovery_events" USING btree ("view_id") WHERE "discovery_events"."event_type" = 'impression';--> statement-breakpoint
CREATE UNIQUE INDEX "discovery_events_selection_view_media_idx" ON "discovery_events" USING btree ("view_id","media_id") WHERE "discovery_events"."event_type" = 'selection';--> statement-breakpoint
CREATE UNIQUE INDEX "discovery_events_playback_session_idx" ON "discovery_events" USING btree ("session_id") WHERE "discovery_events"."event_type" = 'playback';--> statement-breakpoint
CREATE INDEX "discovery_events_created_source_type_idx" ON "discovery_events" USING btree ("created_at","source","event_type");--> statement-breakpoint
CREATE INDEX "media_playback_daily_day_media_idx" ON "media_playback_daily" USING btree ("day","media_id");--> statement-breakpoint
CREATE INDEX "outbox_events_playback_started_created_idx" ON "outbox_events" USING btree ("created_at","id") WHERE "outbox_events"."event_type" = 'playback.started';
--> statement-breakpoint
-- Start a new collection here. Historic events must not be backfilled implicitly.
INSERT INTO "analytics_projection_state" ("projection_name") VALUES ('trending')
ON CONFLICT ("projection_name") DO NOTHING;

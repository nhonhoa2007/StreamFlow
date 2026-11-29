CREATE TABLE "recommendation_feed_requests" (
	"day" date NOT NULL,
	"experiment" varchar(20) NOT NULL,
	"source" varchar(20) NOT NULL,
	"request_count" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "recommendation_feed_requests_day_experiment_source_pk" PRIMARY KEY("day","experiment","source"),
	CONSTRAINT "recommendation_feed_requests_experiment_valid" CHECK ("recommendation_feed_requests"."experiment" in ('control', 'treatment')),
	CONSTRAINT "recommendation_feed_requests_source_valid" CHECK ("recommendation_feed_requests"."source" in ('trending', 'recent', 'personalized')),
	CONSTRAINT "recommendation_feed_requests_personalized_experiment" CHECK ("recommendation_feed_requests"."source" <> 'personalized' or "recommendation_feed_requests"."experiment" = 'treatment'),
	CONSTRAINT "recommendation_feed_requests_count_nonnegative" CHECK ("recommendation_feed_requests"."request_count" >= 0)
);
--> statement-breakpoint
ALTER TABLE "discovery_events" DROP CONSTRAINT "discovery_events_source_valid";--> statement-breakpoint
ALTER TABLE "discovery_events" ADD COLUMN "experiment" varchar(20);--> statement-breakpoint
CREATE INDEX "favorites_user_created_idx" ON "favorites" USING btree ("user_id","created_at" DESC NULLS LAST,"media_id" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "discovery_events" ADD CONSTRAINT "discovery_events_experiment_valid" CHECK ("discovery_events"."experiment" is null or "discovery_events"."experiment" in ('control', 'treatment'));--> statement-breakpoint
ALTER TABLE "discovery_events" ADD CONSTRAINT "discovery_events_personalized_experiment" CHECK ("discovery_events"."source" <> 'personalized' or "discovery_events"."experiment" is not distinct from 'treatment');--> statement-breakpoint
ALTER TABLE "discovery_events" ADD CONSTRAINT "discovery_events_source_valid" CHECK ("discovery_events"."source" in ('trending', 'recent', 'personalized'));
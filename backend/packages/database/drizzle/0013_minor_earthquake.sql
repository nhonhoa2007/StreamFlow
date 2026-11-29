CREATE TYPE "public"."creator_notification_kind" AS ENUM('REVIEW_APPROVED', 'REVIEW_REJECTED', 'PUBLISHED');--> statement-breakpoint
CREATE TABLE "creator_notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_key" varchar(255) NOT NULL,
	"user_id" uuid NOT NULL,
	"media_id" uuid,
	"media_version" integer NOT NULL,
	"kind" "creator_notification_kind" NOT NULL,
	"media_title" varchar(255) NOT NULL,
	"message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "creator_notifications" ADD CONSTRAINT "creator_notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creator_notifications" ADD CONSTRAINT "creator_notifications_media_id_media_id_fk" FOREIGN KEY ("media_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "creator_notifications_event_key_idx" ON "creator_notifications" USING btree ("event_key");--> statement-breakpoint
CREATE INDEX "creator_notifications_user_created_idx" ON "creator_notifications" USING btree ("user_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "creator_notifications_user_read_created_idx" ON "creator_notifications" USING btree ("user_id","read_at","created_at" DESC NULLS LAST);
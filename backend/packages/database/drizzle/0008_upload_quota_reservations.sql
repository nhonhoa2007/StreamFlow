CREATE TYPE "public"."upload_quota_reservation_status" AS ENUM('RESERVED', 'CHARGED', 'RELEASED');--> statement-breakpoint
CREATE TABLE "upload_quota_reservations" (
	"session_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"day" varchar(10) NOT NULL,
	"expected_bytes" bigint NOT NULL,
	"status" "upload_quota_reservation_status" DEFAULT 'RESERVED' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "upload_quota" DROP CONSTRAINT "upload_quota_pkey";--> statement-breakpoint
ALTER TABLE "upload_quota" ADD CONSTRAINT "upload_quota_user_id_day_pk" PRIMARY KEY("user_id","day");--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "etag" varchar(255);--> statement-breakpoint
ALTER TABLE "upload_quota_reservations" ADD CONSTRAINT "upload_quota_reservations_session_id_upload_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."upload_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upload_quota_reservations" ADD CONSTRAINT "upload_quota_reservations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "upload_quota_reservations_user_status_idx" ON "upload_quota_reservations" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "upload_quota_reservations_day_status_idx" ON "upload_quota_reservations" USING btree ("day","status");--> statement-breakpoint
ALTER TABLE "upload_quota" DROP COLUMN "unfinished_count";
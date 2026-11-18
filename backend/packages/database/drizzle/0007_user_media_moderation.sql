CREATE TYPE "public"."asset_storage_scope" AS ENUM('PRIVATE', 'PUBLIC');--> statement-breakpoint
CREATE TYPE "public"."media_task_kind" AS ENUM('TRANSCODE', 'PUBLISH', 'DELETE', 'INVALIDATE_CACHE');--> statement-breakpoint
CREATE TYPE "public"."media_task_status" AS ENUM('PENDING', 'CLAIMED', 'DONE', 'FAILED');--> statement-breakpoint
CREATE TYPE "public"."moderation_status" AS ENUM('DRAFT', 'PENDING_REVIEW', 'APPROVED', 'REJECTED');--> statement-breakpoint
CREATE TYPE "public"."processing_status" AS ENUM('AWAITING_UPLOAD', 'QUEUED', 'PROCESSING', 'READY', 'FAILED');--> statement-breakpoint
CREATE TYPE "public"."publication_status" AS ENUM('UNPUBLISHED', 'PUBLISHING', 'PUBLISHED', 'FAILED', 'REMOVING', 'REMOVED');--> statement-breakpoint
CREATE TYPE "public"."review_decision" AS ENUM('APPROVED', 'REJECTED');--> statement-breakpoint
CREATE TABLE "media_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"media_id" uuid NOT NULL,
	"reviewer_id" uuid NOT NULL,
	"reviewed_version" integer NOT NULL,
	"processing_run_id" uuid,
	"decision" "review_decision" NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "media_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "media_task_kind" NOT NULL,
	"media_id" uuid,
	"payload" jsonb NOT NULL,
	"status" "media_task_status" DEFAULT 'PENDING' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lease_token" uuid,
	"lease_expires_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "upload_quota" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"day" varchar(10) NOT NULL,
	"unfinished_count" integer DEFAULT 0 NOT NULL,
	"reserved_bytes" bigint DEFAULT 0 NOT NULL,
	"charged_bytes" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "storage_scope" "asset_storage_scope" DEFAULT 'PUBLIC' NOT NULL;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "bucket" varchar(255);--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "processing_run_id" uuid;--> statement-breakpoint
ALTER TABLE "media" ADD COLUMN "owner_id" uuid;--> statement-breakpoint
ALTER TABLE "media" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "media" ADD COLUMN "processing_status" "processing_status" DEFAULT 'AWAITING_UPLOAD' NOT NULL;--> statement-breakpoint
ALTER TABLE "media" ADD COLUMN "moderation_status" "moderation_status" DEFAULT 'DRAFT' NOT NULL;--> statement-breakpoint
ALTER TABLE "media" ADD COLUMN "publication_status" "publication_status" DEFAULT 'UNPUBLISHED' NOT NULL;--> statement-breakpoint
ALTER TABLE "media" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "media" ADD COLUMN "submitted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "media" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "media" ADD COLUMN "processing_run_id" uuid;--> statement-breakpoint
ALTER TABLE "media" ADD COLUMN "progress_percent" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "media" ADD COLUMN "error_message" text;--> statement-breakpoint
ALTER TABLE "media" ADD COLUMN "rejection_reason" text;--> statement-breakpoint
ALTER TABLE "transcode_jobs" ADD COLUMN "media_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "media_reviews" ADD CONSTRAINT "media_reviews_media_id_media_id_fk" FOREIGN KEY ("media_id") REFERENCES "public"."media"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_reviews" ADD CONSTRAINT "media_reviews_reviewer_id_users_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_tasks" ADD CONSTRAINT "media_tasks_media_id_media_id_fk" FOREIGN KEY ("media_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upload_quota" ADD CONSTRAINT "upload_quota_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "media_reviews_media_created_idx" ON "media_reviews" USING btree ("media_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "media_tasks_status_available_idx" ON "media_tasks" USING btree ("status","available_at");--> statement-breakpoint
CREATE INDEX "media_tasks_media_status_idx" ON "media_tasks" USING btree ("media_id","status");--> statement-breakpoint
ALTER TABLE "media" ADD CONSTRAINT "media_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
-- Preserve legacy rows and library relations, but require an explicit upload and review before republication.
UPDATE "media" SET
	"status" = 'DRAFT',
	"processing_status" = 'AWAITING_UPLOAD',
	"moderation_status" = 'DRAFT',
	"publication_status" = 'UNPUBLISHED',
	"version" = 1,
	"updated_at" = now();
--> statement-breakpoint
-- Backfill ownership only when every upload session for the media agrees on one uploader.
WITH unambiguous_owners AS (
	SELECT media_id, MIN(user_id::text)::uuid AS user_id
	FROM upload_sessions
	WHERE media_id IS NOT NULL
	GROUP BY media_id
	HAVING COUNT(DISTINCT user_id) = 1
)
UPDATE "media" AS m SET "owner_id" = u.user_id
FROM unambiguous_owners AS u
WHERE m.id = u.media_id;

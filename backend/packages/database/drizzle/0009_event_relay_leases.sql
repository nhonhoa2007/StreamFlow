ALTER TABLE "outbox_events" ADD COLUMN "claimed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "outbox_events" ADD COLUMN "lease_token" uuid;--> statement-breakpoint
ALTER TABLE "outbox_events" ADD COLUMN "lease_expires_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "outbox_events_processing_lease_expiry_idx" ON "outbox_events" USING btree ("lease_expires_at") WHERE "outbox_events"."status" = 'PROCESSING';
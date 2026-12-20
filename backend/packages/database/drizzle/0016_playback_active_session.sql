ALTER TABLE "playback_sessions" ADD COLUMN IF NOT EXISTS "session_seq" bigserial NOT NULL;
--> statement-breakpoint
ALTER TABLE "playback_progress" ADD COLUMN IF NOT EXISTS "active_session_id" uuid REFERENCES "playback_sessions"("id") ON DELETE SET NULL;

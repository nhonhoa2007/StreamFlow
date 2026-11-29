CREATE TABLE "kkphim_library" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" varchar(32) DEFAULT 'kkphim' NOT NULL,
	"movie_id" varchar(255) NOT NULL,
	"slug" varchar(255) NOT NULL,
	"title" varchar(255) NOT NULL,
	"poster_url" text,
	"episode_key" varchar(255),
	"episode_name" varchar(255),
	"position_ms" integer DEFAULT 0 NOT NULL,
	"last_sequence" integer DEFAULT 0 NOT NULL,
	"active_session_id" uuid,
	"progress_updated_at" timestamp with time zone,
	"saved_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "kkphim_library_provider_valid" CHECK ("kkphim_library"."provider" = 'kkphim'),
	CONSTRAINT "kkphim_library_position_nonnegative" CHECK ("kkphim_library"."position_ms" >= 0),
	CONSTRAINT "kkphim_library_sequence_nonnegative" CHECK ("kkphim_library"."last_sequence" >= 0),
	CONSTRAINT "kkphim_library_episode_identity_consistent" CHECK (("kkphim_library"."episode_key" is null) = ("kkphim_library"."episode_name" is null))
);
--> statement-breakpoint
CREATE TABLE "kkphim_playback_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"library_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "kkphim_library" ADD CONSTRAINT "kkphim_library_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kkphim_playback_sessions" ADD CONSTRAINT "kkphim_playback_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kkphim_playback_sessions" ADD CONSTRAINT "kkphim_playback_sessions_library_id_kkphim_library_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."kkphim_library"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "kkphim_library_owner_movie_idx" ON "kkphim_library" USING btree ("user_id","provider","movie_id");--> statement-breakpoint
CREATE INDEX "kkphim_library_owner_saved_idx" ON "kkphim_library" USING btree ("user_id","saved_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "kkphim_playback_sessions_owner_created_idx" ON "kkphim_playback_sessions" USING btree ("user_id","created_at");
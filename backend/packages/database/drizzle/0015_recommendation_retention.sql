CREATE TABLE "recommendation_retention_exposures" (
	"retention_key" varchar(64) NOT NULL,
	"experiment_version" varchar(128) NOT NULL,
	"experiment" varchar(20) NOT NULL,
	"exposure_day" date NOT NULL,
	"first_exposed_at" timestamp with time zone NOT NULL,
	"returned_at" timestamp with time zone,
	"settled_at" timestamp with time zone,
	CONSTRAINT "recommendation_retention_exposures_key_valid" CHECK ("retention_key" ~ '^[a-f0-9]{64}$'),
	CONSTRAINT "recommendation_retention_exposures_version_valid" CHECK ("experiment_version" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
	CONSTRAINT "recommendation_retention_exposures_experiment_valid" CHECK ("experiment" in ('control', 'treatment')),
	CONSTRAINT "recommendation_retention_exposures_first_day_valid" CHECK (("first_exposed_at" at time zone 'UTC')::date = "exposure_day"),
	CONSTRAINT "recommendation_retention_exposures_return_day_valid" CHECK ("returned_at" is null or ("returned_at" at time zone 'UTC')::date = "exposure_day" + 7)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "recommendation_retention_exposures_version_key_idx" ON "recommendation_retention_exposures" USING btree ("experiment_version", "retention_key");
--> statement-breakpoint
CREATE INDEX "recommendation_retention_exposures_version_day_idx" ON "recommendation_retention_exposures" USING btree ("experiment_version", "exposure_day", "experiment");
--> statement-breakpoint
CREATE INDEX "recommendation_retention_exposures_key_day_idx" ON "recommendation_retention_exposures" USING btree ("retention_key", "exposure_day");
--> statement-breakpoint
CREATE TABLE "recommendation_retention_daily" (
	"experiment_version" varchar(128) NOT NULL,
	"exposure_day" date NOT NULL,
	"experiment" varchar(20) NOT NULL,
	"eligible_exposures" bigint DEFAULT 0 NOT NULL,
	"d7_returns" bigint DEFAULT 0 NOT NULL,
	"settled_at" timestamp with time zone NOT NULL,
	CONSTRAINT "recommendation_retention_daily_pk" PRIMARY KEY("experiment_version", "exposure_day", "experiment"),
	CONSTRAINT "recommendation_retention_daily_version_valid" CHECK ("experiment_version" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
	CONSTRAINT "recommendation_retention_daily_experiment_valid" CHECK ("experiment" in ('control', 'treatment')),
	CONSTRAINT "recommendation_retention_daily_eligible_nonnegative" CHECK ("eligible_exposures" >= 0),
	CONSTRAINT "recommendation_retention_daily_returns_nonnegative" CHECK ("d7_returns" >= 0),
	CONSTRAINT "recommendation_retention_daily_returns_bounded" CHECK ("d7_returns" <= "eligible_exposures")
);
--> statement-breakpoint
CREATE INDEX "recommendation_retention_daily_day_idx" ON "recommendation_retention_daily" USING btree ("exposure_day", "experiment_version");

import type {
  RecommendationExperiment,
  RecommendationRetentionMetricsResponse,
} from "@streamflow/contracts";
import type postgres from "postgres";
import type { DatabaseHandle } from "./client.js";

const DAY_MS = 86_400_000;
const DEFAULT_EXPERIMENT_VERSION = "local-v1";
const RETENTION_KEY_PATTERN = /^[a-f0-9]{64}$/;
const EXPERIMENT_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function validateRetentionKey(retentionKey: string): void {
  if (!RETENTION_KEY_PATTERN.test(retentionKey))
    throw new Error("INVALID_RECOMMENDATION_RETENTION_KEY");
}

function validateExperimentVersion(experimentVersion: string): void {
  if (!EXPERIMENT_VERSION_PATTERN.test(experimentVersion)) {
    throw new Error("INVALID_RECOMMENDATION_EXPERIMENT_VERSION");
  }
}

function utcDay(now: Date): string {
  if (!Number.isFinite(now.getTime())) throw new Error("INVALID_RECOMMENDATION_RETENTION_TIME");
  return now.toISOString().slice(0, 10);
}

export interface RecordRecommendationExposureInput {
  retentionKey: string;
  experimentVersion: string;
  experiment: RecommendationExperiment;
  observedAt: Date;
}

/** Inserts a signed recommendation exposure once per retention period and account key. */
export async function recordRecommendationExposure(
  client: postgres.Sql | postgres.TransactionSql,
  input: RecordRecommendationExposureInput,
): Promise<{ recorded: boolean }> {
  validateRetentionKey(input.retentionKey);
  validateExperimentVersion(input.experimentVersion);
  if (input.experiment !== "control" && input.experiment !== "treatment") {
    throw new Error("INVALID_RECOMMENDATION_EXPERIMENT");
  }
  const day = utcDay(input.observedAt);
  const rows = await client`
    INSERT INTO recommendation_retention_exposures (
      retention_key, experiment_version, experiment, exposure_day, first_exposed_at
    ) VALUES (
      ${input.retentionKey}, ${input.experimentVersion}, ${input.experiment},
      ${day}::date, ${input.observedAt.toISOString()}::timestamptz
    )
    ON CONFLICT (experiment_version, retention_key) DO NOTHING
    RETURNING retention_key
  `;
  return { recorded: rows.length > 0 };
}

export interface RecordPlaybackReturnInput {
  retentionKey: string;
  observedAt: Date;
}

/** Marks unreturned exposure rows for the exact D+7 UTC date, including retries safely. */
export async function recordPlaybackReturn(
  client: postgres.Sql | postgres.TransactionSql,
  input: RecordPlaybackReturnInput,
): Promise<{ recorded: boolean }> {
  validateRetentionKey(input.retentionKey);
  const day = utcDay(input.observedAt);
  const rows = await client`
    UPDATE recommendation_retention_exposures
    SET returned_at = ${input.observedAt.toISOString()}::timestamptz
    WHERE retention_key = ${input.retentionKey}
      AND exposure_day = ${day}::date - 7
      AND first_exposed_at <= ${input.observedAt.toISOString()}::timestamptz
      AND returned_at IS NULL
      AND settled_at IS NULL
    RETURNING experiment_version
  `;
  return { recorded: rows.length > 0 };
}

interface RetentionDailyRow {
  exposure_day: string;
  experiment: RecommendationExperiment;
  eligible_exposures: string;
  d7_returns: string;
}

interface RetentionImmatureRow {
  exposure_day: string;
  experiment: RecommendationExperiment;
}

export async function getRecommendationRetentionMetrics(
  handle: DatabaseHandle,
  options: { now?: Date; experimentVersion?: string } = {},
): Promise<RecommendationRetentionMetricsResponse> {
  const now = options.now ?? new Date();
  const today = utcDay(now);
  const experimentVersion = options.experimentVersion ?? DEFAULT_EXPERIMENT_VERSION;
  validateExperimentVersion(experimentVersion);

  const todayUtc = Date.parse(`${today}T00:00:00.000Z`);
  const windowStart = new Date(todayUtc - 29 * DAY_MS);
  const windowEnd = new Date(todayUtc + DAY_MS);
  const windowStartDay = windowStart.toISOString().slice(0, 10);

  await handle.client.begin(async (tx) => {
    await tx`
      WITH matured AS (
        UPDATE recommendation_retention_exposures
        SET settled_at = ${now.toISOString()}::timestamptz
        WHERE settled_at IS NULL
          AND first_exposed_at <= ${now.toISOString()}::timestamptz
          AND exposure_day < ${today}::date - 7
        RETURNING experiment_version, exposure_day, experiment, returned_at
      ), totals AS (
        SELECT experiment_version, exposure_day, experiment,
          count(*)::bigint AS eligible_exposures,
          count(*) FILTER (WHERE returned_at IS NOT NULL)::bigint AS d7_returns
        FROM matured
        GROUP BY experiment_version, exposure_day, experiment
      )
      INSERT INTO recommendation_retention_daily (
        experiment_version, exposure_day, experiment,
        eligible_exposures, d7_returns, settled_at
      )
      SELECT experiment_version, exposure_day, experiment,
        eligible_exposures, d7_returns, ${now.toISOString()}::timestamptz
      FROM totals
      ON CONFLICT (experiment_version, exposure_day, experiment) DO UPDATE SET
        eligible_exposures = recommendation_retention_daily.eligible_exposures + EXCLUDED.eligible_exposures,
        d7_returns = recommendation_retention_daily.d7_returns + EXCLUDED.d7_returns,
        settled_at = EXCLUDED.settled_at
    `;
    await tx`
      DELETE FROM recommendation_retention_daily
      WHERE exposure_day < ${windowStartDay}::date
    `;
  });

  const [daily, immature] = await Promise.all([
    handle.client<RetentionDailyRow[]>`
      SELECT exposure_day::text, experiment,
        eligible_exposures::text, d7_returns::text
      FROM recommendation_retention_daily
      WHERE experiment_version = ${experimentVersion}
        AND exposure_day >= ${windowStartDay}::date
        AND exposure_day <= ${today}::date
      ORDER BY exposure_day, experiment
    `,
    handle.client<RetentionImmatureRow[]>`
      SELECT exposure_day::text, experiment
      FROM recommendation_retention_exposures
      WHERE experiment_version = ${experimentVersion}
        AND settled_at IS NULL
        AND first_exposed_at <= ${now.toISOString()}::timestamptz
        AND exposure_day >= ${windowStartDay}::date
        AND exposure_day >= ${today}::date - 7
        AND exposure_day <= ${today}::date
      GROUP BY exposure_day, experiment
      ORDER BY exposure_day, experiment
    `,
  ]);

  const cohorts = new Map<string, RecommendationRetentionMetricsResponse["cohorts"][number]>();
  for (const row of daily) {
    const eligibleExposures = Number(row.eligible_exposures);
    const d7Returns = Number(row.d7_returns);
    cohorts.set(`${row.exposure_day}:${row.experiment}`, {
      exposureDay: row.exposure_day,
      experiment: row.experiment,
      eligibleExposures,
      d7Returns,
      d7Rate: eligibleExposures > 0 ? d7Returns / eligibleExposures : null,
      matured: true,
    });
  }
  for (const row of immature) {
    const key = `${row.exposure_day}:${row.experiment}`;
    if (cohorts.has(key)) continue;
    cohorts.set(key, {
      exposureDay: row.exposure_day,
      experiment: row.experiment,
      eligibleExposures: 0,
      d7Returns: 0,
      d7Rate: null,
      matured: false,
    });
  }

  return {
    asOf: now.toISOString(),
    windowStart: windowStart.toISOString(),
    windowEnd: windowEnd.toISOString(),
    experimentVersion,
    cohorts: [...cohorts.values()].sort(
      (a, b) =>
        a.exposureDay.localeCompare(b.exposureDay) || a.experiment.localeCompare(b.experiment),
    ),
  };
}

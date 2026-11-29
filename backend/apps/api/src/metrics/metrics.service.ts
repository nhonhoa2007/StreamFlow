import { Inject, Injectable } from "@nestjs/common";
import type { DatabaseHandle } from "@streamflow/database";
import { DATABASE_HANDLE_TOKEN } from "../constants.js";

interface RequestCounterEntry {
  method: string;
  route: string;
  status: number;
  count: number;
}

interface HistogramEntry {
  method: string;
  route: string;
  bucketCounts: number[];
  sum: number;
  count: number;
}

interface BacklogRow {
  status: string;
  count: number;
  oldest_age_seconds: number;
}

function gauge(name: string, help: string, samples: string[]): string[] {
  return [
    `# HELP ${name} ${help}`,
    `# TYPE ${name} gauge`,
    ...samples.map((sample) => `${name}${sample}`),
  ];
}

function backlogMetrics(
  name: string,
  description: string,
  statuses: readonly string[],
  rows: BacklogRow[],
): string[] {
  const readings = statuses.map((status) => {
    const row = rows.find((row) => row.status === status);
    return {
      labels: `{status="${status.toLowerCase()}"}`,
      count: row?.count ?? 0,
      age: row?.oldest_age_seconds ?? 0,
    };
  });
  return [
    ...gauge(
      `${name}_count`,
      `Number of ${description} by status`,
      readings.map(({ labels, count }) => `${labels} ${count}`),
    ),
    ...gauge(
      `${name}_oldest_age_seconds`,
      `Age in seconds since creation of the oldest ${description} item by status`,
      readings.map(({ labels, age }) => `${labels} ${age}`),
    ),
  ];
}

@Injectable()
export class MetricsService {
  private readonly requestCounters = new Map<string, RequestCounterEntry>();
  private readonly durationBuckets = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
  private readonly histograms = new Map<string, HistogramEntry>();

  constructor(
    @Inject(DATABASE_HANDLE_TOKEN)
    private readonly databaseHandle: DatabaseHandle,
  ) {}

  private escapeLabel(val: string): string {
    return val.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
  }

  recordHttpRequest(method: string, route: string, status: number, durationSeconds: number): void {
    // 1. Counter tracking with structured composite key
    const counterKey = `${method}\t${route}\t${status}`;
    let counterEntry = this.requestCounters.get(counterKey);
    if (!counterEntry) {
      counterEntry = { method, route, status, count: 0 };
      this.requestCounters.set(counterKey, counterEntry);
    }
    counterEntry.count += 1;

    // 2. Histogram tracking with cumulative bucket updates
    const histKey = `${method}\t${route}`;
    let histEntry = this.histograms.get(histKey);
    if (!histEntry) {
      histEntry = {
        method,
        route,
        bucketCounts: new Array(this.durationBuckets.length).fill(0),
        sum: 0,
        count: 0,
      };
      this.histograms.set(histKey, histEntry);
    }

    histEntry.count += 1;
    histEntry.sum += durationSeconds;

    const bucketIndex = this.durationBuckets.findIndex(
      (upperBound) => durationSeconds <= upperBound,
    );
    if (bucketIndex !== -1) histEntry.bucketCounts[bucketIndex] += 1;
  }

  async getMetricsText(): Promise<string> {
    const lines: string[] = [];

    // 1. http_requests_total (Counter)
    lines.push("# HELP http_requests_total Total number of HTTP requests processed");
    lines.push("# TYPE http_requests_total counter");
    for (const entry of this.requestCounters.values()) {
      lines.push(
        `http_requests_total{method="${this.escapeLabel(entry.method)}",route="${this.escapeLabel(entry.route)}",status="${entry.status}"} ${entry.count}`,
      );
    }
    if (this.requestCounters.size === 0) {
      lines.push('http_requests_total{method="GET",route="/",status="200"} 0');
    }

    // 2. http_request_duration_seconds (Histogram)
    lines.push("# HELP http_request_duration_seconds Latency of HTTP requests in seconds");
    lines.push("# TYPE http_request_duration_seconds histogram");
    for (const entry of this.histograms.values()) {
      const methodLabel = this.escapeLabel(entry.method);
      const routeLabel = this.escapeLabel(entry.route);

      let cumulative = 0;
      for (let i = 0; i < this.durationBuckets.length; i++) {
        cumulative += entry.bucketCounts[i];
        lines.push(
          `http_request_duration_seconds_bucket{method="${methodLabel}",route="${routeLabel}",le="${this.durationBuckets[i]}"} ${cumulative}`,
        );
      }
      lines.push(
        `http_request_duration_seconds_bucket{method="${methodLabel}",route="${routeLabel}",le="+Inf"} ${entry.count}`,
      );
      lines.push(
        `http_request_duration_seconds_sum{method="${methodLabel}",route="${routeLabel}"} ${entry.sum.toFixed(6)}`,
      );
      lines.push(
        `http_request_duration_seconds_count{method="${methodLabel}",route="${routeLabel}"} ${entry.count}`,
      );
    }
    if (this.histograms.size === 0) {
      lines.push('http_request_duration_seconds_bucket{method="GET",route="/",le="+Inf"} 0');
      lines.push('http_request_duration_seconds_sum{method="GET",route="/"} 0');
      lines.push('http_request_duration_seconds_count{method="GET",route="/"} 0');
    }

    const collectors = [
      ["postgres", this.collectPostgres()],
      ["media_tasks", this.collectMediaTasks()],
      ["outbox", this.collectOutbox()],
    ] as const;
    const results = await Promise.allSettled(collectors.map(([, collection]) => collection));
    lines.push(
      ...gauge(
        "metrics_collection_success",
        "Whether the named collector completed successfully for this scrape",
        results.map(
          (result, index) =>
            `{collector="${collectors[index][0]}"} ${result.status === "fulfilled" ? 1 : 0}`,
        ),
      ),
    );
    for (const result of results) {
      if (result.status === "fulfilled") lines.push(...result.value);
    }

    return `${lines.join("\n")}\n`;
  }

  private async collectPostgres(): Promise<string[]> {
    const [row] = await this.databaseHandle.client<
      { active: number; idle: number; total: number; max_connections: number }[]
    >`
      SELECT
        count(*) FILTER (WHERE state = 'active')::int AS active,
        count(*) FILTER (WHERE state = 'idle')::int AS idle,
        count(*)::int AS total,
        current_setting('max_connections')::int AS max_connections
      FROM pg_stat_activity
      WHERE backend_type = 'client backend'
    `;
    return [
      ...gauge("postgres_client_sessions", "PostgreSQL client sessions on the server by state", [
        `{state="active"} ${row.active}`,
        `{state="idle"} ${row.idle}`,
        `{state="other"} ${row.total - row.active - row.idle}`,
      ]),
      ...gauge("postgres_max_connections", "Configured PostgreSQL server connection limit", [
        ` ${row.max_connections}`,
      ]),
    ];
  }

  private async collectMediaTasks(): Promise<string[]> {
    const rows = await this.databaseHandle.client<(BacklogRow & { transcode_count: number })[]>`
      SELECT status, count(*)::int AS count,
        EXTRACT(EPOCH FROM now() - min(created_at))::float8 AS oldest_age_seconds,
        count(*) FILTER (WHERE kind = 'TRANSCODE')::int AS transcode_count
      FROM media_tasks
      WHERE status IN ('PENDING', 'CLAIMED')
      GROUP BY status
    `;
    const waiting = rows.find((row) => row.status === "PENDING")?.transcode_count ?? 0;
    const claimed = rows.find((row) => row.status === "CLAIMED")?.transcode_count ?? 0;
    return [
      ...backlogMetrics("media_tasks", "media tasks", ["PENDING", "CLAIMED"], rows),
      ...gauge("transcode_queue_waiting_jobs", "Pending transcode media tasks", [` ${waiting}`]),
      ...gauge("transcode_queue_active_jobs", "Claimed transcode media tasks", [` ${claimed}`]),
    ];
  }

  private async collectOutbox(): Promise<string[]> {
    const rows = await this.databaseHandle.client<BacklogRow[]>`
      SELECT status, count(*)::int AS count,
        EXTRACT(EPOCH FROM now() - min(created_at))::float8 AS oldest_age_seconds
      FROM outbox_events
      WHERE status IN ('PENDING', 'PROCESSING')
      GROUP BY status
    `;
    const pending = rows.find((row) => row.status === "PENDING")?.count ?? 0;
    return [
      ...backlogMetrics("outbox_events", "outbox events", ["PENDING", "PROCESSING"], rows),
      ...gauge("outbox_events_pending_count", "Pending outbox events", [` ${pending}`]),
    ];
  }
}

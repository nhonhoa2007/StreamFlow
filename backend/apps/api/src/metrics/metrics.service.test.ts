import type { DatabaseHandle } from "@streamflow/database";
import { expect, it, vi } from "vitest";
import { MetricsService } from "./metrics.service.js";

it("exposes each HTTP observation once across cumulative histogram buckets", async () => {
  const client = vi.fn().mockResolvedValue([]);
  const metrics = new MetricsService({ client } as unknown as DatabaseHandle);
  metrics.recordHttpRequest("GET", "/v1/media", 200, 0.01);
  metrics.recordHttpRequest("GET", "/v1/media", 200, 0.02);
  metrics.recordHttpRequest("GET", "/v1/media", 200, 11);

  const body = await metrics.getMetricsText();
  const histogram = body
    .split("\n")
    .filter((line) => line.startsWith("http_request_duration_seconds_bucket{"));
  expect(histogram.map((line) => Number(line.split(" ").at(-1)))).toEqual([
    0, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3,
  ]);
  expect(body).toContain('http_request_duration_seconds_count{method="GET",route="/v1/media"} 3');
});

it("omits readings for a failed collector and preserves zero from healthy collectors", async () => {
  const client = vi
    .fn()
    .mockResolvedValueOnce([{ active: 2, idle: 3, total: 5, max_connections: 100 }])
    .mockRejectedValueOnce(new Error("media task query failed"))
    .mockResolvedValueOnce([]);
  const metrics = new MetricsService({ client } as unknown as DatabaseHandle);

  const body = await metrics.getMetricsText();
  expect(body).toContain('metrics_collection_success{collector="postgres"} 1');
  expect(body).toContain('metrics_collection_success{collector="media_tasks"} 0');
  expect(body).toContain('metrics_collection_success{collector="outbox"} 1');
  expect(body).not.toContain("media_tasks_count");
  expect(body).not.toContain("media task query failed");
  expect(body).toContain('outbox_events_count{status="processing"} 0');
  expect(body).toContain('outbox_events_oldest_age_seconds{status="pending"} 0');
});

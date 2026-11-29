import { type DatabaseHandle, claimPendingOutboxEvents } from "@streamflow/database";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEventRelay } from "../src/relay.js";

vi.mock("@streamflow/database", () => ({
  claimPendingOutboxEvents: vi.fn(),
  markClaimedOutboxEventsPublished: vi.fn().mockResolvedValue(1),
  revertClaimedOutboxEvents: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@streamflow/logger", () => ({ createLogger: () => ({ warn: vi.fn() }) }));

const claim = vi.mocked(claimPendingOutboxEvents);
const event = {
  id: "event-id",
  aggregate_type: "playback",
  aggregate_id: "media-id",
  event_type: "playback.started",
  status: "PROCESSING",
  payload: {},
  created_at: new Date("2026-01-01T00:00:00Z"),
  lease_token: "lease-token",
};

describe("Event Relay scheduling", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    claim.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("drains consecutive full batches and yields after the configured burst", async () => {
    const relay = createEventRelay({
      dbHandle: {} as DatabaseHandle,
      batchSize: 1,
      maxBatchesPerPoll: 3,
      pollIntervalMs: 1_000,
      publisher: vi.fn().mockResolvedValue(undefined),
    });
    claim.mockResolvedValue([event]);

    try {
      relay.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(claim).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(999);
      expect(claim).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(1);
      expect(claim).toHaveBeenCalledTimes(6);
    } finally {
      await relay.close();
    }
  });

  it("increases error delays up to the cap and restores normal polling after recovery", async () => {
    const relay = createEventRelay({
      dbHandle: {} as DatabaseHandle,
      pollIntervalMs: 100,
      maxBackoffMs: 150,
    });
    const unavailable = new Error("PostgreSQL is unavailable");
    claim
      .mockRejectedValueOnce(unavailable)
      .mockRejectedValueOnce(unavailable)
      .mockRejectedValueOnce(unavailable)
      .mockResolvedValue([]);

    try {
      relay.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(claim).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(100);
      expect(claim).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(149);
      expect(claim).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(claim).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(150);
      expect(claim).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(100);
      expect(claim).toHaveBeenCalledTimes(5);
    } finally {
      await relay.close();
    }
  });
});

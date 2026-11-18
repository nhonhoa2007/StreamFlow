import { afterEach, describe, expect, it, vi } from "vitest";
import { startUploadCleanupScheduler } from "./upload-cleanup-scheduler.js";

describe("upload cleanup scheduler", () => {
  afterEach(() => vi.useRealTimers());

  it("runs cleanup at startup and repeats until stopped", async () => {
    vi.useFakeTimers();
    const cleanup = vi.fn().mockResolvedValue(0);
    const stop = startUploadCleanupScheduler(cleanup, 1_000);
    await Promise.resolve();

    expect(cleanup).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(cleanup).toHaveBeenCalledTimes(2);

    await stop();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(cleanup).toHaveBeenCalledTimes(2);
  });
});

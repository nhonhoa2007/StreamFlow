import { describe, expect, it } from "vitest";
import { ProgressSync } from "./progress-sync";
describe("playback progress synchronization", () => {
  it("advances beyond an existing server sequence after a new playback session", async () => {
    const writes: { sequence: number; positionMs: number }[] = [];
    const sync = new ProgressSync(
      async (payload) => {
        writes.push(payload);
        return writes.length === 1
          ? { data: { status: "ignored", lastSequence: 50, positionMs: 10000 } }
          : {
              data: {
                status: "updated",
                lastSequence: payload.sequence,
                positionMs: payload.positionMs,
              },
            };
      },
      () => {},
    );
    await sync.push(22000);
    expect(writes).toEqual([
      { sequence: 1, positionMs: 22000 },
      { sequence: 51, positionMs: 22000 },
    ]);
  });
  it("serializes writes and coalesces the latest position during a slow request", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const writes: number[] = [];
    const sync = new ProgressSync(
      async (payload) => {
        writes.push(payload.positionMs);
        if (writes.length === 1) await gate;
        return {
          data: {
            status: "updated",
            lastSequence: payload.sequence,
            positionMs: payload.positionMs,
          },
        };
      },
      () => {},
    );
    const done = sync.push(1000);
    void sync.push(2000);
    void sync.push(3000);
    release();
    await done;
    expect(writes).toEqual([1000, 3000]);
  });
  it("does not retry when superseded by a newer session", async () => {
    const writes: number[] = [];
    let errors = 0;
    const sync = new ProgressSync(
      async (payload) => {
        writes.push(payload.sequence);
        return {
          data: {
            status: "ignored",
            reason: "superseded_session",
            lastSequence: 1,
            positionMs: 55000,
          },
        };
      },
      () => {
        errors += 1;
      },
    );
    await sync.push(51000);
    expect(writes).toEqual([1]);
    expect(errors).toBe(1);
  });
  it("coalesces watchedMs across concurrent pushes and omits field when zero", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const payloads: Array<{ sequence: number; positionMs: number; watchedMs?: number }> = [];
    const sync = new ProgressSync(
      async (payload) => {
        payloads.push(payload);
        if (payloads.length === 1) await gate;
        return {
          data: {
            status: "updated",
            lastSequence: payload.sequence,
            positionMs: payload.positionMs,
          },
        };
      },
      () => {},
    );
    const done = sync.push(1000, 0);
    void sync.push(2000, 3000);
    void sync.push(3000, 4500);
    release();
    await done;
    expect(payloads).toEqual([
      { sequence: 1, positionMs: 1000 },
      { sequence: 2, positionMs: 3000, watchedMs: 7500 },
    ]);
  });
  it("resends watchedMs on stale-sequence retry and drops it when superseded", async () => {
    const retryPayloads: Array<{ sequence: number; positionMs: number; watchedMs?: number }> = [];
    const retrySync = new ProgressSync(
      async (payload) => {
        retryPayloads.push(payload);
        return retryPayloads.length === 1
          ? {
              data: {
                status: "ignored",
                reason: "stale_sequence",
                lastSequence: 10,
                positionMs: 5000,
              },
            }
          : {
              data: {
                status: "updated",
                lastSequence: payload.sequence,
                positionMs: payload.positionMs,
              },
            };
      },
      () => {},
    );
    await retrySync.push(6000, 4000);
    expect(retryPayloads).toEqual([
      { sequence: 1, positionMs: 6000, watchedMs: 4000 },
      { sequence: 11, positionMs: 6000, watchedMs: 4000 },
    ]);

    const supersededPayloads: Array<{ sequence: number; positionMs: number; watchedMs?: number }> =
      [];
    const supersededSync = new ProgressSync(
      async (payload) => {
        supersededPayloads.push(payload);
        return {
          data: {
            status: "ignored",
            reason: "superseded_session",
            lastSequence: 2,
            positionMs: 9000,
          },
        };
      },
      () => {},
    );
    await supersededSync.push(7000, 5000);
    expect(supersededPayloads).toEqual([{ sequence: 1, positionMs: 7000, watchedMs: 5000 }]);
  });
});

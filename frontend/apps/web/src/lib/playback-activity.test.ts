import { describe, expect, it, vi } from "vitest";
import { PlaybackActivityTracker } from "./playback-activity";

describe("authenticated playback activity", () => {
  it("confirms actual playback once for an active authenticated request", async () => {
    const send = vi.fn().mockResolvedValue({ data: { recorded: true } });
    const tracker = new PlaybackActivityTracker(send);
    tracker.begin(12, "account-token", null);

    await tracker.playing(12, "session-12");
    expect(send).not.toHaveBeenCalled();
    tracker.setSession(12, "session-12");
    await tracker.playing(12, "session-12");
    await tracker.playing(12, "session-12");

    expect(send).toHaveBeenCalledExactlyOnceWith("account-token", "session-12");
  });

  it("ignores guest and sessionless playback", async () => {
    const send = vi.fn();
    const tracker = new PlaybackActivityTracker(send);

    tracker.begin(1, null, null);
    tracker.setSession(1, "guest-session");
    await tracker.playing(1, "guest-session");

    tracker.begin(2, "account-token", null);
    await tracker.playing(2, "session-unavailable");
    expect(send).not.toHaveBeenCalled();
  });

  it("rejects stale request and session callbacks", async () => {
    const send = vi.fn();
    const tracker = new PlaybackActivityTracker(send);
    tracker.begin(2, "account-token", "current-session");

    await tracker.playing(1, "old-session");
    await tracker.playing(2, "old-session");
    await tracker.playing(2, "current-session");

    expect(send).toHaveBeenCalledExactlyOnceWith("account-token", "current-session");
  });

  it("does not confirm a pause and replay twice", async () => {
    const send = vi.fn().mockResolvedValue({ data: { recorded: true } });
    const tracker = new PlaybackActivityTracker(send);
    tracker.begin(7, "account-token", "session-7");

    await tracker.playing(7, "session-7");
    // Pause has no confirmation callback; the next onPlaying is a replay.
    await tracker.playing(7, "session-7");

    expect(send).toHaveBeenCalledExactlyOnceWith("account-token", "session-7");
  });

  it("absorbs transport failures without interrupting playback or retrying callbacks", async () => {
    const send = vi.fn().mockRejectedValue(new Error("offline"));
    const tracker = new PlaybackActivityTracker(send);
    tracker.begin(4, "account-token", "session-4");

    await expect(tracker.playing(4, "session-4")).resolves.toBeUndefined();
    await expect(tracker.playing(4, "session-4")).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledExactlyOnceWith("account-token", "session-4");
  });
});

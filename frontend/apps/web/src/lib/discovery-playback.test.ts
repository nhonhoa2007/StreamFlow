import { describe, expect, it, vi } from "vitest";
import { discoveryItems } from "../../test-fixtures/discovery";
import { DiscoveryPlaybackTracker } from "./discovery-playback";

const item = discoveryItems[0];
const attribution = { token: "signed-context" };

describe("actual discovery playback", () => {
  it("does not confirm on selection or session creation, then confirms playing only once", async () => {
    const send = vi.fn().mockResolvedValue({ data: { recorded: true } });
    const tracker = new DiscoveryPlaybackTracker(send);
    tracker.begin(1, item.id, "account-token", attribution);
    expect(send).not.toHaveBeenCalled();
    await tracker.playing(1, item.id, null);
    expect(send).not.toHaveBeenCalled();
    await tracker.playing(1, item.id, "session");
    await tracker.playing(1, item.id, "session");
    expect(send).toHaveBeenCalledExactlyOnceWith("account-token", "session", {
      eventId: expect.any(String),
      token: attribution.token,
    });
  });

  it("ignores late playing events and clears attribution for an unrelated new play", async () => {
    const send = vi.fn();
    const tracker = new DiscoveryPlaybackTracker(send);
    tracker.begin(2, item.id, "account-token", attribution);
    await tracker.playing(1, item.id, "old-session");
    await tracker.playing(2, discoveryItems[1].id, "session");
    expect(send).not.toHaveBeenCalled();
    tracker.begin(3, item.id, "account-token");
    await tracker.playing(2, item.id, "session");
    await tracker.playing(3, item.id, "session");
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps guest playback outside authenticated starts and clears stopped attempts", async () => {
    const send = vi.fn();
    const tracker = new DiscoveryPlaybackTracker(send);
    tracker.begin(1, item.id, null, attribution);
    await tracker.playing(1, item.id, null);
    tracker.begin(2, item.id, "account-token", attribution);
    tracker.clear();
    await tracker.playing(2, item.id, "session");
    expect(send).not.toHaveBeenCalled();
  });

  it("absorbs confirmation failures without failing the player event handler", async () => {
    const send = vi.fn().mockRejectedValue(new Error("offline"));
    const tracker = new DiscoveryPlaybackTracker(send);
    tracker.begin(1, item.id, "account-token", attribution);
    await expect(tracker.playing(1, item.id, "session")).resolves.toBeUndefined();
    await tracker.playing(1, item.id, "session");
    expect(send).toHaveBeenCalledTimes(1);
  });
});

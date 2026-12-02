import { afterEach, describe, expect, it, vi } from "vitest";
import { authenticatedFetch } from "./auth-fetch";
import { confirmPlaybackActivity } from "./playback-api";

vi.mock("./auth-fetch", () => ({ authenticatedFetch: vi.fn() }));
afterEach(() => vi.restoreAllMocks());

describe("playback activity transport", () => {
  it("sends an authenticated empty-body playing confirmation", async () => {
    vi.mocked(authenticatedFetch).mockResolvedValueOnce(Response.json({ recorded: true }));

    await expect(
      confirmPlaybackActivity("account-token", "session/id", "http://api.test"),
    ).resolves.toEqual({ data: { recorded: true } });
    expect(authenticatedFetch).toHaveBeenCalledWith(
      "http://api.test/v1/playback/sessions/session%2Fid/playing",
      "account-token",
      { method: "POST", keepalive: true },
    );
  });

  it("absorbs invalid responses and transport failures", async () => {
    vi.mocked(authenticatedFetch)
      .mockResolvedValueOnce(Response.json({ recorded: "yes" }))
      .mockRejectedValueOnce(new Error("offline"));

    await expect(confirmPlaybackActivity("token", "session")).resolves.toEqual({
      error: expect.any(String),
    });
    await expect(confirmPlaybackActivity("token", "session")).resolves.toEqual({
      error: expect.any(String),
    });
  });
});

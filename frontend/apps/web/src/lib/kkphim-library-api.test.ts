import { afterEach, describe, expect, it, vi } from "vitest";
import { authenticatedFetch } from "./auth-fetch";
import {
  fetchKkphimLibrary,
  removeKkphimMovie,
  saveKkphimMovie,
  startKkphimPlayback,
  updateKkphimPlaybackProgress,
} from "./kkphim-library-api";

vi.mock("./auth-fetch", () => ({ authenticatedFetch: vi.fn() }));

const item = {
  provider: "kkphim" as const,
  movieId: "film:2026.01",
  slug: "hanh-trinh-moi",
  title: "Hành Trình Mới",
  posterUrl: "https://phimimg.com/hanh-trinh-moi.jpg",
  savedAt: "2026-11-26T00:00:00.000Z",
  progress: {
    episodeKey: "tap-4",
    episodeName: "4",
    positionMs: 32500,
    lastSequence: 0,
    updatedAt: "2026-11-26T00:00:00.000Z",
  },
};

function respond(body: unknown, status = 200) {
  vi.mocked(authenticatedFetch).mockResolvedValueOnce(
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }),
  );
}

afterEach(() => vi.resetAllMocks());

describe("KKPhim library API", () => {
  it("loads only the authenticated account's provider library", async () => {
    respond({ items: [item] });

    expect(await fetchKkphimLibrary("access-token", "http://api.local")).toEqual({
      data: { items: [item] },
    });
    expect(authenticatedFetch).toHaveBeenCalledWith(
      "http://api.local/v1/library/kkphim/movies",
      "access-token",
      { cache: "no-store", method: "GET" },
    );
  });

  it("saves and removes a provider movie without using local media endpoints", async () => {
    respond(item);
    expect(
      await saveKkphimMovie(
        "access-token",
        item.movieId,
        {
          slug: item.slug,
          title: item.title,
          posterUrl: item.posterUrl,
        },
        "http://api.local",
      ),
    ).toEqual({ data: item });
    expect(authenticatedFetch).toHaveBeenLastCalledWith(
      "http://api.local/v1/library/kkphim/movies/film%3A2026.01",
      "access-token",
      expect.objectContaining({ method: "PUT" }),
    );

    respond({ saved: false });
    expect(await removeKkphimMovie("access-token", item.movieId, "http://api.local")).toEqual({
      data: { saved: false },
    });
    expect(authenticatedFetch).toHaveBeenLastCalledWith(
      "http://api.local/v1/library/kkphim/movies/film%3A2026.01",
      "access-token",
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("starts a saved episode and sends monotonic progress to its playback session", async () => {
    respond({
      sessionId: "00000000-0000-4000-8000-000000000001",
      positionMs: 32500,
      lastSequence: 0,
    });
    expect(
      await startKkphimPlayback(
        "access-token",
        item.movieId,
        { episodeKey: item.progress.episodeKey, episodeName: item.progress.episodeName },
        "http://api.local",
      ),
    ).toEqual({
      data: {
        sessionId: "00000000-0000-4000-8000-000000000001",
        positionMs: 32500,
        lastSequence: 0,
      },
    });

    respond({ status: "updated", positionMs: 40000, lastSequence: 1 });
    expect(
      await updateKkphimPlaybackProgress(
        "access-token",
        "00000000-0000-4000-8000-000000000001",
        { sequence: 1, positionMs: 40000 },
        "http://api.local",
      ),
    ).toEqual({ data: { status: "updated", positionMs: 40000, lastSequence: 1 } });
    expect(authenticatedFetch).toHaveBeenLastCalledWith(
      "http://api.local/v1/library/kkphim/playback-sessions/00000000-0000-4000-8000-000000000001/progress",
      "access-token",
      expect.objectContaining({ method: "PUT" }),
    );
  });

  it("rejects malformed API payloads and reports request failures", async () => {
    respond({ items: [{ ...item, movieId: "" }] });
    expect(await fetchKkphimLibrary("access-token", "http://api.local")).toMatchObject({
      error: expect.any(String),
    });
    respond({ message: "unauthorized" }, 401);
    expect(await fetchKkphimLibrary("access-token", "http://api.local")).toMatchObject({
      error: expect.any(String),
    });
  });
});

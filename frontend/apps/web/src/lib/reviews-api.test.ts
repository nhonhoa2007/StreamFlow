import { afterEach, describe, expect, it, vi } from "vitest";
import { approveReview, listReviews, rejectReview, retryReviewPublication } from "./reviews-api";

const mediaId = "b938c322-f895-4ac4-8e17-b0096712cbbd";
const baseUrl = "https://api.streamflow.test";
const request = { token: "admin", baseUrl };

afterEach(() => vi.unstubAllGlobals());

describe("moderation requests", () => {
  it("preserves stale versions and requires a reason for rejection", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockImplementation(() =>
        Promise.resolve(Response.json({ message: "Version changed" }, { status: 409 })),
      );
    vi.stubGlobal("fetch", fetch);
    expect(await rejectReview(request, mediaId, 2, "  ")).toMatchObject({ status: 400 });
    expect(fetch).not.toHaveBeenCalled();
    expect(await rejectReview(request, mediaId, 2, " Add credits ")).toMatchObject({ status: 409 });
    expect(await approveReview(request, mediaId, 2)).toMatchObject({ status: 409 });
    expect(fetch.mock.calls[0]?.[0]).toBe(`${baseUrl}/v1/admin/reviews/${mediaId}/reject`);
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ expectedVersion: 2, reason: "Add credits" }),
    });
    expect(fetch.mock.calls[1]?.[0]).toBe(`${baseUrl}/v1/admin/reviews/${mediaId}/approve`);
  });

  it("uses the separate list and retry for failed publications", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ items: [], hasMore: false, nextCursor: null }))
      .mockResolvedValueOnce(Response.json({ message: "No access" }, { status: 403 }));
    vi.stubGlobal("fetch", fetch);
    await listReviews(request, "failed-publications", { type: "AUDIO" });
    expect(await retryReviewPublication(request, mediaId, 4)).toMatchObject({ status: 403 });
    expect(fetch.mock.calls[0]?.[0]).toBe(
      `${baseUrl}/v1/admin/reviews/failed-publications?type=AUDIO`,
    );
    expect(fetch.mock.calls[1]?.[0]).toBe(
      `${baseUrl}/v1/admin/reviews/${mediaId}/retry-publication`,
    );
    expect(fetch.mock.calls[1]?.[1]).toMatchObject({
      body: JSON.stringify({ expectedVersion: 4 }),
    });
  });
});

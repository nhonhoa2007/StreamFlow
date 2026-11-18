import { afterEach, describe, expect, it, vi } from "vitest";
import { deleteAdminMedia, fetchAdminMedia, updateAdminMedia } from "./admin-api";

afterEach(() => vi.restoreAllMocks());
const media = {
  id: "11111111-1111-1111-1111-111111111111",
  type: "VIDEO",
  title: "Film",
  slug: "film",
  durationMs: null,
  status: "DRAFT",
  version: 2,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
describe("admin api", () => {
  it("lists media with the admin bearer token", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify([media]), { status: 200 }));
    const result = await fetchAdminMedia("token", "http://api");
    expect(result.data?.[0].slug).toBe("film");
    expect(fetchMock).toHaveBeenCalledWith(
      "http://api/v1/admin/media",
      expect.objectContaining({
        headers: new Headers({ Authorization: "Bearer token", "Content-Type": "application/json" }),
      }),
    );
  });
  it("returns structured validation errors", async () => {
    const result = await updateAdminMedia(
      "token",
      media.id,
      { expectedVersion: 2, durationMs: -1 },
      "http://api",
    );
    expect(result.error).toBe("Invalid media update.");
  });
  it("passes the media version when deleting inventory rows", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(Response.json({ status: "removal_queued" }));
    const result = await deleteAdminMedia("token", media.id, media.version, "http://api");
    expect(result.data).toEqual({ status: "removal_queued" });
    expect(fetchMock).toHaveBeenCalledWith(
      `http://api/v1/admin/media/${media.id}`,
      expect.objectContaining({
        method: "DELETE",
        body: JSON.stringify({ expectedVersion: media.version }),
      }),
    );
  });
});

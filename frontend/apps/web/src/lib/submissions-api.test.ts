import { afterEach, describe, expect, it, vi } from "vitest";
import {
  completeCreatorUpload,
  createCreatorUpload,
  deleteMyMedia,
  listMyMedia,
  retryMyProcessing,
  updateMyMedia,
} from "./submissions-api";

const mediaId = "b938c322-f895-4ac4-8e17-b0096712cbbd";
const uploadId = "bfcb2205-8083-48d9-b876-b77b6b0d519d";
const baseUrl = "https://api.streamflow.test";
const request = { token: "access", baseUrl };

afterEach(() => vi.unstubAllGlobals());

describe("creator submission requests", () => {
  it("initializes a user upload with its description and retries the same completion", async () => {
    const upload = {
      mediaId,
      uploadId,
      presignedUrl: "https://storage.streamflow.test/upload",
      objectKey: "raw/item",
      expiresAt: "2026-11-11T14:15:00.000Z",
    };
    const complete = {
      status: "ALREADY_COMPLETED",
      mediaId,
      assetId: uploadId,
      objectKey: "raw/item",
      sizeBytes: 100,
      processingStatus: "QUEUED",
      processingRunId: uploadId,
    };
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json(upload))
      .mockResolvedValueOnce(Response.json({ message: "Try again" }, { status: 503 }))
      .mockResolvedValueOnce(Response.json(complete));
    vi.stubGlobal("fetch", fetch);
    const data = {
      title: "Demo audio",
      description: "Original recording",
      filename: "demo.wav",
      expectedSize: 100,
      type: "AUDIO",
      mimeType: "audio/wav",
    } as const;
    expect(await createCreatorUpload(request, data)).toEqual({ status: 200, data: upload });
    expect(await completeCreatorUpload(request, uploadId)).toMatchObject({ status: 503 });
    expect(await completeCreatorUpload(request, uploadId)).toEqual({ status: 200, data: complete });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      `${baseUrl}/v1/uploads/init`,
      `${baseUrl}/v1/uploads/${uploadId}/complete`,
      `${baseUrl}/v1/uploads/${uploadId}/complete`,
    ]);
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toEqual(data);
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("authorization")).toBe(
      "Bearer access",
    );
  });

  it("encodes cursors and retains a metadata version conflict", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ items: [], hasMore: false, nextCursor: null }))
      .mockResolvedValueOnce(Response.json({ message: "Version changed" }, { status: 409 }));
    vi.stubGlobal("fetch", fetch);
    expect(await listMyMedia(request, { cursor: "x+&y", limit: 20 })).toMatchObject({
      status: 200,
    });
    expect(await updateMyMedia(request, mediaId, { title: "Changed", expectedVersion: 2 })).toEqual(
      { status: 409, error: "Version changed" },
    );
    expect(fetch.mock.calls[0]?.[0]).toBe(`${baseUrl}/v1/me/media?cursor=x%2B%26y&limit=20`);
    expect(fetch.mock.calls[1]?.[1]).toMatchObject({
      method: "PATCH",
      body: JSON.stringify({ title: "Changed", expectedVersion: 2 }),
    });
  });

  it("uses versioned processing retries and recognizes successful empty deletions", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({ message: "Not available" }, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetch);
    await retryMyProcessing(request, mediaId, 3);
    expect(await deleteMyMedia(request, mediaId, 3)).toEqual({ status: 204, data: true });
    expect(fetch.mock.calls[0]?.[0]).toBe(`${baseUrl}/v1/me/media/${mediaId}/retry-processing`);
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({
      body: JSON.stringify({ expectedVersion: 3 }),
    });
    expect(fetch.mock.calls[1]?.[1]).toMatchObject({
      method: "DELETE",
      body: JSON.stringify({ expectedVersion: 3 }),
    });
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type UploadAttempt,
  getCreatorFileMime,
  isExpiredUpload,
  runCreatorUpload,
} from "./creator-upload";

describe("creator file selection", () => {
  it("accepts native MIME types, aliases and known extensions when MIME is missing", () => {
    expect(getCreatorFileMime({ name: "interview.wav", type: "audio/x-wav" }, "AUDIO")).toBe(
      "audio/wav",
    );
    expect(getCreatorFileMime({ name: "clip.MOV", type: "" }, "VIDEO")).toBe("video/quicktime");
    expect(getCreatorFileMime({ name: "clip.webm", type: "video/webm" }, "VIDEO")).toBe(
      "video/webm",
    );
  });

  it("rejects type mismatches and unsupported MIME types", () => {
    expect(getCreatorFileMime({ name: "clip.mp4", type: "video/mp4" }, "AUDIO")).toBeUndefined();
    expect(getCreatorFileMime({ name: "track.mp3", type: "text/plain" }, "AUDIO")).toBeUndefined();
  });

  it("distinguishes expiry from a recoverable verification error", () => {
    expect(isExpiredUpload(400, "Upload session has expired")).toBe(true);
    expect(isExpiredUpload(410, "Unavailable")).toBe(true);
    expect(isExpiredUpload(400, "Upload could not be verified")).toBe(false);
  });
});

describe("creator upload transfer and verification", () => {
  const uploadId = "14232c80-cf0f-4abe-9fe4-df0d03d401f7";
  const mediaId = "2386059a-5c5b-4295-840d-8ef398b228cb";
  const open = vi.fn();
  const setRequestHeader = vi.fn();
  const send = vi.fn();

  class FakeUpload extends EventTarget {
    upload = new EventTarget();
    status = 200;
    open = open;
    setRequestHeader = setRequestHeader;

    send(file: File) {
      send(file);
      this.upload.dispatchEvent(
        Object.assign(new Event("progress"), {
          lengthComputable: true,
          loaded: 2,
          total: 5,
        }),
      );
      this.dispatchEvent(new Event("load"));
      this.dispatchEvent(new Event("loadend"));
    }
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("reports progress and retries verification using the same upload without sending the file again", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        Response.json({
          uploadId,
          mediaId,
          objectKey: "raw/demo.mp4",
          presignedUrl: "https://storage.streamflow.test/raw/demo.mp4",
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ message: "Private storage unavailable" }, { status: 503 }),
      )
      .mockResolvedValueOnce(
        Response.json({
          status: "ALREADY_COMPLETED",
          mediaId,
          assetId: uploadId,
          objectKey: "raw/demo.mp4",
          sizeBytes: 5,
          processingStatus: "QUEUED",
          processingRunId: uploadId,
        }),
      );
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("XMLHttpRequest", FakeUpload);

    let attempt: UploadAttempt | undefined;
    const onProgress = vi.fn();
    const input = {
      token: "token",
      type: "VIDEO" as const,
      title: "Demo",
      description: "",
      file: new File(["video"], "demo.mp4", { type: "video/mp4" }),
      signal: new AbortController().signal,
      onAttempt: (current?: UploadAttempt) => {
        attempt = current;
      },
      onPhase: vi.fn(),
      onProgress,
    };
    expect((await runCreatorUpload(input)).error).toMatch(/Retry verification/);
    expect(attempt).toMatchObject({ session: { uploadId }, transferred: true });
    expect(await runCreatorUpload({ ...input, attempt })).toEqual({ mediaId });
    expect(onProgress).toHaveBeenLastCalledWith(40);
    expect(open).toHaveBeenCalledWith("PUT", "https://storage.streamflow.test/raw/demo.mp4");
    expect(setRequestHeader.mock.calls).toEqual([["Content-Type", "video/mp4"]]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      "/v1/uploads/init",
      `/v1/uploads/${uploadId}/complete`,
      `/v1/uploads/${uploadId}/complete`,
    ]);
  });
});

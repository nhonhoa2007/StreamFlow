import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { createObjectStore } from "../src/object-store.js";

const settings = {
  provider: "minio" as const,
  endpoint: "http://127.0.0.1:9000",
  privateBucket: "stream-flow-private",
  publicBucket: "stream-flow",
  accessKeyId: "test-access",
  secretAccessKey: "test-secret",
};
const mediaId = "4d0fcd4c-5efb-45c1-b0b4-7a9e0bfb1dc7";
const runId = "77f6a84e-9e0d-4f3a-b590-e6734bbc9e8a";
const original = `originals/${mediaId}/file/file.mp3`;

describe("object store bucket scoping", () => {
  it("always signs a client upload for the private bucket", async () => {
    const store = createObjectStore(settings);
    const result = await store.presignUpload({
      key: "originals/4d0fcd4c-5efb-45c1-b0b4-7a9e0bfb1dc7/file/file.mp3",
      contentType: "audio/mpeg",
      sizeBytes: 1200,
      expiresInSeconds: 600,
    });
    expect(result.url).toContain("stream-flow-private");
    expect(result.url).not.toContain("/stream-flow/");
    expect(result.expiresAt).toMatch(/^\d{4}-\d\d-\d\dT/);
    const signed = new URL(result.url);
    expect(signed.searchParams.has("x-amz-checksum-crc32")).toBe(false);
    expect(signed.searchParams.get("X-Amz-SignedHeaders")).toContain("content-length");
  });

  it("requires the private and public buckets to be distinct", () => {
    expect(() => createObjectStore({ ...settings, privateBucket: settings.publicBucket })).toThrow(
      /distinct/i,
    );
  });

  it("refuses to copy an original to the public bucket", async () => {
    const send = vi.fn();
    const store = createObjectStore(settings, { send } as never);
    await expect(
      store.copyDerivative(original, `published/${mediaId}/v1/${runId}/file.mp3`),
    ).rejects.toThrow(/derivative/i);
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses to download a source from the public bucket", async () => {
    const send = vi.fn();
    const store = createObjectStore(settings, { send } as never);
    await expect(
      store.downloadSource(
        {
          bucket: settings.publicBucket,
          key: original,
          etag: "recorded",
          sizeBytes: 5,
        },
        "/unused/source.bin",
      ),
    ).rejects.toThrow(/private bucket/i);
    expect(send).not.toHaveBeenCalled();
  });

  it("sets If-Match and removes an incomplete source download", async () => {
    const send = vi.fn().mockImplementation(async () => ({
      Body: Readable.from([Buffer.from("four")]),
      ContentLength: 5,
      ETag: '"recorded"',
    }));
    const store = createObjectStore(settings, { send } as never);
    const dir = await mkdtemp(join(tmpdir(), "streamflow-storage-test-"));
    const target = join(dir, "source.bin");
    const snapshot = {
      bucket: settings.privateBucket,
      key: original,
      etag: "recorded",
      sizeBytes: 5,
    };
    try {
      await expect(store.downloadSource(snapshot, target)).rejects.toThrow(/size/i);
      expect(send.mock.calls[0]?.[0].input).toMatchObject({
        Bucket: settings.privateBucket,
        Key: original,
        IfMatch: '"recorded"',
      });
      await expect(readFile(target)).rejects.toMatchObject({ code: "ENOENT" });
      await writeFile(target, "existing");
      await expect(store.downloadSource(snapshot, target)).rejects.toThrow();
      expect(await readFile(target, "utf8")).toBe("existing");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("rejects upload URLs longer than the configured limit", async () => {
    const store = createObjectStore(settings);
    await expect(
      store.presignUpload({
        key: "originals/4d0fcd4c-5efb-45c1-b0b4-7a9e0bfb1dc7/file/file.mp3",
        contentType: "audio/mpeg",
        sizeBytes: 1200,
        expiresInSeconds: 901,
      }),
    ).rejects.toThrow(/expiry/);
  });

  it("reports per-object deletion errors so cleanup tasks can retry", async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        Errors: [
          { Key: "originals/media/file.mp3", Code: "InternalError", Message: "Retry later" },
        ],
      })
      .mockResolvedValueOnce({});
    const store = createObjectStore(settings, { send } as never);
    await expect(store.deleteKeys("PRIVATE", ["originals/media/file.mp3"])).rejects.toThrow(
      /InternalError/,
    );
    await expect(
      store.deleteKeys("PRIVATE", ["originals/media/file.mp3"]),
    ).resolves.toBeUndefined();
  });

  it("deletes only an explicitly scoped object prefix", async () => {
    const prefix = `processed/${mediaId}/${runId}/`;
    const objectKey = `${prefix}master.m3u8`;
    const send = vi.fn(async (command: { input: Record<string, unknown> }) => {
      if (command.input.Prefix) return { Contents: [{ Key: objectKey }], IsTruncated: false };
      return {};
    });
    const store = createObjectStore(settings, { send } as never);
    await store.deletePrefix("PRIVATE", prefix);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0][0].input).toMatchObject({
      Bucket: "stream-flow-private",
      Prefix: prefix,
    });
    expect(send.mock.calls[1][0].input).toMatchObject({
      Bucket: "stream-flow-private",
      Delete: { Objects: [{ Key: objectKey }] },
    });
    await expect(store.deletePrefix("PUBLIC", "")).rejects.toThrow(/non-root/);
    await expect(store.deletePrefix("PRIVATE", "processed/")).rejects.toThrow(/non-root/);
    await expect(store.deletePrefix("PUBLIC", prefix)).rejects.toThrow(/scope/i);
    expect(send).toHaveBeenCalledTimes(2);
  });
});

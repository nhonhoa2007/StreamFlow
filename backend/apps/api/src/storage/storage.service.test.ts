import { describe, expect, it, vi } from "vitest";
import { StorageService } from "./storage.service.js";

describe("StorageService", () => {
  const mockConfig = {
    STORAGE_PROVIDER: "minio" as const,
    STORAGE_ENDPOINT: "http://127.0.0.1:9000",
    STORAGE_BUCKET_NAME: "streamflow-media-test",
    STORAGE_PRIVATE_BUCKET_NAME: "stream-flow-private-test",
    STORAGE_ACCESS_KEY_ID: "minioadmin",
    STORAGE_SECRET_ACCESS_KEY: "minioadmin",
  };

  it("generates collision-resistant object key under private originals/ prefix", () => {
    const service = new StorageService(mockConfig);
    const mediaId = "11111111-1111-1111-1111-111111111111";
    const filename = "My Cool Video (1080p).mp4";

    const key1 = service.generateObjectKey(mediaId, filename);
    const key2 = service.generateObjectKey(mediaId, filename);

    expect(key1).toMatch(
      /^originals\/11111111-1111-1111-1111-111111111111\/[0-9a-f-]{36}\/My_Cool_Video__1080p_\.mp4$/,
    );
    expect(key2).toMatch(
      /^originals\/11111111-1111-1111-1111-111111111111\/[0-9a-f-]{36}\/My_Cool_Video__1080p_\.mp4$/,
    );
    expect(key1).not.toBe(key2); // Random salt prevents collisions
  });

  it("generates presigned upload URL with valid expiration timestamp", async () => {
    const service = new StorageService(mockConfig);
    const objectKey = "originals/11111111-1111-1111-1111-111111111111/salt/video.mp4";

    const { presignedUrl, expiresAt } = await service.generatePresignedUploadUrl(
      objectKey,
      "video/mp4",
      900,
    );

    expect(presignedUrl).toBeDefined();
    expect(presignedUrl).toContain("http");
    expect(presignedUrl).toContain(encodeURIComponent("stream-flow-private-test"));
    expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now() + 850000);
  });

  it("uses a browser-reachable endpoint for presigned uploads when configured", async () => {
    const service = new StorageService({
      ...mockConfig,
      STORAGE_PUBLIC_ENDPOINT: "http://localhost:9000",
    });
    const { presignedUrl } = await service.generatePresignedUploadUrl(
      "originals/11111111-1111-1111-1111-111111111111/salt/audio.mp3",
      "audio/mpeg",
      900,
    );
    expect(presignedUrl).toMatch(/^http:\/\/localhost:9000\//);
  });

  it("verifies object existence and returns metadata", async () => {
    const service = new StorageService(mockConfig);
    (service as unknown as { objectStore: unknown }).objectStore = {
      head: vi.fn().mockResolvedValueOnce({
        sizeBytes: 1048576,
        contentType: "video/mp4",
        etag: "d41d8cd98f00b204e9800998ecf8427e",
      }),
    };

    const result = await service.verifyObjectExists(
      "originals/11111111-1111-1111-1111-111111111111/salt/video.mp4",
    );
    expect(result.exists).toBe(true);
    if (!result.exists) throw new Error("Uploaded object metadata missing");
    expect(result.sizeBytes).toBe(1048576);
    expect(result.mimeType).toBe("video/mp4");
  });

  it("returns exists: false when S3 returns NotFound / NoSuchKey", async () => {
    const service = new StorageService(mockConfig);
    (service as unknown as { objectStore: unknown }).objectStore = {
      head: vi.fn().mockResolvedValueOnce(null),
    };

    const result = await service.verifyObjectExists(
      "originals/11111111-1111-1111-1111-111111111111/non-existent.mp4",
    );
    expect(result.exists).toBe(false);
  });
});

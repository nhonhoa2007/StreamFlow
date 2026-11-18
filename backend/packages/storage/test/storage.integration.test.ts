import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SourceSnapshotMismatchError, createSourceObjectKey } from "../src/index.js";
import { type MinioTestFixture, createMinioTestFixture } from "./minio-test-helper.js";

const endpoint = process.env.STORAGE_TEST_ENDPOINT;
const enabled = Boolean(endpoint);
const suite = enabled ? describe : describe.skip;

suite("private and public MinIO boundaries", () => {
  let fixture: MinioTestFixture;
  const mediaId = "4d0fcd4c-5efb-45c1-b0b4-7a9e0bfb1dc7";
  const runId = "77f6a84e-9e0d-4f3a-b590-e6734bbc9e8a";
  const privateKey = `processed/${mediaId}/${runId}/segment.ts`;
  const publicKey = `published/${mediaId}/v1/${runId}/segment.ts`;

  beforeAll(async () => {
    if (!endpoint) throw new Error("STORAGE_TEST_ENDPOINT is required");
    fixture = await createMinioTestFixture({
      endpoint,
      accessKeyId: process.env.STORAGE_TEST_ACCESS_KEY_ID ?? "minioadmin",
      secretAccessKey: process.env.STORAGE_TEST_SECRET_ACCESS_KEY ?? "minioadmin",
    });
  });

  afterAll(async () => {
    await fixture?.cleanup();
  });

  it("signs a private upload and downloads only its verified version", async () => {
    const dir = await mkdtemp(join(tmpdir(), "streamflow-storage-integration-"));
    const sourceKey = createSourceObjectKey(mediaId, "upload.mp3");
    const { settings, store } = fixture;
    const { url } = await store.presignUpload({
      key: sourceKey,
      contentType: "audio/mpeg",
      sizeBytes: 5,
      expiresInSeconds: 60,
    });
    const put = (body: string) =>
      fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "audio/mpeg" },
        body,
      });
    try {
      const uploaded = await put("first");
      expect(uploaded.status, await uploaded.text()).toBe(200);
      const anonymous = await fetch(`${endpoint}/${settings.privateBucket}/${sourceKey}`);
      expect(anonymous.status, await anonymous.text()).toBe(403);
      expect(await store.head("PUBLIC", sourceKey)).toBeNull();
      const metadata = await store.head("PRIVATE", sourceKey);
      expect(metadata).toMatchObject({ sizeBytes: 5, contentType: "audio/mpeg" });
      if (!metadata) throw new Error("Verified source is missing");
      const snapshot = { bucket: settings.privateBucket, key: sourceKey, ...metadata };
      const source = join(dir, "source.mp3");
      await store.downloadSource(snapshot, source);
      expect(await readFile(source, "utf8")).toBe("first");

      const replaced = await put("other");
      expect(replaced.status, await replaced.text()).toBe(200);
      const changed = join(dir, "changed.mp3");
      await expect(store.downloadSource(snapshot, changed)).rejects.toBeInstanceOf(
        SourceSnapshotMismatchError,
      );
      await expect(readFile(changed)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("blocks anonymous reads of private derivatives, allows public output, and supports ranges", async () => {
    const dir = await mkdtemp(join(tmpdir(), "streamflow-storage-integration-"));
    const temp = join(dir, "segment.ts");
    try {
      await writeFile(temp, Buffer.from("0123456789"));
      const privateMetadata = await fixture.store.uploadDerivative(
        "PRIVATE",
        privateKey,
        temp,
        "video/mp2t",
      );
      const privateResponse = await fetch(
        `${endpoint}/${fixture.settings.privateBucket}/${privateKey}`,
      ).catch((cause) => {
        throw new Error("Anonymous request for private derivative failed", { cause });
      });
      expect(privateResponse.status, await privateResponse.text()).toBe(403);

      await expect(
        fixture.store.copyDerivative(privateKey, publicKey, undefined, "stale-etag"),
      ).rejects.toThrow(/changed after processing/);
      const publicMetadata = await fixture.store.copyDerivative(
        privateKey,
        publicKey,
        undefined,
        privateMetadata.etag,
      );
      expect(publicMetadata.sizeBytes).toBe(privateMetadata.sizeBytes);
      const publicResponse = await fetch(
        `${endpoint}/${fixture.settings.publicBucket}/${publicKey}`,
      ).catch((cause) => {
        throw new Error("Anonymous request for published derivative failed", { cause });
      });
      expect(publicResponse.status).toBe(200);
      expect(await publicResponse.text()).toBe("0123456789");

      const range = await fixture.store.readDerivative({
        scope: "PUBLIC",
        key: publicKey,
        range: "bytes=2-5",
      });
      expect(range.statusCode).toBe(206);
      expect(range.contentRange).toBe("bytes 2-5/10");
      expect(range.sizeBytes).toBe(4);
      expect(await text(range.body)).toBe("2345");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("rejects a signed PUT after its expiry", async () => {
    const key = createSourceObjectKey(mediaId, "expired.mp3");
    const { url, expiresAt } = await fixture.store.presignUpload({
      key,
      contentType: "audio/mpeg",
      sizeBytes: 5,
      expiresInSeconds: 1,
    });
    await delay(Math.max(0, Date.parse(expiresAt) - Date.now()) + 1100);
    const expired = await fetch(url, {
      method: "PUT",
      headers: { "Content-Type": "audio/mpeg" },
      body: "bytes",
    });
    expect(expired.status).toBe(403);
    expect(await fixture.store.head("PRIVATE", key)).toBeNull();
  });
});

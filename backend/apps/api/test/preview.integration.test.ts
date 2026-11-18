import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { type DatabaseHandle, createDatabase, runMigrations } from "@streamflow/database";
import { mediaAssetsTable, mediaTable, usersTable } from "@streamflow/database";
import { type TestDatabaseInstance, startTestDatabase } from "@streamflow/database/test-helper";
import { eq } from "drizzle-orm";
import jwt from "jsonwebtoken";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.module.js";
import { StorageService } from "../src/storage/storage.service.js";

describe("capability scoped private HLS preview", () => {
  let testDb: TestDatabaseInstance;
  let db: DatabaseHandle;
  let app: NestFastifyApplication;
  let ownerId: string;
  let anotherId: string;
  let adminId: string;
  let mediaId: string;
  let runId: string;
  const jwtSecret = "super-secret-jwt-key-with-at-least-32-chars!!";

  beforeAll(async () => {
    testDb = await startTestDatabase();
    await runMigrations(testDb.databaseUrl);
    db = createDatabase(testDb.databaseUrl);
    const users = await db.db
      .insert(usersTable)
      .values([
        { email: `${randomUUID()}@preview.test`, passwordHash: "unused" },
        { email: `${randomUUID()}@preview.test`, passwordHash: "unused" },
        { email: `${randomUUID()}@preview.test`, passwordHash: "unused", role: "ADMIN" },
      ])
      .returning();
    [ownerId, anotherId, adminId] = users.map((user) => user.id);
    mediaId = randomUUID();
    runId = randomUUID();
    await db.db.insert(mediaTable).values({
      id: mediaId,
      type: "VIDEO",
      title: "Review preview",
      slug: `preview-${mediaId}`,
      ownerId,
      processingStatus: "READY",
      processingRunId: runId,
      moderationStatus: "PENDING_REVIEW",
    });
    await db.db.insert(mediaAssetsTable).values([
      {
        mediaId,
        kind: "SOURCE_VIDEO",
        storageScope: "PRIVATE",
        bucket: "private-test",
        processingRunId: runId,
        etag: "source",
        objectKey: `originals/${mediaId}/source.mp4`,
        sizeBytes: 100n,
        mimeType: "video/mp4",
      },
      {
        mediaId,
        kind: "HLS_PLAYLIST",
        storageScope: "PRIVATE",
        bucket: "private-test",
        processingRunId: runId,
        objectKey: `processed/${mediaId}/${runId}/master.m3u8`,
        sizeBytes: 50n,
        mimeType: "application/vnd.apple.mpegurl",
      },
      {
        mediaId,
        kind: "HLS_PLAYLIST",
        storageScope: "PRIVATE",
        bucket: "private-test",
        processingRunId: runId,
        objectKey: `processed/${mediaId}/${runId}/video/720p.m3u8`,
        sizeBytes: 30n,
        mimeType: "application/vnd.apple.mpegurl",
      },
      {
        mediaId,
        kind: "HLS_SEGMENT",
        storageScope: "PRIVATE",
        bucket: "private-test",
        processingRunId: runId,
        objectKey: `processed/${mediaId}/${runId}/video/720p_000.ts`,
        sizeBytes: 20n,
        mimeType: "video/mp2t",
      },
    ]);
    app = await buildApp(
      {
        NODE_ENV: "test",
        DATABASE_URL: testDb.databaseUrl,
        JWT_SECRET: jwtSecret,
        API_PUBLIC_ORIGIN: "https://api.example.test",
        STORAGE_PRIVATE_BUCKET_NAME: "private-test",
        PRIVATE_PREVIEW_TTL_SECONDS: 900,
      },
      db,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    vi.spyOn(app.get(StorageService), "readDerivative").mockImplementation(
      async (_scope, key, range) => ({
        body: Readable.from([key.endsWith(".m3u8") ? "#EXTM3U" : "segment-bytes"]),
        etag: "asset-etag",
        sizeBytes: 12,
        contentType: key.endsWith(".m3u8") ? "application/vnd.apple.mpegurl" : "video/mp2t",
        statusCode: range ? 206 : 200,
        ...(range ? { contentRange: "bytes 0-11/100" } : {}),
      }),
    );
    vi.spyOn(app.get(StorageService), "headDerivative").mockResolvedValue({
      etag: "asset-etag",
      sizeBytes: 12,
      contentType: "video/mp2t",
    });
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    await db?.close();
    await testDb?.cleanup();
  });

  const accessToken = (id: string, role: "USER" | "ADMIN") =>
    jwt.sign({ sub: id, email: "preview@test", role }, jwtSecret, { expiresIn: "1h" });

  it("issues a private manifest and streams nested playlist, segment, and byte range", async () => {
    const issued = await app.inject({
      method: "POST",
      url: `/v1/me/media/${mediaId}/preview`,
      headers: { authorization: `Bearer ${accessToken(ownerId, "USER")}` },
    });
    expect(issued.statusCode).toBe(201);
    const body = JSON.parse(issued.body);
    expect(body.manifest.masterPlaylistUrl).toMatch(/^https:\/\/api\.example\.test\/v1\/preview\//);
    expect(issued.headers["cache-control"]).toBe("private, no-store");
    const masterPath = new URL(body.manifest.masterPlaylistUrl).pathname;
    const token = masterPath.split("/")[3];
    const playlist = await app.inject({
      method: "GET",
      url: `/v1/preview/${token}/video/720p.m3u8`,
    });
    expect(playlist.statusCode).toBe(200);
    expect(playlist.headers["content-type"]).toContain("application/vnd.apple.mpegurl");
    expect(playlist.body).toBe("#EXTM3U");
    const segment = await app.inject({
      method: "GET",
      url: `/v1/preview/${token}/video/720p_000.ts`,
      headers: { range: "bytes=0-11" },
    });
    expect(segment.statusCode).toBe(206);
    expect(segment.headers["content-range"]).toBe("bytes 0-11/100");
  });

  it("hides previews from other users and rejects access JWTs and traversal paths", async () => {
    const denied = await app.inject({
      method: "POST",
      url: `/v1/me/media/${mediaId}/preview`,
      headers: { authorization: `Bearer ${accessToken(anotherId, "USER")}` },
    });
    expect(denied.statusCode).toBe(404);
    const accessJwt = accessToken(ownerId, "USER");
    const invalid = await app.inject({
      method: "GET",
      url: `/v1/preview/${accessJwt}/master.m3u8`,
    });
    expect(invalid.statusCode).toBe(404);
    const issued = await app.inject({
      method: "POST",
      url: `/v1/me/media/${mediaId}/preview`,
      headers: { authorization: `Bearer ${accessJwt}` },
    });
    const validToken = new URL(JSON.parse(issued.body).manifest.masterPlaylistUrl).pathname.split(
      "/",
    )[3];
    const traversal = await app.inject({
      method: "GET",
      url: `/v1/preview/${validToken}/%252e%252e/source.mp4`,
    });
    expect([400, 404]).toContain(traversal.statusCode);
  });

  it("enforces the 15-minute maximum on the master and every child resource", async () => {
    const issued = await app.inject({
      method: "POST",
      url: `/v1/me/media/${mediaId}/preview`,
      headers: { authorization: `Bearer ${accessToken(ownerId, "USER")}` },
    });
    expect(issued.statusCode).toBe(201);
    const { manifest } = issued.json();
    const token = new URL(manifest.masterPlaylistUrl).pathname.split("/")[3];
    const claims = jwt.decode(token) as jwt.JwtPayload;
    expect((claims.exp ?? 0) - (claims.iat ?? 0)).toBe(900);
    const expired = jwt.sign({ ...claims, exp: Math.floor(Date.now() / 1000) - 1 }, jwtSecret);
    for (const path of ["master.m3u8", "video/720p.m3u8", "video/720p_000.ts"]) {
      const response = await app.inject({ method: "GET", url: `/v1/preview/${expired}/${path}` });
      expect(response.statusCode).toBe(404);
    }
  });

  it("checks the current role and media version for each preview request", async () => {
    const issued = await app.inject({
      method: "POST",
      url: `/v1/me/media/${mediaId}/preview`,
      headers: { authorization: `Bearer ${accessToken(adminId, "ADMIN")}` },
    });
    expect(issued.statusCode).toBe(201);
    const body = JSON.parse(issued.body);
    const token = new URL(body.manifest.masterPlaylistUrl).pathname.split("/")[3];
    await db.db.update(usersTable).set({ role: "USER" }).where(eq(usersTable.id, adminId));
    const revoked = await app.inject({ method: "GET", url: `/v1/preview/${token}/master.m3u8` });
    expect(revoked.statusCode).toBe(404);
    const ownerIssue = await app.inject({
      method: "POST",
      url: `/v1/me/media/${mediaId}/preview`,
      headers: { authorization: `Bearer ${accessToken(ownerId, "USER")}` },
    });
    const ownerToken = new URL(
      JSON.parse(ownerIssue.body).manifest.masterPlaylistUrl,
    ).pathname.split("/")[3];
    await db.db.update(mediaTable).set({ version: 2 }).where(eq(mediaTable.id, mediaId));
    const staleVersion = await app.inject({
      method: "GET",
      url: `/v1/preview/${ownerToken}/master.m3u8`,
    });
    expect(staleVersion.statusCode).toBe(404);
  });
});

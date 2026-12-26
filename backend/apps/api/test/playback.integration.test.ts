import "reflect-metadata";
import { randomUUID } from "node:crypto";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import {
  type DatabaseHandle,
  createDatabase,
  mediaAssetsTable,
  mediaTable,
  runMigrations,
} from "@streamflow/database";
import { type TestDatabaseInstance, startTestDatabase } from "@streamflow/database/test-helper";
import jwt from "jsonwebtoken";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.module.js";

describe("Playback Sessions & Telemetry Integration Tests", () => {
  let testDb: TestDatabaseInstance;
  let dbHandle: DatabaseHandle;
  let app: NestFastifyApplication;

  const jwtSecret = "super-secret-jwt-key-with-at-least-32-chars!!";
  let userToken: string;
  let userId: string;
  let sampleMediaId: string;

  beforeAll(async () => {
    testDb = await startTestDatabase();
    await runMigrations(testDb.databaseUrl);
    dbHandle = createDatabase(testDb.databaseUrl);

    app = await buildApp(
      {
        NODE_ENV: "test",
        PORT: 3000,
        DATABASE_URL: testDb.databaseUrl,
        JWT_SECRET: jwtSecret,
      },
      dbHandle,
    );
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    userId = "77777777-7777-7777-7777-777777777777";
    userToken = jwt.sign(
      { sub: userId, email: "playback_user@test.com", role: "USER" },
      jwtSecret,
      { expiresIn: "1h" },
    );

    await dbHandle.client`
      INSERT INTO users (id, email, password_hash, role)
      VALUES (${userId}::uuid, 'playback_user@test.com', 'hash', 'USER')
      ON CONFLICT DO NOTHING;
    `;

    const [media] = await dbHandle.db
      .insert(mediaTable)
      .values({
        type: "VIDEO",
        title: "Streaming Documentary",
        slug: "streaming-documentary",
        status: "READY",
        processingStatus: "READY",
        moderationStatus: "APPROVED",
        publicationStatus: "PUBLISHED",
        durationMs: 720000,
      })
      .returning();
    sampleMediaId = media.id;

    // Add HLS and Thumbnail assets for sampleMediaId (READY)
    await dbHandle.db.insert(mediaAssetsTable).values([
      {
        mediaId: sampleMediaId,
        kind: "HLS_PLAYLIST",
        objectKey: `hls/${sampleMediaId}/master.m3u8`,
        sizeBytes: 500n,
        mimeType: "application/vnd.apple.mpegurl",
      },
      {
        mediaId: sampleMediaId,
        kind: "HLS_PLAYLIST",
        objectKey: `hls/${sampleMediaId}/720p.m3u8`,
        sizeBytes: 1500n,
        mimeType: "application/vnd.apple.mpegurl",
      },
      {
        mediaId: sampleMediaId,
        kind: "THUMBNAIL",
        objectKey: `thumbnails/${sampleMediaId}/poster.jpg`,
        sizeBytes: 45000n,
        mimeType: "image/jpeg",
      },
    ]);
  }, 20000);

  afterAll(async () => {
    if (app) {
      await app.close();
    }
    if (dbHandle) {
      await dbHandle.close();
    }
    if (testDb) {
      await testDb.cleanup();
    }
  });

  describe("POST /v1/playback/:id/start", () => {
    it("rejects unauthenticated request with 401 Unauthorized", async () => {
      const res = await app.inject({
        method: "POST",
        url: `/v1/playback/${sampleMediaId}/start`,
      });

      expect(res.statusCode).toBe(401);
    });

    it("starts playback session and returns initial positionMs (0)", async () => {
      const res = await app.inject({
        method: "POST",
        url: `/v1/playback/${sampleMediaId}/start`,
        headers: {
          authorization: `Bearer ${userToken}`,
        },
      });

      expect(res.statusCode).toBe(201);
      const body = JSON.parse(res.body);
      expect(body.sessionId).toBeDefined();
      expect(body.mediaId).toBe(sampleMediaId);
      expect(body.positionMs).toBe(0);
    });

    it("transactionally emits an outbox event on playback start", async () => {
      const res = await app.inject({
        method: "POST",
        url: `/v1/playback/${sampleMediaId}/start`,
        headers: {
          authorization: `Bearer ${userToken}`,
        },
      });

      expect(res.statusCode).toBe(201);
      const body = JSON.parse(res.body);

      // Verify outbox record exists with PENDING status
      const outboxEvents = await dbHandle.client`
        SELECT * FROM outbox_events WHERE aggregate_id = ${sampleMediaId}::uuid
      `;
      expect(outboxEvents.length).toBeGreaterThanOrEqual(1);
      const event = outboxEvents.find(
        (e: { payload?: Record<string, unknown> }) => e.payload?.sessionId === body.sessionId,
      );
      expect(event).toBeDefined();
      expect(event?.event_type).toBe("playback.started");
      expect(event?.status).toBe("PENDING");
    });
  });

  describe("PUT /v1/playback/sessions/:id/progress & Experiment 2", () => {
    let activeSessionId: string;

    beforeAll(async () => {
      const res = await app.inject({
        method: "POST",
        url: `/v1/playback/${sampleMediaId}/start`,
        headers: {
          authorization: `Bearer ${userToken}`,
        },
      });
      activeSessionId = JSON.parse(res.body).sessionId;
    });

    it("rejects unauthenticated progress update with 401 Unauthorized", async () => {
      const res = await app.inject({
        method: "PUT",
        url: `/v1/playback/sessions/${activeSessionId}/progress`,
        payload: {
          sequence: 1,
          positionMs: 15000,
        },
      });

      expect(res.statusCode).toBe(401);
    });

    it("updates progress with sequence 1 (30s)", async () => {
      const res = await app.inject({
        method: "PUT",
        url: `/v1/playback/sessions/${activeSessionId}/progress`,
        headers: {
          authorization: `Bearer ${userToken}`,
        },
        payload: {
          sequence: 1,
          positionMs: 30000,
        },
      });

      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.status).toBe("updated");
      expect(body.positionMs).toBe(30000);
      expect(body.lastSequence).toBe(1);
    });

    it("updates progress with sequence 3 (90s)", async () => {
      const res = await app.inject({
        method: "PUT",
        url: `/v1/playback/sessions/${activeSessionId}/progress`,
        headers: {
          authorization: `Bearer ${userToken}`,
        },
        payload: {
          sequence: 3,
          positionMs: 90000,
        },
      });

      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.status).toBe("updated");
      expect(body.positionMs).toBe(90000);
      expect(body.lastSequence).toBe(3);
    });

    it("Experiment 2: Stale sequence 2 (60s) arriving out-of-order is rejected/ignored", async () => {
      const res = await app.inject({
        method: "PUT",
        url: `/v1/playback/sessions/${activeSessionId}/progress`,
        headers: {
          authorization: `Bearer ${userToken}`,
        },
        payload: {
          sequence: 2, // Out-of-order! Older than sequence 3
          positionMs: 60000,
        },
      });

      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.status).toBe("ignored");
      expect(body.reason).toBe("stale_sequence");
      expect(body.positionMs).toBe(90000); // Preserved newer position
      expect(body.lastSequence).toBe(3);

      // Verify resume position reflects sequence 3 (90000) when starting a new session
      const startRes = await app.inject({
        method: "POST",
        url: `/v1/playback/${sampleMediaId}/start`,
        headers: {
          authorization: `Bearer ${userToken}`,
        },
      });
      const startBody = JSON.parse(startRes.body);
      expect(startBody.positionMs).toBe(90000);
    });

    it("enforces latest-session-wins across sessions (A100 -> B1, late A101, backward seek, duplicates)", async () => {
      const startARes = await app.inject({
        method: "POST",
        url: `/v1/playback/${sampleMediaId}/start`,
        headers: { authorization: `Bearer ${userToken}` },
      });
      const sessionA = JSON.parse(startARes.body).sessionId as string;

      const updateARes = await app.inject({
        method: "PUT",
        url: `/v1/playback/sessions/${sessionA}/progress`,
        headers: { authorization: `Bearer ${userToken}` },
        payload: { sequence: 100, positionMs: 50000 },
      });
      expect(updateARes.statusCode).toBe(200);
      expect(JSON.parse(updateARes.body)).toMatchObject({
        status: "updated",
        positionMs: 50000,
        lastSequence: 100,
      });

      const startBRes = await app.inject({
        method: "POST",
        url: `/v1/playback/${sampleMediaId}/start`,
        headers: { authorization: `Bearer ${userToken}` },
      });
      const sessionB = JSON.parse(startBRes.body).sessionId as string;
      expect(JSON.parse(startBRes.body).positionMs).toBe(50000);

      // Session B starts at sequence 1 and succeeds despite Session A reaching 100
      const updateB1 = await app.inject({
        method: "PUT",
        url: `/v1/playback/sessions/${sessionB}/progress`,
        headers: { authorization: `Bearer ${userToken}` },
        payload: { sequence: 1, positionMs: 55000 },
      });
      expect(updateB1.statusCode).toBe(200);
      expect(JSON.parse(updateB1.body)).toMatchObject({
        status: "updated",
        positionMs: 55000,
        lastSequence: 1,
      });

      // Late request from Session A with higher sequence is ignored
      const lateA = await app.inject({
        method: "PUT",
        url: `/v1/playback/sessions/${sessionA}/progress`,
        headers: { authorization: `Bearer ${userToken}` },
        payload: { sequence: 101, positionMs: 51000 },
      });
      expect(lateA.statusCode).toBe(200);
      expect(JSON.parse(lateA.body)).toMatchObject({
        status: "ignored",
        reason: "superseded_session",
        positionMs: 55000,
        lastSequence: 1,
      });

      // Backward seek in active Session B succeeds
      const backwardB = await app.inject({
        method: "PUT",
        url: `/v1/playback/sessions/${sessionB}/progress`,
        headers: { authorization: `Bearer ${userToken}` },
        payload: { sequence: 2, positionMs: 10000 },
      });
      expect(backwardB.statusCode).toBe(200);
      expect(JSON.parse(backwardB.body)).toMatchObject({
        status: "updated",
        positionMs: 10000,
        lastSequence: 2,
      });

      // Duplicate/out-of-order in Session B is ignored with stale_sequence
      const dupB = await app.inject({
        method: "PUT",
        url: `/v1/playback/sessions/${sessionB}/progress`,
        headers: { authorization: `Bearer ${userToken}` },
        payload: { sequence: 1, positionMs: 42000 },
      });
      expect(dupB.statusCode).toBe(200);
      expect(JSON.parse(dupB.body)).toMatchObject({
        status: "ignored",
        reason: "stale_sequence",
        positionMs: 10000,
        lastSequence: 2,
      });
      const dupB2 = await app.inject({
        method: "PUT",
        url: `/v1/playback/sessions/${sessionB}/progress`,
        headers: { authorization: `Bearer ${userToken}` },
        payload: { sequence: 2, positionMs: 43000 },
      });
      expect(dupB2.statusCode).toBe(200);
      expect(JSON.parse(dupB2.body)).toMatchObject({
        status: "ignored",
        reason: "stale_sequence",
        positionMs: 10000,
        lastSequence: 2,
      });
    });

    it("caps watchedMs against elapsed session time, omits outbox on ignored PUTs, and rejects >600s", async () => {
      const startRes = await app.inject({
        method: "POST",
        url: `/v1/playback/${sampleMediaId}/start`,
        headers: { authorization: `Bearer ${userToken}` },
      });
      const sessionId = JSON.parse(startRes.body).sessionId as string;

      await dbHandle.client`
        UPDATE playback_sessions
        SET started_at = now() - interval '60 seconds'
        WHERE id = ${sessionId}::uuid
      `;

      const firstPut = await app.inject({
        method: "PUT",
        url: `/v1/playback/sessions/${sessionId}/progress`,
        headers: { authorization: `Bearer ${userToken}` },
        payload: { sequence: 1, positionMs: 10000, watchedMs: 10000 },
      });
      expect(firstPut.statusCode).toBe(200);
      expect(JSON.parse(firstPut.body)).toMatchObject({ status: "updated", lastSequence: 1 });

      const [firstOutbox] = await dbHandle.client`
        SELECT payload
        FROM outbox_events
        WHERE event_type = 'playback.progress'
          AND payload->>'sessionId' = ${sessionId}
          AND (payload->>'sequence')::int = 1
      `;
      expect(firstOutbox?.payload?.watchedMs).toBe(10000);

      // Immediate second PUT claiming 50s watched must be capped to <= elapsed + 5s
      const secondPut = await app.inject({
        method: "PUT",
        url: `/v1/playback/sessions/${sessionId}/progress`,
        headers: { authorization: `Bearer ${userToken}` },
        payload: { sequence: 2, positionMs: 20000, watchedMs: 50000 },
      });
      expect(secondPut.statusCode).toBe(200);
      const [secondOutbox] = await dbHandle.client`
        SELECT payload
        FROM outbox_events
        WHERE event_type = 'playback.progress'
          AND payload->>'sessionId' = ${sessionId}
          AND (payload->>'sequence')::int = 2
      `;
      expect(Number(secondOutbox?.payload?.watchedMs)).toBeGreaterThanOrEqual(0);
      expect(Number(secondOutbox?.payload?.watchedMs)).toBeLessThanOrEqual(7000);

      // Stale/ignored PUT emits no new outbox event
      const [{ count: beforeCount }] = await dbHandle.client<{ count: number }[]>`
        SELECT count(*)::int AS count
        FROM outbox_events
        WHERE event_type = 'playback.progress'
          AND payload->>'sessionId' = ${sessionId}
      `;
      const stalePut = await app.inject({
        method: "PUT",
        url: `/v1/playback/sessions/${sessionId}/progress`,
        headers: { authorization: `Bearer ${userToken}` },
        payload: { sequence: 1, positionMs: 5000, watchedMs: 5000 },
      });
      expect(stalePut.statusCode).toBe(200);
      expect(JSON.parse(stalePut.body).status).toBe("ignored");
      const [{ count: afterCount }] = await dbHandle.client<{ count: number }[]>`
        SELECT count(*)::int AS count
        FROM outbox_events
        WHERE event_type = 'playback.progress'
          AND payload->>'sessionId' = ${sessionId}
      `;
      expect(afterCount).toBe(beforeCount);

      // Over schema limit (600_000ms) -> 400
      const invalidPut = await app.inject({
        method: "PUT",
        url: `/v1/playback/sessions/${sessionId}/progress`,
        headers: { authorization: `Bearer ${userToken}` },
        payload: { sequence: 3, positionMs: 30000, watchedMs: 700000 },
      });
      expect(invalidPut.statusCode).toBe(400);
    });
  });

  describe("Playback Manifest & Thumbnail Endpoints", () => {
    let draftMediaId: string;

    beforeAll(async () => {
      // Create a DRAFT media
      const [draft] = await dbHandle.db
        .insert(mediaTable)
        .values({
          type: "VIDEO",
          title: "Draft Unfinished Film",
          slug: "draft-unfinished-manifest",
          status: "DRAFT",
        })
        .returning();
      draftMediaId = draft.id;
    });

    it("GET /v1/playback/:id/manifest returns 404 for DRAFT media", async () => {
      const res = await app.inject({
        method: "GET",
        url: `/v1/playback/${draftMediaId}/manifest`,
      });

      expect(res.statusCode).toBe(404);
    });

    it("GET /v1/playback/:id/manifest returns master playlist and renditions for READY media", async () => {
      const res = await app.inject({
        method: "GET",
        url: `/v1/playback/${sampleMediaId}/manifest`,
      });

      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.mediaId).toBe(sampleMediaId);
      expect(body.masterPlaylistUrl).toContain(`hls/${sampleMediaId}/master.m3u8`);
      expect(body.thumbnailUrl).toContain(`thumbnails/${sampleMediaId}/poster.jpg`);
      expect(body.renditions).toEqual([
        {
          name: "720p",
          width: 1280,
          height: 720,
          videoBitrateKbps: 2200,
          audioBitrateKbps: 128,
          playlistKey: `hls/${sampleMediaId}/720p.m3u8`,
        },
      ]);
    });

    it("returns encoded portrait dimensions for a private upload published at 360p", async () => {
      const processingRunId = randomUUID();
      const [portrait] = await dbHandle.db
        .insert(mediaTable)
        .values({
          type: "VIDEO",
          title: "Published portrait",
          slug: "published-portrait-manifest",
          status: "READY",
          processingStatus: "READY",
          moderationStatus: "APPROVED",
          publicationStatus: "PUBLISHED",
          processingRunId,
          metadata: { version: 1, width: 96, height: 160, tags: {} },
        })
        .returning();
      const prefix = `published/${portrait.id}/v1/${processingRunId}`;
      await dbHandle.db.insert(mediaAssetsTable).values(
        ["master", "360p"].map((name) => ({
          mediaId: portrait.id,
          processingRunId,
          kind: "HLS_PLAYLIST" as const,
          objectKey: `${prefix}/${name}.m3u8`,
          sizeBytes: 300n,
          mimeType: "application/vnd.apple.mpegurl",
          storageScope: "PUBLIC" as const,
        })),
      );

      const response = await app.inject({
        method: "GET",
        url: `/v1/playback/${portrait.id}/manifest`,
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().renditions).toEqual([
        {
          name: "360p",
          width: 96,
          height: 160,
          videoBitrateKbps: 800,
          audioBitrateKbps: 96,
          playlistKey: `${prefix}/360p.m3u8`,
        },
      ]);
    });

    it("returns an audio manifest with no video renditions or thumbnail", async () => {
      const [audio] = await dbHandle.db
        .insert(mediaTable)
        .values({
          type: "AUDIO",
          title: "Published audio",
          slug: "published-audio-manifest",
          status: "READY",
          processingStatus: "READY",
          moderationStatus: "APPROVED",
          publicationStatus: "PUBLISHED",
        })
        .returning();
      await dbHandle.db.insert(mediaAssetsTable).values({
        mediaId: audio.id,
        kind: "HLS_PLAYLIST",
        objectKey: `published/${audio.id}/master.m3u8`,
        sizeBytes: 300n,
        mimeType: "application/vnd.apple.mpegurl",
        storageScope: "PUBLIC",
      });
      const response = await app.inject({
        method: "GET",
        url: `/v1/playback/${audio.id}/manifest`,
      });
      expect(response.statusCode).toBe(200);
      const body = JSON.parse(response.body);
      expect(body.type).toBe("AUDIO");
      expect(body.masterPlaylistUrl).toContain(`/published/${audio.id}/master.m3u8`);
      expect(body.renditions).toBeUndefined();
      expect(body.thumbnailUrl).toBeUndefined();
    });

    it("GET /v1/playback/:id/thumbnail returns thumbnail information for READY media", async () => {
      const res = await app.inject({
        method: "GET",
        url: `/v1/playback/${sampleMediaId}/thumbnail`,
      });

      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.mediaId).toBe(sampleMediaId);
      expect(body.objectKey).toBe(`thumbnails/${sampleMediaId}/poster.jpg`);
      expect(body.thumbnailUrl).toContain(`thumbnails/${sampleMediaId}/poster.jpg`);
    });
  });
});

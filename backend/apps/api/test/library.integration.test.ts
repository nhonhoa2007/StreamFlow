import "reflect-metadata";
import { randomUUID } from "node:crypto";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import {
  type DatabaseHandle,
  createDatabase,
  mediaTable,
  playbackProgressTable,
  runMigrations,
} from "@streamflow/database";
import { type TestDatabaseInstance, startTestDatabase } from "@streamflow/database/test-helper";
import jwt from "jsonwebtoken";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.module.js";

describe("Library & Favorites Integration Tests", () => {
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

    // Create user and media
    userId = "33333333-3333-3333-3333-333333333333";
    userToken = jwt.sign({ sub: userId, email: "fav_user@test.com", role: "USER" }, jwtSecret, {
      expiresIn: "1h",
    });
    await dbHandle.client`
      INSERT INTO users (id, email, password_hash, role)
      VALUES (${userId}::uuid, 'fav_user@test.com', 'hash', 'USER')
      ON CONFLICT DO NOTHING;
    `;

    const [media] = await dbHandle.db
      .insert(mediaTable)
      .values({
        type: "AUDIO",
        title: "Favorite Song",
        slug: "favorite-song",
        status: "READY",
        processingStatus: "READY",
        moderationStatus: "APPROVED",
        publicationStatus: "PUBLISHED",
      })
      .returning();
    sampleMediaId = media.id;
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

  describe("POST /v1/media/:id/favorite", () => {
    it("rejects unauthenticated request with 401 Unauthorized", async () => {
      const res = await app.inject({
        method: "POST",
        url: `/v1/media/${sampleMediaId}/favorite`,
      });

      expect(res.statusCode).toBe(401);
    });

    it("adds media to user favorites idempotently", async () => {
      // First call -> added
      const res1 = await app.inject({
        method: "POST",
        url: `/v1/media/${sampleMediaId}/favorite`,
        headers: {
          authorization: `Bearer ${userToken}`,
        },
      });

      expect(res1.statusCode).toBe(200);
      const body1 = JSON.parse(res1.body);
      expect(body1).toEqual({ status: "ok", favorited: true });

      // Second call (idempotent) -> still 200, favorited true
      const res2 = await app.inject({
        method: "POST",
        url: `/v1/media/${sampleMediaId}/favorite`,
        headers: {
          authorization: `Bearer ${userToken}`,
        },
      });

      expect(res2.statusCode).toBe(200);
      const body2 = JSON.parse(res2.body);
      expect(body2).toEqual({ status: "ok", favorited: true });
    });
  });

  describe("GET /v1/library/favorites", () => {
    it("rejects unauthenticated request with 401 Unauthorized", async () => {
      const res = await app.inject({
        method: "GET",
        url: "/v1/library/favorites",
      });

      expect(res.statusCode).toBe(401);
    });

    it("returns list of user favorites", async () => {
      const res = await app.inject({
        method: "GET",
        url: "/v1/library/favorites",
        headers: {
          authorization: `Bearer ${userToken}`,
        },
      });

      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.items).toHaveLength(1);
      expect(body.items[0].mediaId).toBe(sampleMediaId);
      expect(body.items[0].media.title).toBe("Favorite Song");
    });
  });

  describe("GET /v1/library/history", () => {
    type HistoryMediaState = Partial<
      Pick<
        typeof mediaTable.$inferInsert,
        "processingStatus" | "moderationStatus" | "publicationStatus" | "deletedAt"
      >
    >;

    async function historyAccount() {
      const id = randomUUID();
      const email = `history-${id}@example.test`;
      await dbHandle.client`
        INSERT INTO users (id, email, password_hash, role)
        VALUES (${id}::uuid, ${email}, 'fixture-only', 'USER')
      `;
      return {
        id,
        token: jwt.sign({ sub: id, email, role: "USER" }, jwtSecret, { expiresIn: "1h" }),
      };
    }

    async function historyMedia(
      ownerId: string,
      updatedAt: Date,
      state: HistoryMediaState = {},
      positionMs = 12000,
    ) {
      const id = randomUUID();
      await dbHandle.db.insert(mediaTable).values({
        id,
        type: "AUDIO",
        title: `History ${id}`,
        slug: `history-${id}`,
        status: "READY",
        processingStatus: "READY",
        moderationStatus: "APPROVED",
        publicationStatus: "PUBLISHED",
        ...state,
      });
      await dbHandle.db.insert(playbackProgressTable).values({
        userId: ownerId,
        mediaId: id,
        positionMs,
        updatedAt,
      });
      return id;
    }

    function historyRequest(token: string) {
      return app.inject({
        method: "GET",
        url: "/v1/library/history",
        headers: { authorization: `Bearer ${token}` },
      });
    }

    it("rejects unauthenticated requests", async () => {
      const res = await app.inject({ method: "GET", url: "/v1/library/history" });
      expect(res.statusCode).toBe(401);
    });

    it("returns the user's ready playback history ordered by recency", async () => {
      const account = await historyAccount();
      const older = await historyMedia(account.id, new Date("2026-11-01T10:00:00Z"));
      const newer = await historyMedia(account.id, new Date("2026-11-02T10:00:00Z"), {}, 34000);
      const res = await historyRequest(account.token);
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body).items).toEqual([
        expect.objectContaining({ mediaId: newer, positionMs: 34000 }),
        expect.objectContaining({ mediaId: older, positionMs: 12000 }),
      ]);
    });

    it.each([
      { name: "deleted", state: { deletedAt: new Date("2026-11-02T12:00:00Z") } },
      { name: "failed processing", state: { processingStatus: "FAILED" } },
      { name: "pending review", state: { moderationStatus: "PENDING_REVIEW" } },
      { name: "rejected", state: { moderationStatus: "REJECTED" } },
      { name: "unpublished", state: { publicationStatus: "UNPUBLISHED" } },
      { name: "removed", state: { publicationStatus: "REMOVED" } },
    ] satisfies { name: string; state: HistoryMediaState }[])(
      "excludes $name media even when its legacy status remains READY",
      async ({ state }) => {
        const account = await historyAccount();
        const visible = await historyMedia(account.id, new Date("2026-11-01T10:00:00Z"));
        await historyMedia(account.id, new Date("2026-11-02T10:00:00Z"), state);

        const res = await historyRequest(account.token);
        expect(res.statusCode).toBe(200);
        expect(JSON.parse(res.body).items).toEqual([
          expect.objectContaining({ mediaId: visible, positionMs: 12000 }),
        ]);
      },
    );

    it("does not expose another user's playback history", async () => {
      const [own, other] = await Promise.all([historyAccount(), historyAccount()]);
      const ownMedia = await historyMedia(own.id, new Date("2026-11-01T10:00:00Z"));
      const otherMedia = await historyMedia(other.id, new Date("2026-11-02T10:00:00Z"), {}, 34000);

      const [otherHistory, ownHistory] = await Promise.all([
        historyRequest(other.token),
        historyRequest(own.token),
      ]);

      expect(otherHistory.statusCode).toBe(200);
      expect(JSON.parse(otherHistory.body).items).toEqual([
        expect.objectContaining({ mediaId: otherMedia, positionMs: 34000 }),
      ]);
      expect(ownHistory.statusCode).toBe(200);
      const ownItems = JSON.parse(ownHistory.body).items;
      expect(ownItems).toEqual([expect.objectContaining({ mediaId: ownMedia, positionMs: 12000 })]);
      expect(ownItems.some((item: { mediaId: string }) => item.mediaId === otherMedia)).toBe(false);
    });
  });

  describe("DELETE /v1/media/:id/favorite", () => {
    it("removes media from user favorites idempotently", async () => {
      // First delete -> removed
      const res1 = await app.inject({
        method: "DELETE",
        url: `/v1/media/${sampleMediaId}/favorite`,
        headers: {
          authorization: `Bearer ${userToken}`,
        },
      });

      expect(res1.statusCode).toBe(200);
      const body1 = JSON.parse(res1.body);
      expect(body1).toEqual({ status: "ok", favorited: false });

      // Second delete (idempotent) -> still 200
      const res2 = await app.inject({
        method: "DELETE",
        url: `/v1/media/${sampleMediaId}/favorite`,
        headers: {
          authorization: `Bearer ${userToken}`,
        },
      });

      expect(res2.statusCode).toBe(200);
      const body2 = JSON.parse(res2.body);
      expect(body2).toEqual({ status: "ok", favorited: false });

      // Verify list is now empty
      const listRes = await app.inject({
        method: "GET",
        url: "/v1/library/favorites",
        headers: {
          authorization: `Bearer ${userToken}`,
        },
      });
      const listBody = JSON.parse(listRes.body);
      expect(listBody.items).toHaveLength(0);
    });
  });
});

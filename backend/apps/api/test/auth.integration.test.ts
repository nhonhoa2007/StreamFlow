import "reflect-metadata";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import * as database from "@streamflow/database";
import { type TestDatabaseInstance, startTestDatabase } from "@streamflow/database/test-helper";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.module.js";

describe("Auth Endpoints & Token Lifecycle Integration Tests", () => {
  let testDb: TestDatabaseInstance;
  let dbHandle: database.DatabaseHandle;
  let app: NestFastifyApplication;

  const jwtSecret = "super-secret-jwt-key-with-at-least-32-chars!!";

  beforeAll(async () => {
    testDb = await startTestDatabase();
    await database.runMigrations(testDb.databaseUrl);
    dbHandle = database.createDatabase(testDb.databaseUrl);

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

  function extractCookie(res: { headers: Record<string, unknown> }): string {
    const raw = res.headers["set-cookie"];
    if (Array.isArray(raw)) {
      return raw.join("; ");
    }
    return typeof raw === "string" ? raw : "";
  }

  describe("Registration & Login", () => {
    it("POST /v1/auth/register creates user, returns access token, and sets httpOnly cookie", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/v1/auth/register",
        payload: {
          email: "NewUser@example.com",
          password: "StrongPassword123",
        },
      });

      expect(res.statusCode).toBe(201);
      const body = JSON.parse(res.body);
      expect(body.accessToken).toBeDefined();
      expect(body.user.email).toBe("newuser@example.com");
      expect(body.user.role).toBe("USER");

      const cookie = extractCookie(res);
      expect(cookie).toContain("refresh_token=");
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("Path=/v1/auth");
    });

    it("POST /v1/auth/login authenticates with valid credentials", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/v1/auth/login",
        payload: {
          email: "newuser@example.com",
          password: "StrongPassword123",
        },
      });

      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.accessToken).toBeDefined();
      expect(body.user.email).toBe("newuser@example.com");

      const cookie = extractCookie(res);
      expect(cookie).toContain("refresh_token=");
      expect(cookie).toContain("HttpOnly");
    });

    it("POST /v1/auth/login rejects wrong password with 401 Unauthorized", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/v1/auth/login",
        payload: {
          email: "newuser@example.com",
          password: "IncorrectPassword999",
        },
      });

      expect(res.statusCode).toBe(401);
      const body = JSON.parse(res.body);
      expect(body.message).toMatch(/invalid email or password/i);
    });
  });

  it("rolls back registration when the initial session cannot be saved", async () => {
    const payload = { email: "registration-rollback@example.test", password: "TestPassword123" };
    const write = vi
      .spyOn(database, "createRefreshSession")
      .mockRejectedValueOnce(new Error("Write failed"));
    try {
      const response = await app.inject({ method: "POST", url: "/v1/auth/register", payload });
      expect(write).toHaveBeenCalledOnce();
      expect(response.statusCode).toBe(500);
      expect(extractCookie(response)).toBe("");
    } finally {
      write.mockRestore();
    }
    const users = await dbHandle.client`SELECT id FROM users WHERE email = ${payload.email}`;
    expect(users).toHaveLength(0);
    const retry = await app.inject({ method: "POST", url: "/v1/auth/register", payload });
    expect(retry.statusCode).toBe(201);
  });

  it("rolls back rotation when the replacement session cannot be saved", async () => {
    const registration = await app.inject({
      method: "POST",
      url: "/v1/auth/register",
      payload: { email: "rotation-rollback@example.test", password: "TestPassword123" },
    });
    expect(registration.statusCode).toBe(201);
    const userId = registration.json().user.id;
    const write = vi
      .spyOn(database, "createRefreshSession")
      .mockRejectedValueOnce(new Error("Write failed"));
    try {
      const response = await app.inject({
        method: "POST",
        url: "/v1/auth/refresh",
        headers: { cookie: extractCookie(registration) },
      });
      expect(write).toHaveBeenCalledOnce();
      expect(response.statusCode).toBe(500);
      expect(extractCookie(response)).toBe("");
    } finally {
      write.mockRestore();
    }
    const rows =
      await dbHandle.client`SELECT revoked_at FROM refresh_sessions WHERE user_id = ${userId}::uuid`;
    expect([...rows]).toEqual([{ revoked_at: null }]);
  });

  describe("Token Rotation & Reuse Detection", () => {
    it("rotates refresh token and returns new cookie on /v1/auth/refresh", async () => {
      // 1. Login to obtain cookie1
      const loginRes = await app.inject({
        method: "POST",
        url: "/v1/auth/login",
        payload: {
          email: "newuser@example.com",
          password: "StrongPassword123",
        },
      });
      const cookie1 = extractCookie(loginRes);

      // 2. Call /refresh with cookie1
      const refreshRes = await app.inject({
        method: "POST",
        url: "/v1/auth/refresh",
        headers: {
          cookie: cookie1,
        },
      });

      expect(refreshRes.statusCode).toBe(200);
      const refreshBody = JSON.parse(refreshRes.body);
      expect(refreshBody.accessToken).toBeDefined();

      const cookie2 = extractCookie(refreshRes);
      expect(cookie2).toContain("refresh_token=");
      expect(cookie2).not.toBe(cookie1);
    });

    it("detects token reuse, revokes all sessions for user, and returns 401", async () => {
      // 1. Login to obtain cookie1
      const loginRes = await app.inject({
        method: "POST",
        url: "/v1/auth/login",
        payload: {
          email: "newuser@example.com",
          password: "StrongPassword123",
        },
      });
      const cookie1 = extractCookie(loginRes);

      // 2. Normal rotation: cookie1 -> cookie2
      const refreshRes = await app.inject({
        method: "POST",
        url: "/v1/auth/refresh",
        headers: {
          cookie: cookie1,
        },
      });
      expect(refreshRes.statusCode).toBe(200);
      const cookie2 = extractCookie(refreshRes);

      // 3. Attack / Replay: Attacker presents the already revoked cookie1!
      const replayRes = await app.inject({
        method: "POST",
        url: "/v1/auth/refresh",
        headers: {
          cookie: cookie1,
        },
      });

      expect(replayRes.statusCode).toBe(401);

      // 4. Verification of Reuse Defense: cookie2 must now ALSO be revoked!
      const subsequentRes = await app.inject({
        method: "POST",
        url: "/v1/auth/refresh",
        headers: {
          cookie: cookie2,
        },
      });

      expect(subsequentRes.statusCode).toBe(401);
    });

    it("revokes replacement sessions when concurrent refresh requests replay the same token", async () => {
      const registration = await app.inject({
        method: "POST",
        url: "/v1/auth/register",
        payload: { email: "concurrent-replay@example.test", password: "StrongPassword123" },
      });
      expect(registration.statusCode).toBe(201);
      const userId = registration.json().user.id;
      const cookie1 = extractCookie(registration);

      const [resA, resB] = await Promise.all([
        app.inject({ method: "POST", url: "/v1/auth/refresh", headers: { cookie: cookie1 } }),
        app.inject({ method: "POST", url: "/v1/auth/refresh", headers: { cookie: cookie1 } }),
      ]);

      expect([resA.statusCode, resB.statusCode].sort()).toEqual([200, 401]);
      const winner = resA.statusCode === 200 ? resA : resB;
      const replacementCookie = extractCookie(winner);

      const activeRows = await dbHandle.client`
        SELECT id FROM refresh_sessions WHERE user_id = ${userId}::uuid AND revoked_at IS NULL
      `;
      expect(activeRows).toHaveLength(0);

      const followUp = await app.inject({
        method: "POST",
        url: "/v1/auth/refresh",
        headers: { cookie: replacementCookie },
      });
      expect(followUp.statusCode).toBe(401);
    });

    it("serializes sibling session rotation against concurrent reuse revocation", async () => {
      const email = "interleaved-reuse@example.test";
      const password = "StrongPassword123";
      const regRes = await app.inject({
        method: "POST",
        url: "/v1/auth/register",
        payload: { email, password },
      });
      expect(regRes.statusCode).toBe(201);
      const userId = regRes.json().user.id;
      const cookieA = extractCookie(regRes);

      const loginRes = await app.inject({
        method: "POST",
        url: "/v1/auth/login",
        payload: { email, password },
      });
      expect(loginRes.statusCode).toBe(200);
      const cookieB = extractCookie(loginRes);

      // Rotate cookieA once so presenting cookieA again triggers reuse revocation.
      const rotatedA = await app.inject({
        method: "POST",
        url: "/v1/auth/refresh",
        headers: { cookie: cookieA },
      });
      expect(rotatedA.statusCode).toBe(200);

      let markPaused!: () => void;
      const pausedBeforeInsert = new Promise<void>((resolve) => {
        markPaused = resolve;
      });
      let releaseInsert!: () => void;
      const allowInsert = new Promise<void>((resolve) => {
        releaseInsert = resolve;
      });

      const originalCreate = database.createRefreshSession;
      const createSpy = vi
        .spyOn(database, "createRefreshSession")
        .mockImplementationOnce(async (...args) => {
          markPaused();
          await allowInsert;
          return originalCreate(...args);
        });

      let rotationPromise: ReturnType<typeof app.inject>;
      let replayPromise: ReturnType<typeof app.inject>;
      try {
        rotationPromise = app.inject({
          method: "POST",
          url: "/v1/auth/refresh",
          headers: { cookie: cookieB },
        });
        await pausedBeforeInsert;

        // Trigger reuse detection while sibling rotation holds the per-user lock before insert.
        replayPromise = app.inject({
          method: "POST",
          url: "/v1/auth/refresh",
          headers: { cookie: cookieA },
        });

        // Give the replay request a brief moment to reach the per-user lock before releasing.
        await new Promise((resolve) => setTimeout(resolve, 50));
        releaseInsert();

        const [rotationRes, replayRes] = await Promise.all([rotationPromise, replayPromise]);
        expect(rotationRes.statusCode).toBe(200);
        expect(replayRes.statusCode).toBe(401);

        const replacementCookieB = extractCookie(rotationRes);
        const activeRows = await dbHandle.client`
          SELECT id FROM refresh_sessions WHERE user_id = ${userId}::uuid AND revoked_at IS NULL
        `;
        expect(activeRows).toHaveLength(0);

        const subsequentB = await app.inject({
          method: "POST",
          url: "/v1/auth/refresh",
          headers: { cookie: replacementCookieB },
        });
        expect(subsequentB.statusCode).toBe(401);
      } finally {
        releaseInsert();
        createSpy.mockRestore();
      }
    });

    it("POST /v1/auth/logout revokes session and clears cookie", async () => {
      const loginRes = await app.inject({
        method: "POST",
        url: "/v1/auth/login",
        payload: {
          email: "newuser@example.com",
          password: "StrongPassword123",
        },
      });
      const cookie = extractCookie(loginRes);

      const logoutRes = await app.inject({
        method: "POST",
        url: "/v1/auth/logout",
        headers: {
          cookie,
        },
      });

      expect(logoutRes.statusCode).toBe(200);
      const clearCookie = extractCookie(logoutRes);
      expect(clearCookie).toMatch(/refresh_token=;|Max-Age=0|expires=/i);

      // Session should no longer be refreshable
      const refreshRes = await app.inject({
        method: "POST",
        url: "/v1/auth/refresh",
        headers: {
          cookie,
        },
      });
      expect(refreshRes.statusCode).toBe(401);
    });
  });

  describe("Experiment 1: Registration Concurrency Race Condition", () => {
    it("handles concurrent duplicate registrations: 1 succeeds (201), 1 fails with 409 Conflict", async () => {
      const raceEmail = "race_condition@example.com";
      const payload = {
        email: raceEmail,
        password: "RacePassword123",
      };

      // Send 2 registration requests simultaneously
      const [res1, res2] = await Promise.all([
        app.inject({
          method: "POST",
          url: "/v1/auth/register",
          payload,
        }),
        app.inject({
          method: "POST",
          url: "/v1/auth/register",
          payload,
        }),
      ]);

      const statusCodes = [res1.statusCode, res2.statusCode].sort();
      expect(statusCodes).toEqual([201, 409]);

      // Exactly 1 user exists in DB
      const usersInDb = await dbHandle.client`
        SELECT id, email FROM users WHERE email = ${raceEmail}
      `;
      expect(usersInDb).toHaveLength(1);
    });
  });
});

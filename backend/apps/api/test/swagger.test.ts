import "reflect-metadata";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import type { OpenAPIObject } from "@nestjs/swagger";
import { createDatabase } from "@streamflow/database";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type BuildAppConfig, buildApp } from "../src/app.module.js";

const database = createDatabase("postgres://test:test@127.0.0.1:54399/swagger");
const apps: NestFastifyApplication[] = [];

async function createApp(
  overrides: Partial<BuildAppConfig> & { ENABLE_SWAGGER?: "true" | "false" } = {},
) {
  const app = await buildApp(
    {
      NODE_ENV: "test",
      DATABASE_URL: "postgres://test:test@127.0.0.1:54399/swagger",
      JWT_SECRET: "swagger-test-secret-at-least-32-characters",
      STORAGE_ACCESS_KEY_ID: "test-access",
      STORAGE_SECRET_ACCESS_KEY: "test-secret",
      ...overrides,
    },
    database,
  );
  apps.push(app);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  return app;
}

afterAll(async () => {
  for (const app of apps) await app.close();
  await database.close();
});

describe("Swagger HTTP documentation", () => {
  let app: NestFastifyApplication;
  beforeAll(async () => {
    app = await createApp();
  });

  it("serves UI, local assets and JSON without requiring a token or a database", async () => {
    const ui = await app.inject({ method: "GET", url: "/docs" });
    expect(ui.statusCode).toBe(200);
    expect(ui.headers["content-type"]).toContain("text/html");
    expect(ui.body).toContain("swagger-ui");
    const asset = await app.inject({ method: "GET", url: "/docs/swagger-ui-bundle.js" });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers["content-type"]).toMatch(/javascript/);
    const spec = await app.inject({ method: "GET", url: "/docs-json" });
    expect(spec.statusCode).toBe(200);
    expect(spec.json()).toMatchObject({
      openapi: "3.0.0",
      info: { title: "StreamFlow API" },
    });
  });

  it.each([
    { NODE_ENV: "development" as const, ENABLE_SWAGGER: "false" as const },
    { NODE_ENV: "production" as const },
  ])("does not expose docs when disabled: %j", async (config) => {
    const disabled = await createApp(config);
    for (const url of ["/docs", "/docs-json", "/docs-yaml", "/docs/swagger-ui-bundle.js"]) {
      const response = await disabled.inject({ method: "GET", url });
      expect(response.statusCode).toBe(404);
    }
  });

  it("allows explicitly enabling Swagger in production", async () => {
    const enabled = await createApp({ NODE_ENV: "production", ENABLE_SWAGGER: "true" });
    expect((await enabled.inject({ method: "GET", url: "/docs-json" })).statusCode).toBe(200);
  });

  it("keeps application authentication enforced", async () => {
    expect((await app.inject({ method: "GET", url: "/v1/auth/me" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/health/live" })).statusCode).toBe(200);
  });

  it("describes serialized admin records including nullable dates and extra database fields", async () => {
    const doc = (await app.inject({ method: "GET", url: "/docs-json" })).json<OpenAPIObject>();
    const record = {
      type: "object",
      additionalProperties: true,
      properties: {
        createdAt: { type: "string" },
        updatedAt: { type: "string" },
        publishedAt: { type: "string", nullable: true },
      },
    };
    expect(doc.paths["/v1/admin/media"].post?.responses["201"]).toMatchObject({
      content: { "application/json": { schema: record } },
    });
    expect(doc.paths["/v1/admin/media"].get?.responses["200"]).toMatchObject({
      content: { "application/json": { schema: { type: "array", items: record } } },
    });
    expect(doc.paths["/v1/admin/media/{id}"].patch?.responses["200"]).toMatchObject({
      content: { "application/json": { schema: record } },
    });
  });

  it("documents bodies, query defaults, authentication and actual response codes", async () => {
    const response = await app.inject({ method: "GET", url: "/docs-json" });
    const doc = response.json<OpenAPIObject>();
    expect(doc.components?.securitySchemes).toMatchObject({
      bearer: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
      refreshCookie: { type: "apiKey", in: "cookie", name: "refresh_token" },
    });
    expect(doc.paths["/v1/auth/login"].post).toMatchObject({
      tags: ["Authentication"],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              required: ["email", "password"],
              properties: {
                email: { type: "string", format: "email" },
                password: { type: "string" },
              },
            },
          },
        },
      },
      responses: {
        "200": {
          content: {
            "application/json": {
              schema: {
                properties: { accessToken: { type: "string" }, user: { type: "object" } },
              },
            },
          },
        },
      },
    });
    expect(doc.paths["/v1/auth/me"].get?.security).toEqual([{ bearer: [] }]);
    expect(doc.paths["/v1/auth/refresh"].post?.security).toEqual([{ refreshCookie: [] }]);
    for (const path of ["/v1/media", "/v1/kkphim/movies", "/v1/playback/{id}/manifest"]) {
      expect(doc.paths[path].get?.security ?? []).toEqual([]);
    }
    expect(doc.paths["/v1/media"].get?.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "limit",
          in: "query",
          required: false,
          schema: expect.objectContaining({
            type: "integer",
            minimum: 1,
            maximum: 50,
            default: 20,
          }),
        }),
        expect.objectContaining({
          name: "type",
          in: "query",
          required: false,
          schema: expect.objectContaining({ enum: ["AUDIO", "VIDEO"] }),
        }),
      ]),
    );
    expect(doc.paths["/v1/search"].get?.parameters).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "q", in: "query", required: true })]),
    );
    expect(doc.paths["/v1/me/media/{id}/resubmit"].post?.requestBody).toMatchObject({
      content: {
        "application/json": {
          schema: {
            required: ["expectedVersion"],
            properties: {
              expectedVersion: { type: "integer", minimum: 0, exclusiveMinimum: true },
            },
          },
        },
      },
    });
    expect(doc.paths["/v1/uploads/init"].post?.requestBody).toMatchObject({
      content: {
        "application/json": {
          schema: {
            properties: {
              mimeType: { enum: expect.arrayContaining(["video/mp4"]) },
              expectedSize: { type: "integer", maximum: 1073741824 },
            },
          },
        },
      },
    });
    expect(doc.paths["/v1/me/media/{id}"].delete?.responses["204"]).toBeDefined();
    expect(doc.paths["/v1/me/media/{id}"].delete?.responses).not.toHaveProperty("200");
    expect(doc.paths["/v1/admin/media/{id}/transcode"].post?.responses["202"]).toBeDefined();
    expect(doc.paths["/v1/admin/reviews/{id}/reject"].post?.security).toEqual([{ bearer: [] }]);
    expect(doc.paths["/metrics"].get?.responses["200"]).toMatchObject({
      content: { "text/plain": { schema: { type: "string" } } },
    });
    expect(Object.keys(doc.paths).some((path) => path.startsWith("/v1/preview"))).toBe(false);
  });
});

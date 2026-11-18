import "reflect-metadata";
import { Global, Module } from "@nestjs/common";
import { APP_GUARD, NestFactory } from "@nestjs/core";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { AuthGuard } from "../src/auth/auth.guard.js";
import { CacheService } from "../src/cache/cache.service.js";
import { API_CONFIG_TOKEN, DATABASE_HANDLE_TOKEN } from "../src/constants.js";
import { KkphimModule } from "../src/kkphim/kkphim.module.js";

// No database or socket is needed: only the upstream network and Redis are replaced.
@Global()
@Module({
  providers: [
    {
      provide: CacheService,
      useValue: {
        getOrSetWithSingleflight: <T>(_key: string, _ttl: number, load: () => Promise<T>) => load(),
        defaultTtl: 60,
      },
    },
  ],
  exports: [CacheService],
})
class TestCacheModule {}

@Module({
  imports: [TestCacheModule, KkphimModule.register({})],
  providers: [
    { provide: API_CONFIG_TOKEN, useValue: { JWT_SECRET: "unused-for-public-provider-routes" } },
    { provide: DATABASE_HANDLE_TOKEN, useValue: {} },
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
class ProviderTestApp {}

describe("KKPhim public HTTP integration", () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    app = await NestFactory.create<NestFastifyApplication>(ProviderTestApp, new FastifyAdapter(), {
      logger: false,
    });
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });
  afterEach(() => vi.unstubAllGlobals());
  afterAll(async () => {
    await app?.close();
  });

  it("serves latest movies without authentication using normalized provider data", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            status: true,
            items: [
              {
                _id: "provider-id",
                slug: "phim-moi",
                name: "Phim mới",
                year: 2026,
                poster_url: "upload/vod/phim-moi.jpg",
                thumb_url: "",
                origin_name: "New Movie",
              },
            ],
            pathImage: "https://phimimg.com/",
            pagination: { currentPage: 1, totalPages: 2, totalItems: 48, totalItemsPerPage: 24 },
          }),
        ),
      ),
    );
    const response = await app.inject({ method: "GET", url: "/v1/kkphim/movies?page=1" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      page: 1,
      hasMore: true,
      items: [
        {
          id: "provider-id",
          title: "Phim mới",
          posterUrl: "https://phimimg.com/upload/vod/phim-moi.jpg",
        },
      ],
    });
  });

  it("rejects invalid pagination and missing search terms before fetching upstream", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    for (const url of [
      "/v1/kkphim/movies?page=0",
      "/v1/kkphim/search?q=%20%20",
      "/v1/kkphim/movies/invalid_slug",
    ]) {
      const response = await app.inject({ method: "GET", url });
      expect(response.statusCode).toBe(400);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("returns an empty successful search page without confusing it with an upstream error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            status: "success",
            data: {
              items: [],
              params: {
                pagination: { currentPage: 1, totalItems: 0, totalItemsPerPage: 24, totalPages: 0 },
              },
            },
          }),
        ),
      ),
    );
    const response = await app.inject({ method: "GET", url: "/v1/kkphim/search?q=khong-co-phim" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ items: [], hasMore: false, totalItems: 0 });
  });

  it("maps missing details to 404 and provider failures to 503", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ status: false, msg: "Không tìm thấy phim" })),
        )
        .mockResolvedValueOnce(new Response("Upstream unavailable", { status: 502 })),
    );
    const missing = await app.inject({ method: "GET", url: "/v1/kkphim/movies/khong-ton-tai" });
    expect(missing.statusCode).toBe(404);
    const unavailable = await app.inject({ method: "GET", url: "/v1/kkphim/movies" });
    expect(unavailable.statusCode).toBe(503);
  });
});

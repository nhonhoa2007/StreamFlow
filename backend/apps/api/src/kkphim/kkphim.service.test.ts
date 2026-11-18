import "reflect-metadata";
import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CacheService } from "../cache/cache.service.js";
import { KkphimService } from "./kkphim.service.js";

const movie = {
  _id: "provider-1",
  slug: "hanh-trinh",
  name: "Hành Trình",
  origin_name: "The Journey",
  poster_url: "upload/vod/poster.jpg",
  thumb_url: "https://images.example/thumb.jpg",
  year: 2025,
  quality: "HD",
  lang: "Vietsub",
  episode_current: "Tập 2",
};
const latest = {
  status: true,
  msg: "",
  items: [movie],
  pagination: { currentPage: 1, totalPages: 3, totalItems: 61, totalItemsPerPage: 24 },
};

function memoryCache(): CacheService {
  const values = new Map<string, unknown>();
  return {
    defaultTtl: 60,
    async getOrSetWithSingleflight<T>(key: string, _ttl: number, loader: () => Promise<T>) {
      if (values.has(key)) return values.get(key) as T;
      const value = await loader();
      values.set(key, value);
      return value;
    },
  } as CacheService;
}

describe("KkphimService", () => {
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;
  let service: KkphimService;

  beforeEach(() => {
    fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
    service = new KkphimService({}, memoryCache());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("normalizes the latest top-level response and caches the validated result", async () => {
    fetchMock.mockResolvedValueOnce(Response.json(latest));
    const result = await service.list({});
    expect(result).toEqual({
      items: [
        {
          id: "provider-1",
          slug: "hanh-trinh",
          title: "Hành Trình",
          originalTitle: "The Journey",
          posterUrl: "https://phimimg.com/upload/vod/poster.jpg",
          thumbnailUrl: "https://images.example/thumb.jpg",
          year: 2025,
          quality: "HD",
          language: "Vietsub",
          currentEpisode: "Tập 2",
        },
      ],
      page: 1,
      totalPages: 3,
      totalItems: 61,
      hasMore: true,
    });
    expect(await service.list({ page: "1" })).toEqual(result);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "https://phimapi.com/danh-sach/phim-moi-cap-nhat?page=1",
    );
  });

  it("normalizes nested search pagination and CDN-relative images, encoding the search term", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({
        status: "success",
        data: {
          APP_DOMAIN_CDN_IMAGE: "https://cdn.example/images/",
          items: [movie],
          params: { pagination: { currentPage: 2, totalItems: 25, totalItemsPerPage: 24 } },
        },
      }),
    );
    const result = await service.search({ q: "  tình yêu & đời  ", page: "2" });
    expect(result).toMatchObject({ page: 2, totalPages: 2, totalItems: 25, hasMore: false });
    expect(result.items[0]?.posterUrl).toBe("https://cdn.example/images/upload/vod/poster.jpg");
    const requestedUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(requestedUrl.pathname).toBe("/v1/api/tim-kiem");
    expect([...requestedUrl.searchParams]).toEqual([
      ["keyword", "tình yêu & đời"],
      ["page", "2"],
      ["limit", "24"],
    ]);
  });

  it("accepts empty search pages and the latest pathImage CDN", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({
        ...latest,
        pathImage: "https://cdn.example",
        items: [{ ...movie, poster_url: "/poster.jpg" }],
      }),
    );
    expect((await service.list({})).items[0]?.posterUrl).toBe("https://cdn.example/poster.jpg");
    fetchMock.mockResolvedValueOnce(
      Response.json({
        status: "success",
        data: {
          items: [],
          params: {
            pagination: { currentPage: 1, totalPages: 0, totalItems: 0, totalItemsPerPage: 24 },
          },
        },
      }),
    );
    expect(await service.search({ q: "missing" })).toEqual({
      items: [],
      page: 1,
      totalPages: 0,
      totalItems: 0,
      hasMore: false,
    });
  });

  it("keeps upcoming movie details when the provider returns a blank episode placeholder", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({
        status: true,
        movie: { ...movie, status: "trailer", content: "Sắp chiếu" },
        episodes: [
          {
            server_name: "Vietsub #1",
            server_data: [
              { name: "", slug: "", filename: "", link_embed: "", link_m3u8: "" },
              { name: "Trailer", slug: "trailer", link_embed: "", link_m3u8: "" },
            ],
          },
        ],
      }),
    );
    expect(await service.getDetail("hanh-trinh")).toMatchObject({
      title: "Hành Trình",
      description: "Sắp chiếu",
      status: "trailer",
      servers: [
        {
          name: "Vietsub #1",
          episodes: [
            {
              name: "Trailer",
              slug: "trailer",
              streamUrl: null,
              embedUrl: null,
            },
          ],
        },
      ],
    });
  });

  it("still rejects malformed playable episodes instead of treating them as placeholders", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({
        status: true,
        movie,
        episodes: [
          {
            server_name: "Vietsub #1",
            server_data: [
              {
                name: "",
                slug: "",
                link_embed: "",
                link_m3u8: "https://video.example/1.m3u8",
              },
            ],
          },
        ],
      }),
    );
    await expect(service.getDetail("hanh-trinh")).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it("omits an entirely blank placeholder server without hiding the movie", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({
        status: true,
        movie: { ...movie, status: "trailer" },
        episodes: [
          {
            server_name: "",
            server_data: [
              {
                name: "",
                slug: "",
                filename: "",
                link_embed: "",
                link_m3u8: "",
              },
            ],
          },
        ],
      }),
    );
    expect(await service.getDetail("hanh-trinh")).toMatchObject({
      title: "Hành Trình",
      status: "trailer",
      servers: [],
    });
  });

  it("preserves episode servers and HLS/embed choices while removing unsafe URLs and markup", async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({
        status: true,
        movie: {
          ...movie,
          content: "<p>Xin <strong>chào</strong> &amp; bạn.</p><script>alert(1)</script>",
          category: [{ name: "Phiêu Lưu" }],
          country: [{ name: "Việt Nam" }],
          actor: ["Diễn Viên"],
          director: ["Đạo Diễn"],
          time: "45 phút/tập",
          status: "ongoing",
          poster_url: "javascript:alert(1)",
          thumb_url: "//unsafe.example/a.jpg",
        },
        episodes: [
          {
            server_name: "Vietsub #1",
            server_data: [
              {
                name: "Tập 1",
                slug: "tap-1",
                link_m3u8: "https://video.example/1.m3u8",
                link_embed: "https://player.example/1",
              },
            ],
          },
          {
            server_name: "Vietsub #2",
            server_data: [
              {
                name: "Tập 1",
                slug: "tap-1",
                link_m3u8: "javascript:alert(1)",
                link_embed: "https://player.example/backup",
              },
            ],
          },
        ],
      }),
    );
    expect(await service.getDetail("hanh-trinh")).toMatchObject({
      description: "Xin chào & bạn.",
      categories: ["Phiêu Lưu"],
      countries: ["Việt Nam"],
      actors: ["Diễn Viên"],
      directors: ["Đạo Diễn"],
      duration: "45 phút/tập",
      status: "ongoing",
      posterUrl: null,
      thumbnailUrl: null,
      servers: [
        {
          name: "Vietsub #1",
          episodes: [
            {
              name: "Tập 1",
              slug: "tap-1",
              streamUrl: "https://video.example/1.m3u8",
              embedUrl: "https://player.example/1",
            },
          ],
        },
        {
          name: "Vietsub #2",
          episodes: [
            {
              name: "Tập 1",
              slug: "tap-1",
              streamUrl: null,
              embedUrl: "https://player.example/backup",
            },
          ],
        },
      ],
    });
  });

  it.each([
    { page: "0" },
    { page: "10001" },
    { page: "1.5" },
    { page: "1e2" },
    { page: ["1", "2"] },
  ])("rejects invalid page %j before requesting upstream", async (query) => {
    await expect(service.list(query)).rejects.toBeInstanceOf(BadRequestException);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each([{}, { q: " " }, { q: ["a", "b"] }, { q: "a".repeat(201) }, { q: "hello\nworld" }])(
    "rejects invalid search %j",
    async (query) => {
      await expect(service.search(query)).rejects.toBeInstanceOf(BadRequestException);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
  it.each(["../admin", "https://evil.example", "bad?slug", "a%2fb", "a".repeat(256)])(
    "rejects invalid detail slug %s",
    async (slug) => {
      await expect(service.getDetail(slug)).rejects.toBeInstanceOf(BadRequestException);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    { status: true },
    { ...latest, items: [{ slug: "bad" }] },
    { ...latest, pagination: { currentPage: 1, totalItems: "bad", totalPages: 1 } },
    { status: false, items: [], pagination: latest.pagination },
  ])("does not cache malformed list payloads", async (payload) => {
    fetchMock
      .mockResolvedValueOnce(Response.json(payload))
      .mockResolvedValueOnce(Response.json(latest));
    await expect(service.list({})).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect((await service.list({})).items[0]?.title).toBe("Hành Trình");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("uses 404 only for an explicitly missing movie", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await expect(service.getDetail("missing")).rejects.toBeInstanceOf(NotFoundException);
    fetchMock.mockResolvedValueOnce(Response.json({ status: false, msg: "Không tìm thấy phim" }));
    await expect(service.getDetail("missing")).rejects.toBeInstanceOf(NotFoundException);
    fetchMock.mockResolvedValueOnce(Response.json({ status: true, movie: {} }));
    await expect(service.getDetail("broken")).rejects.toBeInstanceOf(ServiceUnavailableException);
    fetchMock.mockResolvedValueOnce(Response.json({ status: false, msg: "Maintenance" }));
    await expect(service.getDetail("broken")).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it.each([404, 429, 500, 302])(
    "maps upstream status %s to unavailable for listings",
    async (status) => {
      fetchMock.mockResolvedValueOnce(new Response(null, { status }));
      await expect(service.list({})).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(fetchMock.mock.calls[0]?.[1]?.redirect).toBe("error");
    },
  );

  it("maps transport errors and non-JSON bodies to unavailable", async () => {
    fetchMock.mockRejectedValueOnce(new Error("Network unavailable"));
    await expect(service.list({})).rejects.toBeInstanceOf(ServiceUnavailableException);
    fetchMock.mockResolvedValueOnce(new Response("<html>maintenance</html>"));
    await expect(service.list({})).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("aborts an upstream request when its configured deadline expires", async () => {
    vi.useFakeTimers();
    service = new KkphimService({ KKPHIM_TIMEOUT_MS: 100 }, memoryCache());
    fetchMock.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("Aborted")), {
            once: true,
          });
        }),
    );
    let settled = false;
    const request = service.list({}).finally(() => {
      settled = true;
    });
    const result = expect(request).rejects.toBeInstanceOf(ServiceUnavailableException);
    await vi.advanceTimersByTimeAsync(99);
    expect(settled).toBe(false);
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await result;
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });

  it("keeps cache entries isolated between configured upstream bases", async () => {
    const cache = memoryCache();
    const first = new KkphimService({}, cache);
    const second = new KkphimService({ KKPHIM_API_BASE_URL: "https://other.example" }, cache);
    fetchMock
      .mockResolvedValueOnce(Response.json(latest))
      .mockResolvedValueOnce(
        Response.json({ ...latest, items: [{ ...movie, name: "Other provider" }] }),
      );
    await first.list({});
    expect((await second.list({})).items[0]?.title).toBe("Other provider");
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe(
      "https://other.example/danh-sach/phim-moi-cap-nhat?page=1",
    );
  });
});

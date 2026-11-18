import { createHash } from "node:crypto";
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { KkphimMovieDetail, KkphimMoviePage } from "@streamflow/contracts";
import { CacheService } from "../cache/cache.service.js";
import { API_CONFIG_TOKEN } from "../constants.js";
import { normalizeDetail, normalizePage, record } from "./kkphim.normalizer.js";

export interface KkphimConfig {
  KKPHIM_API_BASE_URL?: string;
  KKPHIM_TIMEOUT_MS?: number;
}

const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function parsePage(value: unknown): number {
  if (value === undefined) return 1;
  if (
    (typeof value !== "string" && typeof value !== "number") ||
    !/^[1-9]\d*$/.test(String(value))
  ) {
    throw new BadRequestException("page must be an integer between 1 and 10000");
  }
  const page = Number(value);
  if (!Number.isSafeInteger(page) || page > 10000) {
    throw new BadRequestException("page must be an integer between 1 and 10000");
  }
  return page;
}

@Injectable()
export class KkphimService {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly cachePrefix: string;

  constructor(
    @Inject(API_CONFIG_TOKEN) config: KkphimConfig,
    @Inject(CacheService) private readonly cache: CacheService,
  ) {
    const base = new URL(config.KKPHIM_API_BASE_URL ?? "https://phimapi.com");
    if (
      !["https:", "http:"].includes(base.protocol) ||
      base.username ||
      base.password ||
      base.pathname !== "/" ||
      base.search ||
      base.hash
    ) {
      throw new Error("KKPHIM_API_BASE_URL must be an HTTP(S) origin");
    }
    this.baseUrl = base.origin;
    this.timeoutMs = config.KKPHIM_TIMEOUT_MS ?? 10000;
    if (!Number.isInteger(this.timeoutMs) || this.timeoutMs < 1 || this.timeoutMs > 60000) {
      throw new Error("KKPHIM_TIMEOUT_MS must be an integer between 1 and 60000");
    }
    this.cachePrefix = `kkphim:v1:${createHash("sha256").update(this.baseUrl).digest("hex")}`;
  }

  async list(query: Record<string, unknown>): Promise<KkphimMoviePage> {
    const page = parsePage(query.page);
    const url = new URL("/danh-sach/phim-moi-cap-nhat", this.baseUrl);
    url.searchParams.set("page", String(page));
    return this.cached(`latest:${page}`, async () => normalizePage(await this.fetchJson(url)));
  }

  async search(query: Record<string, unknown>): Promise<KkphimMoviePage> {
    const page = parsePage(query.page);
    if (
      typeof query.q !== "string" ||
      [...query.q].some(
        (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
      )
    ) {
      throw new BadRequestException(
        "q must contain 1 to 200 characters without control characters",
      );
    }
    const keyword = query.q.trim();
    if (!keyword || keyword.length > 200) {
      throw new BadRequestException("q must contain 1 to 200 characters");
    }
    const url = new URL("/v1/api/tim-kiem", this.baseUrl);
    url.searchParams.set("keyword", keyword);
    url.searchParams.set("page", String(page));
    url.searchParams.set("limit", "24");
    const queryKey = createHash("sha256").update(keyword).digest("hex");
    return this.cached(`search:${page}:${queryKey}`, async () =>
      normalizePage(await this.fetchJson(url)),
    );
  }

  async getDetail(slug: string): Promise<KkphimMovieDetail> {
    if (typeof slug !== "string" || slug.length > 255 || !SLUG_PATTERN.test(slug)) {
      throw new BadRequestException("Invalid movie slug");
    }
    return this.cached(`detail:${slug}`, async () => {
      const payload = await this.fetchJson(new URL(`/phim/${slug}`, this.baseUrl), true);
      if (
        payload.status === false &&
        typeof payload.msg === "string" &&
        /không tìm thấy|khong tim thay|not found|does not exist/i.test(payload.msg)
      ) {
        throw new NotFoundException("KKPhim movie not found");
      }
      return normalizeDetail(payload);
    });
  }

  private async cached<T>(key: string, loader: () => Promise<T>): Promise<T> {
    try {
      // CacheService coalesces misses and remains available when Redis is down.
      // A failed normalizer rejects the loader, so invalid provider data is never cached.
      return await this.cache.getOrSetWithSingleflight(
        `${this.cachePrefix}:${key}`,
        this.cache.defaultTtl,
        loader,
      );
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      throw new ServiceUnavailableException(
        "KKPhim is temporarily unavailable. Please try again later.",
      );
    }
  }

  private async fetchJson(url: URL, detail = false): Promise<Record<string, unknown>> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      // A configured origin is the only server-side destination; redirects are rejected.
      const response = await fetch(url, {
        headers: { Accept: "application/json" },
        signal: controller.signal,
        redirect: "error",
      });
      if (detail && response.status === 404) throw new NotFoundException("KKPhim movie not found");
      if (!response.ok) throw new Error("KKPhim upstream request failed");
      return record(await response.json());
    } finally {
      clearTimeout(timeout);
    }
  }
}

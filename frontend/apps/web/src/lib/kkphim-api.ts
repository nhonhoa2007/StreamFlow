import {
  type KkphimMovieDetail,
  KkphimMovieDetailSchema,
  type KkphimMoviePage,
  KkphimMoviePageSchema,
} from "@streamflow/contracts";
import { getApiBaseUrl } from "./media-api";

export interface KkphimResult<T> {
  data?: T;
  error?: string;
}

async function requestKkphim<T>(
  path: string,
  schema: { safeParse: (value: unknown) => { success: boolean; data?: T } },
  baseUrl?: string,
): Promise<KkphimResult<T>> {
  try {
    const response = await fetch(`${getApiBaseUrl(baseUrl)}${path}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) return { error: "Chưa thể tải KKPhim. Vui lòng thử lại." };
    const parsed = schema.safeParse(await response.json());
    return parsed.success
      ? { data: parsed.data }
      : { error: "Dữ liệu phim chưa sẵn sàng. Vui lòng thử lại." };
  } catch {
    return { error: "Không thể kết nối KKPhim. Vui lòng thử lại sau." };
  }
}

export function fetchKkphimMovies(page = 1, baseUrl?: string) {
  return requestKkphim<KkphimMoviePage>(
    `/v1/kkphim/movies?page=${page}`,
    KkphimMoviePageSchema,
    baseUrl,
  );
}

export function searchKkphimMovies(query: string, page = 1, baseUrl?: string) {
  const params = new URLSearchParams({ q: query, page: String(page) });
  return requestKkphim<KkphimMoviePage>(
    `/v1/kkphim/search?${params}`,
    KkphimMoviePageSchema,
    baseUrl,
  );
}

export function fetchKkphimMovie(slug: string, baseUrl?: string) {
  return requestKkphim<KkphimMovieDetail>(
    `/v1/kkphim/movies/${encodeURIComponent(slug)}`,
    KkphimMovieDetailSchema,
    baseUrl,
  );
}

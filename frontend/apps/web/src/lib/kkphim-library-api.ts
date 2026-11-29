import {
  KkphimLibraryItemSchema,
  type KkphimLibraryResponse,
  KkphimLibraryResponseSchema,
  type KkphimPlaybackProgressInput,
  type KkphimPlaybackProgressResponse,
  KkphimPlaybackProgressResponseSchema,
  type KkphimPlaybackStartInput,
  type KkphimPlaybackStartResponse,
  KkphimPlaybackStartResponseSchema,
  type KkphimSaveMovieInput,
  type KkphimSavedResult,
  KkphimSavedResultSchema,
} from "@streamflow/contracts";
import { authenticatedFetch } from "./auth-fetch";
import { getApiBaseUrl } from "./media-api";

interface Result<T> {
  data?: T;
  error?: string;
}

async function request<T>(
  token: string,
  path: string,
  schema: { safeParse: (value: unknown) => { success: boolean; data?: T } },
  init: RequestInit = {},
  baseUrl?: string,
): Promise<Result<T>> {
  try {
    const response = await authenticatedFetch(`${getApiBaseUrl(baseUrl)}${path}`, token, {
      cache: "no-store",
      ...init,
    });
    if (!response.ok) return { error: "Your KKPhim library is currently unavailable." };
    const parsed = schema.safeParse(await response.json());
    return parsed.success
      ? { data: parsed.data }
      : { error: "Received invalid data from your KKPhim library." };
  } catch {
    return { error: "Your KKPhim library is currently unavailable." };
  }
}

const collection = "/v1/library/kkphim/movies";

export function fetchKkphimLibrary(token: string, baseUrl?: string) {
  return request<KkphimLibraryResponse>(
    token,
    collection,
    KkphimLibraryResponseSchema,
    { method: "GET" },
    baseUrl,
  );
}

export function saveKkphimMovie(
  token: string,
  movieId: string,
  payload: KkphimSaveMovieInput,
  baseUrl?: string,
) {
  return request(
    token,
    `${collection}/${encodeURIComponent(movieId)}`,
    KkphimLibraryItemSchema,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    baseUrl,
  );
}

export function removeKkphimMovie(token: string, movieId: string, baseUrl?: string) {
  return request<KkphimSavedResult>(
    token,
    `${collection}/${encodeURIComponent(movieId)}`,
    KkphimSavedResultSchema,
    { method: "DELETE" },
    baseUrl,
  );
}

export function startKkphimPlayback(
  token: string,
  movieId: string,
  payload: KkphimPlaybackStartInput,
  baseUrl?: string,
) {
  return request<KkphimPlaybackStartResponse>(
    token,
    `${collection}/${encodeURIComponent(movieId)}/playback`,
    KkphimPlaybackStartResponseSchema,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    baseUrl,
  );
}

export function updateKkphimPlaybackProgress(
  token: string,
  sessionId: string,
  payload: KkphimPlaybackProgressInput,
  baseUrl?: string,
) {
  return request<KkphimPlaybackProgressResponse>(
    token,
    `/v1/library/kkphim/playback-sessions/${encodeURIComponent(sessionId)}/progress`,
    KkphimPlaybackProgressResponseSchema,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    baseUrl,
  );
}

import {
  type ConfirmDiscoveryPlayback,
  type DiscoveryEventResponse,
  DiscoveryEventResponseSchema,
  type DiscoveryInteraction,
  type RecommendationFeedResponse,
  RecommendationFeedResponseSchema,
  type TrendingFeedResponse,
  TrendingFeedResponseSchema,
} from "@streamflow/contracts";
import { authenticatedFetch } from "./auth-fetch";
import { getApiBaseUrl } from "./media-api";

type DiscoveryResult<T> = { data?: T; error?: string };
const unavailable = "Discovery is currently unavailable.";

export async function fetchTrendingFeed(
  baseUrl?: string,
  options?: { signal?: AbortSignal },
): Promise<DiscoveryResult<TrendingFeedResponse>> {
  try {
    const response = await fetch(`${getApiBaseUrl(baseUrl)}/v1/discovery/trending`, {
      cache: "no-store",
      ...(options?.signal ? { signal: options.signal } : {}),
    });
    if (!response.ok) return { error: unavailable };
    const parsed = TrendingFeedResponseSchema.safeParse(await response.json());
    return parsed.success ? { data: parsed.data } : { error: unavailable };
  } catch {
    return { error: unavailable };
  }
}

export async function fetchRecommendationFeed(
  accessToken: string,
  baseUrl?: string,
  options?: { signal?: AbortSignal },
): Promise<DiscoveryResult<RecommendationFeedResponse>> {
  try {
    const response = await authenticatedFetch(
      `${getApiBaseUrl(baseUrl)}/v1/discovery/recommendations`,
      accessToken,
      {
        cache: "no-store",
        ...(options?.signal ? { signal: options.signal } : {}),
      },
    );
    if (!response.ok) return { error: unavailable };
    const parsed = RecommendationFeedResponseSchema.safeParse(await response.json());
    return parsed.success ? { data: parsed.data } : { error: unavailable };
  } catch {
    return { error: unavailable };
  }
}

async function readEventResponse(
  response: Response,
): Promise<DiscoveryResult<DiscoveryEventResponse>> {
  if (!response.ok) return { error: unavailable };
  const parsed = DiscoveryEventResponseSchema.safeParse(await response.json());
  return parsed.success ? { data: parsed.data } : { error: unavailable };
}

export async function recordDiscoveryInteraction(
  payload: DiscoveryInteraction,
  baseUrl?: string,
): Promise<DiscoveryResult<DiscoveryEventResponse>> {
  try {
    return await readEventResponse(
      await fetch(`${getApiBaseUrl(baseUrl)}/v1/discovery/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        keepalive: true,
      }),
    );
  } catch {
    return { error: unavailable };
  }
}

export async function confirmDiscoveryPlayback(
  accessToken: string,
  sessionId: string,
  payload: ConfirmDiscoveryPlayback,
  baseUrl?: string,
): Promise<DiscoveryResult<DiscoveryEventResponse>> {
  try {
    return await readEventResponse(
      await authenticatedFetch(
        `${getApiBaseUrl(baseUrl)}/v1/playback/sessions/${encodeURIComponent(sessionId)}/discovery-start`,
        accessToken,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          keepalive: true,
        },
      ),
    );
  } catch {
    return { error: unavailable };
  }
}

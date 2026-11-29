import {
  type CreatorAnalyticsResponse,
  CreatorAnalyticsResponseSchema,
} from "@streamflow/contracts";
import { authenticatedFetch } from "./auth-fetch";
import { getApiBaseUrl } from "./media-api";

interface Result<T> {
  data?: T;
  error?: string;
}

export async function fetchCreatorAnalytics(
  token: string,
  signal?: AbortSignal,
  baseUrl?: string,
): Promise<Result<CreatorAnalyticsResponse>> {
  try {
    const response = await authenticatedFetch(
      `${getApiBaseUrl(baseUrl)}/v1/me/creator-analytics`,
      token,
      { method: "GET", cache: "no-store", signal },
    );
    if (!response.ok) return { error: "Your playback statistics could not be loaded." };
    const parsed = CreatorAnalyticsResponseSchema.safeParse(await response.json());
    return parsed.success
      ? { data: parsed.data }
      : { error: "The playback statistics response was invalid." };
  } catch {
    return { error: "Your playback statistics could not be loaded." };
  }
}

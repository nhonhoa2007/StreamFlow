import { type DiscoveryEventResponse, DiscoveryEventResponseSchema } from "@streamflow/contracts";
import { authenticatedFetch } from "./auth-fetch";
import { getApiBaseUrl } from "./media-api";

type PlaybackActivityResult = { data?: DiscoveryEventResponse; error?: string };
const unavailable = "Playback activity could not be recorded.";

export async function confirmPlaybackActivity(
  accessToken: string,
  sessionId: string,
  baseUrl?: string,
): Promise<PlaybackActivityResult> {
  try {
    const response = await authenticatedFetch(
      `${getApiBaseUrl(baseUrl)}/v1/playback/sessions/${encodeURIComponent(sessionId)}/playing`,
      accessToken,
      { method: "POST", keepalive: true },
    );
    if (!response.ok) return { error: unavailable };
    const parsed = DiscoveryEventResponseSchema.safeParse(await response.json());
    return parsed.success ? { data: parsed.data } : { error: unavailable };
  } catch {
    return { error: unavailable };
  }
}

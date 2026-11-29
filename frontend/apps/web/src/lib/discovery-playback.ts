import type { MediaItem } from "@streamflow/contracts";
import { confirmDiscoveryPlayback } from "./discovery-api";
import type { DiscoveryAttribution } from "./discovery-attribution";

/** One confirmation for a selected playback, even after pause, buffering, or retry. */
export class DiscoveryPlaybackTracker {
  private attempt:
    | {
        requestId: number;
        mediaId: MediaItem["id"];
        accessToken: string | null;
        attribution: DiscoveryAttribution;
        eventId: string;
        confirmed: boolean;
      }
    | undefined;

  constructor(private readonly send = confirmDiscoveryPlayback) {}

  begin(
    requestId: number,
    mediaId: MediaItem["id"],
    accessToken: string | null,
    attribution?: DiscoveryAttribution,
  ) {
    this.attempt = attribution
      ? {
          requestId,
          mediaId,
          accessToken,
          attribution,
          eventId: crypto.randomUUID(),
          confirmed: false,
        }
      : undefined;
  }

  clear() {
    this.attempt = undefined;
  }

  async playing(requestId: number, mediaId: MediaItem["id"], sessionId: string | null) {
    const attempt = this.attempt;
    if (
      !attempt ||
      attempt.confirmed ||
      attempt.requestId !== requestId ||
      attempt.mediaId !== mediaId ||
      !attempt.accessToken ||
      !sessionId
    )
      return;
    attempt.confirmed = true;
    try {
      await this.send(attempt.accessToken, sessionId, {
        eventId: attempt.eventId,
        token: attempt.attribution.token,
      });
    } catch {
      // Discovery delivery must never interrupt media playback.
    }
  }
}

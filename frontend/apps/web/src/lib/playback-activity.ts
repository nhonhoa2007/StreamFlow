import { confirmPlaybackActivity } from "./playback-api";

/** Confirms actual authenticated playback once for each player request. */
export class PlaybackActivityTracker {
  private attempt:
    | {
        requestId: number;
        accessToken: string | null;
        sessionId: string | null;
        confirmed: boolean;
      }
    | undefined;

  constructor(private readonly send = confirmPlaybackActivity) {}

  begin(requestId: number, accessToken: string | null, sessionId: string | null) {
    this.attempt = { requestId, accessToken, sessionId, confirmed: false };
  }

  setSession(requestId: number, sessionId: string | null) {
    if (this.attempt?.requestId === requestId) this.attempt.sessionId = sessionId;
  }

  clear() {
    this.attempt = undefined;
  }

  async playing(requestId: number, sessionId: string | null) {
    const attempt = this.attempt;
    if (
      !attempt ||
      attempt.requestId !== requestId ||
      attempt.confirmed ||
      !attempt.accessToken ||
      !attempt.sessionId ||
      attempt.sessionId !== sessionId
    )
      return;

    attempt.confirmed = true;
    try {
      await this.send(attempt.accessToken, attempt.sessionId);
    } catch {
      // Activity delivery is best effort and must not interrupt playback.
    }
  }
}

import type { ProgressResponse, UpdateProgress } from "@streamflow/contracts";
const MAX_WATCHED_MS = 600_000;
type Result = { data?: ProgressResponse; error?: string };
export class ProgressSync {
  private sequence = 0;
  private pending: number | null = null;
  private pendingWatchedMs = 0;
  private running: Promise<void> | null = null;
  constructor(
    private readonly save: (payload: UpdateProgress) => Promise<Result>,
    private readonly onError: () => void,
  ) {}
  push(positionMs: number, watchedMs = 0): Promise<void> {
    this.pending = positionMs;
    if (watchedMs > 0) {
      this.pendingWatchedMs += Math.floor(watchedMs);
    }
    if (!this.running)
      this.running = this.drain().finally(() => {
        this.running = null;
      });
    return this.running;
  }
  private buildPayload(positionMs: number, watchedMs: number): UpdateProgress {
    const clamped = Math.min(MAX_WATCHED_MS, Math.max(0, Math.floor(watchedMs)));
    return clamped > 0
      ? { sequence: ++this.sequence, positionMs, watchedMs: clamped }
      : { sequence: ++this.sequence, positionMs };
  }
  private async drain() {
    while (this.pending !== null) {
      let positionMs = this.pending;
      let watchedMs = this.pendingWatchedMs;
      this.pending = null;
      this.pendingWatchedMs = 0;
      let result = await this.save(this.buildPayload(positionMs, watchedMs));
      if (result.data?.status === "ignored" && result.data.reason !== "superseded_session") {
        this.sequence = Math.max(this.sequence, result.data.lastSequence);
        positionMs = this.pending ?? positionMs;
        watchedMs += this.pendingWatchedMs;
        this.pending = null;
        this.pendingWatchedMs = 0;
        result = await this.save(this.buildPayload(positionMs, watchedMs));
      }
      if (result.error || result.data?.status === "ignored") this.onError();
      if (result.data) this.sequence = Math.max(this.sequence, result.data.lastSequence);
    }
  }
}

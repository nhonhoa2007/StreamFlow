export class WatchTimeAccumulator {
  private startedAt: number | null = null;
  private pendingMs = 0;

  constructor(private readonly maxSegmentMs = 60_000) {}

  start(now: number): void {
    if (this.startedAt !== null) return;
    this.startedAt = now;
  }

  stop(now: number): void {
    if (this.startedAt === null) return;
    this.pendingMs += this.clampSegment(now - this.startedAt);
    this.startedAt = null;
  }

  take(now: number): number {
    if (this.startedAt !== null) {
      this.pendingMs += this.clampSegment(now - this.startedAt);
      this.startedAt = now;
    }
    const elapsed = Math.floor(this.pendingMs);
    this.pendingMs = 0;
    return Math.max(0, elapsed);
  }

  reset(): void {
    this.startedAt = null;
    this.pendingMs = 0;
  }

  private clampSegment(delta: number): number {
    if (!Number.isFinite(delta) || delta <= 0) return 0;
    return Math.min(delta, this.maxSegmentMs);
  }
}

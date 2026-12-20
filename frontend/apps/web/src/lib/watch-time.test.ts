import { describe, expect, it } from "vitest";
import { WatchTimeAccumulator } from "./watch-time";

describe("WatchTimeAccumulator", () => {
  it("excludes paused, stopped, and seeking gaps", () => {
    const acc = new WatchTimeAccumulator();
    acc.start(1000);
    acc.stop(6000); // 5000ms playing
    // paused from 6000 to 20000
    acc.start(20000);
    acc.stop(23500); // 3500ms playing
    // seek from 23500 to 40000
    expect(acc.take(40000)).toBe(8500);
    expect(acc.take(45000)).toBe(0);
  });

  it("splits running segments cleanly on take without double counting", () => {
    const acc = new WatchTimeAccumulator();
    acc.start(1000);
    expect(acc.take(11000)).toBe(10000);
    expect(acc.take(16000)).toBe(5000);
    acc.stop(19000);
    expect(acc.take(25000)).toBe(3000);
  });

  it("caps each segment to maxSegmentMs", () => {
    const acc = new WatchTimeAccumulator(60_000);
    acc.start(0);
    expect(acc.take(180_000)).toBe(60_000);
    acc.start(200_000); // already running, ignored
    acc.stop(350_000); // 170_000 delta capped to 60_000
    expect(acc.take(400_000)).toBe(60_000);
  });

  it("clears running state and pending time on reset", () => {
    const acc = new WatchTimeAccumulator();
    acc.start(0);
    acc.stop(5000);
    acc.start(10000);
    acc.reset();
    expect(acc.take(20000)).toBe(0);
  });
});

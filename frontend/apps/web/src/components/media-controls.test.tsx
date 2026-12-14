import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  MediaControls,
  formatPlaybackTime,
  seekMedia,
  setMediaVolume,
  toggleMediaCaptions,
} from "./media-controls";

describe("media controls", () => {
  it("clamps seek requests to the real duration and ignores unknown duration", () => {
    const media = { currentTime: 10, duration: 120 };
    seekMedia(media, 300);
    expect(media.currentTime).toBe(120);
    seekMedia(media, -20);
    expect(media.currentTime).toBe(0);
    media.duration = Number.NaN;
    seekMedia(media, 20);
    expect(media.currentTime).toBe(0);
  });
  it("clamps volume and unmutes a positive volume", () => {
    const media = { volume: 0.5, muted: true };
    setMediaVolume(media, 2);
    expect(media.volume).toBe(1);
    expect(media.muted).toBe(false);
    setMediaVolume(media, -1);
    expect(media.volume).toBe(0);
  });
  it("switches actual text tracks rather than a decorative captions flag", () => {
    const tracks = [{ mode: "disabled" }, { mode: "disabled" }];
    toggleMediaCaptions(tracks);
    expect(tracks[0].mode).toBe("showing");
    expect(tracks[1].mode).toBe("disabled");
    toggleMediaCaptions(tracks);
    expect(tracks[0].mode).toBe("disabled");
  });
  it("does not replace a chapter track with a caption toggle", () => {
    const tracks = [
      { mode: "hidden", kind: "chapters" },
      { mode: "disabled", kind: "subtitles" },
    ];
    toggleMediaCaptions(tracks);
    expect(tracks).toEqual([
      { mode: "hidden", kind: "chapters" },
      { mode: "showing", kind: "subtitles" },
    ]);
  });
  it.each([
    [0, "00:00"],
    [75, "01:15"],
    [4472, "1:14:32"],
    [Number.NaN, "00:00"],
  ])("formats actual playback time %s", (seconds, expected) => {
    expect(formatPlaybackTime(seconds)).toBe(expected);
  });
  it("keeps the unenhanced control bar hidden so native controls remain usable", () => {
    const markup = renderToStaticMarkup(
      createElement(MediaControls, { mediaRef: { current: null }, mediaKey: "fallback" }),
    );
    expect(markup).toMatch(/class="media-controls[^"]*" hidden=""/);
  });
  it("offers captions supplied as real stream text tracks without a separate subtitle URL", () => {
    const media = {
      duration: 120,
      currentTime: 0,
      paused: true,
      volume: 1,
      muted: false,
      textTracks: [{ mode: "disabled", kind: "subtitles" }],
    } as unknown as HTMLVideoElement;
    const markup = renderToStaticMarkup(
      createElement(MediaControls, { mediaRef: { current: media }, mediaKey: "stream" }),
    );
    expect(markup).toContain('aria-label="Phụ đề"');
  });
  it("exposes seek, volume and fullscreen with no invented timing or sources", () => {
    const markup = renderToStaticMarkup(
      createElement(MediaControls, {
        mediaRef: { current: null },
        mediaKey: "one",
        hasNext: false,
        onNext: vi.fn(),
        captionsAvailable: false,
      }),
    );
    expect(markup).toContain('aria-label="Vị trí phát"');
    expect(markup).toContain('aria-label="Âm lượng"');
    expect(markup).toContain('aria-label="Toàn màn hình"');
    expect(markup).not.toContain("Vietsub");
    expect(markup).not.toContain('aria-label="Phụ đề"');
  });
});

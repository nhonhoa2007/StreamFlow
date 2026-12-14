import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initialPlaybackState } from "../lib/playback-reducer";
import { MiniPlayer } from "./mini-player";
const playback = vi.hoisted(() => ({
  state: {} as typeof initialPlaybackState,
  dispatch: vi.fn(),
  close: vi.fn(),
  togglePlayback: vi.fn(),
  playNext: vi.fn(),
  mediaRef: { current: null },
}));
vi.mock("../lib/playback-context", () => ({ usePlayback: () => playback }));
beforeEach(() => {
  playback.state = {
    ...initialPlaybackState,
    currentItem: {
      id: "audio-one",
      title: "Một nhịp mới",
      slug: "mot-nhip",
      type: "AUDIO",
      durationMs: 60000,
      classificationLabels: [],
    },
    status: "playing",
  };
});
describe("persistent mini player", () => {
  it("offers pause and expand actions for the current real track", () => {
    const markup = renderToStaticMarkup(createElement(MiniPlayer));
    expect(markup).toContain("Một nhịp mới");
    expect(markup).toContain('aria-label="Tạm dừng"');
    expect(markup).toContain('aria-label="Mở trình phát"');
    expect(markup).toContain('aria-label="Dừng phát"');
  });
  it("does not compete with the expanded player", () => {
    playback.state.expanded = true;
    expect(renderToStaticMarkup(createElement(MiniPlayer))).toBe("");
  });
});

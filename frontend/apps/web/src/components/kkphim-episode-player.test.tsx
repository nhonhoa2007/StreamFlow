import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { KkphimEpisodePlayer } from "./kkphim-episode-player";

const props = {
  episode: {
    name: "1",
    slug: "tap-1",
    filename: "Episode 1",
    streamUrl: "https://media.example/episode.m3u8",
    embedUrl: "https://player.example/episode",
  },
  title: "Một câu chuyện",
  serverName: "Nguồn chính",
  accessToken: null,
  playbackSessionId: null,
  resumePositionMs: 0,
  onFlushReady: vi.fn(),
  onClose: vi.fn(),
};

describe("provider player control ownership", () => {
  it("enhances an owned video with seek and volume without mounting another media element", () => {
    const markup = renderToStaticMarkup(createElement(KkphimEpisodePlayer, props));
    expect(markup.match(/<video\b/g)).toHaveLength(1);
    expect(markup).toContain('controls=""');
    expect(markup).toContain('aria-label="Vị trí phát"');
    expect(markup).toContain('aria-label="Âm lượng"');
    expect(markup).not.toContain("<iframe");
  });

  it("keeps embed-only playback controls inside its sandboxed provider frame", () => {
    const markup = renderToStaticMarkup(
      createElement(KkphimEpisodePlayer, {
        ...props,
        episode: { ...props.episode, streamUrl: null },
      }),
    );
    expect(markup).toContain('sandbox="allow-scripts allow-same-origin allow-presentation"');
    expect(markup).toContain('referrerPolicy="no-referrer"');
    expect(markup).not.toContain("<video");
    expect(markup).not.toContain('aria-label="Vị trí phát"');
  });
});

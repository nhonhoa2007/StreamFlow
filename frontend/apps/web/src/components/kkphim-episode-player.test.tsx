import { Children, type ReactNode, createElement, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { updateKkphimPlaybackProgress } from "../lib/kkphim-library-api";
import { KkphimEpisodePlayer } from "./kkphim-episode-player";

const harness = vi.hoisted(() => ({
  active: null as {
    video: { currentTime: number; duration: number; seeking: boolean; paused: boolean };
    effects: (() => unknown)[];
  } | null,
}));

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    useState: (initial: unknown) =>
      harness.active ? [initial, vi.fn()] : actual.useState(initial),
    useRef: (initial: unknown) =>
      harness.active
        ? { current: initial === null ? harness.active.video : initial }
        : actual.useRef(initial),
    useMemo: (factory: () => unknown, deps: unknown[]) =>
      harness.active ? factory() : actual.useMemo(factory, deps),
    useEffect: (effect: () => unknown, deps: unknown[]) => {
      if (harness.active) harness.active.effects.push(effect);
      else actual.useEffect(effect as () => void, deps);
    },
  };
});

vi.mock("../lib/kkphim-library-api", () => ({
  updateKkphimPlaybackProgress: vi.fn().mockResolvedValue({}),
}));
vi.mock("../lib/kkphim-stream", () => ({ attachKkphimStream: vi.fn() }));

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

type VideoHandlers = {
  onTimeUpdate: () => void;
  onPause: () => void;
  onLoadedMetadata: () => void;
  onSeeked: () => void;
};

function findVideo(node: ReactNode): VideoHandlers | undefined {
  if (!isValidElement<{ children?: ReactNode }>(node)) return;
  if (node.type === "video") return node.props as unknown as VideoHandlers;
  for (const child of Children.toArray(node.props.children)) {
    const video = findVideo(child);
    if (video) return video;
  }
}

function mountResumingPlayer() {
  const video = {
    currentTime: 0,
    duration: 120,
    seeking: false,
    paused: true,
    play: vi.fn().mockResolvedValue(undefined),
  };
  const effects: (() => unknown)[] = [];
  const registerFlush = vi.fn<(flush: () => Promise<void>) => void>();
  harness.active = { video, effects };
  const playerProps = {
    ...props,
    accessToken: "token",
    playbackSessionId: "session",
    resumePositionMs: 60_000,
    onFlushReady: registerFlush,
  };
  let tree: ReactNode;
  try {
    tree = KkphimEpisodePlayer(playerProps);
  } finally {
    harness.active = null;
  }
  for (const effect of effects) effect();
  const events = findVideo(tree);
  const flush = registerFlush.mock.calls[0]?.[0];
  if (!events || !flush) throw new Error("Expected the video and its registered flush");
  return { video, events, flush };
}

describe("provider player resume progress", () => {
  it("keeps saved progress when stopped before the stream delivers metadata", async () => {
    vi.mocked(updateKkphimPlaybackProgress).mockClear();
    const { events, flush } = mountResumingPlayer();

    events.onTimeUpdate();
    events.onPause();
    await flush();

    expect(updateKkphimPlaybackProgress).not.toHaveBeenCalled();
  });

  it("waits for the initial seek and saves a deliberate seek back to zero", async () => {
    vi.mocked(updateKkphimPlaybackProgress).mockClear();
    const { video, events, flush } = mountResumingPlayer();

    video.seeking = true;
    events.onLoadedMetadata();
    expect(video.currentTime).toBe(60);
    await flush();
    expect(updateKkphimPlaybackProgress).not.toHaveBeenCalled();

    video.seeking = false;
    events.onSeeked();
    video.currentTime = 0;
    await flush();
    expect(updateKkphimPlaybackProgress).toHaveBeenCalledWith("token", "session", {
      positionMs: 0,
      sequence: 1,
    });
  });
});

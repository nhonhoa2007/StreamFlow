import type { KkphimLibraryItem, KkphimMovieDetail } from "@streamflow/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const authState = vi.hoisted(() => ({
  user: null as { id: string; email: string; role: "USER" | "ADMIN" } | null,
  accessToken: null as string | null,
  isLoading: false,
  openAuthModal: vi.fn(),
}));

const kkphimApiMocks = vi.hoisted(() => ({
  fetchKkphimLibrary: vi.fn(),
  removeKkphimMovie: vi.fn(),
  saveKkphimMovie: vi.fn(),
  startKkphimPlayback: vi.fn(),
}));

const hookRuntime = vi.hoisted(() => {
  let states: unknown[] = [];
  let refs: { current: unknown }[] = [];
  let effects: { fn: () => undefined | (() => void); deps?: unknown[]; cleanup?: () => void }[] =
    [];
  let stateIndex = 0;
  let refIndex = 0;
  let effectIndex = 0;
  let active = false;
  function depsChanged(prev?: unknown[], next?: unknown[]) {
    if (!prev || !next || prev.length !== next.length) return true;
    return next.some((value, index) => !Object.is(value, prev[index]));
  }
  return {
    reset() {
      states = [];
      refs = [];
      effects = [];
      stateIndex = 0;
      refIndex = 0;
      effectIndex = 0;
    },
    begin() {
      active = true;
      stateIndex = 0;
      refIndex = 0;
      effectIndex = 0;
    },
    end() {
      active = false;
    },
    isActive: () => active,
    runEffects(prevDeps: Array<unknown[] | undefined>) {
      effects.forEach((entry, index) => {
        if (depsChanged(prevDeps[index], entry.deps)) {
          entry.cleanup?.();
          const cleanup = entry.fn();
          entry.cleanup = typeof cleanup === "function" ? cleanup : undefined;
          prevDeps[index] = entry.deps;
        }
      });
    },
    useState<T>(initial: T | (() => T)) {
      const idx = stateIndex++;
      if (!(idx in states)) {
        states[idx] = typeof initial === "function" ? (initial as () => T)() : initial;
      }
      const setState = (next: T | ((prev: T) => T)) => {
        states[idx] =
          typeof next === "function" ? (next as (prev: T) => T)(states[idx] as T) : next;
      };
      return [states[idx] as T, setState] as const;
    },
    useRef<T>(initial: T) {
      const idx = refIndex++;
      if (!(idx in refs)) refs[idx] = { current: initial };
      return refs[idx] as { current: T };
    },
    useEffect(fn: () => undefined | (() => void), deps?: unknown[]) {
      const idx = effectIndex++;
      effects[idx] = { ...effects[idx], fn, deps };
    },
    useCallback<T extends (...args: never[]) => unknown>(fn: T) {
      return fn;
    },
  };
});

vi.mock("react", async () => {
  const actual = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    useState: (initial: unknown) =>
      hookRuntime.isActive() ? hookRuntime.useState(initial) : actual.useState(initial),
    useRef: (initial: unknown) =>
      hookRuntime.isActive() ? hookRuntime.useRef(initial) : actual.useRef(initial),
    useEffect: (fn: () => undefined | (() => void), deps?: unknown[]) =>
      hookRuntime.isActive() ? hookRuntime.useEffect(fn, deps) : actual.useEffect(fn, deps),
    useCallback: <T extends (...args: never[]) => unknown>(fn: T, deps: unknown[]) =>
      hookRuntime.isActive() ? hookRuntime.useCallback(fn) : actual.useCallback(fn, deps),
  };
});

vi.mock("../lib/auth-context", () => ({
  useAuth: () => authState,
}));
vi.mock("../lib/playback-context", () => ({
  usePlayback: () => ({ mediaRef: { current: null }, close: vi.fn() }),
}));
vi.mock("../lib/kkphim-library-api", () => kkphimApiMocks);

import { KkphimDetails } from "./kkphim-details";

const movie: KkphimMovieDetail = {
  id: "provider-1",
  slug: "mot-cau-chuyen",
  title: "Một câu chuyện",
  originalTitle: "A story",
  posterUrl: "https://images.example.test/poster.jpg",
  thumbnailUrl: "https://images.example.test/backdrop.jpg",
  year: 2026,
  quality: "HD",
  language: "Vietsub",
  currentEpisode: "Full",
  duration: "120 phút",
  status: "completed",
  description: "Nội dung được trả về từ API.",
  categories: ["Phiêu lưu"],
  countries: [],
  directors: ["Đạo diễn"],
  actors: [],
  servers: [
    {
      name: "Nguồn thật",
      episodes: [
        {
          name: "Full",
          slug: "full",
          streamUrl: "https://video.example.test/full.m3u8",
          embedUrl: null,
        },
        {
          name: "2",
          slug: "tap-2",
          streamUrl: "https://video.example.test/tap-2.m3u8",
          embedUrl: null,
        },
        {
          name: "3",
          slug: "tap-3",
          streamUrl: "https://video.example.test/tap-3.m3u8",
          embedUrl: null,
        },
      ],
    },
  ],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

type AnyNode = {
  props?: Record<string, unknown> & { children?: unknown };
};

function findNodes(node: unknown, predicate: (n: AnyNode) => boolean, out: AnyNode[] = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const child of node) findNodes(child, predicate, out);
    return out;
  }
  const el = node as AnyNode;
  if (predicate(el)) out.push(el);
  if (el.props?.children) findNodes(el.props.children, predicate, out);
  return out;
}

const savedItem: KkphimLibraryItem = {
  provider: "kkphim",
  movieId: movie.id,
  slug: movie.slug,
  title: movie.title,
  posterUrl: movie.posterUrl,
  savedAt: "2026-12-01T00:00:00Z",
  progress: null,
};

beforeEach(() => {
  authState.user = null;
  authState.accessToken = null;
  authState.isLoading = false;
  vi.clearAllMocks();
  hookRuntime.reset();
});

describe("provider detail presentation", () => {
  it("uses the backdrop, real synopsis and an accessible source/episode panel", () => {
    const markup = renderToStaticMarkup(createElement(KkphimDetails, { movie }));
    expect(markup).toContain('src="https://images.example.test/backdrop.jpg"');
    expect(markup).toContain("Về bộ phim");
    expect(markup).toContain(movie.description);
    expect(markup).toContain("Chọn nguồn phát");
    expect(markup).toContain('aria-label="Xem tập Full"');
    expect(markup).not.toContain("/media/provider-1");
  });
  it("does not offer playback for an unavailable source", () => {
    const markup = renderToStaticMarkup(
      createElement(KkphimDetails, { movie: { ...movie, servers: [] } }),
    );
    expect(markup).toContain("Phim chưa có tập phát được");
    expect(markup).not.toContain('aria-label="Xem tập');
  });
});

describe("KKPhim latest-intent fencing", () => {
  const flush = () => new Promise<void>((r) => setTimeout(r, 0));

  function mountSaved() {
    authState.user = { id: "user-1", email: "u@example.com", role: "USER" };
    authState.accessToken = "token-1";
    kkphimApiMocks.fetchKkphimLibrary.mockResolvedValueOnce({ data: { items: [savedItem] } });
    const prevDeps: Array<unknown[] | undefined> = [];
    const render = () => {
      hookRuntime.begin();
      const tree = KkphimDetails({ movie });
      hookRuntime.end();
      hookRuntime.runEffects(prevDeps);
      return tree;
    };
    return { render };
  }

  it("keeps episode 3 active when episode 2 start resolves late", async () => {
    const ep2Start = deferred<{
      data?: { sessionId: string; positionMs: number; lastSequence: number };
    }>();
    const ep3Start = deferred<{
      data?: { sessionId: string; positionMs: number; lastSequence: number };
    }>();
    kkphimApiMocks.startKkphimPlayback
      .mockReturnValueOnce(ep2Start.promise)
      .mockReturnValueOnce(ep3Start.promise);

    const view = mountSaved();
    view.render();
    await flush();
    const tree = view.render();

    const ep2Button = findNodes(tree, (n) => n.props?.["aria-label"] === "Xem tập 2")[0];
    const ep3Button = findNodes(tree, (n) => n.props?.["aria-label"] === "Xem tập 3")[0];
    (ep2Button.props?.onClick as () => void)();
    await flush();
    (ep3Button.props?.onClick as () => void)();
    await flush();

    // Episode 3 resolves first
    ep3Start.resolve({ data: { sessionId: "session-ep3", positionMs: 30000, lastSequence: 0 } });
    await flush();
    let updated = view.render();
    let players = findNodes(
      updated,
      (n) => typeof n.props?.playbackSessionId === "string" || n.props?.playbackSessionId === null,
    );
    expect(players[0]?.props?.playbackSessionId).toBe("session-ep3");
    expect((players[0]?.props?.episode as { slug?: string })?.slug).toBe("tap-3");

    // Delayed Episode 2 resolves after Episode 3 -> ignored
    ep2Start.resolve({ data: { sessionId: "session-ep2", positionMs: 20000, lastSequence: 0 } });
    await flush();
    updated = view.render();
    players = findNodes(
      updated,
      (n) => typeof n.props?.playbackSessionId === "string" || n.props?.playbackSessionId === null,
    );
    expect(players[0]?.props?.playbackSessionId).toBe("session-ep3");
    expect((players[0]?.props?.episode as { slug?: string })?.slug).toBe("tap-3");
  });

  it("stays closed when Stop is clicked while episode start is in flight", async () => {
    const ep1Start = deferred<{
      data?: { sessionId: string; positionMs: number; lastSequence: number };
    }>();
    const ep2Start = deferred<{
      data?: { sessionId: string; positionMs: number; lastSequence: number };
    }>();
    kkphimApiMocks.startKkphimPlayback
      .mockReturnValueOnce(ep1Start.promise)
      .mockReturnValueOnce(ep2Start.promise);

    const view = mountSaved();
    view.render();
    await flush();
    let tree = view.render();

    // Open episode 1 so we have an active player with onClose
    const ep1Button = findNodes(tree, (n) => n.props?.["aria-label"] === "Xem tập Full")[0];
    (ep1Button.props?.onClick as () => void)();
    await flush();
    ep1Start.resolve({ data: { sessionId: "session-ep1", positionMs: 0, lastSequence: 0 } });
    await flush();
    tree = view.render();

    const activePlayer = findNodes(
      tree,
      (n) => typeof n.props?.onClose === "function" && n.props?.playbackSessionId === "session-ep1",
    )[0];
    expect(activePlayer).toBeDefined();

    // Start episode 2 (stays in flight), then click Close/Stop
    const ep2Button = findNodes(tree, (n) => n.props?.["aria-label"] === "Xem tập 2")[0];
    (ep2Button.props?.onClick as () => void)();
    await flush();
    (activePlayer.props?.onClose as () => void)();

    // Delayed episode 2 resolves after Stop -> player must remain closed
    ep2Start.resolve({ data: { sessionId: "session-ep2", positionMs: 12000, lastSequence: 0 } });
    await flush();
    const afterStop = view.render();
    const players = findNodes(afterStop, (n) => typeof n.props?.onClose === "function");
    expect(players).toHaveLength(0);
  });
});

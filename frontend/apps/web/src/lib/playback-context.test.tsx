import type { MediaItem } from "@streamflow/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type PlaybackState, initialPlaybackState, playbackReducer } from "./playback-reducer";

const authState = vi.hoisted(() => ({
  user: null as { id: string; email: string; role: "USER" | "ADMIN" } | null,
  accessToken: null as string | null,
}));

const apiMocks = vi.hoisted(() => ({
  startPlayback: vi.fn(),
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
    useReducer<S, A>(reducer: (state: S, action: A) => S, initial: S) {
      const idx = stateIndex++;
      if (!(idx in states)) states[idx] = initial;
      const dispatch = (action: A) => {
        states[idx] = reducer(states[idx] as S, action);
      };
      return [states[idx] as S, dispatch] as const;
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
    useReducer: (reducer: (s: PlaybackState, a: never) => PlaybackState, initial: PlaybackState) =>
      hookRuntime.isActive()
        ? hookRuntime.useReducer(reducer, initial)
        : actual.useReducer(reducer, initial),
    useRef: (initial: unknown) =>
      hookRuntime.isActive() ? hookRuntime.useRef(initial) : actual.useRef(initial),
    useEffect: (fn: () => undefined | (() => void), deps?: unknown[]) =>
      hookRuntime.isActive() ? hookRuntime.useEffect(fn, deps) : actual.useEffect(fn, deps),
    useCallback: <T extends (...args: never[]) => unknown>(fn: T, deps: unknown[]) =>
      hookRuntime.isActive() ? hookRuntime.useCallback(fn) : actual.useCallback(fn, deps),
  };
});

vi.mock("./auth-context", () => ({ useAuth: () => authState }));
vi.mock("./media-api", () => apiMocks);

import { PlaybackProvider } from "./playback-context";

const video: MediaItem = {
  id: "media-1",
  title: "Ocean",
  slug: "ocean",
  type: "VIDEO",
  durationMs: 60000,
  classificationLabels: [],
};
const queued: MediaItem = { ...video, id: "media-2", title: "Wind", slug: "wind" };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function mountProvider() {
  const prevDeps: Array<unknown[] | undefined> = [];
  let ctx!: {
    state: PlaybackState;
    dispatch: (action: unknown) => void;
    mediaRef: { current: { pause: () => void } | null };
    flushRef: { current: (() => void) | null };
    play: (item: MediaItem, positionMs?: number) => Promise<void>;
    enqueue: (item: MediaItem) => void;
    notice: string;
  };
  function render() {
    hookRuntime.begin();
    const element = PlaybackProvider({ children: null }) as {
      props: { value: typeof ctx };
    };
    hookRuntime.end();
    ctx = element.props.value;
    hookRuntime.runEffects(prevDeps);
    return ctx;
  }
  return { render };
}

beforeEach(() => {
  authState.user = null;
  authState.accessToken = null;
  vi.clearAllMocks();
  hookRuntime.reset();
});

describe("PlaybackProvider owner isolation", () => {
  it("resets guest playback on login without flushing the previous state", async () => {
    const provider = mountProvider();
    const pause = vi.fn();
    let flushCount = 0;
    let ctx = provider.render();
    ctx.mediaRef.current = { pause };
    ctx.flushRef.current = () => {
      flushCount += 1;
    };
    await ctx.play(video);
    flushCount = 0;
    ctx = provider.render();
    ctx.enqueue(queued);
    ctx = provider.render();
    expect(ctx.state.currentItem?.id).toBe(video.id);

    authState.user = { id: "user-a", email: "a@example.com", role: "USER" };
    authState.accessToken = "token-a";
    provider.render();
    ctx = provider.render();
    expect(pause).toHaveBeenCalledTimes(1);
    expect(flushCount).toBe(0);
    expect(ctx.state.currentItem).toBeNull();
    expect(ctx.state.queue).toEqual([]);
  });

  it("stops playback, clears queue, and ignores delayed startPlayback when switching A to B", async () => {
    const pendingStartA = deferred<{
      data?: { sessionId: string; mediaId: string; positionMs: number };
      error?: string;
    }>();
    apiMocks.startPlayback.mockReturnValueOnce(pendingStartA.promise);

    authState.user = { id: "user-a", email: "a@example.com", role: "USER" };
    authState.accessToken = "token-a";
    const provider = mountProvider();
    const pause = vi.fn();
    let flushCount = 0;
    let ctx = provider.render();
    ctx.mediaRef.current = { pause };
    ctx.flushRef.current = () => {
      flushCount += 1;
    };

    const startPromise = ctx.play(video);
    flushCount = 0;
    ctx = provider.render();
    ctx.enqueue(queued);
    ctx = provider.render();
    expect(ctx.state.sessionPending).toBe(true);

    // Switch account A -> B while startPlayback for A is still in flight
    authState.user = { id: "user-b", email: "b@example.com", role: "USER" };
    authState.accessToken = "token-b";
    provider.render();
    ctx = provider.render();
    expect(pause).toHaveBeenCalledTimes(1);
    expect(flushCount).toBe(0);
    expect(ctx.state.currentItem).toBeNull();
    expect(ctx.state.queue).toEqual([]);

    // Delayed response for User A resolves after switch
    pendingStartA.resolve({
      data: { sessionId: "session-a", mediaId: video.id, positionMs: 25000 },
    });
    await startPromise;
    ctx = provider.render();
    expect(ctx.state.currentItem).toBeNull();
    expect(ctx.state.sessionId).toBeNull();
    expect(ctx.state).toEqual({
      ...initialPlaybackState,
      revision: ctx.state.revision,
      requestId: ctx.state.requestId,
    });
    expect(playbackReducer(initialPlaybackState, { type: "RESET_OWNER" }).currentItem).toBeNull();
  });

  it("keeps minimized player active across same-owner token refresh and resets on owner change", async () => {
    apiMocks.startPlayback.mockResolvedValueOnce({
      data: { sessionId: "session-a", mediaId: video.id, positionMs: 5000 },
    });
    authState.user = { id: "user-a", email: "a@example.com", role: "USER" };
    authState.accessToken = "token-a-1";
    const provider = mountProvider();
    let ctx = provider.render();
    await ctx.play(video);
    ctx = provider.render();
    ctx.dispatch({ type: "EXPAND", expanded: false });
    ctx = provider.render();
    expect(ctx.state.expanded).toBe(false);
    expect(ctx.state.sessionId).toBe("session-a");

    // Token refreshes for the same user
    authState.accessToken = "token-a-2";
    ctx = provider.render();
    expect(ctx.state.currentItem?.id).toBe(video.id);
    expect(ctx.state.sessionId).toBe("session-a");
    expect(ctx.state.expanded).toBe(false);

    // Owner changes -> minimized player resets
    authState.user = { id: "user-b", email: "b@example.com", role: "USER" };
    authState.accessToken = "token-b";
    provider.render();
    ctx = provider.render();
    expect(ctx.state.currentItem).toBeNull();
    expect(ctx.state.sessionId).toBeNull();
  });
});

describe("PlaybackProvider start deadline", () => {
  it("allows playback after three seconds and discards a late start response", async () => {
    vi.useFakeTimers();
    try {
      authState.user = { id: "user-a", email: "a@example.com", role: "USER" };
      authState.accessToken = "token-a";
      const pending = deferred<{
        data: { sessionId: string; mediaId: string; positionMs: number };
      }>();
      apiMocks.startPlayback.mockReturnValueOnce(pending.promise);
      const provider = mountProvider();

      const playing = provider.render().play(video, 8_000);
      expect(provider.render().state.sessionPending).toBe(true);
      const signal = apiMocks.startPlayback.mock.calls[0]?.[3] as AbortSignal;
      expect(signal.aborted).toBe(false);

      await vi.advanceTimersByTimeAsync(2_999);
      expect(provider.render().state.sessionPending).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      await playing;

      let ctx = provider.render();
      expect(signal.aborted).toBe(true);
      expect(ctx.state).toMatchObject({
        sessionPending: false,
        sessionId: null,
        positionMs: 8_000,
      });
      expect(ctx.notice).toContain("Chưa đồng bộ được tiến độ");
      ctx.dispatch({ type: "PROGRESS", positionMs: 12_000 });
      pending.resolve({ data: { sessionId: "late", mediaId: video.id, positionMs: 1_000 } });
      await pending.promise;
      ctx = provider.render();
      expect(ctx.state).toMatchObject({
        sessionPending: false,
        sessionId: null,
        positionMs: 12_000,
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

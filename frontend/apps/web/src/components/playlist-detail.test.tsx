import type { PlaylistDetail as PlaylistDetailType } from "@streamflow/contracts";
import { createElement, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const authState = vi.hoisted(() => ({
  user: null as { id: string; email: string; role: "USER" | "ADMIN" } | null,
  accessToken: null as string | null,
  isLoading: false,
  openAuthModal: vi.fn(),
}));

const apiMocks = vi.hoisted(() => ({
  fetchPlaylistDetail: vi.fn(),
  removePlaylistItem: vi.fn(),
  reorderPlaylistItems: vi.fn(),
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
    getStates: () => states,
    flushEffects() {
      for (const entry of effects) {
        if (!entry.cleanup) {
          const cleanup = entry.fn();
          entry.cleanup = typeof cleanup === "function" ? cleanup : undefined;
        }
      }
    },
    unmount() {
      for (const entry of effects) {
        entry.cleanup?.();
        entry.cleanup = undefined;
      }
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
    useCallback<T>(fn: T) {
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

vi.mock("../lib/media-api", () => apiMocks);

import { PlaylistDetail } from "./playlist-detail";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

beforeEach(() => {
  authState.user = null;
  authState.accessToken = null;
  authState.isLoading = false;
  vi.clearAllMocks();
  hookRuntime.reset();
});

describe("playlist detail access and account isolation", () => {
  it("requires authentication before rendering playlist contents", () => {
    const html = renderToStaticMarkup(createElement(PlaylistDetail, { id: "playlist-1" }));
    expect(html).toContain("Đăng nhập để xem playlist này.");
  });

  it("keys owned detail state by user id and playlist id and ignores late responses after switch", async () => {
    const pendingA = deferred<{ data?: PlaylistDetailType; error?: string }>();
    const pendingB = deferred<{ data?: PlaylistDetailType; error?: string }>();
    apiMocks.fetchPlaylistDetail
      .mockReturnValueOnce(pendingA.promise)
      .mockReturnValueOnce(pendingB.promise);

    authState.user = { id: "user-a", email: "a@example.com", role: "USER" };
    authState.accessToken = "token-a";
    const elementA = PlaylistDetail({ id: "playlist-1" });
    expect(isValidElement(elementA)).toBe(true);
    expect(elementA.key).toBe("user-a:playlist-1");

    // Mount User A's OwnedPlaylist
    const OwnedA = elementA.type as (props: { id: string; token: string }) => unknown;
    hookRuntime.begin();
    OwnedA(elementA.props as { id: string; token: string });
    hookRuntime.end();
    hookRuntime.flushEffects();
    expect(apiMocks.fetchPlaylistDetail).toHaveBeenCalledWith("token-a", "playlist-1");

    // Unmount User A when switching to User B
    hookRuntime.unmount();

    // User A's delayed response arrives after unmount and must be ignored
    pendingA.resolve({
      data: {
        id: "playlist-1",
        ownerId: "user-a",
        name: "Secret A Playlist",
        description: null,
        version: 1,
        items: [],
        createdAt: "2026-12-01T00:00:00Z",
        updatedAt: "2026-12-01T00:00:00Z",
      },
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(hookRuntime.getStates()[0]).toBeUndefined();

    // Mount User B's OwnedPlaylist with a fresh key and state
    hookRuntime.reset();
    authState.user = { id: "user-b", email: "b@example.com", role: "USER" };
    authState.accessToken = "token-b";
    const elementB = PlaylistDetail({ id: "playlist-1" });
    expect(isValidElement(elementB)).toBe(true);
    expect(elementB.key).toBe("user-b:playlist-1");

    const OwnedB = elementB.type as (props: { id: string; token: string }) => unknown;
    hookRuntime.begin();
    OwnedB(elementB.props as { id: string; token: string });
    hookRuntime.end();
    hookRuntime.flushEffects();

    pendingB.resolve({
      data: {
        id: "playlist-1",
        ownerId: "user-b",
        name: "User B Playlist",
        description: null,
        version: 1,
        items: [],
        createdAt: "2026-12-01T00:00:00Z",
        updatedAt: "2026-12-01T00:00:00Z",
      },
    });
    await Promise.resolve();
    await Promise.resolve();
    expect((hookRuntime.getStates()[0] as PlaylistDetailType | undefined)?.name).toBe(
      "User B Playlist",
    );
  });
});

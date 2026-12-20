import type { PlaylistSummary } from "@streamflow/contracts";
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
  fetchPlaylists: vi.fn(),
  createPlaylist: vi.fn(),
  updatePlaylist: vi.fn(),
  deletePlaylist: vi.fn(),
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
  };
});

vi.mock("../lib/auth-context", () => ({
  useAuth: () => authState,
}));

vi.mock("../lib/media-api", () => apiMocks);

import { PlaylistList } from "./playlist-list";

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

describe("playlist list account isolation", () => {
  it("prompts guests to sign in before rendering playlists", () => {
    const html = renderToStaticMarkup(createElement(PlaylistList));
    expect(html).toContain("Playlist dành riêng cho bạn");
  });

  it("keys list state by user id and ignores late responses and mutations from User A", async () => {
    const pendingListA = deferred<{ data?: PlaylistSummary[]; error?: string }>();
    const pendingCreateA = deferred<{ data?: PlaylistSummary; error?: string }>();
    const pendingListB = deferred<{ data?: PlaylistSummary[]; error?: string }>();
    apiMocks.fetchPlaylists
      .mockReturnValueOnce(pendingListA.promise)
      .mockReturnValueOnce(pendingListB.promise);
    apiMocks.createPlaylist.mockReturnValueOnce(pendingCreateA.promise);

    authState.user = { id: "user-a", email: "a@example.com", role: "USER" };
    authState.accessToken = "token-a";
    const elementA = PlaylistList({});
    expect(isValidElement(elementA)).toBe(true);
    expect(elementA.key).toBe("user-a");

    const OwnedA = elementA.type as (props: { token: string; compact: boolean }) => unknown;
    hookRuntime.begin();
    const treeA = OwnedA(elementA.props as { token: string; compact: boolean }) as {
      props: {
        children: Array<{
          props?: { children?: Array<{ props?: { onCreate?: (n: string) => Promise<boolean> } }> };
        }>;
      };
    };
    hookRuntime.end();
    hookRuntime.flushEffects();

    const headingChildren = treeA.props.children[0] as unknown as {
      props: { children: Array<{ props?: { onCreate?: (n: string) => Promise<boolean> } }> };
    };
    const dialog = headingChildren.props.children[1];
    const createPromise = dialog.props?.onCreate?.("A late create");

    // Unmount User A on account switch
    hookRuntime.unmount();

    // Delayed fetch and mutation for User A resolve after unmount
    pendingListA.resolve({
      data: [
        {
          id: "pl-a",
          ownerId: "user-a",
          version: 1,
          name: "Secret A List",
          description: null,
          itemCount: 1,
          createdAt: "2026-12-01T00:00:00Z",
          updatedAt: "2026-12-01T00:00:00Z",
        },
      ],
    });
    pendingCreateA.resolve({
      data: {
        id: "pl-a-2",
        ownerId: "user-a",
        version: 1,
        name: "Secret A Created",
        description: null,
        itemCount: 0,
        createdAt: "2026-12-01T00:00:00Z",
        updatedAt: "2026-12-01T00:00:00Z",
      },
    });
    const created = await createPromise;
    await Promise.resolve();
    expect(created).toBe(false);
    expect(hookRuntime.getStates()[0]).toEqual([]);

    // User B mounts with its own key and state
    hookRuntime.reset();
    authState.user = { id: "user-b", email: "b@example.com", role: "USER" };
    authState.accessToken = "token-b";
    const elementB = PlaylistList({});
    expect(isValidElement(elementB)).toBe(true);
    expect(elementB.key).toBe("user-b");

    const OwnedB = elementB.type as (props: { token: string; compact: boolean }) => unknown;
    hookRuntime.begin();
    OwnedB(elementB.props as { token: string; compact: boolean });
    hookRuntime.end();
    hookRuntime.flushEffects();

    pendingListB.resolve({
      data: [
        {
          id: "pl-b",
          ownerId: "user-b",
          version: 1,
          name: "User B List",
          description: null,
          itemCount: 2,
          createdAt: "2026-12-01T00:00:00Z",
          updatedAt: "2026-12-01T00:00:00Z",
        },
      ],
    });
    await Promise.resolve();
    await Promise.resolve();
    expect((hookRuntime.getStates()[0] as PlaylistSummary[]).map((p) => p.name)).toEqual([
      "User B List",
    ]);
  });
});

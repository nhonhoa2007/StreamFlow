import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LibrarySurface } from "./library-surface";

const auth = vi.hoisted(() => ({
  user: null as { id: string } | null,
  accessToken: null as string | null,
  isLoading: false,
  openAuthModal: vi.fn(),
}));
vi.mock("../lib/auth-context", () => ({ useAuth: () => auth }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("../lib/library-context", () => ({
  useLibrary: () => ({
    favorites: [
      { media: { id: "local-1", title: "Saved title", type: "VIDEO", classificationLabels: [] } },
    ],
    loading: false,
    error: "",
    toggle: vi.fn(),
    refresh: vi.fn(),
  }),
}));
vi.mock("../lib/playback-context", () => ({
  usePlayback: () => ({ play: vi.fn(), state: { currentItem: null } }),
}));
beforeEach(() => {
  auth.user = null;
  auth.accessToken = null;
});

describe("library filters", () => {
  it("keeps all private content out of the guest surface", () => {
    const markup = renderToStaticMarkup(createElement(LibrarySurface));
    expect(markup).toContain("Đăng nhập");
    expect(markup).not.toContain("Saved title");
    expect(markup).not.toContain("Không có playlist");
  });
  it("offers URL-backed saved and history filters", () => {
    auth.user = { id: "owner-1" };
    auth.accessToken = "test-token";
    const markup = renderToStaticMarkup(createElement(LibrarySurface));
    expect(markup).toContain('href="/library?tab=saved"');
    expect(markup).toContain('href="/library?tab=history"');
  });
  it("does not show saved titles in the history-only filter", () => {
    auth.user = { id: "owner-1" };
    auth.accessToken = "test-token";
    const markup = renderToStaticMarkup(createElement(LibrarySurface, { tab: "history" }));
    expect(markup).not.toContain("Saved title");
    expect(markup).toContain("Lịch sử");
  });
});

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MobileNav } from "./mobile-nav";

const route = vi.hoisted(() => ({ pathname: "/library" }));
vi.mock("next/navigation", () => ({ usePathname: () => route.pathname }));
vi.mock("../lib/auth-context", () => ({
  useAuth: () => ({ user: null, openAuthModal: vi.fn(), logout: vi.fn() }),
}));

describe("mobile navigation", () => {
  it("provides the three mobile destinations with the library selected", () => {
    const markup = renderToStaticMarkup(createElement(MobileNav));
    expect([...markup.matchAll(/href="([^"]+)"/g)].map((match) => match[1])).toEqual([
      "/",
      "/search",
      "/library",
    ]);
    const libraryLink = markup.match(/<a\b[^>]*href="\/library"[^>]*>/)?.[0];
    expect(libraryLink).toContain('aria-current="page"');
    expect(markup).toContain("Khám phá");
    expect(markup).toContain("Tìm kiếm");
    expect(markup).toContain("Thư viện");
  });

  it("does not incorrectly select Home on a provider detail route", () => {
    route.pathname = "/kkphim/mot-bo-phim";
    const markup = renderToStaticMarkup(createElement(MobileNav));
    expect(markup).not.toContain('aria-current="page"');
    route.pathname = "/library";
  });
});

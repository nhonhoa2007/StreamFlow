import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UserMenu } from "./user-menu";

const auth = vi.hoisted(() => ({
  user: null as { email: string; role: string } | null,
  isLoading: false,
  logout: vi.fn(),
  openAuthModal: vi.fn(),
}));
vi.mock("../lib/auth-context", () => ({ useAuth: () => auth }));
vi.mock("next/navigation", () => ({ usePathname: () => "/" }));

beforeEach(() => {
  auth.user = null;
});

describe("account navigation", () => {
  it("keeps provider and audio destinations reachable for a guest on mobile", () => {
    const markup = renderToStaticMarkup(createElement(UserMenu));
    expect(markup).toContain('href="/kkphim"');
    expect(markup).toContain('href="/audio"');
    expect(markup).toContain("Đăng nhập");
    expect(markup).not.toContain('href="/my-uploads"');
  });

  it("retains profile, uploads and sign out for an authenticated viewer", () => {
    auth.user = { email: "viewer@example.test", role: "USER" };
    const markup = renderToStaticMarkup(createElement(UserMenu));
    expect(markup).toContain('href="/profile"');
    expect(markup).toContain('href="/my-uploads"');
    expect(markup).toContain("Đăng xuất");
    expect(markup).not.toContain('href="/admin"');
  });

  it("keeps Studio available only for an administrator", () => {
    auth.user = { email: "admin@example.test", role: "ADMIN" };
    expect(renderToStaticMarkup(createElement(UserMenu))).toContain('href="/admin"');
  });
});

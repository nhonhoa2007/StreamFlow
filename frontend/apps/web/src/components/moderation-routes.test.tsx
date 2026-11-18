import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MyUploadsRoute, ReviewQueueRoute } from "./moderation-routes";

const auth = vi.hoisted(() => ({
  user: null as { id: string; role: "USER" | "ADMIN" } | null,
  accessToken: null as string | null,
  isLoading: false,
  openAuthModal: vi.fn(),
}));

vi.mock("../lib/auth-context", () => ({ useAuth: () => auth }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

beforeEach(() => {
  auth.user = null;
  auth.accessToken = null;
});

describe("moderation routes", () => {
  it("keeps the upload form behind sign in", () => {
    const markup = renderToStaticMarkup(createElement(MyUploadsRoute));
    expect(markup).toContain("Sign in to manage uploads");
    expect(markup).not.toContain('type="file"');
  });

  it("gives standard users the upload form and restricts the review queue", () => {
    auth.user = { id: "creator", role: "USER" };
    auth.accessToken = "creator-token";
    const uploads = renderToStaticMarkup(createElement(MyUploadsRoute));
    expect(uploads).toContain('type="file"');
    expect(uploads).toContain("Upload media");
    const reviews = renderToStaticMarkup(createElement(ReviewQueueRoute));
    expect(reviews).toContain("Administrator access required");
    expect(reviews).not.toContain("Failed publications");
  });

  it("offers status and media type filters to administrators", () => {
    auth.user = { id: "reviewer", role: "ADMIN" };
    auth.accessToken = "admin-token";
    const markup = renderToStaticMarkup(createElement(ReviewQueueRoute));
    expect(markup).toContain("Pending review");
    expect(markup).toContain("Failed publications");
    expect(markup).toContain("All media");
  });
});

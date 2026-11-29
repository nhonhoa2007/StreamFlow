import type { CreatorNotification } from "@streamflow/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CreatorNotificationsView } from "./creator-notifications";

const notifications: CreatorNotification[] = [
  {
    id: "11111111-1111-4111-8111-111111111111",
    mediaId: "22222222-2222-4222-8222-222222222222",
    mediaVersion: 2,
    kind: "REVIEW_REJECTED",
    mediaTitle: "My audio upload",
    message: "Please replace the cover art.",
    createdAt: "2026-11-26T00:00:00.000Z",
    readAt: null,
  },
  {
    id: "33333333-3333-4333-8333-333333333333",
    mediaId: null,
    mediaVersion: 1,
    kind: "PUBLISHED",
    mediaTitle: "Older upload",
    message: "Your upload is now published.",
    createdAt: "2026-11-25T00:00:00.000Z",
    readAt: "2026-11-25T01:00:00.000Z",
  },
];

describe("creator notifications view", () => {
  it("shows read state, owner-facing details and links to available uploads", () => {
    const markup = renderToStaticMarkup(
      createElement(CreatorNotificationsView, {
        items: notifications,
        loading: false,
        error: "",
        pendingIds: new Set<string>(),
        onMarkRead: vi.fn(),
      }),
    );

    expect(markup).toContain("1 unread");
    expect(markup).toContain("Upload needs changes: My audio upload");
    expect(markup).toContain("Please replace the cover art.");
    expect(markup).toContain('href="/my-uploads/22222222-2222-4222-8222-222222222222"');
    expect(markup).toContain("Unread");
    expect(markup).toContain("Read");
    expect(markup.match(/Mark as read/g)).toHaveLength(1);
    expect(markup).not.toContain('href="/my-uploads/null"');
  });

  it("renders loading and empty states", () => {
    const loading = renderToStaticMarkup(
      createElement(CreatorNotificationsView, {
        items: [],
        loading: true,
        error: "",
        pendingIds: new Set<string>(),
        onMarkRead: vi.fn(),
      }),
    );
    const empty = renderToStaticMarkup(
      createElement(CreatorNotificationsView, {
        items: [],
        loading: false,
        error: "",
        pendingIds: new Set<string>(),
        onMarkRead: vi.fn(),
      }),
    );

    expect(loading).toContain("Loading notifications");
    expect(empty).toContain("No notifications yet");
  });
});

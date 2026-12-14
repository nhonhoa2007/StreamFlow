"use client";

import type { CreatorNotification } from "@streamflow/contracts";
import { Bell, CircleAlert } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import {
  fetchCreatorNotifications,
  markCreatorNotificationRead,
} from "../lib/creator-notifications-api";
import { FeedbackState } from "./feedback-state";

function notificationLabel(notification: CreatorNotification) {
  switch (notification.kind) {
    case "REVIEW_APPROVED":
      return "Upload approved";
    case "REVIEW_REJECTED":
      return "Upload needs changes";
    case "PUBLISHED":
      return "Upload published";
  }
}

export function CreatorNotificationsView({
  items,
  loading,
  error,
  pendingIds,
  onMarkRead,
}: {
  items: CreatorNotification[];
  loading: boolean;
  error: string;
  pendingIds: Set<string>;
  onMarkRead: (id: string) => void;
}) {
  const unreadCount = items.filter((item) => item.readAt === null).length;
  return (
    <section aria-labelledby="creator-notifications-heading">
      <div className="mb-4 flex items-center gap-3">
        <Bell size={19} className="text-sf-focus" />
        <h2 id="creator-notifications-heading" className="text-xl font-semibold">
          Notifications
        </h2>
        <span className="ml-auto text-xs text-sf-text-muted" aria-label={`${unreadCount} unread`}>
          {unreadCount} unread
        </span>
      </div>
      {error && (
        <p role="alert" className="mb-4 flex items-center gap-2 text-sm text-sf-text-secondary">
          <CircleAlert size={16} /> {error}
        </p>
      )}
      {loading ? (
        <FeedbackState kind="loading" title="Loading notifications" />
      ) : items.length === 0 ? (
        <FeedbackState kind="empty" title="No notifications yet" />
      ) : (
        <ul className="divide-y divide-white/10 rounded-lg border border-white/10 bg-sf-surface">
          {items.map((item) => (
            <li key={item.id} className="flex flex-wrap items-start gap-4 p-4">
              <div className="min-w-0 basis-full wrap-anywhere sm:flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-medium">
                    {notificationLabel(item)}: {item.mediaTitle}
                  </p>
                  <span
                    className={`rounded px-2 py-0.5 text-xs ${item.readAt ? "text-sf-text-muted" : "bg-sf-focus/15 text-sf-focus"}`}
                  >
                    {item.readAt ? "Read" : "Unread"}
                  </span>
                </div>
                {item.message && (
                  <p className="mt-1 text-sm text-sf-text-secondary">{item.message}</p>
                )}
                <time className="mt-2 block text-xs text-sf-text-muted" dateTime={item.createdAt}>
                  {new Date(item.createdAt).toLocaleString()}
                </time>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                {item.mediaId && (
                  <Link
                    href={`/my-uploads/${item.mediaId}`}
                    className="inline-flex min-h-11 items-center text-sm text-sf-focus hover:underline"
                  >
                    View upload
                  </Link>
                )}
                {!item.readAt && (
                  <button
                    type="button"
                    className="button-secondary min-h-9 px-3 text-sm"
                    disabled={pendingIds.has(item.id)}
                    onClick={() => onMarkRead(item.id)}
                  >
                    {pendingIds.has(item.id) ? "Saving…" : "Mark as read"}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function CreatorNotifications({ token }: { token: string }) {
  const [items, setItems] = useState<CreatorNotification[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    const controller = new AbortController();
    void fetchCreatorNotifications(token, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result.data) setItems(result.data);
      else setError(result.error ?? "Your notifications could not be loaded.");
      setLoading(false);
    });
    return () => controller.abort();
  }, [token]);

  async function markRead(id: string) {
    setPendingIds((current) => new Set(current).add(id));
    const result = await markCreatorNotificationRead(token, id);
    setPendingIds((current) => {
      const next = new Set(current);
      next.delete(id);
      return next;
    });
    const updatedNotification = result.data;
    if (updatedNotification) {
      setItems((current) => current.map((item) => (item.id === id ? updatedNotification : item)));
      setError("");
    } else {
      setError(result.error ?? "This notification could not be marked as read.");
    }
  }

  return (
    <CreatorNotificationsView
      items={items}
      loading={loading}
      error={error}
      pendingIds={pendingIds}
      onMarkRead={(id) => void markRead(id)}
    />
  );
}

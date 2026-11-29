import {
  type CreatorNotification,
  CreatorNotificationListSchema,
  CreatorNotificationSchema,
} from "@streamflow/contracts";
import { authenticatedFetch } from "./auth-fetch";
import { getApiBaseUrl } from "./media-api";

interface Result<T> {
  data?: T;
  error?: string;
}

export async function fetchCreatorNotifications(
  token: string,
  signal?: AbortSignal,
  baseUrl?: string,
): Promise<Result<CreatorNotification[]>> {
  try {
    const response = await authenticatedFetch(
      `${getApiBaseUrl(baseUrl)}/v1/me/notifications`,
      token,
      {
        method: "GET",
        cache: "no-store",
        signal,
      },
    );
    if (!response.ok) return { error: "Your notifications could not be loaded." };
    const parsed = CreatorNotificationListSchema.safeParse(await response.json());
    return parsed.success
      ? { data: parsed.data.items }
      : { error: "The notification data was invalid." };
  } catch {
    return { error: "Your notifications could not be loaded." };
  }
}

export async function markCreatorNotificationRead(
  token: string,
  notificationId: string,
  baseUrl?: string,
): Promise<Result<CreatorNotification>> {
  try {
    const response = await authenticatedFetch(
      `${getApiBaseUrl(baseUrl)}/v1/me/notifications/${encodeURIComponent(notificationId)}/read`,
      token,
      { method: "PATCH", cache: "no-store" },
    );
    if (!response.ok) return { error: "This notification could not be marked as read." };
    const parsed = CreatorNotificationSchema.safeParse(await response.json());
    return parsed.success
      ? { data: parsed.data }
      : { error: "The notification response was invalid." };
  } catch {
    return { error: "This notification could not be marked as read." };
  }
}

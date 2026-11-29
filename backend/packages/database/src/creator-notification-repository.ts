import type {
  CreatorNotification,
  CreatorNotificationKind,
  CreatorNotificationList,
} from "@streamflow/contracts";
import { and, desc, eq, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type postgres from "postgres";
import { creatorNotificationsTable } from "./schema.js";

type InsertCreatorNotificationInput = {
  userId: string;
  mediaId: string;
  mediaVersion: number;
  kind: CreatorNotificationKind;
  mediaTitle: string;
  message?: string | null;
};

export async function insertCreatorNotification(
  tx: postgres.TransactionSql,
  input: InsertCreatorNotificationInput,
): Promise<void> {
  const eventKey = `${input.userId}:${input.mediaId}:${input.mediaVersion}:${input.kind}`;
  await tx`
    INSERT INTO creator_notifications
      (event_key, user_id, media_id, media_version, kind, media_title, message)
    VALUES (
      ${eventKey}, ${input.userId}::uuid, ${input.mediaId}::uuid, ${input.mediaVersion},
      ${input.kind}, ${input.mediaTitle}, ${input.message ?? null}
    )
    ON CONFLICT (event_key) DO NOTHING
  `;
}

type NotificationRow = typeof creatorNotificationsTable.$inferSelect;

function toNotification(row: NotificationRow): CreatorNotification {
  return {
    id: row.id,
    mediaId: row.mediaId,
    mediaVersion: row.mediaVersion,
    kind: row.kind,
    mediaTitle: row.mediaTitle,
    message: row.message,
    createdAt: row.createdAt.toISOString(),
    readAt: row.readAt?.toISOString() ?? null,
  };
}

export async function listCreatorNotifications(
  db: PostgresJsDatabase<Record<string, unknown>>,
  userId: string,
  limit = 50,
): Promise<CreatorNotificationList> {
  const rows = await db
    .select()
    .from(creatorNotificationsTable)
    .where(eq(creatorNotificationsTable.userId, userId))
    .orderBy(desc(creatorNotificationsTable.createdAt), desc(creatorNotificationsTable.id))
    .limit(Math.min(Math.max(Math.trunc(limit), 1), 100));
  return { items: rows.map(toNotification) };
}

export async function markCreatorNotificationRead(
  db: PostgresJsDatabase<Record<string, unknown>>,
  userId: string,
  notificationId: string,
): Promise<CreatorNotification | null> {
  const [row] = await db
    .update(creatorNotificationsTable)
    .set({ readAt: sql`COALESCE(${creatorNotificationsTable.readAt}, now())` })
    .where(
      and(
        eq(creatorNotificationsTable.id, notificationId),
        eq(creatorNotificationsTable.userId, userId),
      ),
    )
    .returning();
  return row ? toNotification(row) : null;
}

import type postgres from "postgres";
import type { DatabaseHandle } from "./client.js";
import { insertMediaTask } from "./media-task-repository.js";

export class UploadQuotaExceededError extends Error {
  readonly statusCode = 429;

  constructor(message: string) {
    super(message);
    this.name = "UploadQuotaExceededError";
  }
}

export async function cleanupExpiredUploadSessions(
  handle: DatabaseHandle,
  batchSize = 100,
): Promise<number> {
  return handle.client.begin(async (tx) => {
    const expired = await tx<{ id: string; user_id: string; status: string; expires_at: Date }[]>`
      SELECT id, user_id, status, expires_at FROM upload_sessions
      WHERE (status = 'UPLOADING' AND expires_at <= now())
        OR (status IN ('EXPIRED', 'FAILED') AND NOT EXISTS (
          SELECT 1 FROM media_tasks WHERE kind = 'DELETE' AND status <> 'FAILED'
            AND payload->>'uploadSessionId' = upload_sessions.id::text
        ))
      ORDER BY user_id, expires_at, id
      LIMIT ${Math.max(1, Math.min(batchSize, 1_000))}
      FOR UPDATE SKIP LOCKED
    `;
    const userIds = [...new Set(expired.map((session) => session.user_id))].sort();
    for (const userId of userIds) await tx`SELECT pg_advisory_xact_lock(hashtext(${userId}))`;

    for (const session of expired) {
      if (session.status === "UPLOADING") {
        await terminateUploadSession(tx, session.id, "EXPIRED");
      } else {
        await releaseUploadReservation(tx, session.id, session.status.toLowerCase());
        await scheduleUploadCleanup(tx, session.id);
      }
    }
    return expired.length;
  });
}

// Persist cleanup in the same transaction as the terminal state and quota release.
// A conditional transition prevents a stale completion request from deleting a valid source.
export async function terminateUploadSession(
  tx: postgres.TransactionSql,
  sessionId: string,
  status: "EXPIRED" | "FAILED",
): Promise<{ mediaId: string | null } | null> {
  const [session] = await tx<{ media_id: string | null; expires_at: Date }[]>`
    UPDATE upload_sessions SET status = ${status}, updated_at = now()
    WHERE id = ${sessionId}::uuid AND status = 'UPLOADING'
    RETURNING media_id, expires_at
  `;
  if (!session) return null;
  await releaseUploadReservation(tx, sessionId, status.toLowerCase());
  await scheduleUploadCleanup(tx, sessionId);
  return { mediaId: session.media_id };
}

async function scheduleUploadCleanup(
  tx: postgres.TransactionSql,
  sessionId: string,
): Promise<void> {
  const [failedTask] = await tx<{ id: string }[]>`
    SELECT id FROM media_tasks WHERE kind = 'DELETE' AND status = 'FAILED'
      AND payload->>'uploadSessionId' = ${sessionId}
    ORDER BY created_at DESC LIMIT 1 FOR UPDATE
  `;
  const taskId =
    failedTask?.id ??
    (await insertMediaTask(tx, {
      kind: "DELETE",
      uploadSessionId: sessionId,
      privatePrefixes: [],
      publicPrefixes: [],
    }));
  // A failed upload's signed PUT URL remains usable until its original expiry.
  await tx`UPDATE media_tasks SET status = 'PENDING', attempts = 0, last_error = NULL,
    lease_token = NULL, lease_expires_at = NULL, updated_at = now(), available_at = GREATEST(now(), (SELECT expires_at FROM upload_sessions WHERE id = ${sessionId}::uuid))
    WHERE id = ${taskId}::uuid`;
}

export async function reserveUploadQuota(
  tx: postgres.TransactionSql,
  input: {
    userId: string;
    sessionId: string;
    expectedSize: number;
    mediaType: "AUDIO" | "VIDEO";
    now: Date;
    maxUnfinished: number;
    maxDailyBytes: number;
  },
): Promise<void> {
  const day = input.now.toISOString().slice(0, 10);
  const now = input.now.toISOString();
  await tx`SELECT pg_advisory_xact_lock(hashtext(${input.userId}))`;

  const [active] = await tx<{ count: number }[]>`
    SELECT COUNT(*)::int AS count
    FROM upload_quota_reservations
    WHERE user_id = ${input.userId}::uuid AND status = 'RESERVED'
  `;
  if (active.count >= input.maxUnfinished) {
    throw new UploadQuotaExceededError("The unfinished upload limit has been reached");
  }

  await tx`
    INSERT INTO upload_quota (user_id, day, reserved_bytes, charged_bytes)
    VALUES (${input.userId}::uuid, ${day}, 0, 0)
    ON CONFLICT (user_id, day) DO NOTHING
  `;
  const [quota] = await tx<{ reserved_bytes: number; charged_bytes: number }[]>`
    SELECT reserved_bytes, charged_bytes
    FROM upload_quota
    WHERE user_id = ${input.userId}::uuid AND day = ${day}
    FOR UPDATE
  `;
  if (
    Number(quota.reserved_bytes) + Number(quota.charged_bytes) + input.expectedSize >
    input.maxDailyBytes
  ) {
    throw new UploadQuotaExceededError("The daily upload byte limit would be exceeded");
  }

  await tx`
    UPDATE upload_quota
    SET reserved_bytes = reserved_bytes + ${input.expectedSize}, updated_at = ${now}
    WHERE user_id = ${input.userId}::uuid AND day = ${day}
  `;
  await tx`
    INSERT INTO upload_quota_reservations (session_id, user_id, day, expected_bytes, status)
    VALUES (${input.sessionId}::uuid, ${input.userId}::uuid, ${day}, ${input.expectedSize}, 'RESERVED')
  `;
}

export async function releaseUploadReservation(
  tx: postgres.TransactionSql,
  sessionId: string,
  _reason: string,
  now = new Date(),
): Promise<void> {
  const nowIso = now.toISOString();
  const [reservation] = await tx<
    { user_id: string; day: string; expected_bytes: number; status: string }[]
  >`
    SELECT user_id, day, expected_bytes, status
    FROM upload_quota_reservations
    WHERE session_id = ${sessionId}::uuid
    FOR UPDATE
  `;
  if (!reservation || reservation.status !== "RESERVED") return;
  await tx`
    UPDATE upload_quota
    SET reserved_bytes = GREATEST(0, reserved_bytes - ${Number(reservation.expected_bytes)}), updated_at = ${nowIso}
    WHERE user_id = ${reservation.user_id}::uuid AND day = ${reservation.day}
  `;
  await tx`
    UPDATE upload_quota_reservations
    SET status = 'RELEASED', updated_at = ${nowIso}
    WHERE session_id = ${sessionId}::uuid AND status = 'RESERVED'
  `;
}

export async function chargeUploadReservation(
  tx: postgres.TransactionSql,
  sessionId: string,
  now = new Date(),
): Promise<void> {
  const nowIso = now.toISOString();
  const [reservation] = await tx<
    { user_id: string; day: string; expected_bytes: number; status: string }[]
  >`
    SELECT user_id, day, expected_bytes, status
    FROM upload_quota_reservations
    WHERE session_id = ${sessionId}::uuid
    FOR UPDATE
  `;
  if (!reservation || reservation.status === "CHARGED") return;
  if (reservation.status !== "RESERVED")
    throw new UploadQuotaExceededError("Upload quota reservation has already been released");
  const bytes = Number(reservation.expected_bytes);
  await tx`
    UPDATE upload_quota
    SET reserved_bytes = GREATEST(0, reserved_bytes - ${bytes}),
        charged_bytes = charged_bytes + ${bytes},
        updated_at = ${nowIso}
    WHERE user_id = ${reservation.user_id}::uuid AND day = ${reservation.day}
  `;
  await tx`
    UPDATE upload_quota_reservations
    SET status = 'CHARGED', updated_at = ${nowIso}
    WHERE session_id = ${sessionId}::uuid AND status = 'RESERVED'
  `;
}

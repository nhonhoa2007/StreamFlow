import { type MediaTaskPayload, MediaTaskPayloadSchema } from "@streamflow/contracts";
import type postgres from "postgres";
import type { DatabaseHandle } from "./client.js";
import type { MediaTaskRow } from "./schema.js";

export async function insertMediaTask(
  tx: postgres.TransactionSql,
  input: MediaTaskPayload,
): Promise<string> {
  const mediaId: string | null = "mediaId" in input ? (input.mediaId ?? null) : null;
  const rows = await tx<{ id: string }[]>`
    INSERT INTO media_tasks (kind, media_id, payload)
    VALUES (${input.kind}, ${mediaId}::uuid, ${JSON.stringify(input)}::jsonb)
    RETURNING id
  `;
  return rows[0].id;
}

export async function claimMediaTasks(
  handle: DatabaseHandle,
  options: { limit: number; workerId: string; leaseMs: number; now?: Date },
): Promise<MediaTaskRow[]> {
  return handle.client.begin(async (tx) => {
    const rows = await tx<ClaimedTask[]>`
      WITH claim_time AS (
        SELECT COALESCE(${options.now?.toISOString() ?? null}::timestamptz, statement_timestamp()) AS ts
      ), candidates AS (
        SELECT id
        FROM media_tasks, claim_time
        WHERE available_at <= claim_time.ts
          AND (status = 'PENDING' OR (status = 'CLAIMED' AND lease_expires_at <= claim_time.ts))
        ORDER BY available_at, created_at
        FOR UPDATE SKIP LOCKED
        LIMIT ${options.limit}
      )
      UPDATE media_tasks AS task
      SET status = 'CLAIMED',
          lease_token = gen_random_uuid(),
          lease_expires_at = claim_time.ts + ${options.leaseMs} * interval '1 millisecond',
          updated_at = claim_time.ts
      FROM candidates, claim_time
      WHERE task.id = candidates.id
      RETURNING task.id, task.kind, task.media_id, task.payload, task.status,
        task.attempts, task.available_at, task.lease_token, task.lease_expires_at,
        task.last_error, task.created_at, task.updated_at
    `;
    return rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      mediaId: row.media_id,
      payload: MediaTaskPayloadSchema.parse(row.payload),
      status: row.status,
      attempts: row.attempts,
      availableAt: row.available_at,
      leaseToken: row.lease_token,
      leaseExpiresAt: row.lease_expires_at,
      lastError: row.last_error,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
  });
}

export async function markMediaTaskDispatched(
  handle: DatabaseHandle,
  taskId: string,
  leaseToken: string,
): Promise<void> {
  // A claim is the dispatch lease. Keeping it until handler completion avoids
  // concurrent dispatch loops adding the same active task repeatedly.
  const rows = await handle.client<{ id: string }[]>`
    UPDATE media_tasks SET updated_at = now()
    WHERE id = ${taskId}::uuid AND status = 'CLAIMED' AND lease_token = ${leaseToken}::uuid
    RETURNING id
  `;
  if (!rows.length) throw new Error("Media task lease was lost before dispatch confirmation");
}

export async function extendMediaTaskLease(
  handle: DatabaseHandle,
  input: { taskId: string; leaseToken: string; leaseMs: number; now?: Date },
): Promise<boolean> {
  const now = input.now ?? new Date();
  const expiry = new Date(now.getTime() + input.leaseMs);
  const rows = await handle.client<{ id: string }[]>`
    UPDATE media_tasks SET lease_expires_at = ${expiry.toISOString()}::timestamptz, updated_at = ${now.toISOString()}::timestamptz
    WHERE id = ${input.taskId}::uuid AND status = 'CLAIMED' AND lease_token = ${input.leaseToken}::uuid
      AND lease_expires_at > ${now.toISOString()}::timestamptz
    RETURNING id
  `;
  return rows.length > 0;
}

export async function completeMediaTask(
  tx: postgres.TransactionSql,
  taskId: string,
  leaseToken: string,
): Promise<void> {
  const rows = await tx<{ id: string }[]>`
    UPDATE media_tasks SET status = 'DONE', lease_token = NULL,
      lease_expires_at = NULL, updated_at = now()
    WHERE id = ${taskId}::uuid AND status = 'CLAIMED' AND lease_token = ${leaseToken}::uuid
      AND lease_expires_at > clock_timestamp()
    RETURNING id
  `;
  if (!rows.length) throw new Error("Media task lease was lost before completion");
}

export async function failMediaTask(
  handle: DatabaseHandle,
  input: {
    taskId: string;
    leaseToken: string;
    retryable: boolean;
    error: string;
    now?: Date;
    maxAttempts?: number;
  },
): Promise<void> {
  const now = input.now ?? new Date();
  const rows = await handle.client<{ attempts: number }[]>`
    SELECT attempts FROM media_tasks
    WHERE id = ${input.taskId}::uuid AND status = 'CLAIMED' AND lease_token = ${input.leaseToken}::uuid
  `;
  if (!rows.length) throw new Error("Media task lease was lost before failure update");
  const retry = input.retryable && rows[0].attempts < (input.maxAttempts ?? 5);
  const delay = Math.min(60_000, 1000 * 2 ** Math.max(0, rows[0].attempts - 1));
  await handle.client`
    UPDATE media_tasks SET status = ${retry ? "PENDING" : "FAILED"},
      available_at = ${new Date(now.getTime() + delay).toISOString()}::timestamptz,
      lease_token = NULL, lease_expires_at = NULL,
      last_error = ${input.error.slice(0, 4000)}, updated_at = ${now.toISOString()}::timestamptz
    WHERE id = ${input.taskId}::uuid AND status = 'CLAIMED' AND lease_token = ${input.leaseToken}::uuid
  `;
}

type ClaimedTask = {
  id: string;
  kind: MediaTaskRow["kind"];
  media_id: string | null;
  payload: unknown;
  status: MediaTaskRow["status"];
  attempts: number;
  available_at: Date;
  lease_token: string | null;
  lease_expires_at: Date | null;
  last_error: string | null;
  created_at: Date;
  updated_at: Date;
};

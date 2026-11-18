import type { DatabaseHandle, MediaTaskRow } from "@streamflow/database";
import { completeMediaTask, insertMediaTask } from "@streamflow/database";
import type { ObjectStore } from "@streamflow/storage";

export async function cleanupMediaTask(options: {
  task: MediaTaskRow;
  dbHandle: DatabaseHandle;
  store: ObjectStore;
  purgePublicKeys?: (prefixes: string[]) => Promise<void>;
  signal?: AbortSignal;
}): Promise<{ deferred?: boolean }> {
  const { task, signal } = options;
  const leaseToken = task.leaseToken;
  if (task.kind !== "DELETE" || task.payload.kind !== "DELETE" || !leaseToken)
    throw new Error("Task is not a leased deletion task");
  const payload = task.payload;
  signal?.throwIfAborted();
  const [lease] = await options.dbHandle.client<{ id: string }[]>`
    SELECT id FROM media_tasks WHERE id = ${task.id}::uuid AND status = 'CLAIMED'
      AND lease_token = ${leaseToken}::uuid AND lease_expires_at > now()
  `;
  if (!lease) throw new Error("Deletion task lease was lost before cleanup");
  const deferUntil = async (retryAt: string | null, reconcile = false) => {
    const updated = await options.dbHandle.client<{ id: string }[]>`
      UPDATE media_tasks SET status = 'PENDING',
        available_at = COALESCE(${retryAt}::timestamptz, now() + ${reconcile ? 60 : 5} * interval '1 second'),
        payload = CASE WHEN ${reconcile} THEN jsonb_set(payload, '{reconcile}', 'true'::jsonb) ELSE payload END,
        attempts = GREATEST(attempts - 1, 0), lease_token = NULL, lease_expires_at = NULL, updated_at = now()
      WHERE id = ${task.id}::uuid AND status = 'CLAIMED' AND lease_token = ${leaseToken}::uuid
        AND lease_expires_at > clock_timestamp()
      RETURNING id
    `;
    if (!updated.length) throw new Error("Deletion task lease was lost before rescheduling");
    return { deferred: true };
  };

  if (payload.uploadSessionId) {
    const [session] = await options.dbHandle.client<
      { object_key: string; status: string; expires_at: string; expired: boolean }[]
    >`
      SELECT object_key, status, expires_at::text, expires_at <= now() AS expired
      FROM upload_sessions WHERE id = ${payload.uploadSessionId}::uuid
    `;
    if (!session || !["EXPIRED", "FAILED"].includes(session.status))
      throw new Error("Upload session is not eligible for object cleanup");
    if (!session.expired) return deferUntil(session.expires_at);
    signal?.throwIfAborted();
    await options.store.deleteKeys("PRIVATE", [session.object_key], signal);
  }
  let privateCleanupAt: string | null = null;
  if (payload.mediaId) {
    const [media] = await options.dbHandle.client<{ deleted_at: Date | null }[]>`
      SELECT deleted_at FROM media WHERE id = ${payload.mediaId}::uuid
    `;
    if (!media?.deleted_at) throw new Error("Media deletion was not recorded");
    const [busy] = await options.dbHandle.client<{ count: number }[]>`
      SELECT count(*)::int AS count FROM media_tasks
      WHERE media_id = ${payload.mediaId}::uuid AND kind IN ('TRANSCODE', 'PUBLISH')
        AND status IN ('PENDING', 'CLAIMED')
    `;
    if (busy.count > 0) return deferUntil(null);
    const [liveUploads] = await options.dbHandle.client<{ expires_at: string | null }[]>`
      SELECT max(expires_at)::text AS expires_at FROM upload_sessions
      WHERE media_id = ${payload.mediaId}::uuid AND expires_at > now()
    `;
    privateCleanupAt = liveUploads.expires_at;
  }

  const privatePrefixes = payload.privatePrefixes ?? [];
  const publicPrefixes = payload.publicPrefixes ?? [];
  if (
    privatePrefixes.some(
      (prefix) =>
        !payload.mediaId ||
        (prefix !== `originals/${payload.mediaId}/` &&
          !prefix.startsWith(`processed/${payload.mediaId}/`)),
    ) ||
    publicPrefixes.some((prefix) => !payload.mediaId || prefix !== `published/${payload.mediaId}/`)
  ) {
    throw new Error("Deletion task contains an unexpected object prefix");
  }
  const sweep = async () => {
    for (const prefix of privateCleanupAt ? [] : privatePrefixes) {
      signal?.throwIfAborted();
      await options.store.deletePrefix("PRIVATE", prefix, signal);
    }
    for (const prefix of publicPrefixes) {
      signal?.throwIfAborted();
      await options.store.deletePrefix("PUBLIC", prefix, signal);
    }
    if (publicPrefixes.length) {
      if (!options.purgePublicKeys)
        throw new Error(
          "Public CDN invalidation is not configured; media remains in REMOVING state",
        );
      signal?.throwIfAborted();
      await options.purgePublicKeys(publicPrefixes);
    }
  };
  await sweep();
  if (privateCleanupAt) return deferUntil(privateCleanupAt);
  // A PUT admitted before expiry or a server-side copy can finish after the first sweep.
  if (!payload.reconcile) return deferUntil(null, true);

  signal?.throwIfAborted();
  await options.dbHandle.client.begin(async (tx) => {
    if (payload.mediaId) {
      const [media] = await tx<
        { deleted_at: Date | null }[]
      >`SELECT deleted_at FROM media WHERE id = ${payload.mediaId}::uuid FOR UPDATE`;
      if (!media?.deleted_at) throw new Error("Media deletion was not recorded");
      await tx`
        DELETE FROM media_assets WHERE media_id = ${payload.mediaId}::uuid AND (
          (storage_scope = 'PRIVATE' AND EXISTS (
            SELECT 1 FROM unnest(${privatePrefixes}::text[]) AS prefix WHERE starts_with(object_key, prefix)
          )) OR (storage_scope = 'PUBLIC' AND EXISTS (
            SELECT 1 FROM unnest(${publicPrefixes}::text[]) AS prefix WHERE starts_with(object_key, prefix)
          ))
        )
      `;
      const [legacyPublic] = await tx`
        SELECT 1 FROM media_assets
        WHERE media_id = ${payload.mediaId}::uuid AND storage_scope = 'PUBLIC' LIMIT 1
      `;
      await tx`UPDATE media SET publication_status = ${legacyPublic ? "REMOVING" : "REMOVED"}, updated_at = now()
        WHERE id = ${payload.mediaId}::uuid`;
    }
    await completeMediaTask(tx, task.id, leaseToken);
    if (payload.mediaId)
      await insertMediaTask(tx, { kind: "INVALIDATE_CACHE", mediaId: payload.mediaId });
  });
  return {};
}

import { randomUUID } from "node:crypto";
import type {
  Actor,
  DerivativeObject,
  MediaType,
  SubmissionDetail,
  SubmissionPage,
  VersionedMediaInput,
} from "@streamflow/contracts";
import { and, desc, eq, isNull, lt, or, sql } from "drizzle-orm";
import type { DatabaseHandle } from "./client.js";
import { insertCreatorNotification } from "./creator-notification-repository.js";
import { completeMediaTask, insertMediaTask } from "./media-task-repository.js";
import { mediaTable, usersTable } from "./schema.js";
import { SubmissionConflictError, findOwnedSubmission } from "./submission-repository.js";
import { releaseUploadReservation } from "./upload-quota-repository.js";

type ReviewQuery = { cursor?: string; limit: number; type?: MediaType };

export function listPendingReviews(
  handle: DatabaseHandle,
  query: ReviewQuery,
): Promise<SubmissionPage> {
  return listReviewItems(handle, query, "PENDING_REVIEW", "UNPUBLISHED");
}

export function listFailedPublications(
  handle: DatabaseHandle,
  query: ReviewQuery,
): Promise<SubmissionPage> {
  return listReviewItems(handle, query, "APPROVED", "FAILED");
}

async function listReviewItems(
  handle: DatabaseHandle,
  query: ReviewQuery,
  moderationStatus: "PENDING_REVIEW" | "APPROVED",
  publicationStatus: "UNPUBLISHED" | "FAILED",
): Promise<SubmissionPage> {
  const limit = Math.min(Math.max(query.limit, 1), 50);
  const updatedAt = sql<string>`${mediaTable.updatedAt}::text`;
  const cursorTimestamp = sql`${mediaTable.updatedAt}`;
  let cursorTime: string | undefined;
  let cursorId: string | undefined;
  if (query.cursor) {
    try {
      const value = JSON.parse(Buffer.from(query.cursor, "base64url").toString("utf8")) as {
        updatedAt?: string;
        id?: string;
      };
      if (
        typeof value.updatedAt === "string" &&
        Number.isFinite(Date.parse(value.updatedAt)) &&
        typeof value.id === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.id)
      ) {
        cursorTime = value.updatedAt;
        cursorId = value.id;
      }
    } catch {
      /* Start from the first page for an invalid cursor. */
    }
  }
  const conditions = [
    eq(mediaTable.moderationStatus, moderationStatus),
    eq(mediaTable.processingStatus, "READY"),
    eq(mediaTable.publicationStatus, publicationStatus),
    isNull(mediaTable.deletedAt),
  ];
  if (query.type) conditions.push(eq(mediaTable.type, query.type));
  if (cursorTime && cursorId) {
    const cursorCondition = or(
      lt(cursorTimestamp, cursorTime),
      and(eq(cursorTimestamp, cursorTime), lt(mediaTable.id, cursorId)),
    );
    if (cursorCondition) conditions.push(cursorCondition);
  }
  const rows = await handle.db
    .select({ media: mediaTable, ownerEmail: usersTable.email, cursorTime: updatedAt })
    .from(mediaTable)
    .leftJoin(usersTable, eq(usersTable.id, mediaTable.ownerId))
    .where(and(...conditions))
    .orderBy(desc(mediaTable.updatedAt), desc(mediaTable.id))
    .limit(limit + 1);
  const hasMore = rows.length > limit;
  const items = (hasMore ? rows.slice(0, limit) : rows).map(
    ({ media: row, ownerEmail }) =>
      ({
        id: row.id,
        type: row.type,
        title: row.title,
        description: row.description,
        ownerId: row.ownerId,
        ownerEmail,
        version: row.version,
        processingStatus: row.processingStatus,
        moderationStatus: row.moderationStatus,
        publicationStatus: row.publicationStatus,
        progressPercent: row.progressPercent,
        errorMessage: row.errorMessage,
        rejectionReason: row.rejectionReason,
        durationMs: row.durationMs,
        submittedAt: row.submittedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
        processingRunId: row.processingRunId,
      }) satisfies SubmissionDetail,
  );
  const last = rows[limit - 1];
  return {
    items,
    hasMore,
    nextCursor:
      hasMore && last
        ? Buffer.from(JSON.stringify({ updatedAt: last.cursorTime, id: last.media.id })).toString(
            "base64url",
          )
        : null,
  };
}

export async function decideReview(
  handle: DatabaseHandle,
  actor: Actor,
  input: VersionedMediaInput & { decision: "APPROVE" | "REJECT"; reason?: string },
): Promise<SubmissionDetail> {
  if (actor.role !== "ADMIN") throw new SubmissionConflictError("Administrator role is required");
  const reviewId = randomUUID();
  await handle.client.begin(async (tx) => {
    const [user] = await tx<
      { role: string }[]
    >`SELECT role FROM users WHERE id = ${actor.id}::uuid`;
    if (!user || user.role !== "ADMIN")
      throw new SubmissionConflictError("Administrator role is required");
    const [media] = await tx<ReviewMediaRow[]>`
      SELECT id, title, owner_id, version, processing_status, moderation_status, publication_status, processing_run_id
      FROM media WHERE id = ${input.mediaId}::uuid AND deleted_at IS NULL FOR UPDATE
    `;
    if (!media) throw new Error("Submission not found");
    if (media.version !== input.expectedVersion)
      throw new SubmissionConflictError("Submission version is stale");
    if (
      media.processing_status !== "READY" ||
      media.moderation_status !== "PENDING_REVIEW" ||
      media.publication_status !== "UNPUBLISHED" ||
      !media.processing_run_id
    ) {
      throw new SubmissionConflictError("Only processed pending media can be reviewed");
    }
    const rejectionReason: string | null =
      input.decision === "REJECT" ? input.reason?.trim() || null : null;
    if (input.decision === "REJECT" && !rejectionReason)
      throw new SubmissionConflictError("A rejection reason is required");
    await tx`
      INSERT INTO media_reviews (id, media_id, reviewer_id, reviewed_version, processing_run_id, decision, reason)
      VALUES (${reviewId}::uuid, ${media.id}::uuid, ${actor.id}::uuid, ${media.version}, ${media.processing_run_id}::uuid,
        ${input.decision === "APPROVE" ? "APPROVED" : "REJECTED"}, ${rejectionReason})
    `;
    if (input.decision === "APPROVE") {
      await tx`UPDATE media SET moderation_status = 'APPROVED', publication_status = 'PUBLISHING', rejection_reason = NULL, updated_at = now()
        WHERE id = ${media.id}::uuid AND version = ${media.version}`;
      await insertMediaTask(tx, {
        kind: "PUBLISH",
        mediaId: media.id,
        mediaVersion: media.version,
        runId: media.processing_run_id,
        reviewId,
      });
    } else {
      await tx`UPDATE media SET moderation_status = 'REJECTED', publication_status = 'UNPUBLISHED', rejection_reason = ${rejectionReason}, updated_at = now()
        WHERE id = ${media.id}::uuid AND version = ${media.version}`;
    }
    if (media.owner_id) {
      const approved = input.decision === "APPROVE";
      await insertCreatorNotification(tx, {
        userId: media.owner_id,
        mediaId: media.id,
        mediaVersion: media.version,
        kind: approved ? "REVIEW_APPROVED" : "REVIEW_REJECTED",
        mediaTitle: media.title,
        message: approved
          ? "Your upload was approved and is being prepared for publication."
          : rejectionReason,
      });
    }
  });
  const result = await findOwnedSubmission(handle.db, actor, input.mediaId);
  if (!result) throw new Error("Review item disappeared");
  return result;
}

export async function retryPublication(
  handle: DatabaseHandle,
  actor: Actor,
  input: VersionedMediaInput,
): Promise<SubmissionDetail> {
  if (actor.role !== "ADMIN") throw new SubmissionConflictError("Administrator role is required");
  await handle.client.begin(async (tx) => {
    const [user] = await tx<
      { role: string }[]
    >`SELECT role FROM users WHERE id = ${actor.id}::uuid`;
    if (!user || user.role !== "ADMIN")
      throw new SubmissionConflictError("Administrator role is required");
    const [media] = await tx<ReviewMediaRow[]>`
      SELECT id, title, owner_id, version, processing_status, moderation_status, publication_status, processing_run_id
      FROM media WHERE id = ${input.mediaId}::uuid AND deleted_at IS NULL FOR UPDATE
    `;
    if (!media) throw new Error("Submission not found");
    if (media.version !== input.expectedVersion)
      throw new SubmissionConflictError("Submission version is stale");
    if (
      media.processing_status !== "READY" ||
      media.moderation_status !== "APPROVED" ||
      media.publication_status !== "FAILED" ||
      !media.processing_run_id
    ) {
      throw new SubmissionConflictError("Only an approved failed publication can be retried");
    }
    const [review] = await tx<{ id: string }[]>`
      SELECT id FROM media_reviews WHERE media_id = ${media.id}::uuid AND reviewed_version = ${media.version}
        AND processing_run_id = ${media.processing_run_id}::uuid AND decision = 'APPROVED'
      ORDER BY created_at DESC LIMIT 1
    `;
    if (!review) throw new SubmissionConflictError("Approved review record is unavailable");
    await tx`UPDATE media SET publication_status = 'PUBLISHING', updated_at = now() WHERE id = ${media.id}::uuid AND version = ${media.version}`;
    await insertMediaTask(tx, {
      kind: "PUBLISH",
      mediaId: media.id,
      mediaVersion: media.version,
      runId: media.processing_run_id,
      reviewId: review.id,
    });
  });
  const result = await findOwnedSubmission(handle.db, actor, input.mediaId);
  if (!result) throw new Error("Review item disappeared");
  return result;
}

export async function requestMediaDeletion(
  handle: DatabaseHandle,
  actor: Actor,
  input: VersionedMediaInput,
): Promise<void> {
  await handle.client.begin(async (tx) => {
    const [user] = await tx<
      { role: string }[]
    >`SELECT role FROM users WHERE id = ${actor.id}::uuid`;
    if (!user) throw new Error("Submission not found");
    const [media] = await tx<ReviewMediaRow[]>`
      SELECT id, title, owner_id, version, processing_status, moderation_status, publication_status, processing_run_id, deleted_at
      FROM media WHERE id = ${input.mediaId}::uuid FOR UPDATE
    `;
    if (!media || (user.role !== "ADMIN" && media.owner_id !== actor.id))
      throw new Error("Submission not found");
    if (media.deleted_at) {
      await tx`
        UPDATE media_tasks SET status = 'PENDING', attempts = 0, available_at = now(),
          last_error = NULL, lease_token = NULL, lease_expires_at = NULL, updated_at = now()
        WHERE id = (
          SELECT id FROM media_tasks WHERE media_id = ${media.id}::uuid
            AND kind = 'DELETE' AND status = 'FAILED'
          ORDER BY created_at DESC LIMIT 1
        )
        AND NOT EXISTS (
          SELECT 1 FROM media_tasks WHERE media_id = ${media.id}::uuid AND kind = 'DELETE'
            AND status IN ('PENDING', 'CLAIMED', 'DONE')
        )
      `;
      return;
    }
    if (media.version !== input.expectedVersion)
      throw new SubmissionConflictError("Submission version is stale");
    const assetRows = await tx<{ storage_scope: "PRIVATE" | "PUBLIC"; object_key: string }[]>`
      SELECT storage_scope, object_key FROM media_assets WHERE media_id = ${media.id}::uuid
    `;
    const hasPublic = assetRows.some((asset) => asset.storage_scope === "PUBLIC");
    const privatePrefixes = [`originals/${media.id}/`, `processed/${media.id}/`];
    const publicPrefixes =
      hasPublic ||
      ["PUBLISHING", "PUBLISHED", "FAILED", "REMOVING"].includes(media.publication_status)
        ? [`published/${media.id}/`]
        : [];
    const nextStatus =
      hasPublic ||
      media.publication_status === "PUBLISHING" ||
      media.publication_status === "PUBLISHED"
        ? "REMOVING"
        : "REMOVED";
    await tx`UPDATE media SET deleted_at = now(), status = 'DRAFT', publication_status = ${nextStatus}, updated_at = now()
      WHERE id = ${media.id}::uuid AND version = ${media.version}`;
    await tx`UPDATE media_tasks SET status = 'FAILED', lease_token = NULL, lease_expires_at = NULL,
      last_error = 'Cancelled because media was deleted', updated_at = now()
      WHERE media_id = ${media.id}::uuid AND status = 'PENDING' AND kind <> 'DELETE'`;
    const cancelledUploads = await tx<{ id: string }[]>`
      UPDATE upload_sessions SET status = 'EXPIRED', updated_at = now()
      WHERE media_id = ${media.id}::uuid AND status = 'UPLOADING' RETURNING id
    `;
    for (const upload of cancelledUploads)
      await releaseUploadReservation(tx, upload.id, "media deleted");
    await insertMediaTask(tx, {
      kind: "DELETE",
      mediaId: media.id,
      ...(media.processing_run_id ? { runId: media.processing_run_id } : {}),
      privatePrefixes,
      publicPrefixes,
    });
  });
}

export async function finalizePublication(
  handle: DatabaseHandle,
  input: {
    taskId: string;
    leaseToken: string;
    mediaId: string;
    mediaVersion: number;
    runId: string;
    reviewId: string;
    publicBucket: string;
    objects: Array<DerivativeObject & { objectKey: string; etag?: string }>;
  },
): Promise<void> {
  await handle.client.begin(async (tx) => {
    const [media] = await tx<ReviewMediaRow[]>`
      SELECT id, title, owner_id, version, processing_status, moderation_status, publication_status, processing_run_id, deleted_at
      FROM media WHERE id = ${input.mediaId}::uuid FOR UPDATE
    `;
    if (
      !media ||
      media.deleted_at ||
      media.version !== input.mediaVersion ||
      media.processing_run_id !== input.runId ||
      media.moderation_status !== "APPROVED" ||
      media.publication_status !== "PUBLISHING"
    ) {
      throw new Error("Publication no longer matches an approved media version");
    }
    const [review] = await tx<
      { id: string }[]
    >`SELECT id FROM media_reviews WHERE id = ${input.reviewId}::uuid
      AND media_id = ${input.mediaId}::uuid AND reviewed_version = ${input.mediaVersion}
      AND processing_run_id = ${input.runId}::uuid AND decision = 'APPROVED'`;
    if (!review) throw new Error("Publication review record is stale");
    for (const object of input.objects) {
      await tx`
        INSERT INTO media_assets
          (media_id, kind, storage_scope, bucket, processing_run_id, etag, object_key, size_bytes, mime_type, created_at, updated_at)
        VALUES (${input.mediaId}::uuid, ${object.kind}, 'PUBLIC', ${input.publicBucket}, ${input.runId}::uuid,
          ${object.etag ?? null}, ${object.objectKey}, ${object.sizeBytes}::bigint, ${object.contentType}, now(), now())
        ON CONFLICT (object_key) DO UPDATE SET size_bytes = EXCLUDED.size_bytes,
          mime_type = EXCLUDED.mime_type, etag = EXCLUDED.etag, updated_at = now()
      `;
    }
    await tx`UPDATE media SET publication_status = 'PUBLISHED', status = 'READY', published_at = COALESCE(published_at, now()), updated_at = now()
      WHERE id = ${input.mediaId}::uuid AND version = ${input.mediaVersion} AND deleted_at IS NULL`;
    if (media.owner_id) {
      await insertCreatorNotification(tx, {
        userId: media.owner_id,
        mediaId: media.id,
        mediaVersion: media.version,
        kind: "PUBLISHED",
        mediaTitle: media.title,
        message: "Your upload is now published and available to viewers.",
      });
    }
    await completeMediaTask(tx, input.taskId, input.leaseToken);
    await insertMediaTask(tx, { kind: "INVALIDATE_CACHE", mediaId: input.mediaId });
  });
}

type ReviewMediaRow = {
  id: string;
  title: string;
  owner_id: string | null;
  version: number;
  processing_status: string;
  moderation_status: string;
  publication_status: string;
  processing_run_id: string | null;
  deleted_at?: Date | null;
};

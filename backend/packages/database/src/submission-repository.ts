import type {
  Actor,
  ModerationStatus,
  ProcessingStatus,
  PublicationStatus,
  SubmissionDetail,
  SubmissionPage,
  VersionedMediaInput,
} from "@streamflow/contracts";
import { SubmissionDetailSchema } from "@streamflow/contracts";
import { and, desc, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { mediaTable } from "./schema.js";

type Database = PostgresJsDatabase<Record<string, unknown>>;

export class SubmissionConflictError extends Error {
  readonly statusCode = 409;

  constructor(message: string) {
    super(message);
    this.name = "SubmissionConflictError";
  }
}

function toDetail(row: typeof mediaTable.$inferSelect): SubmissionDetail {
  return SubmissionDetailSchema.parse({
    id: row.id,
    type: row.type,
    title: row.title,
    description: row.description,
    ownerId: row.ownerId,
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
  });
}

function canRead(row: typeof mediaTable.$inferSelect, actor: Actor): boolean {
  return actor.role === "ADMIN" || row.ownerId === actor.id;
}

export async function findOwnedSubmission(
  handle: Database,
  actor: Actor,
  mediaId: string,
): Promise<SubmissionDetail | null> {
  const [row] = await handle
    .select()
    .from(mediaTable)
    .where(and(eq(mediaTable.id, mediaId), isNull(mediaTable.deletedAt)))
    .limit(1);
  return row && canRead(row, actor) ? toDetail(row) : null;
}

export async function updateSubmissionMetadata(
  handle: Database,
  actor: Actor,
  input: VersionedMediaInput & { title?: string; description?: string | null },
): Promise<SubmissionDetail> {
  return handle.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(mediaTable)
      .where(and(eq(mediaTable.id, input.mediaId), isNull(mediaTable.deletedAt)))
      .for("update")
      .limit(1);
    if (!row || !canRead(row, actor)) throw new Error("Submission not found");
    if (row.version !== input.expectedVersion)
      throw new SubmissionConflictError("Submission version is stale");
    if (row.moderationStatus !== "DRAFT" && row.moderationStatus !== "REJECTED") {
      throw new SubmissionConflictError("Submission metadata is locked after review");
    }
    if (
      !(["AWAITING_UPLOAD", "FAILED", "READY"] as ProcessingStatus[]).includes(row.processingStatus)
    ) {
      throw new SubmissionConflictError("Submission cannot be edited while processing is active");
    }
    if (row.publicationStatus !== "UNPUBLISHED")
      throw new SubmissionConflictError("Submission is being published");
    const [updated] = await tx
      .update(mediaTable)
      .set({
        title: input.title ?? row.title,
        description: input.description === undefined ? row.description : input.description,
        version: row.version + 1,
        updatedAt: new Date(),
      })
      .where(and(eq(mediaTable.id, row.id), eq(mediaTable.version, input.expectedVersion)))
      .returning();
    if (!updated) throw new SubmissionConflictError("Submission version is stale");
    return toDetail(updated);
  });
}

export async function resubmitSubmission(
  handle: Database,
  actor: Actor,
  input: VersionedMediaInput,
): Promise<SubmissionDetail> {
  return handle.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(mediaTable)
      .where(and(eq(mediaTable.id, input.mediaId), isNull(mediaTable.deletedAt)))
      .for("update")
      .limit(1);
    if (!row || !canRead(row, actor)) throw new Error("Submission not found");
    if (row.version !== input.expectedVersion)
      throw new SubmissionConflictError("Submission version is stale");
    if (row.moderationStatus !== "REJECTED" || row.processingStatus !== "READY") {
      throw new SubmissionConflictError("Only a processed rejected submission can be resubmitted");
    }
    const [updated] = await tx
      .update(mediaTable)
      .set({
        moderationStatus: "PENDING_REVIEW",
        rejectionReason: null,
        submittedAt: new Date(),
        version: row.version + 1,
        updatedAt: new Date(),
      })
      .where(and(eq(mediaTable.id, row.id), eq(mediaTable.version, input.expectedVersion)))
      .returning();
    if (!updated) throw new SubmissionConflictError("Submission version is stale");
    return toDetail(updated);
  });
}

export async function listOwnedSubmissions(
  handle: Database,
  actor: Actor,
  query: { cursor?: string; limit: number },
): Promise<SubmissionPage> {
  const limit = Math.min(Math.max(query.limit, 1), 50);
  const updatedAt = sql`${mediaTable.updatedAt}`;
  let cursorTime: string | undefined;
  let cursorId: string | undefined;
  if (query.cursor) {
    try {
      const cursor = JSON.parse(Buffer.from(query.cursor, "base64url").toString("utf8")) as {
        updatedAt?: string;
        id?: string;
      };
      if (
        typeof cursor.updatedAt === "string" &&
        Number.isFinite(Date.parse(cursor.updatedAt)) &&
        typeof cursor.id === "string" &&
        /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(cursor.id)
      ) {
        cursorTime = cursor.updatedAt;
        cursorId = cursor.id;
      }
    } catch {
      // An invalid cursor starts at the first page; no user data is disclosed.
    }
  }
  const conditions = [isNull(mediaTable.deletedAt)];
  if (actor.role !== "ADMIN") conditions.push(eq(mediaTable.ownerId, actor.id));
  if (cursorTime && cursorId) {
    const cursorCondition = or(
      lt(updatedAt, cursorTime),
      and(eq(updatedAt, cursorTime), lt(mediaTable.id, cursorId)),
    );
    if (cursorCondition) conditions.push(cursorCondition);
  }
  const rows = await handle
    .select({ row: mediaTable, cursorTime: sql<string>`${updatedAt}::text` })
    .from(mediaTable)
    .where(and(...conditions))
    .orderBy(desc(mediaTable.updatedAt), desc(mediaTable.id))
    .limit(limit + 1);
  const hasMore = rows.length > limit;
  const items = (hasMore ? rows.slice(0, limit) : rows).map(({ row }) => toDetail(row));
  const last = rows[limit - 1];
  const nextCursor =
    hasMore && last
      ? Buffer.from(JSON.stringify({ updatedAt: last.cursorTime, id: last.row.id })).toString(
          "base64url",
        )
      : null;
  return { items, nextCursor, hasMore };
}

export const submissionStates: {
  processing: ProcessingStatus[];
  moderation: ModerationStatus[];
  publication: PublicationStatus[];
} = {
  processing: ["AWAITING_UPLOAD", "QUEUED", "PROCESSING", "READY", "FAILED"],
  moderation: ["DRAFT", "PENDING_REVIEW", "APPROVED", "REJECTED"],
  publication: ["UNPUBLISHED", "PUBLISHING", "PUBLISHED", "FAILED", "REMOVING", "REMOVED"],
};

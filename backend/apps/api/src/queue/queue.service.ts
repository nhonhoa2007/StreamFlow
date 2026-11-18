import { randomUUID } from "node:crypto";
import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { TranscodeJobStatusResponse, TranscodeStatus } from "@streamflow/contracts";
import {
  type DatabaseHandle,
  insertMediaTask,
  mediaAssetsTable,
  mediaTable,
  transcodeJobsTable,
} from "@streamflow/database";
import { and, desc, eq } from "drizzle-orm";
import { DATABASE_HANDLE_TOKEN } from "../constants.js";

@Injectable()
export class QueueService {
  constructor(
    @Inject(DATABASE_HANDLE_TOKEN)
    private readonly databaseHandle: DatabaseHandle,
  ) {}

  async enqueueTranscode(
    mediaId: string,
    profileVersion = 1,
  ): Promise<{ jobId: string; status: string }> {
    const db = this.databaseHandle.db;
    const [snapshot] = await db
      .select()
      .from(mediaTable)
      .where(eq(mediaTable.id, mediaId))
      .limit(1);
    if (!snapshot || snapshot.deletedAt) throw new NotFoundException("Media item not found");
    if (snapshot.moderationStatus === "APPROVED" || snapshot.publicationStatus === "PUBLISHED") {
      throw new BadRequestException(
        "Reviewed media is immutable; create a new submission to replace it",
      );
    }
    if (snapshot.processingStatus === "QUEUED" || snapshot.processingStatus === "PROCESSING") {
      if (snapshot.processingRunId)
        return { jobId: snapshot.processingRunId, status: snapshot.processingStatus };
      throw new BadRequestException("Media processing state is inconsistent");
    }
    if (
      snapshot.processingStatus !== "FAILED" ||
      !["DRAFT", "REJECTED"].includes(snapshot.moderationStatus)
    ) {
      throw new BadRequestException(
        "Only failed private-source media can be retried through this endpoint",
      );
    }
    const kind = snapshot.type === "VIDEO" ? "SOURCE_VIDEO" : "SOURCE_AUDIO";
    const [source] = await db
      .select()
      .from(mediaAssetsTable)
      .where(
        and(
          eq(mediaAssetsTable.mediaId, mediaId),
          eq(mediaAssetsTable.kind, kind),
          eq(mediaAssetsTable.storageScope, "PRIVATE"),
        ),
      )
      .limit(1);
    if (!source?.etag || !source.bucket)
      throw new BadRequestException("No verified private source is available for processing");
    const runId = randomUUID();
    const [latest] = await db
      .select({ profileVersion: transcodeJobsTable.profileVersion })
      .from(transcodeJobsTable)
      .where(
        and(
          eq(transcodeJobsTable.mediaId, mediaId),
          eq(transcodeJobsTable.sourceAssetId, source.id),
        ),
      )
      .orderBy(desc(transcodeJobsTable.profileVersion))
      .limit(1);
    const nextProfileVersion = Math.max(profileVersion, (latest?.profileVersion ?? 0) + 1);
    const result = await this.databaseHandle.client.begin(async (tx) => {
      const [locked] = await tx<
        {
          version: number;
          processing_status: string;
          processing_run_id: string | null;
          moderation_status: string;
          deleted_at: Date | null;
        }[]
      >`
        SELECT version, processing_status, processing_run_id, moderation_status, deleted_at FROM media WHERE id = ${mediaId}::uuid FOR UPDATE
      `;
      if (!locked || locked.deleted_at) throw new NotFoundException("Media item not found");
      if (["QUEUED", "PROCESSING"].includes(locked.processing_status) && locked.processing_run_id) {
        return { jobId: locked.processing_run_id, status: locked.processing_status };
      }
      if (
        locked.processing_status !== "FAILED" ||
        !["DRAFT", "REJECTED"].includes(locked.moderation_status)
      ) {
        throw new BadRequestException("Media state changed before retry");
      }
      await tx`UPDATE media_assets SET processing_run_id = ${runId}::uuid, updated_at = now()
        WHERE id = ${source.id}::uuid AND storage_scope = 'PRIVATE' AND etag = ${source.etag}`;
      await tx`INSERT INTO transcode_jobs (id, media_id, source_asset_id, profile_version, media_version, status, progress_percent, attempts)
        VALUES (${runId}::uuid, ${mediaId}::uuid, ${source.id}::uuid, ${nextProfileVersion}, ${locked.version}, 'QUEUED', 0, 0)`;
      await tx`UPDATE media SET processing_status = 'QUEUED', processing_run_id = ${runId}::uuid,
        progress_percent = 0, error_message = NULL, updated_at = now() WHERE id = ${mediaId}::uuid AND version = ${locked.version}`;
      await insertMediaTask(tx, {
        kind: "TRANSCODE",
        mediaId,
        mediaVersion: locked.version,
        runId,
        sourceAssetId: source.id,
      });
      return { jobId: runId, status: "QUEUED" };
    });
    return result;
  }

  async getJobStatus(jobIdentifier: string): Promise<TranscodeJobStatusResponse> {
    const db = this.databaseHandle.db;

    let jobRecord: typeof transcodeJobsTable.$inferSelect | undefined;

    if (jobIdentifier.startsWith("transcode_")) {
      const parts = jobIdentifier.split("_");
      if (parts.length !== 4) {
        throw new BadRequestException("Malformed transcode job ID format");
      }
      const [, mediaId, sourceAssetId, profileVersionStr] = parts;
      const profileVersion = Number(profileVersionStr);
      const [found] = await db
        .select()
        .from(transcodeJobsTable)
        .where(
          and(
            eq(transcodeJobsTable.mediaId, mediaId),
            eq(transcodeJobsTable.sourceAssetId, sourceAssetId),
            eq(transcodeJobsTable.profileVersion, profileVersion),
          ),
        )
        .limit(1);
      jobRecord = found;
    } else {
      const [found] = await db
        .select()
        .from(transcodeJobsTable)
        .where(eq(transcodeJobsTable.id, jobIdentifier))
        .limit(1);
      jobRecord = found;
    }

    if (!jobRecord) {
      throw new NotFoundException(`Transcode job not found: ${jobIdentifier}`);
    }

    return {
      jobId: jobRecord.id,
      status: jobRecord.status as TranscodeStatus,
      progressPercent: jobRecord.progressPercent,
      attempts: jobRecord.attempts,
      errorMessage: jobRecord.errorMessage,
      createdAt: jobRecord.createdAt.toISOString(),
      updatedAt: jobRecord.updatedAt.toISOString(),
    };
  }

  async getJobsForMedia(mediaId: string): Promise<TranscodeJobStatusResponse[]> {
    const db = this.databaseHandle.db;

    const records = await db
      .select()
      .from(transcodeJobsTable)
      .where(eq(transcodeJobsTable.mediaId, mediaId))
      .orderBy(desc(transcodeJobsTable.createdAt));

    return records.map((jobRecord) => ({
      jobId: jobRecord.id,
      status: jobRecord.status as TranscodeStatus,
      progressPercent: jobRecord.progressPercent,
      attempts: jobRecord.attempts,
      errorMessage: jobRecord.errorMessage,
      createdAt: jobRecord.createdAt.toISOString(),
      updatedAt: jobRecord.updatedAt.toISOString(),
    }));
  }
}

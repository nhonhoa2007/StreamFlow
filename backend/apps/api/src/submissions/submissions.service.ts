import { ConflictException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { invalidatePublicMediaCache } from "@streamflow/cache";
import type { Actor, UpdateSubmissionMetadata, VersionedMediaInput } from "@streamflow/contracts";
import {
  type DatabaseHandle,
  SubmissionConflictError,
  findOwnedSubmission,
  insertMediaTask,
  listOwnedSubmissions,
  requestMediaDeletion,
  resubmitSubmission,
  updateSubmissionMetadata,
  usersTable,
} from "@streamflow/database";
import { eq } from "drizzle-orm";
import { CacheService } from "../cache/cache.service.js";
import { DATABASE_HANDLE_TOKEN } from "../constants.js";
import { PreviewService } from "../preview/preview.service.js";

@Injectable()
export class SubmissionsService {
  constructor(
    @Inject(DATABASE_HANDLE_TOKEN) private readonly handle: DatabaseHandle,
    @Inject(PreviewService) private readonly previews: PreviewService,
    @Inject(CacheService) private readonly cacheService: CacheService,
  ) {}

  async list(actor: Actor, query: { cursor?: string; limit: number }) {
    return listOwnedSubmissions(this.handle.db, await this.currentActor(actor), query);
  }

  async get(actor: Actor, mediaId: string) {
    const detail = await findOwnedSubmission(
      this.handle.db,
      await this.currentActor(actor),
      mediaId,
    );
    if (!detail) throw new NotFoundException("Submission not found");
    return detail;
  }

  async update(actor: Actor, mediaId: string, input: UpdateSubmissionMetadata) {
    try {
      return await updateSubmissionMetadata(this.handle.db, await this.currentActor(actor), {
        mediaId,
        ...input,
      });
    } catch (error) {
      if (error instanceof SubmissionConflictError) throw new ConflictException(error.message);
      if (error instanceof Error && error.message === "Submission not found")
        throw new NotFoundException("Submission not found");
      throw error;
    }
  }

  async resubmit(actor: Actor, input: VersionedMediaInput) {
    try {
      return await resubmitSubmission(this.handle.db, await this.currentActor(actor), input);
    } catch (error) {
      if (error instanceof SubmissionConflictError) throw new ConflictException(error.message);
      if (error instanceof Error && error.message === "Submission not found")
        throw new NotFoundException("Submission not found");
      throw error;
    }
  }

  async retryProcessing(actor: Actor, input: VersionedMediaInput) {
    const currentActor = await this.currentActor(actor);
    await this.handle.client.begin(async (tx) => {
      const [row] = await tx<
        {
          id: string;
          owner_id: string | null;
          version: number;
          type: "AUDIO" | "VIDEO";
          processing_status: string;
          moderation_status: string;
          publication_status: string;
          processing_run_id: string | null;
        }[]
      >`
        SELECT id, owner_id, version, type, processing_status, moderation_status, publication_status, processing_run_id
        FROM media WHERE id = ${input.mediaId}::uuid AND deleted_at IS NULL FOR UPDATE
      `;
      if (!row || (currentActor.role !== "ADMIN" && row.owner_id !== currentActor.id))
        throw new NotFoundException("Submission not found");
      if (row.version !== input.expectedVersion)
        throw new ConflictException("Submission version is stale");
      if (
        row.processing_status !== "FAILED" ||
        !row.processing_run_id ||
        row.moderation_status === "APPROVED" ||
        row.publication_status !== "UNPUBLISHED"
      ) {
        throw new ConflictException("Only a failed, unpublished processing run can be retried");
      }
      const [source] = await tx<{ id: string; etag: string | null; bucket: string | null }[]>`
        SELECT asset.id, asset.etag, asset.bucket FROM media_assets asset
        JOIN transcode_jobs job ON job.source_asset_id = asset.id
        WHERE job.id = ${row.processing_run_id}::uuid AND job.media_id = ${row.id}::uuid
          AND asset.media_id = job.media_id AND asset.storage_scope = 'PRIVATE'
          AND asset.kind = ${row.type === "AUDIO" ? "SOURCE_AUDIO" : "SOURCE_VIDEO"}
      `;
      if (!source?.etag || !source.bucket)
        throw new ConflictException(
          "The private source asset is unavailable; upload a replacement",
        );
      await tx`UPDATE media SET processing_status = 'QUEUED', progress_percent = 0, error_message = NULL, updated_at = now()
        WHERE id = ${row.id}::uuid AND version = ${input.expectedVersion}`;
      await tx`UPDATE transcode_jobs SET media_version = ${row.version}, status = 'QUEUED',
        attempts = 0, progress_percent = 0, error_message = NULL, updated_at = now()
        WHERE id = ${row.processing_run_id}::uuid AND media_id = ${row.id}::uuid`;
      await insertMediaTask(tx, {
        kind: "TRANSCODE",
        mediaId: row.id,
        mediaVersion: row.version,
        runId: row.processing_run_id,
        sourceAssetId: source.id,
      });
    });
    return this.get(currentActor, input.mediaId);
  }

  async preview(actor: Actor, mediaId: string, baseUrl: string) {
    return this.previews.issue(await this.currentActor(actor), mediaId, baseUrl);
  }

  async delete(actor: Actor, input: VersionedMediaInput): Promise<void> {
    const currentActor = await this.currentActor(actor);
    try {
      await requestMediaDeletion(this.handle, currentActor, input);
      await invalidatePublicMediaCache(this.cacheService, input.mediaId);
    } catch (error) {
      if (error instanceof SubmissionConflictError) throw new ConflictException(error.message);
      if (error instanceof Error && error.message === "Submission not found")
        throw new NotFoundException("Submission not found");
      throw error;
    }
  }

  private async currentActor(actor: Actor): Promise<Actor> {
    const [user] = await this.handle.db
      .select({ id: usersTable.id, role: usersTable.role })
      .from(usersTable)
      .where(eq(usersTable.id, actor.id))
      .limit(1);
    if (!user) throw new NotFoundException("Submission not found");
    return { id: user.id, role: user.role };
  }
}

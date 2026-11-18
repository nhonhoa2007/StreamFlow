import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { invalidatePublicMediaCache } from "@streamflow/cache";
import type { Actor, AdminCreateMedia, AdminUpdateMedia } from "@streamflow/contracts";
import {
  type DatabaseHandle,
  SubmissionConflictError,
  mediaArtistsTable,
  mediaTable,
  requestMediaDeletion,
} from "@streamflow/database";
import { and, desc, eq, isNull } from "drizzle-orm";
import { CacheService } from "../cache/cache.service.js";
import { DATABASE_HANDLE_TOKEN } from "../constants.js";
import { QueueService } from "../queue/queue.service.js";

@Injectable()
export class AdminService {
  constructor(
    @Inject(DATABASE_HANDLE_TOKEN)
    private readonly databaseHandle: DatabaseHandle,
    @Inject(CacheService)
    private readonly cacheService: CacheService,
    @Inject(QueueService)
    private readonly queueService: QueueService,
  ) {}

  async create(actor: Actor, data: AdminCreateMedia) {
    try {
      return await this.databaseHandle.db.transaction(async (db) => {
        const [media] = await db
          .insert(mediaTable)
          .values({
            ownerId: actor.id,
            type: data.type,
            title: data.title,
            slug: data.slug,
            status: "DRAFT",
            durationMs: data.durationMs,
            albumId: data.albumId,
          })
          .returning();

        if (data.artistIds?.length) {
          await db
            .insert(mediaArtistsTable)
            .values(data.artistIds.map((artist) => ({ ...artist, mediaId: media.id })));
        }
        return media;
      });
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      if (code === "23505") {
        throw new BadRequestException("Media with this slug already exists");
      }
      throw err;
    }
  }

  async list() {
    return this.databaseHandle.db
      .select()
      .from(mediaTable)
      .where(isNull(mediaTable.deletedAt))
      .orderBy(desc(mediaTable.createdAt));
  }

  async update(id: string, data: AdminUpdateMedia) {
    const updated = await this.databaseHandle.db.transaction(async (db) => {
      const [existing] = await db
        .select()
        .from(mediaTable)
        .where(and(eq(mediaTable.id, id), isNull(mediaTable.deletedAt)))
        .limit(1)
        .for("update");

      if (!existing) {
        throw new NotFoundException("Media item not found");
      }
      if (existing.version !== data.expectedVersion)
        throw new ConflictException("Media version is stale");
      if (
        !(["DRAFT", "REJECTED"] as string[]).includes(existing.moderationStatus) ||
        !(["AWAITING_UPLOAD", "FAILED", "READY"] as string[]).includes(existing.processingStatus)
      ) {
        throw new ConflictException("Media metadata is locked while processing or after review");
      }

      if (
        existing.processingRunId &&
        ((data.type !== undefined && data.type !== existing.type) ||
          (data.durationMs !== undefined && data.durationMs !== existing.durationMs))
      ) {
        throw new ConflictException("Media type and duration are set by the verified upload");
      }

      const updateValues: Partial<typeof mediaTable.$inferInsert> = {
        updatedAt: new Date(),
      };

      if (data.type !== undefined) updateValues.type = data.type;
      if (data.title !== undefined) updateValues.title = data.title;
      if (data.slug !== undefined) updateValues.slug = data.slug;
      if (data.durationMs !== undefined) updateValues.durationMs = data.durationMs;
      if (data.albumId !== undefined) updateValues.albumId = data.albumId;

      if (data.status !== undefined) {
        if (data.status === "READY")
          throw new BadRequestException(
            "Media must be approved and published through the review workflow",
          );
        updateValues.status = data.status;
      }
      updateValues.version = existing.version + 1;

      const [updated] = await db
        .update(mediaTable)
        .set(updateValues)
        .where(and(eq(mediaTable.id, id), eq(mediaTable.version, data.expectedVersion)))
        .returning();
      if (!updated) throw new ConflictException("Media version is stale");

      if (data.artistIds) {
        await db.delete(mediaArtistsTable).where(eq(mediaArtistsTable.mediaId, id));
        if (data.artistIds.length) {
          await db
            .insert(mediaArtistsTable)
            .values(data.artistIds.map((artist) => ({ ...artist, mediaId: id })));
        }
      }
      return updated;
    });

    await invalidatePublicMediaCache(this.cacheService, id);
    return updated;
  }

  async delete(actor: Actor, id: string, expectedVersion: number) {
    try {
      await requestMediaDeletion(this.databaseHandle, actor, { mediaId: id, expectedVersion });
    } catch (error) {
      if (error instanceof SubmissionConflictError) throw new ConflictException(error.message);
      if (error instanceof Error && error.message === "Submission not found")
        throw new NotFoundException("Media item not found");
      throw error;
    }
    await invalidatePublicMediaCache(this.cacheService, id);

    return { status: "removal_queued" };
  }

  async triggerTranscode(mediaId: string, profileVersion = 1) {
    return this.queueService.enqueueTranscode(mediaId, profileVersion);
  }

  async getTranscodeJobs(mediaId: string) {
    return this.queueService.getJobsForMedia(mediaId);
  }

  async getTranscodeJobById(jobId: string) {
    return this.queueService.getJobStatus(jobId);
  }
}

import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  GoneException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { ApiEnv } from "@streamflow/config";
import { MAX_UPLOAD_BYTES } from "@streamflow/contracts";
import type {
  Actor,
  CompleteUploadResponse,
  InitUploadRequest,
  InitUploadResponse,
  UploadSessionDetail,
} from "@streamflow/contracts";
import {
  type DatabaseHandle,
  UploadQuotaExceededError,
  chargeUploadReservation,
  cleanupExpiredUploadSessions,
  findUploadSessionById,
  insertMediaTask,
  mediaAssetsTable,
  mediaTable,
  reserveUploadQuota,
  terminateUploadSession,
} from "@streamflow/database";
import { eq } from "drizzle-orm";
import { API_CONFIG_TOKEN, DATABASE_HANDLE_TOKEN } from "../constants.js";
import { StorageService } from "../storage/storage.service.js";

const UPLOAD_URL_TTL_SECONDS = 900;

function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

@Injectable()
export class UploadService {
  constructor(
    @Inject(DATABASE_HANDLE_TOKEN) private readonly databaseHandle: DatabaseHandle,
    @Inject(StorageService) private readonly storageService: StorageService,
    @Inject(API_CONFIG_TOKEN) private readonly config: ApiEnv,
  ) {}

  getLimits() {
    return {
      maxAudioBytes: Math.min(MAX_UPLOAD_BYTES, this.config.UPLOAD_MAX_AUDIO_BYTES),
      maxVideoBytes: Math.min(MAX_UPLOAD_BYTES, this.config.UPLOAD_MAX_VIDEO_BYTES),
    };
  }

  async init(actor: Actor, data: InitUploadRequest): Promise<InitUploadResponse> {
    const { maxAudioBytes, maxVideoBytes } = this.getLimits();
    const typeLimit = data.type === "VIDEO" ? maxVideoBytes : maxAudioBytes;
    if (data.expectedSize > typeLimit)
      throw new BadRequestException(
        `File exceeds the ${data.type.toLowerCase()} upload size limit`,
      );
    if (
      (data.type === "VIDEO" && !data.mimeType.startsWith("video/")) ||
      (data.type === "AUDIO" && !data.mimeType.startsWith("audio/"))
    ) {
      throw new BadRequestException("Declared media type does not match the file type");
    }

    const mediaId = randomUUID();
    const uploadId = randomUUID();
    const slug = `${slugify(data.title) || "media"}-${mediaId.slice(0, 8)}`;
    const objectKey = this.storageService.generateObjectKey(mediaId, data.filename);
    const expiresAt = new Date(Date.now() + UPLOAD_URL_TTL_SECONDS * 1000);
    const { presignedUrl } = await this.storageService.generatePresignedUploadUrl(
      objectKey,
      data.mimeType,
      UPLOAD_URL_TTL_SECONDS,
      data.expectedSize,
    );

    try {
      await this.databaseHandle.client.begin(async (tx) => {
        const now = new Date();
        const nowIso = now.toISOString();
        await tx`
          INSERT INTO media (id, owner_id, type, title, slug, description, status,
            processing_status, moderation_status, publication_status, version, created_at, updated_at)
          VALUES (${mediaId}::uuid, ${actor.id}::uuid, ${data.type}, ${data.title}, ${slug},
            ${data.description ?? null}, 'DRAFT', 'AWAITING_UPLOAD', 'DRAFT', 'UNPUBLISHED', 1, ${nowIso}, ${nowIso})
        `;
        await tx`
          INSERT INTO upload_sessions
            (id, user_id, media_id, object_key, filename, mime_type, expected_size, status, expires_at)
          VALUES (${uploadId}::uuid, ${actor.id}::uuid, ${mediaId}::uuid, ${objectKey}, ${data.filename},
            ${data.mimeType}, ${data.expectedSize}::bigint, 'UPLOADING', ${expiresAt.toISOString()})
        `;
        await reserveUploadQuota(tx, {
          userId: actor.id,
          sessionId: uploadId,
          expectedSize: data.expectedSize,
          mediaType: data.type,
          now,
          maxUnfinished: this.config.UPLOAD_MAX_ACTIVE_PER_USER,
          maxDailyBytes: this.config.UPLOAD_MAX_DAILY_BYTES,
        });
      });
    } catch (error) {
      if (error instanceof UploadQuotaExceededError) throw new BadRequestException(error.message);
      throw error;
    }

    return {
      uploadId,
      mediaId,
      objectKey,
      presignedUrl,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async complete(actor: Actor, uploadId: string): Promise<CompleteUploadResponse> {
    const db = this.databaseHandle.db;
    const session = await findUploadSessionById(db, uploadId);
    if (!session || (actor.role !== "ADMIN" && session.userId !== actor.id)) {
      throw new NotFoundException("Upload session not found");
    }

    if (session.status === "UPLOADED") return this.completedResponse(session.id, session.mediaId);
    if (session.status === "EXPIRED" || session.expiresAt.getTime() <= Date.now()) {
      await this.expireSession(session.id);
      throw new GoneException("Upload session has expired");
    }
    if (session.status !== "UPLOADING")
      throw new BadRequestException("Upload session cannot be completed");
    const mediaId = session.mediaId;
    if (!mediaId) throw new BadRequestException("Upload session is not linked to a media item");

    let verified: Awaited<ReturnType<StorageService["verifyObjectExists"]>>;
    try {
      verified = await this.storageService.verifyObjectExists(session.objectKey);
    } catch {
      throw new ServiceUnavailableException(
        "Private object storage could not verify the upload; retry completion",
      );
    }
    if (!verified.exists)
      throw new BadRequestException("Uploaded file was not found in private storage");
    if (verified.sizeBytes !== Number(session.expectedSize)) {
      await this.failSession(
        session.id,
        mediaId,
        "Uploaded file size does not match the reservation",
      );
      throw new BadRequestException("Uploaded file size does not match the declared size");
    }
    if (verified.mimeType.split(";")[0].trim().toLowerCase() !== session.mimeType) {
      await this.failSession(
        session.id,
        mediaId,
        "Uploaded content type does not match the declaration",
      );
      throw new BadRequestException("Uploaded file type does not match the declaration");
    }

    const runId = randomUUID();
    const result = await this.databaseHandle.client.begin(async (tx) => {
      const [media] = await tx<
        {
          owner_id: string | null;
          type: "AUDIO" | "VIDEO";
          version: number;
          deleted_at: Date | null;
          processing_status: string;
        }[]
      >`
        SELECT owner_id, type, version, deleted_at, processing_status FROM media WHERE id = ${mediaId}::uuid FOR UPDATE
      `;
      if (
        !media ||
        media.deleted_at ||
        media.owner_id !== session.userId ||
        media.type !== (session.mimeType.startsWith("video/") ? "VIDEO" : "AUDIO")
      ) {
        throw new BadRequestException("Upload session media metadata is invalid");
      }

      const [locked] = await tx<
        {
          user_id: string;
          media_id: string | null;
          object_key: string;
          mime_type: string;
          expected_size: number;
          status: string;
          expires_at: Date;
        }[]
      >`
        SELECT user_id, media_id, object_key, mime_type, expected_size, status, expires_at
        FROM upload_sessions WHERE id = ${session.id}::uuid FOR UPDATE
      `;
      if (!locked || (actor.role !== "ADMIN" && locked.user_id !== actor.id))
        throw new NotFoundException("Upload session not found");
      if (locked.status === "UPLOADED") return { idempotent: true, mediaId };
      if (locked.status === "EXPIRED" || new Date(locked.expires_at).getTime() <= Date.now())
        throw new GoneException("Upload session has expired");
      if (locked.status !== "UPLOADING" || media.processing_status !== "AWAITING_UPLOAD")
        throw new BadRequestException("Upload session cannot be completed");
      if (
        locked.media_id !== mediaId ||
        locked.mime_type !== session.mimeType ||
        locked.object_key !== session.objectKey ||
        Number(locked.expected_size) !== verified.sizeBytes
      ) {
        throw new BadRequestException("Upload session metadata changed; restart this upload");
      }

      const assetId = randomUUID();
      const kind = locked.mime_type.startsWith("video/") ? "SOURCE_VIDEO" : "SOURCE_AUDIO";
      await tx`
        INSERT INTO media_assets
          (id, media_id, kind, storage_scope, bucket, processing_run_id, etag, object_key,
           size_bytes, mime_type, checksum, created_at, updated_at)
        VALUES (${assetId}::uuid, ${mediaId}::uuid, ${kind}, 'PRIVATE',
          ${this.storageService.getPrivateBucketName()}, ${runId}::uuid, ${verified.etag},
          ${locked.object_key}, ${verified.sizeBytes}::bigint, ${locked.mime_type}, NULL, now(), now())
      `;
      await tx`
        INSERT INTO transcode_jobs (id, media_id, source_asset_id, profile_version, media_version, status)
        VALUES (${runId}::uuid, ${mediaId}::uuid, ${assetId}::uuid, 1, ${media.version}, 'QUEUED')
      `;
      await tx`
        UPDATE media SET processing_status = 'QUEUED', processing_run_id = ${runId}::uuid,
          progress_percent = 0, error_message = NULL, submitted_at = now(), updated_at = now()
        WHERE id = ${mediaId}::uuid AND version = ${media.version}
      `;
      await tx`
        UPDATE upload_sessions SET status = 'UPLOADED', updated_at = now()
        WHERE id = ${session.id}::uuid AND status = 'UPLOADING'
      `;
      await chargeUploadReservation(tx, session.id);
      await insertMediaTask(tx, {
        kind: "TRANSCODE",
        mediaId,
        mediaVersion: media.version,
        runId,
        sourceAssetId: assetId,
      });
      return { idempotent: false, mediaId, assetId, runId };
    });
    if (!result.mediaId)
      throw new BadRequestException("Upload session is not linked to a media item");
    if (result.idempotent) return this.completedResponse(session.id, result.mediaId);
    if (!result.assetId || !result.runId)
      throw new Error("Completed upload is missing its processing identifiers");
    return {
      status: "UPLOADED",
      mediaId: result.mediaId,
      assetId: result.assetId,
      objectKey: session.objectKey,
      sizeBytes: verified.sizeBytes,
      processingStatus: "QUEUED",
      processingRunId: result.runId,
    };
  }

  async getSession(actor: Actor, uploadId: string): Promise<UploadSessionDetail> {
    const session = await findUploadSessionById(this.databaseHandle.db, uploadId);
    if (!session || (actor.role !== "ADMIN" && session.userId !== actor.id)) {
      throw new NotFoundException("Upload session not found");
    }
    return {
      id: session.id,
      userId: session.userId,
      mediaId: session.mediaId,
      objectKey: session.objectKey,
      filename: session.filename,
      mimeType: session.mimeType,
      expectedSize: Number(session.expectedSize),
      status: session.status,
      expiresAt: session.expiresAt.toISOString(),
      createdAt: session.createdAt.toISOString(),
      updatedAt: session.updatedAt.toISOString(),
    };
  }

  async cleanupExpired(): Promise<{ expiredCount: number }> {
    const expiredCount = await cleanupExpiredUploadSessions(this.databaseHandle);
    return { expiredCount };
  }

  private async completedResponse(
    uploadId: string,
    mediaId: string | null,
  ): Promise<CompleteUploadResponse> {
    if (!mediaId) throw new BadRequestException("Upload session is not linked to a media item");
    const session = await findUploadSessionById(this.databaseHandle.db, uploadId);
    if (!session) throw new NotFoundException("Upload session not found");
    const [source] = await this.databaseHandle.db
      .select()
      .from(mediaAssetsTable)
      .where(eq(mediaAssetsTable.objectKey, session.objectKey))
      .limit(1);
    const [media] = await this.databaseHandle.db
      .select({
        processingStatus: mediaTable.processingStatus,
        processingRunId: mediaTable.processingRunId,
      })
      .from(mediaTable)
      .where(eq(mediaTable.id, mediaId))
      .limit(1);
    if (!source || !media?.processingRunId)
      throw new BadRequestException(
        `Completed upload ${uploadId} has no persisted processing task`,
      );
    return {
      status: "ALREADY_COMPLETED",
      mediaId,
      assetId: source.id,
      objectKey: source.objectKey,
      sizeBytes: Number(source.sizeBytes),
      processingStatus:
        media.processingStatus === "AWAITING_UPLOAD" ? "QUEUED" : media.processingStatus,
      processingRunId: media.processingRunId,
    };
  }

  private async expireSession(sessionId: string): Promise<void> {
    await this.databaseHandle.client.begin(async (tx) => {
      await terminateUploadSession(tx, sessionId, "EXPIRED");
    });
  }

  private async failSession(sessionId: string, mediaId: string, reason: string): Promise<void> {
    await this.databaseHandle.client.begin(async (tx) => {
      await tx`SELECT id FROM media WHERE id = ${mediaId}::uuid FOR UPDATE`;
      const session = await terminateUploadSession(tx, sessionId, "FAILED");
      if (session?.mediaId) {
        await tx`UPDATE media SET processing_status = 'FAILED', error_message = ${reason}, updated_at = now()
          WHERE id = ${session.mediaId}::uuid`;
      }
    });
  }
}

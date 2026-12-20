import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import { LOCAL_PUBLIC_MEDIA_BUCKET } from "@streamflow/config";
import type {
  PlaybackManifestResponse,
  ProgressResponse,
  RenditionProfile,
  StartPlaybackResponse,
  UpdateProgress,
} from "@streamflow/contracts";
import {
  type DatabaseHandle,
  mediaAssetsTable,
  mediaTable,
  playableAssetExists,
  publicMediaPredicate,
  recordPlaybackReturn,
  startPlaybackSession,
  updatePlaybackProgressMonotonic,
} from "@streamflow/database";
import { and, eq, sql } from "drizzle-orm";
import { API_CONFIG_TOKEN, DATABASE_HANDLE_TOKEN } from "../constants.js";
import { recommendationRetentionKey } from "../discovery/discovery-token.js";
import type { StorageConfig } from "../storage/storage.service.js";

@Injectable()
export class PlaybackService {
  constructor(
    @Inject(DATABASE_HANDLE_TOKEN)
    private readonly databaseHandle: DatabaseHandle,
    @Inject(API_CONFIG_TOKEN)
    private readonly config: StorageConfig & { JWT_SECRET: string },
  ) {}

  private buildAssetUrl(objectKey: string): string {
    if (this.config.STORAGE_PUBLIC_URL) {
      return `${this.config.STORAGE_PUBLIC_URL}/${objectKey}`;
    }
    const endpoint =
      this.config.STORAGE_PUBLIC_ENDPOINT ||
      this.config.STORAGE_ENDPOINT ||
      "http://127.0.0.1:9000";
    const bucket = this.config.STORAGE_BUCKET_NAME || LOCAL_PUBLIC_MEDIA_BUCKET;
    return `${endpoint}/${bucket}/${objectKey}`;
  }

  async start(userId: string, mediaId: string): Promise<StartPlaybackResponse> {
    const [media] = await this.databaseHandle.db
      .select({ id: mediaTable.id })
      .from(mediaTable)
      .where(and(eq(mediaTable.id, mediaId), publicMediaPredicate(), playableAssetExists()))
      .limit(1);
    if (!media) throw new NotFoundException("Media item not found or not ready for playback");
    const res = await startPlaybackSession(this.databaseHandle.db, userId, mediaId);
    return {
      sessionId: res.sessionId,
      mediaId,
      positionMs: res.positionMs,
    };
  }

  async updateProgress(
    sessionId: string,
    userId: string,
    data: UpdateProgress,
  ): Promise<ProgressResponse> {
    try {
      return await updatePlaybackProgressMonotonic(
        this.databaseHandle.client,
        sessionId,
        userId,
        data.sequence,
        data.positionMs,
        data.watchedMs ?? 0,
      );
    } catch (err: unknown) {
      const msg = (err as Error)?.message;
      if (msg === "SESSION_NOT_FOUND") {
        throw new NotFoundException("Playback session not found");
      }
      throw err;
    }
  }

  async confirmPlaying(sessionId: string, userId: string): Promise<{ recorded: boolean }> {
    try {
      return await this.databaseHandle.client.begin(async (tx) => {
        const sessions = await tx<{ id: string }[]>`
          SELECT session.id
          FROM playback_sessions AS session
          INNER JOIN media AS media ON media.id = session.media_id
          INNER JOIN media_assets AS asset ON asset.media_id = media.id
            AND asset.storage_scope = 'PUBLIC'
            AND asset.kind = 'HLS_PLAYLIST'
            AND asset.object_key LIKE '%/master.m3u8'
            AND asset.processing_run_id IS NOT DISTINCT FROM media.processing_run_id
          WHERE session.id = ${sessionId}::uuid
            AND session.user_id = ${userId}::uuid
            AND media.deleted_at IS NULL
            AND media.processing_status = 'READY'
            AND media.moderation_status = 'APPROVED'
            AND media.publication_status = 'PUBLISHED'
          LIMIT 1
          FOR SHARE OF session, media, asset
        `;
        if (sessions.length === 0) throw new Error("SESSION_NOT_FOUND");
        return recordPlaybackReturn(tx, {
          retentionKey: recommendationRetentionKey(this.config.JWT_SECRET, userId),
          observedAt: new Date(),
        });
      });
    } catch (error: unknown) {
      if (error instanceof Error && error.message === "SESSION_NOT_FOUND") {
        throw new NotFoundException("Playback session not found");
      }
      throw error;
    }
  }

  async getManifest(mediaId: string): Promise<PlaybackManifestResponse> {
    const db = this.databaseHandle.db;

    // Check media exists and is READY
    const [media] = await db
      .select()
      .from(mediaTable)
      .where(and(eq(mediaTable.id, mediaId), publicMediaPredicate()))
      .limit(1);

    if (!media) {
      throw new NotFoundException("Media item not found or not ready for playback");
    }

    // Fetch assets for this media
    const assets = await db
      .select()
      .from(mediaAssetsTable)
      .where(
        and(
          eq(mediaAssetsTable.mediaId, mediaId),
          eq(mediaAssetsTable.storageScope, "PUBLIC"),
          sql`${mediaAssetsTable.processingRunId} is not distinct from ${media.processingRunId}::uuid`,
        ),
      );

    const masterAsset = assets.find(
      (a) => a.kind === "HLS_PLAYLIST" && a.objectKey.endsWith("/master.m3u8"),
    );

    if (!masterAsset || masterAsset.storageScope !== "PUBLIC") {
      throw new NotFoundException("Published playback assets are unavailable");
    }
    const masterPlaylistUrl = this.buildAssetUrl(masterAsset.objectKey);

    if (media.type === "AUDIO") {
      return {
        mediaId: media.id,
        type: "AUDIO",
        title: media.title,
        masterPlaylistUrl,
      };
    }

    const thumbnailAsset = assets.find(
      (a) => a.kind === "THUMBNAIL" && a.storageScope === "PUBLIC",
    );
    const thumbnailUrl = thumbnailAsset ? this.buildAssetUrl(thumbnailAsset.objectKey) : undefined;

    const variantAssets = assets.filter(
      (a) =>
        a.kind === "HLS_PLAYLIST" &&
        a.storageScope === "PUBLIC" &&
        !a.objectKey.endsWith("/master.m3u8"),
    );

    const renditions: RenditionProfile[] = variantAssets.map((va) => {
      const filename = va.objectKey.split("/").pop() || "";
      const name = filename.replace(".m3u8", "");
      let width = 1280;
      let height = 720;
      let videoBitrateKbps = 2200;
      let audioBitrateKbps = 128;

      if (name === "1080p") {
        width = 1920;
        height = 1080;
        videoBitrateKbps = 4500;
        audioBitrateKbps = 192;
      } else if (name === "360p") {
        width = 640;
        height = 360;
        videoBitrateKbps = 800;
        audioBitrateKbps = 96;
      }

      return {
        name,
        width,
        height,
        videoBitrateKbps,
        audioBitrateKbps,
        playlistKey: va.objectKey,
      };
    });

    return {
      mediaId: media.id,
      type: "VIDEO",
      title: media.title,
      masterPlaylistUrl,
      thumbnailUrl,
      renditions,
    };
  }

  async getThumbnail(
    mediaId: string,
  ): Promise<{ mediaId: string; objectKey: string; thumbnailUrl: string }> {
    const db = this.databaseHandle.db;

    const [thumb] = await db
      .select()
      .from(mediaAssetsTable)
      .innerJoin(mediaTable, eq(mediaAssetsTable.mediaId, mediaTable.id))
      .where(
        and(
          eq(mediaAssetsTable.mediaId, mediaId),
          eq(mediaAssetsTable.kind, "THUMBNAIL"),
          eq(mediaAssetsTable.storageScope, "PUBLIC"),
          sql`${mediaAssetsTable.processingRunId} is not distinct from ${mediaTable.processingRunId}`,
          publicMediaPredicate(),
        ),
      )
      .limit(1);

    if (!thumb) {
      throw new NotFoundException("Thumbnail not found for this media");
    }

    const asset = thumb.media_assets;

    return {
      mediaId,
      objectKey: asset.objectKey,
      thumbnailUrl: this.buildAssetUrl(asset.objectKey),
    };
  }
}

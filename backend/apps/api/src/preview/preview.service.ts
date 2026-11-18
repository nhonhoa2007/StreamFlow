import { Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { Actor, PlaybackManifestResponse, PreviewResponse } from "@streamflow/contracts";
import { PreviewResponseSchema } from "@streamflow/contracts";
import {
  type DatabaseHandle,
  mediaAssetsTable,
  mediaTable,
  usersTable,
} from "@streamflow/database";
import { assertSafeRelativePath } from "@streamflow/storage";
import { and, eq } from "drizzle-orm";
import jwt from "jsonwebtoken";
import { API_CONFIG_TOKEN, DATABASE_HANDLE_TOKEN } from "../constants.js";
import { StorageService } from "../storage/storage.service.js";

type PreviewClaims = jwt.JwtPayload & {
  purpose: "media-preview";
  sub: string;
  mediaId: string;
  mediaVersion: number;
  runId: string;
};

@Injectable()
export class PreviewService {
  constructor(
    @Inject(DATABASE_HANDLE_TOKEN) private readonly handle: DatabaseHandle,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(API_CONFIG_TOKEN)
    private readonly config: {
      JWT_SECRET: string;
      API_PUBLIC_ORIGIN?: string;
      PRIVATE_PREVIEW_TTL_SECONDS: number;
      STORAGE_PRIVATE_BUCKET_NAME: string;
    },
  ) {}

  async issue(actor: Actor, mediaId: string, baseUrl: string): Promise<PreviewResponse> {
    const [user] = await this.handle.db
      .select()
      .from(usersTable)
      .where(eq(usersTable.id, actor.id))
      .limit(1);
    if (!user || user.role !== actor.role) throw new NotFoundException("Preview is unavailable");
    const [media] = await this.handle.db
      .select()
      .from(mediaTable)
      .where(and(eq(mediaTable.id, mediaId), eq(mediaTable.processingStatus, "READY")))
      .limit(1);
    if (
      !media ||
      media.deletedAt ||
      (user.role !== "ADMIN" && media.ownerId !== user.id) ||
      !media.processingRunId
    ) {
      throw new NotFoundException("Preview is unavailable");
    }
    const assets = await this.handle.db
      .select()
      .from(mediaAssetsTable)
      .where(
        and(
          eq(mediaAssetsTable.mediaId, media.id),
          eq(mediaAssetsTable.processingRunId, media.processingRunId),
          eq(mediaAssetsTable.storageScope, "PRIVATE"),
        ),
      );
    const derivatives = assets.filter(
      (asset) =>
        asset.kind === "HLS_PLAYLIST" || asset.kind === "HLS_SEGMENT" || asset.kind === "THUMBNAIL",
    );
    const master = derivatives.find(
      (asset) => asset.kind === "HLS_PLAYLIST" && asset.objectKey.endsWith("/master.m3u8"),
    );
    if (!master) throw new NotFoundException("Preview is unavailable");

    const token = jwt.sign(
      {
        purpose: "media-preview",
        mediaId: media.id,
        mediaVersion: media.version,
        runId: media.processingRunId,
      },
      this.config.JWT_SECRET,
      {
        subject: user.id,
        audience: "streamflow-private-preview",
        issuer: "streamflow-api",
        expiresIn: this.config.PRIVATE_PREVIEW_TTL_SECONDS,
      },
    );
    const urlRoot = `${(this.config.API_PUBLIC_ORIGIN ?? baseUrl).replace(/\/$/, "")}/v1/preview/${encodeURIComponent(token)}`;
    const poster = derivatives.find((asset) => asset.kind === "THUMBNAIL");
    const manifest: PlaybackManifestResponse =
      media.type === "AUDIO"
        ? {
            mediaId: media.id,
            type: "AUDIO",
            title: media.title,
            masterPlaylistUrl: `${urlRoot}/${master.objectKey.slice(`processed/${media.id}/${media.processingRunId}/`.length)}`,
          }
        : {
            mediaId: media.id,
            type: "VIDEO",
            title: media.title,
            masterPlaylistUrl: `${urlRoot}/${master.objectKey.slice(`processed/${media.id}/${media.processingRunId}/`.length)}`,
            ...(poster
              ? {
                  thumbnailUrl: `${urlRoot}/${poster.objectKey.slice(`processed/${media.id}/${media.processingRunId}/`.length)}`,
                }
              : {}),
            renditions: [],
          };
    return PreviewResponseSchema.parse({
      manifest,
      expiresAt: new Date(
        Date.now() + this.config.PRIVATE_PREVIEW_TTL_SECONDS * 1000,
      ).toISOString(),
    });
  }

  async read(capability: string, rawPath: string, range?: string) {
    const { actorId, mediaId, mediaVersion, runId } = this.verifyCapability(capability);
    const relativePath = this.safePath(rawPath);
    const [user] = await this.handle.db
      .select()
      .from(usersTable)
      .where(eq(usersTable.id, actorId))
      .limit(1);
    const [media] = await this.handle.db
      .select()
      .from(mediaTable)
      .where(eq(mediaTable.id, mediaId))
      .limit(1);
    if (
      !user ||
      !media ||
      media.deletedAt ||
      media.version !== mediaVersion ||
      media.processingRunId !== runId ||
      media.processingStatus !== "READY"
    ) {
      throw new NotFoundException("Preview is unavailable");
    }
    if (user.role !== "ADMIN" && media.ownerId !== user.id)
      throw new NotFoundException("Preview is unavailable");
    const prefix = `processed/${mediaId}/${runId}/`;
    const objectKey = `${prefix}${relativePath}`;
    const [asset] = await this.handle.db
      .select()
      .from(mediaAssetsTable)
      .where(
        and(
          eq(mediaAssetsTable.mediaId, mediaId),
          eq(mediaAssetsTable.processingRunId, runId),
          eq(mediaAssetsTable.storageScope, "PRIVATE"),
          eq(mediaAssetsTable.objectKey, objectKey),
        ),
      )
      .limit(1);
    if (!asset || !["HLS_PLAYLIST", "HLS_SEGMENT", "THUMBNAIL"].includes(asset.kind)) {
      throw new NotFoundException("Preview is unavailable");
    }
    return this.storage.readDerivative("PRIVATE", asset.objectKey, range);
  }

  async head(capability: string, rawPath: string) {
    const { actorId, mediaId, mediaVersion, runId } = this.verifyCapability(capability);
    const relativePath = this.safePath(rawPath);
    const [user] = await this.handle.db
      .select()
      .from(usersTable)
      .where(eq(usersTable.id, actorId))
      .limit(1);
    const [media] = await this.handle.db
      .select()
      .from(mediaTable)
      .where(eq(mediaTable.id, mediaId))
      .limit(1);
    if (
      !user ||
      !media ||
      media.deletedAt ||
      media.version !== mediaVersion ||
      media.processingRunId !== runId ||
      media.processingStatus !== "READY" ||
      (user.role !== "ADMIN" && media.ownerId !== user.id)
    ) {
      throw new NotFoundException("Preview is unavailable");
    }
    const key = `processed/${mediaId}/${runId}/${relativePath}`;
    const [asset] = await this.handle.db
      .select()
      .from(mediaAssetsTable)
      .where(
        and(
          eq(mediaAssetsTable.mediaId, mediaId),
          eq(mediaAssetsTable.processingRunId, runId),
          eq(mediaAssetsTable.storageScope, "PRIVATE"),
          eq(mediaAssetsTable.objectKey, key),
        ),
      )
      .limit(1);
    if (!asset || !["HLS_PLAYLIST", "HLS_SEGMENT", "THUMBNAIL"].includes(asset.kind))
      throw new NotFoundException("Preview is unavailable");
    const metadata = await this.storage.headDerivative("PRIVATE", key);
    if (!metadata) throw new NotFoundException("Preview is unavailable");
    return metadata;
  }

  private verifyCapability(token: string) {
    try {
      const claims = jwt.verify(token, this.config.JWT_SECRET, {
        audience: "streamflow-private-preview",
        issuer: "streamflow-api",
      }) as PreviewClaims;
      if (
        claims.purpose !== "media-preview" ||
        !claims.sub ||
        !claims.mediaId ||
        !claims.runId ||
        !Number.isInteger(claims.mediaVersion)
      ) {
        throw new Error("Invalid capability claims");
      }
      return {
        actorId: claims.sub,
        mediaId: claims.mediaId,
        mediaVersion: claims.mediaVersion,
        runId: claims.runId,
      };
    } catch {
      throw new NotFoundException("Preview is unavailable");
    }
  }

  private safePath(rawPath: string): string {
    try {
      return assertSafeRelativePath(rawPath);
    } catch {
      throw new NotFoundException("Preview is unavailable");
    }
  }
}

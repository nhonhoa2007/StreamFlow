import {
  AdminMediaRecordSchema,
  CreatorAnalyticsResponseSchema,
  CreatorNotificationListSchema,
  MediaTypeSchema,
  PlaylistItemDetailSchema,
  VersionedMediaInputSchema,
} from "@streamflow/contracts";
import { z } from "zod";

export * from "@streamflow/contracts";

// Database Date values have already been serialized to strings on the wire.
// A nullable union of Date|string otherwise produces an invalid OpenAPI 3 schema.
export const AdminMediaResponse = AdminMediaRecordSchema.extend({
  createdAt: z.string(),
  updatedAt: z.string(),
  publishedAt: z.string().nullable().optional(),
});
export { CreatorNotificationListSchema };
export { CreatorAnalyticsResponseSchema };
export const AdminMediaListResponse = AdminMediaResponse.array();

// Wire shapes for endpoints that do not have a shared response/query contract.
export const VersionBody = VersionedMediaInputSchema.omit({ mediaId: true });
export const StatusOk = z.object({ status: z.literal("ok") });
export const PlaybackPlayingRequestSchema = z.object({}).strict();
export const PlaybackPlayingResponseSchema = z.object({ recorded: z.boolean() }).strict();
export const Deleted = z.object({ status: z.literal("deleted") });
export const RemovalQueued = z.object({ status: z.literal("removal_queued") });
export const FavoriteResult = StatusOk.extend({ favorited: z.boolean() });
export const PlaylistItem = PlaylistItemDetailSchema.omit({ media: true }).extend({
  playlistId: z.string().uuid(),
});
export const PlaylistReordered = z.object({ newVersion: z.number().int().positive() });
export const TranscodeQueued = z.object({ jobId: z.string(), status: z.string() });
export const UploadCleanup = z.object({ expiredCount: z.number().int().nonnegative() });
export const Thumbnail = z.object({
  mediaId: z.string().uuid(),
  objectKey: z.string(),
  thumbnailUrl: z.string().url(),
});
export const SubmissionQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export const ReviewQuery = SubmissionQuery.extend({ type: MediaTypeSchema.optional() });
export const KkphimPageQuery = z.object({
  page: z.coerce.number().int().min(1).max(10000).default(1),
});
export const KkphimSearchQuery = KkphimPageQuery.extend({ q: z.string().min(1).max(200) });
export const Liveness = z.object({ status: z.literal("ok"), uptime: z.number() });
export const Readiness = z.object({ status: z.literal("ready"), db: z.literal("connected") });
export const Degraded = z.object({ status: z.literal("degraded"), db: z.literal("disconnected") });
export const CpuBlock = z.object({ status: z.literal("blocked"), durationMs: z.number() });
export const AdminExperiment = z.object({ status: z.literal("admin-ok") });

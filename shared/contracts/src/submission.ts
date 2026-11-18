import { z } from "zod";
import { MediaTypeSchema } from "./media.js";
import { PlaybackManifestResponseSchema } from "./pipeline.js";

export const ProcessingStatusSchema = z.enum([
  "AWAITING_UPLOAD",
  "QUEUED",
  "PROCESSING",
  "READY",
  "FAILED",
]);
export type ProcessingStatus = z.infer<typeof ProcessingStatusSchema>;

export const ModerationStatusSchema = z.enum(["DRAFT", "PENDING_REVIEW", "APPROVED", "REJECTED"]);
export type ModerationStatus = z.infer<typeof ModerationStatusSchema>;

export const PublicationStatusSchema = z.enum([
  "UNPUBLISHED",
  "PUBLISHING",
  "PUBLISHED",
  "FAILED",
  "REMOVING",
  "REMOVED",
]);
export type PublicationStatus = z.infer<typeof PublicationStatusSchema>;

export const ActorSchema = z.object({
  id: z.string().uuid(),
  role: z.enum(["USER", "ADMIN"]),
});
export type Actor = z.infer<typeof ActorSchema>;

export const VersionedMediaInputSchema = z.object({
  mediaId: z.string().uuid(),
  expectedVersion: z.number().int().positive(),
});
export type VersionedMediaInput = z.infer<typeof VersionedMediaInputSchema>;

export const UpdateSubmissionMetadataSchema = z
  .object({
    expectedVersion: z.number().int().positive(),
    title: z.string().trim().min(1).max(255).optional(),
    description: z.string().max(5000).nullable().optional(),
  })
  .refine((value) => value.title !== undefined || value.description !== undefined, {
    message: "At least one metadata field must be changed",
  });
export type UpdateSubmissionMetadata = z.infer<typeof UpdateSubmissionMetadataSchema>;

export const RejectReviewSchema = VersionedMediaInputSchema.extend({
  reason: z.string().trim().min(1).max(5000),
});
export type RejectReview = z.infer<typeof RejectReviewSchema>;

export const SubmissionDetailSchema = z.object({
  id: z.string().uuid(),
  type: MediaTypeSchema,
  title: z.string().min(1).max(255),
  description: z.string().nullable(),
  ownerId: z.string().uuid().nullable(),
  ownerEmail: z.string().email().nullable().optional(),
  version: z.number().int().positive(),
  processingStatus: ProcessingStatusSchema,
  moderationStatus: ModerationStatusSchema,
  publicationStatus: PublicationStatusSchema,
  progressPercent: z.number().int().min(0).max(100),
  errorMessage: z.string().nullable(),
  rejectionReason: z.string().nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  submittedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  processingRunId: z.string().uuid().nullable(),
});
export type SubmissionDetail = z.infer<typeof SubmissionDetailSchema>;

export const SubmissionPageSchema = z.object({
  items: z.array(SubmissionDetailSchema),
  nextCursor: z.string().nullable(),
  hasMore: z.boolean(),
});
export type SubmissionPage = z.infer<typeof SubmissionPageSchema>;

export const PreviewResponseSchema = z.object({
  manifest: PlaybackManifestResponseSchema,
  expiresAt: z.string().datetime(),
});
export type PreviewResponse = z.infer<typeof PreviewResponseSchema>;

export const DerivativeObjectSchema = z.object({
  kind: z.enum(["HLS_PLAYLIST", "HLS_SEGMENT", "THUMBNAIL"]),
  relativePath: z.string().min(1),
  contentType: z.string().min(1),
  sizeBytes: z.number().int().positive(),
});
export type DerivativeObject = z.infer<typeof DerivativeObjectSchema>;

export const SourceSnapshotSchema = z.object({
  assetId: z.string().uuid(),
  mediaId: z.string().uuid(),
  bucket: z.string().min(1),
  key: z.string().min(1),
  etag: z.string().min(1),
  sizeBytes: z.number().int().positive(),
  mimeType: z.string().min(1),
  mediaVersion: z.number().int().positive(),
});
export type SourceSnapshot = z.infer<typeof SourceSnapshotSchema>;

export const MediaTaskKindSchema = z.enum(["TRANSCODE", "PUBLISH", "DELETE", "INVALIDATE_CACHE"]);
export type MediaTaskKind = z.infer<typeof MediaTaskKindSchema>;

export const MediaTaskPayloadSchema = z
  .discriminatedUnion("kind", [
    z.object({
      kind: z.literal("TRANSCODE"),
      mediaId: z.string().uuid(),
      mediaVersion: z.number().int().positive(),
      runId: z.string().uuid(),
      sourceAssetId: z.string().uuid(),
    }),
    z.object({
      kind: z.literal("PUBLISH"),
      mediaId: z.string().uuid(),
      mediaVersion: z.number().int().positive(),
      runId: z.string().uuid(),
      reviewId: z.string().uuid(),
    }),
    z.object({
      kind: z.literal("DELETE"),
      mediaId: z.string().uuid().optional(),
      runId: z.string().uuid().optional(),
      uploadSessionId: z.string().uuid().optional(),
      privatePrefixes: z.array(z.string()).default([]),
      publicPrefixes: z.array(z.string()).default([]),
      reconcile: z.boolean().optional(),
    }),
    z.object({ kind: z.literal("INVALIDATE_CACHE"), mediaId: z.string().uuid() }),
  ])
  .superRefine((value, ctx) => {
    if (value.kind === "DELETE" && !value.mediaId && !value.runId && !value.uploadSessionId) {
      ctx.addIssue({
        code: "custom",
        message: "A delete task needs a media, run, or upload session ID.",
      });
    }
  });
export type MediaTaskPayload = z.infer<typeof MediaTaskPayloadSchema>;

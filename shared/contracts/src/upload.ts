import { z } from "zod";
import { MediaTypeSchema } from "./media.js";

export const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024;

export const UploadLimitsSchema = z.object({
  maxAudioBytes: z.number().int().positive(),
  maxVideoBytes: z.number().int().positive(),
});

export const UploadMimeTypeSchema = z.enum([
  "audio/mpeg",
  "audio/wav",
  "audio/flac",
  "video/mp4",
  "video/quicktime",
  "video/webm",
]);
export type UploadMimeType = z.infer<typeof UploadMimeTypeSchema>;

export const InitUploadRequestSchema = z
  .object({
    filename: z.string().min(1, "Filename cannot be empty").max(255),
    expectedSize: z
      .number()
      .int()
      .positive("expectedSize must be positive")
      .max(MAX_UPLOAD_BYTES, "Max file size is 1 GiB"),
    mimeType: UploadMimeTypeSchema,
    type: MediaTypeSchema,
    title: z.string().min(1, "Title cannot be empty").max(255),
    description: z.string().max(5_000).optional(),
  })
  .superRefine((value, ctx) => {
    if ((value.type === "VIDEO") !== value.mimeType.startsWith("video/")) {
      ctx.addIssue({
        code: "custom",
        path: ["mimeType"],
        message: "The declared media type and file type do not match",
      });
    }
  });
export type InitUploadRequest = z.infer<typeof InitUploadRequestSchema>;

export const InitUploadResponseSchema = z.object({
  uploadId: z.string().uuid(),
  mediaId: z.string().uuid(),
  objectKey: z.string().min(1),
  presignedUrl: z.string().url(),
  expiresAt: z.string().datetime(),
});
export type InitUploadResponse = z.infer<typeof InitUploadResponseSchema>;

export const CompleteUploadResponseSchema = z.object({
  status: z.enum(["UPLOADED", "ALREADY_COMPLETED"]),
  mediaId: z.string().uuid(),
  assetId: z.string().uuid(),
  objectKey: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  processingStatus: z.enum(["QUEUED", "PROCESSING", "READY", "FAILED"]),
  processingRunId: z.string().uuid(),
});
export type CompleteUploadResponse = z.infer<typeof CompleteUploadResponseSchema>;

export const UploadSessionStatusSchema = z.enum(["UPLOADING", "UPLOADED", "EXPIRED", "FAILED"]);
export type UploadSessionStatus = z.infer<typeof UploadSessionStatusSchema>;

export const UploadSessionDetailSchema = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  mediaId: z.string().uuid().nullable(),
  objectKey: z.string(),
  filename: z.string(),
  mimeType: z.string(),
  expectedSize: z.number(),
  status: UploadSessionStatusSchema,
  expiresAt: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type UploadSessionDetail = z.infer<typeof UploadSessionDetailSchema>;

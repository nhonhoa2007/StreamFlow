import { z } from "zod";

const ProviderIdSchema = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[A-Za-z0-9._:-]+$/);
const EpisodeKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine(
    (value) =>
      ![...value].some(
        (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
      ),
  );
const PositionSchema = z.number().int().min(0).max(2_147_483_647);
const SequenceSchema = z.number().int().min(0).max(2_147_483_647);

const HttpUrlSchema = z
  .string()
  .url()
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password
      );
    } catch {
      return false;
    }
  }, "Expected an HTTP(S) URL without credentials");

export const KkphimSaveMovieInputSchema = z.object({
  slug: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  title: z.string().trim().min(1).max(255),
  posterUrl: HttpUrlSchema.nullable(),
});
export type KkphimSaveMovieInput = z.infer<typeof KkphimSaveMovieInputSchema>;

export const KkphimProgressSchema = z.object({
  episodeKey: EpisodeKeySchema,
  episodeName: EpisodeKeySchema,
  positionMs: PositionSchema,
  lastSequence: SequenceSchema,
  updatedAt: z.string().datetime(),
});
export type KkphimProgress = z.infer<typeof KkphimProgressSchema>;

export const KkphimLibraryItemSchema = z.object({
  provider: z.literal("kkphim"),
  movieId: ProviderIdSchema,
  slug: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  title: z.string().min(1).max(255),
  posterUrl: HttpUrlSchema.nullable(),
  savedAt: z.string().datetime(),
  progress: KkphimProgressSchema.nullable(),
});
export type KkphimLibraryItem = z.infer<typeof KkphimLibraryItemSchema>;

export const KkphimLibraryResponseSchema = z.object({
  items: z.array(KkphimLibraryItemSchema),
});
export type KkphimLibraryResponse = z.infer<typeof KkphimLibraryResponseSchema>;

export const KkphimSavedResultSchema = z.object({ saved: z.boolean() });
export type KkphimSavedResult = z.infer<typeof KkphimSavedResultSchema>;

export const KkphimPlaybackStartInputSchema = z.object({
  episodeKey: EpisodeKeySchema,
  episodeName: EpisodeKeySchema,
});
export type KkphimPlaybackStartInput = z.infer<typeof KkphimPlaybackStartInputSchema>;

export const KkphimPlaybackStartResponseSchema = z.object({
  sessionId: z.string().uuid(),
  positionMs: PositionSchema,
  lastSequence: SequenceSchema,
});
export type KkphimPlaybackStartResponse = z.infer<typeof KkphimPlaybackStartResponseSchema>;

export const KkphimPlaybackProgressInputSchema = z.object({
  sequence: z.number().int().positive().max(2_147_483_647),
  positionMs: PositionSchema,
});
export type KkphimPlaybackProgressInput = z.infer<typeof KkphimPlaybackProgressInputSchema>;

export const KkphimPlaybackProgressResponseSchema = z.object({
  status: z.enum(["updated", "ignored"]),
  positionMs: PositionSchema,
  lastSequence: SequenceSchema,
});
export type KkphimPlaybackProgressResponse = z.infer<typeof KkphimPlaybackProgressResponseSchema>;

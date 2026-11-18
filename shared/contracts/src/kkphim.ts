import { z } from "zod";

const HttpUrlSchema = z
  .string()
  .url()
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password
      );
    } catch {
      return false;
    }
  }, "Expected an HTTP(S) URL without credentials");

// Provider identities are deliberately separate from the UUID-based local media domain.
export const KkphimMovieSchema = z.object({
  id: z.string().min(1),
  slug: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  title: z.string().min(1),
  originalTitle: z.string(),
  posterUrl: HttpUrlSchema.nullable(),
  thumbnailUrl: HttpUrlSchema.nullable(),
  year: z.number().int().nonnegative().nullable(),
  quality: z.string(),
  language: z.string(),
  currentEpisode: z.string(),
});
export type KkphimMovie = z.infer<typeof KkphimMovieSchema>;

export const KkphimMoviePageSchema = z.object({
  items: z.array(KkphimMovieSchema),
  page: z.number().int().positive(),
  totalPages: z.number().int().nonnegative(),
  totalItems: z.number().int().nonnegative(),
  hasMore: z.boolean(),
});
export type KkphimMoviePage = z.infer<typeof KkphimMoviePageSchema>;

export const KkphimEpisodeSchema = z.object({
  name: z.string().min(1),
  slug: z.string().min(1),
  streamUrl: HttpUrlSchema.nullable(),
  embedUrl: HttpUrlSchema.nullable(),
});
export type KkphimEpisode = z.infer<typeof KkphimEpisodeSchema>;

export const KkphimServerSchema = z.object({
  name: z.string().min(1),
  episodes: z.array(KkphimEpisodeSchema),
});
export type KkphimServer = z.infer<typeof KkphimServerSchema>;

export const KkphimMovieDetailSchema = KkphimMovieSchema.extend({
  description: z.string(),
  categories: z.array(z.string()),
  countries: z.array(z.string()),
  actors: z.array(z.string()),
  directors: z.array(z.string()),
  duration: z.string(),
  status: z.string(),
  servers: z.array(KkphimServerSchema),
});
export type KkphimMovieDetail = z.infer<typeof KkphimMovieDetailSchema>;

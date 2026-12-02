import { z } from "zod";
import { MediaItemSchema } from "./media.js";

export const DiscoverySourceSchema = z.enum(["trending", "recent", "personalized"]);
export type DiscoverySource = z.infer<typeof DiscoverySourceSchema>;

export const RecommendationExperimentSchema = z.enum(["control", "treatment"]);
export type RecommendationExperiment = z.infer<typeof RecommendationExperimentSchema>;

/** Seven UTC calendar dates: today and the preceding six dates; end is exclusive. */
export const TrendingFeedResponseSchema = z
  .object({
    source: z.enum(["trending", "recent", "disabled"]),
    fallbackReason: z.enum(["empty", "stale", "disabled"]).nullable(),
    items: z.array(MediaItemSchema).max(10),
    windowStart: z.string().datetime(),
    windowEnd: z.string().datetime(),
    collectionStartedAt: z.string().datetime().nullable(),
    generatedAt: z.string().datetime(),
    /** Opaque, expiring server-signed context. Contains no account credentials. */
    trackingToken: z.string().min(1).max(4096).nullable(),
  })
  .superRefine((feed, context) => {
    const hasItems = feed.items.length > 0;
    if ((feed.trackingToken !== null) !== hasItems) {
      context.addIssue({
        code: "custom",
        path: ["trackingToken"],
        message: "Only nonempty feeds have tracking context",
      });
    }
    if (feed.source === "disabled" && (hasItems || feed.fallbackReason !== "disabled")) {
      context.addIssue({
        code: "custom",
        path: ["source"],
        message: "Disabled discovery has no items",
      });
    }
    if (feed.source === "trending" && (!hasItems || feed.fallbackReason !== null)) {
      context.addIssue({
        code: "custom",
        path: ["source"],
        message: "Ranked discovery requires items without a fallback reason",
      });
    }
    if (feed.source === "recent" && !["empty", "stale"].includes(feed.fallbackReason ?? "")) {
      context.addIssue({
        code: "custom",
        path: ["fallbackReason"],
        message: "Recent discovery requires its fallback reason",
      });
    }
    if (new Set(feed.items.map(({ id }) => id)).size !== feed.items.length) {
      context.addIssue({
        code: "custom",
        path: ["items"],
        message: "Discovery media must be unique",
      });
    }
    const start = Date.parse(feed.windowStart);
    const end = Date.parse(feed.windowEnd);
    if (end - start !== 7 * 86400000 || start % 86400000 !== 0) {
      context.addIssue({
        code: "custom",
        path: ["windowStart"],
        message: "Discovery covers seven UTC calendar dates",
      });
    }
  });
export type TrendingFeedResponse = z.infer<typeof TrendingFeedResponseSchema>;

/** Authenticated homepage discovery; account identity is never a request dimension. */
export const RecommendationFeedResponseSchema = z
  .object({
    source: z.enum(["personalized", "trending", "recent", "disabled"]),
    fallbackReason: z.enum(["no_signals", "no_matches", "control", "disabled"]).nullable(),
    experiment: z.enum(["off", "control", "treatment"]),
    items: z.array(MediaItemSchema).max(10),
    windowStart: z.string().datetime(),
    windowEnd: z.string().datetime(),
    collectionStartedAt: z.string().datetime().nullable(),
    generatedAt: z.string().datetime(),
    trackingToken: z.string().min(1).max(4096).nullable(),
  })
  .superRefine((feed, context) => {
    const hasItems = feed.items.length > 0;
    if ((feed.trackingToken !== null) !== hasItems) {
      context.addIssue({
        code: "custom",
        path: ["trackingToken"],
        message: "Only nonempty feeds have tracking context",
      });
    }
    const personalized = feed.source === "personalized";
    if (
      personalized &&
      (!hasItems || feed.experiment !== "treatment" || feed.fallbackReason !== null)
    ) {
      context.addIssue({
        code: "custom",
        path: ["source"],
        message: "Personalized feeds require treatment items without a fallback reason",
      });
    }
    if (!personalized && feed.fallbackReason === null) {
      context.addIssue({
        code: "custom",
        path: ["fallbackReason"],
        message: "Fallback feeds explain why personalization was not used",
      });
    }
    if (feed.source === "trending" && !hasItems) {
      context.addIssue({
        code: "custom",
        path: ["items"],
        message: "Trending fallback requires ranked items",
      });
    }
    if (
      feed.source === "disabled" &&
      (hasItems || feed.fallbackReason !== "disabled" || feed.experiment !== "off")
    ) {
      context.addIssue({
        code: "custom",
        path: ["source"],
        message: "Disabled discovery has no experiment or items",
      });
    }
    if (feed.experiment === "off" && feed.fallbackReason !== "disabled") {
      context.addIssue({
        code: "custom",
        path: ["experiment"],
        message: "An inactive experiment uses the ordinary discovery fallback",
      });
    }
    if (feed.experiment === "control" && feed.fallbackReason !== "control") {
      context.addIssue({
        code: "custom",
        path: ["experiment"],
        message: "Control accounts use the ordinary discovery fallback",
      });
    }
    if (
      feed.experiment === "treatment" &&
      !personalized &&
      !["no_signals", "no_matches"].includes(feed.fallbackReason ?? "")
    ) {
      context.addIssue({
        code: "custom",
        path: ["fallbackReason"],
        message: "Treatment fallback explains the missing profile or matches",
      });
    }
    if (new Set(feed.items.map(({ id }) => id)).size !== feed.items.length) {
      context.addIssue({
        code: "custom",
        path: ["items"],
        message: "Discovery media must be unique",
      });
    }
    const start = Date.parse(feed.windowStart);
    if (Date.parse(feed.windowEnd) - start !== 7 * 86400000 || start % 86400000 !== 0) {
      context.addIssue({
        code: "custom",
        path: ["windowStart"],
        message: "Discovery covers seven UTC calendar dates",
      });
    }
  });
export type RecommendationFeedResponse = z.infer<typeof RecommendationFeedResponseSchema>;

export const RecommendationMetricsResponseSchema = z.object({
  windowStart: z.string().datetime(),
  windowEnd: z.string().datetime(),
  variants: z
    .array(
      z.object({
        experiment: RecommendationExperimentSchema,
        requests: z.number().int().nonnegative(),
        fallbackRequests: z.number().int().nonnegative(),
        fallbackRate: z.number().min(0).max(1).nullable(),
        impressions: z.number().int().nonnegative(),
        selections: z.number().int().nonnegative(),
        playbackStarts: z.number().int().nonnegative(),
        playbackStartsPerImpression: z.number().nonnegative().nullable(),
      }),
    )
    .length(2),
});
export type RecommendationMetricsResponse = z.infer<typeof RecommendationMetricsResponseSchema>;

const RecommendationExperimentVersionSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);

export const RecommendationRetentionMetricsResponseSchema = z
  .object({
    asOf: z.string().datetime({ precision: 3 }),
    windowStart: z.string().datetime({ precision: 3 }),
    windowEnd: z.string().datetime({ precision: 3 }),
    experimentVersion: RecommendationExperimentVersionSchema,
    cohorts: z.array(
      z
        .object({
          exposureDay: z.string().date(),
          experiment: RecommendationExperimentSchema,
          eligibleExposures: z.number().int().nonnegative(),
          d7Returns: z.number().int().nonnegative(),
          d7Rate: z.number().min(0).max(1).nullable(),
          matured: z.boolean(),
        })
        .strict()
        .superRefine((cohort, context) => {
          if (cohort.d7Returns > cohort.eligibleExposures) {
            context.addIssue({
              code: "custom",
              path: ["d7Returns"],
              message: "Returns cannot exceed eligible exposures",
            });
          }
          const expectedRate =
            cohort.matured && cohort.eligibleExposures > 0
              ? cohort.d7Returns / cohort.eligibleExposures
              : null;
          if (
            (expectedRate === null && cohort.d7Rate !== null) ||
            (expectedRate !== null &&
              (cohort.d7Rate === null || Math.abs(cohort.d7Rate - expectedRate) > 1e-9))
          ) {
            context.addIssue({
              code: "custom",
              path: ["d7Rate"],
              message: "Rate must match mature aggregate counts",
            });
          }
          if (!cohort.matured && (cohort.eligibleExposures !== 0 || cohort.d7Returns !== 0)) {
            context.addIssue({
              code: "custom",
              path: ["matured"],
              message: "Immature cohorts are excluded from eligible totals",
            });
          }
        }),
    ),
  })
  .strict()
  .superRefine((metrics, context) => {
    const start = Date.parse(metrics.windowStart);
    if (Date.parse(metrics.windowEnd) - start !== 30 * 86_400_000 || start % 86_400_000 !== 0) {
      context.addIssue({
        code: "custom",
        path: ["windowStart"],
        message: "Retention covers thirty UTC calendar dates",
      });
    }
  });
export type RecommendationRetentionMetricsResponse = z.infer<
  typeof RecommendationRetentionMetricsResponseSchema
>;

export const DiscoveryInteractionSchema = z
  .object({
    eventId: z.string().uuid(),
    token: z.string().min(1).max(4096),
    type: z.enum(["impression", "selection"]),
    mediaId: z.string().uuid().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.type === "selection" && !value.mediaId) {
      context.addIssue({
        code: "custom",
        path: ["mediaId"],
        message: "Selection requires mediaId",
      });
    }
    if (value.type === "impression" && value.mediaId) {
      context.addIssue({
        code: "custom",
        path: ["mediaId"],
        message: "Impression is for the rail",
      });
    }
  });
export type DiscoveryInteraction = z.infer<typeof DiscoveryInteractionSchema>;

/** Sent only from a real playing event and checked against the authenticated session. */
export const ConfirmDiscoveryPlaybackSchema = z
  .object({ eventId: z.string().uuid(), token: z.string().min(1).max(4096) })
  .strict();
export type ConfirmDiscoveryPlayback = z.infer<typeof ConfirmDiscoveryPlaybackSchema>;

export const DiscoveryEventResponseSchema = z.object({ recorded: z.boolean() });
export type DiscoveryEventResponse = z.infer<typeof DiscoveryEventResponseSchema>;

export const DiscoveryMetricsResponseSchema = z.object({
  windowStart: z.string().datetime(),
  windowEnd: z.string().datetime(),
  collectionStartedAt: z.string().datetime().nullable(),
  sources: z.array(
    z.object({
      source: DiscoverySourceSchema,
      impressions: z.number().int().nonnegative(),
      selections: z.number().int().nonnegative(),
      playbackStarts: z.number().int().nonnegative(),
      playbackStartsPerImpression: z.number().nonnegative().nullable(),
    }),
  ),
});
export type DiscoveryMetricsResponse = z.infer<typeof DiscoveryMetricsResponseSchema>;

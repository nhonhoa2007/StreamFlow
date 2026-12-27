import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

export const LOCAL_PUBLIC_MEDIA_BUCKET = "streamflow-media-dev";
export const LOCAL_PRIVATE_MEDIA_BUCKET = "streamflow-media-dev-private";

function tryLoadEnv(): void {
  if (typeof process.loadEnvFile === "function") {
    const candidates = [
      path.resolve(process.cwd(), ".env"),
      path.resolve(process.cwd(), "../../.env"),
      path.resolve(process.cwd(), "../../../.env"),
    ];
    for (const file of candidates) {
      if (fs.existsSync(file)) {
        try {
          process.loadEnvFile(file);
          break;
        } catch {
          // ignore malformed or unreadable file
        }
      }
    }
  }
}

function positiveInteger(fallback: number, max = Number.POSITIVE_INFINITY) {
  return z
    .preprocess(
      (value) => (value === undefined || value === "" ? fallback : Number(value)),
      z.number().int().positive().max(max),
    )
    .default(fallback);
}

const commonEnvShape = {
  NODE_ENV: z
    .enum(["development", "production", "test"], {
      error: "NODE_ENV must be 'development', 'production', or 'test'",
    })
    .default("development"),
  PORT: z
    .preprocess((val) => {
      if (val === undefined || val === null || val === "") return 3000;
      if (typeof val === "string") {
        const n = Number(val);
        return Number.isInteger(n) ? n : val;
      }
      return val;
    }, z.number().int().min(1).max(65535))
    .default(3000),
  DATABASE_URL: z
    .string({
      error: (issue) => (issue.input === undefined ? "DATABASE_URL is required" : undefined),
    })
    .url({ message: "DATABASE_URL must be a valid connection URL" }),
  REDIS_URL: z.string().url().default("redis://127.0.0.1:6379"),
  CACHE_TTL_SECONDS: z
    .preprocess((val) => {
      if (val === undefined || val === null || val === "") return 60;
      if (typeof val === "string") {
        const n = Number(val);
        return Number.isInteger(n) ? n : val;
      }
      return val;
    }, z.number().int().positive())
    .default(60),
  MEDIA_TASK_QUEUE_NAME: z.string().default("media-task-queue"),
  TRANSCODE_QUEUE_NAME: z.string().default("media-transcode-queue"),
  TRANSCODE_CONCURRENCY: z
    .preprocess((val) => {
      if (val === undefined || val === null || val === "") return 2;
      if (typeof val === "string") {
        const n = Number(val);
        return Number.isInteger(n) ? n : val;
      }
      return val;
    }, z.number().int().positive())
    .default(2),
  TRANSCODE_MAX_ATTEMPTS: positiveInteger(3),
  UPLOAD_MAX_VIDEO_BYTES: positiveInteger(1_073_741_824),
  UPLOAD_MAX_AUDIO_BYTES: positiveInteger(104_857_600),
  UPLOAD_MAX_ACTIVE_PER_USER: positiveInteger(3),
  UPLOAD_MAX_DAILY_BYTES: positiveInteger(2_147_483_648),
  UPLOAD_MAX_VIDEO_DURATION_SECONDS: positiveInteger(7_200),
  UPLOAD_MAX_AUDIO_DURATION_SECONDS: positiveInteger(1_800),
  PRIVATE_PREVIEW_TTL_SECONDS: z
    .preprocess(
      (value) => (value === undefined || value === "" ? 900 : Number(value)),
      z.number().int().min(60).max(900),
    )
    .default(900),
  KAFKA_BROKERS: z.string().default("127.0.0.1:9092"),
  KAFKA_PLAYBACK_TOPIC: z.string().default("media-playback-events"),
  KAFKA_CONSUMER_GROUP: z.string().default("streamflow-analytics-group"),
  CORS_ORIGINS: z.string().optional(),
  ENABLE_EXPERIMENTS: z.enum(["true", "false"]).optional(),
  STORAGE_PROVIDER: z.enum(["minio", "cloudflare_r2"]).optional(),
  STORAGE_ENDPOINT: z.string().url().optional(),
  STORAGE_BUCKET_NAME: z.string().optional(),
  STORAGE_PRIVATE_BUCKET_NAME: z.string().min(1).optional(),
  STORAGE_PUBLIC_ENDPOINT: z.string().url().optional(),
  CLOUDFLARE_ZONE_ID: z.string().min(1).optional(),
  CLOUDFLARE_API_TOKEN: z.string().min(1).optional(),
  STORAGE_ACCESS_KEY_ID: z.string().optional(),
  STORAGE_SECRET_ACCESS_KEY: z.string().optional(),
  STORAGE_PUBLIC_URL: z.string().url().optional(),
};

const jwtSecretSchema = z
  .string({
    error: (issue) => (issue.input === undefined ? "JWT_SECRET is required" : undefined),
  })
  .min(32, { message: "JWT_SECRET must be at least 32 characters long" });

const optionalJwtSecretSchema = z.string().min(32).optional();

type StorageEnvironment = {
  NODE_ENV: "development" | "production" | "test";
  JWT_SECRET?: string;
  STORAGE_PROVIDER?: string;
  STORAGE_ENDPOINT?: string;
  STORAGE_BUCKET_NAME?: string;
  STORAGE_PRIVATE_BUCKET_NAME?: string;
  STORAGE_PUBLIC_URL?: string;
  CLOUDFLARE_ZONE_ID?: string;
  CLOUDFLARE_API_TOKEN?: string;
  STORAGE_ACCESS_KEY_ID?: string;
  STORAGE_SECRET_ACCESS_KEY?: string;
};

function validateEnvironment(
  env: StorageEnvironment,
  ctx: z.RefinementCtx,
  options: { requireStorage: boolean; requireJwt: boolean; requireCdnPurge?: boolean },
): void {
  if (
    options.requireJwt &&
    env.NODE_ENV === "production" &&
    env.JWT_SECRET?.startsWith("REPLACE_WITH_")
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["JWT_SECRET"],
      message: "JWT_SECRET must be replaced with a random production secret",
    });
  }

  if (Boolean(env.CLOUDFLARE_ZONE_ID) !== Boolean(env.CLOUDFLARE_API_TOKEN)) {
    ctx.addIssue({
      code: "custom",
      path: [env.CLOUDFLARE_ZONE_ID ? "CLOUDFLARE_API_TOKEN" : "CLOUDFLARE_ZONE_ID"],
      message: "Cloudflare zone ID and cache purge token must be configured together",
    });
  }
  if (
    env.STORAGE_PRIVATE_BUCKET_NAME &&
    env.STORAGE_PRIVATE_BUCKET_NAME === (env.STORAGE_BUCKET_NAME ?? LOCAL_PUBLIC_MEDIA_BUCKET)
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["STORAGE_PRIVATE_BUCKET_NAME"],
      message: "Private and public storage buckets must differ",
    });
  }
  if (
    options.requireStorage &&
    (!env.STORAGE_PRIVATE_BUCKET_NAME ||
      env.STORAGE_PRIVATE_BUCKET_NAME.startsWith("REPLACE_WITH_"))
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["STORAGE_PRIVATE_BUCKET_NAME"],
      message: "A private media storage bucket is required",
    });
  }
  if (
    options.requireCdnPurge &&
    env.STORAGE_PROVIDER === "cloudflare_r2" &&
    env.STORAGE_PUBLIC_URL &&
    !env.CLOUDFLARE_ZONE_ID &&
    !env.CLOUDFLARE_API_TOKEN
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["CLOUDFLARE_ZONE_ID"],
      message: "Configure the Cloudflare zone ID and token so removed media can be purged",
    });
  }
  if (env.NODE_ENV !== "production" || !options.requireStorage) return;

  const requiredProductionStorageFields = [
    "STORAGE_PROVIDER",
    "STORAGE_ENDPOINT",
    "STORAGE_BUCKET_NAME",
    "STORAGE_ACCESS_KEY_ID",
    "STORAGE_SECRET_ACCESS_KEY",
  ] as const;

  for (const field of requiredProductionStorageFields) {
    const value = env[field];
    if (!value || value.startsWith("REPLACE_WITH_")) {
      ctx.addIssue({
        code: "custom",
        path: [field],
        message: `${field} is required in production`,
      });
    }
  }
}

const httpOrigin = z
  .string()
  .refine((value) => {
    const url = URL.parse(value);
    return Boolean(
      url &&
        ["http:", "https:"].includes(url.protocol) &&
        !url.username &&
        !url.password &&
        url.pathname === "/" &&
        !url.search &&
        !url.hash,
    );
  }, "Must be an HTTP(S) origin without credentials, path, query, or fragment")
  .transform((value) => new URL(value).origin);

export const apiRateLimitMaxSchema = positiveInteger(300, 1_000_000);
export const trendingEnabledSchema = z.enum(["true", "false"]).default("true");
export const trendingMaxLagSecondsSchema = positiveInteger(60, 3600);
export const recommendationsEnabledSchema = z.enum(["true", "false"]).default("false");
export const recommendationsRolloutPercentSchema = z
  .preprocess(
    (value) => (value === undefined || value === "" ? 10 : Number(value)),
    z.number().int().min(0).max(100),
  )
  .default(10);
export const recommendationsExperimentVersionSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/)
  .default("local-v1");

const ApiEnvRawSchema = z
  .object({
    ...commonEnvShape,
    JWT_SECRET: jwtSecretSchema,
    API_PUBLIC_ORIGIN: httpOrigin.optional(),
    API_RATE_LIMIT_MAX: apiRateLimitMaxSchema,
    TRENDING_ENABLED: trendingEnabledSchema,
    TRENDING_MAX_LAG_SECONDS: trendingMaxLagSecondsSchema,
    RECOMMENDATIONS_ENABLED: recommendationsEnabledSchema,
    RECOMMENDATIONS_ROLLOUT_PERCENT: recommendationsRolloutPercentSchema,
    RECOMMENDATIONS_EXPERIMENT_VERSION: recommendationsExperimentVersionSchema,
    ENABLE_SWAGGER: z.enum(["true", "false"]).optional(),
    KKPHIM_API_BASE_URL: httpOrigin.default("https://phimapi.com"),
    KKPHIM_TIMEOUT_MS: z
      .preprocess((value) => {
        if (value === undefined || value === null || value === "") return 10000;
        return typeof value === "string" ? Number(value) : value;
      }, z.number().int().min(1).max(60000))
      .default(10000),
  })
  .superRefine((env, ctx) =>
    validateEnvironment(env, ctx, { requireJwt: true, requireStorage: true }),
  );

const ServiceEnvRawSchema = (requireStorage: boolean) =>
  z.object({ ...commonEnvShape, JWT_SECRET: optionalJwtSecretSchema }).superRefine((env, ctx) =>
    validateEnvironment(env, ctx, {
      requireJwt: false,
      requireStorage,
      requireCdnPurge: requireStorage,
    }),
  );

const maxTimerMs = 2_147_483_647;
const EventRelayEnvRawSchema = z
  .object({
    EVENT_RELAY_BATCH_SIZE: positiveInteger(50, 1_000),
    EVENT_RELAY_POLL_INTERVAL_MS: positiveInteger(1_000, maxTimerMs),
    EVENT_RELAY_MAX_BATCHES_PER_POLL: positiveInteger(10, 100),
    EVENT_RELAY_MAX_BACKOFF_MS: positiveInteger(30_000, maxTimerMs),
    EVENT_RELAY_LEASE_MS: positiveInteger(300_000, maxTimerMs),
  })
  .refine((env) => env.EVENT_RELAY_MAX_BACKOFF_MS >= env.EVENT_RELAY_POLL_INTERVAL_MS, {
    path: ["EVENT_RELAY_MAX_BACKOFF_MS"],
    message: "Must be at least EVENT_RELAY_POLL_INTERVAL_MS",
  });

export type ApiEnv = z.infer<typeof ApiEnvRawSchema>;
export type ServiceEnv = z.infer<ReturnType<typeof ServiceEnvRawSchema>>;

function parseEnvironment<T extends z.ZodType>(source: NodeJS.ProcessEnv, schema: T): z.infer<T> {
  const result = schema.safeParse(source);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => {
      const field = issue.path.join(".");
      return `Configuration error for ${field}: ${issue.message}`;
    });
    throw new Error(`Invalid environment configuration:\n${issues.join("\n")}`);
  }
  return result.data as z.infer<T>;
}

export function parseApiEnv(source: NodeJS.ProcessEnv = process.env): ApiEnv {
  if (source === process.env) {
    tryLoadEnv();
  }
  return parseEnvironment(source, ApiEnvRawSchema);
}

export function parseServiceEnv(
  source: NodeJS.ProcessEnv = process.env,
  options: { requireStorage?: boolean } = {},
): ServiceEnv {
  if (source === process.env) {
    tryLoadEnv();
  }
  return parseEnvironment(source, ServiceEnvRawSchema(options.requireStorage === true));
}

export function parseEventRelayEnv(source: NodeJS.ProcessEnv = process.env) {
  return {
    ...parseServiceEnv(source),
    ...parseEnvironment(source, EventRelayEnvRawSchema),
  };
}

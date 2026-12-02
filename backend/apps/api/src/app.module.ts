import fastifyCookie from "@fastify/cookie";
import fastifyRateLimit from "@fastify/rate-limit";
import { type DynamicModule, Module, type Type } from "@nestjs/common";
import { APP_GUARD, NestFactory } from "@nestjs/core";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import {
  type ApiEnv,
  LOCAL_PRIVATE_MEDIA_BUCKET,
  apiRateLimitMaxSchema,
  recommendationsEnabledSchema,
  recommendationsExperimentVersionSchema,
  recommendationsRolloutPercentSchema,
  trendingEnabledSchema,
  trendingMaxLagSecondsSchema,
} from "@streamflow/config";
import type { DatabaseHandle } from "@streamflow/database";
import { createLogger, validateOrGenerateRequestId } from "@streamflow/logger";
import { AdminModule } from "./admin/admin.module.js";
import { AuthGuard } from "./auth/auth.guard.js";
import { AuthModule } from "./auth/auth.module.js";
import { RolesGuard } from "./auth/roles.guard.js";
import { CacheModule } from "./cache/cache.module.js";
import { API_CONFIG_TOKEN, DATABASE_HANDLE_TOKEN } from "./constants.js";
import { CreatorAnalyticsModule } from "./creator-analytics/creator-analytics.module.js";
import { DiscoveryModule } from "./discovery/discovery.module.js";
import { ExperimentsModule } from "./experiments/experiments.module.js";
import { HealthModule } from "./health/health.module.js";
import { KkphimLibraryModule } from "./kkphim/kkphim-library.module.js";
import { KkphimModule } from "./kkphim/kkphim.module.js";
import { LibraryModule } from "./library/library.module.js";
import { MediaModule } from "./media/media.module.js";
import { MetricsModule } from "./metrics/metrics.module.js";
import { CreatorNotificationsModule } from "./notifications/creator-notifications.module.js";
import { PlaybackModule } from "./playback/playback.module.js";
import { PlaylistModule } from "./playlist/playlist.module.js";
import { QueueModule } from "./queue/queue.module.js";
import { ReviewsModule } from "./reviews/reviews.module.js";
import { StorageModule } from "./storage/storage.module.js";
import { SubmissionsModule } from "./submissions/submissions.module.js";
import { setupSwagger } from "./swagger/setup.js";
import { UploadModule } from "./upload/upload.module.js";

export { API_CONFIG_TOKEN };

@Module({})
export class AppModule {
  static forRoot(config: ApiEnv, databaseHandle: DatabaseHandle): DynamicModule {
    const imports: (Type<unknown> | DynamicModule)[] = [
      CacheModule.register(config),
      QueueModule.register(config, databaseHandle),
      MetricsModule.register(databaseHandle),
      HealthModule.register(databaseHandle),
      MediaModule.register(databaseHandle),
      DiscoveryModule.register(config, databaseHandle),
      KkphimModule.register(config),
      KkphimLibraryModule.register(databaseHandle),
      CreatorNotificationsModule.register(databaseHandle),
      CreatorAnalyticsModule.register(databaseHandle),
      AuthModule.register(config, databaseHandle),
      AdminModule.register(databaseHandle),
      LibraryModule.register(databaseHandle),
      PlaylistModule.register(databaseHandle),
      PlaybackModule.register(config, databaseHandle),
      StorageModule.register(config),
      UploadModule.register(config, databaseHandle),
      SubmissionsModule.register(config, databaseHandle),
      ReviewsModule.register(databaseHandle),
    ];

    if (config.NODE_ENV === "test" || config.ENABLE_EXPERIMENTS === "true") {
      imports.push(ExperimentsModule);
    }

    return {
      module: AppModule,
      imports,
      providers: [
        {
          provide: API_CONFIG_TOKEN,
          useValue: config,
        },
        {
          provide: DATABASE_HANDLE_TOKEN,
          useValue: databaseHandle,
        },
        {
          provide: APP_GUARD,
          useClass: AuthGuard,
        },
        {
          provide: APP_GUARD,
          useClass: RolesGuard,
        },
      ],
      exports: [API_CONFIG_TOKEN],
    };
  }
}

export type BuildAppConfig = Partial<ApiEnv> & {
  DATABASE_URL: string;
  JWT_SECRET: string;
};

export async function buildApp(
  configInput: BuildAppConfig,
  databaseHandle: DatabaseHandle,
): Promise<NestFastifyApplication> {
  const config: ApiEnv = {
    NODE_ENV: configInput.NODE_ENV ?? "development",
    PORT: configInput.PORT ?? 3000,
    DATABASE_URL: configInput.DATABASE_URL,
    JWT_SECRET: configInput.JWT_SECRET,
    API_PUBLIC_ORIGIN: configInput.API_PUBLIC_ORIGIN,
    API_RATE_LIMIT_MAX: apiRateLimitMaxSchema.parse(configInput.API_RATE_LIMIT_MAX),
    TRENDING_ENABLED: trendingEnabledSchema.parse(configInput.TRENDING_ENABLED),
    TRENDING_MAX_LAG_SECONDS: trendingMaxLagSecondsSchema.parse(
      configInput.TRENDING_MAX_LAG_SECONDS,
    ),
    RECOMMENDATIONS_ENABLED: recommendationsEnabledSchema.parse(
      configInput.RECOMMENDATIONS_ENABLED,
    ),
    RECOMMENDATIONS_ROLLOUT_PERCENT: recommendationsRolloutPercentSchema.parse(
      configInput.RECOMMENDATIONS_ROLLOUT_PERCENT,
    ),
    RECOMMENDATIONS_EXPERIMENT_VERSION: recommendationsExperimentVersionSchema.parse(
      configInput.RECOMMENDATIONS_EXPERIMENT_VERSION,
    ),
    REDIS_URL: configInput.REDIS_URL ?? "redis://127.0.0.1:6379",
    CACHE_TTL_SECONDS: configInput.CACHE_TTL_SECONDS ?? 60,
    KKPHIM_API_BASE_URL: configInput.KKPHIM_API_BASE_URL ?? "https://phimapi.com",
    KKPHIM_TIMEOUT_MS: configInput.KKPHIM_TIMEOUT_MS ?? 10000,
    TRANSCODE_QUEUE_NAME: configInput.TRANSCODE_QUEUE_NAME ?? "media-transcode-queue",
    MEDIA_TASK_QUEUE_NAME: configInput.MEDIA_TASK_QUEUE_NAME ?? "media-task-queue",
    TRANSCODE_CONCURRENCY: configInput.TRANSCODE_CONCURRENCY ?? 2,
    TRANSCODE_MAX_ATTEMPTS: configInput.TRANSCODE_MAX_ATTEMPTS ?? 3,
    UPLOAD_MAX_VIDEO_BYTES: configInput.UPLOAD_MAX_VIDEO_BYTES ?? 1_073_741_824,
    UPLOAD_MAX_AUDIO_BYTES: configInput.UPLOAD_MAX_AUDIO_BYTES ?? 104_857_600,
    UPLOAD_MAX_ACTIVE_PER_USER: configInput.UPLOAD_MAX_ACTIVE_PER_USER ?? 3,
    UPLOAD_MAX_DAILY_BYTES: configInput.UPLOAD_MAX_DAILY_BYTES ?? 2_147_483_648,
    UPLOAD_MAX_VIDEO_DURATION_SECONDS: configInput.UPLOAD_MAX_VIDEO_DURATION_SECONDS ?? 7_200,
    UPLOAD_MAX_AUDIO_DURATION_SECONDS: configInput.UPLOAD_MAX_AUDIO_DURATION_SECONDS ?? 1_800,
    PRIVATE_PREVIEW_TTL_SECONDS: configInput.PRIVATE_PREVIEW_TTL_SECONDS ?? 900,
    KAFKA_BROKERS: configInput.KAFKA_BROKERS ?? "127.0.0.1:9092",
    KAFKA_PLAYBACK_TOPIC: configInput.KAFKA_PLAYBACK_TOPIC ?? "media-playback-events",
    KAFKA_CONSUMER_GROUP: configInput.KAFKA_CONSUMER_GROUP ?? "streamflow-analytics-group",
    CORS_ORIGINS: configInput.CORS_ORIGINS,
    ENABLE_EXPERIMENTS: configInput.ENABLE_EXPERIMENTS,
    ENABLE_SWAGGER: configInput.ENABLE_SWAGGER,
    STORAGE_PROVIDER: configInput.STORAGE_PROVIDER,
    STORAGE_ENDPOINT: configInput.STORAGE_ENDPOINT,
    STORAGE_PUBLIC_ENDPOINT: configInput.STORAGE_PUBLIC_ENDPOINT,
    STORAGE_BUCKET_NAME: configInput.STORAGE_BUCKET_NAME,
    STORAGE_PRIVATE_BUCKET_NAME:
      configInput.STORAGE_PRIVATE_BUCKET_NAME ?? LOCAL_PRIVATE_MEDIA_BUCKET,
    STORAGE_ACCESS_KEY_ID: configInput.STORAGE_ACCESS_KEY_ID,
    STORAGE_SECRET_ACCESS_KEY: configInput.STORAGE_SECRET_ACCESS_KEY,
    STORAGE_PUBLIC_URL: configInput.STORAGE_PUBLIC_URL,
    CLOUDFLARE_ZONE_ID: configInput.CLOUDFLARE_ZONE_ID,
    CLOUDFLARE_API_TOKEN: configInput.CLOUDFLARE_API_TOKEN,
  };

  const logger = createLogger({
    level: config.NODE_ENV === "test" ? "silent" : "info",
  });

  const adapter = new FastifyAdapter({ routerOptions: { maxParamLength: 2048 } });
  const fastifyInstance = adapter.getInstance();

  await fastifyInstance.register(fastifyCookie as never);
  await fastifyInstance.register(fastifyRateLimit as never, {
    max: config.API_RATE_LIMIT_MAX,
    timeWindow: "1 minute",
  });

  fastifyInstance.addHook("onRequest", async (req, reply) => {
    const incomingHeader = req.headers["x-request-id"];
    const requestId = validateOrGenerateRequestId(
      typeof incomingHeader === "string" ? incomingHeader : undefined,
    );
    (req as unknown as { id: string }).id = requestId;
    reply.header("x-request-id", requestId);
  });

  fastifyInstance.addHook("onSend", async (_req, reply) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("x-frame-options", "DENY");
    reply.header("referrer-policy", "no-referrer");
    reply.header("permissions-policy", "camera=(), microphone=(), geolocation=()");
  });

  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.forRoot(config, databaseHandle),
    adapter,
    {
      abortOnError: false,
      logger: config.NODE_ENV === "test" ? false : ["error", "warn", "log"],
    },
  );

  app.enableShutdownHooks();
  const corsOrigins = config.CORS_ORIGINS?.split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  app.enableCors({
    origin: corsOrigins?.length ? corsOrigins : ["http://localhost:3001", "http://127.0.0.1:3001"],
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    credentials: true,
  });
  setupSwagger(app, config);
  return app;
}

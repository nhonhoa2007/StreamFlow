import { describe, expect, it } from "vitest";
import { parseApiEnv, parseEventRelayEnv, parseServiceEnv } from "./index.js";

describe("parseApiEnv", () => {
  const validDbUrl = "postgres://postgres:postgres@localhost:5432/streamflow";
  const validJwtSecret = "super-secret-jwt-key-with-at-least-32-chars!!";
  const parseValidEnv = (env: NodeJS.ProcessEnv) =>
    parseApiEnv({
      STORAGE_PRIVATE_BUCKET_NAME: "stream-flow-private",
      ...env,
    });

  it.each(["true", "false"])("preserves the Swagger override %s", (value) => {
    expect(
      parseValidEnv({
        DATABASE_URL: validDbUrl,
        JWT_SECRET: validJwtSecret,
        ENABLE_SWAGGER: value,
      }),
    ).toHaveProperty("ENABLE_SWAGGER", value);
  });

  it("rejects invalid Swagger flags instead of accidentally enabling documentation", () => {
    expect(() =>
      parseValidEnv({
        DATABASE_URL: validDbUrl,
        JWT_SECRET: validJwtSecret,
        ENABLE_SWAGGER: "yes",
      }),
    ).toThrow();
  });

  it("parses valid env with defaults", () => {
    const config = parseValidEnv({
      DATABASE_URL: validDbUrl,
      JWT_SECRET: validJwtSecret,
    });

    expect(config).toEqual({
      NODE_ENV: "development",
      PORT: 3000,
      DATABASE_URL: validDbUrl,
      JWT_SECRET: validJwtSecret,
      API_RATE_LIMIT_MAX: 300,
      TRENDING_ENABLED: "true",
      TRENDING_MAX_LAG_SECONDS: 60,
      RECOMMENDATIONS_ENABLED: "false",
      RECOMMENDATIONS_ROLLOUT_PERCENT: 10,
      RECOMMENDATIONS_EXPERIMENT_VERSION: "local-v1",
      REDIS_URL: "redis://127.0.0.1:6379",
      CACHE_TTL_SECONDS: 60,
      KKPHIM_API_BASE_URL: "https://phimapi.com",
      KKPHIM_TIMEOUT_MS: 10000,
      TRANSCODE_QUEUE_NAME: "media-transcode-queue",
      MEDIA_TASK_QUEUE_NAME: "media-task-queue",
      TRANSCODE_CONCURRENCY: 2,
      TRANSCODE_MAX_ATTEMPTS: 3,
      KAFKA_BROKERS: "127.0.0.1:9092",
      KAFKA_PLAYBACK_TOPIC: "media-playback-events",
      KAFKA_CONSUMER_GROUP: "streamflow-analytics-group",
      STORAGE_PRIVATE_BUCKET_NAME: "stream-flow-private",
      UPLOAD_MAX_VIDEO_BYTES: 1_073_741_824,
      UPLOAD_MAX_AUDIO_BYTES: 104_857_600,
      UPLOAD_MAX_ACTIVE_PER_USER: 3,
      UPLOAD_MAX_DAILY_BYTES: 2_147_483_648,
      UPLOAD_MAX_VIDEO_DURATION_SECONDS: 7_200,
      UPLOAD_MAX_AUDIO_DURATION_SECONDS: 1_800,
      PRIVATE_PREVIEW_TTL_SECONDS: 900,
    });
  });

  it("parses custom PORT, NODE_ENV, and Redis config", () => {
    const config = parseValidEnv({
      NODE_ENV: "production",
      PORT: "8080",
      DATABASE_URL: validDbUrl,
      JWT_SECRET: validJwtSecret,
      API_RATE_LIMIT_MAX: "200000",
      REDIS_URL: "redis://cache.internal:6380",
      CACHE_TTL_SECONDS: "120",
      TRANSCODE_QUEUE_NAME: "custom-queue",
      MEDIA_TASK_QUEUE_NAME: "media-task-queue",
      TRANSCODE_CONCURRENCY: "4",
      TRANSCODE_MAX_ATTEMPTS: "5",
      KAFKA_BROKERS: "kafka.internal:9093",
      KAFKA_PLAYBACK_TOPIC: "custom-playback-events",
      KAFKA_CONSUMER_GROUP: "custom-analytics-group",
      STORAGE_PROVIDER: "cloudflare_r2",
      STORAGE_ENDPOINT: "https://account123.r2.cloudflarestorage.com",
      STORAGE_BUCKET_NAME: "streamflow-media",
      STORAGE_ACCESS_KEY_ID: "key_abc",
      STORAGE_SECRET_ACCESS_KEY: "secret_xyz",
    });

    expect(config).toEqual({
      NODE_ENV: "production",
      PORT: 8080,
      DATABASE_URL: validDbUrl,
      JWT_SECRET: validJwtSecret,
      API_RATE_LIMIT_MAX: 200000,
      TRENDING_ENABLED: "true",
      TRENDING_MAX_LAG_SECONDS: 60,
      RECOMMENDATIONS_ENABLED: "false",
      RECOMMENDATIONS_ROLLOUT_PERCENT: 10,
      RECOMMENDATIONS_EXPERIMENT_VERSION: "local-v1",
      REDIS_URL: "redis://cache.internal:6380",
      CACHE_TTL_SECONDS: 120,
      KKPHIM_API_BASE_URL: "https://phimapi.com",
      KKPHIM_TIMEOUT_MS: 10000,
      TRANSCODE_QUEUE_NAME: "custom-queue",
      MEDIA_TASK_QUEUE_NAME: "media-task-queue",
      TRANSCODE_CONCURRENCY: 4,
      TRANSCODE_MAX_ATTEMPTS: 5,
      KAFKA_BROKERS: "kafka.internal:9093",
      KAFKA_PLAYBACK_TOPIC: "custom-playback-events",
      KAFKA_CONSUMER_GROUP: "custom-analytics-group",
      STORAGE_PROVIDER: "cloudflare_r2",
      STORAGE_ENDPOINT: "https://account123.r2.cloudflarestorage.com",
      STORAGE_BUCKET_NAME: "streamflow-media",
      STORAGE_ACCESS_KEY_ID: "key_abc",
      STORAGE_SECRET_ACCESS_KEY: "secret_xyz",
      STORAGE_PRIVATE_BUCKET_NAME: "stream-flow-private",
      UPLOAD_MAX_VIDEO_BYTES: 1_073_741_824,
      UPLOAD_MAX_AUDIO_BYTES: 104_857_600,
      UPLOAD_MAX_ACTIVE_PER_USER: 3,
      UPLOAD_MAX_DAILY_BYTES: 2_147_483_648,
      UPLOAD_MAX_VIDEO_DURATION_SECONDS: 7_200,
      UPLOAD_MAX_AUDIO_DURATION_SECONDS: 1_800,
      PRIVATE_PREVIEW_TTL_SECONDS: 900,
    });
  });

  it.each(["0", "-1", "1.5", "1000001", "unlimited"])(
    "rejects an invalid API_RATE_LIMIT_MAX of %s",
    (value) => {
      expect(() =>
        parseValidEnv({
          DATABASE_URL: validDbUrl,
          JWT_SECRET: validJwtSecret,
          API_RATE_LIMIT_MAX: value,
        }),
      ).toThrow(/API_RATE_LIMIT_MAX/);
    },
  );

  it("uses the same explicit discovery flag and lag budget for public and authenticated clients", () => {
    expect(
      parseValidEnv({
        DATABASE_URL: validDbUrl,
        JWT_SECRET: validJwtSecret,
        TRENDING_ENABLED: "false",
        TRENDING_MAX_LAG_SECONDS: "120",
      }),
    ).toMatchObject({ TRENDING_ENABLED: "false", TRENDING_MAX_LAG_SECONDS: 120 });
  });

  it.each(["0", "10", "100"])("accepts a bounded recommendation treatment share of %s", (value) => {
    expect(
      parseValidEnv({
        DATABASE_URL: validDbUrl,
        JWT_SECRET: validJwtSecret,
        RECOMMENDATIONS_ENABLED: "true",
        RECOMMENDATIONS_ROLLOUT_PERCENT: value,
      }),
    ).toMatchObject({
      RECOMMENDATIONS_ENABLED: "true",
      RECOMMENDATIONS_ROLLOUT_PERCENT: Number(value),
    });
  });

  it.each(["-1", "101", "1.5", "unlimited"])(
    "rejects an invalid recommendation share of %s",
    (value) => {
      expect(() =>
        parseValidEnv({
          DATABASE_URL: validDbUrl,
          JWT_SECRET: validJwtSecret,
          RECOMMENDATIONS_ROLLOUT_PERCENT: value,
        }),
      ).toThrow(/RECOMMENDATIONS_ROLLOUT_PERCENT/);
    },
  );

  it.each(["yes", "1", "TRUE"])("rejects ambiguous recommendation flags (%s)", (value) => {
    expect(() =>
      parseValidEnv({
        DATABASE_URL: validDbUrl,
        JWT_SECRET: validJwtSecret,
        RECOMMENDATIONS_ENABLED: value,
      }),
    ).toThrow(/RECOMMENDATIONS_ENABLED/);
  });

  it("accepts a configured recommendation experiment version", () => {
    expect(
      parseValidEnv({
        DATABASE_URL: validDbUrl,
        JWT_SECRET: validJwtSecret,
        RECOMMENDATIONS_EXPERIMENT_VERSION: "pilot-2026-12",
      }).RECOMMENDATIONS_EXPERIMENT_VERSION,
    ).toBe("pilot-2026-12");
  });

  it.each(["", "not a version", "x".repeat(129)])(
    "rejects invalid experiment versions",
    (value) => {
      expect(() =>
        parseValidEnv({
          DATABASE_URL: validDbUrl,
          JWT_SECRET: validJwtSecret,
          RECOMMENDATIONS_EXPERIMENT_VERSION: value,
        }),
      ).toThrow(/RECOMMENDATIONS_EXPERIMENT_VERSION/);
    },
  );

  it.each(["yes", "1", "TRUE"])("rejects ambiguous discovery flags (%s)", (value) => {
    expect(() =>
      parseValidEnv({
        DATABASE_URL: validDbUrl,
        JWT_SECRET: validJwtSecret,
        TRENDING_ENABLED: value,
      }),
    ).toThrow(/TRENDING_ENABLED/);
  });

  it.each(["0", "-1", "1.5", "3601", "unlimited"])(
    "rejects invalid discovery freshness budgets (%s)",
    (value) => {
      expect(() =>
        parseValidEnv({
          DATABASE_URL: validDbUrl,
          JWT_SECRET: validJwtSecret,
          TRENDING_MAX_LAG_SECONDS: value,
        }),
      ).toThrow(/TRENDING_MAX_LAG_SECONDS/);
    },
  );

  it("rejects production configuration without explicit storage credentials", () => {
    expect(() =>
      parseApiEnv({
        NODE_ENV: "production",
        DATABASE_URL: validDbUrl,
        JWT_SECRET: validJwtSecret,
      }),
    ).toThrow(/STORAGE_ENDPOINT/);
  });

  it("throws error when JWT_SECRET is missing or less than 32 characters", () => {
    expect(() =>
      parseValidEnv({
        DATABASE_URL: validDbUrl,
      }),
    ).toThrow(/JWT_SECRET/);

    expect(() =>
      parseValidEnv({
        DATABASE_URL: validDbUrl,
        JWT_SECRET: "short-secret",
      }),
    ).toThrow(/JWT_SECRET/);
  });

  it("throws error when DATABASE_URL is missing", () => {
    expect(() => parseValidEnv({})).toThrow(/DATABASE_URL/);
  });

  it("throws error without leaking secret values when DATABASE_URL is invalid", () => {
    const secretUrl = "not-a-valid-url-secret123";
    try {
      parseValidEnv({ DATABASE_URL: secretUrl });
      expect.fail("Should have thrown error");
    } catch (err: unknown) {
      expect(err).toBeInstanceOf(Error);
      const message = (err as Error).message;
      expect(message).not.toContain(secretUrl);
      expect(message).toMatch(/DATABASE_URL/);
    }
  });

  it("throws error when PORT is invalid", () => {
    expect(() =>
      parseValidEnv({
        DATABASE_URL: validDbUrl,
        PORT: "not-a-port",
      }),
    ).toThrow(/PORT/);

    expect(() =>
      parseValidEnv({
        DATABASE_URL: validDbUrl,
        PORT: "70000",
      }),
    ).toThrow(/PORT/);

    expect(() =>
      parseValidEnv({
        DATABASE_URL: validDbUrl,
        PORT: "0",
      }),
    ).toThrow(/PORT/);
  });

  it("throws error when NODE_ENV is unrecognized", () => {
    expect(() =>
      parseValidEnv({
        DATABASE_URL: validDbUrl,
        JWT_SECRET: validJwtSecret,
        NODE_ENV: "staging",
      }),
    ).toThrow(/NODE_ENV/);
  });

  it("parses optional storage configuration correctly", () => {
    const config = parseValidEnv({
      DATABASE_URL: validDbUrl,
      JWT_SECRET: validJwtSecret,
      STORAGE_PROVIDER: "cloudflare_r2",
      STORAGE_ENDPOINT: "https://account123.r2.cloudflarestorage.com",
      STORAGE_PUBLIC_ENDPOINT: "https://uploads.example.com",
      STORAGE_BUCKET_NAME: "streamflow-media",
      STORAGE_ACCESS_KEY_ID: "key_abc",
      STORAGE_SECRET_ACCESS_KEY: "secret_xyz",
      STORAGE_PRIVATE_BUCKET_NAME: "stream-flow-private",
    });

    expect(config.STORAGE_PROVIDER).toBe("cloudflare_r2");
    expect(config.STORAGE_ENDPOINT).toBe("https://account123.r2.cloudflarestorage.com");
    expect(config.STORAGE_PUBLIC_ENDPOINT).toBe("https://uploads.example.com");
    expect(config.STORAGE_BUCKET_NAME).toBe("streamflow-media");
    expect(config.STORAGE_ACCESS_KEY_ID).toBe("key_abc");
    expect(config.STORAGE_SECRET_ACCESS_KEY).toBe("secret_xyz");
    expect(config.STORAGE_PRIVATE_BUCKET_NAME).toBe("stream-flow-private");
  });

  it("requires a private bucket without echoing configuration values", () => {
    expect(() => parseApiEnv({ DATABASE_URL: validDbUrl, JWT_SECRET: validJwtSecret })).toThrow(
      /STORAGE_PRIVATE_BUCKET_NAME/,
    );
  });

  it("requires explicit storage credentials in production", () => {
    expect(() =>
      parseApiEnv({
        NODE_ENV: "production",
        DATABASE_URL: validDbUrl,
        JWT_SECRET: validJwtSecret,
        STORAGE_PRIVATE_BUCKET_NAME: "stream-flow-private",
      }),
    ).toThrow(/STORAGE_ACCESS_KEY_ID/);
  });

  it("requires Cloudflare cache purge credentials in a media worker with a public R2 CDN", () => {
    expect(() =>
      parseServiceEnv(
        {
          DATABASE_URL: validDbUrl,
          STORAGE_PROVIDER: "cloudflare_r2",
          STORAGE_PRIVATE_BUCKET_NAME: "stream-flow-private",
          STORAGE_PUBLIC_URL: "https://media.example.com",
        },
        { requireStorage: true },
      ),
    ).toThrow(/CLOUDFLARE_ZONE_ID/);
  });

  it("allows non-API services to run without receiving the JWT secret", () => {
    const config = parseServiceEnv({
      NODE_ENV: "production",
      DATABASE_URL: validDbUrl,
      KAFKA_BROKERS: "kafka.internal:9093",
    });

    expect(config.JWT_SECRET).toBeUndefined();
    expect(config.DATABASE_URL).toBe(validDbUrl);
  });

  it("parses relay timing overrides and limits the batch and backoff settings", () => {
    expect(
      parseEventRelayEnv({
        DATABASE_URL: validDbUrl,
        EVENT_RELAY_BATCH_SIZE: "100",
        EVENT_RELAY_POLL_INTERVAL_MS: "250",
        EVENT_RELAY_MAX_BATCHES_PER_POLL: "5",
        EVENT_RELAY_LEASE_MS: "10000",
      }),
    ).toMatchObject({
      EVENT_RELAY_BATCH_SIZE: 100,
      EVENT_RELAY_POLL_INTERVAL_MS: 250,
      EVENT_RELAY_MAX_BATCHES_PER_POLL: 5,
      EVENT_RELAY_MAX_BACKOFF_MS: 30_000,
      EVENT_RELAY_LEASE_MS: 10_000,
    });
    expect(() =>
      parseEventRelayEnv({ DATABASE_URL: validDbUrl, EVENT_RELAY_BATCH_SIZE: "1001" }),
    ).toThrow(/EVENT_RELAY_BATCH_SIZE/);
    expect(() =>
      parseEventRelayEnv({ DATABASE_URL: validDbUrl, EVENT_RELAY_MAX_BACKOFF_MS: "500" }),
    ).toThrow(/EVENT_RELAY_MAX_BACKOFF_MS/);
  });

  it("requires storage credentials for a production media worker", () => {
    expect(() =>
      parseServiceEnv(
        {
          NODE_ENV: "production",
          DATABASE_URL: validDbUrl,
        },
        { requireStorage: true },
      ),
    ).toThrow(/STORAGE_ENDPOINT/);

    const config = parseServiceEnv(
      {
        NODE_ENV: "production",
        DATABASE_URL: validDbUrl,
        STORAGE_PROVIDER: "minio",
        STORAGE_ENDPOINT: "http://minio:9000",
        STORAGE_BUCKET_NAME: "streamflow-media-dev",
        STORAGE_PRIVATE_BUCKET_NAME: "streamflow-media-dev-private",
        STORAGE_ACCESS_KEY_ID: "worker-access",
        STORAGE_SECRET_ACCESS_KEY: "worker-secret",
      },
      { requireStorage: true },
    );

    expect(config.STORAGE_PROVIDER).toBe("minio");
    expect(config.JWT_SECRET).toBeUndefined();
  });

  it("parses an optional KKPhim origin and request timeout", () => {
    const config = parseValidEnv({
      DATABASE_URL: validDbUrl,
      JWT_SECRET: validJwtSecret,
      KKPHIM_API_BASE_URL: "https://mirror.example/",
      KKPHIM_TIMEOUT_MS: "15000",
    });
    expect(config.KKPHIM_API_BASE_URL).toBe("https://mirror.example");
    expect(config.KKPHIM_TIMEOUT_MS).toBe(15000);
  });

  it.each([
    "ftp://example.com",
    "https://user:secret@example.com",
    "https://example.com/api",
    "https://example.com?x=1",
    "not-a-url",
  ])("rejects an invalid KKPhim origin %s", (origin) => {
    expect(() =>
      parseValidEnv({
        DATABASE_URL: validDbUrl,
        JWT_SECRET: validJwtSecret,
        KKPHIM_API_BASE_URL: origin,
      }),
    ).toThrow(/KKPHIM_API_BASE_URL/);
  });

  it.each(["0", "-1", "60001", "fast", "1.5"])(
    "rejects an invalid KKPhim timeout %s",
    (timeout) => {
      expect(() =>
        parseValidEnv({
          DATABASE_URL: validDbUrl,
          JWT_SECRET: validJwtSecret,
          KKPHIM_TIMEOUT_MS: timeout,
        }),
      ).toThrow(/KKPHIM_TIMEOUT_MS/);
    },
  );
});

import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { DiscoverySourceSchema } from "@streamflow/contracts";
import jwt from "jsonwebtoken";
import { z } from "zod";

const TOKEN_ISSUER = "streamflow-api";
const TOKEN_AUDIENCE = "streamflow-discovery";
const TOKEN_TYPE = "streamflow-discovery+jwt";
const TOKEN_PURPOSE = "discovery-view-v1";
const TOKEN_LIFETIME_SECONDS = 60 * 60;

const TrackingContextSchema = z
  .object({
    viewId: z.string().uuid(),
    source: DiscoverySourceSchema,
    mediaIds: z.array(z.string().uuid()).min(1).max(10),
    experiment: z.enum(["control", "treatment"]).optional(),
    accountKey: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    experimentVersion: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/)
      .optional(),
    retentionKey: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    purpose: z.literal(TOKEN_PURPOSE),
    iss: z.literal(TOKEN_ISSUER),
    aud: z.literal(TOKEN_AUDIENCE),
    iat: z.number().int().nonnegative(),
    exp: z.number().int().positive(),
  })
  .strict()
  .refine(
    (value) =>
      Boolean(value.experiment) === Boolean(value.accountKey) &&
      Boolean(value.experimentVersion) === Boolean(value.retentionKey) &&
      (!value.experimentVersion || Boolean(value.experiment)),
  )
  .refine((value) => value.source !== "personalized" || value.experiment === "treatment")
  .refine((value) => new Set(value.mediaIds).size === value.mediaIds.length)
  .refine((value) => value.exp > value.iat && value.exp - value.iat <= TOKEN_LIFETIME_SECONDS);

export type DiscoveryTrackingContext = Pick<
  z.infer<typeof TrackingContextSchema>,
  | "viewId"
  | "source"
  | "mediaIds"
  | "experiment"
  | "accountKey"
  | "experimentVersion"
  | "retentionKey"
>;

function signingKey(secret: string): Buffer {
  return createHmac("sha256", secret).update("streamflow.discovery.tracking.v1").digest();
}

function accountKey(secret: string, userId: string): string {
  const key = createHmac("sha256", secret).update("streamflow.recommendations.account.v1").digest();
  return createHmac("sha256", key).update(userId).digest("hex");
}

/** Domain-separated pseudonymous identity reserved for recommendation retention. */
export function recommendationRetentionKey(secret: string, userId: string): string {
  const key = createHmac("sha256", secret)
    .update("streamflow.recommendations.retention.v1")
    .digest();
  return createHmac("sha256", key).update(userId).digest("hex");
}

/** Account assignment is stable across requests and token refreshes. */
export function recommendationExperiment(
  secret: string,
  userId: string,
  rolloutPercent: number,
): "control" | "treatment" {
  const key = createHmac("sha256", secret).update("streamflow.recommendations.cohort.v1").digest();
  const bucket = createHmac("sha256", key).update(userId).digest().readUInt32BE(0) % 100;
  return bucket < rolloutPercent ? "treatment" : "control";
}

export function discoveryContextMatchesAccount(
  secret: string,
  context: DiscoveryTrackingContext,
  userId: string,
): boolean {
  return (
    !context.accountKey ||
    timingSafeEqual(
      Buffer.from(context.accountKey, "hex"),
      Buffer.from(accountKey(secret, userId), "hex"),
    )
  );
}

export function createDiscoveryToken(
  secret: string,
  source: DiscoveryTrackingContext["source"],
  mediaIds: string[],
  experiment?: {
    variant: "control" | "treatment";
    userId: string;
    experimentVersion?: string;
  },
): string {
  const experimentVersion = experiment?.experimentVersion ?? "local-v1";
  if (experiment && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(experimentVersion)) {
    throw new Error("Invalid recommendation experiment version");
  }
  return jwt.sign(
    {
      viewId: randomUUID(),
      source,
      mediaIds,
      purpose: TOKEN_PURPOSE,
      ...(experiment
        ? {
            experiment: experiment.variant,
            accountKey: accountKey(secret, experiment.userId),
            experimentVersion,
            retentionKey: recommendationRetentionKey(secret, experiment.userId),
          }
        : {}),
    },
    signingKey(secret),
    {
      algorithm: "HS256",
      header: { alg: "HS256", typ: TOKEN_TYPE },
      audience: TOKEN_AUDIENCE,
      issuer: TOKEN_ISSUER,
      expiresIn: TOKEN_LIFETIME_SECONDS,
    },
  );
}

/** This token is exposure context only; it is never accepted as account authentication. */
export function verifyDiscoveryToken(secret: string, token: string): DiscoveryTrackingContext {
  const verified = jwt.verify(token, signingKey(secret), {
    algorithms: ["HS256"],
    audience: TOKEN_AUDIENCE,
    issuer: TOKEN_ISSUER,
    maxAge: TOKEN_LIFETIME_SECONDS,
    complete: true,
  });
  if (
    typeof verified !== "object" ||
    verified.header.typ !== TOKEN_TYPE ||
    verified.header.alg !== "HS256" ||
    Object.keys(verified.header).some((key) => key !== "typ" && key !== "alg")
  ) {
    throw new Error("Invalid discovery token header");
  }
  const parsed = TrackingContextSchema.parse(verified.payload);
  if (parsed.iat > Math.floor(Date.now() / 1000)) {
    throw new Error("Invalid discovery token issue time");
  }
  return {
    viewId: parsed.viewId,
    source: parsed.source,
    mediaIds: parsed.mediaIds,
    ...(parsed.experiment
      ? {
          experiment: parsed.experiment,
          accountKey: parsed.accountKey,
          ...(parsed.experimentVersion && parsed.retentionKey
            ? {
                experimentVersion: parsed.experimentVersion,
                retentionKey: parsed.retentionKey,
              }
            : {}),
        }
      : {}),
  };
}

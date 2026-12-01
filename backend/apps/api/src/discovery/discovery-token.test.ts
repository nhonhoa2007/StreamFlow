import { createHmac, randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import { describe, expect, it } from "vitest";
import { createDiscoveryToken, verifyDiscoveryToken } from "./discovery-token.js";

describe("discovery recommendation retention context", () => {
  const secret = "retention-context-test-secret-that-is-long-enough";

  it("round trips a versioned retention key only on recommendation experiment tokens", () => {
    const token = createDiscoveryToken(
      "secret",
      "recent",
      ["11111111-1111-4111-8111-111111111111"],
      {
        variant: "control",
        userId: "account-a",
        experimentVersion: "local-v1",
      },
    );
    const decoded = jwt.decode(token) as Record<string, unknown>;
    expect(decoded).toMatchObject({ experiment: "control", experimentVersion: "local-v1" });
    expect(decoded.retentionKey).toMatch(/^[a-f0-9]{64}$/);
    expect(decoded.accountKey).toMatch(/^[a-f0-9]{64}$/);
    expect(decoded.retentionKey).not.toBe(decoded.accountKey);
    expect(verifyDiscoveryToken("secret", token)).toMatchObject({
      experiment: "control",
      experimentVersion: "local-v1",
      retentionKey: decoded.retentionKey,
    });
  });

  it("keeps ordinary trending tokens free of recommendation retention context", () => {
    const token = createDiscoveryToken("secret", "trending", [
      "11111111-1111-4111-8111-111111111111",
    ]);
    const decoded = jwt.decode(token) as Record<string, unknown>;
    expect(decoded).not.toHaveProperty("experimentVersion");
    expect(decoded).not.toHaveProperty("retentionKey");
    expect(verifyDiscoveryToken("secret", token)).not.toHaveProperty("retentionKey");
  });

  it("continues to verify existing signed experiment tokens during the one-hour token lifetime", () => {
    const legacyToken = jwt.sign(
      {
        viewId: randomUUID(),
        source: "recent",
        mediaIds: ["11111111-1111-4111-8111-111111111111"],
        experiment: "control",
        accountKey: "a".repeat(64),
        purpose: "discovery-view-v1",
      },
      createHmac("sha256", "secret").update("streamflow.discovery.tracking.v1").digest(),
      {
        algorithm: "HS256",
        header: { alg: "HS256", typ: "streamflow-discovery+jwt" },
        audience: "streamflow-discovery",
        issuer: "streamflow-api",
        expiresIn: 3600,
      },
    );
    expect(verifyDiscoveryToken("secret", legacyToken)).toMatchObject({
      experiment: "control",
      accountKey: "a".repeat(64),
    });
  });
});

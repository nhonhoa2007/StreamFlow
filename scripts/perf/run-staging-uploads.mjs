#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { basename } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    count: { type: "string", default: "1" },
    "interval-seconds": { type: "string", default: "15" },
    publish: { type: "boolean", default: false },
    help: { type: "boolean", default: false },
  },
});

function origin(value, variable) {
  const url = URL.parse(value ?? "");
  if (!url || !["http:", "https:"].includes(url.protocol) || url.href !== `${url.origin}/`) {
    throw new Error(`${variable} must be an HTTP(S) origin`);
  }
  return url.origin;
}

async function requestJson(url, label, { body, token, method = "GET" } = {}) {
  const headers = new Headers();
  if (body) headers.set("Content-Type", "application/json");
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`${label} returned HTTP ${response.status}`);
  }
  return response.json();
}

async function publishFixture(request, token, mediaId) {
  const detailPath = `/v1/me/media/${mediaId}`;
  const deadline = performance.now() + 180_000;
  while (performance.now() < deadline) {
    const item = await request(detailPath, "Upload status", { token });
    if (item.publicationStatus === "PUBLISHED") return;
    if (item.processingStatus === "FAILED" || item.publicationStatus === "FAILED") {
      throw new Error(`Processing or publication failed for media ${mediaId}`);
    }
    if (item.moderationStatus === "PENDING_REVIEW") {
      await request(`/v1/admin/reviews/${mediaId}/approve`, "Approve fixture", {
        method: "POST",
        token,
        body: { expectedVersion: item.version },
      });
    }
    await delay(1000);
  }
  throw new Error(`Publication timed out for media ${mediaId}`);
}

async function main() {
  if (values.help) {
    console.log(
      "Usage: node scripts/perf/run-staging-uploads.mjs video.mp4 [--count 1] [--interval-seconds 15] [--publish]\n" +
        "Set STREAMFLOW_LOAD_API_URL, STREAMFLOW_LOAD_UPLOAD_ORIGIN, STREAMFLOW_LOAD_UPLOAD_EMAIL " +
        "and STREAMFLOW_LOAD_UPLOAD_PASSWORD. Use --publish with a staging admin to seed one playback fixture.",
    );
    return;
  }
  const [filename] = positionals;
  const count = Number(values.count);
  const intervalSeconds = Number(values["interval-seconds"]);
  if (
    positionals.length !== 1 ||
    !filename.toLowerCase().endsWith(".mp4") ||
    !Number.isSafeInteger(count) ||
    count < 1 ||
    (values.publish && count !== 1) ||
    !Number.isSafeInteger(intervalSeconds) ||
    intervalSeconds < 0 ||
    intervalSeconds > 3600
  ) {
    throw new Error(
      "Specify an MP4, a positive upload count and a 0–3600s interval. Use --help for options.",
    );
  }

  const apiOrigin = origin(process.env.STREAMFLOW_LOAD_API_URL, "STREAMFLOW_LOAD_API_URL");
  const uploadOrigin = origin(
    process.env.STREAMFLOW_LOAD_UPLOAD_ORIGIN,
    "STREAMFLOW_LOAD_UPLOAD_ORIGIN",
  );
  const email = process.env.STREAMFLOW_LOAD_UPLOAD_EMAIL;
  const password = process.env.STREAMFLOW_LOAD_UPLOAD_PASSWORD;
  if (!email || !password) throw new Error("Set the staging upload account email and password");
  const file = await stat(filename);
  if (!file.isFile() || file.size === 0) throw new Error("Expected a nonempty MP4 file");
  const request = (path, label, options) => requestJson(`${apiOrigin}${path}`, label, options);

  for (let index = 0; index < count; index++) {
    const { accessToken, user } = await request("/v1/auth/login", "Upload login", {
      method: "POST",
      body: { email, password },
    });
    if (!accessToken || (values.publish && user?.role !== "ADMIN")) {
      throw new Error("Upload login must return a token and --publish requires an admin");
    }
    const started = performance.now();
    const upload = await request("/v1/uploads/init", "Initialize upload", {
      method: "POST",
      token: accessToken,
      body: {
        title: `Staging ${randomUUID()}`,
        filename: basename(filename),
        mimeType: "video/mp4",
        expectedSize: file.size,
        type: "VIDEO",
      },
    });
    const putUrl = URL.parse(upload.presignedUrl);
    if (!putUrl || putUrl.origin !== uploadOrigin || putUrl.username || putUrl.password) {
      throw new Error("Upload URL origin must match STREAMFLOW_LOAD_UPLOAD_ORIGIN");
    }
    const result = await fetch(putUrl, {
      method: "PUT",
      headers: { "Content-Type": "video/mp4", "Content-Length": String(file.size) },
      body: createReadStream(filename),
      duplex: "half",
      redirect: "error",
      signal: AbortSignal.timeout(120_000),
    });
    await result.body?.cancel();
    if (!result.ok) throw new Error(`Direct upload returned HTTP ${result.status}`);
    await request(`/v1/uploads/${upload.uploadId}/complete`, "Complete upload", {
      method: "POST",
      token: accessToken,
    });
    const uploadMs = Math.round(performance.now() - started);

    if (values.publish) {
      await publishFixture(request, accessToken, upload.mediaId);
      const manifest = await request(
        `/v1/playback/${upload.mediaId}/manifest`,
        "Published manifest",
      );
      if (!manifest.masterPlaylistUrl) throw new Error("Published fixture has no HLS playlist URL");
    }
    console.log(
      JSON.stringify({
        mediaId: upload.mediaId,
        uploadMs,
        ...(values.publish ? { publishedMs: Math.round(performance.now() - started) } : {}),
      }),
    );
    if (index + 1 < count) await delay(intervalSeconds * 1000);
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Staging upload failed");
  process.exitCode = 1;
}

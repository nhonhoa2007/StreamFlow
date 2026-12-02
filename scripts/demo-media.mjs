import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { hashPassword } from "../backend/apps/api/dist/auth/crypto.util.js";
import { createDatabase } from "../backend/packages/database/dist/src/index.js";

const apiOrigin = `http://${process.env.HOST ?? "127.0.0.1"}:${process.env.PORT ?? "13000"}`;
const storageOrigin = process.env.STORAGE_ENDPOINT;
const databasePort = process.env.STREAMFLOW_DEMO_POSTGRES_PORT ?? "15432";
const databaseUrl = process.env.DATABASE_URL;
const fixtures = process.argv[2];
if (
  !fixtures ||
  databaseUrl !==
    `postgres://streamflow:streamflow-demo@127.0.0.1:${databasePort}/streamflow_demo` ||
  process.env.STORAGE_ENDPOINT !== storageOrigin ||
  process.env.STORAGE_BUCKET_NAME !== "streamflow-demo" ||
  process.env.STORAGE_PRIVATE_BUCKET_NAME !== "streamflow-demo-private"
) {
  throw new Error("Run this script through make demo with the isolated demo services.");
}

const db = createDatabase(databaseUrl);
async function request(path, { method = "GET", token, body } = {}) {
  const response = await fetch(`${apiOrigin}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`${method} ${path} failed with HTTP ${response.status}`);
  return response.json();
}

async function provisionDemoAdmin() {
  const email = "demo-admin@streamflow.test";
  const password =
    process.env.STREAMFLOW_DEMO_ADMIN_PASSWORD || `${randomBytes(24).toString("hex")}A1`;
  const passwordHash = await hashPassword(password);
  const [user] = await db.client`
    INSERT INTO users (email, password_hash, role)
    VALUES (${email}, ${passwordHash}, 'ADMIN')
    ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = 'ADMIN'
    RETURNING id
  `;
  const { accessToken } = await request("/v1/auth/login", {
    method: "POST",
    body: { email, password },
  });
  return { id: user.id, token: accessToken };
}

async function uploadFixture(admin, { title, filename, mimeType, type }) {
  const [previous] = await db.client`
    SELECT id, version, processing_status FROM media
    WHERE owner_id = ${admin.id} AND title = ${title} AND deleted_at IS NULL
      AND processing_run_id IS NOT NULL
    ORDER BY created_at DESC LIMIT 1
  `;
  const token = admin.token;
  if (previous?.processing_status === "FAILED") {
    await request(`/v1/me/media/${previous.id}/retry-processing`, {
      token,
      method: "POST",
      body: { expectedVersion: previous.version },
    });
    return previous.id;
  }
  if (previous) return previous.id;

  const file = await readFile(join(fixtures, filename));
  const upload = await request("/v1/uploads/init", {
    token,
    method: "POST",
    body: { title, filename, mimeType, expectedSize: file.length, type },
  });
  const put = await fetch(upload.presignedUrl, {
    method: "PUT",
    headers: { "Content-Type": mimeType },
    body: file,
    signal: AbortSignal.timeout(10000),
  });
  if (!put.ok) throw new Error(`Demo storage upload failed with HTTP ${put.status}`);
  await request(`/v1/uploads/${upload.uploadId}/complete`, { token, method: "POST" });
  return upload.mediaId;
}

async function publishFixture(admin, fixture) {
  const id = await uploadFixture(admin, fixture);
  const token = admin.token;
  const deadline = Date.now() + 120000;
  while (true) {
    const media = await request(`/v1/me/media/${id}`, { token });
    if (media.publicationStatus === "PUBLISHED") break;
    if (media.processingStatus === "FAILED") {
      throw new Error(`Demo processing failed: ${media.errorMessage ?? "worker error"}`);
    }
    if (media.moderationStatus === "PENDING_REVIEW") {
      await request(`/v1/admin/reviews/${id}/approve`, {
        token,
        method: "POST",
        body: { expectedVersion: media.version },
      });
    } else if (media.publicationStatus === "FAILED") {
      throw new Error(`Demo publication failed: ${media.errorMessage ?? "worker error"}`);
    }
    if (Date.now() >= deadline) throw new Error(`Demo publication timed out for ${fixture.title}`);
    await delay(1000);
  }

  const manifest = await request(`/v1/playback/${id}/manifest`);
  const source = new URL(manifest.masterPlaylistUrl);
  if (
    source.origin !== storageOrigin ||
    !source.pathname.startsWith("/streamflow-demo/published/")
  ) {
    throw new Error("Demo playback must use a published playlist in local storage");
  }
  const asset = await fetch(source, { signal: AbortSignal.timeout(10000) });
  if (!asset.ok) throw new Error(`Demo playback asset returned HTTP ${asset.status}`);
  if (!(await asset.text()).startsWith("#EXTM3U")) {
    throw new Error("Demo HLS master is not a playlist");
  }
  console.log(`${fixture.title} is available at http://127.0.0.1:13001/media/${id}`);
}

try {
  const admin = await provisionDemoAdmin();
  await publishFixture(admin, {
    title: "StreamFlow Demo Video",
    filename: "demo.mp4",
    mimeType: "video/mp4",
    type: "VIDEO",
  });
  await publishFixture(admin, {
    title: "StreamFlow Demo Audio",
    filename: "demo.mp3",
    mimeType: "audio/mpeg",
    type: "AUDIO",
  });
} finally {
  await db.close();
}

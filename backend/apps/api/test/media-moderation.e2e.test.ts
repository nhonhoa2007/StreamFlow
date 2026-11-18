import "reflect-metadata";
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import {
  type DatabaseHandle,
  claimMediaTasks,
  createDatabase,
  runMigrations,
} from "@streamflow/database";
import { type TestDatabaseInstance, startTestDatabase } from "@streamflow/database/test-helper";
import { type MinioTestFixture, createMinioTestFixture } from "@streamflow/storage/test-helper";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.module.js";
import { type TestRedisInstance, startTestRedis } from "./redis-test-helper.js";

const storageEndpoint = process.env.STORAGE_TEST_ENDPOINT;
const run = storageEndpoint ? describe : describe.skip;
const exec = promisify(execFile);
const jwtSecret = "streamflow-media-moderation-local-test-only";
const queueName = `moderation-e2e-${randomUUID()}`;

function firstReference(playlist: string): string {
  const path = playlist.split(/\r?\n/).find((line) => line && !line.startsWith("#"));
  if (!path) throw new Error("The HLS playlist has no child resource");
  return path;
}

run("moderation across API, PostgreSQL, Redis, MinIO and FFmpeg", () => {
  let testDb: TestDatabaseInstance;
  let db: DatabaseHandle;
  let redis: TestRedisInstance | undefined;
  let redisUrl: string;
  let storage: MinioTestFixture;
  let api: NestFastifyApplication;
  let worker: ChildProcess | undefined;
  let workerError = "";
  let files: string;

  beforeAll(async () => {
    const endpoint = new URL(storageEndpoint ?? "");
    if (!["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname)) {
      throw new Error("Moderation integration fixtures require a loopback MinIO endpoint");
    }
    storage = await createMinioTestFixture({
      endpoint: endpoint.origin,
      accessKeyId: process.env.STORAGE_TEST_ACCESS_KEY_ID ?? "minioadmin",
      secretAccessKey: process.env.STORAGE_TEST_SECRET_ACCESS_KEY ?? "minioadmin",
    });
    testDb = await startTestDatabase();
    await runMigrations(testDb.databaseUrl);
    db = createDatabase(testDb.databaseUrl);
    redis = await startTestRedis();
    redisUrl = redis.redisUrl;
    files = await mkdtemp(join(tmpdir(), "moderation-e2e-"));
    api = await buildApp(
      {
        NODE_ENV: "test",
        DATABASE_URL: testDb.databaseUrl,
        JWT_SECRET: jwtSecret,
        REDIS_URL: redisUrl,
        MEDIA_TASK_QUEUE_NAME: queueName,
        STORAGE_PROVIDER: "minio",
        STORAGE_ENDPOINT: storage.settings.endpoint,
        STORAGE_BUCKET_NAME: storage.settings.publicBucket,
        STORAGE_PRIVATE_BUCKET_NAME: storage.settings.privateBucket,
        STORAGE_ACCESS_KEY_ID: storage.settings.accessKeyId,
        STORAGE_SECRET_ACCESS_KEY: storage.settings.secretAccessKey,
        STORAGE_PUBLIC_URL: `${storage.settings.endpoint}/${storage.settings.publicBucket}`,
      },
      db,
    );
    await api.init();
    await api.getHttpAdapter().getInstance().ready();
  }, 30_000);

  function startWorker() {
    workerError = "";
    worker = spawn(
      process.execPath,
      [new URL("../../media-worker/dist/index.js", import.meta.url).pathname],
      {
        env: {
          ...process.env,
          NODE_ENV: "test",
          DATABASE_URL: testDb.databaseUrl,
          REDIS_URL: redisUrl,
          MEDIA_TASK_QUEUE_NAME: queueName,
          STORAGE_PROVIDER: "minio",
          STORAGE_ENDPOINT: storage.settings.endpoint,
          STORAGE_BUCKET_NAME: storage.settings.publicBucket,
          STORAGE_PRIVATE_BUCKET_NAME: storage.settings.privateBucket,
          STORAGE_ACCESS_KEY_ID: storage.settings.accessKeyId,
          STORAGE_SECRET_ACCESS_KEY: storage.settings.secretAccessKey,
        },
        stdio: ["ignore", "ignore", "pipe"],
      },
    );
    worker.stderr?.on("data", (chunk) => {
      workerError = (workerError + String(chunk)).slice(-2000);
    });
  }

  async function stopWorker() {
    if (!worker || worker.exitCode !== null || worker.signalCode !== null) return;
    const exited = once(worker, "exit");
    worker.kill("SIGTERM");
    await Promise.race([exited, delay(5000, undefined, { ref: false })]);
    if (worker.exitCode === null && worker.signalCode === null) {
      worker.kill("SIGKILL");
      await exited;
    }
  }

  afterAll(async () => {
    await stopWorker();
    await api?.close();
    await redis?.cleanup();
    await db?.close();
    await testDb?.cleanup();
    await storage?.cleanup();
    if (files) await rm(files, { recursive: true, force: true });
  }, 20_000);

  async function register(email: string) {
    const password = `Moderation-${randomUUID()}-1`;
    const result = await api.inject({
      method: "POST",
      url: "/v1/auth/register",
      payload: { email, password },
    });
    expect(result.statusCode).toBe(201);
    return { password, accessToken: result.json().accessToken as string };
  }

  function headers(token: string) {
    return { authorization: `Bearer ${token}` };
  }

  async function readPrivateGraph(mediaId: string, token: string) {
    const capability = await api.inject({
      method: "POST",
      url: `/v1/me/media/${mediaId}/preview`,
      headers: headers(token),
    });
    expect(capability.statusCode).toBe(201);
    const master = new URL(capability.json().manifest.masterPlaylistUrl);
    const masterReply = await api.inject({ method: "GET", url: master.pathname });
    expect(masterReply.statusCode).toBe(200);
    const variant = new URL(firstReference(masterReply.body), master);
    const variantReply = await api.inject({ method: "GET", url: variant.pathname });
    expect(variantReply.statusCode).toBe(200);
    const segment = new URL(firstReference(variantReply.body), variant);
    const range = await api.inject({
      method: "GET",
      url: segment.pathname,
      headers: { range: "bytes=0-15" },
    });
    expect(range.statusCode).toBe(206);
    expect(range.rawPayload.length).toBe(16);
    expect(range.headers["cache-control"]).toBe("private, no-store");
  }

  it("recovers after Redis loss and an interrupted publication copy", async () => {
    const owner = await register("owner@moderation-e2e.test");
    const other = await register("other@moderation-e2e.test");
    const adminEmail = "admin@moderation-e2e.test";
    const admin = await register(adminEmail);
    await db.client`UPDATE users SET role = 'ADMIN' WHERE email = ${adminEmail}`;
    const login = await api.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { email: adminEmail, password: admin.password },
    });
    expect(login.statusCode).toBe(200);
    const adminToken = login.json().accessToken as string;

    const audioFile = join(files, "sample.wav");
    await exec("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=2",
      "-c:a",
      "pcm_s16le",
      audioFile,
    ]);
    const wav = await readFile(audioFile);
    const init = await api.inject({
      method: "POST",
      url: "/v1/uploads/init",
      headers: headers(owner.accessToken),
      payload: {
        type: "AUDIO",
        title: "Moderation recovery",
        filename: "sample.wav",
        mimeType: "audio/wav",
        expectedSize: wav.length,
      },
    });
    expect(init.statusCode).toBe(201);
    const { uploadId, mediaId, presignedUrl } = init.json();
    const put = await fetch(presignedUrl, {
      method: "PUT",
      headers: { "Content-Type": "audio/wav" },
      body: new Uint8Array(wav),
      signal: AbortSignal.timeout(10_000),
    });
    expect(put.status).toBe(200);
    const original = new URL(presignedUrl);
    original.search = "";
    expect((await fetch(original)).status).toBe(403);

    await redis?.cleanup();
    redis = undefined;
    const complete = () =>
      api.inject({
        method: "POST",
        url: `/v1/uploads/${uploadId}/complete`,
        headers: headers(owner.accessToken),
      });
    const completed = (await complete()).json();
    expect(completed.status).toBe("UPLOADED");
    expect((await complete()).json().status).toBe("ALREADY_COMPLETED");
    const pending =
      await db.client`SELECT kind, status FROM media_tasks WHERE media_id = ${mediaId}::uuid`;
    expect([...pending]).toEqual([{ kind: "TRANSCODE", status: "PENDING" }]);

    await db.client.begin(async (tx) => {
      await tx`UPDATE media SET processing_status = 'FAILED' WHERE id = ${mediaId}::uuid`;
      await tx`UPDATE transcode_jobs SET status = 'FAILED' WHERE id = ${completed.processingRunId}::uuid`;
      await tx`UPDATE media_tasks SET status = 'FAILED' WHERE media_id = ${mediaId}::uuid`;
    });
    const edited = await api.inject({
      method: "PATCH",
      url: `/v1/me/media/${mediaId}`,
      headers: headers(owner.accessToken),
      payload: { expectedVersion: 1, title: "Moderation recovery after edit" },
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().version).toBe(2);
    const retried = await api.inject({
      method: "POST",
      url: `/v1/me/media/${mediaId}/retry-processing`,
      headers: headers(owner.accessToken),
      payload: { expectedVersion: 2 },
    });
    expect(retried.statusCode).toBe(201);

    const [interrupted] = await claimMediaTasks(db, {
      limit: 1,
      workerId: "interrupted-transcode",
      leaseMs: 30_000,
    });
    const staleKey = `processed/${mediaId}/${completed.processingRunId}/${randomUUID()}/segment.ts`;
    await storage.store.uploadDerivative("PRIVATE", staleKey, audioFile, "video/mp2t");
    await db.client.begin(async (tx) => {
      await tx`UPDATE media SET processing_status = 'PROCESSING' WHERE id = ${mediaId}::uuid`;
      await tx`UPDATE media_tasks SET lease_expires_at = now() - interval '1 second' WHERE id = ${interrupted.id}::uuid`;
    });
    startWorker();
    redis = await startTestRedis(Number(new URL(redisUrl).port));

    const detailPath = `/v1/me/media/${mediaId}`;
    async function detail() {
      if (worker?.exitCode) throw new Error(`Test media worker exited: ${workerError}`);
      const response = await api.inject({
        method: "GET",
        url: detailPath,
        headers: headers(owner.accessToken),
      });
      expect(response.statusCode).toBe(200);
      return response.json();
    }
    await expect
      .poll(async () => (await detail()).moderationStatus, { timeout: 30_000 })
      .toBe("PENDING_REVIEW");
    expect(await storage.store.head("PRIVATE", staleKey)).toBeNull();
    expect(
      (await api.inject({ method: "GET", url: detailPath, headers: headers(other.accessToken) }))
        .statusCode,
    ).toBe(404);
    expect((await api.inject({ method: "GET", url: `/v1/media/${mediaId}` })).statusCode).toBe(404);
    await readPrivateGraph(mediaId, owner.accessToken);
    await readPrivateGraph(mediaId, adminToken);

    const version = (await detail()).version;
    await stopWorker();
    const approved = await api.inject({
      method: "POST",
      url: `/v1/admin/reviews/${mediaId}/approve`,
      headers: headers(adminToken),
      payload: { expectedVersion: version },
    });
    expect(approved.statusCode).toBe(201);
    const [task] = await claimMediaTasks(db, {
      limit: 1,
      workerId: "interrupted-publish",
      leaseMs: 30_000,
    });
    expect(task.payload.kind).toBe("PUBLISH");
    if (task.payload.kind !== "PUBLISH") throw new Error("Publication task missing");
    const { runId } = task.payload;
    const [segment] = await db.client<{ object_key: string; etag: string }[]>`
      SELECT object_key, etag FROM media_assets
      WHERE media_id = ${mediaId}::uuid AND processing_run_id = ${runId}::uuid
        AND storage_scope = 'PRIVATE' AND kind = 'HLS_SEGMENT'
      ORDER BY object_key LIMIT 1
    `;
    const publicPrefix = `published/${mediaId}/v${version}/${runId}/`;
    const copied = publicPrefix + segment.object_key.split("/").at(-1);
    await storage.store.copyDerivative(segment.object_key, copied, undefined, segment.etag);
    expect(await storage.store.head("PUBLIC", copied)).toBeTruthy();
    expect(await storage.store.head("PUBLIC", `${publicPrefix}master.m3u8`)).toBeNull();
    expect(
      (await api.inject({ method: "GET", url: `/v1/playback/${mediaId}/manifest` })).statusCode,
    ).toBe(404);

    // The worker disappeared after copying a segment and before committing publication.
    await db.client`UPDATE media_tasks SET lease_expires_at = now() - interval '1 second' WHERE id = ${task.id}::uuid`;
    startWorker();
    await expect
      .poll(async () => (await detail()).publicationStatus, { timeout: 30_000 })
      .toBe("PUBLISHED");
    const manifest = await api.inject({ method: "GET", url: `/v1/playback/${mediaId}/manifest` });
    expect(manifest.statusCode).toBe(200);
    const master = new URL(manifest.json().masterPlaylistUrl);
    expect(master.search).toBe("");
    expect(master.pathname).toContain(`/${storage.settings.publicBucket}/published/${mediaId}/`);
    const published = await fetch(master, { signal: AbortSignal.timeout(10_000) });
    expect(published.status).toBe(200);
    expect(await published.text()).toMatch(/^#EXTM3U/);
    const sources =
      await db.client`SELECT storage_scope FROM media_assets WHERE media_id = ${mediaId}::uuid AND kind = 'SOURCE_AUDIO'`;
    expect([...sources]).toEqual([{ storage_scope: "PRIVATE" }]);
    const [derivatives] = await db.client<{ private_count: number; public_count: number }[]>`
      SELECT count(*) FILTER (WHERE storage_scope = 'PRIVATE')::int AS private_count,
        count(*) FILTER (WHERE storage_scope = 'PUBLIC')::int AS public_count
      FROM media_assets WHERE media_id = ${mediaId}::uuid AND kind IN ('HLS_PLAYLIST', 'HLS_SEGMENT')
    `;
    expect(derivatives.private_count).toBeGreaterThanOrEqual(3);
    expect(derivatives.public_count).toBe(derivatives.private_count);
  }, 80_000);
});

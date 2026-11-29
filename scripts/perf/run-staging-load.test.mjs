import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { parseLoadOptions, readVodPlaylist, runStagingLoad } from "./run-staging-load.mjs";

const MEDIA_ID = "c17d7950-43f2-4edd-b1f3-952c0f621680";
const runCli = promisify(execFile);
const CLI_PATH = fileURLToPath(new URL("./run-staging-load.mjs", import.meta.url));
const MASTER = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=3000000,NAME="720p"
video/720.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=800000,NAME="360p"
video/360.m3u8
`;
const VARIANT = `#EXTM3U
#EXTINF:4.000,
segment0.ts
#EXTINF:4.000,
segment1.ts
#EXTINF:4.000,
segment2.ts
#EXT-X-ENDLIST
`;

test("validates load targets and chooses a fixed master rendition", () => {
  assert.throws(() => parseLoadOptions([], {}), /STREAMFLOW_LOAD_API_URL/);
  assert.throws(() => parseLoadOptions(["--mode", "cdn"], {}), /STREAMFLOW_LOAD_MANIFEST_URL/);
  assert.throws(
    () => parseLoadOptions(["--mode", "api"], { STREAMFLOW_LOAD_API_URL: "https://example.test" }),
    /STREAMFLOW_LOAD_MEDIA_ID/,
  );
  const url = "https://cdn.example.test/title/master.m3u8";
  assert.equal(readVodPlaylist(MASTER, url, "lowest").variantUrl.pathname, "/title/video/360.m3u8");
  assert.equal(readVodPlaylist(MASTER, url, "720p").variantUrl.pathname, "/title/video/720.m3u8");
  assert.throws(() => readVodPlaylist(MASTER, url, "1080p"), /rendition not found/);
  const result = readVodPlaylist(
    VARIANT,
    "https://cdn.example.test/title/video/360.m3u8",
    "lowest",
  );
  assert.deepEqual(
    result.segments.map(({ url, durationMs }) => [url.pathname, durationMs]),
    [
      ["/title/video/segment0.ts", 4000],
      ["/title/video/segment1.ts", 4000],
      ["/title/video/segment2.ts", 4000],
    ],
  );
});

async function body(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks));
}

async function fixture(
  t,
  { segmentStatus = 200, expiringLogin = false, priorSequences = {} } = {},
) {
  const received = {
    accounts: [],
    refreshes: [],
    starts: [],
    progress: [],
    segments: [],
    unexpected: [],
  };
  const json = (res, data) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(data));
  };
  const savedSequences = new Map(Object.entries(priorSequences));
  const server = createServer(async (req, res) => {
    const path = req.url;
    try {
      if (req.method === "POST" && path === "/v1/auth/register") {
        const { email, password } = await body(req);
        received.accounts.push({ email, password });
        const userId = `user-${received.accounts.length}`;
        res.statusCode = 201;
        res.setHeader("set-cookie", `refresh_token=${userId}; HttpOnly; Path=/v1/auth`);
        return json(res, { accessToken: userId, user: { id: userId } });
      }
      if (expiringLogin && req.method === "POST" && path === "/v1/auth/login") {
        received.accounts.push(await body(req));
        const exp = Math.floor(Date.now() / 1000) + 15;
        const payload = Buffer.from(JSON.stringify({ exp })).toString("base64url");
        res.setHeader("set-cookie", "refresh_token=before; HttpOnly; Secure; Path=/v1/auth");
        return json(res, {
          accessToken: `header.${payload}.signature`,
          user: { id: "login-user" },
        });
      }
      if (expiringLogin && req.method === "POST" && path === "/v1/auth/refresh") {
        received.refreshes.push(req.headers.cookie);
        res.setHeader("set-cookie", "refresh_token=after; HttpOnly; Secure; Path=/v1/auth");
        return json(res, { accessToken: "refreshed", user: { id: "login-user" } });
      }
      if (path === "/v1/media") return json(res, { items: [] });
      if (path === `/v1/playback/${MEDIA_ID}/manifest`) {
        return json(res, { masterPlaylistUrl: `http://${req.headers.host}/master.m3u8` });
      }
      if (req.method === "POST" && path === `/v1/playback/${MEDIA_ID}/start`) {
        const sessionId = req.headers.authorization.slice("Bearer ".length);
        received.starts.push(sessionId);
        res.statusCode = 201;
        return json(res, { sessionId, positionMs: 0 });
      }
      if (req.method === "PUT" && path.startsWith("/v1/playback/sessions/")) {
        const payload = await body(req);
        received.progress.push({
          path,
          authorization: req.headers.authorization,
          ...payload,
        });
        const sessionId = path.split("/").at(-2);
        const lastSequence = savedSequences.get(sessionId) ?? 0;
        if (payload.sequence <= lastSequence) {
          return json(res, { status: "ignored", reason: "stale_sequence", lastSequence });
        }
        savedSequences.set(sessionId, payload.sequence);
        return json(res, { status: "updated", lastSequence: payload.sequence });
      }
      if (path === "/master.m3u8") return res.end(MASTER);
      if (path === "/video/360.m3u8") return res.end(VARIANT);
      if (path.startsWith("/video/segment")) {
        received.segments.push(path);
        res.statusCode = segmentStatus;
        res.setHeader("content-type", "video/mp2t");
        return res.end(Buffer.from([0x47, 0x20]));
      }
      received.unexpected.push(path);
      res.statusCode = 404;
      return res.end();
    } catch (error) {
      received.unexpected.push(error.message);
      res.statusCode = 500;
      return res.end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { url: `http://127.0.0.1:${server.address().port}`, received };
}

test("mixed viewers download VOD and resync progress saved by another session", async (t) => {
  const { url, received } = await fixture(t, { priorSequences: { "user-2": 50 } });
  const report = await runStagingLoad(
    parseLoadOptions(
      ["--viewers", "2", "--duration-seconds", "11", "--catalog-interval-seconds", "3"],
      { STREAMFLOW_LOAD_API_URL: url, STREAMFLOW_LOAD_MEDIA_ID: MEDIA_ID },
    ),
  );

  assert.deepEqual(received.unexpected, []);
  assert.equal(new Set(received.accounts.map(({ email }) => email)).size, 2);
  assert.ok(received.accounts.every(({ email }) => email.endsWith("@streamflow.test")));
  assert.deepEqual(received.starts.sort(), ["user-1", "user-2"]);
  const progress = (userId) =>
    received.progress.filter(({ path }) => path === `/v1/playback/sessions/${userId}/progress`);
  assert.deepEqual(
    progress("user-1").map(({ sequence }) => sequence),
    [1],
  );
  assert.deepEqual(
    progress("user-2").map(({ sequence }) => sequence),
    [1, 51],
  );
  assert.equal(progress("user-2")[0].positionMs, progress("user-2")[1].positionMs);
  for (const { path, authorization, positionMs } of received.progress) {
    assert.equal(authorization, `Bearer ${path.split("/").at(-2)}`);
    assert.ok(positionMs >= 9900 && positionMs <= 11_000);
  }
  assert.equal(report.setup.readyAccounts, 2);
  assert.equal(report.launchedViewers, 2);
  assert.equal(report.playbackSessions, 2);
  assert.equal(report.hlsReadyViewers, 2);
  assert.equal(report.endpoints.catalog.requests, 8);
  assert.equal(report.endpoints.manifest.requests, 2);
  assert.equal(report.progressResyncs, 1);
  assert.equal(report.endpoints.progress.requests, 3);
  assert.equal(report.endpoints.progress.errors, 0);
  assert.equal(report.endpoints.hlsMaster.requests, 2);
  assert.equal(report.endpoints.hlsVariant.requests, 2);
  assert.equal(report.endpoints.hlsSegment.requests, 6);
  assert.equal(report.endpoints.hlsSegment.bytes, 12);
  assert.equal(report.endpoints.hlsSegment.errors, 0);
  assert.equal(typeof report.endpoints.hlsSegment.successfulLatencyMs.p95, "number");
  assert.ok(report.elapsedSeconds >= 10.9);
});

test("CDN mode records segment errors even when the playlists work", async (t) => {
  const { url, received } = await fixture(t, { segmentStatus: 503 });
  let report;
  await assert.rejects(
    runCli(process.execPath, [CLI_PATH, "--mode", "cdn", "--duration-seconds", "1"], {
      env: { ...process.env, STREAMFLOW_LOAD_MANIFEST_URL: `${url}/master.m3u8` },
    }),
    ({ code, stdout }) => {
      assert.equal(code, 1);
      report = JSON.parse(stdout);
      return true;
    },
  );
  assert.deepEqual(received.unexpected, []);
  assert.deepEqual(received.accounts, []);
  assert.equal(report.endpoints.catalog.requests, 0);
  assert.equal(report.hlsReadyViewers, 1);
  assert.equal(report.endpoints.hlsMaster.errors, 0);
  assert.equal(report.endpoints.hlsVariant.errors, 0);
  assert.deepEqual(report.endpoints.hlsSegment.failures, { http: 1 });
  assert.deepEqual(report.endpoints.hlsSegment.statuses, { 503: 1 });
  assert.equal(report.endpoints.hlsSegment.errorRate, 1);
  assert.equal(report.endpoints.hlsSegment.successfulLatencyMs.p95, null);
});

test("API mode logs in from a credentials file and refreshes before the JWT expires", async (t) => {
  const { url, received } = await fixture(t, { expiringLogin: true });
  const dir = await mkdtemp(join(tmpdir(), "streamflow-load-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const credentials = join(dir, "accounts.json");
  const output = join(dir, "report.json");
  const account = { email: "viewer@streamflow.test", password: "Fixture-Password123" };
  await writeFile(credentials, JSON.stringify([account]));

  const { stdout } = await runCli(
    process.execPath,
    [CLI_PATH, "--mode", "api", "--duration-seconds", "1", "--output", output],
    {
      env: {
        ...process.env,
        STREAMFLOW_LOAD_API_URL: url,
        STREAMFLOW_LOAD_MEDIA_ID: MEDIA_ID,
        STREAMFLOW_LOAD_CREDENTIALS_FILE: credentials,
      },
    },
  );

  assert.equal(stdout, "");
  const rawReport = await readFile(output, "utf8");
  const report = JSON.parse(rawReport);
  assert.deepEqual(received.accounts, [account]);
  assert.deepEqual(received.refreshes, ["refresh_token=before"]);
  assert.deepEqual(received.starts, ["refreshed"]);
  assert.deepEqual(received.segments, []);
  assert.equal(report.endpoints.login.requests, 1);
  assert.equal(report.endpoints.refresh.errors, 0);
  assert.equal(report.endpoints.playbackStart.requests, 1);
  assert.equal(report.endpoints.hlsMaster.requests, 0);
  assert.ok(!rawReport.includes(account.password));
});

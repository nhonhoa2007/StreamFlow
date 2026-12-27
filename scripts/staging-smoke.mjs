#!/usr/bin/env node
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
class SmokeFailure extends Error {}
function requireSmoke(value, message) {
  if (!value) throw new SmokeFailure(message);
}

export function loopbackUrl(value, base, target = false) {
  let url;
  try {
    url = new URL(value, base);
  } catch {
    throw new SmokeFailure("Invalid smoke URL");
  }
  requireSmoke(
    ["http:", "https:"].includes(url.protocol) &&
      LOCAL_HOSTS.has(url.hostname) &&
      !url.username &&
      !url.password &&
      !url.hash &&
      (!target || !url.search),
    "Smoke refuses non-loopback URLs, credentials, or invalid target components",
  );
  return url;
}

export function parseStagingArgs(argv, env = process.env) {
  const values = new Map();
  const allowed = new Set(["api-base", "web-base", "output", "state-file", "timeout-ms"]);
  for (const argument of argv) {
    const match = /^--([^=]+)=(.+)$/.exec(argument);
    requireSmoke(match && allowed.has(match[1]), "Use supported --name=value smoke options");
    requireSmoke(!values.has(match[1]), "Duplicate smoke option");
    values.set(match[1], match[2]);
  }
  const apiBase = loopbackUrl(
    values.get("api-base") ?? "https://127.0.0.1:18443",
    undefined,
    true,
  ).href.replace(/\/+$/, "");
  const webBase = loopbackUrl(values.get("web-base") ?? apiBase, undefined, true).href.replace(
    /\/+$/,
    "",
  );
  requireSmoke(values.get("output") && values.get("state-file"), "Set --output and --state-file");
  const output = path.resolve(values.get("output"));
  const stateFile = path.resolve(values.get("state-file"));
  requireSmoke(output !== stateFile, "Report and private state paths must differ");
  const timeoutMs = Number(values.get("timeout-ms") ?? 60_000);
  requireSmoke(
    Number.isInteger(timeoutMs) && timeoutMs >= 1000 && timeoutMs <= 120_000,
    "timeout-ms must be between 1000 and 120000",
  );
  const adminEmail = env.STREAMFLOW_SMOKE_ADMIN_EMAIL;
  const adminPassword = env.STREAMFLOW_SMOKE_ADMIN_PASSWORD;
  const userPassword = env.STREAMFLOW_SMOKE_USER_PASSWORD;
  requireSmoke(
    adminEmail && adminPassword && userPassword,
    "Set STREAMFLOW_SMOKE_ADMIN_EMAIL, STREAMFLOW_SMOKE_ADMIN_PASSWORD, and STREAMFLOW_SMOKE_USER_PASSWORD",
  );
  return {
    apiBase,
    webBase,
    output,
    stateFile,
    timeoutMs,
    adminEmail,
    adminPassword,
    userPassword,
  };
}

export async function writePrivateState(filename, state) {
  await mkdir(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    await chmod(temporary, 0o600);
    await rename(temporary, filename);
  } finally {
    await rm(temporary, { force: true });
  }
}

export function firstHlsReference(playlist) {
  requireSmoke(playlist.startsWith("#EXTM3U"), "HLS playlist header is missing");
  const reference = playlist.split(/\r?\n/).find((line) => line.trim() && !line.startsWith("#"));
  requireSmoke(reference, "HLS playlist has no child resource");
  return reference.trim();
}

export async function waitForPublishedCatalog(expect, mediaId, wait = delay) {
  // Publication queues a separate catalog cache invalidation task.
  const signal = AbortSignal.timeout(10_000);
  let sawValidPage = false;
  while (!signal.aborted) {
    let data;
    try {
      ({ data } = await expect("Public catalog", "/v1/media?limit=50", { signal }));
    } catch (error) {
      if (signal.aborted && sawValidPage) break;
      throw error;
    }
    requireSmoke(
      Array.isArray(data?.items) &&
        data.items.every((item) => typeof item?.id === "string" && item.id.length > 0) &&
        typeof data.hasMore === "boolean" &&
        (data.nextCursor === null || typeof data.nextCursor === "string"),
      "Public catalog returned a malformed page",
    );
    sawValidPage = true;
    if (data.items.some((item) => item.id === mediaId)) return;

    try {
      await wait(1000, undefined, { signal });
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }
  throw new SmokeFailure("Catalog is empty or missing the published fixture");
}

export async function runStagingSmoke(options) {
  const startedAt = new Date().toISOString();
  const runId = `${Date.now()}-${randomUUID().slice(0, 8)}`;
  const report = {
    version: 1,
    scope: "isolated local staging, synthetic accounts and generated legal media",
    startedAt,
    apiBase: options.apiBase,
    webBase: options.webBase,
    checks: [],
    httpSamples: [],
    limitations: [
      "API confirmation is synthetic; real browser playing events require the companion browser smoke.",
      "This API smoke checks creator playback session starts; browser watch time is verified separately.",
      "No real-user recommendation comparison or mature seven-day retention window is claimed.",
    ],
  };
  const state = { apiBase: options.apiBase, webBase: options.webBase };
  let files;
  let successfulStarts = 0;
  let lastRequestAt = 0;
  const upstreams = new Set();

  async function check(name, fn) {
    const start = performance.now();
    try {
      const value = await fn();
      report.checks.push({
        name,
        status: "pass",
        durationMs: Math.round(performance.now() - start),
      });
      console.log(`PASS ${name}`);
      return value ?? true;
    } catch (error) {
      const reason =
        error instanceof SmokeFailure ? error.message : "Unexpected local execution error";
      report.checks.push({
        name,
        status: "fail",
        durationMs: Math.round(performance.now() - start),
        reason,
      });
      console.log(`FAIL ${name}: ${reason}`);
      return undefined;
    }
  }

  async function request(
    label,
    route,
    { actor, method = "GET", body, headers = {}, raw, signal } = {},
  ) {
    const url = loopbackUrl(route, `${options.apiBase}/`);
    let start;
    let response;
    let buffer;
    try {
      await delay(Math.max(0, 225 - (Date.now() - lastRequestAt)), undefined, { signal });
      lastRequestAt = Date.now();
      start = performance.now();
      response = await fetch(url, {
        method,
        headers: {
          ...(actor ? { authorization: `Bearer ${actor.accessToken}` } : {}),
          ...(body === undefined || raw ? {} : { "content-type": "application/json" }),
          ...headers,
        },
        body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
        redirect: "error",
        signal: signal ?? AbortSignal.timeout(15_000),
      });
      buffer = new Uint8Array(await response.arrayBuffer());
    } catch {
      throw new SmokeFailure(`${label} could not be reached`);
    }
    const upstream = response.headers.get("x-streamflow-upstream");
    if (upstream && /^(?:[\d.]+|api-[12]):\d+$/.test(upstream)) upstreams.add(upstream);
    report.httpSamples.push({
      label,
      status: response.status,
      durationMs: Math.round(performance.now() - start),
    });
    let data;
    if (response.headers.get("content-type")?.includes("json") && buffer.length) {
      try {
        data = JSON.parse(new TextDecoder().decode(buffer));
      } catch {
        throw new SmokeFailure(`${label} returned invalid JSON`);
      }
    }
    return {
      status: response.status,
      headers: response.headers,
      data,
      buffer,
      text: () => new TextDecoder().decode(buffer),
    };
  }

  async function expect(label, route, config, statuses = [200]) {
    const response = await request(label, route, config);
    requireSmoke(statuses.includes(response.status), `${label} returned HTTP ${response.status}`);
    return response;
  }

  async function poll(label, fn, predicate) {
    const deadline = Date.now() + options.timeoutMs;
    let value;
    do {
      value = await fn();
      if (predicate(value)) return value;
      await delay(1000);
    } while (Date.now() < deadline);
    throw new SmokeFailure(`${label} did not converge within the bounded timeout`);
  }

  async function login(account) {
    const result = await expect("Account login", "/v1/auth/login", {
      method: "POST",
      body: { email: account.email, password: account.password },
    });
    requireSmoke(typeof result.data?.accessToken === "string", "Login returned no access token");
    Object.assign(account, { accessToken: result.data.accessToken, userId: result.data.user.id });
    return result;
  }

  async function hlsGraph(url, privatePreview = false) {
    const master = loopbackUrl(url);
    const masterReply = await expect("HLS master playlist", master.href);
    const child = loopbackUrl(firstHlsReference(masterReply.text()), master);
    const childReply = await expect("HLS child playlist", child.href);
    const segment = loopbackUrl(firstHlsReference(childReply.text()), child);
    const segmentReply = await expect(
      "HLS segment range",
      segment.href,
      { headers: { range: "bytes=0-15" } },
      [206],
    );
    requireSmoke(segmentReply.buffer.length === 16, "HLS segment range length is incorrect");
    if (privatePreview) {
      for (const result of [masterReply, childReply, segmentReply]) {
        requireSmoke(
          result.headers.get("cache-control") === "private, no-store",
          "Private preview cache boundary is missing",
        );
      }
    }
  }

  try {
    requireSmoke(
      await check("Gateway readiness and web", async () => {
        const ready = await expect("API readiness", "/health/ready");
        requireSmoke(ready.data?.status === "ready", "API did not report ready");
        for (let index = 0; index < 5; index++)
          await expect("API replica readiness", "/health/ready");
        requireSmoke(
          upstreams.size >= 2,
          "Gateway did not route readiness through both API replicas",
        );
        await expect("Gateway readiness", "/nginx-health");
        const web = await expect("Web application", options.webBase);
        requireSmoke(
          web.headers.get("content-type")?.includes("text/html"),
          "Web application did not return HTML",
        );
      }),
      "Readiness prerequisite failed",
    );

    requireSmoke(
      await check("Two ordinary accounts register and log in", async () => {
        for (const key of ["first", "second"]) {
          state[key] = {
            email: `staging-${key}-${runId}@example.test`,
            password: options.userPassword,
          };
          const response = await expect(
            "Account registration",
            "/v1/auth/register",
            {
              method: "POST",
              body: state[key],
            },
            [201],
          );
          requireSmoke(
            response.data?.user?.role === "USER",
            "Registration did not create an ordinary user",
          );
          await login(state[key]);
        }
      }),
      "Ordinary account prerequisite failed",
    );

    requireSmoke(
      await check("Administrator login and role", async () => {
        state.admin = { email: options.adminEmail, password: options.adminPassword };
        const response = await login(state.admin);
        requireSmoke(
          response.data.user.role === "ADMIN",
          "Designated account is not an administrator",
        );
      }),
      "Administrator prerequisite failed",
    );

    await check("Secure refresh rotation, sign-out and revoked cookie", async () => {
      const original = await login(state.first);
      const cookie = original.headers.get("set-cookie");
      requireSmoke(
        cookie?.includes("HttpOnly") &&
          /;\s*Secure/i.test(cookie) &&
          cookie.includes("Path=/v1/auth"),
        "Refresh cookie security attributes are missing",
      );
      const rotated = await expect("Refresh rotation", "/v1/auth/refresh", {
        method: "POST",
        headers: { cookie: cookie.split(";")[0] },
      });
      const nextCookie = rotated.headers.get("set-cookie")?.split(";")[0];
      requireSmoke(
        nextCookie && nextCookie !== cookie.split(";")[0],
        "Refresh cookie did not rotate",
      );
      await expect("Sign out", "/v1/auth/logout", {
        method: "POST",
        headers: { cookie: nextCookie },
      });
      await expect(
        "Revoked refresh cookie",
        "/v1/auth/refresh",
        { method: "POST", headers: { cookie: nextCookie } },
        [401],
      );
      await login(state.first);
    });

    requireSmoke(
      await check("Generate and directly upload legal video", async () => {
        files = await mkdtemp(path.join(tmpdir(), "streamflow-staging-smoke-"));
        const filename = path.join(files, "generated.mp4");
        await exec(
          "ffmpeg",
          [
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc2=size=320x180:rate=15:duration=30",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=48000:duration=30",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-threads",
            "1",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "64k",
            "-shortest",
            "-movflags",
            "+faststart",
            filename,
          ],
          { timeout: 30_000 },
        );
        const video = await readFile(filename);
        const title = `Staging generated video ${runId}`;
        const init = await expect(
          "Upload initialization",
          "/v1/uploads/init",
          {
            actor: state.first,
            method: "POST",
            body: {
              type: "VIDEO",
              title,
              description:
                "Legal synthetic test pattern and generated sine audio for isolated staging acceptance.",
              filename: "generated.mp4",
              mimeType: "video/mp4",
              expectedSize: video.length,
            },
          },
          [201],
        );
        state.media = { id: init.data.mediaId, title, type: "VIDEO", uploadId: init.data.uploadId };
        await writePrivateState(options.stateFile, state);
        await expect("Private direct upload", init.data.presignedUrl, {
          method: "PUT",
          headers: { "content-type": "video/mp4" },
          body: video,
          raw: true,
        });
        const original = loopbackUrl(init.data.presignedUrl);
        original.search = "";
        await expect("Unsigned source object boundary", original.href, undefined, [403, 404]);
        const completed = await expect(
          "Upload completion",
          `/v1/uploads/${state.media.uploadId}/complete`,
          { actor: state.first, method: "POST" },
        );
        requireSmoke(completed.data?.status === "UPLOADED", "Upload was not completed");
        const duplicate = await expect(
          "Duplicate upload completion",
          `/v1/uploads/${state.media.uploadId}/complete`,
          { actor: state.first, method: "POST" },
        );
        requireSmoke(
          duplicate.data?.status === "ALREADY_COMPLETED",
          "Upload completion was not idempotent",
        );
      }),
      "Upload prerequisite failed",
    );

    const mediaPath = `/v1/me/media/${state.media.id}`;
    const detail = async () =>
      (await expect("Owner submission detail", mediaPath, { actor: state.first })).data;
    requireSmoke(
      await check("Worker processes upload into private review state", async () => {
        const item = await poll(
          "Private processing",
          detail,
          (item) => item.processingStatus === "READY" && item.moderationStatus === "PENDING_REVIEW",
        );
        requireSmoke(item.publicationStatus === "UNPUBLISHED", "Unreviewed media became public");
        state.media.durationMs = item.durationMs;
        requireSmoke(item.durationMs >= 29_000, "Generated fixture duration is too short");
      }),
      "Processing prerequisite failed",
    );

    await check("Private submission and preview ownership", async () => {
      const discovery = await expect("Discovery excludes private media", "/v1/discovery/trending");
      requireSmoke(
        !discovery.data.items.some((item) => item.id === state.media.id),
        "Private media appeared in public discovery",
      );
      await expect("Other account submission boundary", mediaPath, { actor: state.second }, [404]);
      await expect(
        "Unpublished guest detail boundary",
        `/v1/media/${state.media.id}`,
        undefined,
        [404],
      );
      await expect(
        "Unpublished guest playback boundary",
        `/v1/playback/${state.media.id}/manifest`,
        undefined,
        [404],
      );
      await expect(
        "Anonymous private preview boundary",
        `${mediaPath}/preview`,
        { method: "POST" },
        [401],
      );
      await expect(
        "Other account private preview boundary",
        `${mediaPath}/preview`,
        { actor: state.second, method: "POST" },
        [404],
      );
      const preview = await expect(
        "Owner private preview capability",
        `${mediaPath}/preview`,
        { actor: state.first, method: "POST" },
        [201],
      );
      await hlsGraph(preview.data.manifest.masterPlaylistUrl, true);
    });

    const reason = "Synthetic acceptance: clarify generated-media credits.";
    requireSmoke(
      await check(
        "Reject with reason, notify privately, and prevent duplicate decision",
        async () => {
          const item = await detail();
          await expect(
            "User review role boundary",
            `/v1/admin/reviews/${state.media.id}`,
            { actor: state.first },
            [403],
          );
          await expect(
            "Reject requires reason",
            `/v1/admin/reviews/${state.media.id}/reject`,
            { actor: state.admin, method: "POST", body: { expectedVersion: item.version } },
            [400],
          );
          const rejected = await expect(
            "Admin reject",
            `/v1/admin/reviews/${state.media.id}/reject`,
            { actor: state.admin, method: "POST", body: { expectedVersion: item.version, reason } },
            [201],
          );
          requireSmoke(
            rejected.data.moderationStatus === "REJECTED" &&
              rejected.data.rejectionReason === reason,
            "Rejection reason was not retained",
          );
          await expect(
            "Repeated stale rejection",
            `/v1/admin/reviews/${state.media.id}/reject`,
            { actor: state.admin, method: "POST", body: { expectedVersion: item.version, reason } },
            [409],
          );
          const notices = (
            await expect("Owner notification list", "/v1/me/notifications", { actor: state.first })
          ).data.items.filter(
            (notice) => notice.mediaId === state.media.id && notice.kind === "REVIEW_REJECTED",
          );
          requireSmoke(
            notices.length === 1 && notices[0].message === reason && notices[0].readAt === null,
            "Rejection notification was missing, duplicated, or incorrect",
          );
          await expect(
            "Notification ownership boundary",
            `/v1/me/notifications/${notices[0].id}/read`,
            { actor: state.second, method: "PATCH" },
            [404],
          );
          const read = await expect(
            "Mark notification read",
            `/v1/me/notifications/${notices[0].id}/read`,
            { actor: state.first, method: "PATCH" },
          );
          const reread = await expect(
            "Repeat mark notification read",
            `/v1/me/notifications/${notices[0].id}/read`,
            { actor: state.first, method: "PATCH" },
          );
          requireSmoke(
            read.data.readAt && reread.data.readAt === read.data.readAt,
            "Notification read state was not idempotent",
          );
          const others = await expect("Other account notifications", "/v1/me/notifications", {
            actor: state.second,
          });
          requireSmoke(
            !others.data.items.some((notice) => notice.mediaId === state.media.id),
            "Other account received owner notification",
          );
        },
      ),
      "Rejection prerequisite failed",
    );

    requireSmoke(
      await check("Edit, resubmit, approve, and publish through worker", async () => {
        let item = await detail();
        const edited = await expect("Edit rejected submission", mediaPath, {
          actor: state.first,
          method: "PATCH",
          body: {
            expectedVersion: item.version,
            description:
              "Credits: generated FFmpeg test pattern and sine wave; no third-party content.",
          },
        });
        const resubmitted = await expect(
          "Owner resubmission",
          `${mediaPath}/resubmit`,
          { actor: state.first, method: "POST", body: { expectedVersion: edited.data.version } },
          [201],
        );
        requireSmoke(
          resubmitted.data.moderationStatus === "PENDING_REVIEW",
          "Resubmission did not return to review",
        );
        await expect(
          "Admin approval",
          `/v1/admin/reviews/${state.media.id}/approve`,
          {
            actor: state.admin,
            method: "POST",
            body: { expectedVersion: resubmitted.data.version },
          },
          [201],
        );
        item = await poll(
          "Publication",
          detail,
          (value) => value.publicationStatus === "PUBLISHED",
        );
        requireSmoke(
          item.processingStatus === "READY" && item.moderationStatus === "APPROVED",
          "Published media statuses are inconsistent",
        );
        state.media.version = item.version;
        const notices = await expect("Publication notifications", "/v1/me/notifications", {
          actor: state.first,
        });
        for (const kind of ["REVIEW_REJECTED", "REVIEW_APPROVED", "PUBLISHED"]) {
          requireSmoke(
            notices.data.items.filter(
              (notice) => notice.mediaId === state.media.id && notice.kind === kind,
            ).length === 1,
            "Review/publication notification count is incorrect",
          );
        }
      }),
      "Publication prerequisite failed",
    );

    await check("Guest nonempty catalog, detail, and complete HLS graph", async () => {
      await waitForPublishedCatalog(expect, state.media.id);
      const item = await expect("Public media detail", `/v1/media/${state.media.id}`);
      requireSmoke(item.data.id === state.media.id, "Public media detail does not match fixture");
      const manifest = await expect(
        "Public playback manifest",
        `/v1/playback/${state.media.id}/manifest`,
      );
      await hlsGraph(manifest.data.masterPlaylistUrl);
    });

    await check("Favorites are account-owned and removable", async () => {
      await expect(
        "Add favorite",
        `/v1/media/${state.media.id}/favorite`,
        { actor: state.first, method: "POST" },
        [200, 201],
      );
      const own = await expect("Owner favorites", "/v1/library/favorites", { actor: state.first });
      const other = await expect("Other account favorites", "/v1/library/favorites", {
        actor: state.second,
      });
      requireSmoke(
        own.data.items.some((item) => item.mediaId === state.media.id),
        "Owner favorite is missing",
      );
      requireSmoke(
        !other.data.items.some((item) => item.mediaId === state.media.id),
        "Favorite leaked across accounts",
      );
      await expect("Remove favorite", `/v1/media/${state.media.id}/favorite`, {
        actor: state.first,
        method: "DELETE",
      });
    });

    await check("Playlist CRUD and cross-account ownership", async () => {
      const playlist = (
        await expect(
          "Create playlist",
          "/v1/playlists",
          { actor: state.first, method: "POST", body: { name: `Staging smoke ${runId}` } },
          [201],
        )
      ).data;
      await expect(
        "Add playlist item",
        `/v1/playlists/${playlist.id}/items`,
        { actor: state.first, method: "POST", body: { mediaId: state.media.id } },
        [201],
      );
      const own = await expect("Owner playlist detail", `/v1/playlists/${playlist.id}`, {
        actor: state.first,
      });
      requireSmoke(
        own.data.items.some((item) => item.mediaId === state.media.id),
        "Playlist item is missing",
      );
      await expect(
        "Other account playlist read boundary",
        `/v1/playlists/${playlist.id}`,
        { actor: state.second },
        [404],
      );
      await expect(
        "Other account playlist write boundary",
        `/v1/playlists/${playlist.id}`,
        { actor: state.second, method: "PATCH", body: { name: "Unauthorized edit" } },
        [404],
      );
      await expect(
        "Other account playlist delete boundary",
        `/v1/playlists/${playlist.id}`,
        { actor: state.second, method: "DELETE" },
        [404],
      );
      await expect("Owner playlist rename", `/v1/playlists/${playlist.id}`, {
        actor: state.first,
        method: "PATCH",
        body: { name: `Staging verified ${runId}` },
      });
      await expect("Owner playlist delete", `/v1/playlists/${playlist.id}`, {
        actor: state.first,
        method: "DELETE",
      });
    });

    await check("Playback progress, resume, playing validation and history privacy", async () => {
      const session = (
        await expect(
          "Start owned playback session",
          `/v1/playback/${state.media.id}/start`,
          { actor: state.first, method: "POST" },
          [201],
        )
      ).data;
      successfulStarts++;
      await expect(
        "Anonymous playing boundary",
        `/v1/playback/sessions/${session.sessionId}/playing`,
        { method: "POST", body: {} },
        [401],
      );
      await expect(
        "Cross-account playing boundary",
        `/v1/playback/sessions/${session.sessionId}/playing`,
        { actor: state.second, method: "POST", body: {} },
        [404],
      );
      await expect(
        "Playing body strictness",
        `/v1/playback/sessions/${session.sessionId}/playing`,
        { actor: state.first, method: "POST", body: { positionMs: 1000 } },
        [400],
      );
      const confirmed = await expect(
        "Authenticated synthetic playing confirmation",
        `/v1/playback/sessions/${session.sessionId}/playing`,
        { actor: state.first, method: "POST", body: {} },
      );
      requireSmoke(
        typeof confirmed.data.recorded === "boolean",
        "Playing confirmation result is invalid",
      );
      await expect(
        "Cross-account progress boundary",
        `/v1/playback/sessions/${session.sessionId}/progress`,
        { actor: state.second, method: "PUT", body: { sequence: 1, positionMs: 5000 } },
        [404],
      );
      const progress = await expect(
        "Save playback progress",
        `/v1/playback/sessions/${session.sessionId}/progress`,
        { actor: state.first, method: "PUT", body: { sequence: 2, positionMs: 5000 } },
      );
      requireSmoke(progress.data.positionMs === 5000, "Saved position is incorrect");
      const stale = await expect(
        "Stale progress is ignored",
        `/v1/playback/sessions/${session.sessionId}/progress`,
        { actor: state.first, method: "PUT", body: { sequence: 1, positionMs: 1000 } },
      );
      requireSmoke(
        stale.data.status === "ignored" && stale.data.positionMs === 5000,
        "Stale progress replaced newer position",
      );
      const resumed = (
        await expect(
          "Resume from a new playback session",
          `/v1/playback/${state.media.id}/start`,
          { actor: state.first, method: "POST" },
          [201],
        )
      ).data;
      successfulStarts++;
      requireSmoke(resumed.positionMs === 5000, "Playback did not resume at saved position");
      const own = await expect("Owner history", "/v1/library/history", { actor: state.first });
      const other = await expect("Other account history", "/v1/library/history", {
        actor: state.second,
      });
      requireSmoke(
        own.data.items.some((item) => item.mediaId === state.media.id && item.positionMs === 5000),
        "Owner history did not retain saved position",
      );
      requireSmoke(
        !other.data.items.some((item) => item.mediaId === state.media.id),
        "Playback history leaked across accounts",
      );
    });

    await check(
      "Discovery feed, impression, selection and synthetic start deduplication",
      async () => {
        const feed = (await expect("Ordinary discovery", "/v1/discovery/trending")).data;
        requireSmoke(
          ["recent", "trending"].includes(feed.source) &&
            feed.items.length > 0 &&
            feed.trackingToken,
          "Ordinary discovery is disabled or empty",
        );
        requireSmoke(
          feed.collectionStartedAt &&
            Date.parse(feed.windowEnd) - Date.parse(feed.windowStart) === 7 * 86_400_000,
          "Discovery collection/window metadata is invalid",
        );
        const impression = { eventId: randomUUID(), token: feed.trackingToken, type: "impression" };
        const first = await expect("Discovery impression", "/v1/discovery/events", {
          method: "POST",
          body: impression,
        });
        const repeat = await expect("Duplicate discovery impression", "/v1/discovery/events", {
          method: "POST",
          body: impression,
        });
        requireSmoke(
          first.data.recorded === true && repeat.data.recorded === false,
          "Discovery impression did not deduplicate",
        );
        const discoveryMediaId =
          feed.items.find((item) => item.id === state.media.id)?.id ?? feed.items[0].id;
        const selection = await expect("Discovery selection", "/v1/discovery/events", {
          method: "POST",
          body: {
            eventId: randomUUID(),
            token: feed.trackingToken,
            type: "selection",
            mediaId: discoveryMediaId,
          },
        });
        requireSmoke(selection.data.recorded === true, "Discovery selection was not recorded");
        const session = (
          await expect(
            "Discovery playback session",
            `/v1/playback/${discoveryMediaId}/start`,
            { actor: state.first, method: "POST" },
            [201],
          )
        ).data;
        if (discoveryMediaId === state.media.id) successfulStarts++;
        const confirmation = { eventId: randomUUID(), token: feed.trackingToken };
        const actual = await expect(
          "Synthetic discovery start confirmation",
          `/v1/playback/sessions/${session.sessionId}/discovery-start`,
          { actor: state.first, method: "POST", body: confirmation },
        );
        const duplicate = await expect(
          "Duplicate discovery start confirmation",
          `/v1/playback/sessions/${session.sessionId}/discovery-start`,
          { actor: state.first, method: "POST", body: confirmation },
        );
        requireSmoke(
          actual.data.recorded === true && duplicate.data.recorded === false,
          "Discovery start did not deduplicate",
        );
      },
    );

    await check(
      "Recommendations remain disabled and reject identity/cohort overrides",
      async () => {
        for (const actor of [state.first, state.second]) {
          const response = await expect(
            "Disabled recommendations",
            "/v1/discovery/recommendations",
            { actor },
          );
          requireSmoke(
            response.data.experiment === "off" &&
              response.data.fallbackReason === "disabled" &&
              response.data.items.length > 0,
            "Initial recommendations are enabled or fallback is unusable",
          );
          requireSmoke(
            response.headers.get("cache-control") === "private, no-store",
            "Recommendation privacy cache header is missing",
          );
        }
        for (const query of [
          `userId=${state.second.userId}`,
          "experiment=treatment",
          "cohort=control",
        ]) {
          await expect(
            "Recommendation override rejection",
            `/v1/discovery/recommendations?${query}`,
            { actor: state.first },
            [400],
          );
        }
      },
    );

    await check(
      "Admin aggregate endpoints enforce authentication, role and strict queries",
      async () => {
        for (const route of [
          "/v1/admin/discovery/metrics",
          "/v1/admin/discovery/recommendations/metrics",
          "/v1/admin/discovery/recommendations/retention",
        ]) {
          await expect("Anonymous aggregate boundary", route, undefined, [401]);
          await expect("User aggregate role boundary", route, { actor: state.first }, [403]);
          const aggregate = await expect("Administrator aggregate", route, { actor: state.admin });
          const serialized = JSON.stringify(aggregate.data);
          requireSmoke(
            ![state.first.userId, state.second.userId, state.media.id].some((id) =>
              serialized.includes(id),
            ),
            "Aggregate response contains account or media identifiers",
          );
          if (route === "/v1/admin/discovery/metrics") {
            requireSmoke(
              aggregate.data.sources.some(
                (source) =>
                  source.impressions >= 1 && source.selections >= 1 && source.playbackStarts >= 1,
              ),
              "Discovery aggregate did not reflect recorded interactions",
            );
          }
          for (const query of [
            `userId=${state.first.userId}`,
            "experiment=treatment",
            "from=2026-01-01",
            "to=2026-01-31",
            "days=90",
          ]) {
            await expect(
              "Aggregate query override rejection",
              `${route}?${query}`,
              { actor: state.admin },
              [400],
            );
          }
          if (route.endsWith("/retention")) {
            requireSmoke(
              Array.isArray(aggregate.data.cohorts) &&
                typeof aggregate.data.experimentVersion === "string",
              "Retention aggregate schema is invalid",
            );
            report.retention = {
              experimentVersion: aggregate.data.experimentVersion,
              cohortCount: aggregate.data.cohorts.length,
              matureCohortCount: aggregate.data.cohorts.filter((item) => item.matured).length,
            };
          }
        }
      },
    );

    await check(
      "Creator analytics reaches known session starts through event pipeline",
      async () => {
        requireSmoke(successfulStarts > 0, "No successful playback session was created");
        const analytics = await poll(
          "Creator analytics projection",
          async () =>
            (
              await expect("Owner creator analytics", "/v1/me/creator-analytics", {
                actor: state.first,
              })
            ).data,
          (value) =>
            value.items.some(
              (item) =>
                item.mediaId === state.media.id && item.playbackStarts7d >= successfulStarts,
            ),
        );
        const item = analytics.items.find((item) => item.mediaId === state.media.id);
        requireSmoke(
          item.playbackStarts7d === successfulStarts && item.playbackStarts30d === successfulStarts,
          "Projected counts differ from known synthetic starts",
        );
        requireSmoke(
          analytics.collectionStartedAt &&
            typeof analytics.completeSevenDayWindow === "boolean" &&
            typeof analytics.completeThirtyDayWindow === "boolean",
          "Creator analytics collection/window labels are missing",
        );
        const other = await expect("Other account creator analytics", "/v1/me/creator-analytics", {
          actor: state.second,
        });
        requireSmoke(
          other.headers.get("cache-control") === "private, no-store" &&
            !other.data.items.some((entry) => entry.mediaId === state.media.id),
          "Creator analytics leaked another owner's media",
        );
        await expect(
          "Anonymous creator analytics boundary",
          "/v1/me/creator-analytics",
          undefined,
          [401],
        );
        for (const query of [
          `userId=${state.first.userId}`,
          `ownerId=${state.first.userId}`,
          "days=365",
          "from=2020-01-01",
        ]) {
          await expect(
            "Creator analytics override rejection",
            `/v1/me/creator-analytics?${query}`,
            { actor: state.second },
            [400],
          );
        }
        report.creatorAnalytics = {
          expectedStarts: successfulStarts,
          playbackStarts7d: item.playbackStarts7d,
          playbackStarts30d: item.playbackStarts30d,
          collectionStartedAt: analytics.collectionStartedAt,
          completeSevenDayWindow: analytics.completeSevenDayWindow,
          completeThirtyDayWindow: analytics.completeThirtyDayWindow,
        };
      },
    );
  } catch (error) {
    report.checks.push({
      name: "Dependent smoke completion",
      status: "skip",
      reason: error instanceof SmokeFailure ? error.message : "Unexpected local execution error",
    });
  } finally {
    if (files) await rm(files, { recursive: true, force: true });
    if (state.first) await writePrivateState(options.stateFile, state);
    for (const [name, reason] of [
      [
        "Live KKPhim provider save/resume",
        "External provider availability and legal playback are assessed separately; no fixture is labelled live-provider evidence.",
      ],
      [
        "Real recommendation pilot and seven-day retention",
        "Recommendations deliberately remain disabled; a synthetic smoke cannot establish a real-user baseline or mature D+7 effect.",
      ],
      [
        "Backup restore and Kubernetes HPA",
        "Separate environment recovery/cluster exercises, outside this API smoke.",
      ],
    ])
      report.checks.push({ name, status: "skip", reason });
    report.finishedAt = new Date().toISOString();
    report.apiUpstreamsObserved = [...upstreams].sort();
    report.counts = Object.fromEntries(
      ["pass", "fail", "skip"].map((status) => [
        status,
        report.checks.filter((item) => item.status === status).length,
      ]),
    );
    report.success =
      report.counts.fail === 0 &&
      !report.checks.some((item) => item.name === "Dependent smoke completion");
    await mkdir(path.dirname(options.output), { recursive: true });
    await writeFile(options.output, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o644 });
    console.log(
      `Staging API smoke: ${report.counts.pass} passed, ${report.counts.fail} failed, ${report.counts.skip} skipped`,
    );
  }
  return report;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const report = await runStagingSmoke(parseStagingArgs(process.argv.slice(2)));
    if (!report.success) process.exitCode = 1;
  } catch (error) {
    console.error(
      error instanceof SmokeFailure ? error.message : "Staging smoke could not complete",
    );
    process.exitCode = 1;
  }
}

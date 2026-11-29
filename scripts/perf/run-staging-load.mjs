import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const PROGRESS_INTERVAL_MS = 10_000;
const AUTH_BATCH_SIZE = 8;
const MAX_TIMER_MS = 2_147_483_647;
const ACCESS_TOKEN_LIFETIME_MS = 15 * 60_000;
const REFRESH_LEEWAY_MS = 60_000;

const HELP = `Usage: node scripts/perf/run-staging-load.mjs [options]

Targets
  STREAMFLOW_LOAD_API_URL           Explicit staging API base URL for mixed/api
  STREAMFLOW_LOAD_MEDIA_ID          Published playable media ID for mixed/api
  STREAMFLOW_LOAD_MANIFEST_URL      Optional HLS override for mixed, required for cdn
  STREAMFLOW_LOAD_CREDENTIALS_FILE  JSON array of distinct {email,password} accounts
                                    With no file, registers synthetic .test accounts

Options
  --mode mixed|api|cdn              Default mixed
  --viewers N                      Concurrent viewer target (default 1)
  --duration-seconds N              Total elapsed sample window (default 60)
  --ramp-seconds N                  Spread viewer arrivals over this window (default 0)
  --catalog-interval-seconds N      Catalog polling interval (default 30)
  --request-timeout-seconds N       HTTP timeout including body (default 10)
  --rendition lowest|highest|NAME   Fixed HLS rendition (default lowest)
  --output PATH                    Write the JSON report to a file (default stdout)
  --help

mixed exercises catalog, manifest, playback start, progress every 10s, and HLS.
api exercises the same API without HLS traffic. cdn exercises HLS only.
HLS follows the segment durations and loops short VOD fixtures. For staged load,
run several viewer levels serially. For soak, use a longer sample window.
`;

function httpUrl(value, name, base) {
  let url;
  try {
    url = new URL(value, base);
  } catch {
    throw new Error(`${name} must be an HTTP(S) URL`);
  }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) {
    throw new Error(`${name} must be an HTTP(S) URL without embedded credentials`);
  }
  return url;
}

function integer(value, name, min, max = Number.MAX_SAFE_INTEGER) {
  const number = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < min || number > max) {
    throw new Error(`${name} must be an integer in [${min}, ${max}]`);
  }
  return number;
}

export function parseLoadOptions(argv, env) {
  const { values } = parseArgs({
    args: argv,
    options: {
      mode: { type: "string", default: "mixed" },
      viewers: { type: "string", default: "1" },
      "duration-seconds": { type: "string", default: "60" },
      "ramp-seconds": { type: "string", default: "0" },
      "catalog-interval-seconds": { type: "string", default: "30" },
      "request-timeout-seconds": { type: "string", default: "10" },
      rendition: { type: "string", default: "lowest" },
      output: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) return { help: true };

  const { mode, rendition, output } = values;
  if (!["mixed", "api", "cdn"].includes(mode)) throw new Error("Invalid --mode");
  const api = mode !== "cdn";
  const apiUrl = api && httpUrl(env.STREAMFLOW_LOAD_API_URL, "STREAMFLOW_LOAD_API_URL");
  if (apiUrl && (apiUrl.search || apiUrl.hash)) {
    throw new Error("STREAMFLOW_LOAD_API_URL must be a base URL");
  }
  const mediaId = env.STREAMFLOW_LOAD_MEDIA_ID;
  if (api && !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(mediaId ?? "")) {
    throw new Error("STREAMFLOW_LOAD_MEDIA_ID must be a media UUID");
  }
  const manifestUrl =
    (mode === "cdn" || (mode === "mixed" && env.STREAMFLOW_LOAD_MANIFEST_URL)) &&
    httpUrl(env.STREAMFLOW_LOAD_MANIFEST_URL, "STREAMFLOW_LOAD_MANIFEST_URL");
  const timerSeconds = Math.floor(MAX_TIMER_MS / 1000);
  const duration = integer(values["duration-seconds"], "--duration-seconds", 1, timerSeconds);

  return {
    mode,
    apiUrl: apiUrl ? apiUrl.href.replace(/\/$/, "") : undefined,
    mediaId: api ? mediaId : undefined,
    manifestUrl: manifestUrl || undefined,
    credentialsFile: api ? env.STREAMFLOW_LOAD_CREDENTIALS_FILE : undefined,
    viewers: integer(values.viewers, "--viewers", 1),
    durationMs: 1000 * duration,
    rampMs: 1000 * integer(values["ramp-seconds"], "--ramp-seconds", 0, duration - 1),
    catalogIntervalMs:
      1000 *
      integer(values["catalog-interval-seconds"], "--catalog-interval-seconds", 1, timerSeconds),
    timeoutMs:
      1000 *
      integer(values["request-timeout-seconds"], "--request-timeout-seconds", 1, timerSeconds),
    rendition,
    output,
  };
}

export function readVodPlaylist(text, sourceUrl, rendition) {
  const lines = text
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim());
  if (lines[0] !== "#EXTM3U") throw new Error("Expected an HLS playlist");

  const variants = [];
  const segments = [];
  let variant;
  let durationMs;
  for (const line of lines.slice(1)) {
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      variant = {
        bandwidth: Number(line.match(/(?:[:,])BANDWIDTH=(\d+)/)?.[1]),
        name: line.match(/,NAME="([^"]+)"/)?.[1],
      };
    } else if (line.startsWith("#EXTINF:")) {
      durationMs = Math.round(Number(line.slice(8).split(",", 1)[0]) * 1000);
    } else if (line && !line.startsWith("#")) {
      const url = httpUrl(line, "HLS URI", sourceUrl);
      if (variant && Number.isFinite(variant.bandwidth)) {
        variants.push({ ...variant, url });
      } else if (Number.isSafeInteger(durationMs) && durationMs > 0) {
        segments.push({ url, durationMs });
      } else {
        throw new Error("Invalid HLS URI metadata");
      }
      variant = undefined;
      durationMs = undefined;
    } else if (/^#EXT-X-(?:BYTERANGE|KEY|MAP):/.test(line)) {
      throw new Error("Expected a StreamFlow HLS VOD playlist with standalone segments");
    }
  }

  if (variants.length && !segments.length) {
    variants.sort((left, right) => left.bandwidth - right.bandwidth);
    const selected =
      rendition === "lowest"
        ? variants[0]
        : rendition === "highest"
          ? variants.at(-1)
          : variants.find((item) => item.name === rendition);
    if (selected) return { variantUrl: selected.url };
    throw new Error("Requested HLS rendition not found");
  }
  if (segments.length && !variants.length && lines.includes("#EXT-X-ENDLIST")) {
    return { segments };
  }
  throw new Error("Expected an HLS master or complete VOD media playlist");
}

function measures() {
  return { requests: 0, errors: 0, bytes: 0, statuses: {}, failures: {}, latency: new Map() };
}

function record(metrics, { status, elapsed, bytes, failure }) {
  metrics.requests++;
  metrics.bytes += bytes;
  if (status) metrics.statuses[status] = (metrics.statuses[status] ?? 0) + 1;
  if (failure) {
    metrics.errors++;
    metrics.failures[failure] = (metrics.failures[failure] ?? 0) + 1;
  } else {
    const bucket = Math.ceil(elapsed);
    metrics.latency.set(bucket, (metrics.latency.get(bucket) ?? 0) + 1);
  }
}

function summarize(metrics, seconds) {
  const { latency, ...counts } = metrics;
  const samples = metrics.requests - metrics.errors;
  const sorted = [...latency].sort(([left], [right]) => left - right);
  function percentile(fraction) {
    let remaining = Math.ceil(samples * fraction);
    for (const [duration, count] of sorted) {
      remaining -= count;
      if (remaining <= 0) return duration;
    }
    return null;
  }

  return {
    ...counts,
    requestsPerSecond: seconds > 0 ? metrics.requests / seconds : 0,
    errorRate: metrics.requests > 0 ? metrics.errors / metrics.requests : null,
    successfulLatencyMs: { p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99) },
  };
}

async function readBody(response, type) {
  if (type === "json" || type === "text") {
    const text = await response.text();
    return { text, bytes: Buffer.byteLength(text) };
  }
  let bytes = 0;
  for await (const chunk of response.body ?? []) bytes += chunk.byteLength;
  return { bytes };
}

function httpClient(metrics, timeoutMs) {
  return async (endpoint, url, { body, type, validate, ...init } = {}) => {
    const started = performance.now();
    let status;
    let bytes = 0;
    let failure;
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const headers = new Headers(init.headers);
      if (body !== undefined) headers.set("content-type", "application/json");
      const response = await fetch(url, {
        redirect: "error",
        ...init,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
      });
      status = response.status;
      const result = await readBody(response, response.ok ? type : undefined);
      bytes = result.bytes;
      if (!response.ok) {
        failure = "http";
        return undefined;
      }
      try {
        const value = type === "json" ? JSON.parse(result.text) : result.text;
        return { value: validate ? validate(value, response, bytes) : value, response };
      } catch {
        failure = "invalidResponse";
        return undefined;
      }
    } catch {
      failure = signal.aborted ? "timeout" : "network";
      return undefined;
    } finally {
      record(metrics[endpoint], { status, elapsed: performance.now() - started, bytes, failure });
    }
  };
}

async function readCredentials(file, viewers) {
  if (!file) {
    const run = randomUUID();
    return Array.from({ length: viewers }, (_, index) => ({
      email: `sf-load-${run}-${index}@streamflow.test`,
      password: `Load-${randomUUID()}`,
    }));
  }

  const contents = await readFile(file, "utf8");
  let values;
  try {
    values = JSON.parse(contents);
  } catch {
    throw new Error("Credentials file must be valid JSON");
  }
  if (!Array.isArray(values) || values.length < viewers) {
    throw new Error("Credentials file needs one account per viewer");
  }
  const accounts = values.slice(0, viewers);
  if (
    accounts.some(
      (account) =>
        typeof account?.email !== "string" ||
        !account.email.trim() ||
        typeof account.password !== "string" ||
        !account.password,
    ) ||
    new Set(accounts.map(({ email }) => email.trim().toLowerCase())).size !== viewers
  ) {
    throw new Error("Credentials file must contain distinct email/password accounts");
  }
  return accounts;
}

function remainingTokenMs(token) {
  const payload = token.split(".")[1];
  if (payload) {
    try {
      const { exp } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
      if (Number.isFinite(exp)) return exp * 1000 - Date.now();
    } catch {
      // An opaque token uses the configured StreamFlow access token lifetime.
    }
  }
  return ACCESS_TOKEN_LIFETIME_MS;
}

function authSession(value, response) {
  const { accessToken, user } = value;
  const cookie = response.headers
    .get("set-cookie")
    ?.match(/(?:^|, *)(refresh_token=[^;,\s]+)/)?.[1];
  if (typeof accessToken !== "string" || !accessToken || typeof user?.id !== "string" || !cookie) {
    throw new Error("Missing access token, user ID, or refresh cookie");
  }
  return {
    accessToken,
    userId: user.id,
    cookie,
    refreshAt: performance.now() + remainingTokenMs(accessToken) - REFRESH_LEEWAY_MS,
  };
}

async function waitUntil(time) {
  const remaining = time - performance.now();
  if (remaining > 0) await sleep(remaining);
}

async function repeatUntil(first, interval, deadline, task) {
  for (let due = first; due < deadline; due += interval) {
    await waitUntil(due);
    const now = performance.now();
    if (now >= deadline) break;
    due += interval * Math.floor(Math.max(0, now - due) / interval);
    await task(now);
  }
}

async function runSegments(request, segments, start, deadline) {
  let due = start;
  for (let index = 0; due < deadline; index = (index + 1) % segments.length) {
    await waitUntil(due);
    if (performance.now() >= deadline) break;
    const { url, durationMs } = segments[index];
    const requestedAt = performance.now();
    await request("hlsSegment", url, {
      redirect: "follow",
      validate: (_, response, bytes) => {
        const mime = response.headers.get("content-type") ?? "";
        if (!bytes || /^(?:text\/|application\/json)/i.test(mime))
          throw new Error("Invalid segment");
      },
    });
    due = requestedAt + durationMs;
  }
}

export async function runStagingLoad(config) {
  const { apiUrl, mediaId, manifestUrl, viewers, mode, rendition } = config;
  const metrics = Object.fromEntries(
    [
      "register",
      "login",
      "refresh",
      "catalog",
      "manifest",
      "playbackStart",
      "progress",
      "hlsMaster",
      "hlsVariant",
      "hlsSegment",
    ].map((name) => [name, measures()]),
  );
  const request = httpClient(metrics, config.timeoutMs);
  const accounts = apiUrl ? await readCredentials(config.credentialsFile, viewers) : [];
  const sessions = [];
  const authEndpoint = config.credentialsFile ? "login" : "register";
  const setupStarted = performance.now();
  for (let offset = 0; offset < accounts.length; offset += AUTH_BATCH_SIZE) {
    const batch = await Promise.all(
      accounts.slice(offset, offset + AUTH_BATCH_SIZE).map((body) =>
        request(authEndpoint, `${apiUrl}/v1/auth/${authEndpoint}`, {
          method: "POST",
          body,
          type: "json",
          validate: authSession,
        }),
      ),
    );
    sessions.push(...batch.map((result) => result?.value));
    if (batch.some((result) => !result)) break;
  }

  const setupElapsedSeconds = (performance.now() - setupStarted) / 1000;
  const readyAccounts = new Set(sessions.filter(Boolean).map(({ userId }) => userId)).size;
  const setupPassed = !apiUrl || readyAccounts === viewers;
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const deadline = started + config.durationMs;
  let launchedViewers = 0;
  let playbackSessions = 0;
  let hlsReadyViewers = 0;
  let progressResyncs = 0;

  async function catalogLoop(arrival) {
    await repeatUntil(arrival, config.catalogIntervalMs, deadline, () =>
      request("catalog", `${apiUrl}/v1/media`, {
        type: "json",
        validate: (value) => {
          if (!Array.isArray(value?.items)) throw new Error("Invalid catalog response");
        },
      }),
    );
  }

  async function apiPlayback(session) {
    async function authorize() {
      if (performance.now() >= session.refreshAt) {
        const fresh = await request("refresh", `${apiUrl}/v1/auth/refresh`, {
          method: "POST",
          headers: { cookie: session.cookie },
          type: "json",
          validate: (value, response) => {
            const next = authSession(value, response);
            if (next.userId !== session.userId) throw new Error("Refresh changed user ID");
            return next;
          },
        });
        if (!fresh) return undefined;
        Object.assign(session, fresh.value);
      }
      return { authorization: `Bearer ${session.accessToken}` };
    }

    const headers = await authorize();
    if (!headers) return undefined;
    const start = await request("playbackStart", `${apiUrl}/v1/playback/${mediaId}/start`, {
      method: "POST",
      headers,
      type: "json",
      validate: (value) => {
        if (
          typeof value?.sessionId !== "string" ||
          !value.sessionId ||
          !Number.isInteger(value.positionMs) ||
          value.positionMs < 0
        ) {
          throw new Error("Invalid playback start response");
        }
        return value;
      },
    });
    if (!start) return undefined;
    playbackSessions++;
    return { ...start.value, authorize };
  }

  async function hlsPlaylist(url) {
    const playlist = (endpoint, source) =>
      request(endpoint, source, {
        redirect: "follow",
        type: "text",
        validate: (value, response) => readVodPlaylist(value, response.url, rendition),
      });
    const master = await playlist("hlsMaster", url);
    return master?.value.variantUrl && performance.now() < deadline
      ? (await playlist("hlsVariant", master.value.variantUrl))?.value.segments
      : master?.value.segments;
  }

  async function progressLoop(session, startedPlayback, segments) {
    const fixtureDuration = segments?.reduce((sum, segment) => sum + segment.durationMs, 0);
    let sequence = 0;
    await repeatUntil(
      startedPlayback + PROGRESS_INTERVAL_MS,
      PROGRESS_INTERVAL_MS,
      deadline,
      async (now) => {
        const headers = await session.authorize();
        if (!headers || performance.now() >= deadline) return;
        const elapsed = Math.floor(now - startedPlayback);
        const positionMs = fixtureDuration
          ? elapsed % fixtureDuration
          : session.positionMs + elapsed;
        const url = `${apiUrl}/v1/playback/sessions/${encodeURIComponent(session.sessionId)}/progress`;
        const sendProgress = (allowStale) =>
          request("progress", url, {
            method: "PUT",
            headers,
            type: "json",
            body: { sequence: ++sequence, positionMs },
            validate: (value) => {
              const stale = value?.status === "ignored" && value.reason === "stale_sequence";
              if (
                (value?.status !== "updated" && !(allowStale && stale)) ||
                !Number.isSafeInteger(value.lastSequence) ||
                value.lastSequence < sequence
              ) {
                throw new Error("Progress update was not applied");
              }
              return value;
            },
          });

        const result = await sendProgress(true);
        if (result?.value.status === "ignored") {
          // Match the web player when an earlier session saved a higher sequence.
          sequence = result.value.lastSequence;
          progressResyncs++;
          await sendProgress(false);
        }
      },
    );
  }

  async function viewer(index) {
    const arrival = started + (viewers === 1 ? 0 : (config.rampMs * index) / (viewers - 1));
    await waitUntil(arrival);
    if (performance.now() >= deadline) return;
    launchedViewers++;
    const catalog = apiUrl && catalogLoop(arrival);
    const manifest =
      apiUrl &&
      request("manifest", `${apiUrl}/v1/playback/${mediaId}/manifest`, {
        type: "json",
        validate: (value) => httpUrl(value?.masterPlaylistUrl, "HLS master playlist"),
      });
    const playback = apiUrl && apiPlayback(sessions[index]);
    const hls =
      mode === "api"
        ? undefined
        : (async () => {
            const url = manifestUrl ?? (await manifest)?.value;
            if (!url || performance.now() >= deadline) return undefined;
            return hlsPlaylist(url);
          })();
    const [session, segments] = await Promise.all([playback, hls, manifest]);
    if (segments) hlsReadyViewers++;
    const startedPlayback = performance.now();
    await Promise.all([
      catalog,
      segments && runSegments(request, segments, startedPlayback, deadline),
      session && (mode === "api" || segments) && progressLoop(session, startedPlayback, segments),
    ]);
  }

  if (setupPassed) {
    await Promise.all([
      waitUntil(deadline),
      ...Array.from({ length: viewers }, (_, index) => viewer(index)),
    ]);
  }

  const elapsedSeconds = setupPassed ? (performance.now() - started) / 1000 : 0;
  return {
    schemaVersion: 1,
    startedAt,
    finishedAt: new Date().toISOString(),
    config: {
      mode,
      apiUrl: apiUrl ?? null,
      mediaId: mediaId ?? null,
      hlsOriginOverride: manifestUrl?.origin ?? null,
      viewers,
      durationSeconds: config.durationMs / 1000,
      rampSeconds: config.rampMs / 1000,
      timeoutSeconds: config.timeoutMs / 1000,
      catalogIntervalSeconds: config.catalogIntervalMs / 1000,
      progressIntervalSeconds: PROGRESS_INTERVAL_MS / 1000,
      rendition,
    },
    setup: { passed: setupPassed, readyAccounts, elapsedSeconds: setupElapsedSeconds },
    elapsedSeconds,
    launchedViewers,
    playbackSessions,
    hlsReadyViewers,
    progressResyncs,
    endpoints: Object.fromEntries(
      Object.entries(metrics).map(([name, data]) => [
        name,
        summarize(
          data,
          ["register", "login"].includes(name) ? setupElapsedSeconds : elapsedSeconds,
        ),
      ]),
    ),
  };
}

async function main() {
  const options = parseLoadOptions(process.argv.slice(2), process.env);
  if (options.help) {
    console.log(HELP);
    return;
  }
  const report = await runStagingLoad(options);
  const serialized = `${JSON.stringify(report, null, 2)}\n`;
  if (options.output) await writeFile(options.output, serialized);
  else process.stdout.write(serialized);
  if (
    !report.setup.passed ||
    report.launchedViewers !== options.viewers ||
    (options.mode !== "cdn" && report.playbackSessions !== options.viewers) ||
    (options.mode !== "api" && report.hlsReadyViewers !== options.viewers) ||
    Object.values(report.endpoints).some(({ errors }) => errors > 0)
  ) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  firstHlsReference,
  loopbackUrl,
  parseStagingArgs,
  runStagingSmoke,
  waitForPublishedCatalog,
  writePrivateState,
} from "./staging-smoke.mjs";

const env = {
  STREAMFLOW_SMOKE_ADMIN_EMAIL: "admin@example.test",
  STREAMFLOW_SMOKE_ADMIN_PASSWORD: "private-admin-password-123",
  STREAMFLOW_SMOKE_USER_PASSWORD: "private-user-password-123",
};
const args = ["--output=/tmp/staging-report.json", "--state-file=/tmp/staging-private.json"];

test("all fetched object and API URLs stay on loopback, including playlist children", () => {
  for (const url of [
    "https://example.com/file",
    "https://127.0.0.1.evil.test/file",
    "https://user:secret@127.0.0.1/file",
    "file:///tmp/private",
    "https://127.0.0.1/file#fragment",
    "//example.com/segment.ts",
  ]) {
    assert.throws(() => loopbackUrl(url, "https://127.0.0.1:19443/public/master.m3u8"));
  }
  assert.equal(
    loopbackUrl("360p.m3u8", "https://127.0.0.1:19443/public/master.m3u8").href,
    "https://127.0.0.1:19443/public/360p.m3u8",
  );
  assert.equal(loopbackUrl("http://[::1]:3000").hostname, "[::1]");
  assert.equal(
    loopbackUrl("https://localhost:19443/private?signature=opaque").search,
    "?signature=opaque",
  );
});

test("CLI rejects nonlocal targets, ambiguous output, and unsupported configuration", () => {
  assert.equal(parseStagingArgs(args, env).apiBase, "https://127.0.0.1:18443");
  for (const extra of [
    "--api-base=https://example.com",
    "--api-base=https://127.0.0.1?token=secret",
    "--allow-nonlocal-target=true",
    "--timeout-ms=0",
  ])
    assert.throws(() => parseStagingArgs([...args, extra], env));
  assert.throws(() => parseStagingArgs([...args, args[0]], env));
  assert.throws(() => parseStagingArgs(["--output=/tmp/same", "--state-file=/tmp/same"], env));
  assert.throws(() => parseStagingArgs(args, {}));
});

test("private browser state replaces an existing public file with mode 0600", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "staging-state-test-"));
  try {
    const filename = path.join(directory, "private.json");
    await writeFile(filename, "old state", { mode: 0o644 });
    await writePrivateState(filename, { first: { password: env.STREAMFLOW_SMOKE_USER_PASSWORD } });
    assert.equal((await stat(filename)).mode & 0o777, 0o600);
    assert.equal(
      JSON.parse(await readFile(filename, "utf8")).first.password,
      env.STREAMFLOW_SMOKE_USER_PASSWORD,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("HLS graph rejects empty playlists instead of accepting a vacuous playback pass", () => {
  assert.throws(() => firstHlsReference("#EXTM3U\n#EXT-X-ENDLIST\n"));
  assert.throws(() => firstHlsReference("not an HLS playlist"));
  assert.equal(
    firstHlsReference("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n360p.m3u8\n"),
    "360p.m3u8",
  );
});

const publishedFixture = { id: "published-fixture" };
const previousCatalogItem = { id: "previous-item" };

function catalogPage(items) {
  return { data: { items, hasMore: false, nextCursor: null } };
}

test("catalog waits for the published fixture after stale and empty pages", async () => {
  const pages = [
    catalogPage([previousCatalogItem]),
    catalogPage([]),
    catalogPage([publishedFixture]),
  ];
  const waits = [];
  await waitForPublishedCatalog(
    async (label, route) => {
      assert.equal(label, "Public catalog");
      assert.equal(route, "/v1/media?limit=50");
      return pages.shift();
    },
    publishedFixture.id,
    async (ms) => {
      waits.push(ms);
    },
  );
  assert.equal(pages.length, 0);
  assert.deepEqual(waits, [1000, 1000]);
});

test("catalog stops missing-fixture retries at the shared ten-second deadline", async (context) => {
  const controller = new AbortController();
  const timeout = context.mock.method(AbortSignal, "timeout", () => controller.signal);
  const expectCatalog = context.mock.fn(async (_label, _route, { signal }) => {
    assert.equal(signal, controller.signal);
    return catalogPage([previousCatalogItem]);
  });
  let elapsed = 0;
  await assert.rejects(
    waitForPublishedCatalog(expectCatalog, publishedFixture.id, async (ms, _value, { signal }) => {
      assert.equal(signal, controller.signal);
      elapsed += ms;
      if (elapsed >= 10_000) controller.abort();
      signal.throwIfAborted();
    }),
    /Catalog is empty or missing the published fixture/,
  );
  assert.equal(timeout.mock.callCount(), 1);
  assert.deepEqual(timeout.mock.calls[0].arguments, [10_000]);
  assert.equal(elapsed, 10_000);
  assert.equal(expectCatalog.mock.callCount(), 10);
});

test("catalog reports missing fixture when the deadline expires mid-retry after a valid page", async (context) => {
  const controller = new AbortController();
  context.mock.method(AbortSignal, "timeout", () => controller.signal);
  let calls = 0;
  const expectCatalog = context.mock.fn(async () => {
    calls++;
    if (calls === 1) return catalogPage([previousCatalogItem]);
    controller.abort();
    throw new Error("Public catalog could not be reached");
  });
  await assert.rejects(
    waitForPublishedCatalog(expectCatalog, publishedFixture.id, async () => {}),
    /Catalog is empty or missing the published fixture/,
  );
  assert.equal(expectCatalog.mock.callCount(), 2);
});

test("catalog preserves reachability errors if the deadline expires on the first request", async (context) => {
  const controller = new AbortController();
  context.mock.method(AbortSignal, "timeout", () => controller.signal);
  const error = new Error("Public catalog could not be reached");
  const expectCatalog = context.mock.fn(async () => {
    controller.abort();
    throw error;
  });
  await assert.rejects(
    waitForPublishedCatalog(expectCatalog, publishedFixture.id, async () => {
      assert.fail("A failed first request should not wait");
    }),
    (failure) => failure === error,
  );
  assert.equal(expectCatalog.mock.callCount(), 1);
});

test("catalog fails immediately on malformed pages even when an item matches", async (context) => {
  for (const page of [
    {},
    catalogPage("not an array"),
    catalogPage([previousCatalogItem, {}]),
    catalogPage([publishedFixture, null]),
    { data: { items: [previousCatalogItem], hasMore: "false", nextCursor: null } },
  ]) {
    const expectCatalog = context.mock.fn(async () => page);
    await assert.rejects(
      waitForPublishedCatalog(expectCatalog, publishedFixture.id, async () => {
        assert.fail("A malformed page should fail before waiting");
      }),
      /Public catalog returned a malformed page/,
    );
    assert.equal(expectCatalog.mock.callCount(), 1);
  }
});

test("catalog does not retry HTTP, invalid JSON, or transport failures", async (context) => {
  for (const message of [
    "Public catalog returned HTTP 503",
    "Public catalog returned invalid JSON",
    "Public catalog could not be reached",
  ]) {
    const error = new Error(message);
    const expectCatalog = context.mock.fn(async () => {
      throw error;
    });
    await assert.rejects(
      waitForPublishedCatalog(expectCatalog, publishedFixture.id, async () => {
        assert.fail("A failed request should stop before waiting");
      }),
      (failure) => failure === error,
    );
    assert.equal(expectCatalog.mock.callCount(), 1);
  }
});

test("failed readiness writes a sanitized failure report and makes no auth mutations", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "staging-report-test-"));
  const originalFetch = globalThis.fetch;
  const originalLog = console.log;
  const calls = [];
  try {
    globalThis.fetch = async (_url, config) => {
      calls.push(config.method);
      throw new Error(`Sensitive transport detail: ${env.STREAMFLOW_SMOKE_ADMIN_PASSWORD}`);
    };
    console.log = () => {};
    const options = parseStagingArgs(
      [
        `--output=${path.join(directory, "report.json")}`,
        `--state-file=${path.join(directory, "state.json")}`,
      ],
      env,
    );
    const report = await runStagingSmoke(options);
    const serialized = await readFile(options.output, "utf8");
    assert.equal(report.success, false);
    assert.equal(report.counts.fail, 1);
    assert.deepEqual(calls, ["GET"]);
    assert.ok(!serialized.includes(env.STREAMFLOW_SMOKE_ADMIN_PASSWORD));
    assert.ok(!serialized.includes(env.STREAMFLOW_SMOKE_USER_PASSWORD));
    assert.match(serialized, /could not be reached/);
  } finally {
    globalThis.fetch = originalFetch;
    console.log = originalLog;
    await rm(directory, { recursive: true, force: true });
  }
});

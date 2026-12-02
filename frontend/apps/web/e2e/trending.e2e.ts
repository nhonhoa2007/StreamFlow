import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { type APIRequestContext, type Page, type Route, expect, test } from "@playwright/test";
import {
  AuthResponseSchema,
  type ConfirmDiscoveryPlayback,
  ConfirmDiscoveryPlaybackSchema,
  DiscoveryEventResponseSchema,
  type DiscoveryInteraction,
  DiscoveryInteractionSchema,
  DiscoveryMetricsResponseSchema,
  InitUploadResponseSchema,
  type MediaItem,
  PaginatedMediaResponseSchema,
  PlaybackManifestResponseSchema,
  ProgressResponseSchema,
  type RecommendationFeedResponse,
  RecommendationFeedResponseSchema,
  RecommendationMetricsResponseSchema,
  StartPlaybackResponseSchema,
  SubmissionDetailSchema,
  type TrendingFeedResponse,
  TrendingFeedResponseSchema,
} from "@streamflow/contracts";
import { discoveryFeed, recommendationFeed } from "../test-fixtures/discovery";

// Declared fixture-backed browser tests: real Next pages/catalog/details and native
// media events; discovery/auth/session HTTP is intercepted with canonical fixtures.
// These cases verify UI behavior, not server ranking or signed-token validation.
const api = "http://127.0.0.1:13000";
const web = "http://127.0.0.1:13001";
const accountToken = "browser-fixture-account-token";
const cors = {
  "Access-Control-Allow-Origin": web,
  "Access-Control-Allow-Credentials": "true",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
};

declare global {
  interface Window {
    __discoveryPlaying: number;
    __discoveryPlayAttempts: number;
  }
}

function toneWav() {
  const sampleRate = 8000;
  const sampleCount = sampleRate * 8;
  const wav = Buffer.alloc(44 + sampleCount * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(sampleCount * 2, 40);
  for (let index = 0; index < sampleCount; index++)
    wav.writeInt16LE(
      Math.round(Math.sin((index / sampleRate) * 2 * Math.PI * 440) * 1000),
      44 + index * 2,
    );
  return wav;
}

async function json(route: Route, value: unknown, status = 200) {
  if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
  return route.fulfill({ status, headers: cors, json: value });
}

async function fixtureRail(
  page: Page,
  {
    feed = discoveryFeed(),
    authenticated = false,
    recommendations,
    failFeed = false,
    failEvents = false,
    failConfirmation = false,
    failPlaybackActivity = false,
    blockPlayback = false,
    manifestGate,
  }: {
    feed?: TrendingFeedResponse;
    authenticated?: boolean;
    recommendations?: RecommendationFeedResponse;
    failFeed?: boolean;
    failEvents?: boolean;
    failConfirmation?: boolean;
    failPlaybackActivity?: boolean;
    blockPlayback?: boolean;
    manifestGate?: Promise<void>;
  } = {},
) {
  const interactions: DiscoveryInteraction[] = [];
  const confirmations: { payload: ConfirmDiscoveryPlayback; authorization?: string }[] = [];
  const playbackActivities: { url: string; body: string | null; authorization?: string }[] = [];
  const starts: string[] = [];
  const manifests: string[] = [];
  const recommendationRequests: string[] = [];
  await page.addInitScript(
    ({ blockPlayback }) => {
      window.__discoveryPlaying = 0;
      window.__discoveryPlayAttempts = 0;
      document.addEventListener(
        "playing",
        (event) => {
          if (event.isTrusted && event.target instanceof HTMLMediaElement)
            window.__discoveryPlaying++;
        },
        true,
      );
      const nativePlay = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        window.__discoveryPlayAttempts++;
        this.muted = true;
        return blockPlayback
          ? Promise.reject(
              new DOMException("Autoplay blocked by browser fixture", "NotAllowedError"),
            )
          : nativePlay.call(this);
      };
    },
    { blockPlayback },
  );
  await page.route("**/v1/discovery/trending", (route) =>
    failFeed ? route.abort("failed") : json(route, feed),
  );
  await page.route("**/v1/discovery/recommendations", (route) => {
    if (route.request().method() === "OPTIONS") return json(route, null);
    recommendationRequests.push(route.request().headers().authorization ?? "");
    return failFeed
      ? route.abort("failed")
      : json(
          route,
          recommendations ??
            recommendationFeed({ ...feed, fallbackReason: "disabled", experiment: "off" }),
        );
  });
  await page.route("**/v1/discovery/events", (route) => {
    if (route.request().method() === "OPTIONS") return json(route, null);
    interactions.push(DiscoveryInteractionSchema.parse(route.request().postDataJSON()));
    return failEvents ? route.abort("failed") : json(route, { recorded: true });
  });
  await page.route("**/v1/auth/refresh", (route) =>
    json(
      route,
      authenticated
        ? AuthResponseSchema.parse({
            accessToken: accountToken,
            user: {
              id: "20000000-0000-4000-8000-000000000001",
              email: "fixture@streamflow.test",
              role: "USER",
            },
          })
        : { message: "Guest fixture" },
      authenticated ? 200 : 401,
    ),
  );
  await page.route("**/v1/library/**", (route) => json(route, { items: [] }));
  await page.route("**/v1/playback/*/start", (route) => {
    if (route.request().method() === "OPTIONS") return json(route, null);
    const mediaId = new URL(route.request().url()).pathname.split("/").at(-2);
    const session = StartPlaybackResponseSchema.parse({
      sessionId: randomUUID(),
      mediaId,
      positionMs: 0,
    });
    starts.push(session.sessionId);
    return json(route, session, 201);
  });
  await page.route("**/v1/playback/sessions/*/discovery-start", (route) => {
    if (route.request().method() === "OPTIONS") return json(route, null);
    confirmations.push({
      payload: ConfirmDiscoveryPlaybackSchema.parse(route.request().postDataJSON()),
      authorization: route.request().headers().authorization,
    });
    return failConfirmation ? route.abort("failed") : json(route, { recorded: true });
  });
  await page.route("**/v1/playback/sessions/*/playing", (route) => {
    if (route.request().method() === "OPTIONS") return json(route, null);
    playbackActivities.push({
      url: route.request().url(),
      body: route.request().postData(),
      authorization: route.request().headers().authorization,
    });
    return failPlaybackActivity ? route.abort("failed") : json(route, { recorded: true });
  });
  await page.route("**/v1/playback/sessions/*/progress", (route) => {
    if (route.request().method() === "OPTIONS") return json(route, null);
    const payload = route.request().postDataJSON();
    return json(
      route,
      ProgressResponseSchema.parse({
        status: "updated",
        positionMs: payload.positionMs,
        lastSequence: payload.sequence,
      }),
    );
  });
  await page.route("**/v1/playback/*/manifest", async (route) => {
    const mediaId = new URL(route.request().url()).pathname.split("/").at(-2);
    if (mediaId) manifests.push(mediaId);
    await manifestGate;
    await json(
      route,
      PlaybackManifestResponseSchema.parse({
        mediaId,
        type: "AUDIO",
        title: "Native discovery playback fixture",
        sourceUrl: `${api}/fixtures/discovery-tone.wav`,
      }),
    );
  });
  await page.route("**/fixtures/discovery-tone.wav", (route) =>
    route.fulfill({
      status: 200,
      headers: cors,
      contentType: "audio/wav",
      body: toneWav(),
    }),
  );
  return {
    interactions,
    confirmations,
    playbackActivities,
    starts,
    manifests,
    recommendationRequests,
  };
}

async function settleFrames(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

async function demoAudio(
  request: import("@playwright/test").APIRequestContext,
): Promise<MediaItem> {
  const response = await request.get(`${api}/v1/media?type=AUDIO&limit=50`);
  expect(response.ok()).toBe(true);
  const item = PaginatedMediaResponseSchema.parse(await response.json()).items.find(
    (item) => item.title === "StreamFlow Demo Audio",
  );
  if (!item)
    throw new Error("The make demo audio fixture must be published for browser playback tests");
  return item;
}

async function playRailItem(page: Page, item: MediaItem) {
  const rail = page.getByTestId("trending-rail");
  await rail.scrollIntoViewIfNeeded();
  await rail
    .getByRole("button", { name: `Play ${item.title}`, exact: true })
    .first()
    .click();
  return page.getByRole("dialog").locator("video");
}

test("the homepage shows ten ranked titles and counts one real rail view", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 360 });
  const state = await fixtureRail(page);
  await page.goto("/");
  const rail = page.getByTestId("trending-rail");
  await expect(rail.getByRole("heading", { name: "Trending now", exact: true })).toBeVisible();
  await expect(rail.locator("article")).toHaveCount(10);
  await expect(rail).not.toBeInViewport();
  expect(state.interactions).toHaveLength(0);
  await rail.scrollIntoViewIfNeeded();
  await expect
    .poll(() => state.interactions.filter((event) => event.type === "impression").length)
    .toBe(1);
  await page.evaluate(() => window.scrollTo(0, 0));
  await settleFrames(page);
  await rail.scrollIntoViewIfNeeded();
  await settleFrames(page);
  expect(state.interactions).toHaveLength(1);
  await page.setViewportSize({ width: 1280, height: 900 });
  await rail.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await settleFrames(page);
  await rail.screenshot({ path: "/tmp/streamflow-p11-trending.png" });
  await expect(page.getByRole("heading", { name: "Films", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Recently added", exact: true })).toBeVisible();
});

for (const fallbackReason of ["empty", "stale"] as const) {
  test(`the homepage labels the ${fallbackReason} pipeline fallback as recently published`, async ({
    page,
  }) => {
    await fixtureRail(page, { feed: discoveryFeed({ source: "recent", fallbackReason }) });
    await page.goto("/");
    const rail = page.getByTestId("trending-rail");
    await expect(
      rail.getByRole("heading", { name: "Recently published", exact: true }),
    ).toBeVisible();
    await expect(rail.getByRole("heading", { name: "Trending now", exact: true })).toHaveCount(0);
    await expect(rail.locator("article")).toHaveCount(10);
  });
}

for (const authenticated of [false, true]) {
  test(`the disabled feature stays hidden for ${authenticated ? "an account" : "a guest"}`, async ({
    page,
  }) => {
    const state = await fixtureRail(page, {
      authenticated,
      feed: discoveryFeed({
        source: "disabled",
        fallbackReason: "disabled",
        items: [],
        trackingToken: null,
      }),
    });
    const loaded = page.waitForResponse((response) =>
      response.url().endsWith(`/v1/discovery/${authenticated ? "recommendations" : "trending"}`),
    );
    await page.goto("/");
    await loaded;
    await expect(
      page.getByRole("button", { name: authenticated ? "Sign out" : "Sign In", exact: true }),
    ).toBeVisible();
    await expect(page.getByTestId("trending-rail")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Discover", exact: true })).toBeVisible();
    expect(state.interactions).toHaveLength(0);
  });
}

test("a discovery outage leaves the rest of the homepage available", async ({ page }) => {
  await fixtureRail(page, { failFeed: true });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Films", exact: true })).toBeVisible();
  await expect(page.getByTestId("trending-rail")).toHaveCount(0);
});

test("an account gets one personalized rail and attributes its native playback", async ({
  page,
  request,
}) => {
  const item = await demoAudio(request);
  const recommendations = recommendationFeed({ items: [item] });
  const state = await fixtureRail(page, { authenticated: true, recommendations });
  await page.goto("/");
  const rail = page.getByTestId("trending-rail");
  await expect(rail).toHaveCount(1);
  await expect(rail.getByRole("heading", { name: "For you", exact: true })).toBeVisible();
  expect(state.recommendationRequests).toEqual([`Bearer ${accountToken}`]);
  await page.setViewportSize({ width: 1280, height: 900 });
  await rail.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await settleFrames(page);
  await rail.screenshot({ path: "/tmp/streamflow-p12-for-you.png" });
  const video = await playRailItem(page, item);
  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime))
    .toBeGreaterThan(0.1);
  await expect.poll(() => state.confirmations.length).toBe(1);
  expect(state.confirmations[0].payload.token).toBe(recommendations.trackingToken);
});

for (const [source, fallbackReason, experiment] of [
  ["trending", "control", "control"],
  ["recent", "no_signals", "treatment"],
  ["recent", "no_matches", "treatment"],
] as const) {
  test(`an account sees an honest ${fallbackReason} fallback title`, async ({ page }) => {
    await fixtureRail(page, {
      authenticated: true,
      recommendations: recommendationFeed({ source, fallbackReason, experiment }),
    });
    await page.goto("/");
    const rail = page.getByTestId("trending-rail");
    await expect(
      rail.getByRole("heading", {
        name: source === "trending" ? "Trending now" : "Recently published",
        exact: true,
      }),
    ).toBeVisible();
    await expect(rail.getByRole("heading", { name: "For you", exact: true })).toHaveCount(0);
  });
}

function fixtureAccount(id: number, accessToken: string) {
  return AuthResponseSchema.parse({
    accessToken,
    user: {
      id: `20000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
      email: `fixture-${id}@streamflow.test`,
      role: "USER",
    },
  });
}

test("discovery waits for account restoration before choosing its feed", async ({ page }) => {
  const state = await fixtureRail(page, {
    authenticated: true,
    recommendations: recommendationFeed(),
  });
  let releaseRestore = () => {};
  const restoreGate = new Promise<void>((resolve) => {
    releaseRestore = resolve;
  });
  let restoreRequested = false;
  let publicRequests = 0;
  await page.route("**/v1/discovery/trending", async (route) => {
    publicRequests++;
    await route.fallback();
  });
  await page.route("**/v1/auth/refresh", async (route) => {
    restoreRequested = true;
    await restoreGate;
    await json(route, fixtureAccount(1, accountToken));
  });
  try {
    await page.goto("/");
    await expect.poll(() => restoreRequested).toBe(true);
    await settleFrames(page);
    await expect(page.getByTestId("trending-rail")).toHaveCount(0);
    expect(publicRequests).toBe(0);
    expect(state.recommendationRequests).toHaveLength(0);
  } finally {
    releaseRestore();
  }
  await expect(page.getByRole("heading", { name: "For you", exact: true })).toBeVisible();
  expect(state.recommendationRequests).toHaveLength(1);
  expect(publicRequests).toBe(0);
});

test("logout removes a personalized rail while the guest feed is still loading", async ({
  page,
}) => {
  const recommendations = recommendationFeed({ items: [discoveryFeed().items[0]] });
  await fixtureRail(page, { authenticated: true, recommendations });
  let releaseGuest = () => {};
  const guestGate = new Promise<void>((resolve) => {
    releaseGuest = resolve;
  });
  let guestRequested = false;
  await page.route("**/v1/auth/logout", (route) => json(route, null));
  await page.route("**/v1/discovery/trending", async (route) => {
    guestRequested = true;
    await guestGate;
    await route.fallback();
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "For you", exact: true })).toBeVisible();
  try {
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect.poll(() => guestRequested).toBe(true);
    await expect(page.getByTestId("trending-rail")).toHaveCount(0);
  } finally {
    releaseGuest();
  }
  await expect(page.getByRole("heading", { name: "Trending now", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "For you", exact: true })).toHaveCount(0);
});

test("a late feed from the previous account cannot replace the next account's recommendations", async ({
  page,
}) => {
  const first = recommendationFeed({
    items: [discoveryFeed().items[0]],
    trackingToken: "first-view",
  });
  const second = recommendationFeed({
    items: [discoveryFeed().items[1]],
    trackingToken: "second-view",
  });
  const secondAccount = fixtureAccount(2, "second-account-token");
  const state = await fixtureRail(page, { authenticated: true });
  let releaseFirst = () => {};
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let firstRequested = false;
  let firstFinished = false;
  await page.route("**/v1/auth/logout", (route) => json(route, null));
  await page.route("**/v1/auth/login", (route) => json(route, secondAccount));
  await page.route("**/v1/discovery/recommendations", async (route) => {
    if (route.request().method() === "OPTIONS") return json(route, null);
    if (route.request().headers().authorization === `Bearer ${secondAccount.accessToken}`)
      return json(route, second);
    firstRequested = true;
    await firstGate;
    // Abort may have reached the browser first; either completion must be ignored.
    await json(route, first).catch(() => undefined);
    firstFinished = true;
  });
  try {
    await page.goto("/");
    await expect.poll(() => firstRequested).toBe(true);
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await page.getByRole("button", { name: "Sign In", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Email address").fill(secondAccount.user.email);
    await dialog.getByLabel("Password", { exact: true }).fill("Fixture-password-1");
    await dialog.locator("form").getByRole("button", { name: "Sign in", exact: true }).click();
    const rail = page.getByTestId("trending-rail");
    await expect(
      rail.getByRole("heading", { name: second.items[0].title, exact: true }),
    ).toBeVisible();
  } finally {
    releaseFirst();
  }
  await expect.poll(() => firstFinished).toBe(true);
  await settleFrames(page);
  const rail = page.getByTestId("trending-rail");
  await expect(rail.getByRole("heading", { name: first.items[0].title, exact: true })).toHaveCount(
    0,
  );
  await expect(
    rail.getByRole("heading", { name: second.items[0].title, exact: true }),
  ).toBeVisible();
  expect(state.interactions.some(({ token }) => token === first.trackingToken)).toBe(false);
});

test("refreshing credentials for the same account keeps one feed and one visible impression", async ({
  page,
}) => {
  const recommendations = recommendationFeed({ items: [discoveryFeed().items[0]] });
  const item = recommendations.items[0];
  const state = await fixtureRail(page, { authenticated: true, recommendations });
  let refreshes = 0;
  await page.route("**/v1/auth/refresh", (route) =>
    json(route, fixtureAccount(1, ++refreshes === 1 ? accountToken : "refreshed-account-token")),
  );
  let favoriteRequests = 0;
  await page.route("**/v1/library/favorites", (route) =>
    json(route, {
      items:
        favoriteRequests >= 2
          ? [{ mediaId: item.id, createdAt: "2026-11-26T00:00:00.000Z", media: item }]
          : [],
    }),
  );
  await page.route("**/favorite", (route) => {
    if (route.request().method() === "OPTIONS") return json(route, null);
    favoriteRequests++;
    return json(route, { favorited: true }, favoriteRequests === 1 ? 401 : 200);
  });
  await page.goto("/");
  const rail = page.getByTestId("trending-rail");
  await rail.scrollIntoViewIfNeeded();
  await expect
    .poll(() => state.interactions.filter(({ type }) => type === "impression").length)
    .toBe(1);
  await rail.getByRole("button", { name: `Save ${item.title}`, exact: true }).click();
  await expect.poll(() => favoriteRequests).toBe(2);
  await expect.poll(() => refreshes).toBe(2);
  await expect(
    rail.getByRole("button", { name: `Remove ${item.title} from favorites`, exact: true }),
  ).toBeVisible();
  expect(state.recommendationRequests).toHaveLength(1);
  expect(state.interactions.filter(({ type }) => type === "impression")).toHaveLength(1);
});

test("a guest can select and actually play without creating an account playback metric", async ({
  page,
  request,
}) => {
  const item = await demoAudio(request);
  const state = await fixtureRail(page, { feed: discoveryFeed({ items: [item] }) });
  await page.goto("/");
  const video = await playRailItem(page, item);
  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime))
    .toBeGreaterThan(0.1);
  await expect
    .poll(() => state.interactions.filter((event) => event.type === "selection").length)
    .toBe(1);
  expect(state.starts).toHaveLength(0);
  expect(state.confirmations).toHaveLength(0);
  expect(state.playbackActivities).toHaveLength(0);
});

test("an account playback is confirmed only after native playing and once through pause/resume", async ({
  page,
  request,
}) => {
  const item = await demoAudio(request);
  let releaseManifest = () => {};
  const manifestGate = new Promise<void>((resolve) => {
    releaseManifest = resolve;
  });
  const state = await fixtureRail(page, {
    authenticated: true,
    manifestGate,
    feed: discoveryFeed({ items: [item] }),
  });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  const video = await playRailItem(page, item);
  try {
    await expect.poll(() => state.manifests.length).toBe(1);
    expect(state.starts).toHaveLength(1);
    await settleFrames(page);
    expect(state.confirmations).toHaveLength(0);
  } finally {
    releaseManifest();
  }
  await expect.poll(() => state.confirmations.length).toBe(1);
  await expect.poll(() => state.playbackActivities.length).toBe(1);
  expect(state.confirmations[0].authorization).toBe(`Bearer ${accountToken}`);
  expect(state.confirmations[0].payload.token).toBe(discoveryFeed().trackingToken);
  expect(state.playbackActivities[0]).toEqual({
    url: `${api}/v1/playback/sessions/${state.starts[0]}/playing`,
    body: null,
    authorization: `Bearer ${accountToken}`,
  });
  await expect.poll(() => page.evaluate(() => window.__discoveryPlaying)).toBeGreaterThan(0);
  await video.evaluate((element: HTMLVideoElement) => element.pause());
  await video.evaluate((element: HTMLVideoElement) => element.play());
  await expect.poll(() => page.evaluate(() => window.__discoveryPlaying)).toBeGreaterThan(1);
  await settleFrames(page);
  expect(state.confirmations).toHaveLength(1);
  expect(state.playbackActivities).toHaveLength(1);
});

test("blocked autoplay never produces a discovery playback confirmation", async ({
  page,
  request,
}) => {
  const item = await demoAudio(request);
  const state = await fixtureRail(page, {
    authenticated: true,
    blockPlayback: true,
    feed: discoveryFeed({ items: [item] }),
  });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  const video = await playRailItem(page, item);
  await expect.poll(() => page.evaluate(() => window.__discoveryPlayAttempts)).toBeGreaterThan(0);
  await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.paused)).toBe(true);
  await settleFrames(page);
  expect(state.starts).toHaveLength(1);
  expect(state.confirmations).toHaveLength(0);
  expect(state.playbackActivities).toHaveLength(0);
  expect(await page.evaluate(() => window.__discoveryPlaying)).toBe(0);
});

for (const authenticated of [false, true]) {
  test(`same-title replay isolates the previous media element for ${authenticated ? "an account" : "a guest"}`, async ({
    page,
    request,
  }) => {
    const item = await demoAudio(request);
    const state = await fixtureRail(page, {
      authenticated,
      feed: discoveryFeed({ items: [item] }),
    });
    await page.goto("/");
    await expect(
      page.getByRole("button", { name: authenticated ? "Sign out" : "Sign In", exact: true }),
    ).toBeVisible();
    const video = await playRailItem(page, item);
    await expect.poll(() => page.evaluate(() => window.__discoveryPlaying)).toBe(1);
    await expect.poll(() => state.confirmations.length).toBe(authenticated ? 1 : 0);
    const previousVideo = await video.elementHandle();
    if (!previousVideo) throw new Error("The first playback must have a media element");
    await page.getByRole("button", { name: "Minimize player", exact: true }).click();

    let releaseManifest = () => {};
    let manifestRequested = false;
    const manifestGate = new Promise<void>((resolve) => {
      releaseManifest = resolve;
    });
    await page.route("**/v1/playback/*/manifest", async (route) => {
      manifestRequested = true;
      await manifestGate;
      await route.fallback();
    });
    try {
      await playRailItem(page, item);
      await expect.poll(() => manifestRequested).toBe(true);
      expect(state.starts).toHaveLength(authenticated ? 2 : 0);
      // Model a late queued event from the previous source while the next one loads.
      // It must stay attached to the old element instead of confirming the new request.
      await previousVideo.evaluate((element) => element.dispatchEvent(new Event("playing")));
      await settleFrames(page);
      expect(state.confirmations).toHaveLength(authenticated ? 1 : 0);
      expect(state.playbackActivities).toHaveLength(authenticated ? 1 : 0);
    } finally {
      releaseManifest();
    }
    await expect.poll(() => page.evaluate(() => window.__discoveryPlaying)).toBe(2);
    await expect.poll(() => state.confirmations.length).toBe(authenticated ? 2 : 0);
    await expect.poll(() => state.playbackActivities.length).toBe(authenticated ? 2 : 0);
    await expect
      .poll(() =>
        page
          .getByRole("dialog")
          .locator("video")
          .evaluate((element: HTMLVideoElement) => element.currentTime),
      )
      .toBeGreaterThan(0.1);
  });
}

test("interaction and confirmation delivery failures never block native playback", async ({
  page,
  request,
}) => {
  const item = await demoAudio(request);
  const state = await fixtureRail(page, {
    authenticated: true,
    failEvents: true,
    failConfirmation: true,
    failPlaybackActivity: true,
    feed: discoveryFeed({ items: [item] }),
  });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  const video = await playRailItem(page, item);
  await expect.poll(() => state.confirmations.length).toBe(1);
  await expect.poll(() => state.playbackActivities.length).toBe(1);
  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime))
    .toBeGreaterThan(0.2);
  expect(await video.evaluate((element: HTMLVideoElement) => element.error)).toBeNull();
  await expect(page.getByRole("button", { name: "Try again", exact: true })).toHaveCount(0);
});

test("details retain a selected rail context once without attributing a later play", async ({
  page,
  request,
}) => {
  const item = await demoAudio(request);
  const feed = discoveryFeed({ items: [item] });
  const state = await fixtureRail(page, { authenticated: true, feed });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  const rail = page.getByTestId("trending-rail");
  await rail.getByRole("button", { name: `Open ${item.title}`, exact: true }).click();
  await expect(page).toHaveURL(/railSelection=[a-f\d-]{36}/);
  expect(page.url()).not.toContain(feed.trackingToken);
  await expect(
    page.getByRole("heading", { name: item.title, level: 1, exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Listen now", exact: true }).click();
  await expect.poll(() => state.confirmations.length).toBe(1);
  await page.getByRole("button", { name: "Stop playback", exact: true }).click();
  await page.getByRole("button", { name: "Listen now", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__discoveryPlaying)).toBeGreaterThan(1);
  await settleFrames(page);
  expect(state.starts).toHaveLength(2);
  expect(state.confirmations).toHaveLength(1);
  expect(state.interactions.filter((event) => event.type === "selection")).toHaveLength(1);
});

test("real-stack fallback records an impression, selection, and actual account playback in admin metrics", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  // No HTTP interception in this flow: demo auth, signed feed/token, media/session,
  // discovery writes, HLS assets, and admin counters all use the running stack.
  const adminLogin = await request.post(`${api}/v1/auth/login`, {
    data: {
      email: "demo-admin@streamflow.test",
      password: process.env.STREAMFLOW_DEMO_ADMIN_PASSWORD ?? "",
    },
  });
  expect(adminLogin.ok()).toBe(true);
  const admin = AuthResponseSchema.parse(await adminLogin.json());
  async function metrics() {
    const response = await request.get(`${api}/v1/admin/discovery/metrics`, {
      headers: { Authorization: `Bearer ${admin.accessToken}` },
    });
    expect(response.ok()).toBe(true);
    return DiscoveryMetricsResponseSchema.parse(await response.json());
  }
  async function recommendationMetrics() {
    const response = await request.get(`${api}/v1/admin/discovery/recommendations/metrics`, {
      headers: { Authorization: `Bearer ${admin.accessToken}` },
    });
    expect(response.ok()).toBe(true);
    return RecommendationMetricsResponseSchema.parse(await response.json());
  }
  const before = (await metrics()).sources.find((source) => source.source === "recent");
  const recommendationsBefore = await recommendationMetrics();
  await page.setViewportSize({ width: 1280, height: 500 });
  await page.addInitScript(() => {
    window.__discoveryPlaying = 0;
    document.addEventListener(
      "playing",
      (event) => {
        if (event.isTrusted && event.target instanceof HTMLMediaElement)
          window.__discoveryPlaying++;
      },
      true,
    );
  });
  const feedResponse = page.waitForResponse((response) =>
    response.url().endsWith("/v1/discovery/trending"),
  );
  await page.goto("/");
  const guestFeed = TrendingFeedResponseSchema.parse(await (await feedResponse).json());
  expect(guestFeed.source).toBe("recent");
  expect(["empty", "stale"]).toContain(guestFeed.fallbackReason);
  const accountFeedResponse = page.waitForResponse((response) =>
    response.url().endsWith("/v1/discovery/recommendations"),
  );
  const impressionResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/v1/discovery/events") &&
      response.request().postDataJSON()?.type === "impression" &&
      response.request().postDataJSON()?.token !== guestFeed.trackingToken,
  );

  await page.getByRole("button", { name: "Sign In", exact: true }).click();
  const auth = page.getByRole("dialog");
  await auth.getByRole("button", { name: "Create account", exact: true }).click();
  await auth.getByLabel("Email address").fill(`${randomUUID()}@streamflow.test`);
  await auth.getByLabel("Password", { exact: true }).fill(`Discovery-${randomUUID()}-1`);
  await auth.getByRole("button", { name: "Create your account", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  const feed = RecommendationFeedResponseSchema.parse(await (await accountFeedResponse).json());
  if (
    process.env.RECOMMENDATIONS_ENABLED === "true" &&
    process.env.RECOMMENDATIONS_ROLLOUT_PERCENT === "100"
  ) {
    expect(feed.experiment).toBe("treatment");
    expect(feed.fallbackReason).toBe("no_signals");
  } else if (process.env.RECOMMENDATIONS_ENABLED !== "true") {
    expect(feed.experiment).toBe("off");
    expect(feed.fallbackReason).toBe("disabled");
  }
  expect(feed.source).toBe("recent");
  const item = feed.items.find((item) => item.type === "AUDIO");
  if (!item) throw new Error("The demo fallback feed must include its published audio fixture");
  const rail = page.getByTestId("trending-rail");
  await expect(
    rail.getByRole("heading", { name: "Recently published", exact: true }),
  ).toBeVisible();
  await rail.scrollIntoViewIfNeeded();
  const impression = await impressionResponse;
  expect(impression.ok()).toBe(true);
  expect(DiscoveryEventResponseSchema.parse(await impression.json()).recorded).toBe(true);

  const selectionResponse = page.waitForResponse(
    (response) =>
      response.url().endsWith("/v1/discovery/events") &&
      response.request().postDataJSON()?.type === "selection",
  );
  const confirmationResponse = page.waitForResponse((response) =>
    response.url().endsWith("/discovery-start"),
  );
  const video = await playRailItem(page, item);
  await video.evaluate((element: HTMLVideoElement) => {
    element.muted = true;
    void element.play().catch(() => undefined);
  });
  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime))
    .toBeGreaterThan(0.1);
  expect((await selectionResponse).ok()).toBe(true);
  const confirmation = await confirmationResponse;
  expect(confirmation.ok()).toBe(true);
  expect(DiscoveryEventResponseSchema.parse(await confirmation.json()).recorded).toBe(true);
  expect(ConfirmDiscoveryPlaybackSchema.parse(confirmation.request().postDataJSON()).token).toBe(
    feed.trackingToken,
  );
  expect(confirmation.request().headers().authorization).toMatch(/^Bearer /);
  expect(await page.evaluate(() => window.__discoveryPlaying)).toBeGreaterThan(0);
  await expect
    .poll(
      async () =>
        (await metrics()).sources.find((source) => source.source === "recent")?.playbackStarts ?? 0,
    )
    .toBeGreaterThanOrEqual((before?.playbackStarts ?? 0) + 1);
  const after = (await metrics()).sources.find((source) => source.source === "recent");
  expect(after?.impressions).toBeGreaterThanOrEqual((before?.impressions ?? 0) + 1);
  expect(after?.selections).toBeGreaterThanOrEqual((before?.selections ?? 0) + 1);
  const recommendationsAfter = await recommendationMetrics();
  if (feed.experiment !== "off") {
    const prior = recommendationsBefore.variants.find(
      ({ experiment }) => experiment === feed.experiment,
    );
    const current = recommendationsAfter.variants.find(
      ({ experiment }) => experiment === feed.experiment,
    );
    expect(current?.requests).toBeGreaterThanOrEqual((prior?.requests ?? 0) + 1);
    expect(current?.fallbackRequests).toBeGreaterThanOrEqual((prior?.fallbackRequests ?? 0) + 1);
    expect(current?.impressions).toBeGreaterThanOrEqual((prior?.impressions ?? 0) + 1);
    expect(current?.selections).toBeGreaterThanOrEqual((prior?.selections ?? 0) + 1);
    expect(current?.playbackStarts).toBeGreaterThanOrEqual((prior?.playbackStarts ?? 0) + 1);
  }
});

test("real-stack personalized recommendations follow each account's signals and hide removed titles", async ({
  page,
  request,
}) => {
  test.skip(
    process.env.RECOMMENDATIONS_ENABLED !== "true" ||
      process.env.RECOMMENDATIONS_ROLLOUT_PERCENT !== "100",
    "Run with the isolated demo recommendation pilot enabled for all synthetic accounts",
  );
  test.setTimeout(180_000);
  const adminLogin = await request.post(`${api}/v1/auth/login`, {
    data: {
      email: "demo-admin@streamflow.test",
      password: process.env.STREAMFLOW_DEMO_ADMIN_PASSWORD ?? "",
    },
  });
  expect(adminLogin.ok()).toBe(true);
  const admin = AuthResponseSchema.parse(await adminLogin.json());
  const adminHeaders = { Authorization: `Bearer ${admin.accessToken}` };
  const created: string[] = [];
  const removed = new Set<string>();
  const marker = randomUUID();

  async function account() {
    const credentials = {
      email: `${randomUUID()}@streamflow.test`,
      password: `Recommendations-${randomUUID()}-1`,
    };
    const response = await request.post(`${api}/v1/auth/register`, { data: credentials });
    expect(response.status()).toBe(201);
    const auth = AuthResponseSchema.parse(await response.json());
    return { ...credentials, ...auth, headers: { Authorization: `Bearer ${auth.accessToken}` } };
  }

  async function detail(id: string, headers: { Authorization: string }) {
    const response = await request.get(`${api}/v1/me/media/${id}`, { headers });
    expect(response.ok()).toBe(true);
    return SubmissionDetailSchema.parse(await response.json());
  }

  async function publish(
    owner: Awaited<ReturnType<typeof account>>,
    title: string,
    buffer: Buffer,
  ) {
    const response = await request.post(`${api}/v1/uploads/init`, {
      headers: owner.headers,
      data: {
        title,
        filename: "recommendation.mp3",
        mimeType: "audio/mpeg",
        expectedSize: buffer.length,
        type: "AUDIO",
      },
    });
    expect(response.ok()).toBe(true);
    const upload = InitUploadResponseSchema.parse(await response.json());
    created.push(upload.mediaId);
    expect(
      (
        await request.put(upload.presignedUrl, {
          headers: { "Content-Type": "audio/mpeg" },
          data: buffer,
        })
      ).ok(),
    ).toBe(true);
    expect(
      (
        await request.post(`${api}/v1/uploads/${upload.uploadId}/complete`, {
          headers: owner.headers,
        })
      ).ok(),
    ).toBe(true);
    await expect
      .poll(async () => (await detail(upload.mediaId, owner.headers)).moderationStatus, {
        timeout: 35_000,
      })
      .toBe("PENDING_REVIEW");
    const pending = await detail(upload.mediaId, owner.headers);
    expect(
      (
        await request.post(`${api}/v1/admin/reviews/${upload.mediaId}/approve`, {
          headers: adminHeaders,
          data: { expectedVersion: pending.version },
        })
      ).ok(),
    ).toBe(true);
    await expect
      .poll(async () => (await detail(upload.mediaId, owner.headers)).publicationStatus, {
        timeout: 35_000,
      })
      .toBe("PUBLISHED");
    return upload.mediaId;
  }

  async function signIn(owner: Awaited<ReturnType<typeof account>>) {
    const received = page.waitForResponse(
      (response) => response.url().endsWith("/v1/discovery/recommendations") && response.ok(),
    );
    await page.getByRole("button", { name: "Sign In", exact: true }).click();
    const auth = page.getByRole("dialog");
    await auth.getByLabel("Email address").fill(owner.email);
    await auth.getByLabel("Password", { exact: true }).fill(owner.password);
    await auth.locator("form").getByRole("button", { name: "Sign in", exact: true }).click();
    const response = await received;
    expect(response.headers()["cache-control"]).toBe("private, no-store");
    return RecommendationFeedResponseSchema.parse(await response.json());
  }

  try {
    const [first, second] = await Promise.all([account(), account()]);
    const buffer = execFileSync("ffmpeg", [
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=550:sample_rate=44100",
      "-t",
      "2",
      "-c:a",
      "libmp3lame",
      "-f",
      "mp3",
      "pipe:1",
    ]);
    const firstSeed = await publish(first, `First preference seed ${marker}`, buffer);
    const firstPick = await publish(first, `First recommendation ${marker}`, buffer);
    const secondSeed = await publish(second, `Second preference seed ${marker}`, buffer);
    const secondPick = await publish(second, `Second recommendation ${marker}`, buffer);

    // Only synthetic titles created above receive controlled ranking labels. All
    // uploads, review decisions, HLS assets, auth and discovery responses are real.
    // This fixed loopback database is the demo, never the pre-existing Stage B stack.
    const { createDatabase } = await import("@streamflow/database");
    const db = createDatabase(
      "postgres://streamflow:streamflow-demo@127.0.0.1:15432/streamflow_demo",
    );
    try {
      for (const [owner, ids, label] of [
        [first, [firstSeed, firstPick], `browser-first-${marker}`],
        [second, [secondSeed, secondPick], `browser-second-${marker}`],
      ] as const) {
        for (const id of ids) {
          const updated = await db.client`
            UPDATE media SET classification_labels = ARRAY[${label}]::text[]
            WHERE id = ${id}::uuid AND owner_id = ${owner.user.id}::uuid
            RETURNING id
          `;
          expect(updated).toHaveLength(1);
        }
      }
    } finally {
      await db.close();
    }
    expect(
      (
        await request.post(`${api}/v1/media/${firstSeed}/favorite`, { headers: first.headers })
      ).ok(),
    ).toBe(true);
    const started = await request.post(`${api}/v1/playback/${secondSeed}/start`, {
      headers: second.headers,
    });
    expect(started.ok()).toBe(true);
    const session = StartPlaybackResponseSchema.parse(await started.json());
    expect(
      (
        await request.put(`${api}/v1/playback/sessions/${session.sessionId}/progress`, {
          headers: second.headers,
          data: { sequence: 1, positionMs: 1000 },
        })
      ).ok(),
    ).toBe(true);

    await page.goto("/");
    const firstFeed = await signIn(first);
    expect(firstFeed).toMatchObject({
      source: "personalized",
      experiment: "treatment",
      fallbackReason: null,
    });
    expect(firstFeed.items.map(({ id }) => id)).toEqual([firstPick]);
    const rail = page.getByTestId("trending-rail");
    await expect(rail.getByRole("heading", { name: "For you", exact: true })).toBeVisible();
    await expect(
      rail.getByRole("button", { name: `Play Second recommendation ${marker}`, exact: true }),
    ).toHaveCount(0);
    const confirmation = page.waitForResponse((response) =>
      response.url().endsWith("/discovery-start"),
    );
    const player = await playRailItem(page, firstFeed.items[0]);
    await player.evaluate((element: HTMLVideoElement) => {
      element.muted = true;
      void element.play();
    });
    await expect
      .poll(() => player.evaluate((element: HTMLVideoElement) => element.currentTime))
      .toBeGreaterThan(0.1);
    const confirmed = await confirmation;
    expect(confirmed.ok()).toBe(true);
    expect(DiscoveryEventResponseSchema.parse(await confirmed.json()).recorded).toBe(true);
    expect(confirmed.request().postDataJSON().token).toBe(firstFeed.trackingToken);
    await page.getByRole("button", { name: "Stop playback" }).click();
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(rail.getByRole("heading", { name: "For you", exact: true })).toHaveCount(0);

    const secondFeed = await signIn(second);
    expect(secondFeed).toMatchObject({
      source: "personalized",
      experiment: "treatment",
      fallbackReason: null,
    });
    expect(secondFeed.items.map(({ id }) => id)).toEqual([secondPick]);
    await expect(rail.getByRole("heading", { name: "For you", exact: true })).toBeVisible();
    await expect(
      rail
        .getByRole("button", { name: `Play Second recommendation ${marker}`, exact: true })
        .first(),
    ).toBeVisible();
    await expect(
      rail.getByRole("button", { name: `Play First recommendation ${marker}`, exact: true }),
    ).toHaveCount(0);

    const current = await detail(secondPick, second.headers);
    expect(
      (
        await request.delete(`${api}/v1/admin/media/${secondPick}`, {
          headers: adminHeaders,
          data: { expectedVersion: current.version },
        })
      ).ok(),
    ).toBe(true);
    removed.add(secondPick);
    const updated = page.waitForResponse(
      (response) => response.url().endsWith("/v1/discovery/recommendations") && response.ok(),
    );
    await page.reload();
    const fallback = RecommendationFeedResponseSchema.parse(await (await updated).json());
    expect(fallback).toMatchObject({
      source: "recent",
      experiment: "treatment",
      fallbackReason: "no_matches",
    });
    expect(fallback.items.map(({ id }) => id)).not.toContain(secondPick);
    await expect(
      rail.getByRole("heading", { name: "Recently published", exact: true }),
    ).toBeVisible();
    await expect(
      rail.getByRole("button", { name: `Play Second recommendation ${marker}`, exact: true }),
    ).toHaveCount(0);
  } finally {
    const cleanup = await Promise.allSettled(
      created
        .filter((id) => !removed.has(id))
        .map(async (id) => {
          const response = await request.get(`${api}/v1/admin/reviews/${id}`, {
            headers: adminHeaders,
          });
          if (response.status() === 404) return;
          expect(response.ok()).toBe(true);
          const media = SubmissionDetailSchema.parse(await response.json());
          expect(
            (
              await request.delete(`${api}/v1/admin/media/${id}`, {
                headers: adminHeaders,
                data: { expectedVersion: media.version },
              })
            ).ok(),
          ).toBe(true);
        }),
    );
    expect(cleanup.filter((result) => result.status === "rejected")).toEqual([]);
  }
});

import { type Page, type Response, expect, test } from "@playwright/test";
import {
  ContinueWatchingResponseSchema,
  PlaybackManifestResponseSchema,
  ProgressResponseSchema,
  StartPlaybackResponseSchema,
} from "@streamflow/contracts";
import { type StagingAccount, loopbackHttpsOrigin, stagingState } from "./staging-state";
import { expectAccountState, openSignIn, signOutFromHeader } from "./ui-helpers";

const state = stagingState();

function apiResponse(response: Response, path: string, method = "GET") {
  const url = new URL(response.url());
  return (
    url.origin === state.apiBase && url.pathname === path && response.request().method() === method
  );
}

function section(page: Page, name: string) {
  return page.locator("section").filter({
    has: page.getByRole("heading", { name, exact: true }),
  });
}

async function signIn(page: Page, owner: StagingAccount) {
  try {
    await openSignIn(page);
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByLabel("Email")).toBeVisible();
    await dialog.getByLabel("Email").fill(owner.email);
    await dialog.getByLabel("Mật khẩu", { exact: true }).fill(owner.password);
    const login = page.waitForResponse((response) =>
      apiResponse(response, "/v1/auth/login", "POST"),
    );
    const favorites = page.waitForResponse((response) =>
      apiResponse(response, "/v1/library/favorites"),
    );
    const [, response, favoritesResponse] = await Promise.all([
      dialog.locator("form").getByRole("button", { name: "Đăng nhập", exact: true }).click(),
      login,
      favorites,
    ]);
    if (!response.ok()) throw new Error("Login failed.");
    const result = (await response.json()) as { user?: { id?: string } };
    if (result.user?.id !== owner.userId) throw new Error("Unexpected signed-in account.");
    if (!favoritesResponse.ok()) throw new Error("Could not load owned favorites.");
    await expect(dialog).not.toBeVisible();
    await expectAccountState(page, true);
  } catch {
    // Playwright fill() errors can include the submitted value. Replace those
    // errors and clear the page so failure context cannot retain the auth form.
    await page.goto("about:blank").catch(() => {});
    throw new Error("Staging UI sign-in failed; credential details were redacted.");
  }
}

async function signOut(page: Page) {
  const logout = page.waitForResponse((response) =>
    apiResponse(response, "/v1/auth/logout", "POST"),
  );
  await signOutFromHeader(page);
  expect((await logout).ok(), "Real logout API response").toBe(true);
  await expectAccountState(page, false);
}

test("deployed HTTPS guest, real HLS playback, resume, saved library, and account isolation", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    document.addEventListener(
      "playing",
      (event) => {
        if (event.isTrusted && event.target instanceof HTMLMediaElement) {
          const root = document.documentElement;
          root.dataset.stagingTrustedPlaying = String(
            Number(root.dataset.stagingTrustedPlaying ?? "0") + 1,
          );
        }
      },
      true,
    );
  });
  const homepage = await page.goto("/");
  expect(homepage?.status(), "Deployed guest homepage status").toBe(200);
  await expect(
    page
      .getByRole("region", { name: "Lựa chọn cho tối nay", exact: true })
      .getByRole("heading", { level: 1 }),
  ).toBeVisible();
  const featured = page.getByRole("region", { name: "Lựa chọn cho tối nay", exact: true });
  await expect(featured.getByRole("heading", { level: 1 })).toBeVisible();
  for (const name of ["Phim", "Mới thêm"]) {
    const rail = page.getByRole("region", { name, exact: true });
    await expect(rail.getByRole("article").first()).toBeVisible();
  }
  await page.screenshot({ path: testInfo.outputPath("guest-desktop.png"), fullPage: true });

  await signIn(page, state.first);
  const restoredFavorites = page.waitForResponse((response) =>
    apiResponse(response, "/v1/library/favorites"),
  );
  await page.goto(`/media/${state.media.id}`);
  expect((await restoredFavorites).ok(), "Reloaded session must load its owned favorites").toBe(
    true,
  );
  await expect(page.getByRole("heading", { name: state.media.title, level: 1 })).toBeVisible();
  const saved = page.getByRole("button", { name: "Đã lưu", exact: true });
  // Repeated runs remain useful: remove an existing saved flag through the UI.
  if (await saved.isVisible()) {
    const removed = page.waitForResponse((response) =>
      apiResponse(response, `/v1/media/${state.media.id}/favorite`, "DELETE"),
    );
    await saved.click();
    expect((await removed).ok()).toBe(true);
  }
  const favorite = page.waitForResponse((response) =>
    apiResponse(response, `/v1/media/${state.media.id}/favorite`, "POST"),
  );
  await page.getByRole("button", { name: "Thêm vào thư viện", exact: true }).click();
  expect((await favorite).ok(), "Real favorite mutation").toBe(true);
  await expect(saved).toHaveAttribute("aria-pressed", "true");

  const start = page.waitForResponse((response) =>
    apiResponse(response, `/v1/playback/${state.media.id}/start`, "POST"),
  );
  const manifestResponse = page.waitForResponse((response) =>
    apiResponse(response, `/v1/playback/${state.media.id}/manifest`),
  );
  const playing = page.waitForResponse((response) => {
    const path = new URL(response.url()).pathname;
    return (
      /^\/v1\/playback\/sessions\/[^/]+\/playing$/.test(path) &&
      response.request().method() === "POST"
    );
  });
  const segment = page.waitForResponse(
    (response) => /\.(?:ts|m4s|aac)$/.test(new URL(response.url()).pathname) && response.ok(),
  );
  await page
    .getByRole("button", {
      name: state.media.type === "VIDEO" ? "Xem ngay" : "Nghe ngay",
      exact: true,
    })
    .click();
  const startedResponse = await start;
  expect(startedResponse.ok(), "Real playback session start").toBe(true);
  const started = StartPlaybackResponseSchema.parse(await startedResponse.json());
  const manifestResult = await manifestResponse;
  expect(manifestResult.ok()).toBe(true);
  const manifest = PlaybackManifestResponseSchema.parse(await manifestResult.json());
  expect(Boolean(manifest.masterPlaylistUrl), "Published fixture must use HLS").toBe(true);
  const masterUrl = new URL(manifest.masterPlaylistUrl ?? "");
  const mediaOrigin = loopbackHttpsOrigin(masterUrl.origin);
  expect(masterUrl.pathname).toMatch(/\.m3u8$/);
  expect((await playing).ok(), "Native playback must reach the real /playing API").toBe(true);
  const segmentResponse = await segment;
  expect(loopbackHttpsOrigin(new URL(segmentResponse.url()).origin)).toBe(mediaOrigin);

  const player = page.getByRole("dialog");
  const video = player.getByLabel(`Đang phát: ${state.media.title}`, { exact: true });
  await expect
    .poll(() => page.locator("html").getAttribute("data-staging-trusted-playing"))
    .not.toBeNull();
  await expect(player.getByRole("alert")).toHaveCount(0);
  // A normal media seek establishes a bounded position even when the API smoke
  // already left progress. Native playback then advances it; no events are faked.
  await video.evaluate((element: HTMLVideoElement) => {
    element.currentTime = 1;
  });
  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime))
    .toBeGreaterThan(5);
  expect(await video.evaluate((element: HTMLVideoElement) => element.error)).toBeNull();
  const progressPath = `/v1/playback/sessions/${started.sessionId}/progress`;
  const progress = page.waitForResponse(
    (response) =>
      apiResponse(response, progressPath, "PUT") &&
      (response.request().postDataJSON() as { positionMs: number }).positionMs >= 5000,
  );
  await video.evaluate((element: HTMLVideoElement) => element.pause());
  const progressResponse = await progress;
  expect(progressResponse.ok()).toBe(true);
  const savedProgress = ProgressResponseSchema.parse(await progressResponse.json());
  expect(savedProgress.status).toBe("updated");
  expect(savedProgress.positionMs).toBeGreaterThanOrEqual(5000);
  const stopProgress = page.waitForResponse((response) =>
    apiResponse(response, progressPath, "PUT"),
  );
  await player.getByRole("button", { name: "Dừng phát", exact: true }).click();
  expect((await stopProgress).ok()).toBe(true);
  await expect(player).not.toBeVisible();

  const historyResponse = page.waitForResponse((response) =>
    apiResponse(response, "/v1/library/history"),
  );
  const continueResponse = page.waitForResponse((response) =>
    apiResponse(response, "/v1/library/continue"),
  );
  await page.goto("/library");
  const history = ContinueWatchingResponseSchema.parse(await (await historyResponse).json());
  expect(history.items.some((item) => item.mediaId === state.media.id)).toBe(true);
  const continued = ContinueWatchingResponseSchema.parse(await (await continueResponse).json());
  const ownedProgress = continued.items.find((item) => item.mediaId === state.media.id);
  expect(ownedProgress, "Owned progress must be available for UI resume").toBeDefined();
  await expect(
    section(page, "Lịch sử").getByRole("heading", { name: state.media.title }),
  ).toBeVisible();
  await expect(
    section(page, "Đã lưu trên StreamFlow").getByRole("heading", { name: state.media.title }),
  ).toBeVisible();
  const continueRail = page.getByRole("region", { name: "Xem tiếp", exact: true });
  const resumeStart = page.waitForResponse((response) =>
    apiResponse(response, `/v1/playback/${state.media.id}/start`, "POST"),
  );
  const resumePlaying = page.waitForResponse(
    (response) =>
      /\/v1\/playback\/sessions\/[^/]+\/playing$/.test(new URL(response.url()).pathname) &&
      response.request().method() === "POST",
  );
  await continueRail
    .getByRole("button", { name: `Phát ${state.media.title}`, exact: true })
    .first()
    .click();
  const resumed = StartPlaybackResponseSchema.parse(await (await resumeStart).json());
  expect(resumed.positionMs).toBeGreaterThanOrEqual(savedProgress.positionMs - 1000);
  expect((await resumePlaying).ok()).toBe(true);
  await expect
    .poll(() => page.locator("html").getAttribute("data-staging-trusted-playing"))
    .not.toBeNull();
  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime))
    .toBeGreaterThanOrEqual((ownedProgress?.positionMs ?? 0) / 1000);
  const resumedPosition = await video.evaluate((element: HTMLVideoElement) => element.currentTime);
  await player.getByRole("button", { name: "Dừng phát", exact: true }).click();
  await signOut(page);
  await expect(page.getByRole("button", { name: "Đăng nhập", exact: true })).toBeVisible();
  await expect(section(page, "Lịch sử")).toHaveCount(0);

  const secondHistory = page.waitForResponse((response) =>
    apiResponse(response, "/v1/library/history"),
  );
  await signIn(page, state.second);
  const isolated = ContinueWatchingResponseSchema.parse(await (await secondHistory).json());
  expect(isolated.items.some((item) => item.mediaId === state.media.id)).toBe(false);
  await expect(
    section(page, "Lịch sử").getByRole("heading", { name: "Lịch sử đang trống", exact: true }),
  ).toBeVisible();
  await expect(section(page, "Lịch sử").getByText(state.media.title, { exact: true })).toHaveCount(
    0,
  );
  await expect(
    section(page, "Đã lưu trên StreamFlow").getByText(state.media.title, { exact: true }),
  ).toHaveCount(0);
  await signOut(page);
  await testInfo.attach("sanitized-browser-evidence", {
    body: Buffer.from(
      JSON.stringify(
        {
          origin: state.webBase,
          mediaId: state.media.id,
          nativePlaying: true,
          playingApi: true,
          realHlsSegment: true,
          savedPositionMs: savedProgress.positionMs,
          resumedPositionMs: Math.floor(resumedPosition * 1000),
          favoriteVisibleInLibrary: true,
          secondAccountHistoryIsolated: true,
        },
        null,
        2,
      ),
    ),
    contentType: "application/json",
  });
});

test("deployed guest navigation fits a mobile viewport", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const response = await page.goto("/");
  expect(response?.status()).toBe(200);
  await expect(
    page
      .getByRole("region", { name: "Lựa chọn cho tối nay", exact: true })
      .getByRole("heading", { level: 1 }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("navigation", { name: "Điều hướng di động" })
      .getByRole("link", { name: "Tìm kiếm", exact: true }),
  ).toBeVisible();
  await expectAccountState(page, false);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    "Mobile layout must not overflow horizontally",
  ).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("guest-mobile.png"), fullPage: true });
  await page
    .getByRole("navigation", { name: "Điều hướng di động" })
    .getByRole("link", { name: "Tìm kiếm", exact: true })
    .click();
  await expect(
    page.getByRole("searchbox", { name: "Tìm trong StreamFlow", exact: true }),
  ).toBeVisible();
  await page.goto("/library");
  await expect(page.getByRole("button", { name: "Đăng nhập", exact: true })).toBeVisible();
});

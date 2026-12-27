import { execFileSync } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { type Page, expect, test } from "@playwright/test";
import {
  AuthResponseSchema,
  CreatorAnalyticsResponseSchema,
  SubmissionDetailSchema,
} from "@streamflow/contracts";
import { formatWatchTime } from "../src/components/creator-analytics";
import { expectAccountState, openSignIn, signOutFromHeader } from "./ui-helpers";

const video = "StreamFlow Demo Video";
const audio = "StreamFlow Demo Audio";
const api = "http://127.0.0.1:13000";
const web = "http://127.0.0.1:13001";

async function registerThroughWeb(page: Page) {
  const email = `${randomUUID()}@streamflow.test`;
  await openSignIn(page);
  const auth = page.getByRole("dialog");
  await auth.getByRole("button", { name: "Đăng ký", exact: true }).click();
  await auth.getByLabel("Email").fill(email);
  await auth.getByLabel("Mật khẩu", { exact: true }).fill(`Smoke-${randomUUID()}-1`);
  await auth.getByRole("button", { name: "Tạo tài khoản", exact: true }).click();
  await expectAccountState(page, true);
  return email;
}

async function signInAsDemoAdmin(page: Page) {
  await signInThroughWeb(
    page,
    "demo-admin@streamflow.test",
    process.env.STREAMFLOW_DEMO_ADMIN_PASSWORD ?? "",
  );
}

async function signInThroughWeb(page: Page, email: string, password: string) {
  await page.goto("/");
  await openSignIn(page);
  const auth = page.getByRole("dialog");
  await auth.getByLabel("Email").fill(email);
  await auth.getByLabel("Mật khẩu", { exact: true }).fill(password);
  await auth.locator("form").getByRole("button", { name: "Đăng nhập", exact: true }).click();
  await expectAccountState(page, true);
}

async function expectCreatorStats(page: Page, mediaIds: string[]) {
  const response = page.waitForResponse(
    (result) => result.url() === `${api}/v1/me/creator-analytics` && result.ok(),
  );
  await page.goto("/my-uploads");
  const received = await response;
  expect(received.headers()["cache-control"]).toContain("private, no-store");
  const report = CreatorAnalyticsResponseSchema.parse(await received.json());
  expect(report.items.map((item) => item.mediaId).sort()).toEqual([...mediaIds].sort());
  const contentStats = page.getByRole("region", { name: "Content stats" });
  if (mediaIds.length === 0) {
    await expect(contentStats.getByText("No creator content yet", { exact: true })).toBeVisible();
    await expect(contentStats.getByRole("table")).toHaveCount(0);
    return report;
  }
  await expect(contentStats.getByRole("columnheader")).toHaveText([
    "Title",
    "Starts 7 UTC days",
    "Starts 30 UTC days",
    "Watch time 7d",
    "Watch time 30d",
  ]);
  await expect(contentStats.locator("time")).toHaveCount(2);
  await expect(
    contentStats.getByText("Signed-in playback session starts").locator("time"),
  ).toHaveAttribute("datetime", report.collectionStartedAt);
  await expect(
    contentStats
      .getByText("Watch time counts time the player was actually playing")
      .locator("time"),
  ).toHaveAttribute("datetime", report.watchTimeCollectionStartedAt);
  await expect(contentStats.getByRole("row")).toHaveCount(report.items.length + 1);
  for (const item of report.items) {
    const row = contentStats.getByRole("row").filter({
      has: page.getByRole("rowheader", { name: item.title, exact: true }),
    });
    await expect(row.getByRole("cell")).toHaveText([
      String(item.playbackStarts7d),
      String(item.playbackStarts30d),
      formatWatchTime(item.watchTimeMs7d),
      formatWatchTime(item.watchTimeMs30d),
    ]);
  }
  for (const [window, complete] of [
    ["7-day", report.completeSevenDayWindow],
    ["30-day", report.completeThirtyDayWindow],
    ["7-day watch-time", report.completeSevenDayWatchTimeWindow],
    ["30-day watch-time", report.completeThirtyDayWatchTimeWindow],
  ] as const) {
    const partialWindow = contentStats.getByText(`The ${window} window is still building`);
    if (complete) {
      await expect(partialWindow).toHaveCount(0);
    } else {
      await expect(partialWindow).toBeVisible();
    }
  }
  return report;
}

async function openSample(page: Page, title: string) {
  await page.goto(`/search?q=${encodeURIComponent(title)}`);
  await page.getByRole("button", { name: `Chi tiết ${title}`, exact: true }).click();
  await expect(page.getByRole("heading", { name: title, exact: true, level: 1 })).toBeVisible();
}

async function playSample(page: Page, title: string, action: string, from = 0) {
  await page.getByRole("button", { name: action, exact: true }).click();
  const player = page.getByRole("dialog");
  await expect(player.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await expect
    .poll(() =>
      player.locator("video").evaluate((element) => (element as HTMLVideoElement).currentTime),
    )
    .toBeGreaterThan(from);
}

async function playPrivatePreview(page: Page, type: "Audio" | "Video") {
  await page.getByRole("button", { name: "Open preview" }).click();
  const preview = page.getByLabel(`${type} preview`, { exact: true });
  await preview.evaluate((element: HTMLMediaElement) => {
    element.muted = true;
    void element.play().catch(() => undefined);
  });
  await expect
    .poll(() => preview.evaluate((element: HTMLMediaElement) => element.currentTime))
    .toBeGreaterThan(0.1);
}

function expireJwt(header: string) {
  const [algorithm, claims] = header.replace(/^Bearer /, "").split(".");
  const payload = JSON.parse(Buffer.from(claims, "base64url").toString());
  const encoded = Buffer.from(JSON.stringify({ ...payload, exp: 1 })).toString("base64url");
  const unsigned = `${algorithm}.${encoded}`;
  const secret = process.env.STREAMFLOW_DEMO_JWT_SECRET;
  if (!secret) throw new Error("Demo test JWT secret is missing");
  return `Bearer ${unsigned}.${createHmac("sha256", secret).update(unsigned).digest("base64url")}`;
}

test("a guest can discover and play the generated HLS video and audio", async ({ page }) => {
  await page.goto("/");
  await expect(
    page
      .getByRole("region", { name: "Lựa chọn cho tối nay", exact: true })
      .getByRole("heading", { level: 1 }),
  ).toBeVisible();
  await openSample(page, video);
  await playSample(page, video, "Xem ngay", 0.1);
  await page.getByRole("button", { name: "Dừng phát" }).click();
  await openSample(page, audio);
  await playSample(page, audio, "Nghe ngay", 0.1);
});

test("a stalled session start still allows signed-in HLS playback", async ({ page }) => {
  await openSample(page, video);
  await registerThroughWeb(page);
  let release!: () => void;
  const stalled = new Promise<void>((resolve) => {
    release = resolve;
  });
  let starts = 0;
  await page.route("**/v1/playback/*/start", async (route) => {
    starts++;
    await stalled;
    await route.abort();
  });
  try {
    await page.getByRole("button", { name: "Xem ngay", exact: true }).click();
    const player = page.getByRole("dialog");
    await expect
      .poll(
        () => player.locator("video").evaluate((element: HTMLVideoElement) => element.currentTime),
        {
          timeout: 10_000,
        },
      )
      .toBeGreaterThan(0.1);
    expect(starts).toBe(1);
  } finally {
    release();
  }
});

test("an expired access token refreshes during a favorite and the user can resume playback", async ({
  page,
}) => {
  await openSample(page, video);
  await registerThroughWeb(page);

  let favoriteRequests = 0;
  await page.route("**/favorite", async (route) => {
    if (route.request().method() !== "POST" || ++favoriteRequests !== 1) return route.continue();
    const headers = route.request().headers();
    await route.continue({
      headers: { ...headers, authorization: expireJwt(headers.authorization) },
    });
  });
  const refresh = page.waitForResponse(
    (response) => response.url().endsWith("/v1/auth/refresh") && response.status() === 200,
  );
  await page.getByRole("button", { name: "Thêm vào thư viện", exact: true }).click();
  await refresh;
  await expect(page.getByRole("button", { name: "Đã lưu", exact: true })).toBeVisible();
  expect(favoriteRequests).toBe(2);

  await playSample(page, video, "Xem ngay", 1);
  let progressRequests = 0;
  await page.route("**/progress", (route) => {
    if (route.request().method() !== "PUT" || ++progressRequests !== 1) return route.continue();
    const headers = route.request().headers();
    return route.continue({
      headers: { ...headers, authorization: expireJwt(headers.authorization) },
    });
  });
  const progressRefresh = page.waitForResponse(
    (response) => response.url().endsWith("/v1/auth/refresh") && response.status() === 200,
  );
  const persisted = page.waitForResponse(
    (response) => response.url().endsWith("/progress") && response.ok(),
  );
  await page.getByRole("button", { name: "Dừng phát" }).click();
  await Promise.all([persisted, progressRefresh]);
  expect(progressRequests).toBeGreaterThanOrEqual(2);
  await page.reload();
  const resumed = page.waitForResponse(
    (response) => response.url().endsWith("/start") && response.ok(),
  );
  await playSample(page, video, "Xem ngay", 1);
  expect((await (await resumed).json()).positionMs).toBeGreaterThan(1000);
  await page.getByRole("button", { name: "Dừng phát" }).click();
  await signOutFromHeader(page);
  await expectAccountState(page, false);
});

test("playlist changes recover from a stale reorder and persist through refresh", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.goto("/playlists");
  await registerThroughWeb(page);
  const name = `Demo playlist ${randomUUID()}`;
  await page.getByRole("button", { name: "Tạo playlist" }).click();
  await page.getByLabel("Tên playlist", { exact: true }).fill(name);
  await page.getByRole("dialog").getByRole("button", { name: "Tạo", exact: true }).click();
  await expect(page.getByRole("link", { name, exact: true })).toBeVisible();

  for (const title of [video, audio]) {
    await openSample(page, title);
    await page.getByRole("button", { name: "Playlist", exact: true }).click();
    await page.getByRole("button", { name, exact: true }).click();
    await expect(page.getByText("Đã thêm vào playlist.")).toBeVisible();
  }

  await page.goto("/playlists");
  await page.getByRole("link", { name, exact: true }).click();
  const moveAudio = page.getByRole("button", { name: `Di chuyển ${audio} lên` });
  await page.route(
    "**/items/reorder",
    (route) =>
      route.continue({ postData: { ...route.request().postDataJSON(), expectedVersion: 1 } }),
    { times: 1 },
  );
  const conflict = page.waitForResponse(
    (response) => response.url().endsWith("/items/reorder") && response.status() === 409,
  );
  await moveAudio.click();
  await conflict;
  await expect(page.getByRole("main").getByRole("alert")).toContainText(
    "đã thay đổi trong phiên khác",
  );
  await moveAudio.click();
  await expect(page.getByRole("button", { name: `Di chuyển ${video} lên` })).toBeEnabled();
  await page.reload();
  await expect(page.getByRole("button", { name: `Di chuyển ${audio} xuống` })).toBeEnabled();

  await page
    .getByRole("listitem")
    .filter({ hasText: video })
    .getByRole("button", { name: `Xóa ${video} khỏi playlist`, exact: true })
    .click();
  await expect(page.getByRole("button", { name: `Di chuyển ${video} lên` })).toHaveCount(0);
  await page.getByRole("link", { name: "Quản lý playlist", exact: true }).click();
  let renameRequests = 0;
  await page.route("**/v1/playlists/*", (route) => {
    if (route.request().method() !== "PATCH" || ++renameRequests !== 1) return route.continue();
    const headers = route.request().headers();
    return route.continue({
      headers: { ...headers, authorization: expireJwt(headers.authorization) },
    });
  });
  page.once("dialog", (dialog) => dialog.accept("Renamed demo playlist"));
  await page.getByRole("button", { name: /^Đổi tên / }).click();
  await expect(page.getByRole("link", { name: "Renamed demo playlist" })).toBeVisible();
  expect(renameRequests).toBe(2);
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: /^Xóa / }).click();
  await expect(page.getByText("Chưa có playlist nào", { exact: true })).toBeVisible();
});

test("a creator previews a private upload, resubmits after rejection, and a stale reviewer refreshes before publishing", async ({
  browser,
  page,
  request,
}) => {
  test.setTimeout(120_000);
  await page.goto("/");
  const ownerEmail = await registerThroughWeb(page);
  await page.goto("/my-uploads");
  const title = `Reviewed upload ${randomUUID()}`;
  const buffer = execFileSync("ffmpeg", [
    "-hide_banner",
    "-loglevel",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=320x180:rate=24",
    "-t",
    "5",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+frag_keyframe+empty_moov",
    "-f",
    "mp4",
    "pipe:1",
  ]);
  await page.getByLabel("Title", { exact: true }).fill(title);
  await page.getByLabel("Media type", { exact: true }).selectOption("VIDEO");
  await page
    .getByLabel(/Media file/)
    .setInputFiles({ name: "preview.mp4", mimeType: "video/mp4", buffer });
  const initialized = page.waitForResponse(
    (response) => response.url().endsWith("/v1/uploads/init") && response.ok(),
  );
  await page.getByRole("button", { name: "Upload media", exact: true }).click();
  const upload = await (await initialized).json();
  await expect(page).toHaveURL(`/my-uploads/${upload.mediaId}`);
  await expect(page.getByText("Pending review", { exact: true })).toBeVisible({ timeout: 35_000 });

  const directObject = new URL(upload.presignedUrl);
  directObject.search = "";
  expect((await request.get(directObject.href)).status()).toBe(403);
  const manifestPath = `${api}/v1/playback/${upload.mediaId}/manifest`;
  expect((await request.get(manifestPath)).status()).toBe(404);
  const otherCredentials = {
    email: `${randomUUID()}@streamflow.test`,
    password: `Smoke-${randomUUID()}-1`,
  };
  const other = await request.post(`${api}/v1/auth/register`, { data: otherCredentials });
  expect(other.status()).toBe(201);
  const otherAuth = {
    Authorization: `Bearer ${AuthResponseSchema.parse(await other.json()).accessToken}`,
  };
  expect(
    (await request.get(`${api}/v1/me/media/${upload.mediaId}`, { headers: otherAuth })).status(),
  ).toBe(404);
  expect((await request.get(`${api}/v1/admin/reviews`, { headers: otherAuth })).status()).toBe(403);
  await playPrivatePreview(page, "Video");

  const admin = await browser.newContext({ baseURL: web });
  try {
    const reviewer = await admin.newPage();
    await signInAsDemoAdmin(reviewer);
    await reviewer.goto("/admin/reviews");
    const reviewUrl = `${api}/v1/admin/reviews/${upload.mediaId}`;
    const originalReviewResponse = reviewer.waitForResponse(
      (response) => response.url() === reviewUrl && response.ok(),
    );
    await reviewer.getByRole("link", { name: new RegExp(title) }).click();
    const originalReview = SubmissionDetailSchema.parse(
      await (await originalReviewResponse).json(),
    );
    await expect(reviewer.getByText(ownerEmail, { exact: true })).toBeVisible();
    await playPrivatePreview(reviewer, "Video");
    // A second tab rejects the submission while the first retains its original version.
    const rejectingReviewer = await admin.newPage();
    try {
      await rejectingReviewer.goto(`/admin/reviews/${upload.mediaId}`);
      await rejectingReviewer.getByLabel("Rejection reason").fill("Please update the title");
      await rejectingReviewer.getByRole("button", { name: "Reject upload" }).click();
      await expect(rejectingReviewer.getByText("Rejected", { exact: true })).toBeVisible();
    } finally {
      await rejectingReviewer.close();
    }

    await page.reload();
    await expect(page.getByText("Please update the title", { exact: true })).toBeVisible();
    await page.goto("/my-uploads");
    const creatorNotifications = page.getByRole("region", { name: "Notifications" });
    const rejectionNotice = creatorNotifications.getByRole("listitem").filter({ hasText: title });
    await expect(
      rejectionNotice.getByText("Upload needs changes:", { exact: false }),
    ).toBeVisible();
    await expect(
      rejectionNotice.getByText("Please update the title", { exact: true }),
    ).toBeVisible();
    await rejectionNotice.getByRole("button", { name: "Mark as read" }).click();
    await expect(rejectionNotice.getByText("Read", { exact: true })).toBeVisible();
    await page.goto(`/my-uploads/${upload.mediaId}`);
    await page.getByRole("button", { name: "Edit details" }).click();
    const revised = `${title} revised`;
    await page.getByLabel("Title", { exact: true }).fill(revised);
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect(page.getByRole("heading", { name: revised, exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Resubmit for review" }).click();
    await expect(page.getByText("Pending review", { exact: true })).toBeVisible();
    await expect(reviewer.getByRole("heading", { name: title, exact: true })).toBeVisible();
    const staleDecision = reviewer.waitForResponse(
      (response) => response.url() === `${reviewUrl}/approve` && response.status() === 409,
    );
    const latestReviewResponse = reviewer.waitForResponse(
      (response) => response.url() === reviewUrl && response.ok(),
    );
    await reviewer.getByRole("button", { name: "Approve and publish" }).click();
    expect((await staleDecision).request().postDataJSON()).toEqual({
      expectedVersion: originalReview.version,
    });
    const latestReview = SubmissionDetailSchema.parse(await (await latestReviewResponse).json());
    expect(latestReview.version).toBeGreaterThan(originalReview.version);
    expect(latestReview.title).toBe(revised);
    await expect(reviewer.getByRole("main").getByRole("alert")).toContainText(
      "Refreshing the latest submission.",
    );
    await expect(reviewer.getByRole("heading", { name: revised, exact: true })).toBeVisible();
    await expect(reviewer.getByRole("heading", { name: title, exact: true })).toHaveCount(0);
    const currentDecision = reviewer.waitForResponse(
      (response) => response.url() === `${reviewUrl}/approve` && response.status() === 201,
    );
    await reviewer.getByRole("button", { name: "Approve and publish" }).click();
    expect((await currentDecision).request().postDataJSON()).toEqual({
      expectedVersion: latestReview.version,
    });
    await expect(reviewer.getByText("Published", { exact: true })).toBeVisible({ timeout: 30_000 });
    const manifest = await request.get(manifestPath);
    expect(manifest.ok()).toBe(true);
    const masterUrl = (await manifest.json()).masterPlaylistUrl;
    expect(new URL(masterUrl).pathname).toMatch(/^\/streamflow-demo\/published\//);
    const guest = await browser.newPage({ baseURL: web });
    try {
      await guest.goto(`/media/${upload.mediaId}`);
      await playSample(guest, revised, "Xem ngay", 0.1);
    } finally {
      await guest.close();
    }

    await expectCreatorStats(page, [upload.mediaId]);
    const videoNotifications = page.getByRole("region", { name: "Notifications" });
    await expect(
      videoNotifications.getByText(`Upload approved: ${revised}`, { exact: true }),
    ).toBeVisible();
    await expect(
      videoNotifications.getByText(`Upload published: ${revised}`, { exact: true }),
    ).toBeVisible();
    expect((await request.get(`${api}/v1/me/creator-analytics`)).status()).toBe(401);
    const otherStats = await request.get(`${api}/v1/me/creator-analytics`, { headers: otherAuth });
    expect(otherStats.ok()).toBe(true);
    expect(CreatorAnalyticsResponseSchema.parse(await otherStats.json()).items).toEqual([]);
    const outsider = await browser.newContext({ baseURL: web });
    try {
      const outsiderPage = await outsider.newPage();
      await signInThroughWeb(outsiderPage, otherCredentials.email, otherCredentials.password);
      await expectCreatorStats(outsiderPage, []);
      await expect(outsiderPage.getByText(revised, { exact: true })).toHaveCount(0);
    } finally {
      await outsider.close();
    }

    await page.goto("/my-uploads");
    const audioTitle = `Reviewed audio ${randomUUID()}`;
    const mp3 = execFileSync("ffmpeg", [
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=600:sample_rate=44100",
      "-t",
      "5",
      "-c:a",
      "libmp3lame",
      "-f",
      "mp3",
      "pipe:1",
    ]);
    await page.getByLabel("Title", { exact: true }).fill(audioTitle);
    await page.getByLabel("Media file", { exact: true }).setInputFiles({
      name: "preview.mp3",
      mimeType: "audio/mpeg",
      buffer: mp3,
    });
    await page.getByRole("button", { name: "Upload media", exact: true }).click();
    await expect(page).toHaveURL(/\/my-uploads\/[\da-f-]+$/);
    await expect(page.getByText("Pending review", { exact: true })).toBeVisible({
      timeout: 35_000,
    });
    await playPrivatePreview(page, "Audio");
    const audioId = new URL(page.url()).pathname.split("/").pop();
    if (!audioId) throw new Error("The uploaded audio must have a media ID");
    await reviewer.goto(`/admin/reviews/${audioId}`);
    await playPrivatePreview(reviewer, "Audio");
    await reviewer.getByRole("button", { name: "Approve and publish" }).click();
    await expect(reviewer.getByText("Published", { exact: true })).toBeVisible({ timeout: 30_000 });
    await expectCreatorStats(page, [upload.mediaId, audioId]);
    const audioNotifications = page.getByRole("region", { name: "Notifications" });
    await expect(
      audioNotifications.getByText(`Upload approved: ${audioTitle}`, { exact: true }),
    ).toBeVisible();
    await expect(
      audioNotifications.getByText(`Upload published: ${audioTitle}`, { exact: true }),
    ).toBeVisible();
    await page.goto(`/media/${audioId}`);
    await playSample(page, audioTitle, "Nghe ngay", 0.1);
    await page.getByRole("button", { name: "Dừng phát" }).click();

    const audioManifestPath = `${api}/v1/playback/${audioId}/manifest`;
    const audioManifest = await request.get(audioManifestPath);
    expect(audioManifest.ok()).toBe(true);
    const audioMasterUrl = (await audioManifest.json()).masterPlaylistUrl;
    expect((await request.get(audioMasterUrl)).status()).toBe(200);
    await page.goto(`/my-uploads/${audioId}`);
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Delete upload", exact: true }).click();
    await expect(page).toHaveURL("/my-uploads");
    expect((await request.get(audioManifestPath)).status()).toBe(404);
    await expect
      .poll(async () => [403, 404].includes((await request.get(audioMasterUrl)).status()), {
        timeout: 20_000,
      })
      .toBe(true);
    await expectCreatorStats(page, [upload.mediaId]);
    await expect(
      page.getByRole("region", { name: "Content stats" }).getByRole("rowheader", {
        name: audioTitle,
        exact: true,
      }),
    ).toHaveCount(0);
    await signOutFromHeader(page);
    await expect(page.getByRole("region", { name: "Content stats" })).toHaveCount(0);
    await signInThroughWeb(page, otherCredentials.email, otherCredentials.password);
    await expectCreatorStats(page, []);
    await expect(
      page.getByRole("region", { name: "Content stats" }).getByText(revised, { exact: true }),
    ).toHaveCount(0);
  } finally {
    await admin.close();
  }
});

test("Studio recovers from interrupted verification and reports an invalid media file", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  await signInAsDemoAdmin(page);
  await page.goto("/admin");
  await page.getByRole("link", { name: "My uploads", exact: true }).last().click();
  const title = `Invalid demo clip ${randomUUID()}`;
  await page.getByLabel("Title", { exact: true }).fill(title);
  await page.getByLabel("Media type", { exact: true }).selectOption("VIDEO");
  await page.getByLabel(/Media file/).setInputFiles({
    name: "invalid.mp4",
    mimeType: "video/mp4",
    buffer: Buffer.from("invalid video content"),
  });
  let initCount = 0;
  await page.route("**/v1/uploads/init", (route) => {
    if (route.request().method() === "POST") initCount++;
    return route.continue();
  });
  await page.route("**/v1/uploads/*/complete", (route) =>
    route.request().method() === "POST" ? route.abort("failed") : route.continue(),
  );
  await page.getByRole("button", { name: "Upload media", exact: true }).click();
  const retryVerification = page.getByRole("button", { name: "Retry verification", exact: true });
  await expect(retryVerification).toBeEnabled();
  await page.unroute("**/v1/uploads/*/complete");
  await retryVerification.click();
  await expect(page).toHaveURL(/\/my-uploads\/[\da-f-]+$/);
  await expect(page.getByText("Processing failed", { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  expect(initCount).toBe(1);
  const mediaId = new URL(page.url()).pathname.split("/").pop();
  await expect(page.getByRole("button", { name: "Retry processing", exact: true })).toBeEnabled();
  const requeued = page.waitForResponse(
    (response) => response.url().endsWith("/retry-processing") && response.status() === 201,
  );
  await page.getByRole("button", { name: "Retry processing", exact: true }).click();
  const creatorRetry = SubmissionDetailSchema.parse(await (await requeued).json());
  await expect(page.getByText("Processing failed", { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  expect((await request.get(`${api}/v1/playback/${mediaId}/manifest`)).status()).toBe(404);

  await page.goto("/admin");
  const row = page.getByRole("button", { name: `Delete ${title}`, exact: true }).locator("..");
  await expect(row.getByLabel("Transcode Failed", { exact: true })).toBeVisible();
  const retryTranscode = row.getByRole("button", { name: "Retry transcode", exact: true });
  await expect(retryTranscode).toBeEnabled();
  const studioRequeued = page.waitForResponse(
    (response) =>
      response.url().endsWith(`/v1/me/media/${mediaId}/retry-processing`) &&
      response.status() === 201,
  );
  await retryTranscode.click();
  const studioRetry = SubmissionDetailSchema.parse(await (await studioRequeued).json());
  expect(studioRetry.processingStatus).toBe("QUEUED");
  expect(studioRetry.processingRunId).toBeTruthy();
  expect(studioRetry.processingRunId).toBe(creatorRetry.processingRunId);
  // Retry requeues the same verified private-source run. The intentionally
  // corrupt source fails again without publishing the invalid title.
  await expect(row.getByLabel("Transcode Failed", { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  expect((await request.get(`${api}/v1/playback/${mediaId}/manifest`)).status()).toBe(404);
});

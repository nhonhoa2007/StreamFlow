import { randomUUID } from "node:crypto";
import { type APIRequestContext, type Page, expect, test } from "@playwright/test";
import {
  AdminMediaListResponseSchema,
  AdminTranscodeJobsResponseSchema,
  AuthResponseSchema,
  LibraryHistoryResponseSchema,
  PaginatedMediaResponseSchema,
  PlaybackManifestResponseSchema,
  ProgressResponseSchema,
  StartPlaybackResponseSchema,
  UserSummarySchema,
} from "@streamflow/contracts";
import { expectAccountState, openSignIn, signOutFromHeader } from "./ui-helpers";

const api = "http://127.0.0.1:13000";
const videoTitle = "StreamFlow Demo Video";
const audioTitle = "StreamFlow Demo Audio";

// These cases use the isolated demo's real HTTP APIs and generated published media.
// The account-switch cases delay real history responses solely to control timing.
async function sampleMedia(request: APIRequestContext) {
  const response = await request.get(`${api}/v1/search?q=StreamFlow%20Demo&sort=title_asc`);
  expect(response.ok()).toBe(true);
  const result = PaginatedMediaResponseSchema.parse(await response.json());
  const video = result.items.find((item) => item.title === videoTitle && item.type === "VIDEO");
  const audio = result.items.find((item) => item.title === audioTitle && item.type === "AUDIO");
  if (!video || !audio) throw new Error("The isolated demo must publish its generated media");
  return { video, audio };
}

async function account(request: APIRequestContext) {
  const credentials = {
    email: `website-${randomUUID()}@streamflow.test`,
    password: `Website-${randomUUID()}-1`,
  };
  const response = await request.post(`${api}/v1/auth/register`, { data: credentials });
  expect(response.ok()).toBe(true);
  return { ...AuthResponseSchema.parse(await response.json()), ...credentials };
}

type Account = Awaited<ReturnType<typeof account>>;

async function restoreAccount(page: Page, owner: Account, path: string) {
  const response = await page.request.post(`${api}/v1/auth/login`, {
    data: { email: owner.email, password: owner.password },
  });
  expect(response.ok()).toBe(true);
  await page.goto(path);
  await expectAccountState(page, true);
}

async function signInInPlace(page: Page, owner: Account) {
  await openSignIn(page);
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Email").fill(owner.email);
  await dialog.getByLabel("Mật khẩu", { exact: true }).fill(owner.password);
  await dialog.locator("form").getByRole("button", { name: "Đăng nhập", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expectAccountState(page, true);
}

async function saveProgress(
  request: APIRequestContext,
  owner: Account,
  mediaId: string,
  positionMs: number,
  sequence = 1,
) {
  const headers = { Authorization: `Bearer ${owner.accessToken}` };
  const start = await request.post(`${api}/v1/playback/${mediaId}/start`, { headers });
  expect(start.ok()).toBe(true);
  const session = StartPlaybackResponseSchema.parse(await start.json());
  const progress = await request.put(`${api}/v1/playback/sessions/${session.sessionId}/progress`, {
    headers,
    data: { sequence, positionMs },
  });
  expect(progress.ok()).toBe(true);
  expect(ProgressResponseSchema.parse(await progress.json())).toMatchObject({
    status: "updated",
    positionMs,
  });
}

function historySection(page: Page) {
  return page.locator("section").filter({
    has: page.getByRole("heading", { name: "Lịch sử", exact: true }),
  });
}

function requestOwner(authorization: string | undefined) {
  const claims = authorization?.replace(/^Bearer /, "").split(".")[1];
  return claims
    ? (JSON.parse(Buffer.from(claims, "base64url").toString()) as { sub: string }).sub
    : "";
}

async function settleFrames(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

test("the guest homepage presents featured, film, audio, and recent published content", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page
      .getByRole("region", { name: "Lựa chọn cho tối nay", exact: true })
      .getByRole("heading", { level: 1 }),
  ).toBeVisible();
  const featured = page.getByRole("region", { name: "Lựa chọn cho tối nay", exact: true });
  await expect(featured.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(featured.getByRole("heading").getByRole("link")).toHaveAttribute(
    "href",
    /\/media\/[\da-f-]{36}$/,
  );
  for (const name of ["Phim", "Audio", "Mới thêm"]) {
    const rail = page.getByRole("region", { name, exact: true });
    await expect(rail.getByRole("heading", { name, exact: true })).toBeVisible();
    await expect(rail.getByRole("article").first()).toBeVisible();
    await expect(rail.getByRole("button", { name: /^Chi tiết / }).first()).toBeEnabled();
  }
});

test("search restores URL-backed filters and applies type, classification, duration, and dates", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const { video, audio } = await sampleMedia(request);
  const label = video.classificationLabels[0];
  if (!label) throw new Error("The generated video must have its automatic classification labels");
  await page.goto("/search?q=StreamFlow%20Demo&sort=title_asc");
  await expect(page.locator("article h3")).toHaveText([audio.title, video.title]);
  await page.getByRole("main").getByLabel("Lọc phân loại", { exact: true }).selectOption(label);
  await expect(page).toHaveURL((url) => url.searchParams.get("classification") === label);
  await expect(page.locator("article h3")).toHaveText([video.title]);

  const filters = new URLSearchParams({
    q: video.title,
    type: "VIDEO",
    classification: label,
    sort: "title_asc",
    minDurationMs: "60000",
    maxDurationMs: "120000",
    publishedAfter: "1970-01-01",
    publishedBefore: "2100-01-01",
  });
  await page.goto(`/search?${filters}`);
  await page.reload();
  await expect(page.getByRole("searchbox", { name: "Tìm trong StreamFlow" })).toHaveValue(
    video.title,
  );
  await expect(page.getByRole("main").getByLabel("Lọc phân loại", { exact: true })).toHaveValue(
    label,
  );
  await expect(page.getByRole("main").getByLabel("Sắp xếp kết quả", { exact: true })).toHaveValue(
    "title_asc",
  );
  await expect(
    page.getByRole("main").getByLabel("Thời lượng tối thiểu", { exact: true }),
  ).toHaveValue("1");
  await expect(page.getByRole("main").getByLabel("Thời lượng tối đa", { exact: true })).toHaveValue(
    "2",
  );
  await expect(page.getByRole("main").getByLabel("Đăng từ ngày", { exact: true })).toHaveValue(
    "1970-01-01",
  );
  await expect(page.getByRole("main").getByLabel("Đăng trước ngày", { exact: true })).toHaveValue(
    "2100-01-01",
  );
  await expect(
    page
      .getByRole("navigation", { name: "Loại nội dung", exact: true })
      .locator('a.pill[aria-current="page"]'),
  ).toHaveText("Phim");
  await expect(
    page.getByRole("heading", { name: `Không tìm thấy nội dung cho “${video.title}”` }),
  ).toBeVisible();

  // The generated clip is shorter than a minute. Removing the lower bound makes
  // it eligible while all the other URL-backed filters remain applied.
  await page.getByRole("main").getByLabel("Thời lượng tối thiểu", { exact: true }).fill("");
  await expect(page).toHaveURL((url) => !url.searchParams.has("minDurationMs"));
  await expect(page.locator("article h3")).toHaveText([video.title]);
  expect(new URL(page.url()).searchParams.get("classification")).toBe(label);
  await page.getByRole("main").getByLabel("Đăng từ ngày", { exact: true }).fill("2100-01-01");
  await expect(page).toHaveURL((url) => url.searchParams.get("publishedAfter") === "2100-01-01");
  await expect(page.locator("article")).toHaveCount(0);
  await page.getByRole("main").getByLabel("Đăng từ ngày", { exact: true }).fill("1970-01-01");
  await expect(page.locator("article h3")).toHaveText([video.title]);
  await page.getByRole("main").getByLabel("Đăng trước ngày", { exact: true }).fill("1970-01-01");
  await expect(page).toHaveURL((url) => url.searchParams.get("publishedBefore") === "1970-01-01");
  await expect(page.locator("article")).toHaveCount(0);
  await page.getByRole("main").getByLabel("Đăng trước ngày", { exact: true }).fill("2100-01-01");
  await expect(page.locator("article h3")).toHaveText([video.title]);
  await page
    .getByRole("navigation", { name: "Loại nội dung" })
    .getByRole("link", { name: "Audio", exact: true })
    .click();
  await expect(page).toHaveURL((url) => url.searchParams.get("type") === "AUDIO");
  await expect(page.locator("article")).toHaveCount(0);
});

test("guest library, playlists, profile, Studio, and uploads offer sign-in guidance", async ({
  page,
}) => {
  const privateReads: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (/^\/v1\/(?:library\/|playlists(?:\/|$)|admin\/|me\/)/.test(path)) privateReads.push(path);
  });
  for (const [path, guidance] of [
    ["/library", "Giữ những câu chuyện bạn yêu thích."],
    ["/playlists", "Đăng nhập để tạo và quản lý playlist."],
    ["/profile", "Đăng nhập để quản lý tài khoản."],
    ["/admin", "Sign in to open Studio"],
    ["/my-uploads", "Sign in to manage uploads"],
  ]) {
    await page.goto(path);
    await expect(page.getByText(guidance, { exact: path !== "/playlists" })).toBeVisible();
    await expect(page.locator("article")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Upload media", exact: true })).toHaveCount(0);
    await expect(page.getByRole("tablist")).toHaveCount(0);
  }
  expect(privateReads).toEqual([]);
});

test("profile displays the signed-in email, role, membership date, and signs out", async ({
  page,
  request,
}) => {
  const owner = await account(request);
  await restoreAccount(page, owner, "/profile");
  const response = await page.request.get(`${api}/v1/auth/me`, {
    headers: { Authorization: `Bearer ${owner.accessToken}` },
  });
  expect(response.ok()).toBe(true);
  const profile = UserSummarySchema.parse(await response.json());
  const membership = await page.evaluate(
    (value) => new Date(value).toLocaleDateString(),
    profile.createdAt,
  );
  const details = page.locator("dl");
  await expect(details.locator("dt")).toHaveText(["Email", "Vai trò", "Ngày tham gia"]);
  await expect(details.locator("dd")).toHaveText([owner.email, "USER", membership]);
  const logout = page.waitForResponse((response) => response.url().endsWith("/v1/auth/logout"));
  await page.getByRole("main").getByRole("button", { name: "Đăng xuất", exact: true }).click();
  expect((await logout).ok()).toBe(true);
  await expect(page.getByText("Đăng nhập để quản lý tài khoản.", { exact: true })).toBeVisible();
  await expect(page.locator("dl")).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("Đăng nhập để quản lý tài khoản.", { exact: true })).toBeVisible();
});

test("Studio reads published inventory and real transcode states and opens its creator and review links", async ({
  page,
}) => {
  const login = await page.request.post(`${api}/v1/auth/login`, {
    data: {
      email: "demo-admin@streamflow.test",
      password: process.env.STREAMFLOW_DEMO_ADMIN_PASSWORD ?? "",
    },
  });
  expect(login.ok()).toBe(true);
  const admin = AuthResponseSchema.parse(await login.json());
  const inventory = await page.request.get(`${api}/v1/admin/media`, {
    headers: { Authorization: `Bearer ${admin.accessToken}` },
  });
  expect(inventory.ok()).toBe(true);
  const records = AdminMediaListResponseSchema.parse(await inventory.json());
  const { video, audio } = await sampleMedia(page.request);
  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "StreamFlow Studio", exact: true })).toBeVisible();
  for (const sample of [video, audio]) {
    const record = records.find((item) => item.id === sample.id);
    if (!record) throw new Error("Studio inventory must include the published sample ID");
    expect(record.status).toBe("READY");
    const row = page
      .getByText(`${record.type} · READY · ${record.slug}`, { exact: true })
      .locator("../..");
    await expect(row.getByText(sample.title, { exact: true })).toBeVisible();
    const response = await page.request.get(`${api}/v1/admin/media/${record.id}/transcode-jobs`, {
      headers: { Authorization: `Bearer ${admin.accessToken}` },
    });
    expect(response.ok()).toBe(true);
    const [job] = AdminTranscodeJobsResponseSchema.parse(await response.json());
    if (job) {
      const label = job.status[0] + job.status.slice(1).toLowerCase();
      await expect(row.getByLabel(`Transcode ${label}`, { exact: true })).toBeVisible();
    } else {
      await expect(row.getByText("No transcode job", { exact: true })).toBeVisible();
    }
  }
  await page.getByRole("tab", { name: "Ready", exact: true }).click();
  await expect(page.getByRole("tab", { name: "Ready", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.getByText(`VIDEO · READY · ${video.slug}`, { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Review queue", exact: true }).click();
  await expect(page).toHaveURL("/admin/reviews");
  await expect(page.getByRole("heading", { name: "Review queue", exact: true })).toBeVisible();
  await page.goto("/admin");
  await page.getByRole("link", { name: "My uploads", exact: true }).last().click();
  await expect(page).toHaveURL("/my-uploads");
  await expect(page.getByRole("heading", { name: "My uploads", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Upload media", exact: true })).toBeVisible();
});

for (const type of ["VIDEO", "AUDIO"] as const) {
  test(`the ${type} player recovers from an injected manifest network failure and applies labelled controls`, async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const samples = await sampleMedia(request);
    const item = type === "VIDEO" ? samples.video : samples.audio;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let manifestRequests = 0;
    let fetched = false;
    let aborted = 0;
    // Fault injection changes delivery only: the first real API response is held
    // and its browser request is aborted. Retry and every HLS asset use the stack.
    await page.route(`**/v1/playback/${item.id}/manifest`, async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      if (++manifestRequests !== 1) return route.continue();
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      fetched = true;
      await gate;
      await route.abort("failed");
      aborted++;
    });
    await page.goto(`/media/${item.id}`);
    const player = page.getByRole("dialog");
    try {
      await page
        .getByRole("button", { name: type === "VIDEO" ? "Xem ngay" : "Nghe ngay", exact: true })
        .click();
      await expect(player.getByRole("heading", { name: item.title, exact: true })).toBeVisible();
      await expect.poll(() => fetched).toBe(true);
      await expect(player.getByText("Đang chuẩn bị nội dung…", { exact: true })).toBeVisible();
      await expect(player.getByRole("alert")).toHaveCount(0);
      await player.locator("video").evaluate((element: HTMLVideoElement) => {
        element.muted = true;
      });
    } finally {
      release();
    }
    await expect(player.getByRole("alert")).toContainText("Kiểm tra kết nối rồi thử lại.");
    const retry = player.getByRole("alert").getByRole("button", { name: "Thử lại", exact: true });
    await expect(retry).toBeEnabled();
    await expect(player.getByText("Đang chuẩn bị nội dung…", { exact: true })).toHaveCount(0);
    const manifestResponse = page.waitForResponse((response) =>
      response.url().endsWith(`/v1/playback/${item.id}/manifest`),
    );
    await retry.click();
    const response = await manifestResponse;
    expect(response.ok()).toBe(true);
    const manifest = PlaybackManifestResponseSchema.parse(await response.json());
    expect(manifest.masterPlaylistUrl).toMatch(/\.m3u8(?:\?|$)/);
    const media = player.getByLabel(`Đang phát: ${item.title}`, { exact: true });
    await expect
      .poll(() => media.evaluate((element: HTMLVideoElement) => element.currentTime))
      .toBeGreaterThan(0.1);
    await expect(player.getByRole("alert")).toHaveCount(0);
    expect(aborted).toBe(1);
    expect(manifestRequests).toBe(2);
    await media.evaluate((element: HTMLVideoElement) => element.pause());

    const speed = player.getByRole("combobox", { name: "Tốc độ phát", exact: true });
    await speed.selectOption("1.5");
    await expect(speed).toHaveValue("1.5");
    expect(await media.evaluate((element: HTMLVideoElement) => element.playbackRate)).toBe(1.5);
    const quality = player.getByRole("combobox", { name: "Chất lượng phát", exact: true });
    await expect(quality).toBeVisible();
    await expect(quality.locator('option[value="0"]')).toHaveCount(1);
    await quality.selectOption("0");
    await expect(quality).toHaveValue("0");
    await quality.selectOption("-1");
    await expect(quality).toHaveValue("-1");
    await expect(quality.locator('option[value="-1"]')).toHaveText("Tự động");
    const position = await media.evaluate((element: HTMLVideoElement) => element.currentTime);
    await media.evaluate((element: HTMLVideoElement) => element.play());
    await expect
      .poll(() => media.evaluate((element: HTMLVideoElement) => element.currentTime))
      .toBeGreaterThan(position + 0.1);
    expect(await media.evaluate((element: HTMLVideoElement) => element.error)).toBeNull();
    await expect(
      player.getByRole("alert").getByRole("button", { name: "Thử lại", exact: true }),
    ).toHaveCount(0);
    await player.getByRole("button", { name: "Dừng phát", exact: true }).click();
    await expect(player).toHaveCount(0);
  });
}

test("History shows the current account's ready titles ordered by latest progress update", async ({
  page,
  request,
}) => {
  const owner = await account(request);
  const { video, audio } = await sampleMedia(request);
  await saveProgress(request, owner, video.id, 1000);
  await saveProgress(request, owner, audio.id, 2000);
  await saveProgress(request, owner, video.id, 3000, 2);
  const response = await request.get(`${api}/v1/library/history`, {
    headers: { Authorization: `Bearer ${owner.accessToken}` },
  });
  expect(response.ok()).toBe(true);
  const result = LibraryHistoryResponseSchema.parse(await response.json());
  expect(result.items.map((item) => [item.mediaId, item.positionMs])).toEqual([
    [video.id, 3000],
    [audio.id, 2000],
  ]);
  expect(Date.parse(result.items[0].updatedAt)).toBeGreaterThan(
    Date.parse(result.items[1].updatedAt),
  );
  await restoreAccount(page, owner, "/library");
  const history = historySection(page);
  await expect(history.locator("article h3")).toHaveText([video.title, audio.title]);
  await saveProgress(request, owner, audio.id, 4000, 2);
  await page.reload();
  await expect(history.locator("article h3")).toHaveText([audio.title, video.title]);
  await history.getByRole("button", { name: `Chi tiết ${audio.title}`, exact: true }).click();
  await expect(page).toHaveURL(`/media/${audio.id}`);
  await expect(
    page.getByRole("heading", { name: audio.title, level: 1, exact: true }),
  ).toBeVisible();
});

test("History hides the previous account while the next account's real response is pending", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const first = await account(request);
  const second = await account(request);
  const { video, audio } = await sampleMedia(request);
  await saveProgress(request, first, video.id, 1000);
  await saveProgress(request, second, audio.id, 2000);
  await restoreAccount(page, first, "/library");
  const history = historySection(page);
  await expect(history.locator("article h3")).toHaveText([video.title]);
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let fetched = false;
  await page.route("**/v1/library/history", async (route) => {
    if (requestOwner(route.request().headers().authorization) !== second.user.id)
      return route.continue();
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    fetched = true;
    await gate;
    await route.fulfill({ response });
  });
  try {
    await signOutFromHeader(page);
    await signInInPlace(page, second);
    await expect.poll(() => fetched).toBe(true);
    await expect(history.locator("article")).toHaveCount(0);
    await expect(history.getByText(video.title, { exact: true })).toHaveCount(0);
  } finally {
    release();
  }
  await expect(history.locator("article h3")).toHaveText([audio.title]);
});

test("a delayed real History response cannot overwrite the next account's titles", async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const first = await account(request);
  const second = await account(request);
  const { video, audio } = await sampleMedia(request);
  await saveProgress(request, first, video.id, 1000);
  await saveProgress(request, second, audio.id, 2000);
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let fetched = 0;
  let delivered = 0;
  await page.route("**/v1/library/history", async (route) => {
    if (requestOwner(route.request().headers().authorization) !== first.user.id)
      return route.continue();
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    fetched++;
    await gate;
    await route.fulfill({ response });
    delivered++;
  });
  try {
    await restoreAccount(page, first, "/library");
    await expect.poll(() => fetched).toBeGreaterThan(0);
    await signOutFromHeader(page);
    await signInInPlace(page, second);
    await expect(historySection(page).locator("article h3")).toHaveText([audio.title]);
  } finally {
    release();
  }
  await expect.poll(() => delivered).toBe(fetched);
  await settleFrames(page);
  await expect(historySection(page).locator("article h3")).toHaveText([audio.title]);
  await expect(historySection(page).getByText(video.title, { exact: true })).toHaveCount(0);
});

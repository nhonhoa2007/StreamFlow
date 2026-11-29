import { randomUUID } from "node:crypto";
import { type Page, expect, test } from "@playwright/test";
import { AuthResponseSchema, KkphimMovieDetailSchema } from "@streamflow/contracts";

const api = "http://127.0.0.1:13000";
const slug = process.env.STREAMFLOW_KKPHIM_LIVE_SLUG ?? "ke-hoach-cua-quy-du-phan-2";
const playerSelector = "section[aria-label^='Đang xem']";

async function openFirstEpisode(page: Page) {
  const button = page.getByRole("button", { name: "Xem phim", exact: true });
  const player = page.locator(playerSelector);
  await button.click();
  if (
    !(await player.waitFor({ timeout: 2500 }).then(
      () => true,
      () => false,
    ))
  ) {
    // On a fresh dev build the server-rendered button can appear before hydration.
    await button.click();
  }
  await expect(player).toBeVisible();
  return player;
}

async function registerDemoAccount(page: Page) {
  const email = `kkphim-${randomUUID()}@streamflow.test`;
  const password = `Kkphim-${randomUUID()}-1`;
  await page.getByRole("button", { name: "Sign In", exact: true }).click();
  const auth = page.getByRole("dialog");
  await auth.getByRole("button", { name: "Create account", exact: true }).click();
  await auth.getByLabel("Email address").fill(email);
  await auth.getByLabel("Password", { exact: true }).fill(password);
  const responsePromise = page.waitForResponse((response) =>
    response.url().endsWith("/v1/auth/register"),
  );
  await auth.getByRole("button", { name: "Create your account", exact: true }).click();
  const response = await responsePromise;
  expect(response.ok()).toBe(true);
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  return AuthResponseSchema.parse(await response.json());
}

test("saves KKPhim movies, resumes the saved episode, and keeps accounts isolated", async ({
  page,
  request,
}) => {
  test.skip(process.env.STREAMFLOW_KKPHIM_LIVE !== "1", "Requires the external KKPhim provider");
  test.setTimeout(90_000);
  const response = await request.get(`${api}/v1/kkphim/movies/${slug}`);
  expect(response.ok()).toBe(true);
  const movie = KkphimMovieDetailSchema.parse(await response.json());
  const episode = movie.servers.flatMap((server) => server.episodes).find((item) => item.streamUrl);
  if (!episode) throw new Error("Choose a live KKPhim title with a playable episode");

  await page.goto("/");
  const owner = await registerDemoAccount(page);
  await page.goto(`/kkphim/${encodeURIComponent(movie.slug)}`);
  await expect(page.getByRole("heading", { name: movie.title, level: 1 })).toBeVisible();
  const saveButton = page.getByRole("button", { name: "Lưu phim", exact: true });
  await expect(saveButton).toBeEnabled();
  await saveButton.click();
  await expect(page.getByRole("button", { name: "Đã lưu", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  const startUrl = `${api}/v1/library/kkphim/movies/${encodeURIComponent(movie.id)}/playback`;
  const started = await request.post(startUrl, {
    headers: { Authorization: `Bearer ${owner.accessToken}` },
    data: { episodeKey: episode.slug, episodeName: episode.name },
  });
  expect(started.ok()).toBe(true);
  const sessionId = (await started.json()).sessionId as string;
  const progress = await request.put(
    `${api}/v1/library/kkphim/playback-sessions/${encodeURIComponent(sessionId)}/progress`,
    {
      headers: { Authorization: `Bearer ${owner.accessToken}` },
      data: { sequence: 1, positionMs: 12_500 },
    },
  );
  expect(progress.ok()).toBe(true);

  await page.goto("/library");
  await expect(page.getByRole("heading", { name: "Saved KKPhim movies" })).toBeVisible();
  const resumeLink = page.getByRole("link", {
    name: `Resume ${movie.title}, episode ${episode.name}`,
  });
  await expect(resumeLink).toBeVisible();
  await expect(page.getByText(`Tập ${episode.name} · 00:12`)).toBeVisible();
  const resumedPlayback = page.waitForResponse(
    (result) => result.url() === startUrl && result.request().method() === "POST",
  );
  await resumeLink.click();
  const resumeResponse = await resumedPlayback;
  expect(resumeResponse.ok()).toBe(true);
  expect(resumeResponse.request().postDataJSON()).toMatchObject({ episodeKey: episode.slug });
  expect((await resumeResponse.json()).positionMs).toBe(12_500);
  await expect(page.locator(playerSelector)).toBeVisible();

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("button", { name: "Sign In", exact: true })).toBeVisible();
  await registerDemoAccount(page);
  await page.goto("/library");
  await expect(page.getByRole("heading", { name: "Saved KKPhim movies" })).toBeVisible();
  await expect(page.getByText("No KKPhim movies saved", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("link", { name: `Resume ${movie.title}, episode ${episode.name}` }),
  ).toHaveCount(0);
});

test("plays real KKPhim HLS, switches episodes and servers, and opens the fallback", async ({
  page,
  request,
}) => {
  test.skip(process.env.STREAMFLOW_KKPHIM_LIVE !== "1", "Requires the external KKPhim provider");
  test.setTimeout(90_000);
  const response = await request.get(`${api}/v1/kkphim/movies/${slug}`);
  expect(response.ok()).toBe(true);
  const movie = KkphimMovieDetailSchema.parse(await response.json());
  const episode = movie.servers[0]?.episodes[0];
  if (!episode?.streamUrl || !episode.embedUrl || movie.servers.length < 2) {
    throw new Error("Choose a live KKPhim title with HLS, an embed, and two servers");
  }

  await page.goto("/kkphim");
  await expect(page.getByRole("heading", { name: "Phim mới cập nhật" })).toBeVisible();
  await page.getByRole("link", { name: "Trang 2", exact: true }).click();
  await expect(page).toHaveURL(/page=2/);
  await expect(page.getByRole("heading", { name: "Phim mới cập nhật" })).toBeVisible();
  await page.getByRole("searchbox", { name: "Tìm phim trên KKPhim" }).fill(movie.title);
  await page.getByRole("button", { name: "Tìm phim", exact: true }).click();
  await page.locator(`a[href="/kkphim/${slug}"]`).click();
  await expect(page.getByRole("heading", { name: movie.title, level: 1 })).toBeVisible();
  const poster = page.getByRole("img", { name: `Áp phích ${movie.title}` });
  await expect
    .poll(() => poster.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0);

  const player = await openFirstEpisode(page);
  const video = player.locator("video");
  await expect
    .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime), {
      timeout: 15_000,
    })
    .toBeGreaterThan(0.5);
  const beforeEpisode = await video.elementHandle();
  const secondEpisode = page.getByRole("button", { name: /^Xem tập / }).nth(1);
  await secondEpisode.click();
  await expect(secondEpisode).toHaveAttribute("aria-pressed", "true");
  await page.waitForFunction(
    (previous) =>
      !previous?.isConnected || (previous instanceof HTMLVideoElement && previous.paused),
    beforeEpisode,
  );

  const beforeServer = await video.elementHandle();
  await page.getByRole("combobox", { name: "Chọn máy chủ phim" }).selectOption("1");
  await expect(player).toContainText(movie.servers[1].name);
  await page.waitForFunction(
    (previous) =>
      !previous?.isConnected || (previous instanceof HTMLVideoElement && previous.paused),
    beforeServer,
  );

  const directSource = episode.streamUrl;
  const matchesDirectSource = (url: URL) => url.href === directSource;
  await page.route(matchesDirectSource, (route) => route.abort("failed"));
  await page.reload();
  const fallbackPlayer = await openFirstEpisode(page);
  await expect(fallbackPlayer.getByRole("button", { name: "Thử lại", exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await page.unroute(matchesDirectSource);
  await fallbackPlayer.getByRole("button", { name: "Dùng trình phát dự phòng" }).click();
  const embeddedVideo = fallbackPlayer.frameLocator("iframe").locator("video").first();
  await embeddedVideo.evaluate((element: HTMLVideoElement) => {
    element.muted = true;
    void element.play().catch(() => undefined);
  });
  await expect
    .poll(() => embeddedVideo.evaluate((element: HTMLVideoElement) => element.currentTime), {
      timeout: 15_000,
    })
    .toBeGreaterThan(0.5);
});

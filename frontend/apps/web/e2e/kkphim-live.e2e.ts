import { type Page, expect, test } from "@playwright/test";
import { KkphimMovieDetailSchema } from "@streamflow/contracts";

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

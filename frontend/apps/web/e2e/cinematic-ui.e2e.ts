import {
  type APIRequestContext,
  type Locator,
  type Page,
  type Request,
  expect,
  test,
} from "@playwright/test";
import { PaginatedMediaResponseSchema } from "@streamflow/contracts";
import { accountMenu, expectAccountState } from "./ui-helpers";

// The playlist test intercepts session and playlist reads to control response timing.
// These fixtures are not imported into application code.
const api = "http://127.0.0.1:13000";

async function publishedSamples(request: APIRequestContext) {
  const response = await request.get(`${api}/v1/search?q=StreamFlow%20Demo&sort=title_asc`);
  expect(response.ok()).toBe(true);
  const { items } = PaginatedMediaResponseSchema.parse(await response.json());
  const video = items.find((item) => item.title === "StreamFlow Demo Video");
  const audio = items.find((item) => item.title === "StreamFlow Demo Audio");
  if (!video || !audio) throw new Error("The isolated demo must publish video and audio samples");
  return { video, audio };
}

function maximumDuration(page: Page) {
  return page.getByRole("main").getByRole("textbox", { name: "Thời lượng tối đa", exact: true });
}

function trackPlayButton(page: Page, title: string) {
  return page
    .getByRole("region", { name: "Danh sách phát", exact: true })
    .getByRole("button", { name: `Nghe ${title}`, exact: true });
}

async function expectNoOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
}

for (const width of [360, 390, 768, 1440]) {
  test(`cinematic discovery, search, details, library and Audio fit ${width}px`, async ({
    page,
    request,
  }, testInfo) => {
    const { video, audio } = await publishedSamples(request);
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/");
    await expect(
      page
        .getByRole("region", { name: "Lựa chọn cho tối nay", exact: true })
        .getByRole("heading", { level: 1 }),
    ).toBeVisible();
    await page.evaluate(() => document.fonts.load("600 16px Inter"));
    expect(
      await page.locator("body").evaluate((element) => getComputedStyle(element).fontFamily),
    ).toContain("Inter");
    const nav = page.getByRole("navigation", {
      name: width >= 1024 ? "Điều hướng chính" : "Điều hướng di động",
      exact: true,
    });
    await expect(nav).toBeVisible();
    await expect(nav.getByRole("link")).toHaveCount(width >= 1024 ? 4 : 3);
    await expect(nav.getByRole("link", { name: "Khám phá", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expectNoOverflow(page);
    await page.screenshot({ path: testInfo.outputPath(`home-${width}.png`), fullPage: true });

    await page.goto("/search?q=StreamFlow%20Demo&type=VIDEO");
    await expect(
      page.getByRole("searchbox", { name: "Tìm trong StreamFlow", exact: true }),
    ).toHaveValue("StreamFlow Demo");
    const source = page.getByRole("navigation", { name: "Nguồn tìm kiếm", exact: true });
    await expect(source.getByRole("link", { name: "KKPhim", exact: true })).toHaveAttribute(
      "href",
      "/kkphim?q=StreamFlow+Demo",
    );
    await expectNoOverflow(page);
    await page.screenshot({ path: testInfo.outputPath(`search-${width}.png`), fullPage: true });
    await page.getByRole("button", { name: "Xóa tìm kiếm" }).click();
    const search = page.getByRole("searchbox", { name: "Tìm trong StreamFlow" });
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("");
    await expect(page).toHaveURL(
      (url) => !url.searchParams.has("q") && url.searchParams.get("type") === "VIDEO",
    );

    await page.goto(`/media/${video.id}`);
    await expect(
      page.getByRole("heading", { name: video.title, level: 1, exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Xem ngay", exact: true })).toBeEnabled();
    await expectNoOverflow(page);
    await page.screenshot({ path: testInfo.outputPath(`details-${width}.png`), fullPage: true });

    await page.goto("/library");
    await expect(
      page.getByRole("heading", { name: "Giữ những câu chuyện bạn yêu thích.", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Bộ lọc thư viện" })).toHaveCount(0);
    await expectNoOverflow(page);
    await page.screenshot({
      path: testInfo.outputPath(`library-guest-${width}.png`),
      fullPage: true,
    });

    await page.goto("/audio");
    const featuredTitle = await page
      .getByRole("region", { name: "Danh sách phát", exact: true })
      .getByRole("link")
      .first()
      .innerText();
    await expect(
      page
        .getByRole("region", { name: "Audio nổi bật", exact: true })
        .getByRole("button", { name: `Nghe ${featuredTitle}`, exact: true }),
    ).toBeVisible();
    await expect(trackPlayButton(page, audio.title)).toBeVisible();
    await expect(
      page.getByRole("button", { name: `Thêm ${audio.title} vào hàng đợi`, exact: true }),
    ).toBeEnabled();
    await expectNoOverflow(page);
    await page.screenshot({ path: testInfo.outputPath(`audio-${width}.png`), fullPage: true });

    await page.goto("/kkphim?q=StreamFlow&page=2");
    await expect(
      page.getByRole("heading", { name: "Tìm một câu chuyện mới.", level: 1, exact: true }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("navigation", { name: "Nguồn tìm kiếm", exact: true })
        .getByRole("link", { name: "StreamFlow", exact: true }),
    ).toHaveAttribute("href", "/search?q=StreamFlow");
    await expectNoOverflow(page);
    await page.screenshot({
      path: testInfo.outputPath(`provider-search-${width}.png`),
      fullPage: true,
    });

    const menu = await accountMenu(page);
    await expect(menu.getByRole("link", { name: "Phim KKPhim", exact: true })).toBeVisible();
    await expect(menu.getByRole("link", { name: "Audio", exact: true })).toBeVisible();
    await menu.locator("summary").press("Escape");
    await expect(menu).not.toHaveAttribute("open");
    await expect(menu.locator("summary")).toBeFocused();
    await expectAccountState(page, false);
  });
}

async function openPlayerWithFailedCatalog(
  page: Page,
  audio: { id: string; title: string },
  path: "/" | "/audio",
) {
  // The initial catalog is fetched on the server, outside browser routing. Supply
  // its failed props on navigation, then exercise the actual browser requests.
  await page.route(
    (url) => url.pathname === path,
    async (route) => {
      if (!route.request().headers().rsc) return route.continue();
      const response = await route.fetch();
      const body = (await response.text()).replace(
        /"initialItems":.*?"initialHasMore":(?:false|true),"error":"[^"]*"/,
        '"initialItems":[],"initialNextCursor":null,"initialHasMore":false,"error":"503"',
      );
      await route.fulfill({ response, body });
    },
  );
  await page.goto(`/media/${audio.id}`);
  await page.getByRole("button", { name: "Nghe ngay", exact: true }).click();
  const player = page.getByRole("dialog", { name: audio.title });
  const media = await player.locator("video").elementHandle();
  await player.getByRole("button", { name: "Tạm dừng", exact: true }).click();
  await player.getByRole("button", { name: "Thu nhỏ trình phát" }).click();
  const mini = page.getByRole("complementary", { name: "Trình phát thu nhỏ" });
  await expect(mini).toBeVisible();
  return { mini, media };
}

test("home retries a repeated 503 and paginates without replacing the mini-player", async ({
  page,
  request,
}) => {
  const { audio, video } = await publishedSamples(request);
  await page.setViewportSize({ width: 390, height: 844 });
  const { mini, media } = await openPlayerWithFailedCatalog(page, audio, "/");
  await page.getByRole("link", { name: "StreamFlow — Trang chủ", exact: true }).click();
  const alert = page.getByRole("alert").filter({ hasText: "Chưa tải được nội dung StreamFlow" });
  const retry = alert.getByRole("button", { name: "Thử lại", exact: true });
  await expect(retry).toBeVisible();
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const cursors: (string | null)[] = [];
  await page.route(
    (url) => url.pathname === "/v1/media",
    async (route) => {
      const cursor = new URL(route.request().url()).searchParams.get("cursor");
      cursors.push(cursor);
      if (cursors.length === 1) {
        await pending;
        return route.fulfill({ status: 503, json: {} });
      }
      const json = cursor
        ? { items: [audio], nextCursor: null, hasMore: false }
        : { items: [video], nextCursor: "next", hasMore: true };
      await route.fulfill({ json });
    },
  );
  await retry.click();
  await expect(page.getByText("Đang tải lại nội dung StreamFlow")).toBeVisible();
  release();
  await expect(retry).toBeVisible();
  await retry.click();
  await expect(page.locator("main h1")).toHaveText(video.title);
  await expect(alert).toHaveCount(0);
  await expect(page.locator("#kkphim-home-heading")).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(page.locator(".local-media-grid article h3")).toHaveText([audio.title]);
  expect(cursors).toEqual([null, null, "next"]);
  await expect(mini).toBeVisible();
  expect(await media.evaluate((el) => el.isConnected)).toBe(true);
});

test("audio retries in place with its filter, cursor and mini-player at 320px", async ({
  page,
  request,
}) => {
  const { audio } = await publishedSamples(request);
  await page.setViewportSize({ width: 320, height: 568 });
  const { mini, media } = await openPlayerWithFailedCatalog(page, audio, "/audio");
  const menu = await accountMenu(page);
  await menu.getByRole("link", { name: "Audio", exact: true }).click();
  const alert = page.getByRole("alert").filter({ hasText: "Chưa tải được audio" });
  const retry = alert.getByRole("button", { name: "Thử lại" });
  await expect(retry).toBeVisible();
  const second = { ...audio, id: "00000000-1111-4000-8000-000000000009", title: "Bản tiếp theo" };
  const calls: (string | null)[][] = [];
  await page.route(
    (url) => url.pathname === "/v1/media",
    async (route) => {
      const params = new URL(route.request().url()).searchParams;
      const cursor = params.get("cursor");
      calls.push([params.get("type"), cursor]);
      if (calls.length === 1) return route.fulfill({ status: 503, json: {} });
      return route.fulfill({
        json: cursor
          ? { items: [second], nextCursor: null, hasMore: false }
          : { items: [audio], nextCursor: "next", hasMore: true },
      });
    },
  );
  await retry.press("Enter");
  await expect.poll(() => calls.length).toBe(1);
  await expect(retry).toBeVisible();
  await retry.click();
  await expect(page.locator(".audio-feature button")).toHaveText(`Nghe ${audio.title}`);
  await expect(alert).toHaveCount(0);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(page.locator(".audio-track .track-title")).toHaveText([audio.title, second.title]);
  expect(calls).toEqual([
    ["AUDIO", null],
    ["AUDIO", null],
    ["AUDIO", "next"],
  ]);
  await expect(mini).toBeVisible();
  expect(await media.evaluate((el) => el.isConnected)).toBe(true);
});

test("search retries the applied filters and preserves previous results until recovery", async ({
  page,
  request,
}) => {
  const { audio, video } = await publishedSamples(request);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/search?q=StreamFlow%20Demo&sort=title_asc");
  const titles = page.locator("article h3");
  await expect(titles).toHaveText([audio.title, video.title]);
  // Trigger an initial server validation error, then control the browser responses.
  await maximumDuration(page).fill("1441");
  const retry = page.getByRole("alert").getByRole("button", { name: "Thử lại" });
  await expect(retry).toBeVisible();
  const calls: Record<string, string>[] = [];
  await page.route(
    (url) => url.pathname === "/v1/search",
    async (route) => {
      const params = new URL(route.request().url()).searchParams;
      calls.push(Object.fromEntries(params));
      if (calls.length === 1) return route.fulfill({ status: 503, json: {} });
      return route.fulfill({ json: { items: [video], nextCursor: null, hasMore: false } });
    },
  );
  await retry.press("Enter");
  await expect.poll(() => calls.length).toBe(1);
  await expect(retry).toBeVisible();
  await expect(page.getByText("Kết quả trước đó: 2 nội dung")).toBeVisible();
  await expect(titles).toHaveText([audio.title, video.title]);
  await retry.press("Enter");
  await expect(titles).toHaveText([video.title]);
  await expect(page.getByText("1 nội dung đã tải")).toBeVisible();
  await expect(retry).toHaveCount(0);
  const filters = {
    q: "StreamFlow Demo",
    sort: "title_asc",
    maxDurationMs: "86460000",
    limit: "20",
  };
  expect(calls).toEqual([filters, filters]);
  await maximumDuration(page).fill("2");
  await expect(titles).toHaveText([audio.title, video.title]);
});

test("KKPhim retries the requested query and page without a route refresh", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  // The server rejects page numbers above 10000 before contacting the provider.
  await page.goto("/kkphim?q=Gió&page=10001");
  const retry = page.getByRole("alert").getByRole("button", { name: "Thử lại" });
  await expect(retry).toBeVisible();
  const calls: Record<string, string>[] = [];
  await page.route(
    (url) => url.pathname === "/v1/kkphim/search",
    async (route) => {
      calls.push(Object.fromEntries(new URL(route.request().url()).searchParams));
      const movie = {
        id: "film-1",
        slug: "gio",
        title: "Gió",
        originalTitle: "",
        posterUrl: null,
        thumbnailUrl: null,
        year: 2026,
        quality: "HD",
        language: "",
        currentEpisode: "",
      };
      await route.fulfill({
        json: { items: [movie], page: 2, totalPages: 3, totalItems: 3, hasMore: true },
      });
    },
  );
  await retry.press("Enter");
  await expect(page.locator(".provider-card h3")).toHaveText(["Gió"]);
  await expect(retry).toHaveCount(0);
  expect(calls).toEqual([{ q: "Gió", page: "10001" }]);
  const pages = page.getByRole("navigation", { name: "Phân trang KKPhim" });
  await expect(pages.getByRole("link", { name: "Trang 2" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(pages.getByRole("link", { name: "Sau" })).toHaveAttribute(
    "href",
    "/kkphim?q=Gi%C3%B3&page=3",
  );
});

for (const width of [390, 1440]) {
  test(`playback keeps one media element through minimize, navigation and expansion at ${width}px`, async ({
    page,
    request,
  }, testInfo) => {
    const { audio } = await publishedSamples(request);
    await page.setViewportSize({ width, height: 1000 });
    await page.goto(`/media/${audio.id}`);
    await page.getByRole("button", { name: "Nghe ngay", exact: true }).click();
    const player = page.getByRole("dialog", { name: audio.title, exact: true });
    const media = player.locator("video");
    await media.evaluate((element: HTMLVideoElement) => {
      element.muted = true;
    });
    await expect
      .poll(() => media.evaluate((element: HTMLVideoElement) => element.currentTime))
      .toBeGreaterThan(0.1);
    const identity = await media.elementHandle();
    if (!identity) throw new Error("Playback must have its original media element");
    const pause = player.getByRole("button", { name: "Tạm dừng", exact: true });
    await pause.click();
    await expect
      .poll(() => media.evaluate((element: HTMLVideoElement) => element.paused))
      .toBe(true);
    const seek = player.getByRole("slider", { name: "Vị trí phát", exact: true });
    expect((await seek.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await seek.focus();
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowRight");
    await expect
      .poll(() => media.evaluate((element: HTMLVideoElement) => element.currentTime))
      .toBeGreaterThan(0);
    await player.getByRole("combobox", { name: "Tốc độ phát", exact: true }).selectOption("1.5");
    expect(await media.evaluate((element: HTMLVideoElement) => element.playbackRate)).toBe(1.5);
    await media.evaluate((element: HTMLVideoElement) => {
      element.addTextTrack("subtitles", "Browser test captions", "vi");
    });
    await player.getByRole("button", { name: "Phụ đề", exact: true }).click();
    expect(
      await media.evaluate(
        (element: HTMLVideoElement) =>
          Array.from(element.textTracks).find((track) => track.kind === "subtitles")?.mode,
      ),
    ).toBe("showing");
    await player.getByRole("button", { name: "Phụ đề", exact: true }).click();
    expect(
      await media.evaluate(
        (element: HTMLVideoElement) =>
          Array.from(element.textTracks).find((track) => track.kind === "subtitles")?.mode,
      ),
    ).toBe("disabled");
    await player.getByRole("button", { name: "Toàn màn hình", exact: true }).click();
    await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
    await page.keyboard.press("Escape");
    await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(false);
    await player.getByRole("button", { name: "Phát", exact: true }).click();
    await player.getByRole("button", { name: "Thu nhỏ trình phát", exact: true }).click();
    const mini = page.getByRole("complementary", { name: "Trình phát thu nhỏ", exact: true });
    await expect(mini).toBeVisible();
    await page.getByRole("link", { name: "StreamFlow — Trang chủ", exact: true }).click();
    await expect(page).toHaveURL("/");
    expect(await identity.evaluate((element) => element.isConnected)).toBe(true);
    await expectNoOverflow(page);
    if (width < 1024) {
      const bar = await mini.boundingBox();
      const nav = await page.getByRole("navigation", { name: "Điều hướng di động" }).boundingBox();
      expect(bar && nav && bar.y + bar.height <= nav.y + 1).toBeTruthy();
    }
    await page.screenshot({
      path: testInfo.outputPath(`persistent-player-${width}.png`),
      fullPage: true,
    });
    await mini.getByRole("button", { name: `Mở trình phát ${audio.title}`, exact: true }).click();
    await expect(player).toBeVisible();
    expect(await media.evaluate((element, previous) => element === previous, identity)).toBe(true);
    const title = mini.getByRole("button", { name: `Mở trình phát ${audio.title}`, exact: true });
    await page.keyboard.press("Escape");
    await expect(title).toBeFocused();
    const opener =
      width >= 1024 ? mini.getByRole("button", { name: "Mở trình phát", exact: true }) : title;
    await opener.press("Enter");
    await expect(player).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(opener).toBeFocused();
    await opener.press("Enter");
    await expect(player).toBeVisible();
    await player.getByRole("button", { name: "Dừng phát", exact: true }).click();
    await expect(mini).toHaveCount(0);
    await expect(player).not.toBeVisible();
  });
}

for (const [width, height] of [
  [320, 568],
  [390, 844],
  [1440, 900],
]) {
  test(`keyboard sign-in is centered and restores focus at ${width}px`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height });
    await page.goto("/library");
    const menu = page.locator("details.account-menu");
    const trigger = menu.locator("summary");
    await expect(menu.locator("button").filter({ hasText: "Đăng nhập" })).toBeAttached();
    await trigger.press("Enter");
    await page.keyboard.press("Tab");
    await expect(menu.getByRole("link", { name: "Phim KKPhim", exact: true })).toBeFocused();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(menu.getByRole("button", { name: "Đăng nhập", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Chào mừng trở lại" });
    const email = dialog.getByLabel("Email", { exact: true });
    await expect(email).toBeFocused();
    await page.evaluate(() => document.fonts.ready);
    const box = await dialog.boundingBox();
    if (!box) throw new Error("Missing sign-in dialog");
    expect(Math.abs(box.x * 2 + box.width - width)).toBeLessThanOrEqual(2);
    expect(Math.abs(box.y * 2 + box.height - height)).toBeLessThanOrEqual(2);
    expect(box.height).toBeLessThan(height);
    await page.screenshot({ path: testInfo.outputPath(`sign-in-${width}.png`) });
    await page.keyboard.press("Tab");
    const password = dialog.getByLabel("Mật khẩu", { exact: true });
    await expect(password).toBeFocused();
    if (width < height) {
      await page.setViewportSize({ width: height, height: width });
      await expectVisibleFocus(password);
      await page.screenshot({ path: testInfo.outputPath(`password-landscape-${width}.png`) });
    }
    await page.keyboard.press("Tab");
    await page.keyboard.press("Space");
    await expect(dialog.getByLabel("Mật khẩu", { exact: true })).toHaveAttribute("type", "text");
    await page.keyboard.press("Tab");
    await expect(dialog.locator('button[type="submit"]')).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(email).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
    await expect(trigger).toBeFocused();
    await expect(menu).not.toHaveAttribute("open");
  });
}

for (const [width, height] of [
  [320, 568],
  [390, 844],
]) {
  test(`navigation stays fixed and leaves the last content reachable at ${width}px`, async ({
    page,
    request,
  }, testInfo) => {
    const { audio } = await publishedSamples(request);
    await page.setViewportSize({ width, height });
    await page.goto("/audio");
    const nav = page.getByRole("navigation", { name: "Điều hướng di động" });
    await expect(nav).toHaveCSS("position", "fixed");
    const lastAction = page.getByRole("button", {
      name: `Thêm ${audio.title} vào hàng đợi`,
      exact: true,
    });
    await expect(lastAction).toBeEnabled();
    const mini = page.getByRole("complementary", { name: "Trình phát thu nhỏ" });
    for (const playing of [false, true]) {
      if (playing) {
        await trackPlayButton(page, audio.title).click();
        const dialog = page.getByRole("dialog", { name: audio.title });
        await dialog.getByRole("button", { name: "Tạm dừng", exact: true }).click();
        await dialog.getByRole("button", { name: "Thu nhỏ trình phát" }).click();
        await expect(mini).toBeVisible();
      }
      for (const fraction of [0, 0.5, 1]) {
        await page.evaluate(
          (ratio) =>
            window.scrollTo(0, (document.documentElement.scrollHeight - innerHeight) * ratio),
          fraction,
        );
        const bar = await nav.boundingBox();
        if (!bar) throw new Error("Missing navigation bar");
        expect(bar.y + bar.height).toBeCloseTo(height, 0);
        if (playing) {
          const player = await mini.boundingBox();
          if (!player) throw new Error("Missing mini player");
          expect(player.y + player.height).toBeLessThanOrEqual(bar.y);
        }
      }
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
      const edge = await (playing ? mini : nav).boundingBox();
      const footer = await page.locator("main footer").boundingBox();
      if (!edge || !footer) throw new Error("Missing content boundary");
      expect(footer.y + footer.height).toBeLessThanOrEqual(edge.y + 1);
      await page.screenshot({ path: testInfo.outputPath(`bottom-${width}-${playing}.png`) });
      await lastAction.evaluate((button) => button.scrollIntoView({ block: "end" }));
      const rect = await lastAction.boundingBox();
      if (!rect) throw new Error("Missing track action");
      expect(rect.y + rect.height).toBeLessThanOrEqual(edge.y);
      await lastAction.click({ trial: true });
      await expectNoOverflow(page);
    }
    await nav.getByRole("link", { name: "Tìm kiếm" }).click();
    await expect(page).toHaveURL("/search");
    await expect(mini).toBeVisible();
    await nav.getByRole("link", { name: "Thư viện" }).click();
    await expect(page).toHaveURL("/library");
    await mini.getByRole("button", { name: "Dừng phát" }).click();
    await expect(mini).toHaveCount(0);
    await nav.getByRole("link", { name: "Khám phá" }).click();
    await expect(page).toHaveURL("/");
  });
}

for (const width of [320, 390, 768]) {
  test(`long search queries wrap in the empty state at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const query = "a".repeat(100);
    await page.goto(`/search?type=VIDEO&q=${query}`);
    const heading = page.getByRole("heading", { name: `Không tìm thấy nội dung cho “${query}”` });
    await expect(heading).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await expectNoOverflow(page);
    expect(
      await heading.evaluate(
        (el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
      ),
    ).toBe(true);
  });
}

test("long classification labels fit the media card and detail panel", async ({
  page,
  request,
}) => {
  const { video } = await publishedSamples(request);
  for (const [url, container] of [
    ["/search?type=VIDEO&q=StreamFlow%20Demo", "article"],
    [`/media/${video.id}`, ".detail-feature .feature-copy"],
  ]) {
    await page.goto(url);
    const tag = page.locator(`${container} [aria-label="Nhãn phân loại"] span`).first();
    await expect(tag).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    // Exercise the contract limit without editing the published demo media.
    const label = "w".repeat(64);
    await tag.evaluate((el, text) => {
      el.textContent = text;
    }, label);
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(tag).toHaveText(label);
      await expectNoOverflow(page);
      expect(
        await tag.evaluate((el, selector) => {
          const parent = el.closest(selector)?.getBoundingClientRect();
          const box = el.getBoundingClientRect();
          return (
            parent &&
            box.left >= parent.left &&
            box.right <= parent.right &&
            el.scrollWidth <= el.clientWidth &&
            el.scrollHeight <= el.clientHeight
          );
        }, container),
      ).toBe(true);
    }
  }
});

test("a slow type link shows progress until the filtered results arrive", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/search?*", async (route) => {
    if (new URL(route.request().url()).searchParams.get("type") === "AUDIO") await pending;
    await route.continue();
  });
  await page.goto("/search?q=StreamFlow+Demo&type=VIDEO");
  const types = page.getByRole("navigation", { name: "Loại nội dung" });
  await expect(page.locator("article h3")).toHaveText(["StreamFlow Demo Video"]);
  await types.getByRole("link", { name: "Audio", exact: true }).press("Enter");
  try {
    await expect(types.getByRole("status")).toHaveText("Đang lọc…");
    await expectNoOverflow(page);
  } finally {
    release();
  }
  await expect(page).toHaveURL("/search?q=StreamFlow+Demo&type=AUDIO");
  await expect(page.locator("article h3")).toHaveText(["StreamFlow Demo Audio"]);
  await expect(types.getByRole("status")).toHaveCount(0);
});

test("clearing search wins over a delayed result and preserves filters and focus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/search?q=StreamFlow%20Demo&type=VIDEO&sort=title_asc&maxDurationMs=120000");
  const input = page.getByRole("searchbox", { name: "Tìm trong StreamFlow" });
  const nextQuery = "StreamFlow Demo Video";
  let release = () => {};
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  let delayed = false;
  await page.route("**/search?*", async (route) => {
    const request = route.request();
    if (request.headers().rsc && new URL(request.url()).searchParams.get("q") === nextQuery) {
      delayed = true;
      await blocked;
    }
    await route.continue();
  });
  await input.fill(nextQuery);
  await expect.poll(() => delayed).toBe(true);
  await page.getByRole("button", { name: "Xóa tìm kiếm" }).click();
  await expect(input).toHaveValue("");
  await expect(input).toBeFocused();
  await expect(page).toHaveURL("/search?type=VIDEO&sort=title_asc&maxDurationMs=120000");
  const response = page.waitForResponse(
    (res) => new URL(res.url()).searchParams.get("q") === nextQuery,
  );
  release();
  await (await response).finished();
  await expect(page.getByText("Khám phá bộ sưu tập", { exact: true })).toBeVisible();
  await expect(input).toHaveValue("");
  await expect(input).toBeFocused();
  await expect(page).toHaveURL("/search?type=VIDEO&sort=title_asc&maxDurationMs=120000");
});

test("cancelling the first pending query restores the current results and keeps Back working", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const filters = "type=VIDEO&sort=title_asc&maxDurationMs=120000&publishedAfter=2020-01-01";
  const base = `/search?${filters}`;
  await page.goto(base);
  const input = page.getByRole("searchbox", { name: "Tìm trong StreamFlow" });
  const browse = page.getByRole("main").getByText("Khám phá bộ sưu tập", { exact: true });
  const results = page.locator("main [aria-busy]:has(> .local-media-grid)");
  await expect(browse).toBeVisible();
  const historyLength = await page.evaluate(() => history.length);
  const requests: Request[] = [];
  let release = () => {};
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = "StreamFlow Demo Video";
  await page.route("**/search?*", async (route) => {
    const request = route.request();
    if (request.headers().rsc && !request.headers()["next-router-prefetch"]) {
      requests.push(request);
      if (new URL(request.url()).searchParams.get("q") === first) await blocked;
    }
    await route.continue();
  });
  await input.fill(first);
  try {
    await expect.poll(() => requests.length).toBe(1);
    await expect(results).toHaveAttribute("aria-busy", "true");
    await page.getByRole("button", { name: "Xóa tìm kiếm" }).click();
    await expect(browse).toBeVisible();
    await expect(results).toHaveAttribute("aria-busy", "false");
  } finally {
    release();
  }
  const late = await requests[0].response();
  expect(late?.ok()).toBe(true);
  await late?.finished();
  expect(requests).toHaveLength(1);
  expect(await page.evaluate(() => history.length)).toBe(historyLength);
  await expect(browse).toBeVisible();
  await expect(page).toHaveURL(base);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("");
  await input.fill("StreamFlow Demo");
  await input.press("Enter");
  await expect(page).toHaveURL(`/search?q=StreamFlow+Demo&${filters}`);
  await expect(page.locator("article h3")).toHaveText([first]);
  await page.goBack();
  await expect(page).toHaveURL(base);
  await expect(input).toHaveValue("");
  await expect(browse).toBeVisible();
  await expect(results).toHaveAttribute("aria-busy", "false");
});

test("a failed search keeps only this page's previous results until recovery", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/search?q=StreamFlow%20Demo&sort=title_asc");
  const titles = page.locator("article h3");
  const expected = ["StreamFlow Demo Audio", "StreamFlow Demo Video"];
  await expect(titles).toHaveText(expected);
  // A duration above the catalog limit triggers a server-side validation error.
  const maximum = maximumDuration(page);
  await maximum.fill("1441");
  const error = page.getByRole("alert").filter({ hasText: "Chưa tìm được nội dung" });
  await expect(error.getByRole("button", { name: "Thử lại" })).toBeVisible();
  await expect(titles).toHaveText(expected);
  await expect(page.getByText("Kết quả trước đó: 2 nội dung")).toBeVisible();
  await expect(page.getByRole("button", { name: "Tải thêm nội dung" })).toHaveCount(0);
  await maximum.fill("2");
  await expect(page).toHaveURL((url) => url.searchParams.get("maxDurationMs") === "120000");
  await expect(error).toHaveCount(0);
  await expect(titles).toHaveText(expected);
  await maximum.fill("1441");
  await expect(error).toBeVisible();
  await page.reload();
  await expect(error).toBeVisible();
  await expect(titles).toHaveCount(0);
});

async function expectVisibleFocus(control: Locator) {
  await expect(control).toBeFocused();
  await expect
    .poll(() =>
      control.evaluate((element) => {
        const bounds = element.closest("dialog")?.getBoundingClientRect();
        const rect = element.getBoundingClientRect();
        return bounds && rect.top >= bounds.top && rect.bottom <= bounds.bottom;
      }),
    )
    .toBe(true);
}

for (const [width, height] of [
  [320, 568],
  [390, 844],
]) {
  test(`the focused seek slider stays in the player after rotating at ${width}px`, async ({
    page,
    request,
  }, testInfo) => {
    const { audio } = await publishedSamples(request);
    await page.setViewportSize({ width, height });
    await page.goto("/audio");
    await trackPlayButton(page, audio.title).press("Enter");
    const player = page.getByRole("dialog", { name: audio.title });
    await player.getByRole("button", { name: "Tạm dừng", exact: true }).click();
    const seek = player.getByRole("slider", { name: "Vị trí phát", exact: true });
    await seek.focus();
    await page.setViewportSize({ width: height, height: width });
    await expectVisibleFocus(seek);
    await page.screenshot({ path: testInfo.outputPath(`seek-landscape-${width}.png`) });
  });
}

test("dismissing a pending playlist picker returns focus without duplicating the request", async ({
  page,
  request,
}) => {
  const { video } = await publishedSamples(request);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/v1/auth/refresh", (route) =>
    route.fulfill({
      json: {
        accessToken: "fixture-only",
        user: {
          id: "00000000-1111-4000-8000-000000000202",
          email: "fixture@example.test",
          role: "USER",
        },
      },
    }),
  );
  await page.route("**/v1/library/**", (route) => route.fulfill({ json: { items: [] } }));
  let requests = 0;
  let release = () => {};
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/v1/playlists", async (route) => {
    requests++;
    await blocked;
    await route.fulfill({ status: 503, json: {} });
  });
  await page.goto(`/media/${video.id}`);
  await expectAccountState(page, true);
  const trigger = page.getByRole("button", { name: "Playlist", exact: true });
  const picker = page.getByRole("dialog", { name: "Thêm vào playlist" });
  for (let i = 0; i < 2; i++) {
    await trigger.press("Enter");
    await expect(picker.getByText("Đang tải playlist…")).toBeVisible();
    await expect.poll(() => requests).toBe(1);
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
  }
  await page.keyboard.press("Shift+Tab");
  const queue = page.getByRole("button", { name: "Thêm vào hàng đợi", exact: true });
  await expect(queue).toBeFocused();
  release();
  await expect(page.locator("dialog [aria-busy=false] [role=alert]")).toHaveText(
    "Chưa thực hiện được yêu cầu. Vui lòng thử lại.",
  );
  await expect(queue).toBeFocused();
  expect(requests).toBe(1);
});

test("audio card and track titles have 44px touch targets", async ({ page, request }) => {
  const { audio } = await publishedSamples(request);
  await page.goto("/audio");
  await page.evaluate(() => document.fonts.ready);
  for (const width of [320, 390, 768]) {
    await page.setViewportSize({ width, height: 844 });
    await expectNoOverflow(page);
    for (const target of [
      page.getByRole("button", { name: audio.title, exact: true }),
      page.getByRole("link", { name: audio.title, exact: true }),
    ]) {
      await expect(target).toBeVisible();
      const box = await target.boundingBox();
      expect(box?.height).toBeGreaterThanOrEqual(44);
      expect(box?.width).toBeGreaterThanOrEqual(44);
    }
  }
});

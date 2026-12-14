import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AudioSurface } from "./audio-surface";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("../lib/playback-context", () => ({
  usePlayback: () => ({ play: vi.fn(), enqueue: vi.fn() }),
}));
vi.mock("../lib/library-context", () => ({
  useLibrary: () => ({ savedIds: new Set(), pendingIds: new Set(), toggle: vi.fn() }),
}));
const audio = {
  id: "audio-1",
  title: "Âm thanh của bạn",
  slug: "am-thanh",
  type: "AUDIO" as const,
  durationMs: 90000,
  classificationLabels: [],
};

describe("audio discovery", () => {
  it("uses actual tracks and provides playback and queue actions", () => {
    const markup = renderToStaticMarkup(createElement(AudioSurface, { initialItems: [audio] }));
    expect(markup).toContain(audio.title);
    expect(markup).toContain('aria-label="Thêm Âm thanh của bạn vào hàng đợi"');
    expect(markup).not.toContain("Cyber Drift");
  });
  it("does not manufacture tracks for an empty catalog", () => {
    const markup = renderToStaticMarkup(createElement(AudioSurface, { initialItems: [] }));
    expect(markup).toContain("Chưa có bản audio nào");
    expect(markup).not.toContain("<article");
  });
  it("explains a service outage in Vietnamese and offers a retry", () => {
    const markup = renderToStaticMarkup(
      createElement(AudioSurface, {
        initialItems: [],
        error: "Media service is currently unavailable. Please try again later.",
      }),
    );
    expect(markup).toContain("Dịch vụ âm thanh đang tạm gián đoạn.");
    expect(markup).toContain("Thử lại");
    expect(markup).not.toContain("Media service");
  });
  it("never presents video records as audio tracks", () => {
    const markup = renderToStaticMarkup(
      createElement(AudioSurface, {
        initialItems: [
          audio,
          { ...audio, id: "video-1", title: "Not an audio track", type: "VIDEO" },
        ],
      }),
    );
    expect(markup).not.toContain("Not an audio track");
  });
});

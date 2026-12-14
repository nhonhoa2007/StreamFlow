import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MediaArtwork } from "./media-artwork";
import { MediaCard } from "./media-card";

const item = {
  id: "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d",
  title: "Một hành trình dài để khám phá những câu chuyện mới",
  slug: "hanh-trinh",
  type: "VIDEO" as const,
  durationMs: 120000,
  classificationLabels: [],
};

describe("data-driven artwork", () => {
  it("renders a supplied provider image without converting its identity to local media", () => {
    const markup = renderToStaticMarkup(
      createElement(MediaArtwork, {
        title: item.title,
        type: "VIDEO",
        imageUrl: "https://images.example.test/film.jpg",
      }),
    );
    expect(markup).toContain('src="https://images.example.test/film.jpg"');
    expect(markup).toContain('referrerPolicy="no-referrer"');
  });
  it("never renders executable or credential-bearing image URLs", () => {
    for (const imageUrl of ["javascript:alert(1)", "https://user:password@example.test/film.jpg"]) {
      const markup = renderToStaticMarkup(
        createElement(MediaArtwork, { title: item.title, type: "VIDEO", imageUrl }),
      );
      expect(markup).not.toContain("<img");
    }
  });
});

describe("continue cards", () => {
  it.each([
    [150, 100],
    [-10, 0],
    [Number.NaN, 0],
  ])("clamps actual progress %s to %s", (progressPercent, expected) => {
    const markup = renderToStaticMarkup(
      createElement(MediaCard, { item, variant: "continue", progressPercent }),
    );
    expect(markup).toContain('role="progressbar"');
    expect(markup).toContain(`aria-valuenow="${expected}"`);
    expect(markup).toContain(item.title);
  });
});

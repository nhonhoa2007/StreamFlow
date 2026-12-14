"use client";

import type { KkphimMovie, MediaItem } from "@streamflow/contracts";
import { Check, Play, Plus } from "lucide-react";
import Link from "next/link";
import { type ReactNode, createContext, useContext } from "react";
import { useLibrary } from "../lib/library-context";
import { usePlayback } from "../lib/playback-context";
import { MediaArtwork } from "./media-artwork";
import { formatMediaDuration } from "./media-primitives";

export function HeroBanner({ item }: { item: MediaItem }) {
  const { play } = usePlayback();
  const { toggle, savedIds, pendingIds } = useLibrary();
  const saved = savedIds.has(item.id);
  return (
    <section className="cinematic-feature" aria-label="Lựa chọn cho tối nay">
      <MediaArtwork
        mediaId={item.id}
        title={item.title}
        type={item.type}
        variant="hero"
        className="feature-art"
        priority
      />
      <div className="feature-scrim" />
      <div className="feature-copy">
        <p className="feature-kicker">Lựa chọn cho tối nay</p>
        <h1>
          <Link href={`/media/${item.id}`}>{item.title}</Link>
        </h1>
        <p className="feature-metadata">
          {item.type === "AUDIO" ? "Audio" : "Phim"}
          {item.durationMs ? ` · ${formatMediaDuration(item.durationMs)}` : ""}
        </p>
        <p className="feature-description">
          {item.type === "AUDIO"
            ? "Đổi nhịp, bật âm nhạc. Chọn một âm thanh cho khoảng nghỉ của bạn."
            : "Một câu chuyện mới đang chờ bạn. Xem ngay hoặc lưu lại cho buổi tối."}
        </p>
        <div className="feature-actions">
          <button type="button" className="button-primary" onClick={() => void play(item)}>
            <Play aria-hidden="true" size={24} />
            {item.type === "AUDIO" ? "Nghe ngay" : "Xem ngay"}
          </button>
          <button
            type="button"
            className="button-secondary feature-save"
            onClick={() => void toggle(item.id)}
            disabled={pendingIds.has(item.id)}
            aria-pressed={saved}
          >
            {saved ? <Check aria-hidden="true" size={24} /> : <Plus aria-hidden="true" size={24} />}
            {saved ? "Đã lưu vào thư viện" : "Thêm vào thư viện"}
          </button>
        </div>
      </div>
    </section>
  );
}

// The streamed provider section may arrive after a successful local retry.
export const LocalFeatureContext = createContext(false);

export function ProviderSection({
  movie,
  featured,
  children,
}: {
  movie?: KkphimMovie;
  featured: boolean;
  children: ReactNode;
}) {
  const localFeature = useContext(LocalFeatureContext);
  const showFeature = featured && !localFeature;
  return (
    <>
      {showFeature && movie && <KkphimHero movie={movie} />}
      <section
        className={showFeature ? "page-content space-y-6" : "space-y-6"}
        aria-labelledby="kkphim-home-heading"
      >
        {children}
      </section>
    </>
  );
}

export function KkphimHero({ movie }: { movie: KkphimMovie }) {
  const href = `/kkphim/${encodeURIComponent(movie.slug)}`;
  return (
    <section className="cinematic-feature" aria-label="Lựa chọn từ KKPhim">
      <MediaArtwork
        title={movie.title}
        type="VIDEO"
        imageUrl={movie.thumbnailUrl ?? movie.posterUrl}
        variant="hero"
        className="feature-art"
        priority
      />
      <div className="feature-scrim" />
      <div className="feature-copy">
        <p className="feature-kicker">Lựa chọn cho tối nay</p>
        <h1>
          <Link href={href}>{movie.title}</Link>
        </h1>
        <p className="feature-metadata">
          {[movie.year, movie.language, movie.quality].filter(Boolean).join(" · ")}
        </p>
        {movie.currentEpisode && <p className="feature-description">{movie.currentEpisode}</p>}
        <div className="feature-actions">
          <Link href={href} className="button-primary">
            <Play aria-hidden="true" size={24} />
            Xem ngay
          </Link>
          <Link href="/kkphim" className="button-secondary feature-save">
            Khám phá KKPhim
          </Link>
        </div>
      </div>
    </section>
  );
}

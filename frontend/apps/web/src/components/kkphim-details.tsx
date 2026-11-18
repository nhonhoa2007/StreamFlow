"use client";
import type { KkphimMovieDetail } from "@streamflow/contracts";
import Link from "next/link";
import { useRef, useState } from "react";
import {
  type KkphimSelection,
  firstPlayableEpisode,
  isPlayableEpisode,
  selectKkphimServer,
} from "../lib/kkphim-state";
import { usePlayback } from "../lib/playback-context";
import { KkphimEpisodePlayer } from "./kkphim-episode-player";
import { MediaArtwork } from "./media-artwork";

export function KkphimDetails({ movie }: { movie: KkphimMovieDetail }) {
  const localPlayback = usePlayback();
  const first = firstPlayableEpisode(movie.servers);
  const [serverIndex, setServerIndex] = useState(first?.serverIndex ?? 0);
  const [selection, setSelection] = useState<KkphimSelection | null>(null);
  const playerAnchor = useRef<HTMLDivElement>(null);
  const activeServer = selection ? movie.servers[selection.serverIndex] : undefined;
  const activeEpisode = selection ? activeServer?.episodes[selection.episodeIndex] : undefined;
  const poster = movie.posterUrl ?? movie.thumbnailUrl;
  function playEpisode(next: KkphimSelection) {
    localPlayback.mediaRef.current?.pause();
    localPlayback.close();
    setServerIndex(next.serverIndex);
    setSelection(next);
    playerAnchor.current?.scrollIntoView({ block: "start" });
    playerAnchor.current?.focus({ preventScroll: true });
  }
  return (
    <div className="page-content" lang="vi">
      <Link
        href="/kkphim"
        className="mb-7 inline-flex min-h-11 items-center text-sm text-sf-text-secondary"
      >
        ← Khám phá KKPhim
      </Link>
      <div ref={playerAnchor} tabIndex={-1} className="scroll-mt-20">
        {activeEpisode && activeServer && selection && (
          <KkphimEpisodePlayer
            key={`${selection.serverIndex}:${selection.episodeIndex}`}
            episode={activeEpisode}
            title={movie.title}
            serverName={activeServer.name}
            onClose={() => setSelection(null)}
          />
        )}
      </div>
      <section className="grid gap-7 sm:grid-cols-[180px_minmax(0,1fr)] lg:grid-cols-[240px_minmax(0,1fr)]">
        <div className="mx-auto aspect-[2/3] w-44 overflow-hidden rounded-lg border border-white/10 sm:w-full">
          {poster ? (
            <img
              src={poster}
              alt={`Áp phích ${movie.title}`}
              referrerPolicy="no-referrer"
              className="h-full w-full object-cover"
            />
          ) : (
            <MediaArtwork title={movie.title} type="VIDEO" className="h-full w-full" />
          )}
        </div>
        <div className="min-w-0">
          <p className="eyebrow mb-2">KKPhim</p>
          <h1 className="page-title">{movie.title}</h1>
          {movie.originalTitle && (
            <p className="mt-2 text-sm text-sf-text-muted">{movie.originalTitle}</p>
          )}
          <div className="my-5 flex flex-wrap gap-2 text-xs">
            {[
              { key: "year", label: movie.year },
              { key: "quality", label: movie.quality },
              { key: "language", label: movie.language },
              { key: "episode", label: movie.currentEpisode },
              { key: "duration", label: movie.duration },
            ]
              .filter(({ label }) => Boolean(label))
              .map(({ key, label }) => (
                <span key={key} className="rounded border border-white/15 px-2 py-1">
                  {label}
                </span>
              ))}
          </div>
          <p className="max-w-4xl whitespace-pre-line text-sm leading-7 text-sf-text-secondary">
            {movie.description || "Nội dung phim đang được cập nhật."}
          </p>
          <dl className="mt-5 space-y-2 text-sm text-sf-text-muted">
            {[
              ["Thể loại", movie.categories],
              ["Quốc gia", movie.countries],
              ["Đạo diễn", movie.directors],
              ["Diễn viên", movie.actors],
            ].map(
              ([label, values]) =>
                Array.isArray(values) &&
                values.length > 0 && (
                  <div key={String(label)} className="flex flex-wrap gap-x-2">
                    <dt className="font-semibold text-sf-text-secondary">{label}:</dt>
                    <dd>{values.join(", ")}</dd>
                  </div>
                ),
            )}
          </dl>
          {first && (
            <button
              type="button"
              className="button-primary mt-6"
              onClick={() => playEpisode(first)}
            >
              Xem phim
            </button>
          )}
        </div>
      </section>
      <section
        className="mt-10 rounded-lg border border-white/10 bg-sf-surface p-5"
        aria-labelledby="kkphim-episodes-title"
      >
        <div className="mb-5 flex flex-wrap items-center justify-between gap-4">
          <h2 id="kkphim-episodes-title" className="text-xl font-semibold">
            Danh sách tập
          </h2>
          {movie.servers.length > 0 && (
            <label className="flex flex-wrap items-center gap-3 text-sm text-sf-text-secondary">
              Máy chủ
              <select
                aria-label="Chọn máy chủ phim"
                value={serverIndex}
                className="min-h-11 max-w-full rounded-md border border-white/20 bg-sf-elevated px-3 text-white"
                onChange={(event) => {
                  const index = Number(event.target.value);
                  setServerIndex(index);
                  if (selection) {
                    const next = selectKkphimServer(movie.servers, index, activeEpisode?.slug);
                    if (next) playEpisode(next);
                    else setSelection(null);
                  }
                }}
              >
                {movie.servers.map((server, index) => (
                  <option key={`${server.name}-${index}`} value={index}>
                    {server.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        {!first ? (
          <p className="text-sm text-sf-text-muted">
            Phim chưa có tập phát được. Vui lòng quay lại sau.
          </p>
        ) : (
          <div className="flex max-h-80 flex-wrap gap-2 overflow-y-auto p-1">
            {movie.servers[serverIndex]?.episodes.map((episode, episodeIndex) => (
              <button
                key={`${episode.slug}-${episodeIndex}`}
                type="button"
                className="pill disabled:opacity-40"
                disabled={!isPlayableEpisode(episode)}
                aria-label={`Xem tập ${episode.name}`}
                aria-pressed={
                  selection?.serverIndex === serverIndex && selection.episodeIndex === episodeIndex
                }
                onClick={() => playEpisode({ serverIndex, episodeIndex })}
              >
                Tập {episode.name}
              </button>
            ))}
            {!movie.servers[serverIndex]?.episodes.length && (
              <p className="text-sm text-sf-text-muted">Máy chủ này chưa có tập phim.</p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

"use client";
import type { KkphimLibraryItem, KkphimMovieDetail } from "@streamflow/contracts";
import { Check, CircleAlert, LoaderCircle, Plus } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "../lib/auth-context";
import {
  fetchKkphimLibrary,
  removeKkphimMovie,
  saveKkphimMovie,
  startKkphimPlayback,
} from "../lib/kkphim-library-api";
import {
  type KkphimSelection,
  findKkphimEpisode,
  firstPlayableEpisode,
  isPlayableEpisode,
  selectKkphimServer,
} from "../lib/kkphim-state";
import { usePlayback } from "../lib/playback-context";
import { KkphimEpisodePlayer } from "./kkphim-episode-player";
import { MediaArtwork } from "./media-artwork";

export function KkphimDetails({
  movie,
  resumeRequested = false,
}: {
  movie: KkphimMovieDetail;
  resumeRequested?: boolean;
}) {
  const { user, accessToken, isLoading: authLoading, openAuthModal } = useAuth();
  const localPlayback = usePlayback();
  const first = firstPlayableEpisode(movie.servers);
  const [serverIndex, setServerIndex] = useState(first?.serverIndex ?? 0);
  const [selection, setSelection] = useState<KkphimSelection | null>(null);
  const [librarySnapshot, setLibrarySnapshot] = useState<{
    ownerId: string | null;
    movieId: string;
    loaded: boolean;
    item?: KkphimLibraryItem;
  }>({ ownerId: null, movieId: movie.id, loaded: false });
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [playbackSession, setPlaybackSession] = useState<{
    sessionId: string;
    positionMs: number;
  } | null>(null);
  const [resumePositionMs, setResumePositionMs] = useState(0);
  const playerAnchor = useRef<HTMLDivElement>(null);
  const resumeStarted = useRef(false);
  const flushPlayback = useRef<() => Promise<void>>(async () => {});
  const ownerId = user?.id ?? null;
  const currentOwner = useRef(ownerId);
  currentOwner.current = ownerId;
  const snapshotMatches =
    librarySnapshot.ownerId === ownerId && librarySnapshot.movieId === movie.id;
  const saved = snapshotMatches ? librarySnapshot.item : undefined;
  const libraryLoaded = snapshotMatches && librarySnapshot.loaded;
  const activeServer = selection ? movie.servers[selection.serverIndex] : undefined;
  const activeEpisode = selection ? activeServer?.episodes[selection.episodeIndex] : undefined;
  const poster = movie.posterUrl ?? movie.thumbnailUrl;

  // biome-ignore lint/correctness/useExhaustiveDependencies: clear active playback when owner or provider movie changes.
  useEffect(() => {
    resumeStarted.current = false;
    void flushPlayback.current();
    setSelection(null);
    setPlaybackSession(null);
    setResumePositionMs(0);
  }, [movie.id, ownerId]);

  useEffect(() => {
    if (authLoading) return;
    setFeedback("");
    if (!ownerId || !accessToken) {
      setLibrarySnapshot({ ownerId, movieId: movie.id, loaded: true });
      return;
    }
    let active = true;
    setLibrarySnapshot((current) =>
      current.ownerId === ownerId && current.movieId === movie.id
        ? { ...current, loaded: false }
        : { ownerId, movieId: movie.id, loaded: false },
    );
    void fetchKkphimLibrary(accessToken).then((result) => {
      if (!active) return;
      if (result.data) {
        setLibrarySnapshot({
          ownerId,
          movieId: movie.id,
          loaded: true,
          item: result.data.items.find((item) => item.movieId === movie.id),
        });
      } else {
        setFeedback(result.error ?? "Could not load your saved KKPhim movies.");
        setLibrarySnapshot((current) =>
          current.ownerId === ownerId && current.movieId === movie.id
            ? { ...current, loaded: true }
            : { ownerId, movieId: movie.id, loaded: true },
        );
      }
    });
    return () => {
      active = false;
    };
  }, [movie.id, ownerId, accessToken, authLoading]);

  const playEpisode = useCallback(
    async (next: KkphimSelection) => {
      const requestedBy = ownerId;
      const episode = movie.servers[next.serverIndex]?.episodes[next.episodeIndex];
      if (!episode || !isPlayableEpisode(episode)) return;
      await flushPlayback.current();
      if (currentOwner.current !== requestedBy) return;
      localPlayback.mediaRef.current?.pause();
      localPlayback.close();
      setFeedback("");
      setPlaybackSession(null);
      setResumePositionMs(0);
      if (saved && accessToken) {
        const started = await startKkphimPlayback(accessToken, movie.id, {
          episodeKey: episode.slug,
          episodeName: episode.name,
        });
        if (currentOwner.current !== requestedBy) return;
        if (started.data) {
          setPlaybackSession({
            sessionId: started.data.sessionId,
            positionMs: started.data.positionMs,
          });
          setResumePositionMs(started.data.positionMs);
        } else {
          setFeedback(started.error ?? "Progress could not be loaded for this episode.");
        }
      }
      setServerIndex(next.serverIndex);
      setSelection(next);
      playerAnchor.current?.scrollIntoView({ block: "start" });
      playerAnchor.current?.focus({ preventScroll: true });
    },
    [accessToken, localPlayback, movie, ownerId, saved],
  );

  useEffect(() => {
    if (!resumeRequested || !libraryLoaded || !saved?.progress || resumeStarted.current) return;
    resumeStarted.current = true;
    const target = findKkphimEpisode(movie.servers, saved.progress.episodeKey);
    if (!target) {
      setFeedback("Tập đã lưu hiện chưa có nguồn phát. Phim vẫn được giữ trong thư viện.");
      return;
    }
    void playEpisode(target);
  }, [movie.servers, playEpisode, resumeRequested, libraryLoaded, saved]);

  async function toggleSaved() {
    if (!accessToken || !ownerId) {
      openAuthModal();
      return;
    }
    setSaving(true);
    setFeedback("");
    if (saved) {
      const result = await removeKkphimMovie(accessToken, movie.id);
      if (result.data?.saved === false)
        setLibrarySnapshot({ ownerId, movieId: movie.id, loaded: true });
      else setFeedback(result.error ?? "Could not remove this movie from your library.");
    } else {
      const result = await saveKkphimMovie(accessToken, movie.id, {
        slug: movie.slug,
        title: movie.title,
        posterUrl: poster,
      });
      if (result.data)
        setLibrarySnapshot({ ownerId, movieId: movie.id, loaded: true, item: result.data });
      else setFeedback(result.error ?? "Could not save this movie.");
    }
    setSaving(false);
  }

  const registerFlush = useCallback((flush: () => Promise<void>) => {
    flushPlayback.current = flush;
  }, []);

  function playFirstEpisode() {
    if (first) void playEpisode(first);
  }

  function playSelectedEpisode(next: KkphimSelection) {
    void playEpisode(next);
  }

  function closeEpisode() {
    void flushPlayback.current();
    setSelection(null);
    setPlaybackSession(null);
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
            accessToken={accessToken}
            playbackSessionId={playbackSession?.sessionId ?? null}
            resumePositionMs={resumePositionMs}
            onFlushReady={registerFlush}
            onClose={closeEpisode}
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
          <div className="mt-6 flex flex-wrap items-center gap-3">
            {first && (
              <button type="button" className="button-primary" onClick={playFirstEpisode}>
                Xem phim
              </button>
            )}
            <button
              type="button"
              className="button-secondary"
              aria-pressed={Boolean(saved)}
              disabled={authLoading || saving || !libraryLoaded}
              onClick={() => void toggleSaved()}
            >
              {saving ? (
                <LoaderCircle size={17} className="animate-spin" />
              ) : saved ? (
                <Check size={17} />
              ) : (
                <Plus size={17} />
              )}
              {saved ? "Đã lưu" : "Lưu phim"}
            </button>
          </div>
          {feedback && (
            <p role="alert" className="mt-4 flex items-center gap-2 text-sm text-sf-text-secondary">
              <CircleAlert size={16} /> {feedback}
            </p>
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
                    if (next) playSelectedEpisode(next);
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
                onClick={() => playSelectedEpisode({ serverIndex, episodeIndex })}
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

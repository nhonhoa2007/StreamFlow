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
  const intentId = useRef(0);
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
    intentId.current += 1;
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
        setFeedback(result.error ?? "Chưa tải được phim KKPhim đã lưu.");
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
      const intent = ++intentId.current;
      await flushPlayback.current();
      if (intent !== intentId.current || currentOwner.current !== requestedBy) return;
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
        if (intent !== intentId.current || currentOwner.current !== requestedBy) return;
        if (started.data) {
          setPlaybackSession({
            sessionId: started.data.sessionId,
            positionMs: started.data.positionMs,
          });
          setResumePositionMs(started.data.positionMs);
        } else {
          setFeedback(started.error ?? "Chưa tải được tiến độ của tập phim này.");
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
      else setFeedback(result.error ?? "Chưa bỏ lưu được phim này.");
    } else {
      const result = await saveKkphimMovie(accessToken, movie.id, {
        slug: movie.slug,
        title: movie.title,
        posterUrl: poster,
      });
      if (result.data)
        setLibrarySnapshot({ ownerId, movieId: movie.id, loaded: true, item: result.data });
      else setFeedback(result.error ?? "Chưa lưu được phim này.");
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
    intentId.current += 1;
    void flushPlayback.current();
    setSelection(null);
    setPlaybackSession(null);
  }

  return (
    <div className="provider-details" lang="vi">
      <Link href="/kkphim" className="detail-back">
        ← Trở về khám phá KKPhim
      </Link>
      <div ref={playerAnchor} tabIndex={-1} className="detail-player-anchor">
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
      <section className="cinematic-feature detail-feature">
        <MediaArtwork
          title={movie.title}
          type="VIDEO"
          imageUrl={movie.thumbnailUrl ?? poster}
          variant="hero"
          className="feature-art"
          priority
        />
        <div className="feature-scrim" />
        <div className="feature-copy">
          <p className="feature-kicker">
            Phim KKPhim{movie.originalTitle ? ` / ${movie.originalTitle}` : ""}
          </p>
          <h1>{movie.title}</h1>
          <p className="feature-metadata">
            {[movie.year, movie.duration, movie.language, movie.quality]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <p className="feature-description line-clamp-3">
            {movie.description || "Nội dung phim đang được cập nhật."}
          </p>
          <div className="feature-actions">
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
                <LoaderCircle aria-hidden="true" size={24} className="animate-spin" />
              ) : saved ? (
                <Check aria-hidden="true" size={24} />
              ) : (
                <Plus aria-hidden="true" size={24} />
              )}
              {saved ? "Đã lưu" : "Lưu phim"}
            </button>
          </div>
          {feedback && (
            <p role="alert" className="flex items-start gap-2 text-sm text-sf-text-secondary">
              <CircleAlert aria-hidden="true" size={18} className="shrink-0" />
              {feedback}
            </p>
          )}
        </div>
      </section>
      <div className="page-content detail-columns">
        <section aria-labelledby="kkphim-synopsis-title" className="detail-synopsis">
          <h2 id="kkphim-synopsis-title" className="section-title">
            Về bộ phim
          </h2>
          <p>{movie.description || "Nội dung phim đang được cập nhật."}</p>
          <dl>
            {[
              ["Đạo diễn", movie.directors],
              ["Diễn viên", movie.actors],
              ["Thể loại", movie.categories],
              ["Quốc gia", movie.countries],
            ].map(
              ([label, values]) =>
                Array.isArray(values) &&
                values.length > 0 && (
                  <div key={String(label)}>
                    <dt>{label}</dt>
                    <dd>{values.join(", ")}</dd>
                  </div>
                ),
            )}
          </dl>
        </section>
        <section className="episode-panel" aria-labelledby="kkphim-episodes-title">
          <h2 className="section-title">Chọn nguồn phát</h2>
          {movie.servers.length > 0 && (
            <label className="source-picker">
              Máy chủ
              <select
                aria-label="Chọn máy chủ phim"
                value={serverIndex}
                onChange={(event) => {
                  const index = Number(event.target.value);
                  setServerIndex(index);
                  if (selection) {
                    const next = selectKkphimServer(movie.servers, index, activeEpisode?.slug);
                    if (next) playSelectedEpisode(next);
                    else closeEpisode();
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
          <h3 id="kkphim-episodes-title" className="text-sm font-medium text-sf-text-secondary">
            Danh sách tập
          </h3>
          {!first ? (
            <p className="text-sm text-sf-text-muted">
              Phim chưa có tập phát được. Vui lòng quay lại sau.
            </p>
          ) : (
            <div className="episode-list">
              {movie.servers[serverIndex]?.episodes.map((episode, episodeIndex) => (
                <button
                  key={`${episode.slug}-${episodeIndex}`}
                  type="button"
                  className="pill disabled:opacity-40"
                  disabled={!isPlayableEpisode(episode)}
                  aria-label={`Xem tập ${episode.name}`}
                  aria-pressed={
                    selection?.serverIndex === serverIndex &&
                    selection.episodeIndex === episodeIndex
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
          <p className="text-xs text-sf-text-muted">
            Lưu phim và đăng nhập để đồng bộ tiến độ của bạn.
          </p>
        </section>
      </div>
    </div>
  );
}

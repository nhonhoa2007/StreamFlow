"use client";

import { ChevronDown, ListMusic, Loader2, RotateCcw, SkipForward, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "../lib/auth-context";
import { attachHlsPlayback } from "../lib/hls-playback";
import { fetchPlaybackManifest, updatePlaybackProgress } from "../lib/media-api";
import { usePlayback } from "../lib/playback-context";
import { ProgressSync } from "../lib/progress-sync";
import { useDialogFocus } from "../lib/use-dialog-focus";
import { WatchTimeAccumulator } from "../lib/watch-time";
import { MediaArtwork } from "./media-artwork";
import { MediaControls } from "./media-controls";
import { formatMediaDuration } from "./media-primitives";

export function PlayerShell() {
  const playback = usePlayback();
  const { state, mediaRef, dispatch, flushRef } = playback;
  const { user, accessToken } = useAuth();
  const ownerId = user?.id ?? null;
  const dialogRef = useRef<HTMLDialogElement>(null);
  useDialogFocus(dialogRef);
  const latest = useRef({ playback, accessToken, ownerId });
  latest.current = { playback, accessToken, ownerId };
  const hlsRef = useRef<ReturnType<typeof attachHlsPlayback> | null>(null);
  const [levels, setLevels] = useState<{ id: number; label: string }[]>([]);
  const [quality, setQuality] = useState(-1);
  const [buffering, setBuffering] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [subtitleUrl, setSubtitleUrl] = useState<string | undefined>();
  const lastSave = useRef(0);
  const sync = useRef<{ ownerId: string; sessionId: string; tracker: ProgressSync } | null>(null);
  const loaded = useRef(false);
  const watchTime = useRef(new WatchTimeAccumulator());

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset progress tracker whenever account changes.
  useEffect(() => {
    sync.current = null;
    watchTime.current.reset();
  }, [ownerId]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (state.currentItem && state.expanded && !dialog.open) dialog.showModal();
    else if ((!state.currentItem || !state.expanded) && dialog.open) dialog.close();
  }, [state.currentItem, state.expanded]);

  const mediaId = state.currentItem?.id;
  const revision = state.revision;
  const playbackRequestId = state.requestId;
  const sessionPending = state.sessionPending;
  const manifest = useRef<{
    revision: number;
    requestId: number;
    result: ReturnType<typeof fetchPlaybackManifest>;
  } | null>(null);
  useEffect(() => {
    if (!mediaId) return;
    const controller = new AbortController();
    manifest.current = {
      revision,
      requestId: playbackRequestId,
      result: fetchPlaybackManifest(mediaId, undefined, controller.signal),
    };
    return () => {
      controller.abort();
      manifest.current = null;
    };
  }, [mediaId, revision, playbackRequestId]);

  useEffect(() => {
    const video = mediaRef.current;
    const pendingManifest = manifest.current;
    if (
      !mediaId ||
      !video ||
      sessionPending ||
      pendingManifest?.revision !== revision ||
      pendingManifest.requestId !== playbackRequestId
    )
      return;
    let cancelled = false;
    loaded.current = false;
    lastSave.current = 0;
    watchTime.current.reset();
    setQuality(-1);
    setLevels([]);
    setBuffering(true);
    setSubtitleUrl(undefined);
    const fail = () => {
      if (cancelled) return;
      setBuffering(false);
      dispatch({
        type: "ERROR",
        mediaId,
        error: "Không thể phát nội dung này. Kiểm tra kết nối rồi thử lại.",
      });
    };
    pendingManifest.result
      .then((result) => {
        if (
          cancelled ||
          latest.current.playback.state.revision !== revision ||
          latest.current.playback.state.requestId !== playbackRequestId
        )
          return;
        if (!result.data) {
          fail();
          return;
        }
        const source = result.data.masterPlaylistUrl ?? result.data.sourceUrl;
        setSubtitleUrl(result.data.subtitleUrl);
        if (!source) {
          fail();
          return;
        }
        if (result.data.masterPlaylistUrl || source.includes(".m3u8")) {
          hlsRef.current = attachHlsPlayback(video, source, {
            maxBufferLength: 30,
            onError: fail,
            onLevels: setLevels,
          });
        } else {
          video.src = source;
          video.load();
        }
      })
      .catch(fail);
    return () => {
      cancelled = true;
      loaded.current = false;
      hlsRef.current?.dispose();
      hlsRef.current = null;
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [mediaId, revision, mediaRef, dispatch, sessionPending, playbackRequestId]);

  function saveProgress(force = false) {
    const { state: current } = latest.current.playback;
    const token = latest.current.accessToken;
    const currentOwnerId = latest.current.ownerId;
    const video = mediaRef.current;
    if (!video || !loaded.current || !current.currentItem) return;
    const positionMs = Math.floor(video.currentTime * 1000);
    dispatch({ type: "PROGRESS", positionMs });
    if (
      !token ||
      !currentOwnerId ||
      !current.sessionId ||
      (!force && Date.now() - lastSave.current < 10000)
    )
      return;
    lastSave.current = Date.now();
    const sessionId = current.sessionId;
    if (sync.current?.sessionId !== sessionId || sync.current?.ownerId !== currentOwnerId) {
      sync.current = {
        ownerId: currentOwnerId,
        sessionId,
        tracker: new ProgressSync(
          (payload) => updatePlaybackProgress(token, sessionId, payload),
          () => {
            if (
              latest.current.ownerId === currentOwnerId &&
              latest.current.playback.state.sessionId === sessionId
            )
              latest.current.playback.setNotice(
                "Your progress couldn't be synced. Playback will continue.",
              );
          },
        ),
      };
    }
    const watchedMs = watchTime.current.take(performance.now());
    void sync.current.tracker.push(positionMs, watchedMs);
  }

  useEffect(() => {
    flushRef.current = () => saveProgress(true);
    return () => {
      flushRef.current = null;
    };
  });

  const item = state.currentItem;
  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="player-title"
      onCancel={(event) => {
        event.preventDefault();
        dispatch({ type: "EXPAND", expanded: false });
      }}
      className="player-dialog"
    >
      <div className="player-window">
        <div className="player-header">
          <div className="min-w-0">
            <p className="text-xs text-sf-text-muted">Đang phát</p>
            <h2 id="player-title" className="break-words text-xl font-semibold">
              {item?.title ?? "Trình phát StreamFlow"}
            </h2>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              aria-label="Thu nhỏ trình phát"
              title="Tiếp tục phát khi thu nhỏ"
              onClick={() => dispatch({ type: "EXPAND", expanded: false })}
              className="icon-button"
            >
              <ChevronDown aria-hidden="true" size={24} />
            </button>
            <button
              type="button"
              aria-label="Dừng phát"
              onClick={() => {
                saveProgress(true);
                playback.close();
              }}
              className="icon-button"
            >
              <X aria-hidden="true" size={24} />
            </button>
          </div>
        </div>
        <div className="player-layout">
          <div className="player-primary">
            <div className="player-media" data-audio={item?.type === "AUDIO"}>
              {item?.type === "AUDIO" && (
                <MediaArtwork
                  title={item.title}
                  type="AUDIO"
                  variant="square"
                  className="player-audio-art"
                />
              )}
              {/* biome-ignore lint/a11y/useMediaCaption: captions are rendered when the manifest provides a subtitle URL. */}
              <video
                key={`${mediaId ?? "empty"}:${playbackRequestId}`}
                ref={mediaRef}
                controls
                playsInline
                preload="metadata"
                aria-label={item?.title ? `Đang phát: ${item.title}` : "Phát media"}
                className={item?.type === "AUDIO" ? "player-audio-element" : "player-video"}
                onLoadedMetadata={() => {
                  const video = mediaRef.current;
                  if (!video) return;
                  loaded.current = true;
                  video.playbackRate = playbackRate;
                  const position = latest.current.playback.state.positionMs;
                  if (position > 0) video.currentTime = position / 1000;
                  void video.play().catch(() => dispatch({ type: "STATUS", status: "paused" }));
                }}
                onPlaying={() => {
                  setBuffering(false);
                  watchTime.current.start(performance.now());
                  dispatch({ type: "STATUS", status: "playing" });
                  if (item) playback.reportPlaying(item.id, state.requestId, state.sessionId);
                }}
                onWaiting={() => {
                  watchTime.current.stop(performance.now());
                  setBuffering(true);
                }}
                onSeeking={() => watchTime.current.stop(performance.now())}
                onSeeked={() => {
                  const video = mediaRef.current;
                  if (video && !video.paused && video.readyState >= 3) {
                    watchTime.current.start(performance.now());
                  }
                }}
                onEmptied={() => watchTime.current.stop(performance.now())}
                onCanPlay={() => setBuffering(false)}
                onPause={() => {
                  watchTime.current.stop(performance.now());
                  if (loaded.current && latest.current.playback.state.status !== "error") {
                    dispatch({ type: "STATUS", status: "paused" });
                    saveProgress(true);
                  }
                }}
                onTimeUpdate={() => saveProgress()}
                onEnded={() => {
                  watchTime.current.stop(performance.now());
                  latest.current.playback.playNext();
                }}
                onError={() => {
                  if (item)
                    dispatch({
                      type: "ERROR",
                      mediaId: item.id,
                      error: "Nội dung hiện chưa phát được. Vui lòng thử lại.",
                    });
                }}
              >
                {subtitleUrl && (
                  <track kind="captions" src={subtitleUrl} label="Phụ đề" srcLang="en" />
                )}
              </video>
              <MediaControls
                mediaRef={mediaRef}
                mediaKey={`${mediaId}:${playbackRequestId}`}
                onNext={playback.playNext}
                hasNext={state.queue.length > 0}
                captionsAvailable={Boolean(subtitleUrl)}
              />
              {buffering && state.status !== "error" && (
                <output className="player-buffering">
                  <span>
                    <Loader2 aria-hidden="true" size={20} className="animate-spin" />
                    Đang chuẩn bị nội dung…
                  </span>
                </output>
              )}
              {state.status === "error" && (
                <div role="alert" className="player-error">
                  <p>{state.error}</p>
                  <button type="button" onClick={playback.retry} className="button-primary">
                    <RotateCcw aria-hidden="true" size={20} />
                    Thử lại
                  </button>
                </div>
              )}
            </div>
            <div className="player-options">
              <span className="text-xs text-sf-text-muted">
                {item?.type === "AUDIO" ? "Audio" : "Video"}
              </span>
              <label>
                <span>Tốc độ</span>
                <select
                  aria-label="Tốc độ phát"
                  value={playbackRate}
                  onChange={(event) => {
                    const rate = Number(event.target.value);
                    setPlaybackRate(rate);
                    if (mediaRef.current) mediaRef.current.playbackRate = rate;
                  }}
                >
                  {[0.5, 0.75, 1, 1.25, 1.5, 2].map((rate) => (
                    <option key={rate} value={rate}>
                      {rate}×
                    </option>
                  ))}
                </select>
              </label>
              {levels.length > 0 && (
                <label>
                  <span>Chất lượng</span>
                  <select
                    aria-label="Chất lượng phát"
                    value={quality}
                    onChange={(event) => {
                      const level = Number(event.target.value);
                      setQuality(level);
                      hlsRef.current?.setQuality(level);
                    }}
                  >
                    <option value={-1}>Tự động</option>
                    {levels.map((level) => (
                      <option key={level.id} value={level.id}>
                        {level.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            {playback.notice && <output className="player-notice">{playback.notice}</output>}
          </div>
          <aside aria-label="Xem tiếp theo" className="player-queue">
            <div className="section-heading">
              <h3 className="section-title">Xem tiếp theo</h3>
              <ListMusic aria-hidden="true" size={24} />
            </div>
            {state.queue.length ? (
              <>
                <button type="button" onClick={playback.playNext} className="button-secondary">
                  <SkipForward aria-hidden="true" size={20} />
                  Phát tiếp theo
                </button>
                <ul>
                  {state.queue.map((queued) => (
                    <li key={queued.id}>
                      <button
                        type="button"
                        onClick={() => void playback.play(queued)}
                        className="queue-track"
                      >
                        <MediaArtwork
                          mediaId={queued.id}
                          title={queued.title}
                          type={queued.type}
                          className="queue-art"
                        />
                        <span className="min-w-0">
                          <span className="block break-words text-sm font-semibold">
                            {queued.title}
                          </span>
                          <span className="mt-2 block text-xs text-sf-text-muted">
                            {queued.durationMs
                              ? formatMediaDuration(queued.durationMs)
                              : queued.type === "AUDIO"
                                ? "Audio"
                                : "Phim"}
                          </span>
                        </span>
                      </button>
                      <button
                        type="button"
                        aria-label={`Bỏ ${queued.title} khỏi hàng đợi`}
                        onClick={() => playback.removeFromQueue(queued.id)}
                        className="icon-button"
                      >
                        <X aria-hidden="true" size={20} />
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="text-sm leading-6 text-sf-text-muted">
                Hàng đợi đang trống. Thêm nội dung từ trang chi tiết để tiếp tục khám phá.
              </p>
            )}
            {state.status === "error" && (
              <div className="surface-note">
                <h4 className="font-semibold">Nội dung không phát?</h4>
                <p className="mt-3">
                  Kiểm tra kết nối rồi thử tải lại. Nội dung đã lưu vẫn ở trong thư viện.
                </p>
              </div>
            )}
          </aside>
        </div>
      </div>
    </dialog>
  );
}

"use client";
import { Maximize2, Pause, Play, SkipForward, X } from "lucide-react";
import { type RefObject, useEffect, useRef } from "react";
import { usePlayback } from "../lib/playback-context";
import { MediaArtwork } from "./media-artwork";
import { MediaControls, formatPlaybackTime } from "./media-controls";
export function MiniPlayer() {
  const { state, dispatch, close, togglePlayback, playNext, mediaRef } = usePlayback();
  const item = state.currentItem;
  const title = useRef<HTMLButtonElement>(null);
  const expand = useRef<HTMLButtonElement>(null);
  const opener = useRef<RefObject<HTMLButtonElement | null> | null>(null);
  function openPlayer(button: RefObject<HTMLButtonElement | null>) {
    opener.current = button;
    dispatch({ type: "EXPAND", expanded: true });
  }
  useEffect(() => {
    if (!item) opener.current = null;
    if (state.expanded || !opener.current) return;
    // The original opener unmounts on expansion. Wait for PlayerShell to close its dialog.
    const frame = requestAnimationFrame(() => {
      if (document.activeElement === document.body) {
        const button = opener.current?.current;
        (button?.getClientRects().length ? button : title.current)?.focus({ preventScroll: true });
      }
      opener.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [state.expanded, item]);
  if (!item || state.expanded) return null;
  return (
    <aside aria-label="Trình phát thu nhỏ" className="mini-player">
      <div className="mini-player-title">
        <MediaArtwork
          mediaId={item.id}
          title={item.title}
          type={item.type}
          className="mini-player-art"
        />
        <span className="min-w-0">
          <button
            type="button"
            aria-label={`Mở trình phát ${item.title}`}
            ref={title}
            onClick={() => openPlayer(title)}
            className="block w-full truncate text-left text-sm font-semibold after:absolute after:inset-0"
          >
            {item.title}
          </button>
          <span className="text-xs text-sf-text-muted">
            {state.status === "error"
              ? "Chưa phát được nội dung"
              : `${item.type === "AUDIO" ? "Audio" : "Phim"} · ${formatPlaybackTime(state.positionMs / 1000)}`}
          </span>
        </span>
      </div>
      <div className="mini-desktop-controls">
        <MediaControls
          mediaRef={mediaRef}
          mediaKey={`${item.id}:${state.requestId}`}
          compact
          onNext={playNext}
          hasNext={state.queue.length > 0}
        />
      </div>
      <div className="mini-mobile-controls">
        <button
          type="button"
          onClick={togglePlayback}
          aria-label={state.status === "playing" ? "Tạm dừng" : "Phát"}
          className="icon-button"
        >
          {state.status === "playing" ? (
            <Pause aria-hidden="true" size={24} />
          ) : (
            <Play aria-hidden="true" size={24} />
          )}
        </button>
        <button
          type="button"
          onClick={playNext}
          disabled={!state.queue.length}
          aria-label="Phát tiếp theo"
          className="icon-button disabled:opacity-30"
        >
          <SkipForward aria-hidden="true" size={24} />
        </button>
      </div>
      <button
        type="button"
        aria-label="Mở trình phát"
        ref={expand}
        onClick={() => openPlayer(expand)}
        className="icon-button mini-expand"
      >
        <Maximize2 aria-hidden="true" size={20} />
      </button>
      <button type="button" onClick={close} aria-label="Dừng phát" className="icon-button">
        <X aria-hidden="true" size={24} />
      </button>
    </aside>
  );
}

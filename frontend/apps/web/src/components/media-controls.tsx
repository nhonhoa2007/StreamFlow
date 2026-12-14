"use client";

import {
  Captions,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  SkipForward,
  Volume2,
  VolumeX,
} from "lucide-react";
import { type RefObject, useEffect, useState } from "react";

export function formatPlaybackTime(value: number): string {
  const seconds = Math.floor(Number.isFinite(value) ? Math.max(0, value) : 0);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = String(seconds % 60).padStart(2, "0");
  return hours
    ? `${hours}:${String(minutes).padStart(2, "0")}:${remainder}`
    : `${String(minutes).padStart(2, "0")}:${remainder}`;
}
export function seekMedia(media: { currentTime: number; duration: number }, seconds: number) {
  if (!Number.isFinite(media.duration) || media.duration <= 0 || !Number.isFinite(seconds)) return;
  media.currentTime = Math.max(0, Math.min(media.duration, seconds));
}
export function setMediaVolume(media: { volume: number; muted: boolean }, volume: number) {
  if (!Number.isFinite(volume)) return;
  media.volume = Math.max(0, Math.min(1, volume));
  if (media.volume > 0) media.muted = false;
}
function captionTracks(tracks: ArrayLike<{ mode: string; kind?: string }>) {
  return Array.from(tracks).filter(
    (track) => !track.kind || track.kind === "captions" || track.kind === "subtitles",
  );
}
export function toggleMediaCaptions(tracks: ArrayLike<{ mode: string; kind?: string }>) {
  const captions = captionTracks(tracks);
  const visible = captions.some((track) => track.mode === "showing");
  captions.forEach((track, index) => {
    track.mode = !visible && index === 0 ? "showing" : "disabled";
  });
}
function readMedia(media: HTMLVideoElement | null) {
  return {
    duration: media && Number.isFinite(media.duration) ? media.duration : 0,
    position: media && Number.isFinite(media.currentTime) ? media.currentTime : 0,
    paused: media?.paused ?? true,
    volume: media?.volume ?? 1,
    muted: media?.muted ?? false,
    captions: media
      ? captionTracks(media.textTracks).some((track) => track.mode === "showing")
      : false,
    hasCaptions: media ? captionTracks(media.textTracks).length > 0 : false,
  };
}

export function MediaControls({
  mediaRef,
  mediaKey,
  onNext,
  hasNext = false,
  captionsAvailable = false,
  compact = false,
}: {
  mediaRef: RefObject<HTMLVideoElement | null>;
  mediaKey: string;
  onNext?: () => void;
  hasNext?: boolean;
  captionsAvailable?: boolean;
  compact?: boolean;
}) {
  const [snapshot, setSnapshot] = useState(() => readMedia(mediaRef.current));
  const [error, setError] = useState("");
  const [fullscreen, setFullscreen] = useState(false);
  const [enhanced, setEnhanced] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new playback request replaces the element behind this stable ref.
  useEffect(() => {
    const media = mediaRef.current;
    if (!media) return;
    const sync = () => setSnapshot(readMedia(media));
    const events = [
      "loadedmetadata",
      "durationchange",
      "timeupdate",
      "playing",
      "pause",
      "ended",
      "volumechange",
      "emptied",
    ];
    for (const event of events) media.addEventListener(event, sync);
    const trackEvents = ["change", "addtrack", "removetrack"];
    for (const event of trackEvents) media.textTracks?.addEventListener(event, sync);
    const container = media.parentElement;
    const syncFullscreen = () => setFullscreen(document.fullscreenElement === container);
    const exitOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || document.fullscreenElement !== container) return;
      event.preventDefault();
      void document.exitFullscreen().catch(() => setError("Chưa thoát được toàn màn hình."));
    };
    if (!compact && container) {
      syncFullscreen();
      document.addEventListener("fullscreenchange", syncFullscreen);
      document.addEventListener("keydown", exitOnEscape);
    }
    const controls = media.controls;
    if (!compact) media.controls = false;
    sync();
    setEnhanced(true);
    setError("");
    return () => {
      for (const event of events) media.removeEventListener(event, sync);
      for (const event of trackEvents) media.textTracks?.removeEventListener(event, sync);
      if (!compact) {
        media.controls = controls;
        document.removeEventListener("fullscreenchange", syncFullscreen);
        document.removeEventListener("keydown", exitOnEscape);
      }
    };
  }, [mediaRef, mediaKey, compact]);
  async function togglePlayback() {
    const media = mediaRef.current;
    if (!media) return;
    if (!media.paused) media.pause();
    else {
      try {
        await media.play();
        setError("");
      } catch {
        setError("Chưa thể phát. Hãy thử lại.");
      }
    }
  }
  const progress =
    snapshot.duration > 0
      ? Math.min(100, Math.max(0, (snapshot.position / snapshot.duration) * 100))
      : 0;
  return (
    <div className={`media-controls ${compact ? "media-controls-compact" : ""}`} hidden={!enhanced}>
      <input
        type="range"
        aria-label="Vị trí phát"
        min={0}
        max={snapshot.duration || 1}
        step={0.1}
        value={Math.min(snapshot.position, snapshot.duration || 1)}
        disabled={!snapshot.duration}
        onChange={(event) => {
          const media = mediaRef.current;
          if (media) seekMedia(media, Number(event.target.value));
        }}
        style={{
          backgroundImage: `linear-gradient(to right, var(--color-sf-accent) ${progress}%, #444 ${progress}%)`,
        }}
        className="media-seek"
      />
      <div className="media-controls-row">
        <button
          type="button"
          className="icon-button"
          aria-label={snapshot.paused ? "Phát" : "Tạm dừng"}
          onClick={() => void togglePlayback()}
        >
          {snapshot.paused ? (
            <Play aria-hidden="true" size={24} />
          ) : (
            <Pause aria-hidden="true" size={24} />
          )}
        </button>
        {onNext && (
          <button
            type="button"
            className="icon-button"
            aria-label="Phát tiếp theo"
            disabled={!hasNext}
            onClick={onNext}
          >
            <SkipForward aria-hidden="true" size={24} />
          </button>
        )}
        <button
          type="button"
          className="icon-button"
          aria-label={snapshot.muted ? "Bật âm thanh" : "Tắt âm thanh"}
          aria-pressed={snapshot.muted}
          onClick={() => {
            if (mediaRef.current) mediaRef.current.muted = !mediaRef.current.muted;
          }}
        >
          {snapshot.muted || snapshot.volume === 0 ? (
            <VolumeX aria-hidden="true" size={24} />
          ) : (
            <Volume2 aria-hidden="true" size={24} />
          )}
        </button>
        <input
          aria-label="Âm lượng"
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={snapshot.muted ? 0 : snapshot.volume}
          onChange={(event) => {
            if (mediaRef.current) setMediaVolume(mediaRef.current, Number(event.target.value));
          }}
          className="media-volume"
        />
        <span className="media-time">
          {formatPlaybackTime(snapshot.position)} / {formatPlaybackTime(snapshot.duration)}
        </span>
        {(captionsAvailable || snapshot.hasCaptions) && (
          <button
            type="button"
            className="icon-button"
            aria-label="Phụ đề"
            aria-pressed={snapshot.captions}
            onClick={() => {
              if (mediaRef.current) toggleMediaCaptions(mediaRef.current.textTracks);
            }}
          >
            <Captions aria-hidden="true" size={24} />
          </button>
        )}
        {!compact && (
          <button
            type="button"
            className="icon-button"
            aria-label={fullscreen ? "Thoát toàn màn hình" : "Toàn màn hình"}
            onClick={async () => {
              const container = mediaRef.current?.parentElement;
              if (!container?.requestFullscreen) {
                setError("Trình duyệt chưa hỗ trợ toàn màn hình.");
                return;
              }
              try {
                if (document.fullscreenElement === container) await document.exitFullscreen();
                else await container.requestFullscreen();
                setError("");
              } catch {
                setError("Chưa mở được toàn màn hình.");
              }
            }}
          >
            {fullscreen ? (
              <Minimize2 aria-hidden="true" size={24} />
            ) : (
              <Maximize2 aria-hidden="true" size={24} />
            )}
          </button>
        )}
      </div>
      {error && <output className="block px-3 text-xs text-sf-text-secondary">{error}</output>}
    </div>
  );
}

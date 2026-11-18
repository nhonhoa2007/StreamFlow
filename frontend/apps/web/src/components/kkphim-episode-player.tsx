"use client";
import type { KkphimEpisode } from "@streamflow/contracts";
import { useEffect, useRef, useState } from "react";
import { attachKkphimStream } from "../lib/kkphim-stream";

export function KkphimEpisodePlayer({
  episode,
  title,
  serverName,
  onClose,
}: {
  episode: KkphimEpisode;
  title: string;
  serverName: string;
  onClose: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [mode, setMode] = useState<"stream" | "embed">(episode.streamUrl ? "stream" : "embed");
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);

  // biome-ignore lint/correctness/useExhaustiveDependencies: A retry must replace the stream even when its URL is unchanged.
  useEffect(() => {
    setError(false);
    setLoading(true);
    const video = videoRef.current;
    if (mode !== "stream" || !video || !episode.streamUrl) return;
    return attachKkphimStream(video, episode.streamUrl, () => {
      setError(true);
      setLoading(false);
    });
  }, [mode, episode.streamUrl, attempt]);

  return (
    <section
      aria-label={`Đang xem ${title}, tập ${episode.name}`}
      className="mb-8 overflow-hidden rounded-lg border border-white/15 bg-sf-surface"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div>
          <p className="eyebrow">Đang xem · {serverName}</p>
          <h2 className="font-semibold">
            {title} · Tập {episode.name}
          </h2>
        </div>
        <button type="button" className="button-secondary" onClick={onClose}>
          Dừng xem
        </button>
      </div>
      <div className="relative aspect-video bg-black">
        {mode === "embed" && episode.embedUrl ? (
          <iframe
            key={attempt}
            src={episode.embedUrl}
            title={`${title} — Tập ${episode.name}`}
            allow="autoplay; fullscreen; picture-in-picture"
            allowFullScreen
            sandbox="allow-scripts allow-same-origin allow-presentation"
            referrerPolicy="no-referrer"
            className="h-full w-full border-0"
            onLoad={() => setLoading(false)}
            onError={() => {
              setError(true);
              setLoading(false);
            }}
          />
        ) : (
          <>
            {/* biome-ignore lint/a11y/useMediaCaption: KKPhim supplies subtitles within the selected server stream. */}
            <video
              ref={videoRef}
              controls
              playsInline
              preload="metadata"
              className="h-full w-full"
              aria-label={`${title} — Tập ${episode.name}`}
              onLoadedMetadata={() => {
                setLoading(false);
                void videoRef.current?.play().catch(() => {});
              }}
              onPlaying={() => setLoading(false)}
              onWaiting={() => setLoading(true)}
              onCanPlay={() => setLoading(false)}
              onError={() => {
                setError(true);
                setLoading(false);
              }}
            />
          </>
        )}
        {loading && !error && (
          <output className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/40 text-sm">
            Đang tải tập phim…
          </output>
        )}
        {error && (
          <div
            role="alert"
            className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-black/90 p-4 text-center"
          >
            <p className="text-sm text-sf-text-secondary">
              Không thể phát tập này. Thử lại hoặc chọn máy chủ khác.
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              <button
                type="button"
                className="button-primary"
                onClick={() => setAttempt((value) => value + 1)}
              >
                Thử lại
              </button>
              {mode === "stream" && episode.embedUrl && (
                <button type="button" className="button-secondary" onClick={() => setMode("embed")}>
                  Dùng trình phát dự phòng
                </button>
              )}
            </div>
          </div>
        )}
      </div>
      {mode === "embed" && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs text-sf-text-muted">
          <span>Trình phát dự phòng</span>
          <button
            type="button"
            className="button-secondary"
            onClick={() => {
              setError(false);
              setLoading(true);
              setAttempt((value) => value + 1);
            }}
          >
            Tải lại trình phát
          </button>
        </div>
      )}
    </section>
  );
}

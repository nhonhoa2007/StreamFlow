"use client";

import type { PreviewResponse } from "@streamflow/contracts";
import { Play } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { attachHlsPlayback, previewRenewalDelay } from "../lib/hls-playback";
import { issueMyPreview } from "../lib/submissions-api";
import { ModerationNotice } from "./moderation-ui";

type Position = { time: number; playing: boolean };

export function PrivatePreview({ token, id }: { token: string; id: string }) {
  const [preview, setPreview] = useState<PreviewResponse>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const audio = useRef<HTMLAudioElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const tokenRef = useRef(token);
  const pending = useRef<AbortController>(null);
  const resume = useRef<Position>({ time: 0, playing: false });
  const autoRecovered = useRef(false);

  useEffect(() => {
    tokenRef.current = token;
  }, [token]);
  useEffect(() => () => pending.current?.abort(), []);

  const renew = useCallback(
    async (background = false) => {
      if (pending.current) return;
      const controller = new AbortController();
      pending.current = controller;
      if (!background) setLoading(true);
      const result = await issueMyPreview(
        { token: tokenRef.current, signal: controller.signal },
        id,
      );
      pending.current = null;
      if (controller.signal.aborted) return;
      if (result.data) {
        const element = audio.current ?? video.current;
        if (element && element.readyState > 0) {
          resume.current = {
            time: element.currentTime,
            playing: !element.paused && !element.ended,
          };
        }
        setPreview(result.data);
        setError("");
        setRetryCount(0);
      } else {
        setError(result.error);
        if (background) setRetryCount((count) => count + 1);
      }
      setLoading(false);
    },
    [id],
  );

  useEffect(() => {
    if (!preview) return;
    const delay = retryCount
      ? Math.min(4000 * retryCount, 30_000)
      : previewRenewalDelay(preview.expiresAt);
    const timer = window.setTimeout(() => void renew(true), delay);
    return () => window.clearTimeout(timer);
  }, [preview, renew, retryCount]);

  const manifest = preview?.manifest;
  const source = manifest?.masterPlaylistUrl;
  const expiresAt = preview?.expiresAt;
  useEffect(() => {
    const element = audio.current ?? video.current;
    if (!element || !source || !expiresAt) return;
    const position = resume.current;
    function restorePosition() {
      if (!element) return;
      const duration = element.duration;
      const offset = Number.isFinite(duration) ? Math.min(position.time, duration) : position.time;
      if (offset > 0) element.currentTime = offset;
      if (position.playing) void element.play().catch(() => undefined);
    }
    function fail(status?: number) {
      if (
        !autoRecovered.current &&
        (status === 401 ||
          status === 403 ||
          status === 410 ||
          Date.now() >= Date.parse(expiresAt ?? ""))
      ) {
        autoRecovered.current = true;
        void renew(true);
      } else setError("Preview playback failed. Try opening it again.");
    }
    const onPlaying = () => {
      autoRecovered.current = false;
      setError("");
    };
    element.addEventListener("loadedmetadata", restorePosition, { once: true });
    element.addEventListener("playing", onPlaying);
    const playback = attachHlsPlayback(element, source, {
      startPosition: position.time,
      onError: fail,
    });
    return () => {
      element.removeEventListener("loadedmetadata", restorePosition);
      element.removeEventListener("playing", onPlaying);
      playback.dispose();
      element.pause();
      element.removeAttribute("src");
      element.load();
    };
  }, [expiresAt, renew, source]);

  return (
    <section className="space-y-3 rounded-lg border border-white/10 bg-sf-surface p-5">
      <h2 className="text-lg font-semibold">Private preview</h2>
      {manifest?.type === "AUDIO" && source && (
        // biome-ignore lint/a11y/useMediaCaption: Encoded audio may have no caption track.
        <audio
          ref={audio}
          aria-label="Audio preview"
          controls
          preload="metadata"
          className="w-full"
        >
          {manifest.subtitleUrl && (
            <track kind="captions" src={manifest.subtitleUrl} srcLang="en" label="Captions" />
          )}
        </audio>
      )}
      {manifest?.type === "VIDEO" && source && (
        // biome-ignore lint/a11y/useMediaCaption: Captions are provided when present in the playback manifest.
        <video
          ref={video}
          aria-label="Video preview"
          controls
          playsInline
          preload="metadata"
          poster={manifest.thumbnailUrl}
          className="max-h-96 w-full rounded-md bg-black"
        >
          {manifest.subtitleUrl && (
            <track kind="captions" src={manifest.subtitleUrl} srcLang="en" label="Captions" />
          )}
        </video>
      )}
      {error && <ModerationNotice>{error}</ModerationNotice>}
      {(!preview || !source || error) && (
        <button
          type="button"
          className="button-secondary"
          disabled={loading}
          onClick={() => {
            autoRecovered.current = false;
            void renew();
          }}
        >
          <Play size={16} aria-hidden="true" />
          {loading ? "Opening preview…" : error ? "Retry preview" : "Open preview"}
        </button>
      )}
    </section>
  );
}

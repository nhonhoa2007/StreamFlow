"use client";

import type { MediaType } from "@streamflow/contracts";
import { UploadCloud } from "lucide-react";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { type UploadAttempt, type UploadPhase, runCreatorUpload } from "../lib/creator-upload";
import { getUploadLimits } from "../lib/submissions-api";
import { ModerationNotice, moderationField } from "./moderation-ui";

export function CreatorUploadForm({ token }: { token: string }) {
  const router = useRouter();
  const [type, setType] = useState<MediaType>("AUDIO");
  const [file, setFile] = useState<File>();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [attempt, setAttempt] = useState<UploadAttempt>();
  const [phase, setPhase] = useState<UploadPhase>();
  const [percent, setPercent] = useState(0);
  const [error, setError] = useState("");
  const [limits, setLimits] = useState<{ maxAudioBytes: number; maxVideoBytes: number }>();
  const active = useRef<AbortController>(null);
  const typeLabel = useId();
  const fileLabel = useId();
  const fileHelp = useId();
  const maxBytes = type === "AUDIO" ? limits?.maxAudioBytes : limits?.maxVideoBytes;

  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    void getUploadLimits({ token, signal: controller.signal }).then((result) => {
      if (result.data && !controller.signal.aborted) setLimits(result.data);
    });
    return () => controller.abort();
  }, [token]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || active.current) return;
    if (!attempt && maxBytes !== undefined && file.size > maxBytes) {
      setError(`Choose a file no larger than ${formatSize(maxBytes)}.`);
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setError("");
    try {
      const result = await runCreatorUpload({
        token,
        type,
        title,
        description,
        file,
        attempt,
        signal: controller.signal,
        onAttempt: setAttempt,
        onPhase: setPhase,
        onProgress: setPercent,
      });
      if (result.mediaId) router.push(`/my-uploads/${result.mediaId}`);
      else setError(result.error ?? "The upload could not be completed.");
    } catch (cause) {
      if (controller.signal.aborted) setError("Upload cancelled. You can continue from this form.");
      else setError(cause instanceof Error ? cause.message : "The upload could not be completed.");
    } finally {
      active.current = null;
      setPhase(undefined);
    }
  }

  return (
    <section
      id="new-upload"
      className="mb-8 scroll-mt-20 rounded-lg border border-white/10 bg-sf-surface p-5 sm:p-6"
    >
      <h2 className="mb-4 flex items-center gap-2 text-lg font-semibold">
        <UploadCloud aria-hidden="true" size={20} /> New upload
      </h2>
      <form onSubmit={submit} className="space-y-4">
        <fieldset disabled={Boolean(phase || attempt)} className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm">
            Title
            <input
              className={moderationField}
              required
              maxLength={255}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>
          <label className="block text-sm">
            <span id={typeLabel}>Media type</span>
            <select
              aria-labelledby={typeLabel}
              className={moderationField}
              value={type}
              onChange={(event) => {
                setType(event.target.value as MediaType);
                setFile(undefined);
              }}
            >
              <option value="AUDIO">Audio</option>
              <option value="VIDEO">Video</option>
            </select>
          </label>
          <label className="block text-sm sm:col-span-2">
            Description (optional)
            <textarea
              className={moderationField}
              rows={2}
              maxLength={5000}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
          <label className="block text-sm sm:col-span-2">
            <span id={fileLabel}>Media file</span>
            <input
              key={type}
              aria-labelledby={fileLabel}
              aria-describedby={fileHelp}
              className={moderationField}
              type="file"
              required
              accept={type === "AUDIO" ? ".mp3,.wav,.flac" : ".mp4,.mov,.webm"}
              onChange={(event) => setFile(event.target.files?.[0])}
            />
            <span id={fileHelp} className="mt-2 block text-xs text-sf-text-muted">
              {type === "AUDIO" ? "MP3, WAV or FLAC" : "MP4, MOV or WebM"}
              {maxBytes !== undefined && ` · Up to ${formatSize(maxBytes)}`}
            </span>
          </label>
        </fieldset>
        {phase && (
          <div className="space-y-2">
            <output className="block text-sm">
              {phase}
              {phase === "Uploading file" ? ` · ${percent}%` : "…"}
            </output>
            {phase === "Uploading file" && (
              <progress
                aria-label="Upload progress"
                value={percent}
                max={100}
                className="w-full accent-sf-accent"
              />
            )}
          </div>
        )}
        {error && <ModerationNotice>{error}</ModerationNotice>}
        <div className="flex flex-wrap gap-3">
          <button
            type="submit"
            className="button-primary"
            disabled={!file || !title.trim() || Boolean(phase)}
          >
            {attempt?.transferred ? "Retry verification" : "Upload media"}
          </button>
          {phase && (
            <button
              type="button"
              className="button-secondary"
              onClick={() => active.current?.abort()}
            >
              Cancel upload
            </button>
          )}
          {!phase && attempt && (
            <button
              type="button"
              className="button-secondary"
              onClick={() => {
                setAttempt(undefined);
                setError("");
              }}
            >
              Start over
            </button>
          )}
        </div>
      </form>
    </section>
  );
}

function formatSize(bytes: number) {
  for (const [unit, divisor] of [
    ["GiB", 1024 ** 3],
    ["MiB", 1024 ** 2],
    ["KiB", 1024],
  ] as const) {
    if (bytes >= divisor) return `${Math.floor((bytes / divisor) * 100) / 100} ${unit}`;
  }
  return `${bytes} bytes`;
}

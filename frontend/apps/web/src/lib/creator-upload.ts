import {
  type InitUploadResponse,
  type MediaType,
  type UploadMimeType,
  UploadMimeTypeSchema,
} from "@streamflow/contracts";
import { completeCreatorUpload, createCreatorUpload } from "./submissions-api";

export type UploadPhase = "Preparing upload" | "Uploading file" | "Verifying upload";
export type UploadAttempt = { session: InitUploadResponse; transferred: boolean };

const extensions: Record<string, UploadMimeType> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  flac: "audio/flac",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
};
const aliases: Record<string, UploadMimeType> = {
  "audio/wave": "audio/wav",
  "audio/x-wav": "audio/wav",
  "audio/x-flac": "audio/flac",
};

export function getCreatorFileMime(file: Pick<File, "name" | "type">, type: MediaType) {
  const reported = file.type.toLowerCase();
  const extension = file.name.toLowerCase().split(".").pop() ?? "";
  const candidate =
    reported && reported !== "application/octet-stream"
      ? (aliases[reported] ?? reported)
      : extensions[extension];
  const mime = UploadMimeTypeSchema.safeParse(candidate);
  if (mime.success && mime.data.startsWith(type === "AUDIO" ? "audio/" : "video/")) {
    return mime.data;
  }
}

export function isExpiredUpload(status: number, error: string) {
  return status === 410 || (status === 400 && /expir/i.test(error));
}

export async function runCreatorUpload({
  token,
  type,
  title,
  description,
  file,
  attempt,
  signal,
  onAttempt,
  onPhase,
  onProgress,
}: {
  token: string;
  type: MediaType;
  title: string;
  description: string;
  file: File;
  attempt?: UploadAttempt;
  signal: AbortSignal;
  onAttempt: (attempt?: UploadAttempt) => void;
  onPhase: (phase: UploadPhase) => void;
  onProgress: (percent: number) => void;
}) {
  const mimeType = getCreatorFileMime(file, type);
  if (!mimeType) return { error: "Choose a file matching one of the supported formats." };
  const request = { token, signal };
  let current = attempt;
  if (!current || (!current.transferred && Date.parse(current.session.expiresAt) <= Date.now())) {
    onPhase("Preparing upload");
    const init = await createCreatorUpload(request, {
      filename: file.name,
      expectedSize: file.size,
      mimeType,
      type,
      title: title.trim(),
      ...(description.trim() ? { description: description.trim() } : {}),
    });
    signal.throwIfAborted();
    if (!init.data) return { error: init.error };
    current = { session: init.data, transferred: false };
    onAttempt(current);
  }

  if (!current.transferred) {
    onPhase("Uploading file");
    onProgress(0);
    await transferCreatorFile(current.session.presignedUrl, file, mimeType, signal, onProgress);
    signal.throwIfAborted();
    current = { ...current, transferred: true };
    onAttempt(current);
  }

  onPhase("Verifying upload");
  const complete = await completeCreatorUpload(request, current.session.uploadId);
  signal.throwIfAborted();
  if (complete.data) return { mediaId: complete.data.mediaId };
  if (isExpiredUpload(complete.status, complete.error)) {
    onAttempt(undefined);
    return {
      error: "This upload session has expired. Upload the file again to start a new session.",
    };
  }
  if (
    complete.status === 400 ||
    complete.status === 404 ||
    complete.status === 413 ||
    complete.status === 415
  ) {
    onAttempt(undefined);
    return { error: complete.error };
  }
  return { error: `The file was uploaded. Retry verification to continue. ${complete.error}` };
}

export function transferCreatorFile(
  url: string,
  file: File,
  mimeType: UploadMimeType,
  signal: AbortSignal,
  onProgress: (percent: number) => void,
) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    const fail = () => reject(new Error("The file transfer failed. Try uploading again."));
    xhr.addEventListener("load", () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve();
      else fail();
    });
    xhr.addEventListener("error", fail);
    xhr.addEventListener("timeout", fail);
    xhr.addEventListener("abort", () => reject(signal.reason));
    xhr.addEventListener("loadend", () => signal.removeEventListener("abort", abort), {
      once: true,
    });
    xhr.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    });
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", mimeType);
    signal.addEventListener("abort", abort, { once: true });
    xhr.send(file);
  });
}

import { type ExecException, execFile } from "node:child_process";
import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type {
  ClassificationLabel,
  MediaMetadata,
  MediaType,
  RenditionProfile,
} from "@streamflow/contracts";
import { classifyMedia } from "./classification.js";
import { buildRenditionLadder, generateMasterPlaylistContent } from "./ladder.util.js";
import { parseProbeOutput } from "./probe.util.js";

const execFileAsync = promisify(execFile);
const INPUT_OPTIONS = [
  "-protocol_whitelist",
  "file",
  "-format_whitelist",
  "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,mp3,wav,flac",
];
const PLAYLIST_MIME = "application/vnd.apple.mpegurl";
const AUDIO_BITRATE_KBPS = 128;
const ENCODE_TIMEOUT_MS = 2 * 60 * 60 * 1000;
const PROBE_TIMEOUT_MS = 30_000;

type PrivateMediaFile = {
  kind: "HLS_PLAYLIST" | "HLS_SEGMENT" | "THUMBNAIL";
  relativePath: string;
  contentType: string;
  sizeBytes: number;
};

interface EncodePrivateMediaOptions {
  inputPath: string;
  outputDir: string;
  mediaType: MediaType;
  maxDurationSeconds: number;
  signal?: AbortSignal;
}

interface PrivateMediaOutput {
  durationMs: number;
  metadata: MediaMetadata;
  labels: ClassificationLabel[];
  files: PrivateMediaFile[];
}

export class PrivateMediaValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PrivateMediaValidationError";
  }
}

async function runMediaTool(tool: "ffprobe" | "ffmpeg", args: string[], signal: AbortSignal) {
  signal.throwIfAborted();
  try {
    return await execFileAsync(tool, args, {
      signal,
      maxBuffer: 1024 * 1024,
      killSignal: "SIGKILL",
    });
  } catch (error) {
    signal.throwIfAborted();
    const failure = error as ExecException & { stderr?: string };
    const stderr = failure.stderr ?? "";
    const isInputError =
      /invalid data|not on whitelist|could not find codec parameters|moov atom not found|error (?:while )?decoding|decoder.*not found|invalid nal/i.test(
        stderr,
      );
    if (typeof failure.code === "number" && isInputError) {
      throw new PrivateMediaValidationError(
        "The uploaded file is corrupt or uses an unsupported media format.",
      );
    }
    throw error;
  }
}

async function probePrivateSource(inputPath: string, signal: AbortSignal) {
  const probeSignal = AbortSignal.any([signal, AbortSignal.timeout(PROBE_TIMEOUT_MS)]);
  const { stdout } = await runMediaTool(
    "ffprobe",
    [
      "-v",
      "error",
      ...INPUT_OPTIONS,
      "-show_entries",
      "format=format_name,duration,size,bit_rate:format_tags",
      "-show_entries",
      "stream=width,height,codec_name,codec_type,bit_rate,sample_rate,channels:stream_tags:stream_disposition=attached_pic:stream_side_data=rotation",
      "-of",
      "json",
      inputPath,
    ],
    probeSignal,
  );
  const raw = JSON.parse(stdout) as {
    streams?: {
      codec_type?: string;
      disposition?: { attached_pic?: number };
      side_data_list?: { rotation?: number }[];
    }[];
    format?: unknown;
  };
  // Embedded cover art is not a playable video stream.
  const streams = (raw.streams ?? []).filter((stream) => stream.disposition?.attached_pic !== 1);
  const video = streams.find((stream) => stream.codec_type === "video");
  const probe = parseProbeOutput({ format: raw.format, streams });
  const rotation = video?.side_data_list?.find(
    (sideData) => sideData.rotation !== undefined,
  )?.rotation;
  if (rotation !== undefined && Math.abs(rotation % 180) === 90) {
    [probe.width, probe.height] = [probe.height, probe.width];
  }
  return probe;
}

function fitVideoLadder(width: number, height: number): RenditionProfile[] {
  const portrait = width < height;
  const standard = buildRenditionLadder(width, Math.min(width, height), "private");
  return standard.map((profile) => {
    const boxWidth = portrait ? profile.height : profile.width;
    const boxHeight = portrait ? profile.width : profile.height;
    const scale = Math.min(1, boxWidth / width, boxHeight / height);
    return {
      ...profile,
      width: Math.max(2, Math.floor((width * scale) / 2) * 2),
      height: Math.max(2, Math.floor((height * scale) / 2) * 2),
    };
  });
}

function hlsOutputArgs(outputDir: string, variant: string): string[] {
  return [
    "-f",
    "hls",
    "-hls_time",
    "4",
    "-hls_playlist_type",
    "vod",
    "-hls_segment_filename",
    join(outputDir, `${variant}_%03d.ts`),
    join(outputDir, `${variant}.m3u8`),
  ];
}

async function recordFile(
  outputDir: string,
  relativePath: string,
  kind: PrivateMediaFile["kind"],
  contentType: string,
): Promise<PrivateMediaFile> {
  const file = await lstat(join(outputDir, relativePath));
  if (!file.isFile() || file.size < 1)
    throw new Error(`Invalid generated media file: ${relativePath}`);
  return { relativePath, kind, contentType, sizeBytes: file.size };
}

async function playlistReferences(outputDir: string, filename: string, extension: "m3u8" | "ts") {
  const playlist = await recordFile(outputDir, filename, "HLS_PLAYLIST", PLAYLIST_MIME);
  const lines = (await readFile(join(outputDir, filename), "utf8"))
    .split(/\r?\n/)
    .map((line) => line.trim());
  const references = lines.filter((line) => line && !line.startsWith("#"));
  const safeName = new RegExp(`^[a-zA-Z0-9_-]+\\.${extension}$`);
  if (
    lines[0] !== "#EXTM3U" ||
    !references.length ||
    lines.some((line) => /\bURI\s*=/i.test(line)) ||
    references.some((reference) => !safeName.test(reference)) ||
    (extension === "ts" && !lines.includes("#EXT-X-ENDLIST"))
  ) {
    throw new Error(`Invalid generated playlist: ${filename}`);
  }
  return { playlist, references };
}

async function verifyOutput(outputDir: string, mediaType: MediaType): Promise<PrivateMediaFile[]> {
  const master = await playlistReferences(outputDir, "master.m3u8", "m3u8");
  const files = new Map([[master.playlist.relativePath, master.playlist]]);
  for (const variant of master.references) {
    if (files.has(variant)) throw new Error(`Repeated generated playlist: ${variant}`);
    const { playlist, references } = await playlistReferences(outputDir, variant, "ts");
    files.set(variant, playlist);
    for (const segment of references) {
      if (!files.has(segment))
        files.set(segment, await recordFile(outputDir, segment, "HLS_SEGMENT", "video/mp2t"));
    }
  }
  if (mediaType === "VIDEO") {
    const poster = await recordFile(outputDir, "poster.jpg", "THUMBNAIL", "image/jpeg");
    files.set(poster.relativePath, poster);
  }
  return [...files.values()];
}

export async function encodePrivateMedia(
  options: EncodePrivateMediaOptions,
): Promise<PrivateMediaOutput> {
  const { mediaType, maxDurationSeconds } = options;
  const inputPath = resolve(options.inputPath);
  const outputDir = resolve(options.outputDir);
  const deadline = AbortSignal.timeout(ENCODE_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  const probe = await probePrivateSource(inputPath, signal);
  const duration = probe.durationSeconds;
  if (!duration || duration > maxDurationSeconds) {
    throw new PrivateMediaValidationError(
      "The media duration is missing or exceeds the configured limit.",
    );
  }
  const { width = 0, height = 0 } = probe;
  if (
    mediaType === "VIDEO"
      ? !probe.hasVideo || width < 2 || height < 2
      : !probe.hasAudio || probe.hasVideo
  ) {
    throw new PrivateMediaValidationError(
      `The file does not contain the declared ${mediaType.toLowerCase()} media.`,
    );
  }

  await mkdir(outputDir, { recursive: true });
  const input = ["-v", "error", "-nostdin", "-n", "-xerror", ...INPUT_OPTIONS, "-i", inputPath];
  let master: string;
  if (mediaType === "AUDIO") {
    await runMediaTool(
      "ffmpeg",
      [
        ...input,
        "-map",
        "0:a:0",
        "-c:a",
        "aac",
        "-b:a",
        `${AUDIO_BITRATE_KBPS}k`,
        ...hlsOutputArgs(outputDir, "audio"),
      ],
      signal,
    );
    master = `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=160000,CODECS="mp4a.40.2"\naudio.m3u8\n`;
  } else {
    const ladder = fitVideoLadder(width, height);
    for (const profile of ladder) {
      await runMediaTool(
        "ffmpeg",
        [
          ...input,
          "-map",
          "0:V:0",
          "-map",
          "0:a:0?",
          "-vf",
          `scale=${profile.width}:${profile.height},setsar=1`,
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          "-preset",
          "fast",
          "-threads",
          "2",
          "-b:v",
          `${profile.videoBitrateKbps}k`,
          "-maxrate",
          `${Math.round(profile.videoBitrateKbps * 1.2)}k`,
          "-bufsize",
          `${profile.videoBitrateKbps * 2}k`,
          "-force_key_frames",
          "expr:gte(t,n_forced*4)",
          "-sc_threshold",
          "0",
          "-c:a",
          "aac",
          "-b:a",
          `${profile.audioBitrateKbps}k`,
          ...hlsOutputArgs(outputDir, profile.name),
        ],
        signal,
      );
    }
    master = generateMasterPlaylistContent(ladder);
    await runMediaTool(
      "ffmpeg",
      [
        ...input,
        "-ss",
        String(Math.min(3, duration / 2)),
        "-map",
        "0:V:0",
        "-frames:v",
        "1",
        "-update",
        "1",
        "-q:v",
        "2",
        join(outputDir, "poster.jpg"),
      ],
      signal,
    );
  }
  await writeFile(join(outputDir, "master.m3u8"), master, { flag: "wx" });
  const files = await verifyOutput(outputDir, mediaType);
  signal.throwIfAborted();
  return { durationMs: Math.round(duration * 1000), ...classifyMedia(probe, mediaType), files };
}

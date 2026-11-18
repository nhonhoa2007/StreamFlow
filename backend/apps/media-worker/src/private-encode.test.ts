import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PrivateMediaValidationError, encodePrivateMedia } from "./private-encode.js";

const run = promisify(execFile);

describe("private media encoding", () => {
  let directory: string;
  let outputDir: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "streamflow-private-encode-"));
    outputDir = join(directory, "hls");
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  async function sourceAudio() {
    const inputPath = join(directory, "source.wav");
    await run("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "sine=duration=1.4",
      "-c:a",
      "pcm_s16le",
      inputPath,
    ]);
    return inputPath;
  }

  async function sourceVideo(width: number, height: number, audio = false) {
    const inputPath = join(directory, "source.mp4");
    await run("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      `testsrc2=size=${width}x${height}:duration=1.4:rate=12`,
      ...(audio ? ["-f", "lavfi", "-i", "sine=duration=1.4", "-c:a", "aac"] : []),
      "-c:v",
      "libx264",
      "-threads",
      "2",
      "-pix_fmt",
      "yuv420p",
      inputPath,
    ]);
    return inputPath;
  }

  async function probeStreams(relativePath: string) {
    const { stdout } = await run("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "stream=codec_type,codec_name,width,height",
      "-of",
      "json",
      join(outputDir, relativePath),
    ]);
    return JSON.parse(stdout).streams as {
      codec_type: string;
      codec_name: string;
      width?: number;
      height?: number;
    }[];
  }

  it("records an audio-only AAC HLS graph with a master, variant, and every segment", async () => {
    const inputPath = await sourceAudio();
    const result = await encodePrivateMedia({
      inputPath,
      outputDir,
      mediaType: "AUDIO",
      maxDurationSeconds: 2,
    });
    expect(result.durationMs).toBeCloseTo(1400, -1);
    expect(result.labels).toContain("audio-lossless");
    expect(result.files).toEqual([
      expect.objectContaining({
        kind: "HLS_PLAYLIST",
        relativePath: "master.m3u8",
        contentType: "application/vnd.apple.mpegurl",
      }),
      expect.objectContaining({ kind: "HLS_PLAYLIST", relativePath: "audio.m3u8" }),
      expect.objectContaining({
        kind: "HLS_SEGMENT",
        relativePath: "audio_000.ts",
        contentType: "video/mp2t",
      }),
    ]);
    expect(await readFile(join(outputDir, "master.m3u8"), "utf8")).toContain("\naudio.m3u8\n");
    expect(await readFile(join(outputDir, "audio.m3u8"), "utf8")).toContain("\naudio_000.ts\n");
    expect(await probeStreams("master.m3u8")).toEqual([{ codec_type: "audio", codec_name: "aac" }]);
    for (const file of result.files) {
      expect(file.sizeBytes).toBeGreaterThan(0);
      expect(file.sizeBytes).toBe((await stat(join(outputDir, file.relativePath))).size);
    }
  });

  it("keeps a tiny silent portrait video at its actual resolution and records a poster", async () => {
    const inputPath = await sourceVideo(96, 160);
    const result = await encodePrivateMedia({
      inputPath,
      outputDir,
      mediaType: "VIDEO",
      maxDurationSeconds: 2,
    });
    expect(await probeStreams("master.m3u8")).toEqual([
      { codec_type: "video", codec_name: "h264", width: 96, height: 160 },
    ]);
    expect(result.files.filter((file) => file.kind === "THUMBNAIL")).toEqual([
      expect.objectContaining({
        relativePath: "poster.jpg",
        contentType: "image/jpeg",
        sizeBytes: expect.any(Number),
      }),
    ]);
    expect((await readFile(join(outputDir, "poster.jpg"))).subarray(0, 2)).toEqual(
      Buffer.from([0xff, 0xd8]),
    );
  });

  it("produces 720p and 360p variants for a 720p video with audio", async () => {
    const inputPath = await sourceVideo(1280, 720, true);
    const result = await encodePrivateMedia({
      inputPath,
      outputDir,
      mediaType: "VIDEO",
      maxDurationSeconds: 2,
    });
    const master = await readFile(join(outputDir, "master.m3u8"), "utf8");
    expect(master).toContain("RESOLUTION=1280x720");
    expect(master).toContain("RESOLUTION=640x360");
    expect(master).not.toContain("1080p");
    const variants = result.files.filter((file) => file.kind === "HLS_PLAYLIST");
    expect(variants.map((file) => file.relativePath)).toEqual([
      "master.m3u8",
      "720p.m3u8",
      "360p.m3u8",
    ]);
    expect(await probeStreams("360p.m3u8")).toEqual([
      { codec_type: "video", codec_name: "h264", width: 640, height: 360 },
      { codec_type: "audio", codec_name: "aac" },
    ]);
  });

  it("rejects media with the wrong declared type or duration beyond the configured limit", async () => {
    const inputPath = await sourceAudio();
    await expect(
      encodePrivateMedia({ inputPath, outputDir, mediaType: "VIDEO", maxDurationSeconds: 2 }),
    ).rejects.toThrow(PrivateMediaValidationError);
    await expect(
      encodePrivateMedia({ inputPath, outputDir, mediaType: "AUDIO", maxDurationSeconds: 1 }),
    ).rejects.toThrow(/duration/i);
  });

  it("rejects corrupt bytes and playlist-like inputs as permanent input errors", async () => {
    const inputPath = join(directory, "source.bin");
    for (const source of ["this is not a media file", "ffconcat version 1.0\nfile other.wav\n"]) {
      await writeFile(inputPath, source);
      await expect(
        encodePrivateMedia({ inputPath, outputDir, mediaType: "AUDIO", maxDurationSeconds: 2 }),
      ).rejects.toThrow(PrivateMediaValidationError);
    }
  });

  it("preserves an abort reason instead of treating a stopped run as invalid media", async () => {
    const reason = new Error("Worker lease ended");
    const inputPath = await sourceAudio();
    await expect(
      encodePrivateMedia({
        inputPath,
        outputDir,
        mediaType: "AUDIO",
        maxDurationSeconds: 2,
        signal: AbortSignal.abort(reason),
      }),
    ).rejects.toBe(reason);
  });
});

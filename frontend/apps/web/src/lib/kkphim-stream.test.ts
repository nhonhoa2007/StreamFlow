import { beforeEach, describe, expect, it, vi } from "vitest";
import { attachKkphimStream } from "./kkphim-stream";

const hlsState = vi.hoisted(() => ({
  supported: true,
  instances: [] as {
    source: string;
    attached: unknown;
    destroyed: boolean;
    onError?: (event: string, data: { fatal: boolean }) => void;
  }[],
}));

vi.mock("hls.js", () => ({
  default: class {
    static Events = { ERROR: "error", MANIFEST_PARSED: "parsed", LEVEL_SWITCHED: "switched" };
    static isSupported() {
      return hlsState.supported;
    }
    source = "";
    attached: unknown;
    destroyed = false;
    onError?: (event: string, data: { fatal: boolean }) => void;
    constructor() {
      hlsState.instances.push(this);
    }
    on(event: string, handler: (event: string, data: { fatal: boolean }) => void) {
      if (event === "error") this.onError = handler;
    }
    loadSource(source: string) {
      this.source = source;
    }
    attachMedia(video: unknown) {
      this.attached = video;
    }
    destroy() {
      this.destroyed = true;
    }
  },
}));

function videoFixture(native = false) {
  return {
    src: "",
    canPlayType: () => (native ? "probably" : ""),
    pause: vi.fn(),
    load: vi.fn(),
    removeAttribute: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
}

beforeEach(() => {
  hlsState.instances = [];
  hlsState.supported = true;
});

describe("KKPhim stream lifecycle", () => {
  it("loads the selected HLS source and releases it on episode switch or unmount", () => {
    const video = videoFixture();
    const cleanup = attachKkphimStream(
      video as unknown as HTMLVideoElement,
      "https://stream.example/2.m3u8",
      vi.fn(),
    );
    expect(hlsState.instances[0]?.source).toBe("https://stream.example/2.m3u8");
    expect(hlsState.instances[0]?.attached).toBe(video);
    cleanup();
    expect(hlsState.instances[0]?.destroyed).toBe(true);
    expect(video.pause).toHaveBeenCalledOnce();
    expect(video.removeAttribute).toHaveBeenCalledWith("src");
    expect(video.load).toHaveBeenCalledOnce();
  });

  it("reports fatal HLS failures but ignores events after a stream is released", () => {
    const onError = vi.fn();
    const cleanup = attachKkphimStream(
      videoFixture() as unknown as HTMLVideoElement,
      "https://stream.example/1.m3u8",
      onError,
    );
    const instance = hlsState.instances[0];
    instance?.onError?.("error", { fatal: false });
    expect(onError).not.toHaveBeenCalled();
    instance?.onError?.("error", { fatal: true });
    expect(onError).toHaveBeenCalledOnce();
    cleanup();
    instance?.onError?.("error", { fatal: true });
    expect(onError).toHaveBeenCalledOnce();
  });

  it("uses native HLS when available and reports unsupported browsers", () => {
    hlsState.supported = false;
    const native = videoFixture(true);
    const onError = vi.fn();
    const releaseNative = attachKkphimStream(
      native as unknown as HTMLVideoElement,
      "https://stream.example/native.m3u8",
      onError,
    );
    expect(native.src).toBe("https://stream.example/native.m3u8");
    expect(hlsState.instances).toHaveLength(0);
    releaseNative();
    expect(native.pause).toHaveBeenCalledOnce();
    expect(native.removeAttribute).toHaveBeenCalledWith("src");
    hlsState.supported = false;
    attachKkphimStream(
      videoFixture() as unknown as HTMLVideoElement,
      "https://stream.example/other.m3u8",
      onError,
    );
    expect(onError).toHaveBeenCalledOnce();
  });

  it("uses Media Source Extensions when Chromium reports only tentative native HLS support", () => {
    const video = { ...videoFixture(), canPlayType: () => "maybe" as const };
    const cleanup = attachKkphimStream(
      video as unknown as HTMLVideoElement,
      "https://stream.example/chromium.m3u8",
      vi.fn(),
    );
    expect(hlsState.instances[0]?.source).toBe("https://stream.example/chromium.m3u8");
    cleanup();
  });

  it("can retry the same episode with a fresh stream after a fatal failure", () => {
    const video = videoFixture();
    const onError = vi.fn();
    const release = attachKkphimStream(
      video as unknown as HTMLVideoElement,
      "https://stream.example/1.m3u8",
      onError,
    );
    hlsState.instances[0]?.onError?.("error", { fatal: true });
    release();
    const releaseRetry = attachKkphimStream(
      video as unknown as HTMLVideoElement,
      "https://stream.example/1.m3u8",
      onError,
    );
    expect(hlsState.instances[0]?.destroyed).toBe(true);
    expect(hlsState.instances[1]?.source).toBe("https://stream.example/1.m3u8");
    expect(hlsState.instances[1]?.attached).toBe(video);
    expect(hlsState.instances[1]?.destroyed).toBe(false);
    releaseRetry();
  });
});

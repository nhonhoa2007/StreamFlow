import { attachHlsPlayback } from "./hls-playback";

export function attachKkphimStream(video: HTMLVideoElement, url: string, onError: () => void) {
  let released = false;
  let playback: ReturnType<typeof attachHlsPlayback> | undefined;
  const fail = () => {
    if (!released) onError();
  };
  try {
    playback = attachHlsPlayback(video, url, { onError: fail, maxBufferLength: 30 });
  } catch {
    fail();
  }
  return () => {
    released = true;
    playback?.dispose();
    video.pause();
    video.removeAttribute("src");
    video.load();
  };
}

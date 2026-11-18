import Hls from "hls.js";

export function attachHlsPlayback(
  media: HTMLMediaElement,
  source: string,
  {
    onError,
    onLevels,
    onLevelChange,
    startPosition,
    maxBufferLength,
  }: {
    onError: (status?: number) => void;
    onLevels?: (levels: { id: number; label: string }[]) => void;
    onLevelChange?: (level: number) => void;
    startPosition?: number;
    maxBufferLength?: number;
  },
) {
  const nativeError = () => onError();
  if (Hls.isSupported()) {
    const hls = new Hls({
      capLevelToPlayerSize: true,
      ...(startPosition !== undefined ? { startPosition } : {}),
      ...(maxBufferLength !== undefined ? { maxBufferLength } : {}),
    });
    hls.on(Hls.Events.ERROR, (_, error) => {
      if (error.fatal) onError(error.response?.code);
    });
    hls.on(Hls.Events.MANIFEST_PARSED, (_, { levels }) =>
      onLevels?.(levels.map((level, id) => ({ id, label: level.name || `${level.height}p` }))),
    );
    hls.on(Hls.Events.LEVEL_SWITCHED, (_, { level }) => onLevelChange?.(level));
    hls.loadSource(source);
    hls.attachMedia(media);
    return {
      dispose: () => hls.destroy(),
      setQuality: (level: number) => {
        hls.currentLevel = level;
      },
    };
  }

  if (media.canPlayType("application/vnd.apple.mpegurl")) {
    media.addEventListener("error", nativeError);
    media.src = source;
    media.load();
  } else onError();

  return {
    dispose: () => media.removeEventListener("error", nativeError),
    setQuality: () => undefined,
  };
}

export const previewRenewalDelay = (expiresAt: string, now = Date.now()) =>
  Math.max(1000, Date.parse(expiresAt) - now - 30_000);

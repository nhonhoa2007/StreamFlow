import { getApiBaseUrl } from "./media-api";

export function safeImageUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  try {
    if (value.startsWith("/")) {
      const localOrigin = "https://artwork.invalid";
      const url = new URL(value, localOrigin);
      return url.origin === localOrigin && !url.username && !url.password
        ? `${url.pathname}${url.search}${url.hash}`
        : undefined;
    }
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

type Entry = { expiresAt: number; result: Promise<string | null> };
// Public thumbnails only. Never put account data, tokens or manifests in this cache.
const thumbnails = new Map<string, Entry>();
const capacity = 96;

export function fetchMediaThumbnail(mediaId: string, baseUrl?: string): Promise<string | null> {
  const url = `${getApiBaseUrl(baseUrl)}/v1/playback/${encodeURIComponent(mediaId)}/thumbnail`;
  const cached = thumbnails.get(url);
  if (cached && cached.expiresAt > Date.now()) return cached.result;
  thumbnails.delete(url);
  while (thumbnails.size >= capacity) {
    const oldest = thumbnails.keys().next().value;
    if (oldest === undefined) break;
    thumbnails.delete(oldest);
  }
  const entry: Entry = { expiresAt: Date.now() + 300000, result: Promise.resolve(null) };
  entry.result = (async () => {
    try {
      const response = await fetch(url, {
        credentials: "omit",
        cache: "no-store",
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) return null;
      const data: unknown = await response.json();
      if (
        !data ||
        typeof data !== "object" ||
        !("mediaId" in data) ||
        data.mediaId !== mediaId ||
        !("thumbnailUrl" in data)
      )
        return null;
      // API responses must be absolute URLs; root-relative paths are only for local artwork props.
      if (typeof data.thumbnailUrl !== "string" || data.thumbnailUrl.startsWith("/")) return null;
      return safeImageUrl(data.thumbnailUrl) ?? null;
    } catch {
      return null;
    }
  })().then((result) => {
    entry.expiresAt = Date.now() + (result ? 300000 : 15000);
    return result;
  });
  thumbnails.set(url, entry);
  return entry.result;
}

import {
  type KkphimMovie,
  KkphimMovieDetailSchema,
  KkphimMoviePageSchema,
} from "@streamflow/contracts";

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid KKPhim object");
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function integer(value: unknown, minimum: number): number {
  const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number < minimum) {
    throw new Error("Invalid KKPhim pagination");
  }
  return number;
}

function httpUrl(value: unknown): string | null {
  const source = text(value);
  if (!/^https?:\/\//i.test(source) || invalidUrlCharacters(source)) return null;
  try {
    const url = new URL(source);
    return !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function invalidUrlCharacters(value: string): boolean {
  return [...value].some(
    (character) =>
      character.charCodeAt(0) <= 32 || character.charCodeAt(0) === 127 || character === "\\",
  );
}

function imageBase(payload: Record<string, unknown>): string {
  return (
    httpUrl(payload.APP_DOMAIN_CDN_IMAGE) ?? httpUrl(payload.pathImage) ?? "https://phimimg.com"
  );
}

function imageUrl(value: unknown, base: string): string | null {
  const source = text(value);
  if (!source) return null;
  if (/^[a-z][a-z\d+.-]*:/i.test(source)) return httpUrl(source);
  if (source.startsWith("//") || invalidUrlCharacters(source)) return null;
  try {
    return httpUrl(new URL(source, `${base.replace(/\/$/, "")}/`).href);
  } catch {
    return null;
  }
}

function movie(value: unknown, base: string): KkphimMovie {
  const item = record(value);
  return {
    id: text(item._id) || text(item.slug),
    slug: text(item.slug),
    title: text(item.name),
    originalTitle: text(item.origin_name),
    posterUrl: imageUrl(item.poster_url, base),
    thumbnailUrl: imageUrl(item.thumb_url, base),
    year:
      typeof item.year === "number" && Number.isSafeInteger(item.year) && item.year >= 0
        ? item.year
        : null,
    quality: text(item.quality),
    language: text(item.lang),
    currentEpisode: text(item.episode_current),
  };
}

function successful(payload: Record<string, unknown>): void {
  if (payload.status !== true && payload.status !== "success")
    throw new Error("KKPhim did not return success");
}

export function normalizePage(payload: Record<string, unknown>) {
  successful(payload);
  const data = payload.data === undefined ? payload : record(payload.data);
  if (!Array.isArray(data.items)) throw new Error("Missing KKPhim movies");
  const pagination = record(data.pagination ?? record(data.params).pagination);
  const page = integer(pagination.currentPage, 1);
  const totalItems = integer(pagination.totalItems, 0);
  const totalPages =
    pagination.totalPages === undefined
      ? Math.ceil(totalItems / integer(pagination.totalItemsPerPage, 1))
      : integer(pagination.totalPages, 0);
  if (totalItems > 0 && totalPages === 0) throw new Error("Invalid KKPhim page count");
  return KkphimMoviePageSchema.parse({
    items: data.items.map((item) => movie(item, imageBase({ ...payload, ...data }))),
    page,
    totalPages,
    totalItems,
    hasMore: page < totalPages,
  });
}

function names(value: unknown, objects = false): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error("Invalid KKPhim metadata");
  return value.map((item) => text(objects ? record(item).name : item)).filter(Boolean);
}

function plainText(value: unknown): string {
  const entities: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
  };
  return text(value)
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (match, entity: string) => {
      if (!entity.startsWith("#")) return entities[entity.toLowerCase()] ?? match;
      const code =
        entity[1]?.toLowerCase() === "x"
          ? Number.parseInt(entity.slice(2), 16)
          : Number(entity.slice(1));
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeDetail(payload: Record<string, unknown>) {
  successful(payload);
  const item = record(payload.movie);
  const episodes = payload.episodes ?? [];
  if (!Array.isArray(episodes)) throw new Error("Invalid KKPhim servers");
  return KkphimMovieDetailSchema.parse({
    ...movie(item, imageBase(payload)),
    description: plainText(item.content),
    categories: names(item.category, true),
    countries: names(item.country, true),
    actors: names(item.actor),
    directors: names(item.director),
    duration: text(item.time),
    status: text(item.status),
    servers: episodes
      .map((rawServer) => {
        const server = record(rawServer);
        if (!Array.isArray(server.server_data)) throw new Error("Invalid KKPhim episodes");
        return {
          name: text(server.server_name),
          episodes: server.server_data.flatMap((rawEpisode) => {
            const episode = record(rawEpisode);
            // Upcoming movies can contain an empty server_data placeholder.
            const fields = [episode.name, episode.slug, episode.link_m3u8, episode.link_embed];
            if (fields.every((value) => typeof value === "string" && !value.trim())) return [];
            return [
              {
                name: text(episode.name),
                slug: text(episode.slug) || text(episode.name),
                streamUrl: httpUrl(episode.link_m3u8),
                embedUrl: httpUrl(episode.link_embed),
              },
            ];
          }),
        };
      })
      .filter((server) => server.name !== "" || server.episodes.length > 0),
  });
}

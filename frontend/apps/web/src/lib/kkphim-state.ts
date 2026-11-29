import type { KkphimEpisode, KkphimServer } from "@streamflow/contracts";

export interface KkphimSelection {
  serverIndex: number;
  episodeIndex: number;
}

export function isPlayableEpisode(episode: KkphimEpisode) {
  return Boolean(episode.streamUrl || episode.embedUrl);
}

export function firstPlayableEpisode(servers: KkphimServer[]): KkphimSelection | null {
  for (let serverIndex = 0; serverIndex < servers.length; serverIndex++) {
    const selection = selectKkphimServer(servers, serverIndex);
    if (selection) return selection;
  }
  return null;
}

export function findKkphimEpisode(
  servers: KkphimServer[],
  episodeKey: string,
): KkphimSelection | null {
  for (let serverIndex = 0; serverIndex < servers.length; serverIndex++) {
    const episodeIndex = servers[serverIndex]?.episodes.findIndex(
      (episode) => episode.slug === episodeKey && isPlayableEpisode(episode),
    );
    if (episodeIndex !== undefined && episodeIndex >= 0) return { serverIndex, episodeIndex };
  }
  return null;
}

export function selectKkphimServer(
  servers: KkphimServer[],
  serverIndex: number,
  currentEpisodeSlug?: string,
): KkphimSelection | null {
  const server = servers[serverIndex];
  if (!server) return null;
  let episodeIndex = server.episodes.findIndex(
    (episode) => episode.slug === currentEpisodeSlug && isPlayableEpisode(episode),
  );
  if (episodeIndex < 0) episodeIndex = server.episodes.findIndex(isPlayableEpisode);
  return episodeIndex < 0 ? null : { serverIndex, episodeIndex };
}

export function readKkphimQuery(params: Record<string, string | string[] | undefined>) {
  const query = typeof params.q === "string" ? params.q.trim().slice(0, 100) : "";
  const requestedPage = typeof params.page === "string" ? Number(params.page) : 1;
  const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  return { query, page };
}

export function kkphimHref(query: string, page = 1) {
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (page > 1) params.set("page", String(page));
  return `/kkphim${params.size ? `?${params}` : ""}`;
}

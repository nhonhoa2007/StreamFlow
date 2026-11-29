import { describe, expect, it } from "vitest";
import {
  findKkphimEpisode,
  firstPlayableEpisode,
  kkphimHref,
  readKkphimQuery,
  selectKkphimServer,
} from "./kkphim-state";

const servers = [
  {
    name: "Vietsub",
    episodes: [
      { name: "Trailer", slug: "trailer", streamUrl: null, embedUrl: null },
      { name: "1", slug: "tap-1", streamUrl: "https://stream.example/1.m3u8", embedUrl: null },
      { name: "2", slug: "tap-2", streamUrl: "https://stream.example/2.m3u8", embedUrl: null },
    ],
  },
  {
    name: "Thuyết minh",
    episodes: [
      { name: "1", slug: "tap-1", streamUrl: null, embedUrl: "https://embed.example/1" },
      { name: "2", slug: "tap-2", streamUrl: null, embedUrl: "https://embed.example/2" },
    ],
  },
];

describe("KKPhim selection", () => {
  it("skips unavailable episodes and supports a server with embed playback only", () => {
    expect(firstPlayableEpisode(servers)).toEqual({ serverIndex: 0, episodeIndex: 1 });
    expect(firstPlayableEpisode([servers[1]])).toEqual({ serverIndex: 0, episodeIndex: 0 });
    expect(firstPlayableEpisode([{ name: "Sắp có", episodes: [] }])).toBeNull();
  });

  it("keeps the selected episode when switching servers", () => {
    expect(selectKkphimServer(servers, 1, "tap-2")).toEqual({ serverIndex: 1, episodeIndex: 1 });
    expect(selectKkphimServer(servers, 1, "tap-99")).toEqual({ serverIndex: 1, episodeIndex: 0 });
    expect(selectKkphimServer(servers, 8, "tap-2")).toBeNull();
  });

  it("restores an episode by provider slug after server order and stream URLs change", () => {
    const currentServers = [
      {
        name: "Mirror B",
        episodes: [
          {
            name: "Episode 2",
            slug: "episode-2",
            streamUrl: "https://new.test/b.m3u8",
            embedUrl: null,
          },
        ],
      },
      {
        name: "Mirror A",
        episodes: [
          {
            name: "Episode 1",
            slug: "episode-1",
            streamUrl: "https://new.test/a.m3u8",
            embedUrl: null,
          },
        ],
      },
    ];

    expect(findKkphimEpisode(currentServers, "episode-1")).toEqual({
      serverIndex: 1,
      episodeIndex: 0,
    });
  });

  it("does not resume a saved episode while its source is temporarily unavailable", () => {
    const unavailable = [
      {
        name: "Mirror A",
        episodes: [{ name: "Episode 1", slug: "episode-1", streamUrl: null, embedUrl: null }],
      },
    ];

    expect(findKkphimEpisode(unavailable, "episode-1")).toBeNull();
  });

  it("normalizes page and query inputs before creating pagination links", () => {
    expect(readKkphimQuery({ q: "  gió mùa  ", page: "3" })).toEqual({ query: "gió mùa", page: 3 });
    for (const page of ["0", "-1", "2.5", "abc", ["2", "3"]]) {
      expect(readKkphimQuery({ page }).page).toBe(1);
    }
    expect(kkphimHref("gió & mưa", 3)).toBe("/kkphim?q=gi%C3%B3+%26+m%C6%B0a&page=3");
    expect(kkphimHref("", 1)).toBe("/kkphim");
  });
});

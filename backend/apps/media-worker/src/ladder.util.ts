import { type RenditionProfile, STANDARD_VIDEO_RENDITIONS } from "@streamflow/contracts";
export function buildRenditionLadder(
  _sourceWidth: number,
  sourceHeight: number,
  mediaId: string,
): RenditionProfile[] {
  // Strict No-Upscaling Invariant: Only include profiles where profile.height <= sourceHeight
  const eligible = STANDARD_VIDEO_RENDITIONS.filter((r) => r.height <= sourceHeight);

  // If source is smaller than 360p, ensure at least 360p exists as baseline
  const selected = eligible.length > 0 ? eligible : [STANDARD_VIDEO_RENDITIONS[2]];

  return selected.map((r) => ({
    name: r.name,
    width: r.width,
    height: r.height,
    videoBitrateKbps: r.videoBitrateKbps,
    audioBitrateKbps: r.audioBitrateKbps,
    playlistKey: `hls/${mediaId}/${r.name}.m3u8`,
  }));
}

export function generateMasterPlaylistContent(ladder: RenditionProfile[]): string {
  const lines = ["#EXTM3U", "#EXT-X-VERSION:3"];

  for (const rendition of ladder) {
    const totalBandwidth = (rendition.videoBitrateKbps + rendition.audioBitrateKbps) * 1000;
    lines.push(
      `#EXT-X-STREAM-INF:BANDWIDTH=${totalBandwidth},RESOLUTION=${rendition.width}x${rendition.height},NAME="${rendition.name}"`,
    );
    lines.push(`${rendition.name}.m3u8`);
  }

  return `${lines.join("\n")}\n`;
}

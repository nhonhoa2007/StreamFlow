import { describe, expect, it, vi } from "vitest";
import { purgeCloudflarePrefixes } from "./cloudflare-cache.js";

describe("Cloudflare media cache purge", () => {
  it("purges only the removed media path prefixes", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
    await purgeCloudflarePrefixes({
      zoneId: "zone-id",
      apiToken: "secret-token",
      publicUrl: "https://media.example.com/",
      prefixes: ["published/media-id/"],
      fetcher,
    });
    expect(fetcher).toHaveBeenCalledWith(
      "https://api.cloudflare.com/client/v4/zones/zone-id/purge_cache",
      expect.objectContaining({
        method: "POST",
        headers: { Authorization: "Bearer secret-token", "Content-Type": "application/json" },
        body: JSON.stringify({ prefixes: ["https://media.example.com/published/media-id/"] }),
      }),
    );
  });

  it("fails closed when Cloudflare rejects the purge", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ success: false, errors: [{ message: "permission denied" }] }),
          { status: 403 },
        ),
      );
    await expect(
      purgeCloudflarePrefixes({
        zoneId: "zone-id",
        apiToken: "secret-token",
        publicUrl: "https://media.example.com",
        prefixes: ["published/media-id/"],
        fetcher,
      }),
    ).rejects.toThrow("permission denied");
  });
});

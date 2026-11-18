export async function purgeCloudflarePrefixes(options: {
  zoneId: string;
  apiToken: string;
  publicUrl: string;
  prefixes: string[];
  fetcher?: typeof fetch;
}): Promise<void> {
  if (options.prefixes.length === 0) return;
  const baseUrl = options.publicUrl.replace(/\/+$/, "");
  const prefixes = options.prefixes.map((prefix) => `${baseUrl}/${prefix.replace(/^\/+/, "")}`);
  const response = await (options.fetcher ?? fetch)(
    `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(options.zoneId)}/purge_cache`,
    {
      method: "POST",
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: `Bearer ${options.apiToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ prefixes }),
    },
  );
  let result: { success?: boolean; errors?: Array<{ message?: string }> };
  try {
    result = (await response.json()) as typeof result;
  } catch {
    throw new Error(`Cloudflare cache purge returned invalid JSON (HTTP ${response.status})`);
  }
  if (!response.ok || result.success !== true) {
    const reason = result.errors
      ?.map((error) => error.message)
      .filter(Boolean)
      .join("; ");
    throw new Error(
      `Cloudflare cache purge failed (HTTP ${response.status})${reason ? `: ${reason}` : ""}`,
    );
  }
}

import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

// Run inside the recovered worker, before removing a newly published fixture.
// Read-only: never accelerate expiry or change the task lease or availability.
export async function observeCleanup({ assets, head, observe, report, wait = sleep }) {
  const counts = {
    publicKeys: assets.filter((a) => a.storage_scope === "PUBLIC").length,
    privateKeys: assets.filter((a) => a.storage_scope === "PRIVATE").length,
  };
  assert.ok(counts.publicKeys && counts.privateKeys, "Expected both public and private assets");
  for (const asset of assets) assert.ok(await head(asset), "Missing asset before removal");
  const initial = await observe();
  assert.equal(initial.publication, "PUBLISHED", "Start the observer before deletion");
  assert.ok(initial.expiry, "Missing fixture upload expiry");
  const start = Date.now();
  const deadline = Math.max(start, Date.parse(initial.expiry)) + 180_000;
  report({ phase: "ready", ...counts, expiry: initial.expiry });
  let phase;
  while (Date.now() < deadline) {
    const state = await observe();
    assert.ok(!state.failed, "Deletion or follow-up invalidation failed");
    if (state.deletion === "DONE" && state.invalidated) {
      assert.ok(state.reconciled, "Missing second sweep");
      assert.equal(state.publication, "REMOVED");
      assert.equal(state.remaining, 0);
      assert.equal(state.live, 0);
      for (const asset of assets) assert.equal(await head(asset), null, "Asset still readable");
      report({ phase: "complete", ...state, missingKeys: assets.length });
      return;
    }
    const next = state.live ? "awaiting-expiry" : state.reconciled ? "reconciling" : "waiting";
    if (state.deletion && phase !== next) {
      report({ phase: next, ...state });
      phase = next;
    }
    await wait(3000);
  }
  throw new Error("Cleanup did not complete by the observation deadline");
}

async function main(mediaId) {
  assert.match(mediaId, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/);
  const { createDatabase } = await import("@streamflow/database");
  const { createObjectStore } = await import("@streamflow/storage");
  const env = process.env;
  assert.equal(env.STORAGE_PROVIDER, "minio");
  const store = createObjectStore({
    provider: "minio",
    endpoint: env.STORAGE_ENDPOINT,
    publicBucket: env.STORAGE_BUCKET_NAME,
    privateBucket: env.STORAGE_PRIVATE_BUCKET_NAME,
    accessKeyId: env.STORAGE_ACCESS_KEY_ID,
    secretAccessKey: env.STORAGE_SECRET_ACCESS_KEY,
  });
  const db = createDatabase(env.DATABASE_URL);
  try {
    const assets = await db.client`
      SELECT storage_scope, object_key FROM media_assets WHERE media_id = ${mediaId}::uuid
    `;
    await observeCleanup({
      assets,
      head: (asset) =>
        store.head(asset.storage_scope, asset.object_key, AbortSignal.timeout(10000)),
      report: (event) =>
        console.log(JSON.stringify({ observedAt: new Date().toISOString(), ...event })),
      observe: async () => {
        const [row] = await db.client`
          SELECT m.publication_status AS publication, d.status AS deletion, d.available_at AS scheduled,
            d.payload->>'reconcile' = 'true' AS reconciled,
            (SELECT max(expires_at) FROM upload_sessions WHERE media_id = m.id) AS expiry,
            (SELECT count(*)::int FROM upload_sessions WHERE media_id = m.id AND expires_at > now()) AS live,
            (SELECT count(*)::int FROM media_assets WHERE media_id = m.id) AS remaining,
            EXISTS (SELECT 1 FROM media_tasks WHERE media_id = m.id AND kind = 'INVALIDATE_CACHE'
              AND created_at >= d.updated_at AND status = 'DONE') AS invalidated,
            d.status = 'FAILED' OR EXISTS (SELECT 1 FROM media_tasks WHERE media_id = m.id
              AND kind = 'INVALIDATE_CACHE' AND created_at >= d.updated_at AND status = 'FAILED') AS failed
          FROM media m LEFT JOIN media_tasks d ON d.media_id = m.id AND d.kind = 'DELETE'
          WHERE m.id = ${mediaId}::uuid ORDER BY d.created_at DESC LIMIT 1
        `;
        assert.ok(row, "Missing fixture");
        return row;
      },
    });
  } finally {
    await db.close();
  }
}

if (
  process.argv[1] === "-" ||
  (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
) {
  await main(process.argv[2]);
}

import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { expect, it } from "vitest";
import { listMediaKeyset } from "../src/catalog-repository.js";
import { createDatabase } from "../src/client.js";
import { listFavorites } from "../src/library-repository.js";
import { getMigrationsFolder, runMigrations } from "../src/migrate.js";
import { getContinueWatching, listPlaybackHistory } from "../src/playback-repository.js";
import { getPlaylistDetail, listPlaylistsForUser } from "../src/playlist-repository.js";
import { runSeed } from "../src/seed.js";
import { publishMediaFixture, startTestDatabase } from "./test-helper.js";

it("upgrades the pre-moderation database while preserving asset and library references", async () => {
  const testDb = await startTestDatabase();
  const db = createDatabase(testDb.databaseUrl);
  const legacyFolder = await mkdtemp(join(tmpdir(), "streamflow-legacy-migrations-"));
  try {
    const migrations = getMigrationsFolder();
    const journal = JSON.parse(await readFile(join(migrations, "meta/_journal.json"), "utf8"));
    const lastLegacy = journal.entries.findIndex(
      ({ tag }: { tag: string }) => tag === "0006_automatic_media_classification",
    );
    expect(lastLegacy).toBeGreaterThanOrEqual(0);
    journal.entries = journal.entries.slice(0, lastLegacy + 1);
    await mkdir(join(legacyFolder, "meta"));
    await writeFile(join(legacyFolder, "meta/_journal.json"), JSON.stringify(journal));
    await Promise.all(
      journal.entries.map(({ tag }: { tag: string }) =>
        copyFile(join(migrations, `${tag}.sql`), join(legacyFolder, `${tag}.sql`)),
      ),
    );
    await migrate(drizzle(db.client), { migrationsFolder: legacyFolder });

    const owner = randomUUID();
    const other = randomUUID();
    const media = randomUUID();
    const ambiguous = randomUUID();
    const playlist = randomUUID();
    const objectKey = `hls/${media}/master.m3u8`;
    await db.client.begin(async (tx) => {
      await tx`INSERT INTO users (id, email, password_hash)
        VALUES (${owner}::uuid, 'legacy-owner@example.test', 'unused'),
          (${other}::uuid, 'legacy-other@example.test', 'unused')`;
      await tx`INSERT INTO media (id, type, title, slug, status, metadata, classification_labels, published_at)
        VALUES (${media}::uuid, 'VIDEO', 'Legacy upload', 'video-nature-in-motion', 'READY',
          '{"version":1,"tags":{}}'::jsonb, ARRAY['video-hd'], '2026-11-01T00:00:00Z'),
          (${ambiguous}::uuid, 'AUDIO', 'Ambiguous upload', 'ambiguous-upload', 'READY',
            NULL, '{}', '2026-11-01T00:00:00Z')`;
      await tx`INSERT INTO media_assets (media_id, kind, object_key, size_bytes, mime_type)
        VALUES (${media}::uuid, 'HLS_PLAYLIST', ${objectKey}, 24, 'application/vnd.apple.mpegurl')`;
      await tx`INSERT INTO upload_sessions
        (user_id, media_id, object_key, filename, mime_type, expected_size, status, expires_at)
        VALUES (${owner}::uuid, ${media}::uuid, 'raw/legacy.mp4', 'legacy.mp4', 'video/mp4', 24, 'UPLOADED', now()),
          (${owner}::uuid, ${ambiguous}::uuid, 'raw/one.mp3', 'one.mp3', 'audio/mpeg', 24, 'UPLOADED', now()),
          (${other}::uuid, ${ambiguous}::uuid, 'raw/two.mp3', 'two.mp3', 'audio/mpeg', 24, 'UPLOADED', now())`;
      await tx`INSERT INTO favorites (user_id, media_id) VALUES (${owner}::uuid, ${media}::uuid)`;
      await tx`INSERT INTO playlists (id, owner_id, name) VALUES (${playlist}::uuid, ${owner}::uuid, 'Legacy list')`;
      await tx`INSERT INTO playlist_items (playlist_id, media_id, position) VALUES (${playlist}::uuid, ${media}::uuid, 0)`;
      await tx`INSERT INTO playback_progress (user_id, media_id, position_ms) VALUES (${owner}::uuid, ${media}::uuid, 1729)`;
    });

    await runMigrations(testDb.databaseUrl);
    await runMigrations(testDb.databaseUrl);
    const [migrated] = await db.client`
      SELECT owner_id, status, processing_status, moderation_status, publication_status,
        metadata, classification_labels, published_at::text
      FROM media WHERE id = ${media}::uuid
    `;
    expect(migrated).toMatchObject({
      owner_id: owner,
      status: "DRAFT",
      processing_status: "AWAITING_UPLOAD",
      moderation_status: "DRAFT",
      publication_status: "UNPUBLISHED",
      metadata: { version: 1, tags: {} },
      classification_labels: ["video-hd"],
    });
    expect(migrated.published_at).toContain("2026-11-01");
    const [uncertain] = await db.client`SELECT owner_id FROM media WHERE id = ${ambiguous}::uuid`;
    expect(uncertain.owner_id).toBeNull();
    expect(await listMediaKeyset(db.db, { limit: 10 })).toMatchObject({ items: [] });
    expect(await listFavorites(db.db, owner)).toEqual([]);
    expect(await listPlaybackHistory(db.db, owner)).toEqual([]);
    expect(await getContinueWatching(db.db, owner)).toEqual([]);
    expect(await getPlaylistDetail(db.db, playlist, owner)).toMatchObject({ items: [] });
    expect(await listPlaylistsForUser(db.db, owner)).toMatchObject([{ itemCount: 0 }]);

    const [retained] = await db.client`
      SELECT asset.object_key, item.position, progress.position_ms
      FROM favorites favorite JOIN playlist_items item USING (media_id)
      JOIN playback_progress progress USING (media_id)
      JOIN media_assets asset USING (media_id)
      WHERE favorite.user_id = ${owner}::uuid AND item.playlist_id = ${playlist}::uuid
        AND progress.user_id = favorite.user_id AND favorite.media_id = ${media}::uuid
    `;
    expect(retained).toEqual({ object_key: objectKey, position: 0, position_ms: 1729 });

    await publishMediaFixture(db.db, media);
    await runSeed(testDb.databaseUrl);
    expect((await listMediaKeyset(db.db, { limit: 20 })).items.map(({ id }) => id)).toEqual([
      media,
    ]);
  } finally {
    await Promise.all([db.close(), rm(legacyFolder, { recursive: true, force: true })]);
    await testDb.cleanup();
  }
}, 30_000);

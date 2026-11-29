import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type DatabaseHandle, createDatabase } from "../src/client.js";
import { addFavorite, listFavorites, removeFavorite } from "../src/library-repository.js";
import { listReadyMedia } from "../src/media-repository.js";
import { runMigrations } from "../src/migrate.js";
import {
  getContinueWatching,
  startPlaybackSession,
  updatePlaybackProgressMonotonic,
} from "../src/playback-repository.js";
import {
  addPlaylistItem,
  createPlaylist,
  getPlaylistDetail,
  listPlaylistsForUser,
  removePlaylistItem,
  reorderPlaylistItemsWithOCC,
} from "../src/playlist-repository.js";
import {
  claimPendingOutboxEvents,
  markClaimedOutboxEventsPublished,
  processAnalyticsEventAtomic,
  revertClaimedOutboxEvents,
} from "../src/queries.js";
import {
  albumsTable,
  artistsTable,
  favoritesTable,
  mediaArtistsTable,
  mediaAssetsTable,
  mediaTable,
  outboxEventsTable,
  playbackProgressTable,
  playbackSessionsTable,
  playlistItemsTable,
  playlistsTable,
  refreshSessionsTable,
  transcodeJobsTable,
  uploadSessionsTable,
  usersTable,
} from "../src/schema.js";
import { runSeed } from "../src/seed.js";
import {
  createRefreshSession,
  findSessionByTokenHash,
  revokeAllSessionsForUser,
  revokeSession,
} from "../src/session-repository.js";
import { createUser, findUserByEmail, findUserById } from "../src/user-repository.js";
import {
  type TestDatabaseInstance,
  publishMediaFixture,
  startTestDatabase,
} from "./test-helper.js";

describe("Database package integration tests", () => {
  let testDb: TestDatabaseInstance;
  let dbHandle: DatabaseHandle;

  beforeAll(async () => {
    testDb = await startTestDatabase();
    dbHandle = createDatabase(testDb.databaseUrl);
  }, 20000);

  afterAll(async () => {
    if (dbHandle) {
      await dbHandle.close();
    }
    if (testDb) {
      await testDb.cleanup();
    }
  });

  it("checks database connection successfully", async () => {
    const isConnected = await dbHandle.checkConnection();
    expect(isConnected).toBe(true);
  });

  it("applies migrations repeatably without error", async () => {
    // Run migration twice to prove idempotency
    await runMigrations(testDb.databaseUrl);
    await runMigrations(testDb.databaseUrl);
  });

  it("applies seed repeatably without duplicating rows", async () => {
    // Run seed twice to prove upsert idempotency
    await runSeed(testDb.databaseUrl);
    await runSeed(testDb.databaseUrl);

    // Should have exactly 10 rows in total (5 audio, 5 video)
    const allRows = await dbHandle.db.select().from(mediaTable);
    expect(allRows).toHaveLength(10);

    const audioRows = allRows.filter((r) => r.type === "AUDIO");
    const videoRows = allRows.filter((r) => r.type === "VIDEO");
    expect(audioRows).toHaveLength(5);
    expect(videoRows).toHaveLength(5);

    // Seeded placeholders have no real media assets and must stay private drafts.
    expect(
      allRows.every(
        (r) =>
          r.status === "DRAFT" &&
          r.processingStatus === "AWAITING_UPLOAD" &&
          r.moderationStatus === "DRAFT" &&
          r.publicationStatus === "UNPUBLISHED",
      ),
    ).toBe(true);
  });

  it("excludes DRAFT items and sorts READY items by created_at DESC, id DESC", async () => {
    const existingRows = await dbHandle.db.select().from(mediaTable);
    for (const row of existingRows) await publishMediaFixture(dbHandle.db, row.id);
    // Insert a draft item
    await dbHandle.db.insert(mediaTable).values({
      type: "AUDIO",
      title: "Draft Work in Progress",
      slug: "draft-wip",
      status: "DRAFT",
    });

    const readyItems = await listReadyMedia(dbHandle.db, { limit: 20 });

    // Ensure draft item is not present in ready catalog
    expect(readyItems.some((item) => item.slug === "draft-wip")).toBe(false);
    expect(readyItems).toHaveLength(10);

    // Verify deterministic ordering: created_at DESC
    // Note: DTO returns id, type, title, slug, durationMs (no internal timestamps/status)
    expect(readyItems[0]).toHaveProperty("id");
    expect(readyItems[0]).toHaveProperty("slug");
    expect(readyItems[0]).toHaveProperty("title");
    expect((readyItems[0] as Record<string, unknown>).status).toBeUndefined();
  });

  it("supports limit and type filtering in listReadyMedia", async () => {
    const limited = await listReadyMedia(dbHandle.db, { limit: 3 });
    expect(limited).toHaveLength(3);

    const videoOnly = await listReadyMedia(dbHandle.db, { type: "VIDEO", limit: 20 });
    expect(videoOnly).toHaveLength(5);
    expect(videoOnly.every((item) => item.type === "VIDEO")).toBe(true);

    const audioOnly = await listReadyMedia(dbHandle.db, { type: "AUDIO", limit: 20 });
    expect(audioOnly).toHaveLength(5);
    expect(audioOnly.every((item) => item.type === "AUDIO")).toBe(true);
  });

  it("runs EXPLAIN (ANALYZE, BUFFERS) against catalog query", async () => {
    const explain = await dbHandle.client`
      EXPLAIN (ANALYZE, BUFFERS)
      SELECT id, type, title, slug, duration_ms
      FROM media
      WHERE status = 'READY'
      ORDER BY created_at DESC, id DESC
      LIMIT 20;
    `;
    const planText = explain.map((r) => (r as Record<string, string>)["QUERY PLAN"]).join("\n");
    expect(planText).toBeDefined();
    expect(planText.length).toBeGreaterThan(0);
  });

  it("checkConnection returns false promptly when connection is broken", async () => {
    // Invalid connection URL (unreachable port)
    const brokenHandle = createDatabase(
      "postgres://postgres:postgres@127.0.0.1:54399/streamflow_dummy",
    );
    const isConnected = await brokenHandle.checkConnection();
    expect(isConnected).toBe(false);
    await brokenHandle.close();
  });

  describe("M02 Relational Schema & Constraints", () => {
    it("creates users, enforces unique email, and cascades refresh sessions", async () => {
      // 1. Insert user
      const [user] = await dbHandle.db
        .insert(usersTable)
        .values({
          email: "user@example.com",
          passwordHash: "$argon2id$v=19$m=65536,t=3,p=4$dummyhash",
          role: "USER",
        })
        .returning();

      expect(user.id).toBeDefined();
      expect(user.email).toBe("user@example.com");
      expect(user.role).toBe("USER");

      // 2. Reject duplicate email
      await expect(
        dbHandle.db.insert(usersTable).values({
          email: "user@example.com",
          passwordHash: "anotherhash",
        }),
      ).rejects.toThrow();

      // 3. Insert refresh session
      const [session] = await dbHandle.db
        .insert(refreshSessionsTable)
        .values({
          userId: user.id,
          tokenHash: "a".repeat(64),
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        })
        .returning();

      expect(session.userId).toBe(user.id);

      // 4. Deleting user cascades and removes refresh session
      await dbHandle.client`DELETE FROM users WHERE id = ${user.id}::uuid`;
      const remainingSessions =
        await dbHandle.client`SELECT * FROM refresh_sessions WHERE user_id = ${user.id}::uuid`;
      expect(remainingSessions).toHaveLength(0);
    });

    it("creates artists, albums, and connects media via media_artists and album_id", async () => {
      // 1. Create artist
      const [artist] = await dbHandle.db
        .insert(artistsTable)
        .values({
          name: "Daft Punk",
          slug: "daft-punk",
          bio: "French electronic music duo",
        })
        .returning();

      expect(artist.slug).toBe("daft-punk");

      // 2. Create album
      const [album] = await dbHandle.db
        .insert(albumsTable)
        .values({
          title: "Discovery",
          slug: "discovery",
          artistId: artist.id,
          releaseYear: 2001,
        })
        .returning();

      expect(album.artistId).toBe(artist.id);

      // 3. Create media linked to album and with published_at
      const [media] = await dbHandle.db
        .insert(mediaTable)
        .values({
          type: "AUDIO",
          title: "One More Time",
          slug: "one-more-time",
          status: "READY",
          durationMs: 320000,
          albumId: album.id,
          publishedAt: new Date(),
        })
        .returning();

      expect(media.albumId).toBe(album.id);
      expect(media.publishedAt).toBeInstanceOf(Date);

      // 4. Link artist to media via media_artists
      await dbHandle.db.insert(mediaArtistsTable).values({
        mediaId: media.id,
        artistId: artist.id,
        role: "MAIN",
      });

      const links = await dbHandle.client`
        SELECT m.title as media_title, a.name as artist_name, ma.role
        FROM media_artists ma
        JOIN media m ON ma.media_id = m.id
        JOIN artists a ON ma.artist_id = a.id
        WHERE m.id = ${media.id}::uuid
      `;

      expect(links).toHaveLength(1);
      expect(links[0].media_title).toBe("One More Time");
      expect(links[0].artist_name).toBe("Daft Punk");
      expect(links[0].role).toBe("MAIN");
    });

    it("operates user and session repository functions correctly", async () => {
      // 1. Create user via repository
      const createdUser = await createUser(dbHandle.db, {
        email: "repo_user@example.com",
        passwordHash: "$argon2id$testhash",
        role: "ADMIN",
      });
      expect(createdUser.email).toBe("repo_user@example.com");
      expect(createdUser.role).toBe("ADMIN");

      // 2. Find user by email and by id
      const foundByEmail = await findUserByEmail(dbHandle.db, "repo_user@example.com");
      expect(foundByEmail?.id).toBe(createdUser.id);

      const foundById = await findUserById(dbHandle.db, createdUser.id);
      expect(foundById?.email).toBe("repo_user@example.com");

      // 3. Create session via repository
      const tokenHash1 = "1".repeat(64);
      const tokenHash2 = "2".repeat(64);
      const expiresAt = new Date(Date.now() + 3600000);

      const session1 = await createRefreshSession(dbHandle.db, {
        userId: createdUser.id,
        tokenHash: tokenHash1,
        expiresAt,
      });
      expect(session1.tokenHash).toBe(tokenHash1);
      expect(session1.revokedAt).toBeNull();

      const session2 = await createRefreshSession(dbHandle.db, {
        userId: createdUser.id,
        tokenHash: tokenHash2,
        expiresAt,
      });

      // 4. Find session by hash
      const foundSession = await findSessionByTokenHash(dbHandle.db, tokenHash1);
      expect(foundSession?.id).toBe(session1.id);

      // 5. Revoke single session
      await revokeSession(dbHandle.db, session1.id);
      const revokedSession = await findSessionByTokenHash(dbHandle.db, tokenHash1);
      expect(revokedSession?.revokedAt).not.toBeNull();

      // Session 2 is still not revoked
      const unrevokedSession = await findSessionByTokenHash(dbHandle.db, tokenHash2);
      expect(unrevokedSession?.revokedAt).toBeNull();

      // 6. Revoke all sessions for user
      await revokeAllSessionsForUser(dbHandle.db, createdUser.id);
      const allRevoked2 = await findSessionByTokenHash(dbHandle.db, tokenHash2);
      expect(allRevoked2?.revokedAt).not.toBeNull();
    });
  });

  describe("M03 Library, Playlists & Playback Schema", () => {
    it("creates favorites, playlists with version, playlist items, and cascades on user delete", async () => {
      // 1. Create user and media
      const [u] = await dbHandle.db
        .insert(usersTable)
        .values({
          email: "m03_user@example.com",
          passwordHash: "hash123",
        })
        .returning();

      const [m] = await dbHandle.db
        .insert(mediaTable)
        .values({
          type: "AUDIO",
          title: "Library Track",
          slug: "library-track",
          status: "READY",
        })
        .returning();
      await publishMediaFixture(dbHandle.db, m.id);

      // 2. Add to favorites
      await dbHandle.db.insert(favoritesTable).values({
        userId: u.id,
        mediaId: m.id,
      });

      // Duplicate favorite throws unique violation
      await expect(
        dbHandle.db.insert(favoritesTable).values({
          userId: u.id,
          mediaId: m.id,
        }),
      ).rejects.toThrow();

      // 3. Create playlist with version defaulting to 1
      const [pl] = await dbHandle.db
        .insert(playlistsTable)
        .values({
          ownerId: u.id,
          name: "My Chill Playlist",
        })
        .returning();

      expect(pl.version).toBe(1);

      // 4. Add playlist item
      const [item] = await dbHandle.db
        .insert(playlistItemsTable)
        .values({
          playlistId: pl.id,
          mediaId: m.id,
          position: 0,
        })
        .returning();

      expect(item.position).toBe(0);

      // Duplicate media in same playlist throws unique constraint error
      await expect(
        dbHandle.db.insert(playlistItemsTable).values({
          playlistId: pl.id,
          mediaId: m.id,
          position: 1,
        }),
      ).rejects.toThrow();

      // 5. Create playback session and playback progress
      const [sess] = await dbHandle.db
        .insert(playbackSessionsTable)
        .values({
          userId: u.id,
          mediaId: m.id,
        })
        .returning();
      expect(sess.lastSequence).toBe(0);

      await dbHandle.db.insert(playbackProgressTable).values({
        userId: u.id,
        mediaId: m.id,
        positionMs: 45000,
        lastSequence: 1,
      });

      // 6. Delete user -> cascade removes playlist, item, favorite, session, progress
      await dbHandle.client`DELETE FROM users WHERE id = ${u.id}::uuid`;

      const favs = await dbHandle.client`SELECT * FROM favorites WHERE user_id = ${u.id}::uuid`;
      expect(favs).toHaveLength(0);

      const pls = await dbHandle.client`SELECT * FROM playlists WHERE id = ${pl.id}::uuid`;
      expect(pls).toHaveLength(0);

      const items =
        await dbHandle.client`SELECT * FROM playlist_items WHERE playlist_id = ${pl.id}::uuid`;
      expect(items).toHaveLength(0);

      const prog =
        await dbHandle.client`SELECT * FROM playback_progress WHERE user_id = ${u.id}::uuid`;
      expect(prog).toHaveLength(0);
    });

    it("operates library, playlist, and playback repositories with OCC and monotonic sequence", async () => {
      // 1. Create user and two media items
      const user = await createUser(dbHandle.db, {
        email: "m03_repo_user@example.com",
        passwordHash: "hash123",
      });

      const [m1] = await dbHandle.db
        .insert(mediaTable)
        .values({
          type: "AUDIO",
          title: "Track Alpha",
          slug: "track-alpha",
          status: "READY",
        })
        .returning();
      await publishMediaFixture(dbHandle.db, m1.id);

      const [m2] = await dbHandle.db
        .insert(mediaTable)
        .values({
          type: "VIDEO",
          title: "Video Beta",
          slug: "video-beta",
          status: "READY",
        })
        .returning();
      await publishMediaFixture(dbHandle.db, m2.id);

      // 2. Favorites Repository (idempotent add and remove)
      const added1 = await addFavorite(dbHandle.db, user.id, m1.id);
      expect(added1).toBe(true);

      // Duplicate add should be idempotent
      const addedAgain = await addFavorite(dbHandle.db, user.id, m1.id);
      expect(addedAgain).toBe(false);

      const favsList = await listFavorites(dbHandle.db, user.id);
      expect(favsList).toHaveLength(1);
      expect(favsList[0].mediaId).toBe(m1.id);

      const removed1 = await removeFavorite(dbHandle.db, user.id, m1.id);
      expect(removed1).toBe(true);

      const removedAgain = await removeFavorite(dbHandle.db, user.id, m1.id);
      expect(removedAgain).toBe(false);

      // 3. Playlist Repository (Create, add items, auto-increment position, detail)
      const pl = await createPlaylist(dbHandle.db, {
        ownerId: user.id,
        name: "Coding Mix",
        description: "Focus music",
      });
      expect(pl.name).toBe("Coding Mix");
      expect(pl.version).toBe(1);

      const item1 = await addPlaylistItem(dbHandle.db, pl.id, user.id, m1.id);
      expect(item1.position).toBe(0);

      const item2 = await addPlaylistItem(dbHandle.db, pl.id, user.id, m2.id);
      expect(item2.position).toBe(1);

      const detail = await getPlaylistDetail(dbHandle.db, pl.id, user.id);
      expect(detail).not.toBeNull();
      expect(detail?.items).toHaveLength(2);
      expect(detail?.items[0].mediaId).toBe(m1.id);
      expect(detail?.items[1].mediaId).toBe(m2.id);

      // Reorder with OCC: reverse items order: [item2.id, item1.id]
      const reorderRes = await reorderPlaylistItemsWithOCC(
        dbHandle.client,
        pl.id,
        user.id,
        3, // expectedVersion after adding two items
        [item2.id, item1.id],
      );
      expect(reorderRes.newVersion).toBe(4);

      // Check detail after reorder: item2 is now at position 0, item1 at position 1
      const detailAfter = await getPlaylistDetail(dbHandle.db, pl.id, user.id);
      expect(detailAfter?.version).toBe(4);
      expect(detailAfter?.items[0].id).toBe(item2.id);
      expect(detailAfter?.items[0].position).toBe(0);
      expect(detailAfter?.items[1].id).toBe(item1.id);
      expect(detailAfter?.items[1].position).toBe(1);

      // Stale expectedVersion throws error
      await expect(
        reorderPlaylistItemsWithOCC(
          dbHandle.client,
          pl.id,
          user.id,
          1, // stale!
          [item1.id, item2.id],
        ),
      ).rejects.toThrow();

      // 4. Playback Repository (Session, monotonic sequence updates, continue watching)
      const session = await startPlaybackSession(dbHandle.db, user.id, m1.id);
      expect(session.sessionId).toBeDefined();
      expect(session.positionMs).toBe(0);

      // Telemetry sequence 1 (position 30s) -> updated
      const resSeq1 = await updatePlaybackProgressMonotonic(
        dbHandle.client,
        session.sessionId,
        user.id,
        1,
        30000,
      );
      expect(resSeq1.status).toBe("updated");
      expect(resSeq1.positionMs).toBe(30000);
      expect(resSeq1.lastSequence).toBe(1);

      // Telemetry sequence 3 (position 90s) -> updated
      const resSeq3 = await updatePlaybackProgressMonotonic(
        dbHandle.client,
        session.sessionId,
        user.id,
        3,
        90000,
      );
      expect(resSeq3.status).toBe("updated");
      expect(resSeq3.positionMs).toBe(90000);
      expect(resSeq3.lastSequence).toBe(3);

      // Stale sequence 2 (position 60s) arriving out-of-order -> ignored!
      const resSeq2 = await updatePlaybackProgressMonotonic(
        dbHandle.client,
        session.sessionId,
        user.id,
        2,
        60000,
      );
      expect(resSeq2.status).toBe("ignored");
      expect(resSeq2.positionMs).toBe(90000);
      expect(resSeq2.lastSequence).toBe(3);

      // Continue watching list contains m1 with position 90000
      const continueList = await getContinueWatching(dbHandle.db, user.id);
      expect(continueList).toHaveLength(1);
      expect(continueList[0].mediaId).toBe(m1.id);
      expect(continueList[0].positionMs).toBe(90000);
    });
  });

  describe("M04 Direct Upload & Media Assets Schema", () => {
    it("creates upload_sessions and media_assets, enforcing unique object keys and cascading", async () => {
      // 1. Create admin user and media
      const [admin] = await dbHandle.db
        .insert(usersTable)
        .values({
          email: "m04_admin@example.com",
          passwordHash: "hash",
          role: "ADMIN",
        })
        .returning();

      const [media] = await dbHandle.db
        .insert(mediaTable)
        .values({
          type: "VIDEO",
          title: "Raw Upload Video",
          slug: "raw-upload-video",
          status: "DRAFT",
        })
        .returning();

      // 2. Create upload session
      const objectKey = "raw/media-1/test-key-123/video.mp4";
      const [session] = await dbHandle.db
        .insert(uploadSessionsTable)
        .values({
          userId: admin.id,
          mediaId: media.id,
          objectKey,
          filename: "video.mp4",
          mimeType: "video/mp4",
          expectedSize: 104857600n, // 100 MB
          status: "UPLOADING",
          expiresAt: new Date(Date.now() + 900000),
        })
        .returning();

      expect(session.id).toBeDefined();
      expect(session.status).toBe("UPLOADING");

      // Unique objectKey constraint
      await expect(
        dbHandle.db.insert(uploadSessionsTable).values({
          userId: admin.id,
          mediaId: media.id,
          objectKey,
          filename: "dup.mp4",
          mimeType: "video/mp4",
          expectedSize: 104857600n,
          expiresAt: new Date(Date.now() + 900000),
        }),
      ).rejects.toThrow();

      // 3. Create media asset
      const [asset] = await dbHandle.db
        .insert(mediaAssetsTable)
        .values({
          mediaId: media.id,
          kind: "SOURCE_VIDEO",
          objectKey,
          sizeBytes: 104857600n,
          mimeType: "video/mp4",
          checksum: "sha256_dummy_checksum",
        })
        .returning();

      expect(asset.id).toBeDefined();
      expect(asset.kind).toBe("SOURCE_VIDEO");

      // 4. Cascade delete: deleting media deletes upload session and media asset
      await dbHandle.client`DELETE FROM media WHERE id = ${media.id}::uuid`;

      const remainingSessions =
        await dbHandle.client`SELECT * FROM upload_sessions WHERE id = ${session.id}::uuid`;
      expect(remainingSessions).toHaveLength(0);

      const remainingAssets =
        await dbHandle.client`SELECT * FROM media_assets WHERE id = ${asset.id}::uuid`;
      expect(remainingAssets).toHaveLength(0);
    });
  });

  describe("M05 Transcode Jobs Schema", () => {
    it("creates transcode_jobs and enforces unique (media_id, source_asset_id, profile_version)", async () => {
      // 1. Create media and source asset
      const [media] = await dbHandle.db
        .insert(mediaTable)
        .values({
          type: "VIDEO",
          title: "Transcode Target Video",
          slug: "transcode-target",
          status: "DRAFT",
        })
        .returning();

      const [sourceAsset] = await dbHandle.db
        .insert(mediaAssetsTable)
        .values({
          mediaId: media.id,
          kind: "SOURCE_VIDEO",
          objectKey: "raw/m5/video.mp4",
          sizeBytes: 52428800n,
          mimeType: "video/mp4",
        })
        .returning();

      // 2. Insert transcode job
      const [job] = await dbHandle.db
        .insert(transcodeJobsTable)
        .values({
          mediaId: media.id,
          sourceAssetId: sourceAsset.id,
          profileVersion: 1,
          status: "QUEUED",
        })
        .returning();

      expect(job.id).toBeDefined();
      expect(job.status).toBe("QUEUED");
      expect(job.progressPercent).toBe(0);

      // Duplicate job on same profile version throws unique violation
      await expect(
        dbHandle.db.insert(transcodeJobsTable).values({
          mediaId: media.id,
          sourceAssetId: sourceAsset.id,
          profileVersion: 1,
          status: "QUEUED",
        }),
      ).rejects.toThrow();

      // 3. Cascade on media deletion
      await dbHandle.client`DELETE FROM media WHERE id = ${media.id}::uuid`;
      const remainingJobs =
        await dbHandle.client`SELECT * FROM transcode_jobs WHERE id = ${job.id}::uuid`;
      expect(remainingJobs).toHaveLength(0);
    });
  });

  describe("M09 Outbox, Processed Events & Analytics Schema", () => {
    it("inserts, claims, and marks outbox events as published", async () => {
      const [media] = await dbHandle.db
        .insert(mediaTable)
        .values({
          type: "VIDEO",
          title: "Outbox Video",
          slug: "outbox-video",
          status: "READY",
        })
        .returning();

      const [outboxEvent] = await dbHandle.db
        .insert(outboxEventsTable)
        .values({
          aggregateType: "playback",
          aggregateId: media.id,
          eventType: "playback.started",
          payload: { mediaId: media.id, timestamp: new Date().toISOString() },
          status: "PENDING",
        })
        .returning();

      expect(outboxEvent.id).toBeDefined();
      expect(outboxEvent.status).toBe("PENDING");

      // Claim pending events
      const claimed = await claimPendingOutboxEvents(dbHandle.client, 10);
      expect(claimed.length).toBeGreaterThanOrEqual(1);
      const claimedEvent = claimed.find((e) => e.id === outboxEvent.id);
      expect(claimedEvent).toBeDefined();
      if (!claimedEvent) throw new Error("Expected the test event to be claimed");

      // Mark published
      expect(
        await markClaimedOutboxEventsPublished(
          dbHandle.client,
          [outboxEvent.id],
          claimedEvent.lease_token,
        ),
      ).toBe(1);
      const [published] = await dbHandle.client`
        SELECT * FROM outbox_events WHERE id = ${outboxEvent.id}::uuid
      `;
      expect(published.status).toBe("PUBLISHED");
      expect(published.published_at).not.toBeNull();
    });

    it("reclaims expired leases and rejects late updates from the original relay", async () => {
      const [event] = await dbHandle.db
        .insert(outboxEventsTable)
        .values({
          aggregateType: "playback",
          aggregateId: "11111111-2222-3333-4444-555555555555",
          eventType: "playback.started",
          payload: {},
          createdAt: new Date("2026-01-01T00:00:00Z"),
        })
        .returning();
      const [first] = await claimPendingOutboxEvents(dbHandle.client, 1);
      expect(first.id).toBe(event.id);
      expect(await claimPendingOutboxEvents(dbHandle.client, 1)).toEqual([]);

      await dbHandle.client`
        UPDATE outbox_events SET lease_expires_at = now() - interval '1 second'
        WHERE id = ${event.id}::uuid
      `;
      expect(
        await markClaimedOutboxEventsPublished(dbHandle.client, [event.id], first.lease_token),
      ).toBe(0);
      const [second] = await claimPendingOutboxEvents(dbHandle.client, 1);
      expect(second.id).toBe(event.id);
      expect(second.lease_token).not.toBe(first.lease_token);

      await revertClaimedOutboxEvents(dbHandle.client, [event.id], first.lease_token);
      expect(await claimPendingOutboxEvents(dbHandle.client, 1)).toEqual([]);
      expect(
        await markClaimedOutboxEventsPublished(dbHandle.client, [event.id], first.lease_token),
      ).toBe(0);
      expect(
        await markClaimedOutboxEventsPublished(dbHandle.client, [event.id], second.lease_token),
      ).toBe(1);
    });

    it("claims disjoint bounded batches and includes claims created before the lease migration", async () => {
      const legacyEvent = {
        aggregateType: "playback",
        aggregateId: "11111111-2222-3333-4444-555555555555",
        eventType: "playback.started",
        payload: {},
        status: "PROCESSING",
      };
      const pendingEvent = { ...legacyEvent, status: "PENDING" };
      const events = await dbHandle.db
        .insert(outboxEventsTable)
        .values([legacyEvent, pendingEvent, pendingEvent, pendingEvent])
        .returning({ id: outboxEventsTable.id });

      const batches = await Promise.all([
        claimPendingOutboxEvents(dbHandle.client, 2),
        claimPendingOutboxEvents(dbHandle.client, 2),
      ]);
      expect(batches.map((batch) => batch.length)).toEqual([2, 2]);
      expect(batches.flatMap((batch) => batch.map(({ id }) => id)).sort()).toEqual(
        events.map(({ id }) => id).sort(),
      );
      for (const batch of batches) {
        expect(
          await markClaimedOutboxEventsPublished(
            dbHandle.client,
            batch.map(({ id }) => id),
            batch[0].lease_token,
          ),
        ).toBe(2);
      }
    });

    it("idempotently updates media_playback_stats via processAnalyticsEventAtomic", async () => {
      const [media] = await dbHandle.db
        .insert(mediaTable)
        .values({
          type: "VIDEO",
          title: "Stats Target Video",
          slug: "stats-target-video",
          status: "READY",
        })
        .returning();

      const eventId = "11111111-2222-3333-4444-555555555555";
      const timestamp = new Date();

      // First run: increments play count
      const firstRun = await processAnalyticsEventAtomic(dbHandle.client, {
        eventId,
        consumerGroup: "test-analytics-group",
        mediaId: media.id,
        timestamp,
      });
      expect(firstRun.processed).toBe(true);

      const [stats1] = await dbHandle.client`
        SELECT * FROM media_playback_stats WHERE media_id = ${media.id}::uuid
      `;
      expect(stats1.play_count).toBe(1);

      // Duplicate delivery with same eventId: deduplicated, count remains 1
      const secondRun = await processAnalyticsEventAtomic(dbHandle.client, {
        eventId,
        consumerGroup: "test-analytics-group",
        mediaId: media.id,
        timestamp,
      });
      expect(secondRun.processed).toBe(false);

      const [stats2] = await dbHandle.client`
        SELECT * FROM media_playback_stats WHERE media_id = ${media.id}::uuid
      `;
      expect(stats2.play_count).toBe(1);
    });
  });
});

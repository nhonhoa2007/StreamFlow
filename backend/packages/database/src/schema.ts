import type { DiscoverySource, MediaMetadata, MediaTaskPayload } from "@streamflow/contracts";
import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

export const mediaTypeEnum = pgEnum("media_type", ["AUDIO", "VIDEO"]);
export const mediaStatusEnum = pgEnum("media_status", ["DRAFT", "READY"]);
export const userRoleEnum = pgEnum("user_role", ["USER", "ADMIN"]);
export const artistRoleEnum = pgEnum("artist_role", ["MAIN", "FEATURED", "PRODUCER"]);
export const uploadSessionStatusEnum = pgEnum("upload_session_status", [
  "UPLOADING",
  "UPLOADED",
  "EXPIRED",
  "FAILED",
]);
export const assetKindEnum = pgEnum("asset_kind", [
  "SOURCE_AUDIO",
  "SOURCE_VIDEO",
  "THUMBNAIL",
  "HLS_PLAYLIST",
  "HLS_SEGMENT",
]);
export const transcodeStatusEnum = pgEnum("transcode_status", [
  "QUEUED",
  "PROCESSING",
  "COMPLETED",
  "FAILED",
]);
export const processingStatusEnum = pgEnum("processing_status", [
  "AWAITING_UPLOAD",
  "QUEUED",
  "PROCESSING",
  "READY",
  "FAILED",
]);
export const moderationStatusEnum = pgEnum("moderation_status", [
  "DRAFT",
  "PENDING_REVIEW",
  "APPROVED",
  "REJECTED",
]);
export const publicationStatusEnum = pgEnum("publication_status", [
  "UNPUBLISHED",
  "PUBLISHING",
  "PUBLISHED",
  "FAILED",
  "REMOVING",
  "REMOVED",
]);
export const mediaTaskKindEnum = pgEnum("media_task_kind", [
  "TRANSCODE",
  "PUBLISH",
  "DELETE",
  "INVALIDATE_CACHE",
]);
export const mediaTaskStatusEnum = pgEnum("media_task_status", [
  "PENDING",
  "CLAIMED",
  "DONE",
  "FAILED",
]);
export const assetStorageScopeEnum = pgEnum("asset_storage_scope", ["PRIVATE", "PUBLIC"]);
export const reviewDecisionEnum = pgEnum("review_decision", ["APPROVED", "REJECTED"]);
export const creatorNotificationKindEnum = pgEnum("creator_notification_kind", [
  "REVIEW_APPROVED",
  "REVIEW_REJECTED",
  "PUBLISHED",
]);
export const uploadQuotaReservationStatusEnum = pgEnum("upload_quota_reservation_status", [
  "RESERVED",
  "CHARGED",
  "RELEASED",
]);

export const usersTable = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: varchar("email", { length: 255 }).notNull(),
    passwordHash: varchar("password_hash", { length: 255 }).notNull(),
    role: userRoleEnum("role").notNull().default("USER"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("users_email_idx").on(table.email)],
);

export const refreshSessionsTable = pgTable(
  "refresh_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    tokenHash: varchar("token_hash", { length: 64 }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("refresh_sessions_token_hash_idx").on(table.tokenHash),
    index("refresh_sessions_user_revoked_idx").on(table.userId, table.revokedAt),
  ],
);

export const artistsTable = pgTable(
  "artists",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: varchar("name", { length: 255 }).notNull(),
    slug: varchar("slug", { length: 255 }).notNull(),
    bio: text("bio"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("artists_slug_idx").on(table.slug)],
);

export const albumsTable = pgTable(
  "albums",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: varchar("title", { length: 255 }).notNull(),
    slug: varchar("slug", { length: 255 }).notNull(),
    artistId: uuid("artist_id").references(() => artistsTable.id, { onDelete: "set null" }),
    releaseYear: integer("release_year"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [uniqueIndex("albums_slug_idx").on(table.slug)],
);

export const mediaTable = pgTable(
  "media",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    type: mediaTypeEnum("type").notNull(),
    title: varchar("title", { length: 255 }).notNull(),
    slug: varchar("slug", { length: 255 }).notNull(),
    status: mediaStatusEnum("status").notNull().default("DRAFT"),
    ownerId: uuid("owner_id").references(() => usersTable.id, { onDelete: "set null" }),
    description: text("description"),
    processingStatus: processingStatusEnum("processing_status")
      .notNull()
      .default("AWAITING_UPLOAD"),
    moderationStatus: moderationStatusEnum("moderation_status").notNull().default("DRAFT"),
    publicationStatus: publicationStatusEnum("publication_status").notNull().default("UNPUBLISHED"),
    version: integer("version").notNull().default(1),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    processingRunId: uuid("processing_run_id"),
    progressPercent: integer("progress_percent").notNull().default(0),
    errorMessage: text("error_message"),
    rejectionReason: text("rejection_reason"),
    durationMs: integer("duration_ms"),
    metadata: jsonb("metadata").$type<MediaMetadata>(),
    classificationLabels: text("classification_labels")
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    albumId: uuid("album_id").references(() => albumsTable.id, { onDelete: "set null" }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("media_slug_idx").on(table.slug),
    index("media_status_published_at_idx").on(
      table.status,
      table.publishedAt.desc(),
      table.id.desc(),
    ),
    index("media_status_created_at_idx").on(table.status, table.createdAt.desc(), table.id.desc()),
    index("media_classification_labels_gin_idx").using("gin", table.classificationLabels),
  ],
);

export const mediaArtistsTable = pgTable(
  "media_artists",
  {
    mediaId: uuid("media_id")
      .notNull()
      .references(() => mediaTable.id, { onDelete: "cascade" }),
    artistId: uuid("artist_id")
      .notNull()
      .references(() => artistsTable.id, { onDelete: "cascade" }),
    role: artistRoleEnum("role").notNull().default("MAIN"),
  },
  (table) => [
    primaryKey({ columns: [table.mediaId, table.artistId] }),
    index("media_artists_artist_id_idx").on(table.artistId),
  ],
);

export const favoritesTable = pgTable(
  "favorites",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    mediaId: uuid("media_id")
      .notNull()
      .references(() => mediaTable.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.mediaId] }),
    index("favorites_media_id_idx").on(table.mediaId),
    index("favorites_user_created_idx").on(
      table.userId,
      table.createdAt.desc(),
      table.mediaId.desc(),
    ),
  ],
);

export const playlistsTable = pgTable(
  "playlists",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 255 }).notNull(),
    description: text("description"),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("playlists_owner_updated_idx").on(table.ownerId, table.updatedAt.desc())],
);

export const playlistItemsTable = pgTable(
  "playlist_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    playlistId: uuid("playlist_id")
      .notNull()
      .references(() => playlistsTable.id, { onDelete: "cascade" }),
    mediaId: uuid("media_id")
      .notNull()
      .references(() => mediaTable.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    addedAt: timestamp("added_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("playlist_items_playlist_media_idx").on(table.playlistId, table.mediaId),
    index("playlist_items_playlist_position_idx").on(table.playlistId, table.position),
  ],
);

export const playbackSessionsTable = pgTable(
  "playback_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    mediaId: uuid("media_id")
      .notNull()
      .references(() => mediaTable.id, { onDelete: "cascade" }),
    lastSequence: integer("last_sequence").notNull().default(0),
    sessionSeq: bigserial("session_seq", { mode: "number" }).notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
    lastProgressAt: timestamp("last_progress_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (table) => [index("playback_sessions_user_media_idx").on(table.userId, table.mediaId)],
);

export const playbackProgressTable = pgTable(
  "playback_progress",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    mediaId: uuid("media_id")
      .notNull()
      .references(() => mediaTable.id, { onDelete: "cascade" }),
    positionMs: integer("position_ms").notNull().default(0),
    lastSequence: integer("last_sequence").notNull().default(0),
    activeSessionId: uuid("active_session_id").references(() => playbackSessionsTable.id, {
      onDelete: "set null",
    }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.mediaId] }),
    index("playback_progress_user_updated_idx").on(table.userId, table.updatedAt.desc()),
  ],
);

export const kkphimLibraryTable = pgTable(
  "kkphim_library",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    provider: varchar("provider", { length: 32 }).notNull().default("kkphim"),
    movieId: varchar("movie_id", { length: 255 }).notNull(),
    slug: varchar("slug", { length: 255 }).notNull(),
    title: varchar("title", { length: 255 }).notNull(),
    posterUrl: text("poster_url"),
    episodeKey: varchar("episode_key", { length: 255 }),
    episodeName: varchar("episode_name", { length: 255 }),
    positionMs: integer("position_ms").notNull().default(0),
    lastSequence: integer("last_sequence").notNull().default(0),
    activeSessionId: uuid("active_session_id"),
    progressUpdatedAt: timestamp("progress_updated_at", { withTimezone: true }),
    savedAt: timestamp("saved_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("kkphim_library_owner_movie_idx").on(table.userId, table.provider, table.movieId),
    index("kkphim_library_owner_saved_idx").on(table.userId, table.savedAt.desc(), table.id.desc()),
    check("kkphim_library_provider_valid", sql`${table.provider} = 'kkphim'`),
    check("kkphim_library_position_nonnegative", sql`${table.positionMs} >= 0`),
    check("kkphim_library_sequence_nonnegative", sql`${table.lastSequence} >= 0`),
    check(
      "kkphim_library_episode_identity_consistent",
      sql`(${table.episodeKey} is null) = (${table.episodeName} is null)`,
    ),
  ],
);

export const kkphimPlaybackSessionsTable = pgTable(
  "kkphim_playback_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    libraryId: uuid("library_id")
      .notNull()
      .references(() => kkphimLibraryTable.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("kkphim_playback_sessions_owner_created_idx").on(table.userId, table.createdAt),
  ],
);

export const uploadSessionsTable = pgTable(
  "upload_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    mediaId: uuid("media_id").references(() => mediaTable.id, { onDelete: "cascade" }),
    objectKey: varchar("object_key", { length: 255 }).notNull(),
    filename: varchar("filename", { length: 255 }).notNull(),
    mimeType: varchar("mime_type", { length: 128 }).notNull(),
    expectedSize: bigint("expected_size", { mode: "bigint" }).notNull(),
    status: uploadSessionStatusEnum("status").notNull().default("UPLOADING"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("upload_sessions_object_key_idx").on(table.objectKey),
    index("upload_sessions_status_expires_idx").on(table.status, table.expiresAt),
  ],
);

export const mediaAssetsTable = pgTable(
  "media_assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mediaId: uuid("media_id")
      .notNull()
      .references(() => mediaTable.id, { onDelete: "cascade" }),
    kind: assetKindEnum("kind").notNull(),
    storageScope: assetStorageScopeEnum("storage_scope").notNull().default("PUBLIC"),
    bucket: varchar("bucket", { length: 255 }),
    processingRunId: uuid("processing_run_id"),
    etag: varchar("etag", { length: 255 }),
    objectKey: varchar("object_key", { length: 255 }).notNull(),
    sizeBytes: bigint("size_bytes", { mode: "bigint" }).notNull(),
    mimeType: varchar("mime_type", { length: 128 }).notNull(),
    checksum: varchar("checksum", { length: 64 }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("media_assets_object_key_idx").on(table.objectKey),
    uniqueIndex("media_assets_media_kind_key_idx").on(table.mediaId, table.kind, table.objectKey),
  ],
);

export const transcodeJobsTable = pgTable(
  "transcode_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mediaId: uuid("media_id")
      .notNull()
      .references(() => mediaTable.id, { onDelete: "cascade" }),
    sourceAssetId: uuid("source_asset_id")
      .notNull()
      .references(() => mediaAssetsTable.id, { onDelete: "cascade" }),
    profileVersion: integer("profile_version").notNull().default(1),
    mediaVersion: integer("media_version").notNull().default(1),
    status: transcodeStatusEnum("status").notNull().default("QUEUED"),
    progressPercent: integer("progress_percent").notNull().default(0),
    attempts: integer("attempts").notNull().default(0),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("transcode_jobs_media_asset_profile_idx").on(
      table.mediaId,
      table.sourceAssetId,
      table.profileVersion,
    ),
    index("transcode_jobs_status_created_idx").on(table.status, table.createdAt),
  ],
);

export const mediaReviewsTable = pgTable(
  "media_reviews",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mediaId: uuid("media_id")
      .notNull()
      .references(() => mediaTable.id, { onDelete: "cascade" }),
    reviewerId: uuid("reviewer_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "restrict" }),
    reviewedVersion: integer("reviewed_version").notNull(),
    processingRunId: uuid("processing_run_id"),
    decision: reviewDecisionEnum("decision").notNull(),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("media_reviews_media_created_idx").on(table.mediaId, table.createdAt.desc())],
);

export const creatorNotificationsTable = pgTable(
  "creator_notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventKey: varchar("event_key", { length: 255 }).notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    mediaId: uuid("media_id").references(() => mediaTable.id, { onDelete: "set null" }),
    mediaVersion: integer("media_version").notNull(),
    kind: creatorNotificationKindEnum("kind").notNull(),
    mediaTitle: varchar("media_title", { length: 255 }).notNull(),
    message: text("message"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    readAt: timestamp("read_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("creator_notifications_event_key_idx").on(table.eventKey),
    index("creator_notifications_user_created_idx").on(
      table.userId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    index("creator_notifications_user_read_created_idx").on(
      table.userId,
      table.readAt,
      table.createdAt.desc(),
    ),
  ],
);

export const mediaTasksTable = pgTable(
  "media_tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: mediaTaskKindEnum("kind").notNull(),
    mediaId: uuid("media_id").references(() => mediaTable.id, { onDelete: "set null" }),
    payload: jsonb("payload").$type<MediaTaskPayload>().notNull(),
    status: mediaTaskStatusEnum("status").notNull().default("PENDING"),
    attempts: integer("attempts").notNull().default(0),
    availableAt: timestamp("available_at", { withTimezone: true }).defaultNow().notNull(),
    leaseToken: uuid("lease_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("media_tasks_status_available_idx").on(table.status, table.availableAt),
    index("media_tasks_media_status_idx").on(table.mediaId, table.status),
  ],
);

export const uploadQuotaTable = pgTable(
  "upload_quota",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    day: varchar("day", { length: 10 }).notNull(),
    reservedBytes: bigint("reserved_bytes", { mode: "number" }).notNull().default(0),
    chargedBytes: bigint("charged_bytes", { mode: "number" }).notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.day] })],
);

export const uploadQuotaReservationsTable = pgTable(
  "upload_quota_reservations",
  {
    sessionId: uuid("session_id")
      .primaryKey()
      .references(() => uploadSessionsTable.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    day: varchar("day", { length: 10 }).notNull(),
    expectedBytes: bigint("expected_bytes", { mode: "number" }).notNull(),
    status: uploadQuotaReservationStatusEnum("status").notNull().default("RESERVED"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("upload_quota_reservations_user_status_idx").on(table.userId, table.status),
    index("upload_quota_reservations_day_status_idx").on(table.day, table.status),
  ],
);

export const outboxEventsTable = pgTable(
  "outbox_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    aggregateType: varchar("aggregate_type", { length: 64 }).notNull(),
    aggregateId: uuid("aggregate_id").notNull(),
    eventType: varchar("event_type", { length: 64 }).notNull(),
    payload: jsonb("payload").notNull(),
    status: varchar("status", { length: 20 }).notNull().default("PENDING"),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    leaseToken: uuid("lease_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("outbox_events_status_created_idx").on(table.status, table.createdAt),
    index("outbox_events_processing_lease_expiry_idx")
      .on(table.leaseExpiresAt)
      .where(sql`${table.status} = 'PROCESSING'`),
    index("outbox_events_playback_started_created_idx")
      .on(table.createdAt, table.id)
      .where(sql`${table.eventType} = 'playback.started'`),
  ],
);

export const processedEventsTable = pgTable(
  "processed_events",
  {
    eventId: uuid("event_id").notNull(),
    consumerGroup: varchar("consumer_group", { length: 64 }).notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.eventId, table.consumerGroup] })],
);

export const mediaPlaybackStatsTable = pgTable("media_playback_stats", {
  mediaId: uuid("media_id")
    .primaryKey()
    .references(() => mediaTable.id, { onDelete: "cascade" }),
  playCount: integer("play_count").notNull().default(0),
  totalWatchTimeSeconds: bigint("total_watch_time_seconds", { mode: "number" })
    .notNull()
    .default(0),
  lastPlayedAt: timestamp("last_played_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/** Activation is persisted by the migration; never infer it from an empty projection. */
export const analyticsProjectionStateTable = pgTable("analytics_projection_state", {
  projectionName: varchar("projection_name", { length: 64 }).primaryKey(),
  collectionStartedAt: timestamp("collection_started_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

/** Projection identity is global, even when a Kafka consumer group is changed. */
export const trendingProcessedEventsTable = pgTable("trending_processed_events", {
  eventId: uuid("event_id").primaryKey(),
  processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
});

export const mediaPlaybackDailyTable = pgTable(
  "media_playback_daily",
  {
    mediaId: uuid("media_id")
      .notNull()
      .references(() => mediaTable.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    playCount: bigint("play_count", { mode: "number" }).notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.mediaId, table.day] }),
    index("media_playback_daily_day_media_idx").on(table.day, table.mediaId),
    check("media_playback_daily_play_count_nonnegative", sql`${table.playCount} >= 0`),
  ],
);

/** Per-media creator analytics, retained only for the rolling 30 UTC dates. */
export const creatorAnalyticsProcessedEventsTable = pgTable(
  "creator_analytics_processed_events",
  {
    eventId: uuid("event_id").primaryKey(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
  },
  (table) => [index("creator_analytics_processed_events_occurred_idx").on(table.occurredAt)],
);

export const creatorAnalyticsDailyTable = pgTable(
  "creator_analytics_daily",
  {
    mediaId: uuid("media_id")
      .notNull()
      .references(() => mediaTable.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    playCount: bigint("play_count", { mode: "number" }).notNull().default(0),
    watchTimeMs: bigint("watch_time_ms", { mode: "number" }).notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.mediaId, table.day] }),
    index("creator_analytics_daily_day_media_idx").on(table.day, table.mediaId),
    check("creator_analytics_daily_play_count_nonnegative", sql`${table.playCount} >= 0`),
    check("creator_analytics_daily_watch_time_nonnegative", sql`${table.watchTimeMs} >= 0`),
  ],
);

/** Analytics retain their identifiers after account/media/session deletion. */
export const discoveryEventsTable = pgTable(
  "discovery_events",
  {
    eventId: uuid("event_id").primaryKey(),
    viewId: uuid("view_id").notNull(),
    source: varchar("source", { length: 20 }).$type<DiscoverySource>().notNull(),
    eventType: varchar("event_type", { length: 20 })
      .$type<"impression" | "selection" | "playback">()
      .notNull(),
    mediaId: uuid("media_id"),
    sessionId: uuid("session_id"),
    experiment: varchar("experiment", { length: 20 }).$type<"control" | "treatment">(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("discovery_events_impression_view_idx")
      .on(table.viewId)
      .where(sql`${table.eventType} = 'impression'`),
    uniqueIndex("discovery_events_selection_view_media_idx")
      .on(table.viewId, table.mediaId)
      .where(sql`${table.eventType} = 'selection'`),
    uniqueIndex("discovery_events_playback_session_idx")
      .on(table.sessionId)
      .where(sql`${table.eventType} = 'playback'`),
    index("discovery_events_created_source_type_idx").on(
      table.createdAt,
      table.source,
      table.eventType,
    ),
    check(
      "discovery_events_source_valid",
      sql`${table.source} in ('trending', 'recent', 'personalized')`,
    ),
    check(
      "discovery_events_experiment_valid",
      sql`${table.experiment} is null or ${table.experiment} in ('control', 'treatment')`,
    ),
    check(
      "discovery_events_personalized_experiment",
      sql`${table.source} <> 'personalized' or ${table.experiment} is not distinct from 'treatment'`,
    ),
    check(
      "discovery_events_shape_valid",
      sql`(
        (${table.eventType} = 'impression' and ${table.mediaId} is null and ${table.sessionId} is null)
        or (${table.eventType} = 'selection' and ${table.mediaId} is not null and ${table.sessionId} is null)
        or (${table.eventType} = 'playback' and ${table.mediaId} is not null and ${table.sessionId} is not null)
      )`,
    ),
  ],
);

/** Aggregate pilot request totals contain no account, exposure, or session identifiers. */
export const recommendationFeedRequestsTable = pgTable(
  "recommendation_feed_requests",
  {
    day: date("day", { mode: "string" }).notNull(),
    experiment: varchar("experiment", { length: 20 }).$type<"control" | "treatment">().notNull(),
    source: varchar("source", { length: 20 }).$type<DiscoverySource>().notNull(),
    requestCount: bigint("request_count", { mode: "number" }).notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.day, table.experiment, table.source] }),
    check(
      "recommendation_feed_requests_experiment_valid",
      sql`${table.experiment} in ('control', 'treatment')`,
    ),
    check(
      "recommendation_feed_requests_source_valid",
      sql`${table.source} in ('trending', 'recent', 'personalized')`,
    ),
    check(
      "recommendation_feed_requests_personalized_experiment",
      sql`${table.source} <> 'personalized' or ${table.experiment} = 'treatment'`,
    ),
    check("recommendation_feed_requests_count_nonnegative", sql`${table.requestCount} >= 0`),
  ],
);

/** Pseudonymous recommendation membership is retained to prevent denominator replay. */
export const recommendationRetentionExposuresTable = pgTable(
  "recommendation_retention_exposures",
  {
    retentionKey: varchar("retention_key", { length: 64 }).notNull(),
    experimentVersion: varchar("experiment_version", { length: 128 }).notNull(),
    experiment: varchar("experiment", { length: 20 }).$type<"control" | "treatment">().notNull(),
    exposureDay: date("exposure_day", { mode: "string" }).notNull(),
    firstExposedAt: timestamp("first_exposed_at", { withTimezone: true }).notNull(),
    returnedAt: timestamp("returned_at", { withTimezone: true }),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("recommendation_retention_exposures_version_key_idx").on(
      table.experimentVersion,
      table.retentionKey,
    ),
    index("recommendation_retention_exposures_version_day_idx").on(
      table.experimentVersion,
      table.exposureDay,
      table.experiment,
    ),
    index("recommendation_retention_exposures_key_day_idx").on(
      table.retentionKey,
      table.exposureDay,
    ),
    check(
      "recommendation_retention_exposures_key_valid",
      sql`${table.retentionKey} ~ '^[a-f0-9]{64}$'`,
    ),
    check(
      "recommendation_retention_exposures_version_valid",
      sql`${table.experimentVersion} ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'`,
    ),
    check(
      "recommendation_retention_exposures_experiment_valid",
      sql`${table.experiment} in ('control', 'treatment')`,
    ),
    check(
      "recommendation_retention_exposures_first_day_valid",
      sql`(${table.firstExposedAt} at time zone 'UTC')::date = ${table.exposureDay}`,
    ),
    check(
      "recommendation_retention_exposures_return_day_valid",
      sql`${table.returnedAt} is null or (${table.returnedAt} at time zone 'UTC')::date = ${table.exposureDay} + 7`,
    ),
  ],
);

/** Aggregate D+7 outcomes, with one mature row per experiment-period UTC cohort. */
export const recommendationRetentionDailyTable = pgTable(
  "recommendation_retention_daily",
  {
    experimentVersion: varchar("experiment_version", { length: 128 }).notNull(),
    exposureDay: date("exposure_day", { mode: "string" }).notNull(),
    experiment: varchar("experiment", { length: 20 }).$type<"control" | "treatment">().notNull(),
    eligibleExposures: bigint("eligible_exposures", { mode: "number" }).notNull().default(0),
    d7Returns: bigint("d7_returns", { mode: "number" }).notNull().default(0),
    settledAt: timestamp("settled_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      name: "recommendation_retention_daily_pk",
      columns: [table.experimentVersion, table.exposureDay, table.experiment],
    }),
    index("recommendation_retention_daily_day_idx").on(table.exposureDay, table.experimentVersion),
    check(
      "recommendation_retention_daily_version_valid",
      sql`${table.experimentVersion} ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'`,
    ),
    check(
      "recommendation_retention_daily_experiment_valid",
      sql`${table.experiment} in ('control', 'treatment')`,
    ),
    check(
      "recommendation_retention_daily_eligible_nonnegative",
      sql`${table.eligibleExposures} >= 0`,
    ),
    check("recommendation_retention_daily_returns_nonnegative", sql`${table.d7Returns} >= 0`),
    check(
      "recommendation_retention_daily_returns_bounded",
      sql`${table.d7Returns} <= ${table.eligibleExposures}`,
    ),
  ],
);

export type UserSelect = typeof usersTable.$inferSelect;
export type UserInsert = typeof usersTable.$inferInsert;
export type RefreshSessionSelect = typeof refreshSessionsTable.$inferSelect;
export type RefreshSessionInsert = typeof refreshSessionsTable.$inferInsert;
export type ArtistSelect = typeof artistsTable.$inferSelect;
export type ArtistInsert = typeof artistsTable.$inferInsert;
export type AlbumSelect = typeof albumsTable.$inferSelect;
export type AlbumInsert = typeof albumsTable.$inferInsert;
export type MediaSelect = typeof mediaTable.$inferSelect;
export type MediaInsert = typeof mediaTable.$inferInsert;
export type MediaReviewSelect = typeof mediaReviewsTable.$inferSelect;
export type MediaReviewInsert = typeof mediaReviewsTable.$inferInsert;
export type MediaTaskRow = typeof mediaTasksTable.$inferSelect;
export type UploadQuotaRow = typeof uploadQuotaTable.$inferSelect;
export type UploadQuotaReservationRow = typeof uploadQuotaReservationsTable.$inferSelect;
export type MediaArtistSelect = typeof mediaArtistsTable.$inferSelect;
export type MediaArtistInsert = typeof mediaArtistsTable.$inferInsert;
export type FavoriteSelect = typeof favoritesTable.$inferSelect;
export type FavoriteInsert = typeof favoritesTable.$inferInsert;
export type PlaylistSelect = typeof playlistsTable.$inferSelect;
export type PlaylistInsert = typeof playlistsTable.$inferInsert;
export type PlaylistItemSelect = typeof playlistItemsTable.$inferSelect;
export type PlaylistItemInsert = typeof playlistItemsTable.$inferInsert;
export type PlaybackSessionSelect = typeof playbackSessionsTable.$inferSelect;
export type PlaybackSessionInsert = typeof playbackSessionsTable.$inferInsert;
export type PlaybackProgressSelect = typeof playbackProgressTable.$inferSelect;
export type PlaybackProgressInsert = typeof playbackProgressTable.$inferInsert;
export type UploadSessionSelect = typeof uploadSessionsTable.$inferSelect;
export type UploadSessionInsert = typeof uploadSessionsTable.$inferInsert;
export type MediaAssetSelect = typeof mediaAssetsTable.$inferSelect;
export type MediaAssetInsert = typeof mediaAssetsTable.$inferInsert;
export type TranscodeJobSelect = typeof transcodeJobsTable.$inferSelect;
export type TranscodeJobInsert = typeof transcodeJobsTable.$inferInsert;
export type OutboxEventSelect = typeof outboxEventsTable.$inferSelect;
export type OutboxEventInsert = typeof outboxEventsTable.$inferInsert;
export type ProcessedEventSelect = typeof processedEventsTable.$inferSelect;
export type ProcessedEventInsert = typeof processedEventsTable.$inferInsert;
export type MediaPlaybackStatsSelect = typeof mediaPlaybackStatsTable.$inferSelect;
export type MediaPlaybackStatsInsert = typeof mediaPlaybackStatsTable.$inferInsert;
export type MediaPlaybackDailySelect = typeof mediaPlaybackDailyTable.$inferSelect;
export type DiscoveryEventSelect = typeof discoveryEventsTable.$inferSelect;

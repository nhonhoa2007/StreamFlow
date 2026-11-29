import type {
  KkphimLibraryItem,
  KkphimPlaybackProgressResponse,
  KkphimPlaybackStartResponse,
  KkphimSaveMovieInput,
} from "@streamflow/contracts";
import { and, desc, eq, lt } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { kkphimLibraryTable, kkphimPlaybackSessionsTable } from "./schema.js";

const PROVIDER = "kkphim";
const SESSION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

type LibraryRow = typeof kkphimLibraryTable.$inferSelect;

function libraryItem(row: LibraryRow): KkphimLibraryItem {
  return {
    provider: PROVIDER,
    movieId: row.movieId,
    slug: row.slug,
    title: row.title,
    posterUrl: row.posterUrl,
    savedAt: row.savedAt.toISOString(),
    progress:
      row.episodeKey && row.episodeName && row.progressUpdatedAt
        ? {
            episodeKey: row.episodeKey,
            episodeName: row.episodeName,
            positionMs: row.positionMs,
            lastSequence: row.lastSequence,
            updatedAt: row.progressUpdatedAt.toISOString(),
          }
        : null,
  };
}

export async function listKkphimLibrary(
  db: PostgresJsDatabase<Record<string, unknown>>,
  userId: string,
): Promise<KkphimLibraryItem[]> {
  const rows = await db
    .select()
    .from(kkphimLibraryTable)
    .where(and(eq(kkphimLibraryTable.userId, userId), eq(kkphimLibraryTable.provider, PROVIDER)))
    .orderBy(desc(kkphimLibraryTable.savedAt), desc(kkphimLibraryTable.id));
  return rows.map(libraryItem);
}

export async function saveKkphimMovie(
  db: PostgresJsDatabase<Record<string, unknown>>,
  userId: string,
  movieId: string,
  input: KkphimSaveMovieInput,
): Promise<KkphimLibraryItem> {
  const [row] = await db
    .insert(kkphimLibraryTable)
    .values({ userId, provider: PROVIDER, movieId, ...input })
    .onConflictDoUpdate({
      target: [kkphimLibraryTable.userId, kkphimLibraryTable.provider, kkphimLibraryTable.movieId],
      set: { slug: input.slug, title: input.title, posterUrl: input.posterUrl },
    })
    .returning();
  return libraryItem(row);
}

export async function removeKkphimMovie(
  db: PostgresJsDatabase<Record<string, unknown>>,
  userId: string,
  movieId: string,
): Promise<void> {
  await db
    .delete(kkphimLibraryTable)
    .where(
      and(
        eq(kkphimLibraryTable.userId, userId),
        eq(kkphimLibraryTable.provider, PROVIDER),
        eq(kkphimLibraryTable.movieId, movieId),
      ),
    );
}

export async function startKkphimPlayback(
  db: PostgresJsDatabase<Record<string, unknown>>,
  userId: string,
  movieId: string,
  input: { episodeKey: string; episodeName: string },
): Promise<KkphimPlaybackStartResponse> {
  return db.transaction(async (tx) => {
    const now = new Date();
    await tx
      .delete(kkphimPlaybackSessionsTable)
      .where(
        and(
          eq(kkphimPlaybackSessionsTable.userId, userId),
          lt(kkphimPlaybackSessionsTable.createdAt, new Date(now.getTime() - SESSION_RETENTION_MS)),
        ),
      );

    const [row] = await tx
      .select()
      .from(kkphimLibraryTable)
      .where(
        and(
          eq(kkphimLibraryTable.userId, userId),
          eq(kkphimLibraryTable.provider, PROVIDER),
          eq(kkphimLibraryTable.movieId, movieId),
        ),
      )
      .limit(1)
      .for("update");
    if (!row) throw new Error("KKPHIM_LIBRARY_NOT_FOUND");

    const sameEpisode = row.episodeKey === input.episodeKey;
    const positionMs = sameEpisode ? row.positionMs : 0;
    const [session] = await tx
      .insert(kkphimPlaybackSessionsTable)
      .values({ userId, libraryId: row.id })
      .returning({ id: kkphimPlaybackSessionsTable.id });
    await tx
      .update(kkphimLibraryTable)
      .set({
        episodeKey: input.episodeKey,
        episodeName: input.episodeName,
        positionMs,
        lastSequence: 0,
        activeSessionId: session.id,
        progressUpdatedAt: now,
      })
      .where(eq(kkphimLibraryTable.id, row.id));

    return { sessionId: session.id, positionMs, lastSequence: 0 };
  });
}

export async function updateKkphimPlaybackProgress(
  db: PostgresJsDatabase<Record<string, unknown>>,
  userId: string,
  sessionId: string,
  sequence: number,
  positionMs: number,
): Promise<KkphimPlaybackProgressResponse> {
  return db.transaction(async (tx) => {
    const [session] = await tx
      .select({ libraryId: kkphimPlaybackSessionsTable.libraryId })
      .from(kkphimPlaybackSessionsTable)
      .where(
        and(
          eq(kkphimPlaybackSessionsTable.id, sessionId),
          eq(kkphimPlaybackSessionsTable.userId, userId),
        ),
      )
      .limit(1)
      .for("update");
    if (!session) throw new Error("KKPHIM_PLAYBACK_SESSION_NOT_FOUND");

    const [row] = await tx
      .select()
      .from(kkphimLibraryTable)
      .where(
        and(eq(kkphimLibraryTable.id, session.libraryId), eq(kkphimLibraryTable.userId, userId)),
      )
      .limit(1)
      .for("update");
    if (!row) throw new Error("KKPHIM_PLAYBACK_SESSION_NOT_FOUND");

    if (row.activeSessionId !== sessionId || sequence <= row.lastSequence) {
      return { status: "ignored", positionMs: row.positionMs, lastSequence: row.lastSequence };
    }

    const [updated] = await tx
      .update(kkphimLibraryTable)
      .set({ positionMs, lastSequence: sequence, progressUpdatedAt: new Date() })
      .where(
        and(
          eq(kkphimLibraryTable.id, row.id),
          eq(kkphimLibraryTable.activeSessionId, sessionId),
          lt(kkphimLibraryTable.lastSequence, sequence),
        ),
      )
      .returning({
        positionMs: kkphimLibraryTable.positionMs,
        lastSequence: kkphimLibraryTable.lastSequence,
      });

    return updated
      ? { status: "updated", ...updated }
      : { status: "ignored", positionMs: row.positionMs, lastSequence: row.lastSequence };
  });
}

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listMediaKeyset } from "../src/catalog-repository.js";
import { type DatabaseHandle, createDatabase } from "../src/client.js";
import { publicMediaPredicate } from "../src/media-visibility.js";
import { runMigrations } from "../src/migrate.js";
import { mediaTable, usersTable } from "../src/schema.js";
import {
  SubmissionConflictError,
  findOwnedSubmission,
  listOwnedSubmissions,
  resubmitSubmission,
  updateSubmissionMetadata,
} from "../src/submission-repository.js";
import { type TestDatabaseInstance, startTestDatabase } from "./test-helper.js";

describe("user media moderation lifecycle", () => {
  let testDb: TestDatabaseInstance;
  let handle: DatabaseHandle;
  let ownerId: string;
  let anotherUserId: string;
  let adminId: string;

  beforeAll(async () => {
    testDb = await startTestDatabase();
    await runMigrations(testDb.databaseUrl);
    handle = createDatabase(testDb.databaseUrl);
    const users = await handle.db
      .insert(usersTable)
      .values([
        { email: "owner@example.test", passwordHash: "unused" },
        { email: "other@example.test", passwordHash: "unused" },
        { email: "admin@example.test", passwordHash: "unused", role: "ADMIN" },
      ])
      .returning();
    ownerId = users[0].id;
    anotherUserId = users[1].id;
    adminId = users[2].id;
  }, 30000);

  afterAll(async () => {
    await handle?.close();
    await testDb?.cleanup();
  });

  async function addMedia(values: Partial<typeof mediaTable.$inferInsert> = {}) {
    const [row] = await handle.db
      .insert(mediaTable)
      .values({
        type: "VIDEO",
        title: "Test submission",
        slug: `submission-${crypto.randomUUID()}`,
        ownerId,
        ...values,
      })
      .returning();
    return row;
  }

  it("processing ready is not public until approved and published", async () => {
    const row = await addMedia({
      status: "READY",
      processingStatus: "READY",
      moderationStatus: "PENDING_REVIEW",
      publicationStatus: "UNPUBLISHED",
    });
    const listed = await listMediaKeyset(handle.db, { limit: 50 });
    expect(listed.items.some((item) => item.id === row.id)).toBe(false);
    const [visible] = await handle.db.select().from(mediaTable).where(publicMediaPredicate());
    expect(visible?.id).not.toBe(row.id);
  });

  it("a legacy READY row without approval is not public", async () => {
    const row = await addMedia({ status: "READY" });
    const listed = await listMediaKeyset(handle.db, { limit: 50 });
    expect(listed.items.some((item) => item.id === row.id)).toBe(false);
  });

  it("only its owner or an administrator reads a submission", async () => {
    const row = await addMedia();
    const own = await findOwnedSubmission(handle.db, { id: ownerId, role: "USER" }, row.id);
    const other = await findOwnedSubmission(handle.db, { id: anotherUserId, role: "USER" }, row.id);
    const admin = await findOwnedSubmission(handle.db, { id: adminId, role: "ADMIN" }, row.id);
    expect(own?.id).toBe(row.id);
    expect(other).toBeNull();
    expect(admin?.id).toBe(row.id);
  });

  it("keeps PostgreSQL timestamp precision across owner list pages", async () => {
    const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    for (const [index, id] of ids.entries()) {
      const updatedAt = `2026-11-12T09:00:00.12345${index}Z`;
      await handle.client`
        INSERT INTO media (id, owner_id, type, title, slug, updated_at)
        VALUES (${id}::uuid, ${anotherUserId}::uuid, 'AUDIO', 'Cursor fixture', ${`cursor-${id}`}, ${updatedAt}::timestamptz)
      `;
    }
    const actor = { id: anotherUserId, role: "USER" } as const;
    const first = await listOwnedSubmissions(handle.db, actor, { limit: 1 });
    expect(first.items.map(({ id }) => id)).toEqual([ids[2]]);
    expect(first.nextCursor).not.toBeNull();
    const next = await listOwnedSubmissions(handle.db, actor, {
      limit: 2,
      cursor: first.nextCursor ?? undefined,
    });
    expect(next.items.map(({ id }) => id)).toEqual([ids[1], ids[0]]);
    expect(next.hasMore).toBe(false);
  });

  it("rejects metadata edits while processing and preserves state on stale versions", async () => {
    const queued = await addMedia({ processingStatus: "QUEUED" });
    await expect(
      updateSubmissionMetadata(
        handle.db,
        { id: ownerId, role: "USER" },
        {
          mediaId: queued.id,
          expectedVersion: 1,
          title: "Changed",
        },
      ),
    ).rejects.toBeInstanceOf(SubmissionConflictError);
    const stale = await addMedia({ processingStatus: "READY" });
    await expect(
      updateSubmissionMetadata(
        handle.db,
        { id: ownerId, role: "USER" },
        {
          mediaId: stale.id,
          expectedVersion: 2,
          title: "Changed",
        },
      ),
    ).rejects.toBeInstanceOf(SubmissionConflictError);
    const [unchanged] = await handle.db
      .select()
      .from(mediaTable)
      .where(eq(mediaTable.id, stale.id));
    expect(unchanged.title).toBe("Test submission");
    expect(unchanged.version).toBe(1);
  });

  it("resubmits rejected metadata without changing the verified processing run", async () => {
    const runId = crypto.randomUUID();
    const row = await addMedia({
      processingStatus: "READY",
      moderationStatus: "REJECTED",
      rejectionReason: "Please correct the description",
      processingRunId: runId,
    });
    const updated = await resubmitSubmission(
      handle.db,
      { id: ownerId, role: "USER" },
      {
        mediaId: row.id,
        expectedVersion: 1,
      },
    );
    expect(updated.moderationStatus).toBe("PENDING_REVIEW");
    expect(updated.rejectionReason).toBeNull();
    expect(updated.processingRunId).toBe(runId);
    expect(updated.version).toBe(2);
  });
});

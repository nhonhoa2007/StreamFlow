import { type SQL, and, eq, isNull } from "drizzle-orm";
import { mediaTable } from "./schema.js";

type MediaLifecycleColumns = Pick<
  typeof mediaTable,
  "deletedAt" | "processingStatus" | "moderationStatus" | "publicationStatus"
>;

export function publicMediaPredicate(table: MediaLifecycleColumns = mediaTable): SQL {
  const predicate = and(
    isNull(table.deletedAt),
    eq(table.processingStatus, "READY"),
    eq(table.moderationStatus, "APPROVED"),
    eq(table.publicationStatus, "PUBLISHED"),
  );
  if (!predicate) throw new Error("Public media predicate is empty");
  return predicate;
}

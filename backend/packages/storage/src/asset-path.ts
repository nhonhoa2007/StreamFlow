import { randomUUID } from "node:crypto";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_SEGMENT_PATTERN = /^[A-Za-z0-9._-]+$/;
const STORED_OBJECT_KEY_LIMIT = 255;

export function assertSafeRelativePath(path: string): string {
  if (
    !path ||
    path.length > 1024 ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes("\0") ||
    path.includes("%")
  ) {
    throw new Error("Invalid relative asset path");
  }
  const segments = path.split("/");
  if (
    segments.some(
      (segment) =>
        !segment || segment === "." || segment === ".." || !SAFE_SEGMENT_PATTERN.test(segment),
    )
  ) {
    throw new Error("Invalid path segment");
  }
  return path;
}

export function createSourceObjectKey(mediaId: string, filename: string): string {
  if (!UUID_PATTERN.test(mediaId)) throw new Error("Invalid media ID");
  const prefix = `originals/${mediaId}/${randomUUID()}/`;
  const leaf = filename.split(/[\\/]/).pop() ?? "upload";
  const safeName = leaf
    .normalize("NFKC")
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .replace(/\.{2,}/g, "_")
    .slice(0, STORED_OBJECT_KEY_LIMIT - prefix.length);
  return `${prefix}${safeName && safeName !== "." ? safeName : "upload"}`;
}

export function createProcessingPrefix(mediaId: string, runId: string): string {
  if (!UUID_PATTERN.test(mediaId) || !UUID_PATTERN.test(runId))
    throw new Error("Invalid media or processing run ID");
  return `processed/${mediaId}/${runId}`;
}

export function resolveDerivativeKey(prefix: string, relativePath: string): string {
  const safePrefix = assertSafeRelativePath(prefix);
  const safePath = assertSafeRelativePath(relativePath);
  return assertSafeRelativePath(`${safePrefix}/${safePath}`);
}

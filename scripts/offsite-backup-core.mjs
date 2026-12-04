import { lstat, readFile, readdir } from "node:fs/promises";
import path from "node:path";

const idPattern = /^\d{8}T\d{6}Z$/;
const invalidConfig = () => new Error("Invalid R2 backup configuration");
const invalidSources = () => new Error("Invalid local backup sources");

export function validateR2Config(env, { prefix = "streamflow-backups/staging/restic-v1" } = {}) {
  try {
    const endpointValue = env.STORAGE_ENDPOINT;
    if (
      env.STORAGE_PROVIDER !== "cloudflare_r2" ||
      typeof endpointValue !== "string" ||
      !/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+r2\.cloudflarestorage\.com\/?$/i.test(
        endpointValue,
      )
    )
      throw invalidConfig();
    const endpoint = new URL(endpointValue).origin;
    const bucket = env.STORAGE_BUCKET_NAME;
    if (
      typeof bucket !== "string" ||
      bucket.length < 3 ||
      bucket.length > 63 ||
      !/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])$/.test(bucket) ||
      /\.\.|\.-|-\./.test(bucket) ||
      /^\d+\.\d+\.\d+\.\d+$/.test(bucket)
    )
      throw invalidConfig();
    prefix = env.OFFSITE_BACKUP_PREFIX ?? prefix;
    if (
      typeof prefix !== "string" ||
      prefix.length > 1024 ||
      !prefix
        .split("/")
        .every((part) => /^[a-z0-9][a-z0-9._-]*$/i.test(part) && part !== "." && part !== "..")
    )
      throw invalidConfig();
    const accessKeyId = env.STORAGE_ACCESS_KEY_ID;
    const secretAccessKey = env.STORAGE_SECRET_ACCESS_KEY;
    for (const credential of [accessKeyId, secretAccessKey]) {
      if (
        typeof credential !== "string" ||
        !credential ||
        credential !== credential.trim() ||
        [...credential].some(
          (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
        )
      )
        throw invalidConfig();
    }
    return {
      repository: `s3:${endpoint}/${bucket}/${prefix}`,
      endpoint,
      bucket,
      prefix,
      accessKeyId,
      secretAccessKey,
      region: "auto",
    };
  } catch {
    throw invalidConfig();
  }
}

async function statOrMissing(filename) {
  try {
    const stat = await lstat(filename);
    if (stat.isSymbolicLink()) throw invalidSources();
    return stat;
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    throw error;
  }
}

async function directory(filename) {
  if (!(await statOrMissing(filename))?.isDirectory()) throw invalidSources();
}

async function file(filename) {
  if (!(await statOrMissing(filename))?.isFile()) throw invalidSources();
  return readFile(filename, "utf8");
}

async function safeTree(directoryName) {
  await directory(directoryName);
  for (const entry of await readdir(directoryName, { withFileTypes: true })) {
    const filename = path.join(directoryName, entry.name);
    const stat = await statOrMissing(filename);
    if (stat?.isDirectory()) await safeTree(filename);
    else if (!stat?.isFile()) throw invalidSources();
  }
}

async function databaseSet(directoryName, id) {
  if (!(await statOrMissing(path.join(directoryName, "COMPLETE")))) return false;
  if (!/^streamflow-local-backup-v1\n?$/.test(await file(path.join(directoryName, "COMPLETE"))))
    throw invalidSources();
  const metadata = JSON.parse(await file(path.join(directoryName, "metadata.json")));
  if (
    metadata?.version !== 1 ||
    metadata.verified !== true ||
    metadata.id !== id ||
    typeof metadata.startWalFile !== "string" ||
    !/^[0-9a-f]{24}$/i.test(metadata.startWalFile) ||
    typeof metadata.systemIdentifier !== "string" ||
    !/^\d+$/.test(metadata.systemIdentifier)
  )
    throw invalidSources();
  await directory(path.join(directoryName, "base"));
  for (const name of ["base/backup_manifest", "base/backup_label", "database.dump"]) {
    if (!(await statOrMissing(path.join(directoryName, name)))?.isFile()) throw invalidSources();
  }
  await safeTree(directoryName);
  return true;
}

async function objectSnapshot(directoryName, id) {
  const metadataFile = path.join(directoryName, "metadata.json");
  if (!(await statOrMissing(metadataFile))) return false;
  const metadata = JSON.parse(await file(metadataFile));
  if (metadata?.kind !== "streamflow-local-object-snapshot" || metadata.complete !== true)
    return false;
  if (
    metadata.id !== id ||
    !Array.isArray(JSON.parse(await file(path.join(directoryName, "manifest.json"))))
  )
    throw invalidSources();
  await safeTree(directoryName);
  return true;
}

export async function selectBackupSources(root) {
  try {
    await directory(root);
    await directory(path.join(root, "postgres"));
    const paths = [];
    const counts = [];
    for (const [relative, validate] of [
      ["postgres/database", databaseSet],
      ["objects", objectSnapshot],
    ]) {
      const directoryName = path.join(root, relative);
      await directory(directoryName);
      let count = 0;
      for (const entry of (await readdir(directoryName, { withFileTypes: true })).sort((a, b) =>
        a.name.localeCompare(b.name),
      )) {
        if (!idPattern.test(entry.name)) continue;
        const candidate = path.join(directoryName, entry.name);
        const stat = await statOrMissing(candidate);
        if (!stat?.isDirectory()) continue;
        if (await validate(candidate, entry.name)) {
          paths.push(`${relative}/${entry.name}`);
          count++;
        }
      }
      if (!count) throw invalidSources();
      counts.push(count);
    }
    await safeTree(path.join(root, "postgres/wal"));
    paths.push("postgres/wal");
    return { paths, databaseSets: counts[0], objectSnapshots: counts[1] };
  } catch {
    throw invalidSources();
  }
}

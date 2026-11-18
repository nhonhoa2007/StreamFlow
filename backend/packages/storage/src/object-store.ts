import { createReadStream } from "node:fs";
import { open, rm, stat } from "node:fs/promises";
import { type Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  CopyObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { assertSafeRelativePath } from "./asset-path.js";

export interface StorageSettings {
  provider?: "minio" | "cloudflare_r2";
  endpoint: string;
  privateBucket: string;
  publicBucket: string;
  publicUrl?: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export interface ObjectMetadata {
  etag: string;
  sizeBytes: number;
  contentType: string;
}

export interface ObjectReadResult extends ObjectMetadata {
  body: Readable;
  statusCode: number;
  contentRange?: string;
}

export class SourceSnapshotMismatchError extends Error {
  constructor(message = "Uploaded source changed after completion") {
    super(message);
    this.name = "SourceSnapshotMismatchError";
  }
}

type StorageScope = "PRIVATE" | "PUBLIC";

export interface ObjectStore {
  presignUpload(input: {
    key: string;
    contentType: string;
    sizeBytes?: number;
    expiresInSeconds: number;
  }): Promise<{ url: string; expiresAt: string }>;
  head(scope: StorageScope, key: string, signal?: AbortSignal): Promise<ObjectMetadata | null>;
  downloadSource(
    snapshot: { bucket: string; key: string; etag: string; sizeBytes: number },
    targetPath: string,
    signal?: AbortSignal,
  ): Promise<void>;
  uploadDerivative(
    scope: StorageScope,
    key: string,
    localPath: string,
    contentType: string,
    signal?: AbortSignal,
  ): Promise<ObjectMetadata>;
  copyDerivative(
    privateKey: string,
    publicKey: string,
    signal?: AbortSignal,
    expectedEtag?: string,
  ): Promise<ObjectMetadata>;
  readDerivative(input: {
    scope: StorageScope;
    key: string;
    range?: string;
  }): Promise<ObjectReadResult>;
  deleteKeys(scope: StorageScope, keys: string[], signal?: AbortSignal): Promise<void>;
  deletePrefix(scope: StorageScope, prefix: string, signal?: AbortSignal): Promise<void>;
}

function normalizedEtag(value: string | undefined): string {
  return (value ?? "").replace(/^"|"$/g, "");
}

function objectBucket(settings: StorageSettings, scope: StorageScope): string {
  if (scope === "PRIVATE") return settings.privateBucket;
  if (scope === "PUBLIC") return settings.publicBucket;
  throw new Error("Invalid storage scope");
}

function s3Error(error: unknown) {
  return error as { name?: string; $metadata?: { httpStatusCode?: number } } | undefined;
}

function objectMissing(error: unknown): boolean {
  const err = s3Error(error);
  return (
    err?.name === "NotFound" ||
    err?.name === "NoSuchKey" ||
    (err?.name !== "NoSuchBucket" && err?.$metadata?.httpStatusCode === 404)
  );
}

function originalKey(key: string): string {
  const safe = assertSafeRelativePath(key);
  if (!safe.startsWith("originals/")) throw new Error("Upload requires a private original key");
  return safe;
}

function derivativeKey(scope: StorageScope, key: string): string {
  const safe = assertSafeRelativePath(key);
  const namespace = scope === "PRIVATE" ? "processed/" : "published/";
  if (!safe.startsWith(namespace)) throw new Error("Derivative key does not match storage scope");
  return safe;
}

function deletionPrefix(scope: StorageScope, prefix: string): string {
  if (!prefix.endsWith("/")) throw new Error("Deletion requires a scoped non-root object prefix");
  const safe = assertSafeRelativePath(prefix.slice(0, -1));
  const [namespace, mediaId] = safe.split("/");
  if (!mediaId || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(mediaId)) {
    throw new Error("Deletion requires a scoped non-root object prefix");
  }
  const namespaces = scope === "PRIVATE" ? ["originals", "processed"] : ["published"];
  if (!namespaces.includes(namespace))
    throw new Error("Deletion prefix does not match storage scope");
  return `${safe}/`;
}

export function createObjectStore(
  settings: StorageSettings,
  client?: S3Client,
  uploadSigningClient?: S3Client,
): ObjectStore {
  if (!settings.privateBucket || !settings.publicBucket)
    throw new Error("Private and public storage buckets are required");
  if (settings.privateBucket === settings.publicBucket)
    throw new Error("Private and public storage buckets must be distinct");
  if (!settings.accessKeyId || !settings.secretAccessKey)
    throw new Error("Storage credentials are required");
  const s3 =
    client ??
    new S3Client({
      endpoint: settings.endpoint,
      region: "auto",
      credentials: { accessKeyId: settings.accessKeyId, secretAccessKey: settings.secretAccessKey },
      forcePathStyle: (settings.provider ?? "minio") === "minio",
      // The client supplies the upload body after the URL is signed.
      requestChecksumCalculation: "WHEN_REQUIRED",
      maxAttempts: 3,
    });

  return {
    async presignUpload({ key, contentType, sizeBytes, expiresInSeconds }) {
      if (sizeBytes !== undefined && (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0))
        throw new Error("Upload size must be a positive integer");
      if (!Number.isInteger(expiresInSeconds) || expiresInSeconds < 1 || expiresInSeconds > 900) {
        throw new Error("Upload URL expiry must be between 1 and 900 seconds");
      }
      const command = new PutObjectCommand({
        Bucket: settings.privateBucket,
        Key: originalKey(key),
        ContentType: contentType,
        ContentLength: sizeBytes,
      });
      const url = await getSignedUrl(uploadSigningClient ?? s3, command, {
        expiresIn: expiresInSeconds,
      });
      return { url, expiresAt: new Date(Date.now() + expiresInSeconds * 1000).toISOString() };
    },

    async head(scope, key, signal) {
      try {
        const response = await s3.send(
          new HeadObjectCommand({
            Bucket: objectBucket(settings, scope),
            Key: assertSafeRelativePath(key),
          }),
          { abortSignal: signal },
        );
        if (!response.ETag || response.ContentLength === undefined)
          throw new Error("Object metadata is incomplete");
        return {
          etag: normalizedEtag(response.ETag),
          sizeBytes: response.ContentLength,
          contentType: response.ContentType ?? "application/octet-stream",
        };
      } catch (error) {
        if (objectMissing(error)) return null;
        throw error;
      }
    },

    async downloadSource(snapshot, targetPath, signal) {
      if (snapshot.bucket !== settings.privateBucket) {
        throw new SourceSnapshotMismatchError("Verified source is outside the private bucket");
      }
      const etag = normalizedEtag(snapshot.etag);
      if (!etag || !Number.isSafeInteger(snapshot.sizeBytes) || snapshot.sizeBytes <= 0) {
        throw new SourceSnapshotMismatchError("Verified source metadata is invalid");
      }
      const response = await s3
        .send(
          new GetObjectCommand({
            Bucket: settings.privateBucket,
            Key: originalKey(snapshot.key),
            IfMatch: `"${etag}"`,
          }),
          { abortSignal: signal },
        )
        .catch((error: unknown) => {
          const err = s3Error(error);
          if (
            objectMissing(error) ||
            err?.name === "PreconditionFailed" ||
            err?.$metadata?.httpStatusCode === 412
          ) {
            throw new SourceSnapshotMismatchError();
          }
          throw error;
        });
      const body = response.Body as Readable | undefined;
      let file: Awaited<ReturnType<typeof open>> | undefined;
      let complete = false;
      try {
        if (
          !body ||
          normalizedEtag(response.ETag) !== etag ||
          response.ContentLength !== snapshot.sizeBytes
        ) {
          throw new SourceSnapshotMismatchError();
        }
        file = await open(targetPath, "wx");
        let received = 0;
        const verifySize = new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            received += chunk.length;
            if (received > snapshot.sizeBytes) {
              callback(
                new SourceSnapshotMismatchError("Downloaded source exceeds the verified size"),
              );
              return;
            }
            callback(null, chunk);
          },
        });
        await pipeline(body, verifySize, file.createWriteStream(), { signal });
        if (received !== snapshot.sizeBytes) {
          throw new SourceSnapshotMismatchError(
            "Downloaded source does not match the verified size",
          );
        }
        complete = true;
      } finally {
        body?.destroy();
        if (file) {
          await file.close();
          if (!complete) await rm(targetPath, { force: true });
        }
      }
    },

    async uploadDerivative(scope, key, localPath, contentType, signal) {
      const safe = derivativeKey(scope, key);
      const file = await stat(localPath);
      if (!file.isFile() || file.size <= 0) throw new Error("Derivative must be a non-empty file");
      signal?.throwIfAborted();
      const body = createReadStream(localPath);
      try {
        await s3.send(
          new PutObjectCommand({
            Bucket: objectBucket(settings, scope),
            Key: safe,
            Body: body,
            ContentLength: file.size,
            ContentType: contentType,
          }),
          { abortSignal: signal },
        );
      } finally {
        body.destroy();
      }
      const metadata = await this.head(scope, safe, signal);
      if (!metadata || metadata.sizeBytes !== file.size || metadata.contentType !== contentType)
        throw new Error("Uploaded derivative failed metadata verification");
      return metadata;
    },

    async copyDerivative(privateKey, publicKey, signal, expectedEtag) {
      const source = derivativeKey("PRIVATE", privateKey);
      const destination = derivativeKey("PUBLIC", publicKey);
      const metadata = await this.head("PRIVATE", source, signal);
      if (!metadata) throw new Error("Private derivative does not exist");
      if (expectedEtag && metadata.etag !== normalizedEtag(expectedEtag)) {
        throw new Error("Private derivative changed after processing");
      }
      const encodedSource = source.split("/").map(encodeURIComponent).join("/");
      await s3.send(
        new CopyObjectCommand({
          Bucket: settings.publicBucket,
          Key: destination,
          CopySource: `/${settings.privateBucket}/${encodedSource}`,
          CopySourceIfMatch: `"${metadata.etag}"`,
          MetadataDirective: "REPLACE",
          ContentType: metadata.contentType,
        }),
        { abortSignal: signal },
      );
      const copied = await this.head("PUBLIC", destination, signal);
      if (
        !copied ||
        copied.sizeBytes !== metadata.sizeBytes ||
        copied.contentType !== metadata.contentType
      )
        throw new Error("Published derivative failed metadata verification");
      return copied;
    },

    async readDerivative({ scope, key, range }) {
      const response = await s3.send(
        new GetObjectCommand({
          Bucket: objectBucket(settings, scope),
          Key: derivativeKey(scope, key),
          Range: range,
        }),
      );
      if (!response.Body) throw new Error("Object body is empty");
      return {
        body: response.Body as Readable,
        etag: normalizedEtag(response.ETag),
        sizeBytes: response.ContentLength ?? 0,
        contentType: response.ContentType ?? "application/octet-stream",
        contentRange: response.ContentRange,
        statusCode: response.$metadata.httpStatusCode ?? (range ? 206 : 200),
      };
    },

    async deleteKeys(scope, keys, signal) {
      const safeKeys = [...new Set(keys.map(assertSafeRelativePath))];
      for (let offset = 0; offset < safeKeys.length; offset += 1000) {
        const chunk = safeKeys.slice(offset, offset + 1000);
        signal?.throwIfAborted();
        const result = await s3.send(
          new DeleteObjectsCommand({
            Bucket: objectBucket(settings, scope),
            Delete: { Objects: chunk.map((Key) => ({ Key })), Quiet: true },
          }),
          { abortSignal: signal },
        );
        if (result.Errors?.length) {
          throw new Error(
            `Object deletion failed: ${[...new Set(result.Errors.map((error) => error.Code ?? "Unknown"))].join(", ")}`,
          );
        }
      }
    },

    async deletePrefix(scope, prefix, signal) {
      const safePrefix = deletionPrefix(scope, prefix);
      let previousFirstKey: string | undefined;
      while (true) {
        signal?.throwIfAborted();
        const page = await s3.send(
          new ListObjectsV2Command({
            Bucket: objectBucket(settings, scope),
            Prefix: safePrefix,
          }),
          { abortSignal: signal },
        );
        const keys = (page.Contents ?? []).flatMap((entry) => (entry.Key ? [entry.Key] : []));
        if (keys.some((key) => !key.startsWith(safePrefix))) {
          throw new Error("Storage listing returned a key outside the deletion prefix");
        }
        if (page.IsTruncated && (!keys[0] || keys[0] === previousFirstKey)) {
          throw new Error("Storage listing did not advance during deletion");
        }
        if (keys.length) await this.deleteKeys(scope, keys, signal);
        if (!page.IsTruncated) return;
        // Read the first page again after deleting it; provider pagination tokens can be invalidated by deletion.
        previousFirstKey = keys[0];
      }
    },
  };
}

import { S3Client } from "@aws-sdk/client-s3";
import { Inject, Injectable } from "@nestjs/common";
import { LOCAL_PRIVATE_MEDIA_BUCKET, LOCAL_PUBLIC_MEDIA_BUCKET } from "@streamflow/config";
import {
  type ObjectMetadata,
  type ObjectReadResult,
  createObjectStore,
  createSourceObjectKey,
} from "@streamflow/storage";
import { API_CONFIG_TOKEN } from "../constants.js";

export interface StorageConfig {
  NODE_ENV?: "development" | "production" | "test";
  STORAGE_PROVIDER?: "minio" | "cloudflare_r2";
  STORAGE_ENDPOINT?: string;
  STORAGE_PUBLIC_ENDPOINT?: string;
  STORAGE_BUCKET_NAME?: string;
  STORAGE_PRIVATE_BUCKET_NAME?: string;
  STORAGE_ACCESS_KEY_ID?: string;
  STORAGE_SECRET_ACCESS_KEY?: string;
  STORAGE_PUBLIC_URL?: string;
}

export type VerifiedObjectMetadata =
  | { exists: false }
  | { exists: true; sizeBytes: number; mimeType: string; etag: string };

@Injectable()
export class StorageService {
  private readonly s3Client: S3Client;
  private readonly objectStore: ReturnType<typeof createObjectStore>;
  private readonly bucketName: string;

  constructor(
    @Inject(API_CONFIG_TOKEN)
    private readonly config: StorageConfig,
  ) {
    const endpoint = this.config.STORAGE_ENDPOINT || "http://127.0.0.1:9000";
    this.bucketName = this.config.STORAGE_PRIVATE_BUCKET_NAME || LOCAL_PRIVATE_MEDIA_BUCKET;

    const accessKeyId = this.config.STORAGE_ACCESS_KEY_ID;
    const secretAccessKey = this.config.STORAGE_SECRET_ACCESS_KEY;

    if (this.config.NODE_ENV === "production" && (!accessKeyId || !secretAccessKey)) {
      throw new Error("Production storage requires explicit storage credentials");
    }

    // MinIO requires forcePathStyle: true; Cloudflare R2 works with both
    const isMinIO = (this.config.STORAGE_PROVIDER ?? "minio") === "minio";
    const credentials = {
      accessKeyId: accessKeyId || "minioadmin",
      secretAccessKey: secretAccessKey || "minioadmin",
    };

    this.s3Client = new S3Client({
      endpoint,
      region: "auto",
      // The browser supplies the body after signing. Avoid signing a checksum of an empty body.
      requestChecksumCalculation: "WHEN_REQUIRED",
      credentials,
      forcePathStyle: isMinIO,
    });
    const settings = {
      provider: this.config.STORAGE_PROVIDER,
      endpoint,
      privateBucket: this.bucketName,
      publicBucket: this.config.STORAGE_BUCKET_NAME || LOCAL_PUBLIC_MEDIA_BUCKET,
      publicUrl: this.config.STORAGE_PUBLIC_URL,
      ...credentials,
    };
    const uploadSigningClient = this.config.STORAGE_PUBLIC_ENDPOINT
      ? new S3Client({
          endpoint: this.config.STORAGE_PUBLIC_ENDPOINT,
          region: "auto",
          credentials,
          forcePathStyle: isMinIO,
          requestChecksumCalculation: "WHEN_REQUIRED",
        })
      : undefined;
    this.objectStore = createObjectStore(settings, this.s3Client, uploadSigningClient);
  }

  getPrivateBucketName(): string {
    return this.bucketName;
  }

  assertValidObjectKey(objectKey: string): void {
    if (!objectKey || typeof objectKey !== "string") {
      throw new Error("Invalid object key: key must be a non-empty string");
    }
    if (
      objectKey.includes("..") ||
      objectKey.includes("\0") ||
      objectKey.startsWith("/") ||
      objectKey.includes("\\")
    ) {
      throw new Error("Security Violation: Path traversal detected in object key");
    }
  }

  generateObjectKey(mediaId: string, filename: string): string {
    return createSourceObjectKey(mediaId, filename);
  }

  async generatePresignedUploadUrl(
    objectKey: string,
    mimeType: string,
    expiresInSeconds = 900,
    sizeBytes?: number,
  ): Promise<{ presignedUrl: string; expiresAt: string }> {
    this.assertValidObjectKey(objectKey);
    const { url: presignedUrl, expiresAt } = await this.objectStore.presignUpload({
      key: objectKey,
      contentType: mimeType,
      sizeBytes,
      expiresInSeconds,
    });

    return {
      presignedUrl,
      expiresAt,
    };
  }

  async verifyObjectExists(objectKey: string): Promise<VerifiedObjectMetadata> {
    this.assertValidObjectKey(objectKey);
    const res = await this.objectStore.head("PRIVATE", objectKey);
    if (!res) return { exists: false };

    return {
      exists: true,
      sizeBytes: res.sizeBytes,
      mimeType: res.contentType,
      etag: res.etag,
    };
  }

  readDerivative(
    scope: "PRIVATE" | "PUBLIC",
    key: string,
    range?: string,
  ): Promise<ObjectReadResult> {
    return this.objectStore.readDerivative({ scope, key, range });
  }

  headDerivative(scope: "PRIVATE" | "PUBLIC", key: string): Promise<ObjectMetadata | null> {
    return this.objectStore.head(scope, key);
  }
}

import { randomUUID } from "node:crypto";
import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
  PutBucketPolicyCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { type StorageSettings, createObjectStore } from "../src/object-store.js";

export interface MinioTestFixture {
  settings: StorageSettings;
  store: ReturnType<typeof createObjectStore>;
  cleanup: () => Promise<void>;
}

export async function createMinioTestFixture(input: {
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
}): Promise<MinioTestFixture> {
  const endpoint = new URL(input.endpoint);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname)) {
    throw new Error("MinIO integration tests may only target loopback hosts");
  }
  const suffix = randomUUID().replaceAll("-", "").slice(0, 20);
  const settings: StorageSettings = {
    provider: "minio",
    endpoint: input.endpoint,
    accessKeyId: input.accessKeyId,
    secretAccessKey: input.secretAccessKey,
    privateBucket: `sf-private-${suffix}`,
    publicBucket: `sf-public-${suffix}`,
  };
  const client = new S3Client({
    endpoint: input.endpoint,
    region: "us-east-1",
    credentials: { accessKeyId: input.accessKeyId, secretAccessKey: input.secretAccessKey },
    forcePathStyle: true,
    requestChecksumCalculation: "WHEN_REQUIRED",
  });
  await client.send(new CreateBucketCommand({ Bucket: settings.privateBucket }));
  await client.send(new CreateBucketCommand({ Bucket: settings.publicBucket }));
  await client.send(
    new PutBucketPolicyCommand({
      Bucket: settings.publicBucket,
      Policy: JSON.stringify({
        Version: "2012-10-17",
        Statement: [
          {
            Sid: "AllowAnonymousPublishedFixtureReads",
            Effect: "Allow",
            Principal: "*",
            Action: ["s3:GetObject"],
            Resource: [`arn:aws:s3:::${settings.publicBucket}/*`],
          },
        ],
      }),
    }),
  );
  const store = createObjectStore(settings, client);
  return {
    settings,
    store,
    cleanup: async () => {
      for (const bucket of [settings.privateBucket, settings.publicBucket]) {
        const objects = await client.send(new ListObjectsV2Command({ Bucket: bucket }));
        if (objects.Contents?.length) {
          await client.send(
            new DeleteObjectsCommand({
              Bucket: bucket,
              Delete: {
                Objects: objects.Contents.flatMap((item) => (item.Key ? [{ Key: item.Key }] : [])),
              },
            }),
          );
        }
        await client.send(new DeleteBucketCommand({ Bucket: bucket }));
      }
      await client.destroy();
    },
  };
}

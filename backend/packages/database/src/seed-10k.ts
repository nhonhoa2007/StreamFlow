import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { cleanConnectionString } from "./client.js";
import { mediaTable } from "./schema.js";

function tryLoadEnv(): void {
  if (typeof process.loadEnvFile === "function") {
    const candidates = [
      path.resolve(process.cwd(), ".env"),
      path.resolve(process.cwd(), "../../.env"),
      path.resolve(process.cwd(), "../../../.env"),
    ];
    for (const file of candidates) {
      if (fs.existsSync(file)) {
        try {
          process.loadEnvFile(file);
          break;
        } catch {
          // ignore
        }
      }
    }
  }
}

export function assertBenchmarkSeedTarget(
  connectionString: string,
  allowBenchmark: string | undefined,
) {
  if (allowBenchmark !== "1") {
    throw new Error("Set ALLOW_10K_BENCHMARK_SEED=1 to run the synthetic benchmark seed");
  }
  const url = new URL(connectionString);
  const databaseName = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (
    !databaseName.endsWith("_benchmark") ||
    !["localhost", "127.0.0.1", "::1"].includes(url.hostname)
  ) {
    throw new Error(
      "The 10k seed only runs against a local database whose name ends in _benchmark",
    );
  }
}

export async function runSeed10k(
  connectionString: string,
  allowBenchmark = process.env.ALLOW_10K_BENCHMARK_SEED,
): Promise<void> {
  assertBenchmarkSeedTarget(connectionString, allowBenchmark);
  const cleanedUrl = cleanConnectionString(connectionString);
  const client = postgres(cleanedUrl, { max: 1 });
  const db = drizzle(client);

  console.log("Seeding 10,000 synthetic media items...");
  const batchSize = 500;

  try {
    for (let batch = 0; batch < 20; batch++) {
      const rows: (typeof mediaTable.$inferInsert)[] = [];
      for (let i = 0; i < batchSize; i++) {
        const index = batch * batchSize + i + 1;
        rows.push({
          type: index % 2 === 0 ? "VIDEO" : "AUDIO",
          title: `Synthetic Media Item #${index.toString().padStart(5, "0")}`,
          slug: `synthetic-item-${index.toString().padStart(5, "0")}`,
          status: "DRAFT",
          processingStatus: "AWAITING_UPLOAD",
          moderationStatus: "DRAFT",
          publicationStatus: "UNPUBLISHED",
          durationMs: 120000 + (index % 300) * 1000,
        });
      }
      await db.insert(mediaTable).values(rows).onConflictDoNothing();
      process.stdout.write(`\rProgress: ${(batch + 1) * batchSize} / 10,000 items inserted`);
    }
    console.log("\n10,000 items seeded successfully.");
  } finally {
    await client.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  tryLoadEnv();
  const url = process.env.DATABASE_URL || "postgres://postgres:postgres@localhost:5432/streamflow";
  runSeed10k(url, process.env.ALLOW_10K_BENCHMARK_SEED)
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("10k seed failed:", err);
      process.exit(1);
    });
}

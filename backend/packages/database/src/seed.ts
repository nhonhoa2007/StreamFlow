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

const SEED_MEDIA = [
  {
    type: "AUDIO" as const,
    title: "Cyber Drift",
    slug: "audio-cyber-drift",
    durationMs: 184000,
  },
  {
    type: "AUDIO" as const,
    title: "Midnight Echoes",
    slug: "audio-midnight-echoes",
    durationMs: 215000,
  },
  {
    type: "AUDIO" as const,
    title: "Neon Horizon",
    slug: "audio-neon-horizon",
    durationMs: 160000,
  },
  {
    type: "AUDIO" as const,
    title: "Deep Frequency",
    slug: "audio-deep-frequency",
    durationMs: 240000,
  },
  {
    type: "AUDIO" as const,
    title: "Solar Pulse",
    slug: "audio-solar-pulse",
    durationMs: 198000,
  },
  {
    type: "VIDEO" as const,
    title: "Nature in Motion (Documentary)",
    slug: "video-nature-in-motion",
    durationMs: 620000,
  },
  {
    type: "VIDEO" as const,
    title: "City Lights Timelapse",
    slug: "video-city-lights-4k",
    durationMs: 450000,
  },
  {
    type: "VIDEO" as const,
    title: "Ocean Depths Adventure",
    slug: "video-ocean-depths",
    durationMs: 780000,
  },
  {
    type: "VIDEO" as const,
    title: "Mountain Trails Expedition",
    slug: "video-mountain-trails",
    durationMs: 510000,
  },
  {
    type: "VIDEO" as const,
    title: "Retro Synthetics Visualizer",
    slug: "video-retro-synthetics",
    durationMs: 330000,
  },
];

export async function runSeed(connectionString: string): Promise<void> {
  const cleanedUrl = cleanConnectionString(connectionString);
  const seedClient = postgres(cleanedUrl, { max: 1 });
  const db = drizzle(seedClient);

  try {
    await db.insert(mediaTable).values(SEED_MEDIA).onConflictDoNothing({ target: mediaTable.slug });
  } finally {
    await seedClient.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  tryLoadEnv();
  const url = process.env.DATABASE_URL || "postgres://postgres:postgres@localhost:5432/streamflow";
  runSeed(url)
    .then(() => {
      console.log("Database seeded successfully.");
      process.exit(0);
    })
    .catch((err) => {
      console.error("Seed failed:", err);
      process.exit(1);
    });
}

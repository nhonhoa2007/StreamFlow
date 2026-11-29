import { parseEventRelayEnv } from "@streamflow/config";
import { createDatabase } from "@streamflow/database";
import { createEventRelay } from "./relay.js";

export * from "./relay.js";

async function main() {
  const config = parseEventRelayEnv(process.env);
  const dbHandle = createDatabase(config.DATABASE_URL);

  const relay = createEventRelay({
    dbHandle,
    topic: config.KAFKA_PLAYBACK_TOPIC,
    kafkaBrokers: config.KAFKA_BROKERS.split(",").map((broker) => broker.trim()),
    batchSize: config.EVENT_RELAY_BATCH_SIZE,
    pollIntervalMs: config.EVENT_RELAY_POLL_INTERVAL_MS,
    maxBatchesPerPoll: config.EVENT_RELAY_MAX_BATCHES_PER_POLL,
    maxBackoffMs: config.EVENT_RELAY_MAX_BACKOFF_MS,
    leaseMs: config.EVENT_RELAY_LEASE_MS,
  });

  const onShutdown = async () => {
    console.log("Shutting down event relay...");
    await relay.close();
    await dbHandle.close();
    process.exit(0);
  };

  process.once("SIGTERM", onShutdown);
  process.once("SIGINT", onShutdown);

  relay.start();
  console.log("StreamFlow Event Relay started.");
}

if (process.argv[1]?.endsWith("index.js") || process.argv[1]?.endsWith("index.ts")) {
  main().catch((err) => {
    console.error("Failed to start Event Relay:", err);
    process.exit(1);
  });
}

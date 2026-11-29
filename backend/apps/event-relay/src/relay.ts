import {
  type DatabaseHandle,
  claimPendingOutboxEvents,
  markClaimedOutboxEventsPublished,
  revertClaimedOutboxEvents,
} from "@streamflow/database";
import { createLogger } from "@streamflow/logger";
import { Kafka, type Producer } from "kafkajs";

const logger = createLogger({ name: "event-relay" });

export interface RelayRecord {
  topic: string;
  key: string;
  value: string;
}

export type EventPublisher = (records: RelayRecord[]) => Promise<void>;

export interface EventRelayOptions {
  dbHandle: DatabaseHandle;
  topic?: string;
  batchSize?: number;
  pollIntervalMs?: number;
  maxBatchesPerPoll?: number;
  maxBackoffMs?: number;
  leaseMs?: number;
  kafkaBrokers?: string[];
  publisher?: EventPublisher;
}

export interface EventRelayHandle {
  start: () => void;
  pollOnce: () => Promise<number>;
  close: () => Promise<void>;
}

export function createEventRelay(options: EventRelayOptions): EventRelayHandle {
  const {
    dbHandle,
    topic = "media-playback-events",
    batchSize = 50,
    pollIntervalMs = 1_000,
    maxBatchesPerPoll = 10,
    maxBackoffMs = 30_000,
    leaseMs = 300_000,
    kafkaBrokers = ["127.0.0.1:9092"],
    publisher,
  } = options;

  let kafkaProducer: Producer | null = null;
  let running = false;
  let timer: NodeJS.Timeout | null = null;
  let inFlightPromise: Promise<number> | null = null;
  let retryDelayMs = pollIntervalMs;

  const publish = async (records: RelayRecord[]): Promise<void> => {
    if (publisher) {
      await publisher(records);
      return;
    }
    if (!kafkaProducer) {
      const kafka = new Kafka({
        clientId: "streamflow-event-relay",
        brokers: kafkaBrokers,
      });
      const producer = kafka.producer();
      await producer.connect();
      kafkaProducer = producer;
    }
    await kafkaProducer.send({
      topic,
      messages: records.map(({ key, value }) => ({ key, value })),
    });
  };

  const doPoll = async (): Promise<number> => {
    const claimedRows = await claimPendingOutboxEvents(dbHandle.client, batchSize, leaseMs);
    if (claimedRows.length === 0) {
      return 0;
    }

    const leaseToken = claimedRows[0].lease_token;
    const eventIds = claimedRows.map((row) => row.id);

    try {
      const records: RelayRecord[] = claimedRows.map((row) => ({
        topic,
        key: row.aggregate_id,
        value: JSON.stringify({
          eventId: row.id,
          aggregateType: row.aggregate_type,
          aggregateId: row.aggregate_id,
          eventType: row.event_type,
          payload: row.payload,
          createdAt: row.created_at,
        }),
      }));

      await publish(records);
      const published = await markClaimedOutboxEventsPublished(
        dbHandle.client,
        eventIds,
        leaseToken,
      );
      if (published < claimedRows.length) {
        logger.warn(
          { claimed: claimedRows.length, published },
          "Outbox lease expired before confirmation",
        );
      }
      return published;
    } catch (err) {
      try {
        await revertClaimedOutboxEvents(dbHandle.client, eventIds, leaseToken);
      } catch {
        // The lease expires if PostgreSQL cannot release the batch now.
      }
      throw err;
    }
  };

  const pollOnce = (): Promise<number> => {
    inFlightPromise ??= doPoll().finally(() => {
      inFlightPromise = null;
    });
    return inFlightPromise;
  };

  const scheduleNext = (delayMs: number) => {
    if (!running) return;
    timer = setTimeout(async () => {
      timer = null;
      try {
        for (let batch = 0; batch < maxBatchesPerPoll && running; batch++) {
          const published = await pollOnce();
          retryDelayMs = pollIntervalMs;
          if (published < batchSize) break;
        }
        scheduleNext(pollIntervalMs);
      } catch (err) {
        logger.warn({ err, retryDelayMs }, "Outbox poll failed");
        scheduleNext(retryDelayMs);
        retryDelayMs = Math.min(maxBackoffMs, retryDelayMs * 2);
      }
    }, delayMs);
  };

  return {
    start: () => {
      if (running) return;
      running = true;
      retryDelayMs = pollIntervalMs;
      scheduleNext(0);
    },
    pollOnce,
    close: async () => {
      running = false;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (inFlightPromise) {
        try {
          await inFlightPromise;
        } catch {
          // Ignore
        }
      }
      if (kafkaProducer) {
        await kafkaProducer.disconnect();
        kafkaProducer = null;
      }
    },
  };
}

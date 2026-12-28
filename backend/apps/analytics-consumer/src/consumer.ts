import { setTimeout as delay } from "node:timers/promises";
import { type DatabaseHandle, processAnalyticsEventAtomic } from "@streamflow/database";
import { createLogger } from "@streamflow/logger";
import kafkaJs, { type Consumer, Kafka } from "kafkajs";

const { KafkaJSError, KafkaJSNumberOfRetriesExceeded } = kafkaJs;
const logger = createLogger({ name: "analytics-consumer" });
const STARTUP_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 10_000];

function isRetriableStartupError(error: unknown): boolean {
  if (error instanceof KafkaJSNumberOfRetriesExceeded) {
    return isRetriableStartupError(error.cause);
  }
  return error instanceof KafkaJSError && error.retriable;
}

export interface AnalyticsEventMessage {
  eventId: string;
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  payload: Record<string, unknown>;
  createdAt: Date;
}

export interface AnalyticsConsumerOptions {
  dbHandle: DatabaseHandle;
  consumerGroup?: string;
  topic?: string;
  kafkaBrokers?: string[];
}

export interface AnalyticsConsumerHandle {
  processMessage: (msg: AnalyticsEventMessage) => Promise<{ processed: boolean }>;
  start: () => Promise<void>;
  close: () => Promise<void>;
}

export function createAnalyticsConsumer(
  options: AnalyticsConsumerOptions,
): AnalyticsConsumerHandle {
  const {
    dbHandle,
    consumerGroup = "streamflow-analytics-group",
    topic = "media-playback-events",
    kafkaBrokers = ["127.0.0.1:9092"],
  } = options;

  let consumer: Consumer | null = null;
  const shutdown = new AbortController();

  const processMessage = async (msg: AnalyticsEventMessage): Promise<{ processed: boolean }> => {
    if (msg.eventType === "playback.started" || msg.eventType === "playback.progress") {
      const watchTimeSeconds = Number(msg.payload?.watchTimeSeconds || 0);
      const watchedMs = Math.max(0, Math.floor(Number(msg.payload?.watchedMs) || 0));
      return await processAnalyticsEventAtomic(dbHandle.client, {
        eventId: msg.eventId,
        consumerGroup,
        mediaId: msg.aggregateId,
        eventType: msg.eventType,
        timestamp: new Date(msg.createdAt),
        watchTimeSeconds,
        watchedMs,
      });
    }
    return { processed: false };
  };

  const start = async (): Promise<void> => {
    for (let attempt = 0; !shutdown.signal.aborted; attempt++) {
      // A new client discards metadata from a broker that is still electing topic leaders.
      const kafka = new Kafka({
        clientId: "streamflow-analytics-consumer",
        brokers: kafkaBrokers,
      });

      const startingConsumer = kafka.consumer({ groupId: consumerGroup });
      consumer = startingConsumer;
      try {
        await startingConsumer.connect();
        if (shutdown.signal.aborted) {
          await startingConsumer.disconnect();
          return;
        }
        await startingConsumer.subscribe({ topic, fromBeginning: true });
        if (shutdown.signal.aborted) {
          await startingConsumer.disconnect();
          return;
        }

        await startingConsumer.run({
          eachMessage: async ({ message }) => {
            if (!message.value) return;
            let parsed: {
              eventId: string;
              aggregateType: string;
              aggregateId: string;
              eventType: string;
              payload: Record<string, unknown>;
              createdAt: string;
            };
            try {
              parsed = JSON.parse(message.value.toString());
            } catch {
              // Malformed JSON is skipped
              return;
            }

            // Database errors must propagate to KafkaJS so the message is not committed
            await processMessage({
              eventId: parsed.eventId,
              aggregateType: parsed.aggregateType,
              aggregateId: parsed.aggregateId,
              eventType: parsed.eventType,
              payload: parsed.payload,
              createdAt: new Date(parsed.createdAt),
            });
          },
        });
        return;
      } catch (error) {
        if (consumer === startingConsumer) {
          consumer = null;
          try {
            await startingConsumer.disconnect();
          } catch (cleanupError) {
            throw new AggregateError([error, cleanupError], "Failed to clean up Kafka startup", {
              cause: error,
            });
          }
        }
        if (shutdown.signal.aborted) return;
        const retryDelayMs = STARTUP_RETRY_DELAYS_MS[attempt];
        if (!isRetriableStartupError(error) || retryDelayMs === undefined) throw error;

        logger.warn({ err: error, attempt: attempt + 1, retryDelayMs }, "Retrying Kafka startup");
        await delay(retryDelayMs, undefined, { signal: shutdown.signal }).catch((error) => {
          if (!shutdown.signal.aborted) throw error;
        });
      }
    }
  };

  return {
    processMessage,
    start,
    close: async () => {
      shutdown.abort();
      const activeConsumer = consumer;
      consumer = null;
      await activeConsumer?.disconnect();
    },
  };
}

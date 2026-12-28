import type { DatabaseHandle } from "@streamflow/database";
import kafkaJs, { type EachMessagePayload, Kafka } from "kafkajs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAnalyticsConsumer } from "../src/consumer.js";

const { createKafkaConsumer, processAnalyticsEventAtomic, startupDelay } = vi.hoisted(() => ({
  createKafkaConsumer: vi.fn(),
  processAnalyticsEventAtomic: vi.fn(),
  startupDelay: vi.fn(),
}));
const {
  KafkaJSError,
  KafkaJSNonRetriableError,
  KafkaJSNumberOfRetriesExceeded,
  KafkaJSProtocolError,
} = kafkaJs;

vi.mock("kafkajs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("kafkajs")>()),
  Kafka: vi.fn(() => ({ consumer: createKafkaConsumer })),
}));
vi.mock("@streamflow/database", () => ({ processAnalyticsEventAtomic }));
vi.mock("@streamflow/logger", () => ({ createLogger: () => ({ warn: vi.fn() }) }));
vi.mock("node:timers/promises", () => ({ setTimeout: startupDelay }));

function fakeConsumer() {
  return {
    connect: vi.fn().mockResolvedValue(undefined),
    subscribe: vi.fn().mockResolvedValue(undefined),
    run: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn().mockResolvedValue(undefined),
  };
}

const dbHandle = { client: {} } as DatabaseHandle;

describe("Analytics consumer Kafka startup", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    createKafkaConsumer.mockImplementation(fakeConsumer);
    startupDelay.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("connects, subscribes from the beginning, and closes the active consumer", async () => {
    const kafkaConsumer = fakeConsumer();
    createKafkaConsumer.mockReturnValue(kafkaConsumer);
    const handle = createAnalyticsConsumer({ dbHandle });

    await handle.start();

    expect(kafkaConsumer.connect).toHaveBeenCalledOnce();
    expect(kafkaConsumer.subscribe).toHaveBeenCalledWith({
      topic: "media-playback-events",
      fromBeginning: true,
    });
    expect(kafkaConsumer.run).toHaveBeenCalledOnce();
    expect(kafkaConsumer.disconnect).not.toHaveBeenCalled();
    await handle.close();
    await handle.close();
    expect(kafkaConsumer.disconnect).toHaveBeenCalledOnce();
  });

  it.each([
    ["UNKNOWN_TOPIC_OR_PARTITION", 3],
    ["LEADER_NOT_AVAILABLE", 5],
    ["NOT_LEADER_FOR_PARTITION", 6],
  ])("retries fresh-topic metadata error %s with a new client", async (type, code) => {
    const first = fakeConsumer();
    const second = fakeConsumer();
    const error = new KafkaJSProtocolError(
      Object.assign(new Error("This server does not host this topic-partition"), {
        type,
        code,
        retriable: true,
      }),
    );
    first.subscribe.mockRejectedValueOnce(error);
    createKafkaConsumer.mockReturnValueOnce(first).mockReturnValueOnce(second);
    let retry: () => void = () => {};
    startupDelay.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          retry = resolve;
        }),
    );
    const handle = createAnalyticsConsumer({ dbHandle });
    const started = handle.start();

    await vi.waitFor(() => expect(startupDelay).toHaveBeenCalledOnce());
    expect(first.disconnect).toHaveBeenCalledOnce();
    expect(second.connect).not.toHaveBeenCalled();
    expect(startupDelay).toHaveBeenCalledWith(1_000, undefined, {
      signal: expect.any(AbortSignal),
    });
    retry();
    await started;

    expect(Kafka).toHaveBeenCalledTimes(2);
    expect(second.connect).toHaveBeenCalledOnce();
    expect(second.subscribe).toHaveBeenCalledOnce();
    expect(second.run).toHaveBeenCalledOnce();
    expect(first.run).not.toHaveBeenCalled();
    await handle.close();
  });

  it("retries an exhausted KafkaJS connection retry when its cause is transient", async () => {
    const first = fakeConsumer();
    const second = fakeConsumer();
    first.connect.mockRejectedValueOnce(
      new KafkaJSNumberOfRetriesExceeded(new KafkaJSError("Broker not ready"), {
        retryCount: 5,
        retryTime: 1_000,
      }),
    );
    createKafkaConsumer.mockReturnValueOnce(first).mockReturnValueOnce(second);
    const handle = createAnalyticsConsumer({ dbHandle });
    const started = handle.start();

    await started;

    expect(first.disconnect).toHaveBeenCalledOnce();
    expect(first.subscribe).not.toHaveBeenCalled();
    expect(second.run).toHaveBeenCalledOnce();
    await handle.close();
  });

  it("stops after six failed attempts, cleans up every client, and preserves the final error", async () => {
    const error = new KafkaJSError("Broker still unavailable");
    const attempts = Array.from({ length: 6 }, () => {
      const kafkaConsumer = fakeConsumer();
      kafkaConsumer.subscribe.mockRejectedValue(error);
      return kafkaConsumer;
    });
    for (const attempt of attempts) createKafkaConsumer.mockReturnValueOnce(attempt);
    const handle = createAnalyticsConsumer({ dbHandle });
    await expect(handle.start()).rejects.toBe(error);
    expect(createKafkaConsumer).toHaveBeenCalledTimes(6);
    expect(startupDelay.mock.calls.map(([delayMs]) => delayMs)).toEqual([
      1_000, 2_000, 4_000, 8_000, 10_000,
    ]);
    for (const attempt of attempts) expect(attempt.disconnect).toHaveBeenCalledOnce();
    await handle.close();
    expect(attempts[5].disconnect).toHaveBeenCalledOnce();
  });

  it.each([
    new KafkaJSNonRetriableError("Not authorized to access this topic"),
    new KafkaJSNumberOfRetriesExceeded(new KafkaJSNonRetriableError("Invalid configuration"), {
      retryCount: 5,
      retryTime: 1_000,
    }),
    new Error("Unexpected startup failure"),
  ])("does not retry a permanent or non-Kafka failure: $message", async (error) => {
    const kafkaConsumer = fakeConsumer();
    kafkaConsumer.subscribe.mockRejectedValueOnce(error);
    createKafkaConsumer.mockReturnValue(kafkaConsumer);
    const handle = createAnalyticsConsumer({ dbHandle });

    await expect(handle.start()).rejects.toBe(error);

    expect(createKafkaConsumer).toHaveBeenCalledOnce();
    expect(kafkaConsumer.disconnect).toHaveBeenCalledOnce();
    expect(startupDelay).not.toHaveBeenCalled();
  });

  it("reports both startup and cleanup errors without creating another client", async () => {
    const error = new KafkaJSError("Broker not ready");
    const cleanupError = new Error("Disconnect failed");
    const kafkaConsumer = fakeConsumer();
    kafkaConsumer.subscribe.mockRejectedValueOnce(error);
    kafkaConsumer.disconnect.mockRejectedValueOnce(cleanupError);
    createKafkaConsumer.mockReturnValue(kafkaConsumer);
    const handle = createAnalyticsConsumer({ dbHandle });

    await expect(handle.start()).rejects.toMatchObject({
      cause: error,
      errors: [error, cleanupError],
    });

    expect(createKafkaConsumer).toHaveBeenCalledOnce();
    expect(startupDelay).not.toHaveBeenCalled();
  });

  it("cancels the retry delay when closed without starting another client", async () => {
    const kafkaConsumer = fakeConsumer();
    kafkaConsumer.subscribe.mockRejectedValueOnce(new KafkaJSError("Topic leader not ready"));
    createKafkaConsumer.mockReturnValue(kafkaConsumer);
    startupDelay.mockImplementationOnce(
      (_delayMs, _value, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("Retry cancelled")), {
            once: true,
          });
        }),
    );
    const handle = createAnalyticsConsumer({ dbHandle });
    const started = handle.start();
    await vi.waitFor(() => expect(startupDelay).toHaveBeenCalledOnce());

    await handle.close();
    await started;

    expect(createKafkaConsumer).toHaveBeenCalledOnce();
    expect(kafkaConsumer.disconnect).toHaveBeenCalledOnce();
    expect(kafkaConsumer.run).not.toHaveBeenCalled();
  });

  it("disconnects a connection that completes after shutdown", async () => {
    const kafkaConsumer = fakeConsumer();
    let connected: () => void = () => {};
    kafkaConsumer.connect.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          connected = resolve;
        }),
    );
    createKafkaConsumer.mockReturnValue(kafkaConsumer);
    const handle = createAnalyticsConsumer({ dbHandle });
    const started = handle.start();

    await handle.close();
    connected();
    await started;

    expect(kafkaConsumer.disconnect).toHaveBeenCalledTimes(2);
    expect(kafkaConsumer.subscribe).not.toHaveBeenCalled();
    expect(kafkaConsumer.run).not.toHaveBeenCalled();
  });

  it("leaves database failures in message processing visible to KafkaJS", async () => {
    const kafkaConsumer = fakeConsumer();
    createKafkaConsumer.mockReturnValue(kafkaConsumer);
    const handle = createAnalyticsConsumer({ dbHandle });
    await handle.start();
    const error = new Error("Database unavailable");
    processAnalyticsEventAtomic.mockRejectedValueOnce(error);
    const { eachMessage } = kafkaConsumer.run.mock.calls[0][0];

    await expect(
      eachMessage({
        message: {
          value: Buffer.from(
            JSON.stringify({
              eventId: "event-1",
              aggregateType: "playback",
              aggregateId: "media-1",
              eventType: "playback.started",
              payload: {},
              createdAt: "2026-12-28T00:00:00.000Z",
            }),
          ),
        },
      } as EachMessagePayload),
    ).rejects.toBe(error);

    expect(createKafkaConsumer).toHaveBeenCalledOnce();
    await handle.close();
  });
});

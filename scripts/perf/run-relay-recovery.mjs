#!/usr/bin/env node
// Real PostgreSQL + Kafka recovery drill. Builds must precede this script:
// pnpm --filter @streamflow/event-relay... build
// pnpm --filter @streamflow/analytics-consumer... build
// node scripts/perf/run-relay-recovery.mjs --kafka-home /path/to/kafka_2.13-3.7.0
// Add --postgres-mode docker with a local unix:// DOCKER_HOST to use PostgreSQL 16.
// Requires native PostgreSQL tools and Java; never connects to an existing database/broker.
import assert from "node:assert/strict";
import { fork, spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { access, mkdtemp, readFile, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Kafka, logLevel } from "kafkajs";
import { createAnalyticsConsumer } from "../../backend/apps/analytics-consumer/dist/consumer.js";
import { createEventRelay } from "../../backend/apps/event-relay/dist/relay.js";
import { createDatabase, runMigrations } from "../../backend/packages/database/dist/src/index.js";

const scriptPath = fileURLToPath(import.meta.url);
const root = path.resolve(path.dirname(scriptPath), "../..");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(description, callback, timeoutMs = 90_000) {
  const start = Date.now();
  let lastError;
  while (Date.now() - start < timeoutMs) {
    try {
      const value = await callback();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(100);
  }
  throw new Error(`Timeout: ${description}${lastError ? ` (${lastError.message})` : ""}`);
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function checked(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", ...options });
  if (result.status !== 0) {
    throw new Error(`${path.basename(command)} failed: ${result.error?.message ?? result.stderr}`);
  }
  return result.stdout.trim();
}

function loggedProcess(command, args, logFile, options = {}) {
  const log = createWriteStream(logFile, { flags: "a" });
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], ...options });
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  child.once("exit", () => log.end());
  child.once("error", () => log.end());
  return child;
}

async function stop(child, signal = "SIGTERM") {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill(signal);
  let timer;
  await Promise.race([
    exited,
    new Promise((resolve) => {
      timer = setTimeout(resolve, 15_000);
    }),
  ]);
  clearTimeout(timer);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await exited;
  }
}

async function worker() {
  const dbHandle = createDatabase(process.env.RECOVERY_DATABASE_URL);
  const stalled = process.env.RECOVERY_WORKER_MODE === "stall-after-claim";
  const relay = createEventRelay({
    dbHandle,
    kafkaBrokers: [process.env.RECOVERY_BROKER],
    topic: process.env.RECOVERY_TOPIC,
    batchSize: 5,
    pollIntervalMs: 50,
    maxBatchesPerPoll: 1,
    maxBackoffMs: 500,
    leaseMs: 4_000,
    ...(stalled
      ? {
          publisher: async (records) => {
            process.send?.({
              phase: "claimed",
              eventIds: records.map((r) => JSON.parse(r.value).eventId),
            });
            await new Promise(() => {});
          },
        }
      : {}),
  });
  const close = async () => {
    await relay.close();
    await dbHandle.close();
    process.exit(0);
  };
  process.once("SIGTERM", close);
  process.once("SIGINT", close);
  relay.start();
  process.send?.({ phase: "started" });
}

export async function runRecovery({ kafkaHome, output, postgresMode = "native" } = {}) {
  assert.ok(kafkaHome, "Pass --kafka-home pointing to an Apache Kafka 3.7.0 distribution");
  assert.ok(["native", "docker"].includes(postgresMode), "Postgres mode must be native or docker");
  if (postgresMode === "docker") {
    assert.ok(
      process.env.DOCKER_HOST?.startsWith("unix://"),
      "Docker mode requires an explicit local unix:// DOCKER_HOST",
    );
  }
  const kafkaBin = path.join(path.resolve(kafkaHome), "bin");
  await access(path.join(kafkaBin, "kafka-server-start.sh"));
  const runDir = await mkdtemp(path.join(os.tmpdir(), "streamflow-p0-recovery-"));
  const report = {
    startedAt: new Date().toISOString(),
    runDir,
    scenarios: [],
    passed: false,
    runtime: {
      node: process.version,
      postgresMode,
      kafka: checked(path.join(kafkaBin, "kafka-topics.sh"), ["--version"]),
    },
    configuration: {
      relayBatchSize: 5,
      relayPollMs: 50,
      maxBatchesPerPoll: 1,
      leaseMs: 4_000,
      kafkaHeapMiB: 256,
    },
  };
  const services = [];
  const relays = new Set();
  let kafkaProcess;
  let admin;
  let consumer;
  let audit;
  let db;
  let pgContainer;
  const auditDeliveries = new Map();
  const group = "streamflow-p0-recovery-analytics";
  const topic = "streamflow-p0-recovery-playback";
  const pgPort = await freePort();
  const brokerPort = await freePort();
  const controllerPort = await freePort();
  const broker = `127.0.0.1:${brokerPort}`;
  const kafkaConfig = path.join(runDir, "kafka.properties");
  const kafkaLog = path.join(runDir, "kafka.log");
  const pgData = path.join(runDir, "postgres");
  const dbUrl = `postgres://postgres@127.0.0.1:${pgPort}/streamflow_p0_recovery`;
  const spawnKafka = () => {
    kafkaProcess = loggedProcess(
      path.join(kafkaBin, "kafka-server-start.sh"),
      [kafkaConfig],
      kafkaLog,
      {
        env: { ...process.env, KAFKA_HEAP_OPTS: "-Xms256m -Xmx256m" },
      },
    );
    services.push(kafkaProcess);
    return kafkaProcess;
  };
  const relay = (name, mode = "normal") => {
    const child = fork(scriptPath, ["--relay-worker"], {
      cwd: root,
      env: {
        ...process.env,
        RECOVERY_DATABASE_URL: `${dbUrl}?application_name=${name}`,
        RECOVERY_BROKER: broker,
        RECOVERY_TOPIC: topic,
        RECOVERY_WORKER_MODE: mode,
        KAFKAJS_NO_PARTITIONER_WARNING: "1",
      },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    const log = createWriteStream(path.join(runDir, `${name}.log`));
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    child.once("exit", () => log.end());
    relays.add(child);
    return child;
  };
  const haltRelays = async () => {
    await Promise.all([...relays].map((child) => stop(child)));
    relays.clear();
  };
  const seed = async (name, starts, progress = starts) => {
    const id = randomUUID();
    await db.client`
      INSERT INTO media(id, type, title, slug, status)
      VALUES(${id}::uuid, 'VIDEO', ${name}, ${`recovery-${id}`}, 'READY')
    `;
    const values = Array.from({ length: starts + progress }, (_, i) => ({
      id: randomUUID(),
      aggregate_type: "playback",
      aggregate_id: id,
      event_type: i < starts ? "playback.started" : "playback.progress",
      // Drizzle configures the shared client's JSON serializer as identity.
      payload: JSON.stringify({ mediaId: id, watchTimeSeconds: i < starts ? 0 : 7 }),
      status: "PENDING",
    }));
    await db.client`INSERT INTO outbox_events ${db.client(values, "id", "aggregate_type", "aggregate_id", "event_type", "payload", "status")}`;
    return {
      name,
      mediaId: id,
      events: values.length,
      expectedPlayCount: starts,
      expectedWatchSeconds: progress * 7,
    };
  };
  const snapshot = async (fixture) => {
    const [row] = await db.client`
      SELECT count(*)::int AS total,
        count(*) FILTER (WHERE o.status <> 'PUBLISHED')::int AS unpublished,
        count(*) FILTER (WHERE p.event_id IS NULL)::int AS missing,
        count(*) FILTER (WHERE o.status = 'PROCESSING')::int AS processing
      FROM outbox_events o LEFT JOIN processed_events p
        ON p.event_id = o.id AND p.consumer_group = ${group}
      WHERE o.aggregate_id = ${fixture.mediaId}::uuid
    `;
    const [stats] =
      await db.client`SELECT play_count, total_watch_time_seconds FROM media_playback_stats WHERE media_id = ${fixture.mediaId}::uuid`;
    const ids =
      await db.client`SELECT id FROM outbox_events WHERE aggregate_id = ${fixture.mediaId}::uuid`;
    return {
      ...row,
      playCount: stats?.play_count ?? 0,
      watchSeconds: Number(stats?.total_watch_time_seconds ?? 0),
      brokerDeliveries: ids.reduce((sum, e) => sum + (auditDeliveries.get(e.id)?.size ?? 0), 0),
      uniqueBrokerEvents: ids.filter((e) => auditDeliveries.has(e.id)).length,
    };
  };
  const drain = async (fixture, start = Date.now()) => {
    const state = await until(
      `${fixture.name} drain`,
      async () => {
        const current = await snapshot(fixture);
        return (
          current.total === fixture.events &&
          current.unpublished === 0 &&
          current.missing === 0 &&
          current.uniqueBrokerEvents === fixture.events &&
          current
        );
      },
      120_000,
    );
    assert.equal(state.playCount, fixture.expectedPlayCount);
    assert.equal(state.watchSeconds, fixture.expectedWatchSeconds);
    return { ...fixture, ...state, drainMs: Date.now() - start };
  };
  try {
    if (postgresMode === "docker") {
      pgContainer = `streamflow-p0-recovery-${randomUUID().slice(0, 8)}`;
      checked("docker", [
        "run",
        "--detach",
        "--rm",
        "--name",
        pgContainer,
        "--label",
        "streamflow.scope=p0-recovery",
        "--memory",
        "256m",
        "--cpus",
        "1",
        "--publish",
        `127.0.0.1:${pgPort}:5432`,
        "--env",
        "POSTGRES_HOST_AUTH_METHOD=trust",
        "postgres:16-alpine",
        "postgres",
        "-c",
        "max_connections=40",
        "-c",
        "shared_buffers=32MB",
      ]);
      report.runtime.postgres = checked("docker", ["exec", pgContainer, "postgres", "--version"]);
    } else {
      checked("initdb", ["-D", pgData, "-U", "postgres", "-A", "trust", "--no-locale"]);
      const pg = loggedProcess(
        "postgres",
        ["-D", pgData, "-h", "127.0.0.1", "-p", String(pgPort), "-c", "unix_socket_directories="],
        path.join(runDir, "postgres.log"),
      );
      services.push(pg);
      report.runtime.postgres = checked("postgres", ["--version"]);
    }
    await until(
      "isolated PostgreSQL ready",
      async () =>
        spawnSync("pg_isready", ["-h", "127.0.0.1", "-p", String(pgPort), "-U", "postgres"], {
          stdio: "ignore",
        }).status === 0,
    );
    checked("createdb", [
      "-h",
      "127.0.0.1",
      "-p",
      String(pgPort),
      "-U",
      "postgres",
      "streamflow_p0_recovery",
    ]);
    await runMigrations(dbUrl);
    db = createDatabase(dbUrl);
    await db.client`CREATE TABLE recovery_claim_audit (worker text, event_id uuid, lease_token uuid, claimed_at timestamptz DEFAULT now())`;
    await db.client.unsafe(`CREATE FUNCTION recovery_audit_claim() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.status = 'PROCESSING' AND NEW.lease_token IS DISTINCT FROM OLD.lease_token THEN
        INSERT INTO recovery_claim_audit(worker,event_id,lease_token) VALUES(current_setting('application_name'),NEW.id,NEW.lease_token);
      END IF; RETURN NEW; END $$;
      CREATE TRIGGER recovery_claim_audit AFTER UPDATE ON outbox_events FOR EACH ROW EXECUTE FUNCTION recovery_audit_claim()`);
    await writeFile(
      kafkaConfig,
      [
        "process.roles=broker,controller",
        "node.id=1",
        `controller.quorum.voters=1@127.0.0.1:${controllerPort}`,
        `listeners=PLAINTEXT://127.0.0.1:${brokerPort},CONTROLLER://127.0.0.1:${controllerPort}`,
        `advertised.listeners=PLAINTEXT://127.0.0.1:${brokerPort}`,
        "controller.listener.names=CONTROLLER",
        "listener.security.protocol.map=CONTROLLER:PLAINTEXT,PLAINTEXT:PLAINTEXT",
        "inter.broker.listener.name=PLAINTEXT",
        `log.dirs=${path.join(runDir, "kafka-data")}`,
        "num.partitions=3",
        "offsets.topic.replication.factor=1",
        "transaction.state.log.replication.factor=1",
        "transaction.state.log.min.isr=1",
        "group.initial.rebalance.delay.ms=0",
      ].join("\n"),
    );
    const clusterId = checked(path.join(kafkaBin, "kafka-storage.sh"), ["random-uuid"]);
    checked(path.join(kafkaBin, "kafka-storage.sh"), [
      "format",
      "-t",
      clusterId,
      "-c",
      kafkaConfig,
    ]);
    spawnKafka();
    const kafka = new Kafka({
      brokers: [broker],
      clientId: "streamflow-p0-recovery-audit",
      logLevel: logLevel.NOTHING,
      retry: { initialRetryTime: 100, retries: 8 },
    });
    admin = kafka.admin();
    await until("Kafka broker ready", async () => {
      await admin.connect();
      return true;
    });
    await admin.createTopics({ topics: [{ topic, numPartitions: 3, replicationFactor: 1 }] });
    consumer = createAnalyticsConsumer({
      dbHandle: db,
      kafkaBrokers: [broker],
      topic,
      consumerGroup: group,
    });
    await consumer.start();
    audit = kafka.consumer({ groupId: "streamflow-p0-recovery-broker-audit" });
    await audit.connect();
    await audit.subscribe({ topic, fromBeginning: true });
    await audit.run({
      eachMessage: async ({ partition, message }) => {
        const event = JSON.parse(message.value.toString());
        const records = auditDeliveries.get(event.eventId) ?? new Set();
        records.add(`${partition}:${message.offset}`);
        auditDeliveries.set(event.eventId, records);
      },
    });
    relay("recovery-relay-1");
    report.scenarios.push(await drain(await seed("baseline", 10)));

    const outageStartedAt = Date.now();
    await stop(kafkaProcess);
    const outage = await seed("kafka-interruption", 20);
    await sleep(1_500);
    const duringOutage = await snapshot(outage);
    assert.equal(duringOutage.unpublished, outage.events);
    assert.equal(duringOutage.missing, outage.events);
    const restartedAt = Date.now();
    spawnKafka();
    report.scenarios.push({
      ...(await drain(outage, restartedAt)),
      outageMs: restartedAt - outageStartedAt,
      duringOutage,
    });

    await haltRelays();
    const crash = await seed("relay-sigkill-lease-recovery", 8);
    const stalled = relay("recovery-relay-stalled", "stall-after-claim");
    const claimed = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Relay did not claim a batch")), 15_000);
      stalled.on("message", (message) => {
        if (message.phase === "claimed") {
          clearTimeout(timer);
          resolve(message);
        }
      });
    });
    const killedAt = Date.now();
    await stop(stalled, "SIGKILL");
    assert.equal(stalled.signalCode, "SIGKILL");
    const [lease] =
      await db.client`SELECT min(lease_expires_at) AS expires_at FROM outbox_events WHERE id = ANY(${claimed.eventIds}::uuid[])`;
    relay("recovery-relay-after-kill");
    await sleep(300);
    const [unexpired] =
      await db.client`SELECT count(*)::int AS count FROM outbox_events WHERE id = ANY(${claimed.eventIds}::uuid[]) AND status = 'PROCESSING' AND lease_expires_at > clock_timestamp()`;
    assert.equal(unexpired.count, claimed.eventIds.length);
    report.scenarios.push({
      ...(await drain(crash, killedAt)),
      killedSignal: stalled.signalCode,
      abandonedClaims: claimed.eventIds.length,
      leaseExpiresAt: lease.expires_at,
      claimsStillFencedBeforeExpiry: unexpired.count,
    });

    await haltRelays();
    const replay = await seed("broker-ack-db-confirmation-failure", 1, 0);
    await db.client.unsafe(`CREATE FUNCTION recovery_fail_publication() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.status = 'PUBLISHED' AND NEW.aggregate_id = '${replay.mediaId}'::uuid THEN
        RAISE EXCEPTION 'P0_RECOVERY_INJECTED_CONFIRMATION_FAILURE';
      END IF; RETURN NEW; END $$;
      CREATE TRIGGER recovery_fail_publication BEFORE UPDATE ON outbox_events FOR EACH ROW EXECUTE FUNCTION recovery_fail_publication()`);
    relay("recovery-relay-mark-failure");
    const beforeRelease = await until(
      "real broker replay while DB confirmation fails",
      async () => {
        const state = await snapshot(replay);
        return (
          state.missing === 0 && state.unpublished === 1 && state.brokerDeliveries >= 2 && state
        );
      },
    );
    assert.equal(beforeRelease.playCount, 1);
    await db.client.unsafe(
      "DROP TRIGGER recovery_fail_publication ON outbox_events; DROP FUNCTION recovery_fail_publication()",
    );
    report.scenarios.push({
      ...(await drain(replay)),
      beforeRelease,
      injectedFailure: "PostgreSQL trigger rejects PUBLISHED after Kafka send",
    });

    await haltRelays();
    relay("recovery-relay-parallel-a");
    relay("recovery-relay-parallel-b");
    const parallel = await seed("two-relay-drain", 100);
    const parallelResult = await drain(parallel);
    const claims =
      await db.client`SELECT worker, count(*)::int AS claimed FROM recovery_claim_audit WHERE event_id IN (SELECT id FROM outbox_events WHERE aggregate_id = ${parallel.mediaId}::uuid) GROUP BY worker ORDER BY worker`;
    assert.equal(claims.length, 2);
    assert.ok(claims.every((row) => row.claimed > 0));
    report.scenarios.push({ ...parallelResult, relayClaims: [...claims] });

    await haltRelays();
    // Let the production consumer commit offsets before comparing lag.
    await until("analytics Kafka lag zero", async () => {
      const [offsets, ends] = await Promise.all([
        admin.fetchOffsets({ groupId: group, topics: [topic] }),
        admin.fetchTopicOffsets(topic),
      ]);
      const committed = new Map(offsets[0].partitions.map((p) => [p.partition, p.offset]));
      report.finalKafkaLag = ends.map((p) => {
        const offset = BigInt(committed.get(p.partition) ?? "0");
        return {
          partition: p.partition,
          lag: Number(BigInt(p.offset) - (offset < 0n ? 0n : offset)),
        };
      });
      return report.finalKafkaLag.every((p) => p.lag === 0);
    });
    const [final] =
      await db.client`SELECT count(*)::int AS total, count(*) FILTER(WHERE o.status <> 'PUBLISHED')::int AS unpublished, count(*) FILTER(WHERE p.event_id IS NULL)::int AS missing FROM outbox_events o LEFT JOIN processed_events p ON p.event_id=o.id AND p.consumer_group=${group}`;
    report.finalIntegrity = final;
    assert.equal(final.unpublished, 0);
    assert.equal(final.missing, 0);
    report.passed = true;
  } catch (error) {
    report.error = error.message;
    console.error(error.stack);
    throw error;
  } finally {
    await haltRelays();
    await Promise.allSettled([audit?.disconnect(), consumer?.close(), admin?.disconnect()]);
    await db?.close();
    await Promise.all(services.reverse().map((child) => stop(child)));
    if (pgContainer) {
      const cleanup = spawnSync("docker", ["rm", "--force", "--volumes", pgContainer], {
        encoding: "utf8",
      });
      report.postgresContainerRemoved = cleanup.status === 0;
      if (cleanup.status !== 0) report.passed = false;
    }
    report.finishedAt = new Date().toISOString();
    report.sourceSha256 = Object.fromEntries(
      await Promise.all(
        [
          "backend/apps/event-relay/src/relay.ts",
          "backend/apps/analytics-consumer/src/consumer.ts",
          "backend/packages/database/src/queries.ts",
        ].map(async (file) => [
          file,
          createHash("sha256")
            .update(await readFile(path.join(root, file)))
            .digest("hex"),
        ]),
      ),
    );
    report.notes = [
      `Isolated ${postgresMode} PostgreSQL and native Kafka; loopback listeners and fresh data directories.`,
      "At-least-once transport with an idempotent analytics projection; no end-to-end exactly-once claim.",
      "Synthetic committed outbox fixtures isolate the relay/consumer gate; this is not an API load or production capacity test.",
      "Kafka/native PostgreSQL temporary data and logs are retained; Docker PostgreSQL data is removed; all services are stopped.",
    ];
    const reportPath = output ? path.resolve(output) : path.join(runDir, "report.json");
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify({ passed: report.passed, reportPath, runDir, error: report.error }));
  }
  assert.equal(report.passed, true, "Recovery drill or service cleanup failed");
  return report;
}

if (process.argv.includes("--relay-worker")) {
  worker().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
} else if (process.argv[1] === scriptPath) {
  const value = (flag) => process.argv[process.argv.indexOf(flag) + 1];
  runRecovery({
    kafkaHome: process.argv.includes("--kafka-home")
      ? value("--kafka-home")
      : process.env.KAFKA_HOME,
    output: process.argv.includes("--output") ? value("--output") : undefined,
    postgresMode: process.argv.includes("--postgres-mode") ? value("--postgres-mode") : "native",
  }).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

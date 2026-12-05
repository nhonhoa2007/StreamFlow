import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseEnv, promisify } from "node:util";
import { runWithLocks, waitForReadiness } from "./backup-runtime.mjs";

const exec = promisify(execFile);
const repoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const idPattern = /^\d{8}T\d{6}Z$/;
const idNow = () =>
  new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");

export async function runLocked(lockPath, executable, args, options = {}) {
  return runWithLocks([lockPath], executable, args, options);
}

export async function waitForLocalBackupReadiness(config, command, options = {}) {
  const service = command === "objects" ? "minio" : "postgres";
  await waitForReadiness(
    async (signal) => {
      const commandOptions = { timeout: 10_000, signal };
      await config.docker(["--context", "default", "info"], commandOptions);
      const id = await config.container(service, commandOptions);
      const { stdout } = await config.docker(
        ["--context", "default", "inspect", "--format", "{{json .State}}", id],
        commandOptions,
      );
      const state = JSON.parse(stdout);
      return state.Running === true && state.Health?.Status === "healthy";
    },
    { ...options, description: `Docker default context and ${service} readiness` },
  );
}

async function privateDirectory(directory) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid()) {
    throw new Error("Backup directory must be a real directory owned by the current user");
  }
  await chmod(directory, 0o700);
}

async function atomicJson(filename, value) {
  const temporary = `${filename}.${process.pid}.partial`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  await rename(temporary, filename);
}

export async function runScheduledBackup(config, command, operation) {
  try {
    return await operation();
  } catch (error) {
    if (["database", "objects"].includes(command)) {
      const code =
        error?.code === "BACKUP_NOT_READY"
          ? "BACKUP_NOT_READY"
          : error?.code === 75
            ? "BACKUP_LOCK_TIMEOUT"
            : "BACKUP_FAILED";
      await atomicJson(path.join(config.root, `${command}-last-failure.json`), {
        failedAt: new Date().toISOString(),
        code,
      });
    }
    throw error;
  }
}

export async function pruneObjectSnapshots(directory, keep) {
  if (!Number.isSafeInteger(keep) || keep < 1) throw new Error("keep must be a positive integer");
  const completed = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!idPattern.test(entry.name)) continue;
    if (entry.isSymbolicLink()) throw new Error("Refusing a symlink snapshot");
    if (!entry.isDirectory()) continue;
    const candidate = path.join(directory, entry.name);
    try {
      const metadataPath = path.join(candidate, "metadata.json");
      if ((await lstat(metadataPath)).isSymbolicLink()) throw new Error("Symlink metadata");
      const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
      if (
        metadata.kind === "streamflow-local-object-snapshot" &&
        metadata.complete === true &&
        typeof metadata.completedAt === "string" &&
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(metadata.completedAt) &&
        Number.isFinite(Date.parse(metadata.completedAt))
      )
        completed.push(entry.name);
    } catch (error) {
      if (error.message === "Symlink metadata") throw error;
      // Incomplete, unknown and malformed snapshots are preserved for investigation.
    }
  }
  completed.sort().reverse();
  for (const name of completed.slice(keep)) {
    await rm(path.join(directory, name), { recursive: true });
  }
}

function unitQuote(value) {
  if (/[\n\r\0]/.test(value)) throw new Error("Invalid unit path");
  return `"${value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/%/g, "%%")
    .replace(/\$/g, () => "$$")}"`;
}

export function systemdUnits({ repoDir, stateDir, nodePath }) {
  const units = {};
  for (const [kind, command, calendar] of [
    ["database", "database", "*-*-* 00:00:00 UTC"],
    ["object", "objects", "*-*-* *:00,30:00 UTC"],
  ]) {
    const name = `streamflow-local-${kind}-backup`;
    units[`${name}.service`] = `[Unit]
Description=StreamFlow local ${kind} backup
StartLimitIntervalSec=0${kind === "object" ? "\nAfter=streamflow-local-database-backup.service" : ""}

[Service]
Type=oneshot
UMask=0077
WorkingDirectory=${repoDir.replace(/%/g, "%%")}
Environment="PATH=/usr/local/bin:/usr/bin:/bin"
ExecStart=${unitQuote(nodePath)} ${unitQuote(path.join(repoDir, "scripts/local-backup.mjs"))} ${command} --state-dir ${unitQuote(stateDir)}
Restart=on-failure
RestartSec=300
TimeoutStartSec=5400
`;
    units[`${name}.timer`] = `[Unit]
Description=Schedule StreamFlow local ${kind} backup (UTC)

[Timer]
OnCalendar=${calendar}
Persistent=true
AccuracySec=1s
Unit=${name}.service

[Install]
WantedBy=timers.target
`;
  }
  return units;
}

async function settings(requestedStateDir, project) {
  const stateDir = path.resolve(requestedStateDir);
  if (stateDir.includes(",") || !/^streamflow-(staging|backup-check-[a-z0-9-]+)$/.test(project)) {
    throw new Error("Unsupported state path or project; the load project is never a backup target");
  }
  const envFile = path.join(stateDir, "staging.env");
  const stat = await lstat(envFile);
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.uid !== process.getuid() ||
    stat.mode & 0o077
  ) {
    throw new Error("staging.env must be a private regular file owned by the current user");
  }
  const env = { ...process.env, ...parseEnv(await readFile(envFile, "utf8")) };
  const root = path.join(stateDir, "backups/automated");
  await privateDirectory(root);
  env.STREAMFLOW_LOCAL_BACKUP_DIR = root;
  const compose = [
    "--context",
    "default",
    "compose",
    "--env-file",
    envFile,
    "-p",
    project,
    "-f",
    path.join(repoDir, "infra/compose/compose.staging.yaml"),
  ];
  let enabled = false;
  try {
    const marker = await lstat(path.join(root, "enabled"));
    enabled = marker.isFile() && !marker.isSymbolicLink();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (enabled) compose.push("-f", path.join(repoDir, "infra/compose/compose.staging.backup.yaml"));
  const docker = (args, options = {}) =>
    exec("docker", args, {
      cwd: repoDir,
      env,
      encoding: "utf8",
      maxBuffer: 4 * 1024 * 1024,
      ...options,
    });
  const container = async (service, options = {}) => {
    const { stdout } = await docker([...compose, "ps", "-q", service], options);
    const ids = stdout.trim().split(/\s+/);
    if (ids.length !== 1 || !/^[0-9a-f]{12,64}$/.test(ids[0]))
      throw new Error(`${service} is not running`);
    return ids[0];
  };
  return { stateDir, root, env, compose, enabled, project, docker, container };
}

async function initialize(config) {
  const postgres = path.join(config.root, "postgres");
  await mkdir(postgres, { mode: 0o700, recursive: true });
  if ((await lstat(postgres)).isSymbolicLink())
    throw new Error("Refusing a symlink PostgreSQL backup directory");
  const id = await config.container("postgres");
  const { stdout } = await config.docker([
    "--context",
    "default",
    "inspect",
    "--format",
    "{{.Image}}",
    id,
  ]);
  await config.docker([
    "--context",
    "default",
    "run",
    "--rm",
    "--pull=never",
    "--user",
    "0",
    "--mount",
    `type=bind,source=${postgres},target=/backups`,
    "--entrypoint",
    "sh",
    stdout.trim(),
    "-ec",
    "mkdir -p /backups/wal /backups/database; chown postgres:postgres /backups /backups/wal /backups/database; chmod 700 /backups /backups/wal /backups/database",
  ]);
  if (!config.enabled)
    await writeFile(path.join(config.root, "enabled"), "local-only\n", { flag: "wx", mode: 0o600 });
  return { initialized: true, restartRequired: true, root: config.root };
}

async function objectManifest(directory, prefix = "") {
  const entries = [];
  for (const entry of await readdir(path.join(directory, prefix), { withFileTypes: true })) {
    const name = path.posix.join(prefix, entry.name);
    const filename = path.join(directory, name);
    if (entry.isSymbolicLink()) throw new Error("Symlink in object snapshot");
    if (entry.isDirectory()) {
      await chmod(filename, 0o700);
      entries.push(...(await objectManifest(directory, name)));
    } else if (entry.isFile()) {
      await chmod(filename, 0o600);
      const hash = createHash("sha256");
      let bytes = 0;
      for await (const chunk of createReadStream(filename)) {
        hash.update(chunk);
        bytes += chunk.length;
      }
      entries.push({ key: name, bytes, sha256: hash.digest("hex") });
    } else throw new Error("Unexpected object snapshot entry");
  }
  return entries;
}

async function backupObjects(config) {
  const directory = path.join(config.root, "objects");
  await privateDirectory(directory);
  const id = idNow();
  if ((await readdir(directory)).some((name) => idPattern.test(name) && name >= id)) {
    throw new Error(
      "Object snapshot ID must be newer than existing snapshots; check the system clock",
    );
  }
  const partial = path.join(directory, `.${id}.partial`);
  await mkdir(partial, { mode: 0o700 });
  const containerId = await config.container("minio");
  const { stdout: image } = await config.docker([
    "--context",
    "default",
    "inspect",
    "--format",
    "{{.Image}}",
    containerId,
  ]);
  await config.docker(
    [
      "--context",
      "default",
      "run",
      "--rm",
      "--pull=never",
      "--network",
      `${config.project}_default`,
      "--user",
      `${process.getuid()}:${process.getgid()}`,
      "--mount",
      `type=bind,source=${partial},target=/snapshot`,
      "--tmpfs",
      "/tmp:rw,nosuid,nodev",
      "-e",
      "MINIO_ROOT_USER",
      "-e",
      "MINIO_ROOT_PASSWORD",
      "-e",
      "MC_CONFIG_DIR=/tmp/mc",
      "--entrypoint",
      "/bin/sh",
      image.trim(),
      "-ec",
      'umask 077; mc alias set source http://minio:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null; mc mirror --quiet source/streamflow-staging /snapshot/streamflow-staging; mc mirror --quiet source/streamflow-staging-private /snapshot/streamflow-staging-private',
    ],
    { timeout: 40 * 60_000 },
  );
  const files = await objectManifest(partial);
  await atomicJson(path.join(partial, "manifest.json"), files);
  const metadata = {
    kind: "streamflow-local-object-snapshot",
    complete: true,
    id,
    completedAt: new Date().toISOString(),
    objects: files.length,
    bytes: files.reduce((sum, entry) => sum + entry.bytes, 0),
    consistency: "sequential bucket copies; no atomic database/object recovery point",
  };
  await atomicJson(path.join(partial, "metadata.json"), metadata);
  await rename(partial, path.join(directory, id));
  await pruneObjectSnapshots(directory, 48);
  return metadata;
}

async function backupDatabase(config) {
  if (!config.enabled)
    throw new Error("Initialize backups and recreate PostgreSQL with the overlay first");
  const id = await config.container("postgres");
  const { stdout } = await config.docker(
    [
      "--context",
      "default",
      "exec",
      "--user",
      "postgres",
      id,
      "sh",
      "/opt/streamflow-backup/local-backup.sh",
      "/backups",
      idNow(),
      "7",
      "create",
    ],
    { timeout: 40 * 60_000 },
  );
  return {
    kind: "streamflow-local-database-backup",
    complete: true,
    completedAt: new Date().toISOString(),
    database: JSON.parse(stdout.trim()),
  };
}

async function safetyDump(config) {
  const directory = path.join(config.root, "safety");
  await privateDirectory(directory);
  const filename = path.join(directory, `${idNow()}.dump`);
  const child = spawn(
    "docker",
    [
      "--context",
      "default",
      "exec",
      "--user",
      "postgres",
      await config.container("postgres"),
      "sh",
      "-ec",
      'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc',
    ],
    { env: config.env, stdio: ["ignore", "pipe", "pipe"] },
  );
  let stderr = "";
  child.stderr.on("data", (data) => {
    stderr += data.toString();
  });
  const finished = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`Safety dump failed (${code}): ${stderr.slice(0, 200)}`)),
    );
  });
  await Promise.all([
    finished,
    pipeline(child.stdout, createWriteStream(`${filename}.partial`, { flags: "wx", mode: 0o600 })),
  ]);
  await rename(`${filename}.partial`, filename);
  return { safetyDump: filename };
}

async function status(config) {
  const result = { enabled: config.enabled, localOnly: true, jobs: {} };
  for (const kind of ["database", "objects"]) {
    for (const outcome of ["success", "failure"]) {
      try {
        result.jobs[`${kind}Last${outcome}`] = JSON.parse(
          await readFile(path.join(config.root, `${kind}-last-${outcome}.json`), "utf8"),
        );
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
  }
  const { stdout } = await config.docker([
    "--context",
    "default",
    "exec",
    "--user",
    "postgres",
    await config.container("postgres"),
    "sh",
    "-ec",
    `psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT json_build_object('archiveMode',current_setting('archive_mode'),'archiveTimeout',current_setting('archive_timeout'),'archivedCount',archived_count,'lastArchivedWal',last_archived_wal,'lastArchivedTime',last_archived_time,'failedCount',failed_count,'lastFailedTime',last_failed_time) FROM pg_stat_archiver"`,
  ]);
  result.wal = JSON.parse(stdout);
  return result;
}

async function main() {
  process.umask(0o077);
  const args = process.argv.slice(2);
  const command = args.shift() ?? "status";
  const stateIndex = args.indexOf("--state-dir");
  const stateDir =
    stateIndex < 0
      ? (process.env.STREAMFLOW_STAGING_STATE_DIR ??
        path.join(homedir(), ".local/share/streamflow-staging"))
      : args[stateIndex + 1];
  const projectIndex = args.indexOf("--project");
  const project = projectIndex < 0 ? "streamflow-staging" : args[projectIndex + 1];
  const config = await settings(stateDir, project);
  if (command === "status") {
    console.log(JSON.stringify(await status(config), null, 2));
    return;
  }
  if (command === "install-timers") {
    if (project !== "streamflow-staging" || !config.enabled)
      throw new Error("Timers require initialized staging backups");
    const directory = path.join(homedir(), ".config/systemd/user");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    for (const [name, content] of Object.entries(
      systemdUnits({ repoDir, stateDir: config.stateDir, nodePath: process.execPath }),
    )) {
      await writeFile(path.join(directory, name), content, { mode: 0o600 });
    }
    await exec("systemctl", ["--user", "daemon-reload"]);
    await exec("systemctl", [
      "--user",
      "enable",
      "--now",
      "streamflow-local-database-backup.timer",
      "streamflow-local-object-backup.timer",
    ]);
    console.log("Installed and enabled persistent local backup timers");
    return;
  }
  if (!["init", "database", "objects", "safety-dump"].includes(command))
    throw new Error("Unknown backup command");
  if (!args.includes("--lock-held")) {
    return runScheduledBackup(config, command, async () => {
      await waitForLocalBackupReadiness(config, command);
      const { stdout, stderr } = await runLocked(
        path.join(config.root, "operation.lock"),
        process.execPath,
        [fileURLToPath(import.meta.url), command, ...args, "--lock-held"],
        { cwd: repoDir, env: process.env },
      );
      process.stdout.write(stdout);
      process.stderr.write(stderr);
    });
  }
  try {
    const result = await {
      init: initialize,
      database: backupDatabase,
      objects: backupObjects,
      "safety-dump": safetyDump,
    }[command](config);
    if (["database", "objects"].includes(command))
      await atomicJson(path.join(config.root, `${command}-last-success.json`), result);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    if (["database", "objects"].includes(command))
      await atomicJson(path.join(config.root, `${command}-last-failure.json`), {
        failedAt: new Date().toISOString(),
        code: error.code ?? "BACKUP_FAILED",
      });
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`Local backup failed: ${error.message}`);
    process.exitCode = error.code === 75 ? 75 : 1;
  });
}

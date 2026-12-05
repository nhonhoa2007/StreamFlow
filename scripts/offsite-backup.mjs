import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseEnv, promisify } from "node:util";
import { runWithLocks, waitForReadiness } from "./backup-runtime.mjs";
import { validateR2Config } from "./offsite-backup-core.mjs";

const exec = promisify(execFile);
const repoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const snapshotPattern = /^[a-f0-9]{64}$/;

export async function readSecretFile(filename) {
  const stat = await lstat(filename);
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.uid !== process.getuid() ||
    stat.mode & 0o077
  ) {
    throw new Error("Credential file must be private, regular and owned by the current user");
  }
  return readFile(filename, "utf8");
}

async function privateDir(directory) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid()) {
    throw new Error("Private state must be a real directory owned by the current user");
  }
  await chmod(directory, 0o700);
}

async function rejectSymlinkPath(filename) {
  const absolute = path.resolve(filename);
  let current = path.parse(absolute).root;
  for (const part of absolute.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try {
      if ((await lstat(current)).isSymbolicLink())
        throw new Error("Restore path cannot contain symlinks");
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
  }
}

async function canonicalPath(filename) {
  let current = path.resolve(filename);
  const missing = [];
  while (true) {
    try {
      return path.join(await realpath(current), ...missing.reverse());
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

export async function assertRestoreTarget(target, stateDir) {
  if (!target || target.includes(","))
    throw new Error("Restore target must be separate from staging state");
  await rejectSymlinkPath(stateDir);
  await rejectSymlinkPath(target);
  const [canonicalState, canonicalTarget] = await Promise.all([
    canonicalPath(stateDir),
    canonicalPath(target),
  ]);
  if (
    canonicalTarget === canonicalState ||
    canonicalTarget.startsWith(`${canonicalState}${path.sep}`)
  )
    throw new Error("Restore target must be separate from staging state");
  return canonicalTarget;
}

export function takeInternalLockMarker(args, env = process.env) {
  const flag = "--internal-lock-marker";
  const index = args.indexOf(flag);
  if (index < 0) {
    if (args.includes("--locks-held")) throw new Error("Unknown off-site option");
    return false;
  }
  const marker = args[index + 1];
  if (
    args.lastIndexOf(flag) !== index ||
    !/^[a-f0-9]{64}$/.test(marker ?? "") ||
    marker !== env.STREAMFLOW_OFFSITE_LOCK_MARKER
  )
    throw new Error("Invalid internal off-site execution marker");
  args.splice(index, 2);
  return true;
}

async function atomicJson(filename, value) {
  const temporary = `${filename}.${process.pid}.partial`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  await rename(temporary, filename);
}

export async function withOffsiteFailure(command, runtime, operation) {
  try {
    return await operation();
  } catch (error) {
    const code =
      error.code === "BACKUP_NOT_READY"
        ? "OFFSITE_NOT_READY"
        : error.code === 75
          ? "OFFSITE_LOCK_TIMEOUT"
          : "OFFSITE_JOB_FAILED";
    await atomicJson(path.join(runtime, `${command}-last-failure.json`), {
      failedAt: new Date().toISOString(),
      code,
    });
    throw Object.assign(
      new Error(`Off-site ${command} failed (${code}); last successful backup was preserved`),
      { code: error.code === 75 ? 75 : 1 },
    );
  }
}

export async function offsitePrerequisites(command, { root, runtime }, now = Date.now()) {
  const markers =
    command === "backup"
      ? [
          [path.join(root, "database-last-success.json"), 26 * 3600_000, false],
          [path.join(root, "objects-last-success.json"), 65 * 60_000, false],
        ]
      : command === "maintain"
        ? [[path.join(runtime, "backup-last-success.json"), 3600_000, true]]
        : [];
  for (const [filename, maximumAge, requireSnapshot] of markers) {
    try {
      const marker = JSON.parse(await readSecretFile(filename));
      const age = now - Date.parse(marker.completedAt);
      if (
        marker.complete !== true ||
        !Number.isFinite(age) ||
        age < 0 ||
        age >= maximumAge ||
        (requireSnapshot && !snapshotPattern.test(marker.snapshotId))
      )
        return false;
    } catch {
      return false;
    }
  }
  return true;
}

function quote(value) {
  if (/[\n\r\0]/.test(value)) throw new Error("Invalid unit path");
  return `"${value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/%/g, "%%")
    .replace(/\$/g, () => "$$")}"`;
}

export function offsiteUnits({ repoDir, stateDir, nodePath }) {
  const units = {};
  for (const [name, command, calendar] of [
    ["streamflow-offsite-backup", "backup", "*-*-* *:05,20,35,50:00 UTC"],
    ["streamflow-offsite-maintenance", "maintain", "*-*-* 03:10:00 UTC"],
  ]) {
    units[`${name}.service`] = `[Unit]
Description=StreamFlow encrypted R2 ${command}
After=streamflow-local-database-backup.service streamflow-local-object-backup.service${command === "maintain" ? " streamflow-offsite-backup.service" : ""}
StartLimitIntervalSec=0

[Service]
Type=oneshot
UMask=0077
Environment="PATH=/usr/local/bin:/usr/bin:/bin"
WorkingDirectory=${repoDir.replace(/%/g, "%%")}
ExecStart=${quote(nodePath)} ${quote(path.join(repoDir, "scripts/offsite-backup.mjs"))} ${command} --state-dir ${quote(stateDir)}
Restart=on-failure
RestartSec=300
TimeoutStartSec=5400
`;
    units[`${name}.timer`] = `[Unit]
Description=Schedule StreamFlow encrypted R2 ${command}

[Timer]
OnCalendar=${calendar}
${command === "maintain" ? "OnStartupSec=10min\n" : ""}Persistent=true
AccuracySec=1s
Unit=${name}.service

[Install]
WantedBy=timers.target
`;
  }
  return units;
}

async function prepare(stateDir, envFile) {
  const destination = path.join(stateDir, "offsite");
  await privateDir(destination);
  try {
    await lstat(path.join(destination, "repository.json"));
    throw new Error(
      "Off-site repository is already configured; credentials and key were preserved",
    );
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const settings = validateR2Config(parseEnv(await readSecretFile(envFile)));
  await privateDir(path.join(destination, "runtime"));
  await exec(
    "docker",
    [
      "--context",
      "default",
      "build",
      "-f",
      "infra/docker/offsite-backup.Dockerfile",
      "-t",
      "streamflow-offsite-backup:local",
      ".",
    ],
    { cwd: repoDir, maxBuffer: 8 * 1024 * 1024 },
  );
  const { stdout } = await exec("docker", [
    "--context",
    "default",
    "image",
    "inspect",
    "streamflow-offsite-backup:local",
    "--format",
    "{{.Id}}",
  ]);
  const imageId = stdout.trim();
  if (!/^sha256:[a-f0-9]{64}$/.test(imageId))
    throw new Error("Backup image identity was not resolved");
  const password = randomBytes(48).toString("base64url");
  await writeFile(path.join(destination, "restic-password"), `${password}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  const values = {
    AWS_ACCESS_KEY_ID: settings.accessKeyId,
    AWS_SECRET_ACCESS_KEY: settings.secretAccessKey,
    AWS_DEFAULT_REGION: "auto",
    RESTIC_REPOSITORY: settings.repository,
    RESTIC_PASSWORD_FILE: "/secrets/password",
    RESTIC_CACHE_DIR: "/tmp/restic-cache",
    OFFSITE_INCLUDE_CONFIG: "1",
  };
  await writeFile(
    path.join(destination, "r2.env"),
    `${Object.entries(values)
      .map(([key, value]) => `${key}=${value}`)
      .join("\n")}\n`,
    { flag: "wx", mode: 0o600 },
  );
  await atomicJson(path.join(destination, "repository.json"), {
    version: 1,
    provider: "cloudflare-r2",
    repository: settings.repository,
    bucket: settings.bucket,
    prefix: settings.prefix,
    imageId,
    configuredAt: new Date().toISOString(),
  });
  await writeFile(
    path.join(destination, "RECOVERY.md"),
    "# Encrypted backup recovery material\n\nCopy repository.json, r2.env, and restic-password to a separate secure location. The r2.env file contains the active R2 API credential; retain it securely or keep the ability to issue a replacement token. The restic password is never uploaded in the encrypted backup. Losing every copy of that password makes the repository unrecoverable. Do not publish these files or commit them to Git.\n\nFor recovery on a new host, clone this repository and install the three files with mode 0600 under ~/.local/share/streamflow-staging/offsite. Create the runtime subdirectory with mode 0700. Build the pinned image with docker --context default build --pull -f infra/docker/offsite-backup.Dockerfile -t streamflow-offsite-backup:local . and update repository.json imageId to the ID from docker --context default image inspect streamflow-offsite-backup:local --format '{{.Id}}'. Then restore an explicit full snapshot ID into a new empty directory outside the staging state directory: node scripts/offsite-backup.mjs restore --snapshot <full-ID> --target /new/empty/path\n",
    { flag: "wx", mode: 0o600 },
  );
  return {
    prepared: true,
    encrypted: true,
    prefix: settings.prefix,
    recoveryMaterialDirectory: destination,
  };
}

async function load(stateDir) {
  const offsite = path.join(stateDir, "offsite");
  const config = JSON.parse(await readSecretFile(path.join(offsite, "repository.json")));
  if (
    config.version !== 1 ||
    config.provider !== "cloudflare-r2" ||
    !/^sha256:[a-f0-9]{64}$/.test(config.imageId)
  )
    throw new Error("Invalid off-site configuration");
  const credentials = parseEnv(await readSecretFile(path.join(offsite, "r2.env")));
  await readSecretFile(path.join(offsite, "restic-password"));
  if (
    credentials.RESTIC_REPOSITORY !== config.repository ||
    credentials.RESTIC_PASSWORD_FILE !== "/secrets/password"
  )
    throw new Error("Repository configuration drift detected");
  return {
    offsite,
    config,
    credentials,
    root: path.join(stateDir, "backups/automated"),
    runtime: path.join(offsite, "runtime"),
  };
}

export function offsiteDockerArgs(command, { stateDir, offsite, root, runtime, target, snapshot }) {
  const args = [
    "--context",
    "default",
    "run",
    "--rm",
    "--pull=never",
    "--user",
    "0",
    "--cap-drop=ALL",
    "--cap-add=DAC_OVERRIDE",
    "--cap-add=CHOWN",
    "--cap-add=FOWNER",
    "--security-opt=no-new-privileges",
    "--pids-limit=128",
    "--memory=768m",
    "--cpus=1",
    "--read-only",
    "--tmpfs",
    "/tmp:rw,nosuid,nodev,size=256m",
    "--mount",
    `type=bind,source=${runtime},target=/state,readonly`,
    "--mount",
    `type=bind,source=${path.join(offsite, "restic-password")},target=/secrets/password,readonly`,
    "--env-file",
    path.join(offsite, "r2.env"),
  ];
  if (command === "backup") {
    args.push(
      "--mount",
      `type=bind,source=${root},target=/source,readonly`,
      "--mount",
      `type=bind,source=${path.join(stateDir, "staging.env")},target=/config/staging.env,readonly`,
      "--mount",
      `type=bind,source=${path.join(stateDir, "tls")},target=/config/tls,readonly`,
    );
  }
  if (command === "restore") {
    if (!snapshotPattern.test(snapshot))
      throw new Error("Restore requires a full explicit snapshot ID");
    if (!target || target.includes(",")) throw new Error("Invalid restore target");
    args.push(
      "--mount",
      `type=bind,source=${target},target=/restore`,
      "-e",
      `OFFSITE_RESTORE_SNAPSHOT=${snapshot}`,
    );
  }
  return args;
}

async function execute(command, stateDir, options) {
  const { offsite, config, root, runtime } = await load(stateDir);
  let target;
  if (command === "restore") {
    if (!options.target) throw new Error("Restore target must be separate from staging state");
    target = path.resolve(options.target ?? "");
    await assertRestoreTarget(target, stateDir);
    await privateDir(target);
    await assertRestoreTarget(target, stateDir);
    if ((await readdir(target)).length) throw new Error("Restore target must be empty");
  }
  const args = offsiteDockerArgs(command, {
    stateDir,
    offsite,
    root,
    runtime,
    target,
    snapshot: options.snapshot,
  });
  args.push(config.imageId, command);
  try {
    const { stdout } = await exec("docker", args, {
      cwd: repoDir,
      maxBuffer: 8 * 1024 * 1024,
      timeout: 40 * 60_000,
    });
    const result = JSON.parse(stdout.trim());
    if (command === "backup" && (!result.complete || !snapshotPattern.test(result.snapshotId)))
      throw new Error("Incomplete upload");
    await atomicJson(path.join(runtime, `${command}-last-success.json`), {
      ...result,
      completedAt: new Date().toISOString(),
    });
    return result;
  } catch {
    await atomicJson(path.join(runtime, `${command}-last-failure.json`), {
      failedAt: new Date().toISOString(),
      code: "OFFSITE_JOB_FAILED",
    });
    throw new Error(`Off-site ${command} failed; last successful backup was preserved`);
  }
}

async function main() {
  process.umask(0o077);
  const args = process.argv.slice(2);
  const command = args.shift() ?? "status";
  const lockHeld = takeInternalLockMarker(args);
  const option = (name) => {
    const i = args.indexOf(name);
    return i < 0 ? undefined : args[i + 1];
  };
  const stateDir = path.resolve(
    option("--state-dir") ??
      process.env.STREAMFLOW_STAGING_STATE_DIR ??
      path.join(homedir(), ".local/share/streamflow-staging"),
  );
  if (stateDir.includes(",")) throw new Error("Unsupported state path");
  if (command === "prepare") {
    console.log(
      JSON.stringify(
        await prepare(stateDir, path.resolve(option("--env-file") ?? path.join(repoDir, ".env"))),
        null,
        2,
      ),
    );
    return;
  }
  const settings = await load(stateDir);
  if (command === "status") {
    const outcomes = {};
    for (const name of await readdir(settings.runtime))
      if (/^(backup|maintain|restore|check|init)-last-(success|failure)\.json$/.test(name))
        outcomes[name] = JSON.parse(await readFile(path.join(settings.runtime, name), "utf8"));
    console.log(
      JSON.stringify(
        {
          configured: true,
          provider: "cloudflare-r2",
          encrypted: true,
          prefix: settings.config.prefix,
          outcomes,
        },
        null,
        2,
      ),
    );
    return;
  }
  if (command === "install-timers") {
    const backup = JSON.parse(
      await readFile(path.join(settings.runtime, "backup-last-success.json"), "utf8"),
    );
    const checked = JSON.parse(
      await readFile(path.join(settings.runtime, "check-last-success.json"), "utf8"),
    );
    if (!backup.complete || !snapshotPattern.test(backup.snapshotId) || !checked.complete)
      throw new Error("A complete upload and full read-data check are required before scheduling");
    const directory = path.join(homedir(), ".config/systemd/user");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    for (const [name, text] of Object.entries(
      offsiteUnits({ repoDir, stateDir, nodePath: process.execPath }),
    ))
      await writeFile(path.join(directory, name), text, { mode: 0o600 });
    await exec("systemctl", ["--user", "daemon-reload"]);
    await exec("systemctl", [
      "--user",
      "enable",
      "--now",
      "streamflow-offsite-backup.timer",
      "streamflow-offsite-maintenance.timer",
    ]);
    console.log("Enabled encrypted R2 backup and maintenance timers");
    return;
  }
  if (!["init", "backup", "check", "maintain", "snapshots", "restore"].includes(command))
    throw new Error("Unknown off-site command");
  if (!lockHeld) {
    await withOffsiteFailure(command, settings.runtime, async () => {
      // Wait without locks so source producers and uploads can catch up.
      await waitForReadiness(
        async (signal) => {
          await exec("docker", ["--context", "default", "info", "--format", "{{.ServerVersion}}"], {
            timeout: 10_000,
            signal,
          });
          // Bound OS DNS resolution in a cancellable child as well as the overall preflight.
          await exec(
            process.execPath,
            [
              "--input-type=module",
              "-e",
              "import { lookup } from 'node:dns/promises'; await lookup(process.argv[1]);",
              new URL(settings.config.repository.slice(3)).hostname,
            ],
            { timeout: 10_000, signal },
          );
          return offsitePrerequisites(command, settings);
        },
        { description: `Off-site ${command} prerequisites` },
      );
      const locks = [path.join(settings.runtime, "operation.lock")];
      if (command === "backup") locks.unshift(path.join(settings.root, "operation.lock"));
      const marker = randomBytes(32).toString("hex");
      const { stdout, stderr } = await runWithLocks(
        locks,
        process.execPath,
        [fileURLToPath(import.meta.url), command, ...args, "--internal-lock-marker", marker],
        {
          cwd: repoDir,
          maxBuffer: 8 * 1024 * 1024,
          env: { ...process.env, STREAMFLOW_OFFSITE_LOCK_MARKER: marker },
        },
      );
      process.stdout.write(stdout);
      process.stderr.write(stderr);
    });
    return;
  }
  console.log(
    JSON.stringify(
      await execute(command, stateDir, {
        snapshot: option("--snapshot"),
        target: option("--target"),
      }),
      null,
      2,
    ),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(
      error.code === 75
        ? "Timed out waiting for another backup operation"
        : `Off-site backup: ${error.message}`,
    );
    process.exitCode = error.code === 75 ? 75 : 1;
  });
}

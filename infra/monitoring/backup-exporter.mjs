import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

async function readOptional(directory, filename) {
  try {
    return await readFile(join(directory, filename), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function samples(directory, scope, jobs) {
  const report = await readOptional(directory, `${scope}.prom`);
  const labels = `scope="${scope}",backup_job="(${jobs.join("|")})"`;
  const allowed = [
    new RegExp(`^streamflow_backup_status_healthy\\{${labels}\\} [01]$`),
    new RegExp(`^streamflow_backup_last_success_age_seconds\\{${labels}\\} [0-9]+$`),
    new RegExp(`^streamflow_backup_status_generated_at_seconds\\{scope="${scope}"\\} [0-9]+$`),
  ];
  return (report ?? "").split("\n").filter((line) => allowed.some((pattern) => pattern.test(line)));
}

export function createBackupMetricsServer(directory) {
  return createServer(async (request, response) => {
    if (request.method !== "GET" || request.url !== "/metrics") {
      response.writeHead(404).end();
      return;
    }

    try {
      const metrics = [
        "# TYPE streamflow_backup_status_healthy gauge",
        "# TYPE streamflow_backup_last_success_age_seconds gauge",
        "# TYPE streamflow_backup_status_generated_at_seconds gauge",
        "# TYPE streamflow_backup_offsite_expected gauge",
        ...(await samples(directory, "local", ["database", "objects", "wal"])),
      ];
      if (existsSync(join(directory, "offsite.enabled"))) {
        metrics.push("streamflow_backup_offsite_expected 1");
        metrics.push(...(await samples(directory, "offsite", ["backup", "maintain"])));
      }
      response.writeHead(200, { "content-type": "text/plain; version=0.0.4; charset=utf-8" });
      response.end(`${metrics.join("\n")}\n`);
    } catch {
      response.writeHead(503).end();
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createBackupMetricsServer("/metrics").listen(9100, "0.0.0.0");
}

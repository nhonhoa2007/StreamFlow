import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import test from "node:test";

// Rendering needs only the Compose CLI, not a Docker daemon or real credentials.
function render(project = "streamflow-staging", overrides = {}, backup = false) {
  return JSON.parse(
    execFileSync(
      "docker",
      [
        "--context",
        "default",
        "compose",
        "--env-file",
        "/dev/null",
        "-p",
        project,
        "-f",
        "infra/compose/compose.staging.yaml",
        ...(backup ? ["-f", "infra/compose/compose.staging.backup.yaml"] : []),
        "config",
        "--format",
        "json",
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          STREAMFLOW_APP_IMAGE: "streamflow-staging-app:validation",
          STREAMFLOW_WEB_IMAGE: "streamflow-staging-web:validation",
          STREAMFLOW_TLS_DIR: "/tmp/streamflow-staging-validation",
          POSTGRES_PASSWORD: "validation-postgres",
          REDIS_PASSWORD: "validation-redis",
          JWT_SECRET: "validation-only-secret-at-least-32-characters",
          MINIO_ROOT_USER: "validation-minio",
          MINIO_ROOT_PASSWORD: "validation-minio-secret",
          RECOMMENDATIONS_ENABLED: "false",
          STREAMFLOW_STAGING_HTTPS_PORT: "",
          STREAMFLOW_STAGING_MEDIA_PORT: "",
          STREAMFLOW_STAGING_METRICS_PORT: "",
          STREAMFLOW_STAGING_ALERTS_PORT: "",
          STREAMFLOW_STAGING_ORIGIN: "",
          STREAMFLOW_STAGING_MEDIA_ORIGIN: "",
          ...overrides,
        },
      },
    ),
  );
}

const config = render();

test("staging publishes only the loopback TLS gateway, media origin and monitoring", () => {
  const published = Object.entries(config.services).flatMap(([service, value]) =>
    (value.ports ?? []).map((port) => ({ service, ...port })),
  );
  assert.deepEqual(
    published.map(({ service, host_ip, published, target }) => [
      service,
      host_ip,
      published,
      target,
    ]),
    [
      ["alertmanager", "127.0.0.1", "19093", 9093],
      ["nginx", "127.0.0.1", "18443", 443],
      ["nginx", "127.0.0.1", "19443", 9443],
      ["prometheus", "127.0.0.1", "19091", 9090],
    ],
  );
  for (const service of Object.values(config.services)) {
    assert.equal(service.container_name, undefined);
  }
  for (const volume of Object.values(config.volumes)) {
    assert.ok(volume.name.startsWith("streamflow-staging_"));
    assert.equal(volume.external, undefined);
  }
});

test("an isolated restore project can override loopback TLS ports and matching origins", () => {
  const restored = render("streamflow-staging-restore", {
    STREAMFLOW_STAGING_HTTPS_PORT: "18444",
    STREAMFLOW_STAGING_MEDIA_PORT: "19444",
    STREAMFLOW_STAGING_METRICS_PORT: "19092",
    STREAMFLOW_STAGING_ALERTS_PORT: "19094",
    STREAMFLOW_STAGING_ORIGIN: "https://127.0.0.1:18444",
    STREAMFLOW_STAGING_MEDIA_ORIGIN: "https://127.0.0.1:19444",
  });
  assert.deepEqual(
    Object.values(restored.services).flatMap((service) =>
      (service.ports ?? []).map(({ host_ip, published }) => [host_ip, published]),
    ),
    [
      ["127.0.0.1", "19094"],
      ["127.0.0.1", "18444"],
      ["127.0.0.1", "19444"],
      ["127.0.0.1", "19092"],
    ],
  );
  assert.ok(
    restored.services.alertmanager.command.includes("--web.external-url=http://127.0.0.1:19094"),
  );
  for (const name of ["api-1", "api-2"]) {
    const env = restored.services[name].environment;
    assert.equal(env.API_PUBLIC_ORIGIN, "https://127.0.0.1:18444");
    assert.equal(env.CORS_ORIGINS, "https://127.0.0.1:18444");
    assert.equal(env.STORAGE_PUBLIC_ENDPOINT, "https://127.0.0.1:19444");
    assert.equal(env.STORAGE_PUBLIC_URL, "https://127.0.0.1:19444/streamflow-staging");
  }
  assert.equal(
    restored.services.minio.environment.MINIO_API_CORS_ALLOW_ORIGIN,
    "https://127.0.0.1:18444",
  );
  assert.equal(
    restored.services.web.build.args.NEXT_PUBLIC_API_BASE_URL,
    "https://127.0.0.1:18444",
  );
  for (const volume of Object.values(restored.volumes)) {
    assert.ok(volume.name.startsWith("streamflow-staging-restore_"));
  }
});

test("staging gates matching production workloads on migration, private buckets and Kafka", () => {
  for (const name of ["api-1", "api-2", "media-worker", "event-relay", "analytics-consumer"]) {
    const service = config.services[name];
    assert.equal(service.image, config.services.migrate.image, name);
    assert.equal(service.environment.NODE_ENV, "production", name);
    assert.equal(service.depends_on.migrate.condition, "service_completed_successfully", name);
    assert.equal(
      service.depends_on.createbuckets.condition,
      "service_completed_successfully",
      name,
    );
    assert.equal(service.depends_on.kafka.condition, "service_healthy", name);
  }
  for (const name of ["api-1", "api-2"]) {
    assert.equal(config.services[name].environment.RECOMMENDATIONS_ENABLED, "false");
    assert.equal(config.services[name].environment.API_PUBLIC_ORIGIN, "https://127.0.0.1:18443");
    assert.equal(
      config.services[name].environment.STORAGE_PUBLIC_ENDPOINT,
      "https://127.0.0.1:19443",
    );
    assert.equal(
      config.services[name].environment.STORAGE_PRIVATE_BUCKET_NAME,
      "streamflow-staging-private",
    );
    assert.ok(
      config.services[name].healthcheck.test.some((value) => value.endsWith("/health/ready")),
    );
  }
  assert.equal(config.services.web.environment.SERVER_API_BASE_URL, "http://api-1:3000");
  assert.equal(config.services.web.build.args.NEXT_PUBLIC_API_BASE_URL, "https://127.0.0.1:18443");
});

test("staging uses real edge admission and suppresses signed private request logs", () => {
  const gateway = config.services.nginx;
  const policy = gateway.volumes.find(
    (volume) => volume.target === "/etc/nginx/streamflow-client-rate.conf",
  );
  assert.ok(policy.source.endsWith("/infra/nginx/client-rate-limit.conf"));
  assert.equal(policy.read_only, true);
  const tls = gateway.volumes.find((volume) => volume.target === "/etc/nginx/tls");
  assert.equal(tls.read_only, true);

  const nginx = fs.readFileSync("infra/nginx/staging.conf", "utf8");
  assert.match(
    nginx,
    /location \^~ \/v1\/preview\/\s*\{\s*access_log off;\s*error_log \/dev\/null;/,
  );
  assert.match(nginx, /proxy_set_header Host \$http_host;/);
  assert.match(nginx, /add_header X-Streamflow-Upstream \$upstream_addr always;/);
  assert.doesNotMatch(nginx, /\$request[\s;'"]|\$request_uri|\$args|\$http_referer/);
});

test("the production web image builds workspace packages before Next validates their types", () => {
  const manifest = JSON.parse(fs.readFileSync("frontend/apps/web/package.json", "utf8"));
  const dockerfile = fs.readFileSync("infra/docker/web.Dockerfile", "utf8");
  const webBuild = dockerfile.indexOf("pnpm --filter @streamflow/web build");
  assert.ok(webBuild >= 0);
  for (const [name, version] of Object.entries({
    ...manifest.dependencies,
    ...manifest.devDependencies,
  })) {
    if (!version.startsWith("workspace:")) continue;
    const dependencyBuild = dockerfile.indexOf(`pnpm --filter ${name} build`);
    assert.ok(dependencyBuild >= 0 && dependencyBuild < webBuild, name);
  }
  assert.match(dockerfile, /ENV NODE_ENV=production/);
  assert.match(dockerfile, /USER nextjs/);
});

test("local backup overlay preserves database volume and isolates the archive destination", () => {
  const protectedRoot = "/tmp/streamflow-local-backup-test";
  const backup = render("streamflow-staging", { STREAMFLOW_LOCAL_BACKUP_DIR: protectedRoot }, true);
  const database = backup.services.postgres;
  const originalData = config.services.postgres.volumes.find(
    (v) => v.target === "/var/lib/postgresql/data",
  );
  assert.deepEqual(
    database.volumes.find((v) => v.target === "/var/lib/postgresql/data"),
    originalData,
  );
  const archive = database.volumes.find((v) => v.target === "/backups");
  assert.equal(archive.type, "bind");
  assert.equal(archive.source, `${protectedRoot}/postgres`);
  assert.equal(archive.bind.create_host_path, false);
  const scripts = database.volumes.find((v) => v.target === "/opt/streamflow-backup");
  assert.equal(scripts.read_only, true);
  assert.ok(database.command.includes("archive_mode=on"));
  assert.ok(database.command.includes("archive_timeout=300s"));
  assert.deepEqual(database.ports, undefined);
  for (const name of Object.keys(config.services).filter(
    (n) => n !== "postgres" && n !== "prometheus",
  )) {
    assert.deepEqual(backup.services[name], config.services[name], name);
  }
});

test("backup overlay adds a private sanitized scrape path to staging Prometheus", () => {
  const protectedRoot = "/tmp/streamflow-local-backup-test";
  const backup = render("streamflow-staging", { STREAMFLOW_LOCAL_BACKUP_DIR: protectedRoot }, true);
  const exporter = backup.services["backup-exporter"];
  const prometheus = backup.services.prometheus;
  assert.equal(config.services["backup-exporter"], undefined);
  assert.equal(config.services.prometheus.configs, undefined);
  assert.deepEqual(Object.keys(exporter.networks), ["backup-monitoring"]);
  assert.equal(backup.networks["backup-monitoring"].internal, true);
  assert.deepEqual(Object.keys(prometheus.networks).sort(), ["backup-monitoring", "default"]);
  assert.equal(prometheus.depends_on["backup-exporter"].condition, "service_started");
  assert.equal(exporter.ports, undefined);
  assert.equal(exporter.environment, undefined);
  assert.equal(exporter.read_only, true);
  assert.equal(exporter.volumes.length, 2);
  const metrics = exporter.volumes.find(({ target }) => target === "/metrics");
  assert.equal(metrics.source, `${protectedRoot}/metrics`);
  assert.equal(metrics.read_only, true);
  assert.equal(metrics.bind.create_host_path, false);
  const script = exporter.volumes.find(({ target }) => target === "/backup-exporter.mjs");
  assert.ok(script.source.endsWith("/infra/monitoring/backup-exporter.mjs"));
  assert.equal(script.read_only, true);
  assert.equal(prometheus.configs[0].target, "/etc/prometheus/backup/exporter.scrape.yml");
  assert.match(backup.configs["backup-scrape"].content, /targets:\s*\["backup-exporter:9100"\]/);
  assert.ok(
    prometheus.volumes.some(
      ({ target, read_only }) => target === "/etc/prometheus/backup/backup.rules.yml" && read_only,
    ),
  );
});

test("standalone staging routes Prometheus alerts to a persistent local inbox", () => {
  const prometheus = config.services.prometheus;
  const inbox = config.services.alertmanager;
  assert.equal(prometheus.depends_on.alertmanager.condition, "service_healthy");
  const discovery = prometheus.volumes.find(
    ({ target }) => target === "/etc/prometheus/alertmanagers/staging.yml",
  );
  assert.ok(discovery.source.endsWith("/infra/monitoring/alertmanager.staging.yml"));
  assert.equal(discovery.read_only, true);
  const receiver = inbox.volumes.find(
    ({ target }) => target === "/etc/alertmanager/alertmanager.yml",
  );
  assert.ok(receiver.source.endsWith("/infra/monitoring/alertmanager.yml"));
  assert.equal(receiver.read_only, true);
  assert.equal(
    inbox.volumes.find(({ target }) => target === "/alertmanager").source,
    "alertmanager",
  );
  assert.ok(inbox.command.includes("--cluster.listen-address="));
  assert.ok(inbox.healthcheck.test.includes("http://127.0.0.1:9093/-/ready"));
  assert.equal(inbox.restart, "unless-stopped");
  assert.equal(inbox.depends_on, undefined);
  for (const filename of ["compose.stage-b.yaml", "compose.stage-b.load.yaml"]) {
    assert.doesNotMatch(fs.readFileSync(`infra/compose/${filename}`, "utf8"), /alertmanager/i);
  }
});

test("backup overlay preserves staging alert delivery alongside its optional rules", () => {
  const backup = render(
    "streamflow-staging",
    {
      STREAMFLOW_LOCAL_BACKUP_DIR: "/tmp/streamflow-local-backup-test",
    },
    true,
  );
  assert.deepEqual(backup.services.alertmanager, config.services.alertmanager);
  assert.equal(backup.services.prometheus.depends_on.alertmanager.condition, "service_healthy");
  assert.deepEqual(
    backup.services.prometheus.volumes.find(
      ({ target }) => target === "/etc/prometheus/alertmanagers/staging.yml",
    ),
    config.services.prometheus.volumes.find(
      ({ target }) => target === "/etc/prometheus/alertmanagers/staging.yml",
    ),
  );
});

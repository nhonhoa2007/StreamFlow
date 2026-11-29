import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return server.address().port;
}

function request(port, source, url = "/v1/media", forwarded = "203.0.113.99") {
  return new Promise((resolve, reject) => {
    const req = http.get(
      {
        host: "127.0.0.1",
        port,
        path: url,
        localAddress: source,
        agent: false,
        headers: { "x-forwarded-for": forwarded, "x-real-ip": forwarded },
      },
      (response) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => {
          body += chunk;
        });
        response.on("end", () => resolve({ status: response.statusCode, body }));
      },
    );
    req.setTimeout(2000, () => req.destroy(new Error("HTTP request timed out")));
    req.on("error", reject);
  });
}

test(
  "real NGINX enforces one client budget across replicas and resists header spoofing",
  {
    skip: process.env.RUN_NGINX_RATE_LIMIT_TESTS !== "1",
    timeout: 120000,
  },
  async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "streamflow-p0-edge-"));
    const upstreams = [];
    let container;
    try {
      const upstreamPorts = [];
      for (const replica of ["api-1", "api-2"]) {
        const server = http.createServer((req, res) => {
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ replica, forwarded: req.headers["x-forwarded-for"] }));
        });
        upstreams.push(server);
        upstreamPorts.push(await listen(server));
      }
      const reservation = net.createServer();
      const port = await listen(reservation);
      await new Promise((resolve) => reservation.close(resolve));
      const original = await readFile("infra/nginx/nginx.conf", "utf8");
      const config = original
        .replace("worker_processes auto;", "worker_processes 2;")
        .replace("listen 80;", `listen 127.0.0.1:${port};`)
        .replace("api-1:3000", `127.0.0.1:${upstreamPorts[0]}`)
        .replace("api-2:3000", `127.0.0.1:${upstreamPorts[1]}`);
      await writeFile(path.join(directory, "nginx.conf"), config);
      const evidence = {};
      for (const [policy, bypass] of [
        ["client-rate-limit.conf", false],
        ["client-rate-limit.load.conf", true],
      ]) {
        container = `streamflow-p0-edge-${process.pid}-${bypass ? "load" : "production"}`;
        const child = spawn(
          "docker",
          [
            "run",
            "--rm",
            "--network",
            "host",
            "--name",
            container,
            "--mount",
            `type=bind,src=${directory}/nginx.conf,dst=/etc/nginx/nginx.conf,readonly`,
            "--mount",
            `type=bind,src=${path.resolve("infra/nginx", policy)},dst=/etc/nginx/streamflow-client-rate.conf,readonly`,
            "nginx:1.25-alpine",
            "nginx",
            "-g",
            "daemon off;",
          ],
          { stdio: ["ignore", "pipe", "pipe"] },
        );
        let logs = "";
        child.stdout.on("data", (chunk) => {
          logs += chunk;
        });
        child.stderr.on("data", (chunk) => {
          logs += chunk;
        });
        const deadline = Date.now() + 60000;
        while (true) {
          if (child.exitCode !== null) throw new Error(`NGINX exited: ${logs.slice(-3000)}`);
          try {
            if ((await request(port, "127.0.0.2", "/nginx-health")).status === 200) break;
          } catch {}
          assert.ok(Date.now() < deadline, `NGINX readiness timed out: ${logs.slice(-3000)}`);
          await delay(100);
        }
        const results = [];
        for (let index = 0; index < 45; index += 1) {
          results.push(await request(port, "127.0.0.2", "/v1/media", `198.51.100.${index + 1}`));
        }
        const accepted = results.filter((result) => result.status === 200);
        const rejected = results.filter((result) => result.status === 429);
        assert.equal(accepted.length + rejected.length, 45);
        assert.deepEqual(
          new Set(accepted.map((result) => JSON.parse(result.body).replica)),
          new Set(["api-1", "api-2"]),
        );
        assert.ok(accepted.every((result) => JSON.parse(result.body).forwarded === "127.0.0.2"));
        if (bypass) assert.equal(accepted.length, 45);
        else {
          assert.ok(rejected.length > 0, "changing forwarded headers must not reset the budget");
          assert.ok(accepted.length < 30, "both replicas must share a single edge burst budget");
          assert.equal(
            (await request(port, "127.0.0.2", "/v1/preview/test/segment.ts")).status,
            429,
          );
        }
        assert.equal(
          (await request(port, "127.0.0.3")).status,
          200,
          "another peer retains its budget",
        );
        assert.equal((await request(port, "127.0.0.2", "/nginx-health")).status, 200);
        if (!bypass) {
          await delay(250);
          assert.equal((await request(port, "127.0.0.2")).status, 200, "the client budget refills");
        }
        evidence[policy] = {
          requests: 45,
          accepted: accepted.length,
          rejected: rejected.length,
          replicas: ["api-1", "api-2"],
        };
        execFileSync("docker", ["stop", "--time", "2", container], { stdio: "ignore" });
        container = undefined;
      }
      console.log(JSON.stringify({ edgeAdmission: evidence }));
    } finally {
      if (container) {
        try {
          execFileSync("docker", ["rm", "--force", container], { stdio: "ignore" });
        } catch {}
      }
      await Promise.all(upstreams.map((server) => new Promise((resolve) => server.close(resolve))));
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  "resolved Compose keeps production admission separate from the loopback benchmark",
  { skip: process.env.RUN_NGINX_RATE_LIMIT_TESTS !== "1" },
  () => {
    const environment = {
      ...process.env,
      POSTGRES_PASSWORD: "isolated-compose-validation",
      JWT_SECRET: "isolated-compose-validation-secret-at-least-32-characters",
      MINIO_ROOT_USER: "isolated-compose-test",
      MINIO_ROOT_PASSWORD: "isolated-compose-validation",
      STORAGE_ACCESS_KEY_ID: "isolated-compose-test",
      STORAGE_SECRET_ACCESS_KEY: "isolated-compose-validation",
    };
    for (const load of [false, true]) {
      const args = [
        "compose",
        "--env-file",
        "/dev/null",
        "-f",
        "infra/compose/compose.stage-b.yaml",
      ];
      if (load) args.push("-f", "infra/compose/compose.stage-b.load.yaml");
      args.push("config", "--format", "json");
      const config = JSON.parse(
        execFileSync("docker", args, { env: environment, encoding: "utf8" }),
      );
      for (const service of ["api-1", "api-2"]) {
        assert.equal((config.services[service].ports ?? []).length, 0);
      }
      const gateway = config.services.nginx;
      const policy = gateway.volumes.filter(
        (volume) => volume.target === "/etc/nginx/streamflow-client-rate.conf",
      );
      assert.equal(policy.length, 1);
      assert.equal(
        path.basename(policy[0].source),
        load ? "client-rate-limit.load.conf" : "client-rate-limit.conf",
      );
      assert.equal(policy[0].read_only, true);
      if (load) assert.ok(gateway.ports.every((port) => port.host_ip === "127.0.0.1"));
    }
  },
);

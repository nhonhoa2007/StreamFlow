import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

test("nginx configuration contains required upstream and proxy directives", () => {
  const configPath = path.resolve("infra/nginx/nginx.conf");
  assert.ok(fs.existsSync(configPath), "infra/nginx/nginx.conf must exist");

  const content = fs.readFileSync(configPath, "utf-8");

  // Upstream pooling & keepalive
  assert.match(content, /upstream\s+api_cluster\s+\{/i);
  assert.match(content, /keepalive\s+32;/i);

  // Proxy headers & ID preservation
  assert.match(content, /map\s+\$http_x_request_id\s+\$req_id/i);
  assert.match(content, /proxy_set_header\s+X-Request-ID\s+\$req_id;/i);
  assert.match(content, /proxy_set_header\s+Host\s+\$host;/i);
  assert.match(content, /proxy_set_header\s+X-Forwarded-For\s+\$remote_addr;/i);
  assert.match(content, /proxy_set_header\s+X-Forwarded-Proto\s+\$scheme;/i);

  // Passive failover
  assert.match(content, /proxy_next_upstream\s+error\s+timeout\s+http_502\s+http_503;/i);
  assert.match(content, /proxy_connect_timeout\s+2s;/i);
  assert.match(
    content,
    /location \^~ \/v1\/preview\/\s*\{\s*access_log off;\s*error_log \/dev\/null;\s*limit_req zone=streamflow_client burst=20 nodelay;\s*proxy_pass http:\/\/api_cluster;/,
  );
});

test("edge admission shares a real-peer limit across upstreams and isolates the load bypass", () => {
  const content = fs.readFileSync("infra/nginx/nginx.conf", "utf-8");
  const policy = fs.readFileSync("infra/nginx/client-rate-limit.conf", "utf-8");
  const compose = fs.readFileSync("infra/compose/compose.stage-b.yaml", "utf-8");
  const load = fs.readFileSync("infra/compose/compose.stage-b.load.yaml", "utf-8");
  assert.match(
    policy,
    /limit_req_zone \$binary_remote_addr zone=streamflow_client:10m rate=5r\/s;/,
  );
  assert.match(content, /include \/etc\/nginx\/streamflow-client-rate\.conf;/);
  assert.match(content, /limit_req_status 429;/);
  assert.equal((content.match(/limit_req zone=streamflow_client/g) ?? []).length, 2);
  assert.match(compose, /client-rate-limit\.conf:\/etc\/nginx\/streamflow-client-rate\.conf:ro/);
  assert.doesNotMatch(compose, /client-rate-limit\.load\.conf/);
  assert.match(load, /client-rate-limit\.load\.conf:\/etc\/nginx\/streamflow-client-rate\.conf:ro/);
  assert.match(load, /127\.0\.0\.1:18080:80/);
});

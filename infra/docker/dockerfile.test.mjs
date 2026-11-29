import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

test("api.Dockerfile contains expected multi-stage build instructions", () => {
  const dockerfilePath = path.resolve("infra/docker/api.Dockerfile");
  assert.ok(fs.existsSync(dockerfilePath), "infra/docker/api.Dockerfile must exist");

  const content = fs.readFileSync(dockerfilePath, "utf-8");

  // Stages
  assert.match(content, /FROM\s+node:22-alpine\s+AS\s+base/i);
  assert.match(content, /FROM\s+base\s+AS\s+builder/i);
  assert.match(content, /FROM\s+base\s+AS\s+runner/i);

  // Production environment & user
  assert.match(content, /ENV\s+NODE_ENV=production/i);
  assert.match(content, /EXPOSE\s+3000/i);
  assert.match(content, /CMD\s+\[/i);
});

test("API runtime commands launch the entrypoint emitted by tsconfig.build.json", () => {
  const dockerfilePath = path.resolve("infra/docker/api.Dockerfile");
  const packagePath = path.resolve("backend/apps/api/package.json");
  const dockerfile = fs.readFileSync(dockerfilePath, "utf-8");
  const packageJson = JSON.parse(fs.readFileSync(packagePath, "utf-8"));

  assert.equal(packageJson.main, "./dist/main.js");
  assert.match(packageJson.scripts.dev, /dist\/main\.js/);
  assert.match(packageJson.scripts.start, /dist\/main\.js/);
  assert.doesNotMatch(packageJson.scripts.dev, /dist\/src\/main\.js/);
  assert.doesNotMatch(packageJson.scripts.start, /dist\/src\/main\.js/);
  assert.match(dockerfile, /CMD\s+\["node",\s*"backend\/apps\/api\/dist\/main\.js"\]/i);
  assert.doesNotMatch(dockerfile, /backend\/apps\/api\/dist\/src\/main\.js/);
});

test("media worker launchers agree with the worker build entrypoint", () => {
  const read = (file) => fs.readFileSync(path.resolve(file), "utf-8");
  const worker = JSON.parse(read("backend/apps/media-worker/package.json"));
  const tsconfig = JSON.parse(read("backend/apps/media-worker/tsconfig.json"));
  const entrypoint = path.posix.join(tsconfig.compilerOptions.outDir, "index.js");

  assert.equal(path.posix.normalize(worker.main), entrypoint);
  assert.equal(worker.scripts.start, `node ${entrypoint}`);
  for (const file of [
    "infra/compose/compose.stage-b.yaml",
    "infra/kubernetes/workers-deployment.yaml",
  ]) {
    assert.ok(read(file).includes(`"backend/apps/media-worker/${entrypoint}"`), file);
  }
});

test("the Docker build includes the shared TypeScript configuration", () => {
  const dockerfile = fs.readFileSync(path.resolve("infra/docker/api.Dockerfile"), "utf-8");
  assert.match(dockerfile, /^COPY\s+.*\btsconfig\.base\.json\b.*\s\.\/\s*$/m);
});

test("clean Docker builds exclude incremental state together with emitted package files", () => {
  const ignored = fs.readFileSync(path.resolve(".dockerignore"), "utf-8");
  // tsc -b may otherwise skip emit after COPY imports host metadata without dist.
  assert.match(ignored, /^\*\*\/dist$/m);
  assert.match(ignored, /^\*\*\/\*\.tsbuildinfo$/m);
});

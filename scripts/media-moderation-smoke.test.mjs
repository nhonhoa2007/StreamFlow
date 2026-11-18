import assert from "node:assert/strict";
import test from "node:test";
import { parseSmokeArgs, validateSmokeTargets } from "./media-moderation-smoke.mjs";

test("smoke defaults target local API/web and local storage mode", () => {
  const options = parseSmokeArgs([]);
  assert.equal(options.apiBase, "http://localhost:3000");
  assert.equal(options.webBase, "http://localhost:3001");
  assert.equal(options.storageMode, "local");
  assert.doesNotThrow(() => validateSmokeTargets(options));
});

test("smoke accepts the pnpm argument separator", () => {
  const options = parseSmokeArgs(["--", "--api-base=http://127.0.0.1:3000"]);
  assert.equal(options.apiBase, "http://127.0.0.1:3000");
});

test("smoke refuses a nonlocal API target without an explicit acknowledgement", () => {
  const options = parseSmokeArgs(["--api-base=https://api.example.com"]);
  assert.throws(() => validateSmokeTargets(options), /refusing nonlocal target/);
  const acknowledged = parseSmokeArgs([
    "--api-base=https://api.example.com",
    "--allow-nonlocal-target=I_UNDERSTAND",
  ]);
  assert.doesNotThrow(() => validateSmokeTargets(acknowledged));
});

test("smoke refuses R2 mode unless the operator explicitly acknowledges it", () => {
  const options = parseSmokeArgs(["--storage-mode=r2"]);
  assert.throws(() => validateSmokeTargets(options), /storage-mode=r2/);
  const acknowledged = parseSmokeArgs([
    "--storage-mode=r2",
    "--allow-nonlocal-target=I_UNDERSTAND",
  ]);
  assert.doesNotThrow(() => validateSmokeTargets(acknowledged));
});

test("smoke requires both account variables together", () => {
  assert.throws(() => parseSmokeArgs([], { SMOKE_TEST_EMAIL: "creator@example.com" }), /both/);
});

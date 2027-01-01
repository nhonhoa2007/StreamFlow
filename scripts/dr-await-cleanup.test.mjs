import assert from "node:assert/strict";
import test from "node:test";
import { observeCleanup } from "./dr-await-cleanup.mjs";

function fixture() {
  const states = [
    { publication: "PUBLISHED", expiry: new Date(Date.now() + 1000) },
    { deletion: "PENDING", live: 1 },
    { deletion: "PENDING", live: 0, reconciled: true },
    { deletion: "DONE", invalidated: false, reconciled: true },
    {
      publication: "REMOVED",
      deletion: "DONE",
      invalidated: true,
      reconciled: true,
      live: 0,
      remaining: 0,
    },
  ];
  const reports = [];
  return {
    states,
    reports,
    options: {
      assets: [{ storage_scope: "PUBLIC" }, { storage_scope: "PRIVATE" }],
      head: async () => (states.length ? { sizeBytes: 10 } : null),
      observe: async () => states.shift(),
      report: (event) => reports.push(event),
      wait: async () => {},
    },
  };
}

test("waits through active PUT, reconciliation and follow-up invalidation", async () => {
  const { options, reports } = fixture();
  await observeCleanup(options);
  assert.deepEqual(
    reports.map((r) => r.phase),
    ["ready", "awaiting-expiry", "reconciling", "complete"],
  );
  assert.equal(reports.at(-1).missingKeys, 2);
});

test("rejects failed jobs, dangling rows and surviving private objects", async () => {
  const failed = fixture();
  failed.states[1].failed = true;
  await assert.rejects(observeCleanup(failed.options), /failed/);
  const dangling = fixture();
  dangling.states.at(-1).remaining = 1;
  await assert.rejects(observeCleanup(dangling.options), assert.AssertionError);
  const { options, states } = fixture();
  options.head = async (asset) => (states.length || asset.storage_scope === "PRIVATE" ? {} : null);
  await assert.rejects(observeCleanup(options), /still readable/);
});

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

function timestamp(value) {
  assert.equal(typeof value, "string");
  const ms = Date.parse(value);
  assert.ok(Number.isFinite(ms) && value.endsWith("Z"), "Expected a UTC timestamp");
  return ms;
}

// Each probe writes and reads back both objects before committing its digest in
// PostgreSQL. Only a contiguous prefix across all three stores is recoverable.
export function measureRecoveryPoint({
  incidentAt,
  snapshotCompletedAt,
  ledger,
  database,
  publicObjects,
  privateObjects,
}) {
  const incident = timestamp(incidentAt);
  const snapshot = timestamp(snapshotCompletedAt);
  assert.ok(snapshot < incident, "Snapshot must have completed before the incident");
  assert.ok(Array.isArray(ledger) && ledger.length >= 2, "Missing source probes");
  let previous = Number.NEGATIVE_INFINITY;
  for (const [index, entry] of ledger.entries()) {
    assert.equal(entry.seq, index + 1, "Non-contiguous source ledger");
    assert.match(entry.sha256, /^[a-f0-9]{64}$/);
    const start = timestamp(entry.started);
    const ack = timestamp(entry.ack);
    assert.ok(previous <= start && start <= ack && ack <= incident, "Invalid probe ordering");
    previous = ack;
  }
  assert.ok(timestamp(ledger.at(-1).started) > snapshot, "Missing post-snapshot control");

  function prefix(name, recovered) {
    assert.ok(Array.isArray(recovered) && recovered.length > 0, `No ${name} baseline`);
    for (const [index, record] of recovered.entries()) {
      const source = ledger[index];
      assert.equal(record.seq, index + 1, `Gap or duplicate in ${name}`);
      assert.ok(source && timestamp(source.started) <= snapshot, `Unexpected ${name} probe`);
      assert.equal(record.sha256, source.sha256, `Digest mismatch in ${name}`);
    }
    return recovered.length;
  }

  const recovered = {
    database: prefix("database", database),
    publicObjects: prefix("public bucket", publicObjects),
    privateObjects: prefix("private bucket", privateObjects),
  };
  for (const { seq, committedAt } of database) {
    const write = ledger[seq - 1];
    const commit = timestamp(committedAt);
    assert.ok(
      timestamp(write.started) <= commit && commit <= timestamp(write.ack) && commit <= snapshot,
      "WAL commit outside source request window",
    );
  }
  const common = Math.min(...Object.values(recovered));
  const last = database[common - 1];
  return {
    acknowledged: ledger.length,
    recovered,
    lastCommonSequence: common,
    lastCommonCommitUtc: last.committedAt,
    firstIncompleteSequence: common + 1,
    incompleteProbes: ledger.length - common,
    databaseRecoveryPointAgeMs: incident - timestamp(database.at(-1).committedAt),
    commonRecoveryPointAgeMs: incident - timestamp(last.committedAt),
    snapshotAgeMs: incident - snapshot,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input = JSON.parse(readFileSync(process.argv[2], "utf8"));
  console.log(JSON.stringify(measureRecoveryPoint(input), null, 2));
}

import assert from "node:assert/strict";
import test from "node:test";
import { measureRecoveryPoint } from "./dr-recovery-point.mjs";

function fixture() {
  const utc = (seconds) => new Date(seconds * 1000).toISOString();
  const ledger = [1, 2, 3, 4].map((seq) => ({
    seq,
    sha256: String(seq).repeat(64),
    started: utc(10 * seq),
    ack: utc(10 * seq + 2),
  }));
  const database = ledger.slice(0, 3).map(({ seq, sha256 }) => ({
    seq,
    sha256,
    committedAt: utc(10 * seq + 1),
  }));
  return {
    ledger,
    database,
    publicObjects: ledger.slice(0, 2),
    privateObjects: ledger.slice(0, 3),
    snapshotCompletedAt: utc(36),
    incidentAt: utc(45),
  };
}

test("uses the last commit with both objects even when WAL is newer", () => {
  const result = measureRecoveryPoint(fixture());
  assert.equal(result.commonRecoveryPointAgeMs, 24_000);
  assert.equal(result.databaseRecoveryPointAgeMs, 14_000);
  assert.equal(result.snapshotAgeMs, 9_000);
  assert.equal(result.lastCommonSequence, 2);
  assert.equal(result.incompleteProbes, 2);
});

test("a later object without its committed row cannot advance the recovery point", () => {
  const input = fixture();
  input.database.length = 1;
  assert.equal(measureRecoveryPoint(input).commonRecoveryPointAgeMs, 34_000);
});

for (const store of ["database", "publicObjects", "privateObjects"]) {
  test(`rejects missing baseline, gaps and corrupt bytes in ${store}`, () => {
    const input = fixture();
    assert.throws(() => measureRecoveryPoint({ ...input, [store]: [] }), /baseline/);
    assert.throws(() => measureRecoveryPoint({ ...input, [store]: input[store].slice(1) }), /Gap/);
    input[store] = [{ ...input[store][0], sha256: "0".repeat(64) }];
    assert.throws(() => measureRecoveryPoint(input), /Digest mismatch/);
  });
}

test("rejects invalid clocks, absent controls and recovery from a later snapshot", () => {
  const input = fixture();
  assert.throws(
    () => measureRecoveryPoint({ ...input, incidentAt: input.snapshotCompletedAt }),
    /before/,
  );
  assert.throws(
    () => measureRecoveryPoint({ ...input, ledger: input.ledger.slice(0, 3) }),
    /control/,
  );
  assert.throws(
    () => measureRecoveryPoint({ ...input, publicObjects: input.ledger }),
    /Unexpected/,
  );
  input.database[0].committedAt = input.incidentAt;
  assert.throws(() => measureRecoveryPoint(input), /WAL commit/);
});

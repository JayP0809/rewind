import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createDemoState } from "../model/fixtures.ts";
import { buildLedgerExpectations, buildLedgerFixture, EXPECTATIONS_PATH, FIXTURE_PATH, toJson } from "./ledger-contract.ts";

const state = createDemoState();

test("the committed ledger fixture matches the demo engine (regenerate with node scripts/export-ledger-contract.ts)", () => {
  assert.equal(readFileSync(FIXTURE_PATH, "utf8"), toJson(buildLedgerFixture(state)));
});

test("the committed ledger expectations match the demo engine", () => {
  assert.equal(readFileSync(EXPECTATIONS_PATH, "utf8"), toJson(buildLedgerExpectations(state)));
});

test("the fixture carries operational records only, in ledger order, with no invented SKU counts", () => {
  const fixture = buildLedgerFixture(state);
  assert.equal(fixture.transactions.length, 2035);
  assert.equal(fixture.openingBalances.length, 32);
  const ids = fixture.transactions.map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const t of fixture.transactions) assert.ok(!("rect" in t) && !("stationId" in t));
  for (const c of fixture.physicalCounts) assert.ok(!("sku" in c), "zone counts are never split by SKU");
  assert.deepEqual(fixture.incidents.find((i) => i.id === "INC-4471")?.evidenceCounts, ["CC-rtm-sto-b-30b"]);
});

test("the expectations restate the INC-4471 figures the demo shows", () => {
  const e = buildLedgerExpectations(state);
  const dup = e.aroundTransactions.find((t) => t.id === "TX-88214")!;
  assert.equal(dup.effect, -86);
  assert.deepEqual([e.recoveryPreview.before, e.recoveryPreview.after], [355, 441]);
  assert.deepEqual(e.recoveryPreview.preserved, ["TX-88219"]);
});

test("the recovery expectations describe one supported correction and leave history and counts alone", () => {
  const e = buildLedgerExpectations(state);
  assert.deepEqual(e.duplicatePairs.map((p) => [p.duplicate, p.compensated]), [["TX-61403", true], ["TX-79121", true], ["TX-88214", false]]);
  assert.deepEqual(e.recoveryAssessments.map((a) => [a.incident, a.eligibility]), [["INC-4402", "applied"], ["INC-4436", "applied"], ["INC-4471", "eligible"]]);
  const applied = e.appliedRecovery;
  assert.equal(applied.compensationId, "TX-C88214");
  assert.equal(applied.quantity, 86);
  assert.equal(applied.compensationCount, 1);
  assert.deepEqual([applied.before, applied.after], [355, 441]);
  assert.ok(applied.originalsPreserved && applied.historyPreserved && applied.countsUnchanged);
  // The recorded past is not rewritten; the corrected reading adds the later compensation.
  assert.equal(applied.atFlagged.corrected! - applied.atFlagged.recorded!, 86);
  // Building the expectations never mutates the demo state.
  assert.equal(e.recoveryAssessments.find((a) => a.incident === "INC-4471")?.compensation, null);
});

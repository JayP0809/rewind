import { test } from "node:test";
import assert from "node:assert/strict";
import { createDemoState, SCENARIO_INCIDENT_ID, DEMO_NOW } from "./fixtures.ts";
import {
  applyRecovery,
  correctedOnHand,
  detectDuplicatePostings,
  incidentStatus,
  integrityRings,
  isZoneReconciled,
  onHand,
  previewRecovery,
  stockSeries,
  transferLinks,
  zoneSummaries,
} from "./engine.ts";

const TODAY = "2026-11-30T00:00:00.000Z";

test("fixtures are deterministic for a given seed", () => {
  const a = createDemoState();
  const b = createDemoState();
  assert.deepEqual(a, b);
  assert.notDeepEqual(createDemoState(1).transactions, a.transactions);
});

test("no posting is dated after the demo clock and ids are unique", () => {
  const s = createDemoState();
  assert.ok(s.transactions.every((t) => t.at <= DEMO_NOW));
  assert.equal(new Set(s.transactions.map((t) => t.id)).size, s.transactions.length);
});

test("ledger never goes negative in any stock zone", () => {
  const s = createDemoState();
  for (const zone of s.zones.filter((z) => z.holdsStock)) {
    for (const p of stockSeries(s, { zoneId: zone.id }, s.windowStart, 60)) {
      assert.ok(p.ledger >= 0, `${zone.id} negative at ${p.at}`);
    }
  }
});

test("duplicate detector finds exactly the three seeded incidents", () => {
  const s = createDemoState();
  const found = detectDuplicatePostings(s);
  assert.deepEqual(
    found.map((d) => d.duplicate.id),
    s.incidents.map((i) => i.duplicateTxnId),
  );
  assert.deepEqual(found.map((d) => d.compensated), [true, true, false]);
});

test("recovery preview compensates the duplicate and preserves later postings", () => {
  const s = createDemoState();
  const p = previewRecovery(s, SCENARIO_INCIDENT_ID);
  assert.equal(p.compensation.qty, 86);
  assert.equal(p.compensation.compensates, "TX-88214");
  assert.equal(p.after - p.before, 86);
  assert.equal(p.valueImpact, 86 * 60);
  assert.ok(p.preserved.some((t) => t.id === "TX-88219"), "later sale preserved");
  assert.ok(p.canApply);
});

test("applying recovery appends one transaction and mutates nothing", () => {
  const s = createDemoState();
  const snapshot = JSON.stringify(s);
  const next = applyRecovery(s, SCENARIO_INCIDENT_ID);
  assert.equal(JSON.stringify(s), snapshot, "input state unchanged");
  assert.equal(next.transactions.length, s.transactions.length + 1);
  assert.deepEqual(next.transactions.slice(0, -1), s.transactions, "history is append-only");
  const inc = s.incidents.find((i) => i.id === SCENARIO_INCIDENT_ID)!;
  assert.equal(incidentStatus(s, inc), "open");
  assert.equal(incidentStatus(next, inc), "recovered");
  assert.equal(
    onHand(next, { zoneId: "rtm-sto-b" }) - onHand(s, { zoneId: "rtm-sto-b" }),
    86,
  );
});

test("recovery fails closed when applied twice", () => {
  const once = applyRecovery(createDemoState(), SCENARIO_INCIDENT_ID);
  assert.throws(() => applyRecovery(once, SCENARIO_INCIDENT_ID), /failed validation/);
});

test("reconciliation reflects the physical recount before and after recovery", () => {
  const s = createDemoState();
  assert.equal(isZoneReconciled(s, "rtm-sto-b"), false);
  const next = applyRecovery(s, SCENARIO_INCIDENT_ID);
  assert.equal(isZoneReconciled(next, "rtm-sto-b"), true);
  // Every other counted zone already matches.
  for (const z of s.zones.filter((z) => z.holdsStock && z.id !== "rtm-sto-b")) {
    assert.equal(isZoneReconciled(s, z.id), true, z.id);
  }
});

test("historical ledger is unchanged by recovery; corrected view is not", () => {
  const s = createDemoState();
  const next = applyRecovery(s, SCENARIO_INCIDENT_ID);
  const at = "2026-11-30T14:20:00.000Z";
  assert.equal(onHand(next, { zoneId: "rtm-sto-b", at }), onHand(s, { zoneId: "rtm-sto-b", at }));
  assert.equal(
    correctedOnHand(next, { zoneId: "rtm-sto-b", at }) - onHand(s, { zoneId: "rtm-sto-b", at }),
    86,
  );
});

test("integrity rings change only through recovery", () => {
  const s = createDemoState();
  const before = integrityRings(s, TODAY);
  assert.deepEqual(before.recovered, { value: 0, total: 86 });
  const after = integrityRings(applyRecovery(s, SCENARIO_INCIDENT_ID), TODAY);
  assert.deepEqual(after.recovered, { value: 86, total: 86 });
  assert.equal(after.reconciled.value, before.reconciled.value + 1);
  const month = integrityRings(s, s.windowStart);
  assert.deepEqual(month.recovered, { value: 144, total: 230 });
});

test("rings scope to one facility and transfers pair across facilities", () => {
  const s = createDemoState();
  assert.equal(integrityRings(s, s.windowStart, "rtm").counted.total, 3);
  assert.deepEqual(integrityRings(s, s.windowStart, "den").recovered, { value: 120, total: 120 });
  const links = transferLinks(s, s.windowStart);
  assert.equal(links.length, 6);
  assert.ok(links.every((l) => l.from !== l.to && l.qty > 0));
});

test("zone summaries flag only the incident zone", () => {
  const s = createDemoState();
  const flagged = zoneSummaries(s, "rtm", TODAY).filter((z) => z.openIncidentIds.length > 0);
  assert.deepEqual(flagged.map((z) => z.zone.id), ["rtm-sto-b"]);
});

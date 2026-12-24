import { test } from "node:test";
import assert from "node:assert/strict";
import { createDemoState, SCENARIO_INCIDENT_ID } from "../model/fixtures.ts";
import { applyRecovery } from "../model/engine.ts";
import { areaName, areaNameById, areaWithCode, plainIncidentTitle, productNameOf, TERMS, transactionTypeLabel, WORKSPACE_PURPOSE } from "./labels.ts";
import { incidentSummary, shelfComparison } from "./incident-summary.ts";

const EM_DASH = "\u2014";

test("area names cover every zone code and keep the code available", () => {
  const s = createDemoState();
  for (const z of s.zones) {
    assert.notEqual(areaName(z.code), z.code, `${z.code} has a plain name`);
    assert.ok(areaWithCode(z).includes(z.code));
  }
  assert.equal(areaNameById(s, "rtm-sto-b"), "Storage Area B");
  assert.equal(areaName("UNKNOWN"), "UNKNOWN");
});

test("every transaction type has a plain label", () => {
  const s = createDemoState();
  for (const t of new Set(s.transactions.map((x) => x.type))) assert.notEqual(transactionTypeLabel(t), t);
});

test("workspace purposes are one sentence and glossary text avoids em dashes", () => {
  for (const w of Object.values(WORKSPACE_PURPOSE)) {
    assert.ok(w.purpose.endsWith("."));
    assert.equal(w.purpose.split(". ").length, 1);
    assert.ok(w.start.endsWith(".") && w.start.length > 20, "each workspace names a first move");
  }
  const all = [...Object.values(WORKSPACE_PURPOSE).flatMap((w) => [w.purpose, w.start]), ...Object.values(TERMS).map((t) => t.plain)];
  assert.ok(all.every((t) => !t.includes(EM_DASH)));
});

test("INC-4471 summary is derived from the scenario records", () => {
  const s = createDemoState();
  const sum = incidentSummary(s, SCENARIO_INCIDENT_ID)!;
  assert.equal(sum.status, "open");
  assert.match(sum.what, /ADJ-8821/);
  assert.match(sum.what, /twice, 12 seconds apart/);
  assert.match(sum.where, /Dallas Hub, Storage Area B/);
  assert.match(sum.affected, /86 units/);
  assert.match(sum.affected, /\$5,160/);
  assert.match(sum.fixable, /^Yes\./);
  assert.match(sum.fixable, /one later transaction stays/);
  assert.equal(sum.ids.duplicate, "TX-88214");
  assert.ok(![sum.what, sum.where, sum.affected, sum.why, sum.fixable, sum.next].join(" ").includes(EM_DASH));
});

test("after recovery the summary names the corrective transaction", () => {
  const s = applyRecovery(createDemoState(), SCENARIO_INCIDENT_ID);
  const sum = incidentSummary(s, SCENARIO_INCIDENT_ID)!;
  assert.equal(sum.status, "recovered");
  assert.match(sum.fixable, /^Already fixed\./);
  assert.ok(sum.ids.compensation);
});

test("an unknown incident has no summary", () => {
  assert.equal(incidentSummary(createDemoState(), "INC-0"), null);
});

test("older resolved incidents still summarise without a count", () => {
  const s = createDemoState();
  const sum = incidentSummary(s, "INC-4402")!;
  assert.equal(sum.status, "recovered");
  assert.match(sum.where, /Los Angeles Distribution/);
});

import { incidentChronology, plainRelation } from "./incident-summary.ts";

test("chronology: oldest first, every event traces to a record, the fix appears only after approval", () => {
  const s = createDemoState();
  const before = incidentChronology(s, SCENARIO_INCIDENT_ID);
  assert.deepEqual(before.map((e) => e.recordId).slice(0, 2), ["TX-88213", "TX-88214"]);
  assert.ok(before.every((e, i) => i === 0 || before[i - 1]!.at <= e.at));
  assert.ok(!before.some((e) => e.kind === "good"));
  assert.ok(before.some((e) => e.label === "Physical recount" && /2,093 units/.test(e.detail)));
  const after = incidentChronology(applyRecovery(s, SCENARIO_INCIDENT_ID), SCENARIO_INCIDENT_ID);
  assert.equal(after.at(-1)!.kind, "good");
  assert.ok(![...before, ...after].some((e) => `${e.label} ${e.detail}`.includes(EM_DASH)));
  assert.deepEqual(incidentChronology(s, "INC-0"), []);
});

test("graph relations get plain wording and unknown ones pass through", () => {
  assert.equal(plainRelation("neutralizes"), "cancels out");
  assert.equal(plainRelation("same document ADJ-8821"), "same source document ADJ-8821");
  assert.equal(plainRelation("something else"), "something else");
});

test("every product id resolves to its everyday name; unknown ids pass through", () => {
  const s = createDemoState();
  for (const p of s.products) assert.equal(productNameOf(p.sku), p.name);
  assert.equal(productNameOf("SKU-20193"), "Steel Pallet Rack Beam");
  assert.equal(productNameOf("SKU-NOPE"), "SKU-NOPE");
});

test("headlines leave reference codes to the details", () => {
  assert.equal(plainIncidentTitle("Damage write-off ADJ-8821 posted twice"), "Damage write-off recorded twice");
  assert.equal(plainIncidentTitle("Sales order SO-77812 posted twice"), "Sales order recorded twice");
});

test("records are compared with the shelf only when a count can support it", () => {
  const s = createDemoState();
  assert.deepEqual(shelfComparison(s, SCENARIO_INCIDENT_ID), { recorded: 355, counted: 441 });
  // The fix brings the records to the counted figure without changing the count.
  assert.deepEqual(shelfComparison(applyRecovery(s, SCENARIO_INCIDENT_ID), SCENARIO_INCIDENT_ID), { recorded: 441, counted: 441 });
  // Stock that moved after the count makes the two figures incomparable.
  const count = s.counts.at(-1)!;
  const later = { ...s.transactions.at(-1)!, id: "TX-X", sku: "SKU-20193", zoneId: count.zoneId, at: s.now, type: "sale" as const, qty: -1 };
  assert.equal(shelfComparison({ ...s, transactions: [...s.transactions, later] }, SCENARIO_INCIDENT_ID), null);
  assert.equal(shelfComparison(s, "INC-4402"), null);
  assert.equal(shelfComparison(s, "INC-0"), null);
});

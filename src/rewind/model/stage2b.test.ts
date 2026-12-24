import { test } from "node:test";
import assert from "node:assert/strict";
import { createDemoState, SCENARIO_INCIDENT_ID } from "./fixtures.ts";
import {
  applyRecovery,
  facilitySummary,
  incidentGraph,
  onHand,
  zoneEvents,
  zoneHeat,
} from "./engine.ts";
import { guidedReducer, initGuided, isRecovered } from "./guided.ts";

const TODAY = "2026-11-30T00:00:00.000Z";

test("heatmap values come from the ledger and normalize per facility", () => {
  const s = createDemoState();
  const inv = zoneHeat(s, "rtm", "inventory", TODAY);
  const stoB = inv.find((h) => h.zoneId === "rtm-sto-b")!;
  assert.equal(stoB.value, onHand(s, { zoneId: "rtm-sto-b" }) / (18 * 13.5));
  assert.equal(inv.find((h) => h.zoneId === "rtm-rcv")!.value, null, "docks hold no stock");
  assert.equal(Math.max(...inv.map((h) => h.intensity)), 1);
  const inc = zoneHeat(s, "rtm", "incidents", TODAY);
  assert.deepEqual(inc.filter((h) => (h.value ?? 0) > 0).map((h) => h.zoneId), ["rtm-sto-b"]);
  const act = zoneHeat(s, "rtm", "activity", TODAY);
  assert.ok(act.every((h) => h.value !== null && h.value >= 0));
});

test("zone events carry a running balance that matches the ledger", () => {
  const s = createDemoState();
  const events = zoneEvents(s, "rtm-sto-b", "SKU-20193", TODAY);
  const ids = events.map((e) => e.txn.id);
  assert.ok(ids.indexOf("TX-88190") < ids.indexOf("TX-88213"));
  assert.ok(ids.indexOf("TX-88213") < ids.indexOf("TX-88214"));
  const last = events[events.length - 1]!;
  assert.equal(last.balanceAfter, onHand(s, { zoneId: "rtm-sto-b", sku: "SKU-20193" }));
  for (let i = 1; i < events.length; i++) {
    assert.equal(events[i]!.balanceAfter - events[i - 1]!.balanceAfter, events[i]!.txn.qty);
  }
});

test("incident graph is derived from facts and never links later postings causally", () => {
  const s = createDemoState();
  const g = incidentGraph(s, SCENARIO_INCIDENT_ID);
  const ids = new Set(g.nodes.map((n) => n.id));
  for (const e of g.edges) assert.ok(ids.has(e.from) && ids.has(e.to), `${e.from} -> ${e.to}`);
  const later = g.nodes.filter((n) => n.kind === "later").map((n) => n.id);
  assert.ok(later.includes("TX-88219"));
  for (const e of g.edges.filter((e) => later.includes(e.from) && e.to === "TX-88214")) {
    assert.equal(e.kind, "sequence");
  }
  assert.ok(g.edges.some((e) => e.relation === "gap equals duplicate"), "recount evidence present");
  assert.ok(!g.nodes.some((n) => n.kind === "compensation"));
  const after = incidentGraph(applyRecovery(s, SCENARIO_INCIDENT_ID), SCENARIO_INCIDENT_ID);
  assert.ok(after.edges.some((e) => e.kind === "correction" && e.to === "TX-88214"));
});

test("facility summary scopes to one facility", () => {
  const s = createDemoState();
  const rtm = facilitySummary(s, "rtm", TODAY);
  assert.equal(rtm.openIncidents, 1);
  assert.equal(rtm.units, onHand(s, { facilityId: "rtm" }));
  assert.equal(rtm.countedZones, 3);
  assert.equal(rtm.reconciledZones, 2);
  const den = facilitySummary(s, "den", TODAY);
  assert.equal(den.openIncidents, 0);
  assert.equal(den.recoveredIncidents, 1);
});

test("guided investigation never applies recovery by navigation", () => {
  let g = initGuided(createDemoState(), SCENARIO_INCIDENT_ID);
  for (let i = 0; i < 10; i++) g = guidedReducer(g, { type: "next" });
  assert.equal(g.stage, 6);
  assert.equal(isRecovered(g), false);
  assert.equal(g.session, g.base, "session untouched");
  for (let i = 0; i < 10; i++) g = guidedReducer(g, { type: "prev" });
  assert.equal(g.stage, 1);
});

test("guided approval requires an open preview and applies exactly once", () => {
  let g = initGuided(createDemoState(), SCENARIO_INCIDENT_ID);
  g = guidedReducer(g, { type: "openPreview" });
  assert.equal(g.previewOpen, false, "too early in the story");
  g = guidedReducer(g, { type: "goto", stage: 5 });
  g = guidedReducer(g, { type: "approve" });
  assert.equal(isRecovered(g), false);
  assert.ok(g.notice);
  g = guidedReducer(g, { type: "openPreview" });
  g = guidedReducer(g, { type: "approve" });
  assert.equal(isRecovered(g), true);
  assert.equal(g.stage, 6);
  assert.equal(g.session.transactions.length, g.base.transactions.length + 1);
  g = guidedReducer(g, { type: "openPreview" });
  assert.equal(g.previewOpen, false, "cannot preview an already recovered incident");
  g = guidedReducer(g, { type: "approve" });
  assert.equal(g.session.transactions.length, g.base.transactions.length + 1, "no second posting");
});

test("inspecting history does not mutate state, and reset restores the start", () => {
  let g = initGuided(createDemoState(), SCENARIO_INCIDENT_ID);
  g = guidedReducer(g, { type: "goto", stage: 4 });
  g = guidedReducer(g, { type: "inspect", txnId: "TX-88214" });
  assert.equal(g.session, g.base);
  g = guidedReducer(g, { type: "goto", stage: 5 });
  g = guidedReducer(g, { type: "openPreview" });
  g = guidedReducer(g, { type: "approve" });
  g = guidedReducer(g, { type: "reset" });
  assert.equal(g.stage, 1);
  assert.equal(g.session, g.base);
  assert.equal(isRecovered(g), false);
});

test("replay is deterministic after recovery", () => {
  const a = applyRecovery(createDemoState(), SCENARIO_INCIDENT_ID);
  const b = applyRecovery(createDemoState(), SCENARIO_INCIDENT_ID);
  assert.deepEqual(a.transactions, b.transactions);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { SCENARIO_INCIDENT_ID, createDemoState } from "../model/fixtures.ts";
import {
  facilitySummary,
  incidentGraph,
  incidentStatus,
  integrityRings,
  onHand,
  zoneEvents,
  zoneHeat,
  zoneSummaries,
} from "../model/engine.ts";
import { guidedReducer, initGuided, isRecovered } from "../model/guided.ts";
import {
  BASE_STATE,
  INITIAL_SESSION,
  SESSION_VERSION,
  loadSession,
  materialize,
  parseSession,
  sessionReducer,
  type SessionState,
} from "./session.ts";
import { parseInvestigationParams, parseNetworkParams, parseWorldParams } from "./params.ts";

const TODAY = "2026-11-30T00:00:00.000Z";
const recover = (s: SessionState) =>
  sessionReducer(sessionReducer(s, { type: "preview", incidentId: SCENARIO_INCIDENT_ID }), { type: "approve", incidentId: SCENARIO_INCIDENT_ID });

test("initial session materializes to the deterministic seeded state", () => {
  assert.equal(materialize(INITIAL_SESSION.data), BASE_STATE);
  assert.deepEqual(materialize(INITIAL_SESSION.data).transactions, createDemoState().transactions);
});

test("preview never changes operational state", () => {
  const s = sessionReducer(INITIAL_SESSION, { type: "preview", incidentId: SCENARIO_INCIDENT_ID });
  assert.equal(s.previewingId, SCENARIO_INCIDENT_ID);
  assert.equal(s.data, INITIAL_SESSION.data);
  assert.equal(materialize(s.data), BASE_STATE);
});

test("approval requires a preview and appends exactly one compensation, idempotently", () => {
  const blind = sessionReducer(INITIAL_SESSION, { type: "approve", incidentId: SCENARIO_INCIDENT_ID });
  assert.equal(blind.data.recoveries.length, 0);
  const once = recover(INITIAL_SESSION);
  assert.equal(once.data.recoveries.length, 1);
  const twice = recover(once);
  assert.equal(twice.data.recoveries.length, 1, "second approval posts nothing");
  const state = materialize(twice.data);
  assert.equal(state.transactions.filter((t) => t.compensates === "TX-88214").length, 1);
  assert.ok(state.transactions.some((t) => t.id === "TX-88214"), "original duplicate kept");
  assert.ok(state.transactions.some((t) => t.id === "TX-88219"), "later sale kept");
});

test("every workspace view derives the recovered state consistently", () => {
  const before = materialize(INITIAL_SESSION.data);
  const after = materialize(recover(INITIAL_SESSION).data);
  const inc = after.incidents.find((i) => i.id === SCENARIO_INCIDENT_ID)!;
  assert.equal(incidentStatus(after, inc), "recovered");
  // Overview rings, world zone summary, twin heatmap, network facility, investigation graph.
  assert.deepEqual(integrityRings(after, TODAY).recovered, { value: 86, total: 86 });
  assert.equal(zoneSummaries(after, "rtm", TODAY).find((z) => z.zone.id === "rtm-sto-b")!.units - zoneSummaries(before, "rtm", TODAY).find((z) => z.zone.id === "rtm-sto-b")!.units, 86);
  const heatB = zoneHeat(before, "rtm", "inventory", TODAY).find((h) => h.zoneId === "rtm-sto-b")!.value!;
  const heatA = zoneHeat(after, "rtm", "inventory", TODAY).find((h) => h.zoneId === "rtm-sto-b")!.value!;
  assert.ok(heatA > heatB);
  assert.equal(facilitySummary(after, "rtm", TODAY).openIncidents, 0);
  assert.equal(facilitySummary(after, "rtm", TODAY).units - facilitySummary(before, "rtm", TODAY).units, 86);
  assert.ok(incidentGraph(after, SCENARIO_INCIDENT_ID).nodes.some((n) => n.kind === "compensation"));
});

test("historical reads never mutate session data", () => {
  const s = recover(INITIAL_SESSION);
  const snapshot = JSON.stringify(s.data);
  const state = materialize(s.data);
  zoneEvents(state, "rtm-sto-b", "SKU-20193", TODAY);
  onHand(state, { zoneId: "rtm-sto-b", at: "2026-11-30T14:06:00.000Z" });
  assert.equal(JSON.stringify(s.data), snapshot);
  assert.equal(materialize(s.data), state, "same derived state instance");
});

test("reset returns the deterministic initial state", () => {
  const s = sessionReducer(recover(INITIAL_SESSION), { type: "reset" });
  assert.equal(s, INITIAL_SESSION);
  assert.equal(materialize(s.data), BASE_STATE);
});

test("persisted data round-trips and replays deterministically", () => {
  const s = recover(INITIAL_SESSION);
  const loaded = loadSession(JSON.stringify(s.data));
  assert.equal(loaded.discarded, null);
  assert.deepEqual(loaded.session.data, s.data);
  assert.deepEqual(materialize(loaded.session.data).transactions, materialize(s.data).transactions);
  assert.equal(loadSession(null).session, INITIAL_SESSION);
});

test("invalid, outdated or tampered persisted data is rejected and starts fresh", () => {
  const good = { version: SESSION_VERSION, seed: 20193, recoveries: [{ incidentId: SCENARIO_INCIDENT_ID, approvedBy: "Demo operator" }] };
  const cases: [unknown, string][] = [
    [null, "shape"],
    [[], "shape"],
    [{ ...good, version: 0 }, "version"],
    [{ ...good, seed: 1 }, "seed"],
    [{ ...good, extra: true }, "shape"],
    [{ ...good, recoveries: "x" }, "recoveries"],
    [{ ...good, recoveries: [{ incidentId: "INC-9999", approvedBy: "x" }] }, "incident"],
    [{ ...good, recoveries: [{ incidentId: SCENARIO_INCIDENT_ID, approvedBy: "<script>" }] }, "approver"],
    [{ ...good, recoveries: [good.recoveries[0], good.recoveries[0]] }, "duplicate"],
    [{ ...good, recoveries: [{ incidentId: SCENARIO_INCIDENT_ID, approvedBy: "a", units: 99 }] }, "recovery shape"],
  ];
  for (const [raw, reason] of cases) {
    const r = parseSession(raw);
    assert.equal(r.ok, false, JSON.stringify(raw));
    if (!r.ok) assert.equal(r.reason, reason, JSON.stringify(raw));
  }
  assert.equal(parseSession(good).ok, true);
  const broken = loadSession("{not json");
  assert.equal(broken.discarded, "json");
  assert.equal(broken.session.data, INITIAL_SESSION.data);
  assert.ok(broken.session.notice);
});

test("a persisted recovery for an incident already compensated in the seed is rejected", () => {
  // INC-4402 and INC-4436 are already compensated in the seed, so approving them is rejected by validation.
  const r = parseSession({ version: SESSION_VERSION, seed: 20193, recoveries: [{ incidentId: "INC-4402", approvedBy: "Demo operator" }] });
  assert.equal(r.ok, false);
});

test("the guided scenario is isolated from the main session", () => {
  const main = recover(INITIAL_SESSION);
  let g = initGuided(BASE_STATE, SCENARIO_INCIDENT_ID);
  assert.equal(isRecovered(g), false, "walkthrough starts unresolved even after the workspace recovered");
  g = guidedReducer(g, { type: "goto", stage: 5 });
  g = guidedReducer(g, { type: "openPreview" });
  g = guidedReducer(g, { type: "approve" });
  g = guidedReducer(g, { type: "reset" });
  assert.equal(main.data.recoveries.length, 1, "walkthrough actions never touch the main session");
});

test("route parameters accept only known entities", () => {
  assert.deepEqual(parseWorldParams({ view: "twin", zone: "rtm-sto-b" }), { view: "twin", zone: "rtm-sto-b" });
  assert.deepEqual(parseWorldParams({ view: "<x>", zone: "den-sto-a" }), { view: "command", zone: null });
  assert.deepEqual(parseWorldParams({ zone: ["rtm-sto-b", "x"] }), { view: "command", zone: null });
  assert.deepEqual(parseNetworkParams({ facility: "rtm" }), { facility: "rtm" });
  assert.deepEqual(parseNetworkParams({ facility: "zzz" }), { facility: null });
  assert.deepEqual(parseInvestigationParams({ incident: "INC-4471", mode: "history", txn: "TX-88214" }), {
    incident: "INC-4471",
    mode: "history",
    txn: "TX-88214",
  });
  assert.deepEqual(parseInvestigationParams({ incident: "INC-1", mode: "drop table", txn: "TX-x'" }), {
    incident: null,
    mode: "explore",
    txn: null,
  });
  // No mode and no transaction: the plain Story. Explicit choices are kept.
  assert.equal(parseInvestigationParams({}).mode, "investigate");
  assert.equal(parseInvestigationParams({ mode: "explore" }).mode, "explore");
  assert.equal(parseInvestigationParams({ txn: "TX-88214" }).mode, "explore");
});

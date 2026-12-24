import { test } from "node:test";
import assert from "node:assert/strict";
import { onHand } from "../model/engine.ts";
import { createDemoState, SCENARIO_INCIDENT_ID } from "../model/fixtures.ts";
import { guidedReducer, initGuided } from "../model/guided.ts";
import { BASE_STATE, INITIAL_SESSION, SESSION_STORAGE_KEY, materialize, sessionReducer } from "../session/session.ts";
import { parseBoundary, parseRecoveryParams, parseSimContext, parseTimeMachineParams, parseTransactionParams } from "../session/params.ts";
import { assessRecovery, previewFingerprint, verifyRecovery } from "../ledger/recovery.ts";
import { balanceAround, inspectTransaction } from "../ledger/explorer.ts";
import { correctedAt, ledgerIndex, recordedAt } from "../ledger/history.ts";
import { observations } from "../spatial/objects.ts";
import { EMPTY_SANDBOX, SANDBOX_STORAGE_KEY, loadSandbox, parseSandbox, runSandbox, sandboxPreview, sandboxReducer, type SandboxState } from "./sandbox.ts";
import { SCENARIOS, SCENARIO_IDS, defaultConfig, detectIncompleteTransfers, inTransit, parseConfig, sandboxBase, validSteps, zoneFor } from "./scenarios.ts";

const go = (s: SandboxState, ...actions: Parameters<typeof sandboxReducer>[1][]) => actions.reduce(sandboxReducer, s);
const start = (scenario: (typeof SCENARIO_IDS)[number], config?: object) => sandboxReducer(EMPTY_SANDBOX, { type: "start", scenario, config });
const steps = (s: SandboxState, ...ids: string[]) => go(s, ...ids.map((step) => ({ type: "step" as const, step })));
const approveVia = (s: SandboxState, id: string) => {
  const p = go(s, { type: "preview", incidentId: id });
  const pr = sandboxPreview(p)!;
  return sandboxReducer(p, { type: "approve", incidentId: id, expected: previewFingerprint(runSandbox(p.data!).state, pr) });
};

test("scenarios: every one is typed, deterministic and starts with no failure until a step injects it", () => {
  assert.deepEqual(JSON.stringify(sandboxBase()), JSON.stringify(sandboxBase()));
  for (const id of SCENARIO_IDS) {
    const def = SCENARIOS[id];
    assert.ok(def.name && def.context && def.principle.text && def.steps.length && def.limitations.length, id);
    const s = start(id);
    assert.equal(s.notice, null, id);
    const run = runSandbox(s.data!);
    assert.equal(run.state.transactions.length, sandboxBase().transactions.length, `${id}: opening the scenario injects nothing`);
    const again = runSandbox({ ...s.data!, config: { ...s.data!.config } });
    assert.equal(JSON.stringify(again.analysis), JSON.stringify(run.analysis), `${id}: reproducible`);
    const injected = runSandbox(steps(s, "inject").data!);
    assert.ok(injected.state.transactions.length >= run.state.transactions.length);
  }
});

test("configuration: bounds, choices, unknown keys and scenario rules are validated", () => {
  const dup = SCENARIOS.duplicate;
  assert.ok(parseConfig(dup, defaultConfig(dup)).ok);
  for (const bad of [{ qty: 0 }, { qty: 501 }, { qty: 1.5 }, { qty: "12; drop" }, { kind: "theft" }, { sku: "SKU-0" }, { delaySeconds: -1 }, { extra: 1 }]) {
    const r = parseConfig(dup, { ...defaultConfig(dup), ...bad });
    assert.equal(r.ok, false, JSON.stringify(bad));
  }
  const tooMuch = parseConfig(dup, { ...defaultConfig(dup), qty: 300 });
  assert.equal(tooMuch.ok, false, "an outbound duplicate may not drive stock negative");
  assert.ok(!tooMuch.ok && /At most/.test(tooMuch.errors[0]!));
  assert.ok(parseConfig(dup, { ...defaultConfig(dup), kind: "receipt", qty: 300 }).ok);
  assert.equal(parseConfig(dup, null).ok, false);
  assert.match(start("duplicate", { qty: 9999 }).notice ?? "", /whole number/);
  assert.equal(validSteps(dup, ["detect"]), null, "detection requires an injected failure");
  assert.equal(validSteps(dup, ["inject", "inject"]), null);
  assert.deepEqual(validSteps(dup, ["count", "inject"]), ["inject", "count"], "steps are kept in their canonical order");
  assert.equal(validSteps(dup, ["count"]), null, "a count needs an injected failure");
  assert.match(steps(start("duplicate"), "detect").notice ?? "", /not available/);
});

test("duplicate scenario end to end: inject, detect, count, preview, approve, verify", () => {
  let s = steps(start("duplicate"), "inject");
  let run = runSandbox(s.data!);
  const sku = "SKU-20193";
  const zone = zoneFor(sku);
  const exp = SCENARIOS.duplicate.expected(s.data!.config);
  assert.equal(onHand(run.state, { sku, zoneId: zone }), onHand(exp, { sku, zoneId: zone }) - 40, "recorded is 40 below expected");
  assert.equal(run.state.incidents.length, 0, "no incident before the check runs");
  s = steps(s, "detect", "count");
  run = runSandbox(s.data!);
  const inc = run.state.incidents[0]!;
  assert.equal(inc.id, "INC-S01");
  assert.equal(inc.duplicateTxnId, "TX-S2002");
  const obs = observations(run.state).find((o) => o.countId.includes("1140") && o.sku === sku)!;
  assert.equal(obs.variance, 40, "the count shows the duplicated units");
  const a = assessRecovery(run.state, inc.id)!;
  assert.equal(a.eligibility, "eligible");
  assert.equal(a.evidence.kind, "corroborates");
  assert.equal(run.analysis.options[0]!.status, "available");
  // Preview is read-only.
  const p = go(s, { type: "preview", incidentId: inc.id });
  assert.equal(p.data, s.data);
  assert.equal(runSandbox(p.data!).state.transactions.length, run.state.transactions.length);
  // Approve with the reviewed fingerprint.
  const done = approveVia(s, inc.id);
  assert.deepEqual(done.data!.approvals, [inc.id]);
  const after = runSandbox(done.data!);
  const comp = after.state.transactions.find((t) => t.compensates === "TX-S2002")!;
  assert.equal(comp.id, "TX-CS2002");
  assert.equal(onHand(after.state, { sku, zoneId: zone }), onHand(exp, { sku, zoneId: zone }), "recovered balance equals the expected balance");
  const v = verifyRecovery(after.state, after.failed, inc.id)!;
  assert.equal(v.historyPreserved, true);
  assert.equal(v.originalsPreserved, true);
  assert.deepEqual(v.laterPreserved.map((t) => t.id), ["TX-S2003"]);
  assert.equal(v.remainingAtObservation, 0);
  assert.ok(after.analysis.invariants.every((i) => i.pass), JSON.stringify(after.analysis.invariants));
  assert.equal(after.analysis.options[0]!.status, "done");
  assert.deepEqual(observations(after.state).find((o) => o.id === obs.id), obs, "the observation is unchanged by the correction");
  // Historical reconstruction works on the sandbox ledger with the same index.
  const dk = ledgerIndex(after.state).pos.get("TX-S2002")!;
  assert.equal(recordedAt(after.state, dk, sku, zone)! - recordedAt(after.state, dk - 1, sku, zone)!, -40);
  assert.deepEqual(correctedAt(after.state, dk, sku, zone)!.by.map((t) => t.id), ["TX-CS2002"]);
  assert.ok(balanceAround(after.state, "TX-S2002").reconstructable);
  assert.equal(inspectTransaction(after.state, "TX-S2002")!.provenance.origin, "simulation");
});

test("missing evidence: a retry outside the detector window is not detected and cannot be recovered", () => {
  const s = steps(start("duplicate", { ...defaultConfig(SCENARIOS.duplicate), delaySeconds: 420 }), "inject", "detect", "count");
  const run = runSandbox(s.data!);
  assert.equal(run.state.incidents.length, 0);
  assert.equal(run.analysis.detection.detected, false);
  assert.equal(run.analysis.options[0]!.status, "review");
  assert.ok(run.analysis.evidence.some((e) => e.kind === "missing"));
  assert.match(go(s, { type: "preview", incidentId: "INC-S01" }).notice ?? "", /Unknown incident/);
  assert.ok(!run.analysis.options.some((o) => o.status === "available" && /Correct the count/.test(o.label)), "no forced recovery");
});

test("approval safeguards: fingerprint required, stale previews refused, duplicates ignored", () => {
  const s = steps(start("duplicate"), "inject", "detect");
  const blind = sandboxReducer(s, { type: "approve", incidentId: "INC-S01", expected: "x" });
  assert.equal(blind.data!.approvals.length, 0, "no preview");
  const p = go(s, { type: "preview", incidentId: "INC-S01" });
  const stale = sandboxReducer(p, { type: "approve", incidentId: "INC-S01", expected: "INC-S01|TX-S2002|TX-CS2002|40|0|0|0|TX-0" });
  assert.equal(stale.data!.approvals.length, 0);
  assert.match(stale.notice ?? "", /changed since this preview/);
  assert.equal(stale.previewingId, null);
  const missing = sandboxReducer(p, { type: "approve", incidentId: "INC-S01", expected: "" });
  assert.equal(missing.data!.approvals.length, 0, "an empty fingerprint is not a fingerprint");
  const once = approveVia(s, "INC-S01");
  const twice = sandboxReducer(go(once, { type: "preview", incidentId: "INC-S01" }), { type: "approve", incidentId: "INC-S01", expected: "anything" });
  assert.equal(twice.data!.approvals.length, 1);
  assert.equal(runSandbox(twice.data!).state.transactions.filter((t) => t.compensates === "TX-S2002").length, 1);
  assert.match(steps(once, "count").notice ?? "", /Reset the simulation/, "no new steps on top of an approved recovery");
});

test("reset and exit: reset keeps the scenario and settings, exit leaves nothing; storage is parsed strictly", () => {
  const done = approveVia(steps(start("duplicate", { ...defaultConfig(SCENARIOS.duplicate), qty: 25 }), "inject", "detect"), "INC-S01");
  const reset = sandboxReducer(done, { type: "reset" });
  assert.deepEqual(reset.data!.steps, []);
  assert.deepEqual(reset.data!.approvals, []);
  assert.equal(reset.data!.config.qty, 25);
  assert.equal(sandboxReducer(done, { type: "exit" }).data, null);
  assert.deepEqual(loadSandbox(JSON.stringify(done.data)).data, done.data);
  for (const bad of [
    { ...done.data, scenario: "meltdown" },
    { ...done.data, steps: ["detect"] },
    { ...done.data, approvals: ["INC-4471"] },
    { ...done.data, approvals: ["INC-S01", "INC-S01"] },
    { ...done.data, config: { ...done.data!.config, qty: 999 } },
    { ...done.data, extra: true },
    { ...reset.data, approvals: ["INC-S01"] },
  ])
    assert.equal(parseSandbox(bad), null, JSON.stringify(bad).slice(0, 80));
  assert.match(loadSandbox("{not json").notice ?? "", /could not be used/);
  assert.equal(loadSandbox(null).data, null);
});

test("isolation: a full simulation and recovery leaves the primary ledger, session and guide untouched", () => {
  const primaryBefore = JSON.stringify(BASE_STATE);
  let session = sessionReducer(INITIAL_SESSION, { type: "preview", incidentId: SCENARIO_INCIDENT_ID });
  const sessionBefore = JSON.stringify(session.data);
  let guided = initGuided(createDemoState(), SCENARIO_INCIDENT_ID);
  const guidedBefore = JSON.stringify(guided);
  for (const id of SCENARIO_IDS) {
    const def = SCENARIOS[id];
    let s = start(id);
    for (const st of def.steps) s = steps(s, st.id);
    for (const inc of runSandbox(s.data!).state.incidents) s = approveVia(s, inc.id);
    sandboxReducer(s, { type: "reset" });
  }
  assert.equal(JSON.stringify(BASE_STATE), primaryBefore, "primary ledger unchanged");
  assert.equal(JSON.stringify(session.data), sessionBefore, "primary stored session unchanged");
  assert.equal(materialize(session.data).transactions.length, BASE_STATE.transactions.length);
  assert.equal(JSON.stringify(guided), guidedBefore, "guided demo unchanged");
  assert.notEqual(SANDBOX_STORAGE_KEY, SESSION_STORAGE_KEY);
  // A sandbox incident id can never be approved in the primary session.
  session = sessionReducer(sessionReducer(INITIAL_SESSION, { type: "preview", incidentId: "INC-S01" }), { type: "approve", incidentId: "INC-S01", expected: "x" });
  assert.equal(session.data.recoveries.length, 0);
  guided = guidedReducer(guided, { type: "next" });
  assert.ok(guided);
});

test("incomplete transfer: accounting scope holds, detection waits for the transit window, evidence decides the response", () => {
  const base = sandboxBase();
  const s = steps(start("transfer"), "inject");
  const st = runSandbox(s.data!).state;
  assert.equal(inTransit(st), 40);
  assert.equal(detectIncompleteTransfers(st, "2026-12-01T10:30:00.000Z").length, 0, "inside the two-hour transit window");
  assert.equal(detectIncompleteTransfers(st, "2026-12-01T11:30:00.000Z").length, 1);
  const total = (x: typeof st) => onHand(x, { sku: "SKU-20193" }) + inTransit(x);
  assert.equal(total(st), total(base), "the transfer moves stock within scope; nothing disappears in the books");
  const verdict = (truth: string, ...extra: string[]) => runSandbox(steps(start("transfer", { qty: 40, truth }), "inject", "detect", ...extra).data!).analysis.options;
  assert.match(verdict("arrived", "count-source", "count-destination")[0]!.label, /missing receipt/);
  assert.equal(verdict("arrived", "count-source", "count-destination")[0]!.status, "review");
  assert.match(verdict("not-shipped", "count-source", "count-destination")[0]!.label, /Reverse/);
  assert.match(verdict("in-transit", "count-source", "count-destination")[0]!.label, /pending/);
  assert.match(verdict("arrived")[0]!.label, /pending/, "without counts the only safe response is to wait");
  for (const truth of ["arrived", "in-transit", "not-shipped"]) {
    const run = runSandbox(steps(start("transfer", { qty: 40, truth }), "inject", "detect", "count-source", "count-destination").data!);
    assert.ok(run.analysis.invariants.every((i) => i.pass), truth);
    assert.ok(!run.state.transactions.some((t) => t.type === "transfer_in"), "nothing is posted to resolve it");
    assert.equal(run.state.incidents.length, 0, "not a duplicate incident: Recovery Center cannot act on it");
  }
});

test("concurrent updates: both postings are right; only the unguarded record loses an update", () => {
  const lost = runSandbox(steps(start("concurrent"), "inject", "detect").data!).analysis;
  const ledgerRow = lost.locations[0]!;
  const recordRow = lost.locations[1]!;
  assert.equal(ledgerRow.current, ledgerRow.expected, "the append-only ledger holds both updates");
  assert.equal(recordRow.current! - recordRow.expected!, 15, "the record lost the sale of 15");
  assert.equal(lost.detection.detected, true);
  const guarded = runSandbox(steps(start("concurrent", { sale: 15, receipt: 40, control: "version" }), "inject", "detect").data!).analysis;
  assert.equal(guarded.locations[1]!.current, guarded.locations[1]!.expected);
  assert.ok(guarded.tables[0]!.rows.some((r) => String(r[1]).includes("rejected")));
  const rebuilt = runSandbox(steps(start("concurrent"), "inject", "detect", "rebuild").data!).analysis;
  assert.equal(rebuilt.locations[1]!.current, rebuilt.locations[0]!.current);
  assert.ok(rebuilt.invariants.every((i) => i.pass));
  assert.equal(rebuilt.options.find((o) => /corrective/.test(o.label))!.status, "unsupported");
});

test("out-of-order events: a late event is not an error, and both orderings agree once it arrives", () => {
  const a = runSandbox(steps(start("late-event", { lateness: 150 }), "inject", "detect").data!).analysis;
  const [byOccurrence, knownThen] = a.locations;
  assert.equal(knownThen!.current! - byOccurrence!.current!, 30, "at 10:30 the late sale had not arrived");
  assert.equal(a.detection.detected, true);
  assert.ok(a.invariants.every((i) => i.pass));
  assert.equal(a.options.find((o) => /Correct the count/.test(o.label))!.status, "unsupported");
  const onTime = runSandbox(steps(start("late-event", { lateness: 0 }), "inject", "detect").data!).analysis;
  assert.equal(onTime.detection.detected, false);
  const tooLate = runSandbox(steps(start("late-event", { lateness: 300 }), "inject").data!).analysis;
  assert.ok(tooLate.evidence.some((e) => e.kind === "missing"), "arrives after the simulation clock");
});

test("faulty batch: faulty records are found, correct ones untouched, and no bulk correction is offered", () => {
  const run = runSandbox(steps(start("batch", { multiplier: 12 }), "inject", "detect").data!);
  const table = run.analysis.tables[0]!;
  const faulty = table.rows.filter((r) => r[4] === "Faulty").map((r) => r[1]);
  assert.deepEqual(faulty, ["SKU-33310", "SKU-55210", "SKU-72904"], "even-numbered SKUs carry the case defect");
  assert.equal(table.rows.filter((r) => r[4] === "Correct").length, 3);
  assert.ok(run.analysis.options.every((o) => o.status !== "available"));
  assert.ok(run.analysis.invariants.every((i) => i.pass));
  const impact = Number(/impact ([+-]?\d+)/.exec(run.analysis.detection.text)![1]);
  assert.equal(impact, (6 * 12 - 6) + (8 * 12 - 8) + (5 * 12 - 5));
});

test("interrupted operation: retry finishes only the missing steps and is idempotent", () => {
  let s = steps(start("interrupted", { completed: 2 }), "inject", "detect");
  assert.equal(runSandbox(s.data!).state.transactions.filter((t) => t.sourceRef === "SO-S6").length, 2);
  s = steps(s, "retry");
  const run = runSandbox(s.data!);
  assert.equal(run.state.transactions.filter((t) => t.sourceRef === "SO-S6").length, 4);
  assert.ok(run.analysis.invariants.every((i) => i.pass));
  const again = steps(s, "retry");
  assert.equal(again.data, s.data, "a second retry changes nothing");
  assert.match(again.notice ?? "", /already been taken/);
  assert.equal(run.analysis.options.find((o) => /Cancel/.test(o.label))!.status, "unsupported");
});

test("cross-workspace context: simulation links are validated; invalid ones never fall back to the primary view", () => {
  assert.deepEqual(parseSimContext({}), { present: false, scenario: null });
  assert.deepEqual(parseSimContext({ sim: "duplicate" }), { present: true, scenario: "duplicate" });
  for (const bad of ["", "meltdown", "<script>", ["duplicate", "batch"]]) assert.deepEqual(parseSimContext({ sim: bad }), { present: true, scenario: null });
  assert.equal(parseTransactionParams({ txn: "TX-S2002" }, true).txn, "TX-S2002");
  assert.equal(parseTransactionParams({ txn: "TX-S2002" }).txn, null, "sandbox ids are not primary ids");
  assert.equal(parseTransactionParams({ txn: "TX-88214" }, true).txn, null, "primary ids are not sandbox ids");
  assert.equal(parseBoundary("after:TX-S2002", true), "after:TX-S2002");
  assert.equal(parseBoundary("after:TX-S2002"), null);
  assert.deepEqual(parseRecoveryParams({ incident: "INC-S01" }, true), { incident: "INC-S01", compensation: null });
  assert.deepEqual(parseRecoveryParams({ incident: "INC-4471" }, true), { incident: null, compensation: null });
  assert.equal(parseRecoveryParams({ incident: "INC-S01" }).incident, null);
  assert.equal(parseTimeMachineParams({ incident: "INC-S01" }, true).incident, "INC-S01");
});

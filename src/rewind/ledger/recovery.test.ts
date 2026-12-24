import { test } from "node:test";
import assert from "node:assert/strict";
import { createDemoState, SCENARIO_INCIDENT_ID } from "../model/fixtures.ts";
import { applyRecovery, onHand, previewRecovery } from "../model/engine.ts";
import type { OperationalState } from "../model/types.ts";
import { BASE_STATE, INITIAL_SESSION, loadSession, materialize, sessionReducer, type SessionState } from "../session/session.ts";
import { parseRecoveryParams } from "../session/params.ts";
import { observations } from "../spatial/objects.ts";
import { correctedAt, historicalState, ledgerIndex, recordedAt } from "./history.ts";
import { inspectTransaction } from "./explorer.ts";
import { assessRecovery, correctionHistory, incidentQueue, previewFingerprint, recoveryPlan, verifyRecovery } from "./recovery.ts";

const state = createDemoState();
const INC = SCENARIO_INCIDENT_ID;
const preview = (s: SessionState) => sessionReducer(s, { type: "preview", incidentId: INC });
const fp = (st: OperationalState) => previewFingerprint(st, previewRecovery(st, INC));

test("queue: every incident with its status and eligibility, searchable, filterable and sortable", () => {
  const q = incidentQueue(state);
  assert.equal(q.length, state.incidents.length);
  const byId = new Map(q.map((r) => [r.assessment.incident.id, r]));
  assert.equal(byId.get(INC)!.assessment.eligibility, "eligible");
  assert.equal(byId.get(INC)!.recordedEffect, -86);
  assert.equal(byId.get("INC-4402")!.assessment.eligibility, "applied");
  assert.equal(byId.get("INC-4436")!.assessment.eligibility, "applied");
  assert.deepEqual(incidentQueue(state, { filter: "open" }).map((r) => r.assessment.incident.id), [INC]);
  assert.deepEqual(incidentQueue(state, { filter: "applied" }).map((r) => r.assessment.incident.id).sort(), ["INC-4402", "INC-4436"]);
  assert.equal(incidentQueue(state, { filter: "attention" }).length, 0, "no incident in the demo data needs review");
  assert.deepEqual(incidentQueue(state, { q: "beam" }).map((r) => r.assessment.incident.id), [INC]);
  assert.deepEqual(incidentQueue(state, { q: "TX-79121" }).map((r) => r.assessment.incident.id), ["INC-4436"]);
  assert.equal(incidentQueue(state, { q: "nothing like this" }).length, 0);
  const asc = incidentQueue(state, { sort: "detected-asc" }).map((r) => r.assessment.incident.detectedAt);
  assert.deepEqual(asc, [...asc].sort());
  assert.equal(incidentQueue(state, { sort: "units" })[0]!.assessment.incident.id, "INC-4402", "120 units is the largest effect");
});

test("eligibility: open is not the same as eligible; missing records, failed checks and conflicting counts block approval", () => {
  const a = assessRecovery(state, INC)!;
  assert.equal(a.status, "open");
  assert.equal(a.canApprove, true);
  assert.equal(a.evidence.kind, "corroborates");
  assert.ok(a.preview!.checks.every((c) => c.pass));
  assert.equal(assessRecovery(state, "INC-0000"), null);
  // An open incident without an opening balance for its SKU and zone (built here from the Los Angeles records, not demo data).
  const reopened: OperationalState = { ...state, transactions: state.transactions.filter((t) => t.id !== "TX-C61403") };
  const den = assessRecovery(reopened, "INC-4402")!;
  assert.equal(den.status, "open");
  assert.equal(den.eligibility, "blocked");
  assert.match(den.reason, /opening balance/);
  assert.equal(den.canApprove, false);
  // A recount that does not show the duplicated quantity contradicts the duplicate claim.
  const conflicting: OperationalState = { ...state, counts: state.counts.map((c) => (c.id === "CC-rtm-sto-b-30b" ? { ...c, countedUnits: c.countedUnits - 86 } : c)) };
  const r = assessRecovery(conflicting, INC)!;
  assert.equal(r.eligibility, "review");
  assert.equal(r.canApprove, false);
  // Records missing from the ledger.
  const missing: OperationalState = { ...state, transactions: state.transactions.filter((t) => t.id !== "TX-88214") };
  assert.equal(assessRecovery(missing, INC)!.eligibility, "invalid");
});

test("engine checks: SKU, detector agreement, incident record, unused compensation id and opening balance are all verified", () => {
  const labels = previewRecovery(state, INC).checks.map((c) => c.label);
  for (const needle of [/SKU, quantity/, /independently pairs/, /incident record/, /Compensation id/, /opening balance/, /not negative/, /Not already compensated/]) assert.ok(labels.some((l) => needle.test(l)), String(needle));
  assert.ok(!labels.some((l) => /stay unchanged/.test(l)), "the always-true check is now a documented guarantee, not a check");
  assert.equal(previewRecovery(state, INC).appendOnly, true);
  const wrongRecord: OperationalState = { ...state, incidents: state.incidents.map((i) => (i.id === INC ? { ...i, sku: "SKU-10432" } : i)) };
  assert.equal(previewRecovery(wrongRecord, INC).canApply, false);
  const taken: OperationalState = { ...state, transactions: [...state.transactions, { ...state.transactions.find((t) => t.id === "TX-88219")!, id: "TX-C88214" }] };
  assert.equal(previewRecovery(taken, INC).checks.find((c) => /Compensation id/.test(c.label))!.pass, false);
});

test("read-only preview: assessing, planning and previewing never change the ledger or the session", () => {
  const frozen = JSON.stringify(state);
  for (const i of state.incidents) {
    assessRecovery(state, i.id);
    recoveryPlan(state, i.id);
  }
  incidentQueue(state, { filter: "all" });
  correctionHistory(state, []);
  assert.equal(JSON.stringify(state), frozen);
  const s = preview(INITIAL_SESSION);
  assert.equal(s.previewingId, INC);
  assert.equal(s.data, INITIAL_SESSION.data, "a preview is transient and never persisted");
  assert.equal(materialize(s.data).transactions.length, state.transactions.length);
  const plan = recoveryPlan(state, INC)!;
  assert.equal(plan.assessment.preview!.compensation.id, "TX-C88214");
  assert.equal(plan.current, onHand(state, { sku: "SKU-20193", zoneId: "rtm-sto-b" }));
  assert.equal(plan.assessment.preview!.after, plan.current! + 86);
  assert.deepEqual(plan.later.map((t) => t.id), ["TX-88219"]);
  assert.equal(plan.rackRow, "rtm-sto-b:R2");
  assert.equal(plan.afterDuplicate! - plan.beforeDuplicate!, -86);
});

test("invalid requests: unknown incidents and approvals without a preview post nothing", () => {
  const unknownPreview = sessionReducer(INITIAL_SESSION, { type: "preview", incidentId: "INC-9" });
  assert.equal(unknownPreview.previewingId, null);
  assert.equal(sessionReducer(INITIAL_SESSION, { type: "approve", incidentId: "INC-9", expected: "x" }).data.recoveries.length, 0);
  assert.equal(sessionReducer(INITIAL_SESSION, { type: "approve", incidentId: INC, expected: fp(state) }).data.recoveries.length, 0, "no preview");
  const applied = sessionReducer(INITIAL_SESSION, { type: "preview", incidentId: "INC-4402" });
  assert.match(applied.notice ?? "", /already recovered/);
  assert.equal(recoveryPlan(state, "INC-9"), null);
});

test("stale previews: a fingerprint from another ledger state is refused and the preview must be repeated", () => {
  const s = preview(INITIAL_SESSION);
  const stale = sessionReducer(s, { type: "approve", incidentId: INC, expected: fp(state).replace(/\|\d+\|TX-[^|]+$/, "|1|TX-0") });
  assert.equal(stale.data.recoveries.length, 0);
  assert.equal(stale.previewingId, null);
  assert.match(stale.notice ?? "", /changed since this preview/);
  // A reset or a change in another tab clears the preview, so an old approval click cannot land.
  assert.equal(sessionReducer(s, { type: "reset" }).previewingId, null);
  const ok = sessionReducer(s, { type: "approve", incidentId: INC, expected: fp(state) });
  assert.equal(ok.data.recoveries.length, 1);
});

test("duplicate approvals: repeated clicks, a second workspace and replayed storage never post twice", () => {
  let s = preview(INITIAL_SESSION);
  const expected = fp(state);
  s = sessionReducer(s, { type: "approve", incidentId: INC, expected });
  s = sessionReducer(s, { type: "approve", incidentId: INC, expected });
  s = sessionReducer(preview(s), { type: "approve", incidentId: INC });
  assert.equal(s.data.recoveries.length, 1);
  const live = materialize(s.data);
  assert.equal(live.transactions.filter((t) => t.compensates === "TX-88214").length, 1);
  assert.equal(assessRecovery(live, INC)!.canApprove, false);
  const doubled = loadSession(JSON.stringify({ ...s.data, recoveries: [...s.data.recoveries, ...s.data.recoveries] }));
  assert.equal(doubled.discarded, "duplicate", "a stored double approval is rejected, not replayed");
});

test("Dallas recovery end to end: preview, approve, verify; history, later postings and observations stay", () => {
  const plan = recoveryPlan(state, INC)!;
  const p = plan.assessment.preview!;
  let s = preview(INITIAL_SESSION);
  s = sessionReducer(s, { type: "approve", incidentId: INC, expected: previewFingerprint(state, p) });
  const live = materialize(s.data);
  const v = verifyRecovery(live, BASE_STATE, INC)!;
  assert.equal(v.compensation.id, p.compensation.id);
  assert.equal(v.compensation.qty, p.compensation.qty);
  assert.equal(v.compensationCount, 1);
  assert.equal(v.quantityMatches, true);
  assert.equal(v.before, p.before, "verified before equals the previewed before");
  assert.equal(v.after, p.after, "verified after equals the previewed after");
  assert.equal(v.originalsPreserved, true);
  assert.equal(v.historyPreserved, true);
  assert.deepEqual(v.laterPreserved.map((t) => t.id), ["TX-88219"]);
  assert.equal(v.incidentStatus, "recovered");
  assert.equal(v.observation!.countId, "CC-rtm-sto-b-30b");
  assert.equal(v.remainingAtObservation, 0, "the count matches the ledger as corrected for its moment");
  assert.deepEqual(v.sinceObservation, [], "no other posting for the SKU and zone since the count");
  assert.deepEqual(observations(live).find((o) => o.countId === "CC-rtm-sto-b-30b" && o.sku === "SKU-20193"), observations(state).find((o) => o.countId === "CC-rtm-sto-b-30b" && o.sku === "SKU-20193"), "observations are not changed by the correction");
  // Recorded history is not rewritten; the retrospective reading names the compensation.
  const dk = ledgerIndex(live).pos.get("TX-88214")!;
  assert.equal(recordedAt(live, dk, "SKU-20193", "rtm-sto-b"), recordedAt(state, dk, "SKU-20193", "rtm-sto-b"));
  assert.deepEqual(correctedAt(live, dk, "SKU-20193", "rtm-sto-b")!.by.map((t) => t.id), ["TX-C88214"]);
  assert.equal(verifyRecovery(state, BASE_STATE, INC), null, "nothing to verify before approval");
  assert.equal(assessRecovery(live, INC)!.eligibility, "applied");
});

test("verification does not overclaim: a later posting after the count is reported, not hidden", () => {
  let live = applyRecovery(state, INC);
  const extra = { ...state.transactions.find((t) => t.id === "TX-88219")!, id: "TX-99001", at: "2026-11-30T14:45:00.000Z", qty: -5, sourceRef: "SO-99001" };
  live = { ...live, transactions: [...live.transactions.slice(0, -1), extra, live.transactions.at(-1)!] };
  const v = verifyRecovery(live, BASE_STATE, INC)!;
  assert.deepEqual(v.sinceObservation.map((t) => t.id), ["TX-99001"]);
  assert.equal(v.remainingAtObservation, 0, "the count still matched at its own moment");
});

test("audit history: corrections from the ledger, labelled by origin, newest first, with their historical positions", () => {
  const seeded = correctionHistory(state, []);
  assert.deepEqual(seeded.map((r) => r.compensation.id), ["TX-C79121", "TX-C61403"]);
  assert.ok(seeded.every((r) => r.origin === "seeded" && r.incidentStatus === "recovered"));
  assert.equal(seeded[0]!.target!.id, "TX-79121");
  const s = sessionReducer(preview(INITIAL_SESSION), { type: "approve", incidentId: INC, expected: fp(state) });
  const h = correctionHistory(materialize(s.data), s.data.recoveries);
  assert.equal(h[0]!.compensation.id, "TX-C88214");
  assert.equal(h[0]!.origin, "session");
  assert.equal(h[0]!.approvedBy, "Demo operator");
  assert.equal(h[0]!.k, ledgerIndex(materialize(s.data)).order.length, "recorded at its actual position: last");
  // Persisted across reloads, cleared by reset.
  const reloaded = loadSession(JSON.stringify(s.data)).session;
  assert.equal(correctionHistory(materialize(reloaded.data), reloaded.data.recoveries).length, 3);
  assert.equal(correctionHistory(materialize(sessionReducer(s, { type: "reset" }).data), []).length, 2);
});

test("ordering: the ledger array is already in ledger order, so no reordering hides a posting's recorded position", () => {
  for (const st of [state, applyRecovery(state, INC)]) assert.deepEqual(ledgerIndex(st).order.map((t) => t.id), st.transactions.map((t) => t.id));
  const live = applyRecovery(state, INC);
  assert.equal(live.transactions.at(-1)!.id, "TX-C88214");
  assert.equal(live.transactions.at(-1)!.at, state.now, "stamped with the demo clock, the only clock the demo has");
});

test("cross-workspace consistency and isolation: same figures everywhere; historical states and the guide stay apart", () => {
  const p = recoveryPlan(state, INC)!;
  const d = inspectTransaction(state, "TX-88214")!;
  assert.ok(d.compensation.kind === "open" && d.compensation.proposed.id === p.assessment.preview!.compensation.id);
  assert.ok(d.balance.reconstructable && d.balance.now === p.current);
  // A historical state before detection has no incident to recover.
  const hs = historicalState(state, ledgerIndex(state).pos.get("TX-88214")!);
  assert.equal(incidentQueue(hs).some((r) => r.assessment.incident.id === INC), false);
  // URLs: only known incidents and compensation ids pass.
  assert.deepEqual(parseRecoveryParams({ incident: INC }), { incident: INC, compensation: null });
  assert.deepEqual(parseRecoveryParams({ compensation: "TX-C88214" }), { incident: INC, compensation: "TX-C88214" });
  assert.deepEqual(parseRecoveryParams({ compensation: "TX-C61403" }), { incident: "INC-4402", compensation: "TX-C61403" });
  for (const bad of [{ incident: "INC-9999" }, { incident: "<script>" }, { compensation: "TX-88214" }, { compensation: "TX-C1" }, { incident: [INC, INC] }])
    assert.deepEqual(parseRecoveryParams(bad), { incident: null, compensation: null });
});

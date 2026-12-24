import { test } from "node:test";
import assert from "node:assert/strict";
import { createDemoState, SCENARIO_INCIDENT_ID } from "../model/fixtures.ts";
import { applyRecovery, correctedOnHand, incidentStatus, onHand } from "../model/engine.ts";
import { INITIAL_SESSION, materialize, sessionReducer } from "../session/session.ts";
import { parseBoundary, parseTimeMachineParams, parseWorldHistory } from "../session/params.ts";
import { inspect, locationFill, observations } from "../spatial/objects.ts";
import { eventClips } from "../activity/activity.ts";
import { balanceAround, objectHistory } from "./explorer.ts";
import {
  ALL,
  boundaryTime,
  compare,
  correctedAt,
  firstBoundaryWith,
  happenedBy,
  historicalState,
  incidentHistory,
  ledgerIndex,
  pairsInScope,
  proposedAt,
  recordedAt,
  resolveBoundary,
  snapshot,
  specOf,
  step,
  timeline,
  type Scope,
} from "./history.ts";

const state = createDemoState();
const idx = ledgerIndex(state);
const n = idx.order.length;
const k = (id: string) => idx.pos.get(id)!;
const SKU = "SKU-20193";
const ZONE = "rtm-sto-b";
const beam: Scope = { facility: "rtm", zone: "STO-B", sku: SKU };

test("ledger order: timestamp, then append order; every posting at or before the clock appears once", () => {
  assert.equal(n, state.transactions.filter((t) => t.at <= state.now).length);
  for (let i = 1; i < n; i++) assert.ok(idx.order[i - 1]!.at <= idx.order[i]!.at);
  // Identical timestamps keep the order they were appended in.
  assert.equal(idx.order[0]!.at <= idx.order[n - 1]!.at, true);
  assert.equal(state.transactions.find((t) => t.id === "TX-200293")!.at, state.transactions.find((t) => t.id === "TX-200294")!.at);
  assert.equal(k("TX-200294"), k("TX-200293") + 1);
  // Deterministic: a fresh state built from the same seed has the same order.
  assert.deepEqual(ledgerIndex(createDemoState()).order.map((t) => t.id), idx.order.map((t) => t.id));
});

test("reconstruction at boundaries: opening at the start, the engine's on-hand at every timestamp boundary, latest equals now", () => {
  for (const l of state.openingStock) assert.equal(recordedAt(state, 0, l.sku, l.zoneId), l.qty);
  assert.equal(recordedAt(state, n, SKU, ZONE), onHand(state, { sku: SKU, zoneId: ZONE }));
  // At the last posting of each second, the boundary agrees with the engine's timestamp query.
  for (const [i, t] of idx.order.entries()) {
    if (i % 37 !== 0 || idx.order[i + 1]?.at === t.at) continue;
    if (recordedAt(state, i + 1, t.sku, t.zoneId) === null) continue;
    assert.equal(recordedAt(state, i + 1, t.sku, t.zoneId), onHand(state, { sku: t.sku, zoneId: t.zoneId, at: t.at }), t.id);
  }
});

test("identical timestamps: the boundary between two same-second postings is a real state the clock alone cannot name", () => {
  const a = k("TX-200293");
  const between = recordedAt(state, a, "SKU-10432", "den-pck")!;
  const afterBoth = recordedAt(state, a + 1, "SKU-10432", "den-pck")!;
  assert.equal(afterBoth - between, -45);
  assert.equal(between - recordedAt(state, a - 1, "SKU-10432", "den-pck")!, -40);
  const at = state.transactions.find((t) => t.id === "TX-200293")!.at;
  assert.equal(onHand(state, { sku: "SKU-10432", zoneId: "den-pck", at }), afterBoth, "a timestamp query includes both");
  assert.equal(resolveBoundary(state, "before:TX-200294"), resolveBoundary(state, "after:TX-200293"));
  assert.equal(boundaryTime(state, a), boundaryTime(state, a + 1), "same clock time, different boundaries");
});

test("before and after a posting match the Transaction Explorer, which now uses the same index", () => {
  for (const id of ["TX-88213", "TX-88214", "TX-88219", "TX-200293", "TX-200294"]) {
    const b = balanceAround(state, id);
    assert.ok(b.reconstructable);
    const t = idx.order[k(id) - 1]!;
    assert.equal(recordedAt(state, k(id) - 1, t.sku, t.zoneId), b.before);
    assert.equal(recordedAt(state, k(id), t.sku, t.zoneId), b.after);
  }
  const h = incidentHistory(state, SCENARIO_INCIDENT_ID)!;
  assert.equal(h.after! - h.before!, -86);
  assert.equal(h.beforeK, resolveBoundary(state, "before:TX-88214"));
});

test("missing opening balances stay unavailable, never zero, and are excluded from totals by name", () => {
  assert.equal(recordedAt(state, n, "SKU-55210", "den-pck"), null);
  assert.equal(recordedAt(state, 0, "SKU-10432", "aus-sto-a"), null);
  const snap = snapshot(state, n, ALL);
  const den = snap.rows.find((r) => r.sku === "SKU-55210" && r.zoneId === "den-pck")!;
  assert.equal(den.recorded, null);
  assert.equal(den.current, null);
  assert.deepEqual(snap.excluded.map((e) => `${e.sku}@${e.zoneId}`).sort(), ["SKU-10432@aus-sto-a", "SKU-55210@den-pck"]);
  assert.equal(snap.excluded.reduce((a, e) => a + e.postings, 0), 6, "the six hand-authored Los Angeles and Atlanta postings");
  assert.equal(snap.recordedTotal, snap.rows.filter((r) => r.recorded !== null).reduce((a, r) => a + r.recorded!, 0));
  assert.equal(balanceAround(state, "TX-61402").reconstructable, false, "the explorer keeps its unavailable state");
  const cmp = compare(state, 0, n, { facility: "den", zone: "PCK", sku: "SKU-55210" });
  assert.equal(cmp.rows[0]!.diff, null);
});

test("recorded versus corrected: a later compensation never appears in the recorded past; the retrospective view says who corrected it", () => {
  const recovered = applyRecovery(state, SCENARIO_INCIDENT_ID);
  const rIdx = ledgerIndex(recovered);
  const dk = rIdx.pos.get("TX-88214")!;
  const ck = rIdx.pos.get("TX-C88214")!;
  assert.ok(ck > dk);
  assert.equal(recordedAt(recovered, dk, SKU, ZONE), recordedAt(state, dk, SKU, ZONE), "the recorded past is unchanged");
  const corr = correctedAt(recovered, dk, SKU, ZONE)!;
  assert.equal(corr.value, recordedAt(recovered, dk, SKU, ZONE)! + 86);
  assert.deepEqual(corr.by.map((t) => t.id), ["TX-C88214"]);
  assert.equal(correctedAt(recovered, dk - 1, SKU, ZONE)!.by.length, 0, "before the duplicate there is nothing to correct");
  assert.equal(correctedAt(recovered, ck, SKU, ZONE)!.value, recordedAt(recovered, ck, SKU, ZONE), "after the compensation it is in the record");
  // Agrees with the engine's timestamp-based corrected on-hand.
  assert.equal(corr.value, correctedOnHand(recovered, { sku: SKU, zoneId: ZONE, at: "2026-11-30T14:05:03.000Z" }));
  // Historical compensations (Los Angeles, Atlanta) only enter the record at their own boundary.
  assert.equal(snapshot(state, k("TX-61403"), { facility: "den", zone: "PCK", sku: "SKU-55210" }).rows[0]!.recorded, null);
  const series = timeline(recovered, beam).points;
  const dup = series.find((p) => p.txn.id === "TX-88214")!;
  assert.equal(dup.corrected - dup.recorded, 86);
  assert.equal(series.at(-1)!.corrected, series.at(-1)!.recorded);
});

test("proposed recovery is a preview: computed by the engine on a copy, shown only for open incidents, never posted", () => {
  const dk = k("TX-88214");
  assert.equal(proposedAt(state, dk, SCENARIO_INCIDENT_ID), recordedAt(state, dk, SKU, ZONE)! + 86);
  assert.equal(proposedAt(state, dk - 1, SCENARIO_INCIDENT_ID), null, "before the duplicate");
  assert.equal(proposedAt(applyRecovery(state, SCENARIO_INCIDENT_ID), dk, SCENARIO_INCIDENT_ID), null, "once recovered");
  assert.ok(!state.transactions.some((t) => t.id === "TX-C88214"));
  const h = incidentHistory(state, SCENARIO_INCIDENT_ID)!;
  assert.equal(h.status, "open");
  assert.equal(h.proposed?.txn.id, "TX-C88214");
  assert.equal(h.compensation, null);
});

test("physical observations appear only once they happened, and a compensation never changes them", () => {
  const recount = "2026-11-30T14:30:00.000Z";
  assert.equal(happenedBy(state, k("TX-88219"), recount), false, "the 14:30 recount is after the 14:12 sale");
  assert.equal(happenedBy(state, k("TX-202019"), recount), false, "14:15 is still before it");
  // The boundary after the first posting later than 14:30 is the first state that includes the recount.
  const firstAfter = idx.order.findIndex((t) => t.at > recount) + 1;
  assert.equal(happenedBy(state, firstAfter, recount), true, "visible once the clock has passed it");
  assert.equal(happenedBy(state, firstAfter - 1, recount), false, "the boundary before is still earlier than the count");
  const at = (kk: number) => snapshot(state, kk, beam).rows[0]!.observation;
  assert.notEqual(at(k("TX-88219"))?.at, recount);
  assert.equal(at(firstAfter)?.variance, 86);
  const recovered = applyRecovery(state, SCENARIO_INCIDENT_ID);
  assert.deepEqual(snapshot(recovered, firstAfter, beam).rows[0]!.observation, at(firstAfter));
  // A historical state only carries the counts and observations that existed by then.
  const hs = historicalState(state, k("TX-88219"));
  assert.ok(hs.counts.every((c) => c.at <= hs.now));
  assert.ok(observations(hs).every((o) => observations(state).some((x) => x.id === o.id && x.quantity === o.quantity)));
  const evidence = incidentHistory(state, SCENARIO_INCIDENT_ID)!.evidence;
  assert.deepEqual(evidence.map((o) => o.variance), [86]);
});

test("comparisons: selected versus current, before versus after the incident, A versus B in either direction", () => {
  const h = incidentHistory(state, SCENARIO_INCIDENT_ID)!;
  const inc = compare(state, h.beforeK, h.afterK, beam);
  assert.deepEqual(inc.between.map((t) => t.id), ["TX-88214"]);
  assert.equal(inc.rows.length, 1);
  assert.equal(inc.rows[0]!.diff, -86);
  const now = compare(state, h.afterK, n, beam);
  assert.deepEqual(now.between.map((t) => t.id), ["TX-88219"]);
  assert.equal(now.rows[0]!.diff, -40);
  const day = compare(state, resolveBoundary(state, "before:TX-88190")!, n, { facility: "rtm", zone: null, sku: null });
  for (const r of day.rows) if (r.diff !== null) assert.equal(r.diff, r.b! - r.a!);
  assert.equal(day.totalB - day.totalA, day.rows.reduce((a, r) => a + (r.diff ?? 0), 0));
  assert.equal(day.between.reduce((a, t) => a + t.qty, 0), day.totalB - day.totalA, "the interval's postings explain the difference");
  const back = compare(state, n, h.afterK, beam);
  assert.equal(back.rows[0]!.diff, 40, "B minus A, whichever is earlier");
  assert.deepEqual(back.between.map((t) => t.id), now.between.map((t) => t.id));
  const rec = applyRecovery(state, SCENARIO_INCIDENT_ID);
  assert.deepEqual(compare(rec, h.afterK, ledgerIndex(rec).order.length, beam).compensations.map((t) => t.id), ["TX-C88214"]);
});

test("filters choose what is listed and summed; balances still come from the whole ledger", () => {
  const t = timeline(state, beam);
  assert.ok(t.points.every((p) => p.txn.sku === SKU && p.txn.zoneId === ZONE));
  for (const p of t.points) assert.equal(p.recorded, recordedAt(state, p.k, SKU, ZONE));
  assert.equal(t.opening, recordedAt(state, 0, SKU, ZONE));
  const rtm = timeline(state, { facility: "rtm", zone: null, sku: null });
  assert.ok(rtm.points.every((p) => p.txn.facilityId === "rtm"));
  assert.equal(rtm.points.at(-1)!.recorded, onHand(state, { facilityId: "rtm" }));
  assert.ok(pairsInScope(state, { facility: null, zone: null, sku: SKU }).every((p) => p.sku === SKU));
  // A selected boundary outside the filter keeps its exact value; stepping moves to the nearest listed posting.
  const other = k("TX-202019");
  assert.ok(!t.points.some((p) => p.k === other));
  assert.equal(snapshot(state, other, beam).rows[0]!.recorded, recordedAt(state, k("TX-88219"), SKU, ZONE));
  assert.equal(step(state, t, other, -1), k("TX-88219"));
  assert.equal(step(state, t, other, 1), n, "nothing later in scope: the latest state");
  assert.equal(step(state, t, 0, -1), 0);
  assert.ok(t.markers.some((m) => m.kind === "detected" && m.id === SCENARIO_INCIDENT_ID));
});

test("boundaries in URLs: valid specs resolve, malformed or unknown ones are rejected, incident links expand", () => {
  assert.equal(specOf(state, 0), "start");
  assert.equal(specOf(state, n), "latest");
  assert.equal(specOf(state, k("TX-88214")), "after:TX-88214");
  assert.equal(resolveBoundary(state, "after:TX-88214"), k("TX-88214"));
  assert.equal(resolveBoundary(state, "before:TX-88214"), k("TX-88214") - 1);
  assert.equal(resolveBoundary(state, "after:TX-C88214"), null, "a compensation not in this ledger");
  for (const bad of ["after:TX-99999999", "after:tx-88214", "during:TX-88214", "after:", "TX-88214", "<script>", "latest ", "k:12"]) assert.equal(parseBoundary(bad), null, bad);
  assert.equal(parseBoundary(["latest", "start"]), null);
  assert.equal(parseBoundary("before:TX-C88214"), "before:TX-C88214");
  const p = parseTimeMachineParams({ incident: SCENARIO_INCIDENT_ID });
  assert.equal(p.at, "after:TX-88214");
  assert.equal(p.vs, "before:TX-88214");
  assert.deepEqual(p.scope, beam);
  const q = parseTimeMachineParams({ at: "start", facility: "nyc", zone: "RCV", sku: "SKU-0", incident: "INC-0" });
  assert.deepEqual(q, { at: "start", vs: null, scope: ALL, incident: null });
  assert.equal(parseWorldHistory({ at: "after:TX-88214" }), "after:TX-88214");
  assert.equal(parseWorldHistory({ at: "after:TX-1" }), null);
});

test("historical warehouse view: the ledger cut at the boundary, read by the existing selectors", () => {
  const before = k("TX-88214") - 1;
  const hs = historicalState(state, before);
  assert.equal(hs.transactions.length, before);
  assert.equal(hs.now, boundaryTime(state, before));
  assert.equal(onHand(hs, { sku: SKU, zoneId: ZONE }), recordedAt(state, before, SKU, ZONE));
  assert.equal(hs.incidents.find((i) => i.id === SCENARIO_INCIDENT_ID), undefined, "not yet detected, so no incident outline");
  const detected = historicalState(state, incidentHistory(state, SCENARIO_INCIDENT_ID)!.detectedK);
  assert.equal(incidentStatus(detected, detected.incidents.find((i) => i.id === SCENARIO_INCIDENT_ID)!), "open");
  const fill = locationFill(hs, undefined, state);
  assert.ok(Object.values(fill).every((v) => v >= 0 && v <= 1));
  const row = inspect(hs, "rtm-sto-b:R2", eventClips(hs), "2026-11-30T00:00:00.000Z")!;
  assert.equal(row.skus[0]!.units, recordedAt(state, before, SKU, ZONE));
  assert.ok(row.transactions.every((x) => x.txn.at <= hs.now));
  assert.equal(eventClips(historicalState(state, k("TX-88190") - 1)).some((c) => c.eventId === "TX-88190"), false, "no replay of a delivery that has not happened");
  assert.equal(historicalState(state, before), hs, "cached per boundary");
  const latest = historicalState(state, n);
  assert.equal(onHand(latest, {}), onHand(state, {}));
  assert.equal(latest.incidents.length, state.incidents.length);
});

test("read-only: reconstruction, playback stepping and historical views never change the ledger or the stored session", () => {
  let s = sessionReducer(INITIAL_SESSION, { type: "preview", incidentId: SCENARIO_INCIDENT_ID });
  s = sessionReducer(s, { type: "approve", incidentId: SCENARIO_INCIDENT_ID });
  const live = materialize(s.data);
  const frozen = JSON.stringify(live);
  const stored = JSON.stringify(s.data);
  const t = timeline(live, ALL);
  // Play every posting from the start, as the playback control does.
  for (let kk = 0, guard = 0; kk < ledgerIndex(live).order.length && guard < 5000; guard++) {
    kk = step(live, t, kk, 1);
    if (guard % 97 === 0) {
      snapshot(live, kk, ALL);
      historicalState(live, kk);
      compare(live, 0, kk, beam);
    }
  }
  incidentHistory(live, SCENARIO_INCIDENT_ID);
  proposedAt(state, k("TX-88214"), SCENARIO_INCIDENT_ID);
  assert.equal(JSON.stringify(live), frozen, "the live ledger is untouched");
  assert.equal(JSON.stringify(s.data), stored, "the stored session (approved recoveries) is untouched");
  assert.equal(live.transactions.length, state.transactions.length + 1);
  assert.equal(onHand(live, { sku: SKU, zoneId: ZONE }), onHand(state, { sku: SKU, zoneId: ZONE }) + 86);
});

test("cross-workspace: a stock location opens its own history; a recorded time maps to the first boundary that includes it", () => {
  assert.deepEqual(objectHistory(state, "rtm-sto-b:R2"), { facility: "rtm", zone: "STO-B", sku: SKU });
  assert.deepEqual(objectHistory(state, "rtm-sto-b:R2:B4"), { facility: "rtm", zone: "STO-B", sku: SKU });
  assert.deepEqual(objectHistory(state, "rtm-pck:R1"), { facility: "rtm", zone: "PCK" }, "two SKUs: the zone");
  assert.deepEqual(objectHistory(state, "rtm-sto-a"), { facility: "rtm", zone: "STO-A" });
  assert.equal(objectHistory(state, "rtm-rcv"), null, "an activity area holds no stock");
  assert.equal(objectHistory(state, "rtm-sto-b:R4"), null, "an unassigned row");
  for (const at of ["2026-11-30T14:13:20.000Z", "2026-11-30T14:30:00.000Z", "2026-11-05T17:13:00.000Z", state.windowStart, state.now]) {
    let brute = 0;
    while (brute < n && !happenedBy(state, brute, at)) brute++;
    assert.equal(firstBoundaryWith(state, at), brute, at);
  }
  assert.equal(incidentHistory(state, SCENARIO_INCIDENT_ID)!.detectedK, firstBoundaryWith(state, "2026-11-30T14:13:20.000Z"));
  const p = parseTimeMachineParams({ at: "before:TX-88214", vs: "latest", facility: "rtm", zone: "STO-B", sku: SKU });
  assert.equal(resolveBoundary(state, p.at!), k("TX-88213"), "the Transactions 'State before' link");
});

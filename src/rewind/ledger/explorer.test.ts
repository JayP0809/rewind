import { test } from "node:test";
import assert from "node:assert/strict";
import { createDemoState, SCENARIO_INCIDENT_ID } from "../model/fixtures.ts";
import { applyRecovery, correctedOnHand, onHand, previewRecovery } from "../model/engine.ts";
import { sessionReducer, INITIAL_SESSION, materialize } from "../session/session.ts";
import { parseTransactionParams } from "../session/params.ts";
import { incidentObjects } from "../spatial/objects.ts";
import {
  DEFAULT_QUERY,
  PAGE_SIZE,
  balanceAround,
  flaggedTxn,
  hasFilters,
  incidentObservations,
  inspectTransaction,
  integrityIndex,
  objectQuery,
  pageOf,
  queryParams,
  searchTransactions,
  type TxnQuery,
} from "./explorer.ts";

const state = createDemoState();
const q = (o: Partial<TxnQuery>): TxnQuery => ({ ...DEFAULT_QUERY, ...o });
const freeze = (s: unknown) => JSON.stringify(s);

test("search: id, SKU, product, facility, zone and document all find postings, terms combine", () => {
  assert.deepEqual(searchTransactions(state, q({ q: "TX-88214" })).rows.map((t) => t.id), ["TX-88214"]);
  const bySku = searchTransactions(state, q({ q: "sku-20193" })).rows;
  assert.ok(bySku.length > 10 && bySku.every((t) => t.sku === "SKU-20193"));
  const byProduct = searchTransactions(state, q({ q: "pallet rack beam" })).rows;
  assert.deepEqual(new Set(byProduct.map((t) => t.sku)), new Set(["SKU-20193"]));
  const byCity = searchTransactions(state, q({ q: "dallas" })).rows;
  assert.ok(byCity.length > 0 && byCity.every((t) => t.facilityId === "rtm"));
  const byZone = searchTransactions(state, q({ q: "aisle b dallas beam" })).rows;
  assert.ok(byZone.some((t) => t.id === "TX-88214") && byZone.every((t) => t.sku === "SKU-20193" && t.facilityId === "rtm"));
  assert.deepEqual(searchTransactions(state, q({ q: "ADJ-8821" })).rows.map((t) => t.id).sort(), ["TX-88213", "TX-88214"]);
  const none = searchTransactions(state, q({ q: "no such thing" }));
  assert.equal(none.rows.length, 0);
  assert.equal(none.pageRows.length, 0);
  assert.equal(none.pages, 1);
});

test("filters: type, integrity, facility, zone (posted to or handled at) and an inclusive UTC time range", () => {
  const adj = searchTransactions(state, q({ type: "adjustment" })).rows;
  assert.deepEqual(adj.map((t) => t.id).sort(), ["TX-88213", "TX-88214"]);
  assert.deepEqual(searchTransactions(state, q({ integrity: "flagged" })).rows.map((t) => t.id), ["TX-88214"]);
  assert.deepEqual(searchTransactions(state, q({ integrity: "neutralized" })).rows.map((t) => t.id).sort(), ["TX-61403", "TX-79121"]);
  assert.deepEqual(searchTransactions(state, q({ integrity: "compensation" })).rows.map((t) => t.id).sort(), ["TX-C61403", "TX-C79121"]);
  const den = searchTransactions(state, q({ facility: "den" })).rows;
  assert.ok(den.length > 0 && den.every((t) => t.facilityId === "den"));
  const stoB = searchTransactions(state, q({ facility: "rtm", zone: "STO-B" })).rows;
  assert.ok(stoB.length > 0 && stoB.every((t) => t.zoneId === "rtm-sto-b"));
  const rcv = searchTransactions(state, q({ facility: "rtm", zone: "RCV" })).rows;
  assert.ok(rcv.length > 0 && rcv.every((t) => t.stationId === "rtm-rcv"), "activity areas list the postings handled there");
  const window = searchTransactions(state, q({ from: "2026-11-30T14:04", to: "2026-11-30T14:05" })).rows;
  assert.deepEqual(window.map((t) => t.id).sort(), ["TX-88213", "TX-88214"]);
  const reversed = searchTransactions(state, q({ from: "2026-11-30T15:00", to: "2026-11-01T00:00" }));
  assert.equal(reversed.invalidRange, true);
  assert.equal(reversed.rows.length, 0);
  assert.equal(hasFilters(DEFAULT_QUERY), false);
  assert.equal(hasFilters(q({ sort: "oldest", page: 3 })), false, "sorting and paging are not filters");
  assert.equal(hasFilters(q({ zone: "STO-B" })), true);
});

test("counts and summary derive from the matching rows; every posting is reachable through pages", () => {
  const all = searchTransactions(state, DEFAULT_QUERY);
  assert.equal(all.ledgerTotal, state.transactions.length);
  assert.equal(all.rows.length, state.transactions.length);
  assert.equal(all.pages, Math.ceil(state.transactions.length / PAGE_SIZE));
  assert.equal(all.summary.net, state.transactions.reduce((a, t) => a + t.qty, 0));
  assert.equal(Object.values(all.summary.byType).reduce((a, b) => a + b, 0), all.rows.length);
  assert.equal(all.summary.byIntegrity.flagged, 1);
  const last = searchTransactions(state, q({ page: 999 }));
  assert.equal(last.page, last.pages, "page clamps to the last page");
  assert.ok(last.pageRows.length > 0 && last.pageRows.length <= PAGE_SIZE);
  assert.equal(pageOf(all, all.rows[PAGE_SIZE]!.id), 2);
  assert.equal(pageOf(searchTransactions(state, q({ facility: "den" })), "TX-88214"), null);
});

test("sorting: newest, oldest, largest effect and id, with ledger order breaking same-minute ties", () => {
  const newest = searchTransactions(state, DEFAULT_QUERY).rows;
  for (let i = 1; i < newest.length; i++) assert.ok(newest[i - 1]!.at >= newest[i]!.at);
  const oldest = searchTransactions(state, q({ sort: "oldest" })).rows;
  for (let i = 1; i < oldest.length; i++) assert.ok(oldest[i - 1]!.at <= oldest[i]!.at);
  const tie = oldest.findIndex((t) => t.id === "TX-200293");
  assert.equal(oldest[tie + 1]!.id, "TX-200294");
  const effect = searchTransactions(state, q({ sort: "effect" })).rows;
  for (let i = 1; i < effect.length; i++) assert.ok(Math.abs(effect[i - 1]!.qty) >= Math.abs(effect[i]!.qty));
  const ids = searchTransactions(state, q({ sort: "id" })).rows.map((t) => t.id);
  assert.deepEqual(ids, [...ids].sort());
});

test("URL parameters: valid values round-trip, malformed or unknown values are dropped, never echoed", () => {
  const query = q({ q: "SKU-20193", type: "sale", integrity: "none", facility: "rtm", zone: "STO-B", from: "2026-11-30T00:00", to: "2026-11-30T15:00", sort: "oldest", page: 2 });
  const back = parseTransactionParams(queryParams(query, "TX-88214"));
  assert.deepEqual(back.query, query);
  assert.equal(back.txn, "TX-88214");
  const bad = parseTransactionParams({
    q: "<script>alert(1)</script>",
    type: "refund",
    integrity: "verified",
    facility: "nyc",
    zone: "ROOF",
    from: "2026-13-45T99:99",
    to: "yesterday",
    sort: "random",
    page: "-3",
    txn: "TX-99999999",
  });
  assert.deepEqual(bad.query, DEFAULT_QUERY);
  assert.equal(bad.txn, null);
  assert.equal(parseTransactionParams({ txn: "tx-88214" }).txn, null, "ids are case sensitive");
  assert.equal(parseTransactionParams({ txn: ["TX-88214", "TX-88213"] }).txn, null, "repeated parameters are rejected");
  assert.equal(parseTransactionParams({ txn: "TX-C88214" }).txn, "TX-C88214", "a compensation the engine can post is a valid link");
  assert.deepEqual(queryParams(DEFAULT_QUERY, null), {});
});

test("selection: unknown, malformed and future ids inspect to null; a session compensation exists only after approval", () => {
  assert.equal(inspectTransaction(state, "TX-0"), null);
  assert.equal(inspectTransaction(state, "SKU-20193"), null);
  assert.equal(inspectTransaction(state, "TX-C88214"), null);
  const recovered = applyRecovery(state, SCENARIO_INCIDENT_ID);
  const comp = inspectTransaction(recovered, "TX-C88214")!;
  assert.equal(comp.integrity.status, "compensation");
  assert.equal(comp.provenance.origin, "session");
  const future = { ...state, now: "2026-11-30T14:00:00.000Z" };
  assert.equal(inspectTransaction(future, "TX-88214"), null, "postings after the clock have not happened yet");
});

test("inventory effect: before plus the signed quantity is after, chained in ledger order and ending at the ledger now", () => {
  const stream = state.transactions.filter((t) => t.sku === "SKU-20193" && t.zoneId === "rtm-sto-b");
  let prev: number | null = null;
  for (const t of stream) {
    const b = balanceAround(state, t.id);
    assert.ok(b.reconstructable);
    assert.equal(b.after, b.before + t.qty);
    if (prev !== null) assert.equal(b.before, prev, `${t.id} starts where the previous posting ended`);
    prev = b.after;
  }
  assert.equal(prev, onHand(state, { sku: "SKU-20193", zoneId: "rtm-sto-b" }));
  // Same-minute postings are separated by ledger order, not collapsed.
  const a = balanceAround(state, "TX-200293");
  const b = balanceAround(state, "TX-200294");
  assert.ok(a.reconstructable && b.reconstructable);
  if (state.transactions.find((t) => t.id === "TX-200294")!.sku === state.transactions.find((t) => t.id === "TX-200293")!.sku) assert.equal(b.before, a.after);
  // No opening balance for the SKU in that zone: unavailable with the reason, never a guess or a zero.
  const den = balanceAround(state, "TX-61402");
  assert.equal(den.reconstructable, false);
  assert.match(den.reconstructable ? "" : den.reason, /No starting quantity \(opening balance\)/);
});

test("historical reconstruction: recorded after stays as posted; corrected after counts the later compensation", () => {
  const before = balanceAround(state, "TX-88214");
  assert.ok(before.reconstructable);
  assert.equal(before.correctedAfter, before.after, "no compensation yet");
  const recovered = applyRecovery(state, SCENARIO_INCIDENT_ID);
  const after = balanceAround(recovered, "TX-88214");
  assert.ok(after.reconstructable);
  assert.equal(after.after, before.after, "history is not rewritten");
  assert.equal(after.correctedAfter, before.after + 86);
  assert.equal(after.correctedAfter, correctedOnHand(recovered, { sku: "SKU-20193", zoneId: "rtm-sto-b", at: "2026-11-30T14:05:03.000Z" }));
  assert.equal(after.now, before.now + 86);
});

test("physical observations stay separate from ledger balances and a compensation never changes them", () => {
  const d = inspectTransaction(state, "TX-88214")!;
  assert.ok(d.observations.available);
  const recount = d.observations.after!;
  assert.equal(recount.countId, "CC-rtm-sto-b-30b");
  assert.equal(recount.variance, 86);
  assert.ok(d.balance.reconstructable);
  assert.notEqual(recount.quantity, d.balance.now, "the observation is not the ledger");
  const r = inspectTransaction(applyRecovery(state, SCENARIO_INCIDENT_ID), "TX-88214")!;
  assert.ok(r.observations.available && r.balance.reconstructable);
  assert.deepEqual(r.observations.after, recount);
  assert.equal(r.balance.now, recount.quantity - (onHand(state, { sku: "SKU-20193", zoneId: "rtm-sto-b" }) - onHand(state, { sku: "SKU-20193", zoneId: "rtm-sto-b", at: recount.at })), "the corrected ledger reconciles with what was observed");
  const outside = inspectTransaction(state, "TX-79121")!;
  assert.equal(outside.observations.available, false, "no SKU observations outside the Dallas hub");
  // The investigation shows the observations behind the incident.
  const inv = incidentObservations(state, SCENARIO_INCIDENT_ID);
  assert.ok(inv.available && inv.after?.variance === 86 && inv.items.every((o) => o.sku === "SKU-20193"));
  assert.equal(incidentObservations(state, "INC-4436").available, false);
});

test("compensation associations: open proposal, neutralized duplicate, the compensation itself, preserved later posting, none", () => {
  const dup = inspectTransaction(state, "TX-88214")!;
  assert.equal(dup.integrity.status, "flagged");
  assert.equal(dup.incident?.role, "duplicate");
  assert.equal(dup.compensation.kind, "open");
  if (dup.compensation.kind === "open") assert.deepEqual(dup.compensation.proposed, previewRecovery(state, SCENARIO_INCIDENT_ID).compensation);
  assert.ok(!state.transactions.some((t) => t.id === "TX-C88214"), "a proposal is not posted");
  const orig = inspectTransaction(state, "TX-88213")!;
  assert.equal(orig.incident?.role, "original");
  assert.equal(orig.compensation.kind, "none");
  const later = inspectTransaction(state, "TX-88219")!;
  assert.equal(later.incident?.role, "later");
  assert.equal(later.compensation.kind, "preserved");
  assert.match(later.incident!.relation, /independent/);
  const neutral = inspectTransaction(state, "TX-61403")!;
  assert.equal(neutral.integrity.status, "neutralized");
  assert.ok(neutral.compensation.kind === "neutralized" && neutral.compensation.by.id === "TX-C61403");
  const comp = inspectTransaction(state, "TX-C61403")!;
  assert.ok(comp.compensation.kind === "is-compensation" && comp.compensation.of?.id === "TX-61403");
  assert.equal(comp.provenance.origin, "scenario");
  const plain = inspectTransaction(state, state.transactions.find((t) => t.type === "sale" && t.facilityId === "col")!.id)!;
  assert.equal(plain.integrity.status, "none");
  assert.equal(plain.incident, null);
  assert.equal(plain.compensation.kind, "none");
  assert.equal(plain.provenance.origin, "generated");
});

test("chronology: neighbouring postings of the same SKU and zone, with the recount and detection interleaved in time", () => {
  const d = inspectTransaction(state, "TX-88214")!;
  const postings = d.chronology.filter((c) => c.kind === "posting");
  assert.equal(postings.filter((c) => c.current).length, 1);
  assert.ok(postings.length <= 9);
  for (let i = 1; i < d.chronology.length; i++) assert.ok(d.chronology[i - 1]!.at <= d.chronology[i]!.at);
  assert.ok(d.chronology.some((c) => c.kind === "detected" && c.id === SCENARIO_INCIDENT_ID));
  for (const c of postings) assert.ok(state.transactions.some((t) => t.id === c.txnId && t.sku === "SKU-20193" && t.zoneId === "rtm-sto-b"));
});

test("cross-workspace: a rack, bay or incident leads to its postings; a posting leads to its rack row", () => {
  const dup = inspectTransaction(state, "TX-88214")!;
  assert.equal(dup.locate, "rtm-sto-b:R2");
  for (const id of incidentObjects(state, SCENARIO_INCIDENT_ID).filter((x) => !x.includes("SKU"))) assert.ok(dup.objects.includes(id), id);
  assert.deepEqual(objectQuery(state, "rtm-sto-b:R2"), { facility: "rtm", zone: "STO-B", q: "SKU-20193" });
  assert.deepEqual(objectQuery(state, "rtm-sto-b:R2:B5"), { facility: "rtm", zone: "STO-B", q: "SKU-20193" });
  assert.deepEqual(objectQuery(state, "rtm-pck:R1"), { facility: "rtm", zone: "PCK" }, "a row with two SKUs lists its zone");
  assert.equal(objectQuery(state, "rtm-sto-b:R4"), null, "an unassigned row has no postings");
  assert.deepEqual(objectQuery(state, "rtm-sto-b"), { facility: "rtm", zone: "STO-B" });
  assert.deepEqual(objectQuery(state, "vehicle:TX-88190"), { q: "TX-88190" });
  assert.equal(objectQuery(state, "nowhere"), null);
  const rowQuery = searchTransactions(state, q(objectQuery(state, "rtm-sto-b:R2")!)).rows;
  assert.ok(rowQuery.some((t) => t.id === flaggedTxn(state, SCENARIO_INCIDENT_ID)));
  const remote = inspectTransaction(state, "TX-79121")!;
  assert.equal(remote.locate, null, "no warehouse model outside the Dallas hub");
  assert.deepEqual(remote.objects, []);
});

test("read-only inspection and recovery integrity through the session", () => {
  const snapshot = freeze(state);
  searchTransactions(state, q({ q: "beam", sort: "effect" }));
  for (const t of state.transactions.slice(-60)) inspectTransaction(state, t.id);
  integrityIndex(state);
  assert.equal(freeze(state), snapshot, "browsing and inspecting never change the ledger");

  // Approval needs a preview first and posts exactly one compensation; originals and later postings stay.
  let s = sessionReducer(INITIAL_SESSION, { type: "approve", incidentId: SCENARIO_INCIDENT_ID });
  assert.equal(s.data.recoveries.length, 0);
  s = sessionReducer(s, { type: "preview", incidentId: SCENARIO_INCIDENT_ID });
  s = sessionReducer(s, { type: "approve", incidentId: SCENARIO_INCIDENT_ID });
  s = sessionReducer(s, { type: "approve", incidentId: SCENARIO_INCIDENT_ID });
  const live = materialize(s.data);
  assert.equal(live.transactions.length, state.transactions.length + 1);
  for (const t of state.transactions) assert.deepEqual(live.transactions.find((x) => x.id === t.id), t);
  const idx = integrityIndex(live);
  assert.equal(searchTransactions(live, q({ integrity: "flagged" }), idx).rows.length, 0);
  assert.deepEqual(searchTransactions(live, q({ q: "TX-C88214" }), idx).rows.map((t) => t.id), ["TX-C88214"]);
  assert.equal(inspectTransaction(live, "TX-88214", idx)!.integrity.status, "neutralized");
  assert.equal(inspectTransaction(live, "TX-88219", idx)!.compensation.kind, "preserved");
  // Reset returns to the seeded ledger.
  assert.equal(materialize(sessionReducer(s, { type: "reset" }).data).transactions.length, state.transactions.length);
});

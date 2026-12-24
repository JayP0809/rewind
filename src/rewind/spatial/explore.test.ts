import { test } from "node:test";
import assert from "node:assert/strict";
import { createDemoState } from "../model/fixtures.ts";
import { applyRecovery, correctedOnHand, onHand } from "../model/engine.ts";
import { eventClips } from "../activity/activity.ts";
import { BASE_STATE, materialize } from "../session/session.ts";
import { parseWorldObject, parseWorldParams } from "../session/params.ts";
import { MIN_FRAMES, summarizeFrames } from "../../lib/frame-stats.ts";
import { EYE, isValidCamera, exteriorView, interiorView } from "./camera.ts";
import {
  allObjects,
  bayAtX,
  bayId,
  bayObject,
  cyclePick,
  inspect,
  isKnownObject,
  locationFill,
  observations,
  parentOf,
  parseBayId,
  resolveObject,
  siblings,
  slotSpans,
  spanAt,
} from "./objects.ts";

const state = createDemoState();
const zones = state.zones.filter((z) => z.facilityId === "rtm");
const clips = eventClips(state);
const TODAY = "2026-11-30T00:00:00.000Z";

test("bays: ids, rectangles, parents and strict validation", () => {
  assert.deepEqual(parseBayId("rtm-sto-b:R2:B3"), { id: "rtm-sto-b:R2:B3", zoneId: "rtm-sto-b", row: 2, bay: 3, rowId: "rtm-sto-b:R2" });
  assert.equal(parseBayId("rtm-sto-b:R2"), null);
  const bay = bayObject(zones, "rtm-sto-b:R2:B3")!;
  const row = allObjects(zones, clips).find((o) => o.id === "rtm-sto-b:R2")!;
  assert.equal(bay.kind, "bay");
  assert.equal(bay.code, "STO-B-R2-B3");
  assert.ok(bay.rect.x0 >= row.rect.x0 && bay.rect.x1 <= row.rect.x1 && bay.rect.z0 === row.rect.z0);
  // Eight bays tile the row without gaps or overlaps.
  const rects = Array.from({ length: 8 }, (_, i) => bayObject(zones, bayId("rtm-sto-b:R2", i + 1))!.rect);
  for (let i = 1; i < 8; i++) assert.ok(Math.abs(rects[i]!.x0 - rects[i - 1]!.x1) < 1e-9);
  // Out of range or unknown bays and rows do not resolve.
  for (const bad of ["rtm-sto-b:R2:B9", "rtm-sto-b:R5:B1", "rtm-sto-b:R2:B0", "rtm-rcv:R1:B1", "nope:R1:B1"]) assert.equal(bayObject(zones, bad), null, bad);
  assert.equal(parentOf(zones, clips, "rtm-sto-b:R2:B3"), "rtm-sto-b:R2");
  assert.equal(parentOf(zones, clips, "rtm-sto-b:R2"), "rtm-sto-b");
  assert.equal(parentOf(zones, clips, "rtm-sto-b"), null);
  // A plan x coordinate maps back to its bay.
  for (let n = 1; n <= 8; n++) assert.equal(bayAtX(zones, "rtm-sto-b:R2", (bayObject(zones, bayId("rtm-sto-b:R2", n))!.rect.x0 + bayObject(zones, bayId("rtm-sto-b:R2", n))!.rect.x1) / 2), n);
  assert.equal(bayAtX(zones, "rtm-sto-b:R2", -100), null);
  assert.ok(isKnownObject(zones, clips, "rtm-sto-b:R2:B8") && !isKnownObject(zones, clips, "rtm-sto-b:R2:B8x"));
});

test("bay inspection keeps the inventory scope honest: SKU totals are shared, never split across bays", () => {
  const bay = inspect(state, "rtm-sto-b:R2:B4", clips, TODAY)!;
  const row = inspect(state, "rtm-sto-b:R2", clips, TODAY)!;
  assert.equal(bay.facts.find((f) => f.label === "Units in this bay"), undefined, "no per-bay quantity exists, so none is drawn");
  assert.equal(bay.skus[0]!.units, row.skus[0]!.units, "the bay shows the SKU total, the same figure as its row");
  assert.ok(bay.affected && row.affected, "an open incident touches the row and its bays");
  assert.ok(bay.incidents.some((i) => i.id === "INC-4471"));
  // A bay in an unassigned row says so, shows no stock and is not affected.
  const empty = inspect(state, "rtm-sto-b:R4:B2", clips, TODAY)!;
  assert.equal(empty.skus.length, 0);
  assert.equal(empty.transactions.length, 0);
  assert.ok(!empty.affected);
  assert.match(empty.significance, /no product assigned/);
  // A pick-face row shared by two SKUs assigns each bay to the right one.
  const pr1 = zones.find((z) => z.id === "rtm-pck")!;
  assert.equal(spanAt(zones, parseBayId("rtm-pck:R1:B3")!)!.sku, "SKU-10432");
  assert.equal(spanAt(zones, parseBayId("rtm-pck:R1:B9")!)!.sku, "SKU-88021");
  assert.equal(pr1.kind, "picking");
});

test("physical observations: split from the existing counts, summing to them, never changed by a correction", () => {
  const obs = observations(state);
  assert.ok(obs.length >= 6);
  for (const c of state.counts.filter((x) => x.facilityId === "rtm")) {
    const mine = obs.filter((o) => o.countId === c.id);
    assert.equal(mine.reduce((a, o) => a + o.quantity, 0), c.countedUnits, `${c.id} observations sum to the count`);
  }
  const incident = obs.find((o) => o.incidentId === "INC-4471")!;
  assert.equal(incident.sku, "SKU-20193");
  assert.equal(incident.variance, 86);
  assert.equal(incident.quantity, incident.ledgerAtCount + 86);
  assert.equal(obs.filter((o) => o.variance !== 0).length, 1, "only the incident SKU differs from the ledger");
  assert.match(incident.id, /^OBS-CC-rtm-sto-b-30b-SKU-20193$/);
  // After the compensation the ledger moves to the observation; the observation stays where it was recorded.
  const recovered = applyRecovery(state, "INC-4471");
  const after = observations(recovered).find((o) => o.id === incident.id)!;
  assert.deepEqual(after, incident);
  assert.equal(onHand(recovered, { sku: "SKU-20193", zoneId: "rtm-sto-b" }), incident.quantity, "the corrected ledger now equals what was physically observed");
  assert.equal(correctedOnHand(state, { sku: "SKU-20193", zoneId: "rtm-sto-b", at: incident.at }) >= incident.ledgerAtCount, true);
  // Observations are not ledger rows: the state has no observation field and applying one cannot change it.
  assert.ok(!("observations" in state));
  // A count with an unexplained residual yields nothing rather than an invented split.
  const odd = { ...state, counts: state.counts.map((c) => (c.zoneId === "rtm-sto-a" ? { ...c, countedUnits: c.countedUnits + 5 } : c)) };
  assert.equal(observations(odd).filter((o) => o.zoneId === "rtm-sto-a").length, 0);
  // Inspection shows observations beside, not instead of, ledger stock.
  const row = inspect(state, "rtm-sto-b:R2", clips, TODAY)!;
  assert.equal(row.observations.length, 1);
  assert.equal(row.observations[0]!.id, incident.id);
  assert.equal(inspect(state, "rtm-sto-b", clips, TODAY)!.observations.length, 3);
  assert.equal(inspect(state, "rtm-rcv", clips, TODAY)!.observations.length, 0);
});

test("cross-view identity: every view derives the same inspection from the same state", () => {
  // The command center, the digital twin and the 2D plan all call inspect(state, id): same inputs, same output.
  const ids = ["rtm-sto-b", "rtm-sto-b:R2", "rtm-sto-b:R2:B4", "dock:D3", "equip:conveyor", "vehicle:TX-88190"];
  for (const id of ids) {
    assert.deepEqual(inspect(state, id, clips, TODAY), inspect(createDemoState(), id, eventClips(createDemoState()), TODAY), id);
    assert.ok(resolveObject(zones, clips, id), id);
  }
  // A recovery made in one view reaches every view through the shared state.
  const recovered = materialize({ ...BASE_STATE_DATA(), recoveries: [{ incidentId: "INC-4471", approvedBy: "Demo operator" }] });
  assert.equal(inspect(recovered, "rtm-sto-b:R2:B4", clips, TODAY)!.skus[0]!.units, 441);
  assert.equal(inspect(recovered, "rtm-sto-b:R2", clips, TODAY)!.affected, false);
  assert.ok(BASE_STATE.transactions.length < recovered.transactions.length);
});
function BASE_STATE_DATA() {
  return { version: 1 as const, seed: 20193, recoveries: [] as { incidentId: string; approvedBy: string }[] };
}

test("route parameters: objects are accepted only when they exist, and the old parameters are unchanged", () => {
  assert.equal(parseWorldObject({ object: "rtm-sto-b:R2" }), "rtm-sto-b:R2");
  assert.equal(parseWorldObject({ object: "rtm-sto-b:R2:B3" }), "rtm-sto-b:R2:B3");
  assert.equal(parseWorldObject({ object: "dock:D3" }), "dock:D3");
  assert.equal(parseWorldObject({ object: "vehicle:TX-88219" }), "vehicle:TX-88219");
  for (const bad of ["rtm-sto-b:R9", "<script>", "den-sto-a", "rtm-sto-b:R2:B99", "x".repeat(60)]) assert.equal(parseWorldObject({ object: bad }), null, bad);
  assert.equal(parseWorldObject({}), null);
  assert.equal(parseWorldObject({ object: ["dock:D3", "x"] }), null);
  assert.deepEqual(parseWorldParams({ view: "twin", zone: "rtm-sto-b" }), { view: "twin", zone: "rtm-sto-b" });
});

test("selection helpers: neighbours, cycling through overlapping objects, and valid camera views for bays", () => {
  assert.deepEqual(siblings(zones, clips, "rtm-sto-b:R2:B1"), { prev: null, next: "rtm-sto-b:R2:B2" });
  assert.deepEqual(siblings(zones, clips, "rtm-sto-b:R2:B8"), { prev: "rtm-sto-b:R2:B7", next: null });
  assert.deepEqual(siblings(zones, clips, "rtm-sto-b:R2"), { prev: "rtm-sto-b:R1", next: "rtm-sto-b:R3" });
  assert.deepEqual(siblings(zones, clips, "dock:D1"), { prev: null, next: "dock:D2" });
  assert.deepEqual(siblings(zones, clips, "rtm-sto-b"), { prev: null, next: null });
  assert.deepEqual(siblings(zones, clips, "nope"), { prev: null, next: null });
  // A click takes the nearest object; clicking the same spot again moves to the one behind it, wrapping.
  assert.equal(cyclePick([], null, false), null);
  assert.equal(cyclePick(["a", "b", "c"], null, false), "a");
  assert.equal(cyclePick(["a", "b", "c"], "a", false), "a");
  assert.equal(cyclePick(["a", "b", "c"], "a", true), "b");
  assert.equal(cyclePick(["a", "b", "c"], "c", true), "a");
  assert.equal(cyclePick(["a", "b"], "x", true), "a");
  assert.equal(cyclePick(["rtm-sto-b:R2", "rtm-sto-b:R3"], "rtm-sto-b:R2:B4", true), "rtm-sto-b:R3", "a selected bay counts as its row");
  // Every bay has a valid exterior and eye-height interior view, and bay views stand back from the rack.
  for (const spans of [slotSpans(zones)]) assert.equal(spans.length, 8);
  for (let n = 1; n <= 8; n++) {
    const o = bayObject(zones, bayId("rtm-sto-b:R2", n))!;
    assert.ok(isValidCamera(exteriorView(zones, o, false).pos, { mode: "exterior", enclosure: false, zones }));
    const iv = interiorView(zones, o)!;
    assert.ok(isValidCamera(iv.pos, { mode: "interior", enclosure: false, zones }), `bay ${n}`);
    assert.equal(iv.pos.y, EYE);
    assert.ok(Math.hypot(iv.target.x - iv.pos.x, iv.target.z - iv.pos.z) >= 2, "not pressed against the rack");
  }
  const rowView = interiorView(zones, allObjects(zones, clips).find((o) => o.id === "rtm-sto-b:R2")!)!;
  assert.ok(Math.hypot(rowView.target.x - rowView.pos.x, rowView.target.z - rowView.pos.z) >= 7, "row views start at the aisle end and look along it");
});

test("historical views stay read-only: reading an earlier moment never changes the ledger or observations", () => {
  const frozen = JSON.stringify(state);
  const early = locationFill(state, "2026-11-29T00:00:00.000Z");
  const now = locationFill(state);
  assert.notDeepEqual(early, now, "an earlier moment reads differently");
  inspect(state, "rtm-sto-b:R2:B4", clips, TODAY);
  observations(state);
  assert.equal(JSON.stringify(state), frozen);
  assert.equal(JSON.stringify(createDemoState()), frozen, "and the seed is unchanged");
});

test("frame statistics: only a visible, focused run with enough frames counts as a measurement", () => {
  const steady = Array.from({ length: 300 }, (_, i) => 16.7 + (i % 7) * 0.1);
  const ok = summarizeFrames({ deltas: steady, cpu: steady.map(() => 3), hidden: false, unfocused: false });
  assert.ok(ok.valid && ok.reason === null);
  assert.ok(Math.abs(ok.fps - 1000 / ok.frameMs.median) < 0.1);
  assert.ok(ok.frameMs.median <= ok.frameMs.p95 && ok.frameMs.p95 <= ok.frameMs.p99 && ok.frameMs.p99 <= ok.frameMs.max);
  assert.match(ok.caution ?? "", /60 Hz/);
  const hidden = summarizeFrames({ deltas: steady, cpu: [], hidden: true, unfocused: false });
  assert.ok(!hidden.valid && /hidden/.test(hidden.reason!));
  const unfocused = summarizeFrames({ deltas: steady, cpu: [], hidden: false, unfocused: true });
  assert.ok(!unfocused.valid && /focus/.test(unfocused.reason!));
  const few = summarizeFrames({ deltas: steady.slice(0, MIN_FRAMES - 1), cpu: [], hidden: false, unfocused: false });
  assert.ok(!few.valid && /Too few/.test(few.reason!));
  const locked = summarizeFrames({ deltas: Array.from({ length: 200 }, () => 33.3), cpu: [], hidden: false, unfocused: false });
  assert.match(locked.caution ?? "", /30 Hz/);
  const slow = summarizeFrames({ deltas: Array.from({ length: 100 }, (_, i) => (i === 99 ? 83.3 : 66.6)), cpu: [], hidden: false, unfocused: false });
  assert.equal(slow.frameMs.median, 66.6);
  assert.equal(slow.frameMs.max, 83.3);
  assert.equal(summarizeFrames({ deltas: [], cpu: [], hidden: false, unfocused: false }).fps, 0);
});

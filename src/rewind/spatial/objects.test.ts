import { test } from "node:test";
import assert from "node:assert/strict";
import { createDemoState } from "../model/fixtures.ts";
import { applyRecovery, incidentStatus, onHand } from "../model/engine.ts";
import { eventClips } from "../activity/activity.ts";
import { dockPositions, RACK, rackRows, zoneRect, overlaps } from "./layout.ts";
import { EYE, constrainCamera, exteriorView, interiorView, isValidCamera, standingPoint } from "./camera.ts";
import {
  EQUIPMENT,
  SLOTTING,
  allObjects,
  clipDock,
  dockId,
  incidentObjects,
  inspect,
  locationFill,
  rackId,
  rowsHolding,
  slotSpans,
  transactionObjects,
  validateSlotting,
  vehicleId,
  worldObjects,
  zoneOf,
} from "./objects.ts";

const state = createDemoState();
const zones = state.zones.filter((z) => z.facilityId === "rtm");
const clips = eventClips(state);
const TODAY = "2026-11-30T00:00:00.000Z";

test("seeded slotting matches the ledger: every stock SKU is slotted once, in its own zone, inside its rack", () => {
  assert.deepEqual(validateSlotting(state), []);
  assert.equal(SLOTTING.length, 8);
  // Span totals equal the zone ledger totals (rows are derived, never independent inventory).
  for (const z of zones.filter((x) => x.holdsStock)) {
    const sum = slotSpans(zones).filter((s) => s.zoneId === z.id).reduce((a, s) => a + onHand(state, { sku: s.sku, zoneId: z.id }), 0);
    assert.equal(sum, onHand(state, { zoneId: z.id }), z.id);
  }
  // The scenario SKU sits where the incident is.
  assert.deepEqual(rowsHolding(zones, "SKU-20193"), ["rtm-sto-b:R2"]);
  // Validation catches a broken table.
  const broken = { ...state, openingStock: state.openingStock.filter((l) => l.sku !== "SKU-20193") };
  assert.ok(validateSlotting(broken).some((p) => p.includes("SKU-20193")));
});

test("objects: stable unique ids, footprints inside the building, no decorative objects", () => {
  const objs = allObjects(zones, clips);
  assert.equal(new Set(objs.map((o) => o.id)).size, objs.length);
  const kinds = new Set(objs.map((o) => o.kind));
  assert.deepEqual([...kinds].sort(), ["dock", "equipment", "rack", "vehicle", "zone"]);
  assert.equal(objs.filter((o) => o.kind === "dock").length, 8);
  assert.equal(objs.filter((o) => o.kind === "rack").length, 4 + 4 + 2);
  assert.equal(objs.filter((o) => o.kind === "vehicle").length, clips.length);
  for (const o of worldObjects(zones).filter((x) => x.kind === "rack")) {
    const z = zones.find((x) => x.id === o.zoneId)!;
    assert.ok(o.rect.x0 >= zoneRect(z).x0 && o.rect.x1 <= zoneRect(z).x1, `${o.id} inside its zone`);
  }
  // Rack rows match the shared rack layout exactly.
  const sb = zones.find((z) => z.id === "rtm-sto-b")!;
  assert.deepEqual(rackRows(sb).map((r) => [r.x0, r.z0]), worldObjects(zones).filter((o) => o.zoneId === sb.id && o.kind === "rack").map((o) => [o.rect.x0, o.rect.z0]));
  assert.equal(RACK.storage.rows, 4);
  assert.equal(zoneOf(objs, "rtm-sto-b:R2"), "rtm-sto-b");
  assert.equal(zoneOf(objs, "nope"), null);
});

test("inspection: authoritative facts, explicit unavailable states, no invented associations", () => {
  const rack = inspect(state, rackId("rtm-sto-b", 2), clips, TODAY)!;
  assert.equal(rack.facts.find((f) => f.label === "Location")!.value, "STO-B-R2");
  assert.equal(rack.skus.length, 1);
  assert.equal(rack.skus[0]!.sku, "SKU-20193");
  assert.equal(rack.skus[0]!.units, onHand(state, { sku: "SKU-20193", zoneId: "rtm-sto-b" }));
  assert.ok(rack.facts.every((f) => f.value !== null), "no placeholder rows for values that cannot exist");
  assert.ok(rack.transactions.every((t) => t.txn.sku === "SKU-20193" && t.txn.zoneId === "rtm-sto-b"));
  assert.equal(rack.incidents[0]!.id, "INC-4471");
  assert.ok(rack.affected);
  // An unassigned row says so and shows no units.
  const empty = inspect(state, rackId("rtm-sto-b", 4), clips, TODAY)!;
  assert.equal(empty.facts.find((f) => f.label === "Units on record in this row"), undefined, "no figure is drawn for a row that holds nothing");
  assert.equal(rack.facts.find((f) => f.label === "Units on record in this row"), undefined, "the stock list already says it once");
  assert.equal(empty.skus.length, 0);
  assert.equal(empty.transactions.length, 0);
  assert.ok(!empty.affected);
  // Docks: the area is recorded, the door is not.
  const dock = inspect(state, dockId("D3"), clips, TODAY)!;
  assert.equal(dock.facts.find((f) => f.label === "Transactions per door"), undefined);
  assert.match(dock.facts.find((f) => f.label === "Simulated movement shown here")!.value!, /TX-88190/);
  assert.equal(inspect(state, dockId("D1"), clips, TODAY)!.facts.find((f) => f.label === "Simulated movement shown here"), undefined);
  // Equipment holds no ledger data.
  const eq = inspect(state, EQUIPMENT.charging, clips, TODAY)!;
  assert.equal(eq.facts.find((f) => f.label === "Inventory"), undefined);
  assert.equal(eq.transactions.length, 0, "the area's transactions are not about the equipment");
  // A transaction-linked vehicle shows only the recorded posting.
  const v = inspect(state, vehicleId("TX-88219"), clips, TODAY)!;
  assert.equal(v.transactions.length, 1);
  assert.equal(v.transactions[0]!.txn.id, "TX-88219");
  assert.match(v.significance, /records nothing/);
  assert.equal(inspect(state, "nope", clips, TODAY), null);
});

test("incident highlighting: only locations the data supports, and it clears after recovery", () => {
  const ids = incidentObjects(state, "INC-4471");
  assert.deepEqual(ids, ["rtm-sto-b", "rtm-sto-b:R2", "rtm-sto-b:R2:SKU-20193"]);
  const inc = state.incidents.find((i) => i.id === "INC-4471")!;
  assert.equal(incidentStatus(state, inc), "open");
  const recovered = applyRecovery(state, "INC-4471");
  assert.equal(inspect(recovered, rackId("rtm-sto-b", 2), clips, TODAY)!.affected, false);
  assert.equal(inspect(recovered, rackId("rtm-sto-b", 2), clips, TODAY)!.incidents[0]!.status, "recovered");
  // Other rows and zones are unaffected.
  assert.ok(!incidentObjects(state, "INC-4471").includes("rtm-sto-a"));
  assert.deepEqual(incidentObjects(state, "NOPE"), []);
});

test("transaction to location: a posting resolves to its zone, rack row, station, dock and trailer", () => {
  const receipt = state.transactions.find((t) => t.id === "TX-88190")!;
  const objs = transactionObjects(state, "TX-88190", clips);
  assert.ok(objs.includes(receipt.zoneId) && objs.includes("rtm-rcv") && objs.includes(dockId("D3")) && objs.includes(vehicleId("TX-88190")));
  assert.deepEqual(transactionObjects(state, "TX-NOPE", clips), []);
  const dispatch = clips.find((c) => c.kind === "dispatch")!;
  assert.equal(clipDock(zones, dispatch), "D7");
});

test("recovery stays in the ledger engine: fill and inspection change, history does not", () => {
  const before = locationFill(state);
  const recovered = applyRecovery(state, "INC-4471");
  const after = locationFill(recovered, undefined, state);
  const id = "rtm-sto-b:R2:SKU-20193";
  assert.ok(after[id]! > before[id]!, "the compensation raises the understated stock");
  assert.equal(recovered.transactions.length, state.transactions.length + 1);
  assert.deepEqual(recovered.transactions.slice(0, state.transactions.length), state.transactions, "original events are untouched");
  for (const [k, v] of Object.entries(before)) assert.ok(v >= 0 && v <= 1, k);
  assert.ok(Math.max(...Object.values(before)) < 0.95);
  // Playback and inspection never modify state.
  const frozen = JSON.stringify(state);
  inspect(state, vehicleId("TX-88190"), clips, TODAY);
  transactionObjects(state, "TX-88190", clips);
  assert.equal(JSON.stringify(state), frozen);
});

test("camera rules keep the camera out of walls, roofs and racks", () => {
  const ext = { mode: "exterior" as const, enclosure: false, zones };
  const encl = { ...ext, enclosure: true };
  // Over the open building the camera stays above the wall tops, above the roof when it is shown.
  assert.ok(constrainCamera({ x: 0, y: 4, z: 0 }, ext).y >= 10);
  assert.ok(constrainCamera({ x: 0, y: 11, z: 0 }, encl).y >= 11.8);
  assert.equal(constrainCamera({ x: -80, y: 30, z: 60 }, ext).y, 30, "free outside");
  assert.ok(constrainCamera({ x: 0, y: -3, z: 90 }, ext).y >= 0.8, "never under the ground");
  assert.ok(constrainCamera({ x: 13, y: 3, z: -18.5 }, ext).y >= 8, "over the annex");
  // Inside: eye level, inside the walls, out of obstacles.
  const inn = { mode: "interior" as const, enclosure: false, zones };
  const c = constrainCamera({ x: 100, y: 40, z: -100 }, inn);
  assert.ok(c.x < 24 && c.z > -15 && c.y < 9);
  // A point in the middle of a rack row is pushed into an aisle.
  const sb = rackRows(zones.find((z) => z.id === "rtm-sto-b")!)[1]!;
  const mid = { x: (sb.x0 + sb.x1) / 2, y: EYE, z: (sb.z0 + sb.z1) / 2 };
  assert.ok(!isValidCamera(mid, inn));
  const pushed = constrainCamera(mid, inn);
  assert.ok(Math.abs(pushed.z - mid.z) > 0.5 && isValidCamera(pushed, inn));
  assert.deepEqual(standingPoint(zones, { x: -6, z: 7.5 }, 4) !== null, true);
});

test("every object has a valid camera view: exterior views clear the building, interior views clear the racks", () => {
  const objs = allObjects(zones, clips);
  for (const o of objs) {
    for (const enclosure of [false, true]) {
      const v = exteriorView(zones, o, enclosure);
      assert.ok(isValidCamera(v.pos, { mode: "exterior", enclosure, zones }), `${o.id} exterior (enclosure ${enclosure})`);
    }
    const iv = interiorView(zones, o);
    if (o.kind === "vehicle") assert.equal(iv, null);
    else {
      assert.ok(iv, `${o.id} has an interior view`);
      assert.ok(isValidCamera(iv!.pos, { mode: "interior", enclosure: false, zones }), `${o.id} interior view is clear`);
      assert.equal(iv!.pos.y, EYE, "human eye height");
    }
  }
  // Interior views of rack rows look at the row from the aisle beside it.
  const row = objs.find((o) => o.id === "rtm-sto-b:R2")!;
  const rv = interiorView(zones, row)!;
  assert.ok(Math.abs(rv.pos.z - (row.rect.z0 + row.rect.z1) / 2) > 1 && Math.abs(rv.pos.z - (row.rect.z0 + row.rect.z1) / 2) < 2.5);
  assert.ok(!overlaps({ x0: rv.pos.x - 0.1, x1: rv.pos.x + 0.1, z0: rv.pos.z - 0.1, z1: rv.pos.z + 0.1 }, row.rect));
  assert.equal(dockPositions(zones).length, 8);
});

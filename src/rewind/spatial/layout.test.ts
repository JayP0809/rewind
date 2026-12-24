import { test } from "node:test";
import assert from "node:assert/strict";
import { createDemoState } from "../model/fixtures.ts";
import {
  ANNEX,
  BUILDING,
  CIRCULATION,
  FOOTPRINT,
  LANE_EAST,
  LANE_WEST,
  PARKING,
  ROAD,
  SITE,
  YARD_EAST,
  YARD_WEST,
  dockPositions,
  gates,
  inside,
  overlaps,
  parkingStalls,
  pathLength,
  pointAlong,
  streetlightPositions,
  treePositions,
  truckRoute,
  zoneRect,
} from "./layout.ts";

const zones = createDemoState().zones.filter((z) => z.facilityId === "rtm");

test("zone ids are unchanged and every zone sits inside the building footprint", () => {
  assert.deepEqual(zones.map((z) => z.id), ["rtm-rcv", "rtm-sto-a", "rtm-sto-b", "rtm-pck", "rtm-pak", "rtm-dsp"]);
  for (const z of zones) {
    const r = zoneRect(z);
    assert.ok(r.x0 >= FOOTPRINT.x0 && r.x1 <= FOOTPRINT.x1 && r.z0 >= FOOTPRINT.z0 && r.z1 <= FOOTPRINT.z1, z.id);
  }
  for (let i = 0; i < zones.length; i++) for (let j = i + 1; j < zones.length; j++) {
    assert.ok(!overlaps(zoneRect(zones[i]!), zoneRect(zones[j]!)), `${zones[i]!.id} vs ${zones[j]!.id}`);
  }
});

test("docks have stable ids, sit on the right wall and inside their zone", () => {
  const docks = dockPositions(zones);
  assert.deepEqual(docks.map((d) => d.id), ["D1", "D2", "D3", "D4", "D5", "D6", "D7", "D8"]);
  for (const d of docks) {
    const zone = zones.find((z) => z.id === d.zoneId)!;
    const r = zoneRect(zone);
    assert.equal(Math.abs(d.x), BUILDING.w / 2 + BUILDING.wallThickness / 2);
    assert.ok(d.z - d.doorWidth / 2 >= r.z0 && d.z + d.doorWidth / 2 <= r.z1, d.id);
    assert.equal(Math.sign(d.x), d.outward.x);
  }
  // Doors on one wall never overlap.
  for (const side of ["west", "east"]) {
    const s = docks.filter((d) => d.side === side).sort((a, b) => a.z - b.z);
    for (let i = 1; i < s.length; i++) assert.ok(s[i]!.z - s[i - 1]!.z > s[i]!.doorWidth + 1);
  }
});

test("truck routes start on the road, pass the gate and end on the dock apron", () => {
  for (const d of dockPositions(zones)) {
    const route = truckRoute(d);
    assert.ok(inside(route[0]!, ROAD));
    const gate = gates().find((g) => route[1]!.x > g.x0 && route[1]!.x < g.x1);
    assert.ok(gate, `${d.id} crosses the fence at a gate`);
    const end = route[route.length - 1]!;
    assert.ok(inside(end, d.side === "west" ? YARD_WEST : YARD_EAST), `${d.id} ends in its yard`);
    assert.ok(!inside(end, FOOTPRINT));
    assert.ok(pathLength(route) > 40);
  }
});

test("pointAlong walks a polyline from start to end with a heading", () => {
  const path = [{ x: 0, z: 0 }, { x: 10, z: 0 }, { x: 10, z: 10 }];
  assert.deepEqual(pointAlong(path, 0), { x: 0, z: 0, heading: Math.PI / 2 });
  const mid = pointAlong(path, 0.5);
  assert.equal(mid.x, 10);
  assert.equal(mid.z, 0);
  const end = pointAlong(path, 1);
  assert.equal(end.x, 10);
  assert.equal(end.z, 10);
  assert.equal(end.heading, 0);
});

test("site elements do not collide with the building or each other", () => {
  for (const r of [YARD_WEST, YARD_EAST, PARKING, ANNEX.rect, LANE_WEST, LANE_EAST]) {
    assert.ok(r.x0 >= SITE.x0 - 0.01 && r.x1 <= SITE.x1 + 0.01, "inside site x");
  }
  assert.ok(!overlaps(PARKING, FOOTPRINT));
  assert.ok(!overlaps(PARKING, LANE_EAST));
  assert.ok(ANNEX.rect.z1 <= FOOTPRINT.z0 + 0.2, "annex stands north of the building, away from the default camera");
  assert.ok(!overlaps(PARKING, ANNEX.rect));
  assert.ok(!overlaps(YARD_WEST, FOOTPRINT));
  assert.ok(!overlaps(YARD_EAST, FOOTPRINT));
  for (const s of parkingStalls()) assert.ok(s.x0 >= PARKING.x0 && s.x1 <= PARKING.x1 && s.z0 >= PARKING.z0 && s.z1 <= PARKING.z1);
  assert.ok(parkingStalls().length >= 12);
});

test("trees and streetlights stand only on open ground", () => {
  const hard = [FOOTPRINT, YARD_WEST, YARD_EAST, LANE_WEST, LANE_EAST, ANNEX.rect, ROAD, PARKING];
  for (const t of treePositions()) for (const r of hard) assert.ok(!inside(t, r), `tree ${t.x},${t.z}`);
  for (const p of streetlightPositions()) assert.ok(!inside(p, FOOTPRINT) && !inside(p, ROAD));
});

test("interior circulation stays inside the building and clear of storage", () => {
  for (const p of CIRCULATION.crossAisle) assert.ok(inside(p, FOOTPRINT));
  assert.ok(inside(CIRCULATION.chargingBay, zoneRect(zones.find((z) => z.id === "rtm-rcv")!)));
  const stoA = zoneRect(zones.find((z) => z.id === "rtm-sto-a")!);
  const stoB = zoneRect(zones.find((z) => z.id === "rtm-sto-b")!);
  assert.ok(stoA.z1 <= 0 && stoB.z0 >= 0, "cross aisle runs between the storage aisles");
});

// Interior fit-out that carries no inventory: floor markings, the pedestrian
// walkway, rack-end guards, the conveyor from packing to dispatch, packing
// benches, empty pallet stacks at the docks and the forklift charging bay.
// Nothing here is selectable and nothing here represents stock: storage
// racks and their loads stay in the scene engine, driven by the ledger.

import * as THREE from "three";
import { BENCH, CIRCULATION, benchCenters, conveyorLine, palletStackSpots, rackGuards, type Dock } from "@/rewind/spatial/layout";
import type { Zone } from "@/rewind/model/types";
import type { Materials } from "./materials";
import { instanced, mesh, UNIT, type Place } from "./kit";

export function buildInterior(M: Materials, zones: readonly Zone[], docks: Dock[]): THREE.Group {
  const g = new THREE.Group();
  g.name = "interior";

  // Painted floor: yellow boundary lines around every zone, a green walkway.
  const yellow: Place[] = [];
  for (const z of zones) {
    const { x, z: cz, w, d } = z.rect;
    yellow.push({ x, y: 0.03, z: cz - d / 2, sx: w, sz: 0.12 });
    yellow.push({ x, y: 0.03, z: cz + d / 2, sx: w, sz: 0.12 });
    yellow.push({ x: x - w / 2, y: 0.03, z: cz, sx: 0.12, sz: d });
    yellow.push({ x: x + w / 2, y: 0.03, z: cz, sx: 0.12, sz: d });
  }
  g.add(instanced(UNIT.plane, M.paintYellow, yellow, { castShadow: false }));
  const wk = CIRCULATION.walkway;
  const walk: Place[] = [{ x: (wk.x0 + wk.x1) / 2, y: 0.025, z: (wk.z0 + wk.z1) / 2, sx: wk.x1 - wk.x0, sz: wk.z1 - wk.z0 }];
  g.add(instanced(UNIT.plane, M.paintGreen, walk, { castShadow: false }));
  const zebra: Place[] = [];
  for (let x = -6; x <= 6; x += 0.9) zebra.push({ x: x - 6, y: 0.035, z: 0, sx: 0.45, sz: 1.3 });
  g.add(instanced(UNIT.plane, M.paintWhite, zebra, { castShadow: false }));

  // Rack-end guards (yellow) at both ends of every storage row. Positions
  // come from the shared layout, which also validates actor paths.
  const guards: Place[] = zones.flatMap(rackGuards).map((r) => ({ x: (r.x0 + r.x1) / 2, y: 0.3, z: (r.z0 + r.z1) / 2, sx: r.x1 - r.x0, sy: 0.6, sz: r.z1 - r.z0 }));
  g.add(instanced(UNIT.box, M.bollard, guards));

  // Conveyor: packing benches feed dispatch along the west edge of both zones.
  const line = conveyorLine(zones);
  if (line) {
    const { x, z0, z1 } = line;
    const len = z1 - z0;
    const zc = (z0 + z1) / 2;
    g.add(mesh(new THREE.BoxGeometry(0.08, 0.18, len), M.conveyor, x - 0.4, 0.78, zc));
    g.add(mesh(new THREE.BoxGeometry(0.08, 0.18, len), M.conveyor, x + 0.4, 0.78, zc));
    const rollers: Place[] = [];
    for (let z = z0 + 0.15; z < z1; z += 0.3) rollers.push({ x, y: 0.8, z, rz: Math.PI / 2, sx: 0.07, sy: 0.78, sz: 0.07 });
    g.add(instanced(UNIT.cylinder, M.roller, rollers, { castShadow: false }));
    const legs: Place[] = [];
    for (let z = z0 + 0.5; z < z1; z += 2) for (const dx of [-0.4, 0.4]) legs.push({ x: x + dx, y: 0.36, z, sx: 0.06, sy: 0.72, sz: 0.06 });
    g.add(instanced(UNIT.box, M.conveyor, legs));
  }

  // Packing benches: worktop on legs, a carton and a label printer each.
  const benches = benchCenters(zones);
  if (benches.length) {
    const tops: Place[] = [];
    const legs: Place[] = [];
    const kit: Place[] = [];
    for (const { x, z } of benches) {
      tops.push({ x, y: 0.9, z, sx: BENCH.w, sy: 0.06, sz: BENCH.d });
      for (const dx of [-1.45, 1.45]) for (const dz of [-0.5, 0.5]) legs.push({ x: x + dx, y: 0.44, z: z + dz, sx: 0.06, sy: 0.88, sz: 0.06 });
      kit.push({ x: x + 0.9, y: 1.05, z, sx: 0.4, sy: 0.24, sz: 0.3 });
    }
    g.add(instanced(UNIT.box, M.benchTop, tops));
    g.add(instanced(UNIT.box, M.steelDark, legs));
    g.add(instanced(UNIT.box, M.steelDark, kit));
  }

  // Empty pallet stacks beside the dock doors (equipment, not inventory).
  const stacks: Place[] = [];
  for (const spot of palletStackSpots(docks)) {
    for (let k = 0; k < 4; k++) stacks.push({ x: spot.x, y: 0.07 + k * 0.15, z: spot.z, sx: 1.2, sy: 0.14, sz: 1.0 });
  }
  g.add(instanced(UNIT.box, M.pallet, stacks));

  // Interior bollards protecting the dock door frames.
  const bollards: Place[] = [];
  for (const dk of docks) {
    const inward = -dk.outward.x;
    for (const dz of [-dk.doorWidth / 2 - 0.3, dk.doorWidth / 2 + 0.3]) bollards.push({ x: dk.x + inward * 0.9, y: 0.55, z: dk.z + dz, sx: 0.2, sy: 1.1, sz: 0.2 });
  }
  g.add(instanced(UNIT.cylinder, M.bollard, bollards));

  // Forklift charging bay: two chargers and a hatched bay.
  const cb = CIRCULATION.chargingBay;
  g.add(mesh(new THREE.BoxGeometry(0.6, 1.5, 0.5), M.steelDark, cb.x - 1.2, 0.75, cb.z - 1.5));
  g.add(mesh(new THREE.BoxGeometry(0.6, 1.5, 0.5), M.steelDark, cb.x + 1.2, 0.75, cb.z - 1.5));
  const hatch: Place[] = [];
  for (let i = -3; i <= 3; i++) hatch.push({ x: cb.x + i * 0.55, y: 0.031, z: cb.z, ry: Math.PI / 4, sx: 0.12, sz: 2.4 });
  g.add(instanced(UNIT.plane, M.paintYellow, hatch, { castShadow: false }));

  g.traverse((o) => {
    o.userData.decorative = true;
  });
  return g;
}

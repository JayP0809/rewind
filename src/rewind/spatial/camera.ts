// Camera rules for the Operations World, as pure functions so they
// can be tested: where the camera may stand, where it goes to look at an
// operational object, and how a camera position is kept out of walls, roofs
// and racks. The scene applies these every frame; nothing here touches Three.js.

import type { Zone } from "../model/types.ts";
import { ANNEX, BUILDING, FOOTPRINT, INTERIOR, interiorObstacles, dockPositions, rackRows, type Rect } from "./layout.ts";
import { dockId, rackConfig, type WorldObject } from "./objects.ts";

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}
export interface View {
  pos: Vec3;
  target: Vec3;
}
export type CameraMode = "exterior" | "interior";

/** Eye height of a standing person, meters. */
export const EYE = 1.7;
/** Clearance kept between the camera and any rack, guard, bench, conveyor, charger or pallet stack. */
export const INTERIOR_CLEARANCE = 0.45;
/** Height above the wall tops (and the roof when shown) the camera must keep when over the building. */
const OVER_WALLS = 0.8;
const OVER_ROOF = 2.2;

const inRect = (x: number, z: number, r: Rect) => x > r.x0 && x < r.x1 && z > r.z0 && z < r.z1;
const grow = (r: Rect, d: number): Rect => ({ x0: r.x0 - d, x1: r.x1 + d, z0: r.z0 - d, z1: r.z1 + d });

export interface ConstrainOptions {
  mode: CameraMode;
  /** Walls and roof shown: the roof is solid, so the camera must stay above it when over the building. */
  enclosure: boolean;
  zones: readonly Zone[];
}

/**
 * Moves a camera position out of solid geometry. Exterior mode keeps it above
 * the walls (and roof) while over the building and above the annex while over
 * it, and off the ground. Interior mode keeps it inside the walls, between
 * eye level and the wall top, and out of every fixed obstacle.
 */
export function constrainCamera(p: Vec3, o: ConstrainOptions): Vec3 {
  const out = { ...p };
  if (o.mode === "interior") {
    const lim = grow(INTERIOR, -0.5);
    out.x = Math.min(lim.x1, Math.max(lim.x0, out.x));
    out.z = Math.min(lim.z1, Math.max(lim.z0, out.z));
    out.y = Math.min(BUILDING.wallHeight - 0.8, Math.max(0.9, out.y));
    const docks = dockPositions(o.zones);
    for (let pass = 0; pass < 4; pass++) {
      const hit = interiorObstacles(o.zones, docks, INTERIOR_CLEARANCE).find((ob) => inRect(out.x, out.z, ob.rect) && out.y < 3.4);
      if (!hit) break;
      // Leave through the nearest face of the obstacle.
      const r = hit.rect;
      const moves: [number, "x" | "z", number][] = [
        [out.x - r.x0, "x", r.x0],
        [r.x1 - out.x, "x", r.x1],
        [out.z - r.z0, "z", r.z0],
        [r.z1 - out.z, "z", r.z1],
      ];
      const best = moves.reduce((a, b) => (b[0] < a[0] ? b : a));
      out[best[1]] = best[2];
      out.x = Math.min(lim.x1, Math.max(lim.x0, out.x));
      out.z = Math.min(lim.z1, Math.max(lim.z0, out.z));
    }
    return out;
  }
  out.y = Math.max(0.8, out.y);
  const hull = grow(FOOTPRINT, BUILDING.wallThickness + 0.4);
  if (inRect(out.x, out.z, hull)) out.y = Math.max(out.y, BUILDING.wallHeight + (o.enclosure ? OVER_ROOF : OVER_WALLS));
  if (inRect(out.x, out.z, grow(ANNEX.rect, 0.6))) out.y = Math.max(out.y, ANNEX.height + 0.8);
  return out;
}

/** True when a camera position respects the rules for its mode (used by the tests). */
export function isValidCamera(p: Vec3, o: ConstrainOptions): boolean {
  const c = constrainCamera(p, o);
  return Math.abs(c.x - p.x) < 1e-6 && Math.abs(c.y - p.y) < 1e-6 && Math.abs(c.z - p.z) < 1e-6;
}

/** First valid standing position at or near a desired point: spirals out in half-meter steps. */
export function standingPoint(zones: readonly Zone[], desired: { x: number; z: number }, maxRadius = 4): { x: number; z: number } | null {
  const obstacles = interiorObstacles(zones, dockPositions(zones), INTERIOR_CLEARANCE).map((o) => o.rect);
  const lim = grow(INTERIOR, -0.6);
  const ok = (x: number, z: number) => inRect(x, z, lim) && !obstacles.some((r) => inRect(x, z, r));
  if (ok(desired.x, desired.z)) return desired;
  for (let r = 0.5; r <= maxRadius; r += 0.5)
    for (let a = 0; a < 16; a++) {
      const x = desired.x + Math.cos((a / 16) * Math.PI * 2) * r;
      const z = desired.z + Math.sin((a / 16) * Math.PI * 2) * r;
      if (ok(x, z)) return { x, z };
    }
  return null;
}

const center = (r: Rect) => ({ x: (r.x0 + r.x1) / 2, z: (r.z0 + r.z1) / 2 });

/**
 * Where to stand and look to inspect an object from inside the building at
 * eye height. Null if the object cannot be seen from inside (vehicles).
 */
export function interiorView(zones: readonly Zone[], obj: WorldObject): View | null {
  const c = center(obj.rect);
  const building = { x: 0, z: 0 };
  let desired: { x: number; z: number };
  let target: Vec3;
  if (obj.kind === "rack" || obj.kind === "bay") {
    // Stand in the aisle beside the row and look along it at the row or bay. Starting near the aisle end
    // (rows) or about six meters back (bays) keeps the view open instead of pressed against the rack.
    const zone = zones.find((z) => z.id === obj.zoneId)!;
    const cfg = rackConfig(zone)!;
    const gap = cfg.rowSpacing - 1.1;
    const aisleStart = zone.rect.x - zone.rect.w / 2 + 1.3;
    const aisleEnd = zone.rect.x + zone.rect.w / 2 - 1.3;
    // Bays near the aisle start are viewed from further along the aisle instead, so the eye is never pressed against the rack.
    const x = obj.kind === "bay" ? (c.x - 6 >= aisleStart ? c.x - 6 : Math.min(aisleEnd, c.x + 6)) : aisleStart;
    for (const side of [1, -1]) {
      const z = c.z + side * (0.55 + gap / 2);
      const p = standingPoint(zones, { x, z }, 0.5);
      if (p && Math.abs(p.z - z) < 0.6) return { pos: { x: p.x, y: EYE, z: p.z }, target: { x: c.x, y: obj.kind === "bay" ? 1.5 : 1.4, z: c.z } };
    }
    return null;
  }
  if (obj.kind === "zone") {
    const zone = zones.find((z) => z.id === obj.id)!;
    if (zone.holdsStock) {
      // Stand at the west end of the first aisle between rack rows, looking down it.
      const rows = rackRows(zone);
      const aisleZ = (rows[0]!.z1 + rows[1]!.z0) / 2;
      const p = standingPoint(zones, { x: obj.rect.x0 + 1.3, z: aisleZ }, 2);
      if (!p) return null;
      return { pos: { x: p.x, y: EYE, z: p.z }, target: { x: obj.rect.x1 - 1, y: 1.3, z: p.z } };
    }
    desired = zone.kind === "receiving" ? { x: c.x + 2.4, z: c.z + 9 } : zone.kind === "packing" ? { x: c.x + 4.2, z: c.z + 5.8 } : { x: c.x - 3.2, z: c.z + 0.5 };
    target = { x: zone.kind === "receiving" ? c.x - 3.8 : zone.kind === "packing" ? c.x : c.x + 6, y: 1.4, z: zone.kind === "receiving" ? c.z - 3 : zone.kind === "packing" ? c.z - 2 : c.z };
  } else if (obj.kind === "dock") {
    const d = dockPositions(zones).find((x) => dockId(x.id) === obj.id)!;
    desired = { x: d.x - d.outward.x * 6, z: d.z - 1.2 };
    target = { x: d.x, y: 1.8, z: d.z };
  } else if (obj.kind === "equipment") {
    const dir = { x: building.x - c.x, z: building.z - c.z };
    const len = Math.hypot(dir.x, dir.z) || 1;
    desired = { x: c.x + (dir.x / len) * 4.5, z: c.z + (dir.z / len) * 4.5 };
    target = { x: c.x, y: Math.min(1.2, obj.height), z: c.z };
  } else return null;
  const p = standingPoint(zones, desired, 3);
  return p ? { pos: { x: p.x, y: EYE, z: p.z }, target } : null;
}

/**
 * Orbit-mode framing for an object: from outside or above the building, never
 * inside the walls. Rack rows are viewed from above the walls, docks from the
 * yard in front of the door, vehicles from beside their dock.
 */
export function exteriorView(zones: readonly Zone[], obj: WorldObject, enclosure = false): View {
  const c = center(obj.rect);
  const roof = BUILDING.wallHeight + (enclosure ? OVER_ROOF : OVER_WALLS);
  let pos: Vec3;
  let target: Vec3;
  if (obj.kind === "dock") {
    const d = dockPositions(zones).find((x) => dockId(x.id) === obj.id)!;
    pos = { x: d.x + d.outward.x * 13, y: 6.5, z: d.z + 8 };
    target = { x: d.x, y: 1.8, z: d.z };
  } else if (obj.kind === "vehicle") {
    const zone = zones.find((z) => z.id === obj.zoneId);
    const sign = zone?.kind === "receiving" ? -1 : 1;
    pos = { x: c.x + sign * 4, y: 12, z: c.z + 22 };
    target = { x: c.x, y: 2, z: c.z };
  } else {
    // Racks, equipment and zones: high and in front, above the wall tops.
    const reach = Math.max(obj.rect.x1 - obj.rect.x0, obj.rect.z1 - obj.rect.z0, 6);
    pos = { x: c.x - (reach * 0.5 + 6), y: Math.max(roof + 4, 14 + reach * 0.6), z: c.z + reach * 0.6 + 20 };
    target = { x: c.x, y: Math.min(1.2, obj.height), z: c.z };
  }
  return { pos: constrainCamera(pos, { mode: "exterior", enclosure, zones }), target };
}

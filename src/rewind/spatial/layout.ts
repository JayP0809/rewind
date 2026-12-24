// Spatial layout of the Dallas hub site. Pure data and math, no
// rendering: the scene builds from it, tests validate it, and later people
// and vehicle simulation can route along it. Zone rectangles stay owned by the
// operational fixtures; this module never invents inventory.

import type { Zone } from "../model/types.ts";

export interface Rect {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

export interface Point {
  x: number;
  z: number;
}

/** Building envelope in meters. Footprint matches the facility fixture (48 by 30). */
export const BUILDING = {
  w: 48,
  d: 30,
  wallHeight: 9.6,
  plinthHeight: 1.4,
  wallThickness: 0.3,
  /** Structural bay spacing along the long and short facades. */
  bayX: 6,
  bayZ: 7.5,
  parapet: 0.6,
} as const;

export const FOOTPRINT: Rect = { x0: -BUILDING.w / 2, x1: BUILDING.w / 2, z0: -BUILDING.d / 2, z1: BUILDING.d / 2 };

/**
 * Fenced site boundary. The public road runs outside it to the north, behind
 * the building from the default camera, so nothing tall stands between the
 * camera and the storage aisles.
 */
export const SITE: Rect = { x0: -66, x1: 58, z0: -35, z1: 26 };

export const ROAD: Rect = { x0: -110, x1: 100, z0: -44, z1: -37 };
export const SIDEWALK: Rect = { x0: -110, x1: 100, z0: -37, z1: -35.2 };

/** Hard-standing truck yards in front of each dock face. */
export const YARD_WEST: Rect = { x0: -58, x1: -24.15, z0: -17, z1: 17 };
export const YARD_EAST: Rect = { x0: 24.15, x1: 50, z0: -3, z1: 18 };

/** Lanes connecting each yard to the public road through a gate. */
export const LANE_WEST: Rect = { x0: -58, x1: -50, z0: -37, z1: -17 };
export const LANE_EAST: Rect = { x0: 42, x1: 50, z0: -37, z1: -3 };

/** Administration annex with the glazed entrance, attached to the north facade. */
export const ANNEX = { rect: { x0: 6, x1: 20, z0: -22, z1: -15.15 } as Rect, height: 7.2 };

export const PARKING: Rect = { x0: 22, x1: 40, z0: -33, z1: -19 };
export const STALL = { w: 2.5, d: 5 };

/** Pedestrian path from the parking lot to the annex entrance. */
export const FOOTPATH: Rect = { x0: 20, x1: 22, z0: -21, z1: -19 };

export type DockSide = "west" | "east";

export interface Dock {
  /** Stable id, painted on the facade (D1 to D8). */
  id: string;
  side: DockSide;
  zoneId: string;
  /** Door center on the outer wall face. */
  x: number;
  z: number;
  doorWidth: number;
  doorHeight: number;
  /** Unit vector pointing out of the building. */
  outward: Point;
}

export const DOOR = { width: 3.0, height: 3.6 };

/**
 * Dock doors are spread evenly over each dock zone's length, keeping 0.5 m at
 * each end, so doors always line up with the receiving and dispatch zones.
 */
export function dockPositions(zones: readonly Zone[]): Dock[] {
  const out: Dock[] = [];
  let n = 1;
  for (const [kind, side, count] of [
    ["receiving", "west", 5],
    ["dispatch", "east", 3],
  ] as const) {
    const zone = zones.find((z) => z.kind === kind);
    if (!zone) continue;
    const span = zone.rect.d - 1;
    const sign = side === "west" ? -1 : 1;
    for (let i = 0; i < count; i++) {
      out.push({
        id: `D${n++}`,
        side,
        zoneId: zone.id,
        x: sign * (BUILDING.w / 2 + BUILDING.wallThickness / 2),
        z: zone.rect.z - span / 2 + (i + 0.5) * (span / count),
        doorWidth: DOOR.width,
        doorHeight: DOOR.height,
        outward: { x: sign, z: 0 },
      });
    }
  }
  return out;
}

/** Truck route from the public road, through the yard gate, to a dock apron. */
export function truckRoute(dock: Dock): Point[] {
  const lane = dock.side === "west" ? LANE_WEST : LANE_EAST;
  const laneX = (lane.x0 + lane.x1) / 2;
  const roadZ = (ROAD.z0 + ROAD.z1) / 2;
  const approachX = dock.x + dock.outward.x * 9;
  return [
    { x: dock.side === "west" ? ROAD.x0 + 20 : ROAD.x1 - 20, z: roadZ },
    { x: laneX, z: roadZ },
    { x: laneX, z: dock.z },
    { x: approachX, z: dock.z },
  ];
}

export function pathLength(path: Point[]): number {
  let total = 0;
  for (let i = 1; i < path.length; i++) total += Math.hypot(path[i]!.x - path[i - 1]!.x, path[i]!.z - path[i - 1]!.z);
  return total;
}

/** Position and heading (radians, facing travel) at fraction t of a polyline. */
export function pointAlong(path: Point[], t: number): { x: number; z: number; heading: number } {
  const total = pathLength(path);
  let d = Math.min(1, Math.max(0, t)) * total;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!;
    const b = path[i]!;
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    if (d <= len || i === path.length - 1) {
      const k = len === 0 ? 1 : Math.min(1, d / len);
      return { x: a.x + (b.x - a.x) * k, z: a.z + (b.z - a.z) * k, heading: Math.atan2(b.x - a.x, b.z - a.z) };
    }
    d -= len;
  }
  const last = path[path.length - 1]!;
  return { x: last.x, z: last.z, heading: 0 };
}

/** Parking stalls in two rows facing a central drive aisle. */
export function parkingStalls(): Rect[] {
  const stalls: Rect[] = [];
  const rows = [PARKING.z0 + 0.5, PARKING.z1 - 0.5 - STALL.d];
  for (const z0 of rows) {
    for (let x = PARKING.x0 + 1; x + STALL.w <= PARKING.x1 - 1; x += STALL.w) {
      stalls.push({ x0: x, x1: x + STALL.w, z0, z1: z0 + STALL.d });
    }
  }
  return stalls;
}

/** Gates in the perimeter fence where lanes cross it. */
export function gates(): { side: "north"; x0: number; x1: number }[] {
  return [LANE_WEST, LANE_EAST].map((l) => ({ side: "north" as const, x0: l.x0 - 1, x1: l.x1 + 1 }));
}

/** Deterministic tree positions on landscaped ground only. */
export function treePositions(): Point[] {
  const pts: Point[] = [];
  // Planted south edge (foreground from the default camera, kept low in the scene).
  for (let x = SITE.x0 + 6; x <= SITE.x1 - 6; x += 14) pts.push({ x, z: SITE.z1 - 2 });
  // North verge between the west lane and the annex.
  for (let x = -46; x <= 2; x += 8) pts.push({ x, z: SITE.z0 + 3 });
  // West boundary strip.
  for (let z = -26; z <= 20; z += 9) pts.push({ x: SITE.x0 + 3, z });
  return pts;
}

export function streetlightPositions(): Point[] {
  const pts: Point[] = [];
  for (let x = -100; x <= 95; x += 24) pts.push({ x, z: SIDEWALK.z1 - 0.4 });
  for (const z of [-12, 0, 12]) pts.push({ x: YARD_WEST.x0 + 1, z });
  pts.push({ x: YARD_EAST.x1 - 1, z: 6 });
  return pts;
}

/** Interior circulation for later people and vehicle simulation. */
export const CIRCULATION = {
  /** Main cross aisle between storage aisles A and B. */
  crossAisle: [
    { x: -16, z: 0 },
    { x: 4, z: 0 },
  ] as Point[],
  /** Painted pedestrian walkway along the north wall. */
  walkway: { x0: -23.5, x1: 23.5, z0: -14.6, z1: -13.4 } as Rect,
  /** Forklift charging bay, north-west corner of receiving. */
  chargingBay: { x: -21.5, z: -12.5 } as Point,
};

export const inside = (p: Point, r: Rect) => p.x >= r.x0 && p.x <= r.x1 && p.z >= r.z0 && p.z <= r.z1;
export const overlaps = (a: Rect, b: Rect) => a.x0 < b.x1 && a.x1 > b.x0 && a.z0 < b.z1 && a.z1 > b.z0;
export function zoneRect(zone: Zone): Rect {
  const { x, z, w, d } = zone.rect;
  return { x0: x - w / 2, x1: x + w / 2, z0: z - d / 2, z1: z + d / 2 };
}

/* ---------- Fixed obstacles shared by the scene and path validation ---------- */

/** Rack configuration per zone kind (rows run along x; bays along each row). */
export const RACK = {
  storage: { rows: 4, bays: 8, levels: 3, rowSpacing: 3.3 },
  picking: { rows: 2, bays: 12, levels: 2, rowSpacing: 4.6 },
  depth: 1.1,
  levelH: 1.8,
} as const;

export function rackRows(zone: Zone): Rect[] {
  const cfg = zone.kind === "storage" ? RACK.storage : zone.kind === "picking" ? RACK.picking : null;
  if (!cfg) return [];
  const first = zone.rect.z - ((cfg.rows - 1) * cfg.rowSpacing) / 2;
  const x0 = zone.rect.x - zone.rect.w / 2 + 1;
  const x1 = x0 + (zone.rect.w - 2);
  return Array.from({ length: cfg.rows }, (_, r) => {
    const z = first + r * cfg.rowSpacing;
    return { x0: x0 - 0.1, x1: x1 + 0.1, z0: z - RACK.depth / 2 - 0.05, z1: z + RACK.depth / 2 + 0.05 };
  });
}

/** Yellow guards at both ends of every storage row. */
export function rackGuards(zone: Zone): Rect[] {
  if (zone.kind !== "storage") return [];
  return rackRows(zone).flatMap((row) => {
    const z = (row.z0 + row.z1) / 2;
    return [-1, 1].map((end) => {
      const x = zone.rect.x + end * (zone.rect.w / 2 - 0.55);
      return { x0: x - 0.06, x1: x + 0.06, z0: z - 0.65, z1: z + 0.65 };
    });
  });
}

/** Conveyor running from the packing benches to dispatch. */
export function conveyorLine(zones: readonly Zone[]): { x: number; z0: number; z1: number } | null {
  const pak = zones.find((z) => z.kind === "packing");
  const dsp = zones.find((z) => z.kind === "dispatch");
  if (!pak || !dsp) return null;
  return { x: pak.rect.x - pak.rect.w / 2 + 1, z0: pak.rect.z - pak.rect.d / 2 + 1.5, z1: dsp.rect.z + dsp.rect.d / 2 - 1.5 };
}

export function benchCenters(zones: readonly Zone[]): Point[] {
  const pak = zones.find((z) => z.kind === "packing");
  if (!pak) return [];
  const out: Point[] = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 2; c++) out.push({ x: pak.rect.x - 1.6 + c * 4.6, z: pak.rect.z - 4 + r * 4 });
  return out;
}
export const BENCH = { w: 3.2, d: 1.2 };

export function palletStackSpots(docks: Dock[]): Point[] {
  return docks.map((dk) => ({ x: dk.x - dk.outward.x * 3.4, z: dk.z + 2.1 }));
}

/** Every fixed interior obstacle, inflated by a clearance, for path validation. */
export function interiorObstacles(zones: readonly Zone[], docks: Dock[], clearance = 0): { id: string; rect: Rect }[] {
  const grow = (r: Rect): Rect => ({ x0: r.x0 - clearance, x1: r.x1 + clearance, z0: r.z0 - clearance, z1: r.z1 + clearance });
  const out: { id: string; rect: Rect }[] = [];
  for (const z of zones) {
    rackRows(z).forEach((r, i) => out.push({ id: `${z.id}:row${i}`, rect: grow(r) }));
    rackGuards(z).forEach((r, i) => out.push({ id: `${z.id}:guard${i}`, rect: grow(r) }));
  }
  const conv = conveyorLine(zones);
  if (conv) out.push({ id: "conveyor", rect: grow({ x0: conv.x - 0.5, x1: conv.x + 0.5, z0: conv.z0, z1: conv.z1 }) });
  benchCenters(zones).forEach((b, i) =>
    out.push({ id: `bench${i}`, rect: grow({ x0: b.x - BENCH.w / 2, x1: b.x + BENCH.w / 2, z0: b.z - BENCH.d / 2, z1: b.z + BENCH.d / 2 }) }),
  );
  palletStackSpots(docks).forEach((p, i) => out.push({ id: `stack${i}`, rect: grow({ x0: p.x - 0.6, x1: p.x + 0.6, z0: p.z - 0.5, z1: p.z + 0.5 }) }));
  const cb = CIRCULATION.chargingBay;
  for (const dx of [-1.2, 1.2]) out.push({ id: `charger${dx}`, rect: grow({ x0: cb.x + dx - 0.3, x1: cb.x + dx + 0.3, z0: cb.z - 1.75, z1: cb.z - 1.25 }) });
  return out;
}

/** True if the straight segment a to b stays out of every rectangle (sampled every 0.1 m). */
export function segmentClear(a: Point, b: Point, rects: Rect[]): boolean {
  const len = Math.hypot(b.x - a.x, b.z - a.z);
  const steps = Math.max(1, Math.ceil(len / 0.1));
  for (let i = 0; i <= steps; i++) {
    const p = { x: a.x + ((b.x - a.x) * i) / steps, z: a.z + ((b.z - a.z) * i) / steps };
    if (rects.some((r) => p.x > r.x0 && p.x < r.x1 && p.z > r.z0 && p.z < r.z1)) return false;
  }
  return true;
}

/** Interior walkable area: inside the walls with a margin for the wall columns. */
export const INTERIOR: Rect = { x0: FOOTPRINT.x0 + 0.7, x1: FOOTPRINT.x1 - 0.7, z0: FOOTPRINT.z0 + 0.7, z1: FOOTPRINT.z1 - 0.7 };

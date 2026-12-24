// Semantic layer for the Operations World. Pure data and functions:
// which physical things in the Dallas hub scene are operational objects,
// how they map to the authoritative ledger, and what an inspection panel may
// truthfully say about each. Nothing here reads or writes the session; it only
// derives from an OperationalState, so recovery, history and the shared demo
// session stay the single source of truth.
//
// Authoritative sources: zones, products, opening stock, transactions, cycle
// counts and incidents (src/rewind/model). One seeded layout assumption is
// added and documented here: the SLOTTING table, which says which rack row and
// bays hold each SKU. The ledger already says which zone holds each SKU (one
// stock zone per SKU per facility); SLOTTING refines that to a rack row. It is
// fictional demo data, validated by tests, and every figure shown for a rack
// row is derived from the ledger totals of the SKUs slotted there.

import { productNameOf } from "../plain/labels.ts";
import type { OperationalState, Transaction, Zone } from "../model/types.ts";
import { areaName } from "../plain/labels.ts";
import { incidentStatus, isZoneReconciled, latestCount, onHand } from "../model/engine.ts";
import { PARKED, type EventClip } from "../activity/activity.ts";
import { BENCH, CIRCULATION, RACK, benchCenters, conveyorLine, dockPositions, rackRows, zoneRect, type Dock, type Rect } from "./layout.ts";

export const FACILITY = "rtm";

/* ---------------------------------------------------------------- slotting (seeded layout) */

export interface SlotSpec {
  zoneId: string;
  /** Rack row, 1-based from the north edge of the zone. */
  row: number;
  /** Bay range within the row, 1-based and inclusive. */
  bayFrom: number;
  bayTo: number;
  sku: string;
}

export interface SlotSpan extends SlotSpec {
  /** `<zone>:R<row>:<sku>` */
  id: string;
  /** Row id the span belongs to. */
  rowId: string;
  /** Bays by levels. */
  slots: number;
}

/**
 * Seeded slotting for Dallas hub. Each SKU keeps the stock zone the ledger
 * already gives it; this table only adds the rack row and bays. Storage rows
 * hold one SKU each (aisle A uses rows 1 and 3, aisle B rows 1 to 3, leaving
 * the last row unassigned); the pick face holds three SKUs on two rows.
 */
export const SLOTTING: readonly SlotSpec[] = [
  { zoneId: "rtm-sto-a", row: 1, bayFrom: 1, bayTo: 8, sku: "SKU-55210" },
  { zoneId: "rtm-sto-a", row: 3, bayFrom: 1, bayTo: 8, sku: "SKU-61007" },
  { zoneId: "rtm-sto-b", row: 1, bayFrom: 1, bayTo: 8, sku: "SKU-33310" },
  { zoneId: "rtm-sto-b", row: 2, bayFrom: 1, bayTo: 8, sku: "SKU-20193" },
  { zoneId: "rtm-sto-b", row: 3, bayFrom: 1, bayTo: 8, sku: "SKU-47215" },
  { zoneId: "rtm-pck", row: 1, bayFrom: 1, bayTo: 6, sku: "SKU-10432" },
  { zoneId: "rtm-pck", row: 1, bayFrom: 7, bayTo: 12, sku: "SKU-88021" },
  { zoneId: "rtm-pck", row: 2, bayFrom: 1, bayTo: 12, sku: "SKU-72904" },
];

export const rackConfig = (zone: Zone) => (zone.kind === "storage" ? RACK.storage : zone.kind === "picking" ? RACK.picking : null);
export const rackId = (zoneId: string, row: number) => `${zoneId}:R${row}`;
export const spanId = (zoneId: string, row: number, sku: string) => `${rackId(zoneId, row)}:${sku}`;

export function slotSpans(zones: readonly Zone[]): SlotSpan[] {
  const out: SlotSpan[] = [];
  for (const s of SLOTTING) {
    const zone = zones.find((z) => z.id === s.zoneId);
    const cfg = zone ? rackConfig(zone) : null;
    if (!zone || !cfg) continue;
    out.push({ ...s, id: spanId(s.zoneId, s.row, s.sku), rowId: rackId(s.zoneId, s.row), slots: (s.bayTo - s.bayFrom + 1) * cfg.levels });
  }
  return out;
}

/** Problems with the seeded slotting against the ledger and the rack layout; empty when valid. */
export function validateSlotting(state: OperationalState): string[] {
  const problems: string[] = [];
  const zones = state.zones.filter((z) => z.facilityId === FACILITY);
  const seen = new Set<string>();
  for (const s of SLOTTING) {
    const zone = zones.find((z) => z.id === s.zoneId);
    const cfg = zone ? rackConfig(zone) : null;
    if (!zone || !cfg) {
      problems.push(`${s.sku}: ${s.zoneId} has no racks`);
      continue;
    }
    if (s.row < 1 || s.row > cfg.rows) problems.push(`${s.sku}: row ${s.row} outside ${s.zoneId}`);
    if (s.bayFrom < 1 || s.bayTo > cfg.bays || s.bayFrom > s.bayTo) problems.push(`${s.sku}: bays ${s.bayFrom}-${s.bayTo} outside the row`);
    if (seen.has(s.sku)) problems.push(`${s.sku} slotted twice`);
    seen.add(s.sku);
    const held = state.openingStock.find((l) => l.sku === s.sku && l.zoneId === s.zoneId);
    if (!held) problems.push(`${s.sku}: the transaction history does not hold it in ${s.zoneId}`);
  }
  for (const l of state.openingStock) {
    if (!zones.some((z) => z.id === l.zoneId)) continue;
    if (!seen.has(l.sku)) problems.push(`${l.sku}: held in ${l.zoneId} but not slotted`);
  }
  // No two spans share a bay.
  for (let i = 0; i < SLOTTING.length; i++)
    for (let j = i + 1; j < SLOTTING.length; j++) {
      const a = SLOTTING[i]!;
      const b = SLOTTING[j]!;
      if (a.zoneId === b.zoneId && a.row === b.row && a.bayFrom <= b.bayTo && b.bayFrom <= a.bayTo) problems.push(`${a.sku} and ${b.sku} share bays`);
    }
  return problems;
}

/** Visual fill 0..1 per slotted span, from ledger units. Scaled so the fullest span reads about 77 percent full. */
export function locationFill(state: OperationalState, at?: string, reference: OperationalState = state): Record<string, number> {
  const zones = state.zones.filter((z) => z.facilityId === FACILITY);
  const spans = slotSpans(zones);
  const perSlot = (s: SlotSpan, st: OperationalState, when?: string) => onHand(st, { sku: s.sku, zoneId: s.zoneId, ...(when ? { at: when } : {}) }) / s.slots;
  const capacity = Math.max(1, ...spans.map((s) => perSlot(s, reference))) * 1.3;
  return Object.fromEntries(spans.map((s) => [s.id, Math.max(0, Math.min(1, perSlot(s, state, at) / capacity))]));
}

/* ---------------------------------------------------------------- objects */

export type ObjectKind = "zone" | "rack" | "bay" | "dock" | "equipment" | "vehicle";

export interface WorldObject {
  id: string;
  kind: ObjectKind;
  name: string;
  code: string;
  /** Zone the object belongs to, if any. */
  zoneId: string | null;
  /** Plan footprint in meters. */
  rect: Rect;
  /** Height in meters (used for outlines and camera framing). */
  height: number;
}

const rectAround = (x: number, z: number, hw: number, hd: number): Rect => ({ x0: x - hw, x1: x + hw, z0: z - hd, z1: z + hd });

export const dockId = (id: string) => `dock:${id}`;
export const vehicleId = (eventId: string) => `vehicle:${eventId}`;
export const EQUIPMENT = {
  charging: "equip:charging-bay",
  conveyor: "equip:conveyor",
  benches: "equip:pack-benches",
  palletMover: "equip:pallet-mover",
} as const;

/** Every selectable thing except moving vehicles, which depend on the transactions being illustrated. */
export function worldObjects(zones: readonly Zone[]): WorldObject[] {
  const out: WorldObject[] = [];
  for (const z of zones) {
    out.push({ id: z.id, kind: "zone", name: areaName(z.code), code: z.code, zoneId: z.id, rect: zoneRect(z), height: 0 });
    const cfg = rackConfig(z);
    if (!cfg) continue;
    rackRows(z).forEach((r, i) => {
      out.push({ id: rackId(z.id, i + 1), kind: "rack", name: `${areaName(z.code)}, shelf row ${i + 1}`, code: `${z.code}-R${i + 1}`, zoneId: z.id, rect: r, height: cfg.levels * RACK.levelH + 0.35 });
    });
  }
  for (const d of dockPositions(zones)) {
    const side = d.side === "west" ? "Receiving" : "Dispatch";
    out.push({ id: dockId(d.id), kind: "dock", name: `${side} dock ${d.id}`, code: d.id, zoneId: d.zoneId, rect: rectAround(d.x, d.z, 1.3, d.doorWidth / 2 + 0.5), height: d.doorHeight });
  }
  const cb = CIRCULATION.chargingBay;
  const rcv = zones.find((z) => z.kind === "receiving")?.id ?? null;
  const pak = zones.find((z) => z.kind === "packing")?.id ?? null;
  out.push({ id: EQUIPMENT.charging, kind: "equipment", name: "Forklift charging bay", code: "CHG", zoneId: rcv, rect: { x0: cb.x - 1.6, x1: cb.x + 1.6, z0: cb.z - 1.9, z1: cb.z + 1.2 }, height: 1.5 });
  const line = conveyorLine(zones);
  if (line) out.push({ id: EQUIPMENT.conveyor, kind: "equipment", name: "Pack to dispatch conveyor", code: "CNV", zoneId: pak, rect: { x0: line.x - 0.6, x1: line.x + 0.6, z0: line.z0, z1: line.z1 }, height: 1.0 });
  const benches = benchCenters(zones);
  if (benches.length) {
    const xs = benches.map((b) => b.x);
    const zs = benches.map((b) => b.z);
    out.push({ id: EQUIPMENT.benches, kind: "equipment", name: "Packing benches", code: "BEN", zoneId: pak, rect: { x0: Math.min(...xs) - BENCH.w / 2, x1: Math.max(...xs) + BENCH.w / 2, z0: Math.min(...zs) - BENCH.d / 2, z1: Math.max(...zs) + BENCH.d / 2 }, height: 1.3 });
  }
  const pm = PARKED.palletMover;
  out.push({ id: EQUIPMENT.palletMover, kind: "equipment", name: "Pallet mover", code: "PMV", zoneId: zones.find((z) => z.kind === "packing" || z.kind === "picking")?.id ?? null, rect: rectAround(pm.x, pm.z, 1.1, 0.7), height: 1.6 });
  return out;
}

/** Trailers that belong to a recorded transaction: each event clip's truck. */
export function vehicleObjects(zones: readonly Zone[], clips: readonly EventClip[]): WorldObject[] {
  return clips.flatMap((c) => {
    const truck = c.actors.find((a) => a.kind === "truck");
    if (!truck) return [];
    const last = truck.route[0]!;
    const zoneId = zones.find((z) => z.kind === (c.kind === "delivery" ? "receiving" : "dispatch"))?.id ?? null;
    return [{ id: vehicleId(c.eventId), kind: "vehicle" as const, name: truck.role, code: c.eventId, zoneId, rect: rectAround(last.x, last.z, 7, 1.4), height: 4 }];
  });
}

/** Object ids in a stable list used by the scene, the panels and the tests. */
export function allObjects(zones: readonly Zone[], clips: readonly EventClip[]): WorldObject[] {
  return [...worldObjects(zones), ...vehicleObjects(zones, clips)];
}

/* ---------------------------------------------------------------- bays */

export const bayId = (rowId: string, bay: number) => `${rowId}:B${bay}`;

export interface BayRef {
  id: string;
  rowId: string;
  zoneId: string;
  /** Rack row, 1-based. */
  row: number;
  /** Bay within the row, 1-based. */
  bay: number;
}

/** `<zone>:R<row>:B<bay>` to its parts, or null. Only the shape is checked; use bayObject to validate against a layout. */
export function parseBayId(id: string): BayRef | null {
  const m = /^(.+):R(\d+):B(\d+)$/.exec(id);
  if (!m) return null;
  const row = Number(m[2]);
  return { id, zoneId: m[1]!, row, bay: Number(m[3]), rowId: rackId(m[1]!, row) };
}

/** Plan rectangle of a bay: a slice of its rack row, as wide as the structural bay. */
export function bayRect(zone: Zone, row: number, bay: number): Rect | null {
  const cfg = rackConfig(zone);
  const rows = rackRows(zone);
  if (!cfg || row < 1 || row > rows.length || bay < 1 || bay > cfg.bays) return null;
  const r = rows[row - 1]!;
  const bayW = (zone.rect.w - 2) / cfg.bays;
  const x0 = zone.rect.x - zone.rect.w / 2 + 1;
  return { x0: x0 + (bay - 1) * bayW, x1: x0 + bay * bayW, z0: r.z0, z1: r.z1 };
}

/** The bay object for an id, or null if the id is not a real bay of this layout. */
export function bayObject(zones: readonly Zone[], id: string): WorldObject | null {
  const ref = parseBayId(id);
  const zone = ref ? zones.find((z) => z.id === ref.zoneId) : undefined;
  if (!ref || !zone) return null;
  const rect = bayRect(zone, ref.row, ref.bay);
  const cfg = rackConfig(zone);
  if (!rect || !cfg) return null;
  return { id, kind: "bay", name: `${areaName(zone.code)}, shelf row ${ref.row}, bay ${ref.bay}`, code: `${zone.code}-R${ref.row}-B${ref.bay}`, zoneId: zone.id, rect, height: cfg.levels * RACK.levelH + 0.35 };
}

/** Which bay of a rack row a plan x coordinate falls in, or null outside the row. */
export function bayAtX(zones: readonly Zone[], rowId: string, x: number): number | null {
  const m = /^(.+):R(\d+)$/.exec(rowId);
  const zone = m ? zones.find((z) => z.id === m[1]) : undefined;
  const cfg = zone ? rackConfig(zone) : null;
  if (!m || !zone || !cfg) return null;
  const x0 = zone.rect.x - zone.rect.w / 2 + 1;
  const bayW = (zone.rect.w - 2) / cfg.bays;
  const n = Math.floor((x - x0) / bayW) + 1;
  return n >= 1 && n <= cfg.bays ? n : null;
}

/** A selectable object by id, including bays (which are not in the scene's pick list). */
export function resolveObject(zones: readonly Zone[], clips: readonly EventClip[], id: string): WorldObject | null {
  return allObjects(zones, clips).find((o) => o.id === id) ?? bayObject(zones, id);
}

/** The span that stores a bay, if the seeded slotting assigns one. */
export function spanAt(zones: readonly Zone[], ref: BayRef): SlotSpan | null {
  return slotSpans(zones).find((s) => s.zoneId === ref.zoneId && s.row === ref.row && ref.bay >= s.bayFrom && ref.bay <= s.bayTo) ?? null;
}

/** Parent in the zone, row, bay hierarchy; null for zones. */
export function parentOf(zones: readonly Zone[], clips: readonly EventClip[], id: string): string | null {
  const bay = parseBayId(id);
  if (bay) return bay.rowId;
  const o = resolveObject(zones, clips, id);
  return o && o.kind !== "zone" ? o.zoneId : null;
}

/** Previous and next objects of the same kind in a stable order: bays in a row, rows in a zone, docks, equipment. */
export function siblings(zones: readonly Zone[], clips: readonly EventClip[], id: string): { prev: string | null; next: string | null } {
  const o = resolveObject(zones, clips, id);
  if (!o) return { prev: null, next: null };
  let list: string[] = [];
  if (o.kind === "bay") {
    const ref = parseBayId(id)!;
    const cfg = rackConfig(zones.find((z) => z.id === ref.zoneId)!);
    list = Array.from({ length: cfg?.bays ?? 0 }, (_, i) => bayId(ref.rowId, i + 1));
  } else if (o.kind === "rack" || o.kind === "dock" || o.kind === "equipment") {
    list = worldObjects(zones).filter((x) => x.kind === o.kind && (o.kind !== "rack" || x.zoneId === o.zoneId)).map((x) => x.id);
  }
  const i = list.indexOf(id);
  return { prev: i > 0 ? list[i - 1]! : null, next: i >= 0 && i < list.length - 1 ? list[i + 1]! : null };
}

/** True if the id names a real object (zone, rack row, bay, dock, equipment or event trailer). */
export const isKnownObject = (zones: readonly Zone[], clips: readonly EventClip[], id: string): boolean => resolveObject(zones, clips, id) !== null;

/**
 * Overlapping objects under one pointer: a first click takes the nearest; clicking the same spot again moves to the next
 * one behind it, so every object stays reachable without a modifier key.
 */
export function cyclePick(candidates: readonly string[], selected: string | null, repeat: boolean): string | null {
  if (candidates.length === 0) return null;
  const base = selected ? (parseBayId(selected)?.rowId ?? selected) : null;
  const at = base ? candidates.indexOf(base) : -1;
  return repeat && at >= 0 ? candidates[(at + 1) % candidates.length]! : candidates[0]!;
}

export const zoneOf = (objects: readonly WorldObject[], id: string | null): string | null => {
  if (!id) return null;
  const bay = parseBayId(id);
  if (bay) return bay.zoneId;
  return objects.find((o) => o.id === id)?.zoneId ?? null;
};

/* ---------------------------------------------------------------- physical observations */

export interface Observation {
  /** `OBS-<count id>-<sku>` */
  id: string;
  countId: string;
  zoneId: string;
  sku: string;
  rowId: string;
  spanId: string;
  /** Units physically observed for this SKU at the count (not a ledger balance). */
  quantity: number;
  at: string;
  /** Ledger units for the SKU at the moment of the count, for comparison. */
  ledgerAtCount: number;
  variance: number;
  source: string;
  incidentId: string | null;
}

/**
 * Physical observations by SKU, split out of the existing zone cycle counts.
 * A count covers every SKU in the zone, so the seeded rule is: each slotted
 * SKU was observed at its ledger quantity at the count time, except the SKU of
 * the zone's detected incident, which takes the whole variance (the residual
 * between the count and the ledger). A zone with a residual and no incident
 * yields no observations, so nothing is invented. Quantities depend only on
 * the count and the ledger up to the count time, so a later compensation never
 * changes an observation: it changes the ledger, not what was observed.
 */
export function observations(state: OperationalState): Observation[] {
  const zones = state.zones.filter((z) => z.facilityId === FACILITY);
  const spans = slotSpans(zones);
  const out: Observation[] = [];
  for (const c of state.counts) {
    if (c.facilityId !== FACILITY) continue;
    const mine = spans.filter((s) => s.zoneId === c.zoneId);
    if (!mine.length) continue;
    const ledger = new Map(mine.map((s) => [s.sku, onHand(state, { sku: s.sku, zoneId: c.zoneId, at: c.at })]));
    const residual = c.countedUnits - [...ledger.values()].reduce((a, b) => a + b, 0);
    const incident = state.incidents.find((i) => i.zoneId === c.zoneId && i.detectedAt <= c.at && mine.some((s) => s.sku === i.sku));
    if (residual !== 0 && !incident) continue;
    for (const s of mine) {
      const ledgerAtCount = ledger.get(s.sku)!;
      const variance = incident && s.sku === incident.sku ? residual : 0;
      out.push({
        id: `OBS-${c.id}-${s.sku}`,
        countId: c.id,
        zoneId: c.zoneId,
        sku: s.sku,
        rowId: s.rowId,
        spanId: s.id,
        quantity: ledgerAtCount + variance,
        at: c.at,
        ledgerAtCount,
        variance,
        source: `Cycle count ${c.id}, split by SKU with the seeded rule documented in ARCHITECTURE.md`,
        incidentId: incident && s.sku === incident.sku ? incident.id : null,
      });
    }
  }
  return out;
}

/**
 * Observations an inspection shows: the latest count of each zone, plus every observation that differs from the ledger
 * (the evidence for a discrepancy). Older counts that matched the ledger stay available to the investigation workspace.
 */
export function displayedObservations(all: readonly Observation[]): Observation[] {
  const latest = new Map<string, string>();
  for (const o of all) if (!latest.has(o.zoneId) || o.at > latest.get(o.zoneId)!) latest.set(o.zoneId, o.at);
  return all.filter((o) => o.at === latest.get(o.zoneId) || o.variance !== 0);
}

/* ---------------------------------------------------------------- relations */

/** Rack row ids that hold a SKU. */
export function rowsHolding(zones: readonly Zone[], sku: string): string[] {
  return slotSpans(zones).filter((s) => s.sku === sku).map((s) => s.rowId);
}

/** Objects physically affected by an incident: its zone, the row and the span holding the SKU. */
export function incidentObjects(state: OperationalState, incidentId: string): string[] {
  const inc = state.incidents.find((i) => i.id === incidentId);
  if (!inc) return [];
  const zones = state.zones.filter((z) => z.facilityId === FACILITY);
  const spans = slotSpans(zones).filter((s) => s.zoneId === inc.zoneId && s.sku === inc.sku);
  return [inc.zoneId, ...spans.map((s) => s.rowId), ...spans.map((s) => s.id)];
}

/** The dock an event clip illustrates (the clip's truck stops at the door nearest the zone center). */
export function clipDock(zones: readonly Zone[], clip: EventClip): string | null {
  const kind = clip.kind === "delivery" ? "receiving" : "dispatch";
  const zone = zones.find((z) => z.kind === kind);
  if (!zone) return null;
  const docks = dockPositions(zones).filter((d) => d.zoneId === zone.id);
  if (!docks.length) return null;
  return docks.reduce((a, b) => (Math.abs(b.z - zone.rect.z) < Math.abs(a.z - zone.rect.z) ? b : a)).id;
}

/** Objects a transaction touches: its stock zone, the rack row holding its SKU, the activity station, the dock and the clip's trailer when it has one. */
export function transactionObjects(state: OperationalState, txnId: string, clips: readonly EventClip[]): string[] {
  const t = state.transactions.find((x) => x.id === txnId);
  if (!t) return [];
  const zones = state.zones.filter((z) => z.facilityId === FACILITY);
  const ids = new Set<string>();
  if (zones.some((z) => z.id === t.zoneId)) ids.add(t.zoneId);
  for (const s of slotSpans(zones)) if (s.zoneId === t.zoneId && s.sku === t.sku) ids.add(s.rowId);
  if (t.stationId && zones.some((z) => z.id === t.stationId)) ids.add(t.stationId);
  const clip = clips.find((c) => c.eventId === t.id);
  if (clip) {
    ids.add(vehicleId(t.id));
    const d = clipDock(zones, clip);
    if (d) ids.add(dockId(d));
  }
  return [...ids];
}

/* ---------------------------------------------------------------- inspection */

export interface Fact {
  label: string;
  /** Null means the information is not available in the demo data. */
  value: string | null;
  tone?: "good" | "bad";
  note?: string;
}

export interface InspectedTxn {
  txn: Transaction;
  hasClip: boolean;
  /** Why this posting is listed for the object. */
  relation: string;
}

export interface Inspection {
  object: WorldObject;
  /** Plain-language business significance. */
  significance: string;
  facts: Fact[];
  skus: { sku: string; name: string; units: number; where: string }[];
  transactions: InspectedTxn[];
  incidents: { id: string; title: string; status: "open" | "recovered"; relation: string; duplicateTxnId: string }[];
  /** Physical observations (counts split by SKU), kept apart from ledger balances. */
  observations: Observation[];
  /** Where the information comes from, shown on the panel. */
  source: string;
  /** True when the object is physically affected by an open incident. */
  affected: boolean;
}

const LIMIT = 6;

const recent = (txns: Transaction[]) => [...txns].sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id)).slice(0, LIMIT);
const TYPE_NAME: Record<Transaction["type"], string> = {
  receipt: "Receipt",
  sale: "Sale",
  adjustment: "Adjustment",
  transfer_out: "Transfer out",
  transfer_in: "Transfer in",
  compensation: "Compensation",
};
export const txnTypeName = (t: Transaction["type"]) => TYPE_NAME[t];

/** What the information panel may say about an object, all derived from the authoritative state. */
export function inspect(state: OperationalState, id: string, clips: readonly EventClip[], today: string): Inspection | null {
  const zones = state.zones.filter((z) => z.facilityId === FACILITY);
  const object = resolveObject(zones, clips, id);
  if (!object) return null;
  const clipIds = new Set(clips.map((c) => c.eventId));
  const spans = slotSpans(zones);
  const nameOf = (sku: string) => state.products.find((p) => p.sku === sku)?.name ?? "Unknown product";
  const zone = zones.find((z) => z.id === (object.kind === "zone" ? object.id : object.zoneId));
  const inFacility = state.transactions.filter((t) => t.facilityId === FACILITY);
  const wrap = (txns: Transaction[], relation: (t: Transaction) => string): InspectedTxn[] => recent(txns).map((txn) => ({ txn, hasClip: clipIds.has(txn.id), relation: relation(txn) }));
  const openIncidents = state.incidents.filter((i) => i.facilityId === FACILITY && incidentStatus(state, i) === "open");
  const affectedIds = new Set(openIncidents.flatMap((i) => incidentObjects(state, i.id)));
  const obs = displayedObservations(observations(state));
  const out: Inspection = { object, significance: "", facts: [], skus: [], transactions: [], incidents: [], observations: [], source: "", affected: affectedIds.has(id) };
  const incidentList = (sel: (i: (typeof state.incidents)[number]) => boolean, relation: string) =>
    state.incidents.filter((i) => i.facilityId === FACILITY && sel(i)).map((i) => ({ id: i.id, title: i.title, status: incidentStatus(state, i), relation, duplicateTxnId: i.duplicateTxnId }));

  if (object.kind === "zone" && zone) {
    if (zone.holdsStock) {
      const lines = state.openingStock.filter((l) => l.zoneId === zone.id);
      out.skus = lines.map((l) => {
        const span = spans.find((s) => s.zoneId === zone.id && s.sku === l.sku);
        return { sku: l.sku, name: nameOf(l.sku), units: onHand(state, { sku: l.sku, zoneId: zone.id }), where: span ? `Row ${span.row}, bays ${span.bayFrom} to ${span.bayTo}` : "Row not assigned" };
      });
      const count = latestCount(state, zone.id);
      const rec = isZoneReconciled(state, zone.id);
      out.facts = [
        { label: "Units on record", value: String(onHand(state, { zoneId: zone.id })) },
        { label: "Last count", value: count ? `${count.countedUnits} units, ${count.at.slice(0, 16).replace("T", " ")} UTC` : null },
        { label: "Reconciled", value: rec === undefined ? null : rec ? "Matches the count" : "Does not match the count", tone: rec === undefined ? undefined : rec ? "good" : "bad" },
      ];
      out.transactions = wrap(inFacility.filter((t) => t.zoneId === zone.id), () => "Posted against this zone");
      out.incidents = incidentList((i) => i.zoneId === zone.id, "Posted in this zone");
      out.observations = obs.filter((o) => o.zoneId === zone.id);
      out.significance = "A stock location: its units on record, rack rows and counts are all derived from the shared transaction history.";
    } else {
      const handled = inFacility.filter((t) => t.stationId === zone.id);
      out.facts = [
        { label: "Transactions handled today", value: String(handled.filter((t) => t.at >= today && t.at <= state.now).length) },
      ];
      out.transactions = wrap(handled, () => "Handled in this area");
      out.significance = "Work happens here, but the transaction history holds no stock in this area; transactions name it as the place the work was done.";
    }
    out.source = "Zones, transactions, counts and incidents (shared demo state).";
  } else if (object.kind === "rack" && zone) {
    const mine = spans.filter((s) => s.rowId === object.id);
    const skuSet = new Set(mine.map((s) => s.sku));
    out.skus = mine.map((s) => ({ sku: s.sku, name: nameOf(s.sku), units: onHand(state, { sku: s.sku, zoneId: s.zoneId }), where: `Bays ${s.bayFrom} to ${s.bayTo}, ${s.slots} pallet positions` }));
    out.facts = [
      { label: "Location", value: object.code },
      { label: "Zone", value: zone.name },
    ];
    out.transactions = wrap(inFacility.filter((t) => t.zoneId === zone.id && skuSet.has(t.sku)), (t) => `Transaction for ${productNameOf(t.sku)}, slotted in this row`);
    out.incidents = incidentList((i) => i.zoneId === zone.id && skuSet.has(i.sku), "A duplicate transaction touches a product stored here");
    out.observations = obs.filter((o) => o.rowId === object.id);
    out.significance = mine.length
      ? "A physical storage location. Rack rows are not separate recorded accounts: this row shows the recorded totals of the products the seeded layout slots here."
      : "A rack row with no product assigned in the seeded layout, so it holds no recorded stock.";
    out.source = "Rack layout and seeded slotting (fictional, validated), with recorded totals for the slotted products.";
  } else if (object.kind === "bay" && zone) {
    const ref = parseBayId(object.id)!;
    const span = spanAt(zones, ref);
    const units = span ? onHand(state, { sku: span.sku, zoneId: zone.id }) : null;
    out.facts = [
      { label: "Location", value: object.code },
    ];
    out.skus = span ? [{ sku: span.sku, name: nameOf(span.sku), units: units!, where: `Shared by bays ${span.bayFrom} to ${span.bayTo}, ${span.slots} pallet positions` }] : [];
    out.transactions = span ? wrap(inFacility.filter((t) => t.zoneId === zone.id && t.sku === span.sku), (t) => `Transaction for ${productNameOf(t.sku)}; the transaction history does not record which bay`) : [];
    out.incidents = span ? incidentList((i) => i.zoneId === zone.id && i.sku === span.sku, "A duplicate transaction touches the product stored here") : [];
    out.observations = span ? obs.filter((o) => o.spanId === span.id) : [];
    out.affected = span ? affectedIds.has(span.id) : false;
    out.significance = span
      ? "One structural bay of a rack row. The quantity belongs to the product and zone, not to the bay: any figure shown is the product total for all of its bays."
      : "A structural bay with no product assigned in the seeded layout, so it holds no recorded stock.";
    out.source = "Rack layout and seeded slotting (fictional, validated), with recorded totals for the slotted product.";
  } else if (object.kind === "dock" && zone) {
    const dock = dockPositions(zones).find((d) => dockId(d.id) === object.id) as Dock;
    const handled = inFacility.filter((t) => t.stationId === zone.id);
    const clip = clips.find((c) => clipDock(zones, c) === dock.id && c.kind === (zone.kind === "receiving" ? "delivery" : "dispatch"));
    out.facts = [
      { label: "Transactions handled by this area today", value: String(handled.filter((t) => t.at >= today && t.at <= state.now).length) },
      ...(clip ? [{ label: "Simulated movement shown here", value: `Illustrates ${clip.eventId}` }] : []),
    ];
    out.transactions = wrap(handled, (t) => (clip && t.id === clip.eventId ? "Its replay is shown at this door" : "Handled by this area; the door is not recorded"));
    out.significance = zone.kind === "receiving" ? "Inbound trailers unload here. A receipt raises recorded stock in a storage zone." : "Outbound trailers load here. A sale lowers recorded stock in a storage zone.";
    out.source = "Dock layout, area transactions and the replays derived from recorded transactions.";
  } else if (object.kind === "equipment") {
    const handled = zone ? inFacility.filter((t) => t.stationId === zone.id) : [];
    // Equipment has no records of its own, and the area's transactions are not about it, so none are listed.
    out.facts = zone ? [{ label: "Area", value: zone.name }] : [];
    void handled;
    out.significance = "Operational equipment shown for context. It has no record of its own, so no equipment-level figures are shown.";
    out.source = "Layout only (no recorded data for equipment).";
  } else if (object.kind === "vehicle") {
    const txn = state.transactions.find((t) => t.id === object.code);
    out.facts = txn
      ? [
          { label: "Recorded transaction", value: txn.id },
          { label: "Type", value: TYPE_NAME[txn.type] },
          { label: "Product", value: nameOf(txn.sku) },
          { label: "Quantity", value: String(txn.qty) },
          { label: "Document", value: txn.sourceRef },
          { label: txn.type === "receipt" ? "Supplier" : "Customer", value: txn.counterparty ?? null },
          { label: "Posted by", value: txn.actor },
          { label: "Time", value: `${txn.at.slice(0, 16).replace("T", " ")} UTC` },
        ]
      : [];
    out.transactions = txn ? [{ txn, hasClip: true, relation: "The transaction this trailer illustrates" }] : [];
    out.significance = "This trailer is a visual illustration of a recorded transaction. The business event is the transaction itself; the movement is simulated and records nothing.";
    out.source = "The recorded transaction named above.";
  }
  return out;
}

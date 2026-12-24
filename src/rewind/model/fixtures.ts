// Deterministic synthetic operating history for Acme Logistics Co.
// Seeded generation: the same seed always produces the same 30 days of
// postings, so every view, test and screenshot agrees on every number.
// Nothing here is real business data.

import { onHand } from "./engine.ts";
import type {
  CycleCount,
  Facility,
  FacilityId,
  IncidentSpec,
  NetworkSite,
  OperationalState,
  Product,
  Transaction,
  Zone,
  ZoneKind,
} from "./types.ts";

export const DEMO_NOW = "2026-11-30T15:00:00.000Z";
export const WINDOW_START = "2026-11-01T00:00:00.000Z";
export const SCENARIO_INCIDENT_ID = "INC-4471";
export const DEMO_SEED = 20193;

// The codes (den, col, aus, rtm) and their order are identifiers: history generation, transaction ids
// and stored records depend on them. Only the names and places changed.
export const facilities: readonly Facility[] = [
  { id: "den", name: "Los Angeles Distribution", city: "Los Angeles", state: "CA", country: "United States", role: "West Coast distribution", timeZone: "America/Los_Angeles", lat: 34.0522, lon: -118.2437, size: { w: 48, d: 30 } },
  { id: "col", name: "Chicago Distribution", city: "Chicago", state: "IL", country: "United States", role: "Midwest distribution", timeZone: "America/Chicago", lat: 41.8781, lon: -87.6298, size: { w: 48, d: 30 } },
  { id: "aus", name: "Atlanta Distribution", city: "Atlanta", state: "GA", country: "United States", role: "Southeast distribution", timeZone: "America/New_York", lat: 33.749, lon: -84.388, size: { w: 48, d: 30 } },
  { id: "rtm", name: "Dallas Hub", city: "Dallas", state: "TX", country: "United States", role: "Main distribution warehouse", timeZone: "America/Chicago", lat: 32.7767, lon: -96.797, size: { w: 48, d: 30 } },
];

/** Named places with no stock records: shown on the network map only, never counted as warehouses. */
export const networkSites: readonly NetworkSite[] = [
  { id: "sjc", city: "San Jose", state: "CA", role: "Technology headquarters", timeZone: "America/Los_Angeles", lat: 37.3382, lon: -121.8863 },
  { id: "nyc", city: "New York", state: "NY", role: "Northeast distribution", timeZone: "America/New_York", lat: 40.7128, lon: -74.006 },
];

const placeOf = (id: FacilityId) => facilities.find((f) => f.id === id)!;
/** The warehouse with the 3D model and the example incident. */
export const HUB_NAME = placeOf("rtm").name;
export const HUB_CITY = placeOf("rtm").city;

const ZONE_TEMPLATE: { kind: ZoneKind; suffix: string; code: string; name: string; holdsStock: boolean; rect: Zone["rect"] }[] = [
  { kind: "receiving", suffix: "rcv", code: "RCV", name: "Receiving docks", holdsStock: false, rect: { x: -20, z: 0, w: 7.5, d: 29 } },
  { kind: "storage", suffix: "sto-a", code: "STO-A", name: "Storage aisle A", holdsStock: true, rect: { x: -6, z: -7.5, w: 18, d: 13.5 } },
  { kind: "storage", suffix: "sto-b", code: "STO-B", name: "Storage aisle B", holdsStock: true, rect: { x: -6, z: 7.5, w: 18, d: 13.5 } },
  { kind: "picking", suffix: "pck", code: "PCK", name: "Pick face", holdsStock: true, rect: { x: 8.25, z: 0, w: 8, d: 29 } },
  { kind: "packing", suffix: "pak", code: "PAK", name: "Pack benches", holdsStock: false, rect: { x: 18.5, z: -7.5, w: 10, d: 13.5 } },
  { kind: "dispatch", suffix: "dsp", code: "DSP", name: "Dispatch docks", holdsStock: false, rect: { x: 18.5, z: 7.5, w: 10, d: 13.5 } },
];

export const zones: readonly Zone[] = facilities.flatMap((f) =>
  ZONE_TEMPLATE.map((t) => ({
    id: `${f.id}-${t.suffix}`,
    facilityId: f.id,
    kind: t.kind,
    code: t.code,
    name: t.name,
    holdsStock: t.holdsStock,
    rect: t.rect,
  })),
);

export const products: readonly Product[] = [
  { sku: "SKU-20193", name: "Steel Pallet Rack Beam", unitCost: 60 },
  { sku: "SKU-10432", name: "Insulated Shipping Liner", unitCost: 18 },
  { sku: "SKU-55210", name: "Industrial Vacuum Seal Bag", unitCost: 1.7 },
  { sku: "SKU-33310", name: "Corrugated Export Carton", unitCost: 2.4 },
  { sku: "SKU-88021", name: "Anti-Static Wrap Roll", unitCost: 14 },
  { sku: "SKU-61007", name: "Stretch Film 500 mm", unitCost: 22 },
  { sku: "SKU-47215", name: "Pallet Jack Wheel", unitCost: 35 },
  { sku: "SKU-72904", name: "Thermal Label Roll", unitCost: 6.5 },
];

const STOCK_SUFFIXES = ["sto-a", "sto-b", "pck"] as const;

/** Each SKU lives in one stock zone per facility. SKU-20193 at the Dallas hub lands in aisle B. */
export function stockZoneFor(facilityIndex: number, productIndex: number, facilityId: FacilityId): string {
  return `${facilityId}-${STOCK_SUFFIXES[(productIndex + facilityIndex + 1) % 3]}`;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DAY_MS = 86_400_000;
const PEOPLE = ["Maya Chen", "Jonah Ortiz", "Priya Raman", "Luis Ferreira"];

function iso(dayIndex: number, hour: number, minute: number, second = 0): string {
  return new Date(Date.parse(WINDOW_START) + dayIndex * DAY_MS + ((hour * 60 + minute) * 60 + second) * 1000).toISOString();
}

const TRANSFERS: { day: number; from: FacilityId; to: FacilityId; sku: string; qty: number; ref: string }[] = [
  { day: 4, from: "den", to: "aus", sku: "SKU-33310", qty: 240, ref: "TRF-1104" },
  { day: 8, from: "col", to: "rtm", sku: "SKU-10432", qty: 120, ref: "TRF-1108" },
  { day: 13, from: "aus", to: "col", sku: "SKU-61007", qty: 80, ref: "TRF-1113" },
  { day: 18, from: "rtm", to: "den", sku: "SKU-72904", qty: 200, ref: "TRF-1118" },
  { day: 22, from: "col", to: "den", sku: "SKU-88021", qty: 60, ref: "TRF-1122" },
  { day: 26, from: "den", to: "rtm", sku: "SKU-20193", qty: 60, ref: "TRF-1126" },
];

type Draft = Omit<Transaction, "id"> & { id?: string };

function generate(seed: number) {
  const rand = mulberry32(seed);
  const between = (lo: number, hi: number) => lo + rand() * (hi - lo);
  const opening: { sku: string; zoneId: string; qty: number }[] = [];
  const drafts: Draft[] = [];
  const nowMs = Date.parse(DEMO_NOW);
  let docSeq = 40000;

  facilities.forEach((facility, fi) => {
    products.forEach((product, pi) => {
      const zoneId = stockZoneFor(fi, pi, facility.id);
      const openQty =
        product.sku === "SKU-20193" ? 520 : Math.round(between(400, 1200) / 10) * 10;
      opening.push({ sku: product.sku, zoneId, qty: openQty });
      let running = openQty;

      for (let day = 0; day < 30; day++) {
        const outgoing = TRANSFERS.find((t) => t.day === day && t.from === facility.id && t.sku === product.sku);
        const incoming = TRANSFERS.find((t) => t.day + 1 === day && t.to === facility.id && t.sku === product.sku);

        if (running < openQty * 0.45 || (outgoing && running < outgoing.qty + openQty * 0.2)) {
          const qty = Math.round((openQty * 0.6) / 10) * 10;
          drafts.push({
            at: iso(day, 6, Math.floor(between(0, 59))),
            type: "receipt",
            sku: product.sku,
            facilityId: facility.id,
            zoneId,
            stationId: `${facility.id}-rcv`,
            qty,
            actor: "Dock terminal D2",
            sourceRef: `PO-${docSeq++}`,
          });
          running += qty;
        }
        if (incoming) {
          drafts.push({
            at: iso(day, 11, 0),
            type: "transfer_in",
            sku: product.sku,
            facilityId: facility.id,
            zoneId,
            stationId: `${facility.id}-rcv`,
            qty: incoming.qty,
            actor: "Dock terminal D2",
            sourceRef: incoming.ref,
          });
          running += incoming.qty;
        }
        if (outgoing) {
          drafts.push({
            at: iso(day, 10, 0),
            type: "transfer_out",
            sku: product.sku,
            facilityId: facility.id,
            zoneId,
            stationId: `${facility.id}-dsp`,
            qty: -outgoing.qty,
            actor: PEOPLE[fi % PEOPLE.length]!,
            sourceRef: outgoing.ref,
          });
          running -= outgoing.qty;
        }
        const sales = 1 + Math.floor(rand() * 3);
        for (let s = 0; s < sales; s++) {
          const at = iso(day, 8 + Math.floor(rand() * 12), Math.floor(rand() * 60));
          const qty = Math.min(running, Math.max(1, Math.round(openQty * between(0.015, 0.05))));
          if (Date.parse(at) > nowMs || qty <= 0) continue;
          drafts.push({
            at,
            type: "sale",
            sku: product.sku,
            facilityId: facility.id,
            zoneId,
            stationId: `${facility.id}-dsp`,
            qty: -qty,
            actor: "ERP integration",
            sourceRef: `SO-${docSeq++}`,
          });
          running -= qty;
        }
      }
    });
  });

  return { opening, drafts: drafts.filter((d) => Date.parse(d.at) <= nowMs) };
}

/** Hand-authored incidents layered on top of the generated history. */
const SCENARIO: Transaction[] = [
  // Resolved: purchase receipt posted twice at Los Angeles, compensated 26 minutes later.
  { id: "TX-61402", at: "2026-11-12T09:14:02.000Z", type: "receipt", sku: "SKU-55210", facilityId: "den", zoneId: "den-pck", stationId: "den-rcv", qty: 120, actor: "Dock terminal D2", sourceRef: "PO-4410" },
  { id: "TX-61403", at: "2026-11-12T09:14:09.000Z", type: "receipt", sku: "SKU-55210", facilityId: "den", zoneId: "den-pck", stationId: "den-rcv", qty: 120, actor: "Dock terminal D2", sourceRef: "PO-4410" },
  { id: "TX-C61403", at: "2026-11-12T09:40:00.000Z", type: "compensation", sku: "SKU-55210", facilityId: "den", zoneId: "den-pck", qty: -120, actor: "Priya Raman", sourceRef: "RCV-INC-4402", compensates: "TX-61403" },
  // Resolved: sales order posted twice at Atlanta, compensated 29 minutes later.
  { id: "TX-79120", at: "2026-11-24T16:02:11.000Z", type: "sale", sku: "SKU-10432", facilityId: "aus", zoneId: "aus-sto-a", stationId: "aus-dsp", qty: -24, actor: "ERP integration", sourceRef: "SO-77812" },
  { id: "TX-79121", at: "2026-11-24T16:02:40.000Z", type: "sale", sku: "SKU-10432", facilityId: "aus", zoneId: "aus-sto-a", stationId: "aus-dsp", qty: -24, actor: "ERP integration", sourceRef: "SO-77812" },
  { id: "TX-C79121", at: "2026-11-24T16:31:00.000Z", type: "compensation", sku: "SKU-10432", facilityId: "aus", zoneId: "aus-sto-a", qty: 24, actor: "Jonah Ortiz", sourceRef: "RCV-INC-4436", compensates: "TX-79121" },
  // Legitimate supplier delivery that the guided investigation follows (stage 2).
  { id: "TX-88190", at: "2026-11-30T09:12:00.000Z", type: "receipt", sku: "SKU-20193", facilityId: "rtm", zoneId: "rtm-sto-b", stationId: "rtm-rcv", qty: 120, actor: "Dock terminal D2", sourceRef: "PO-51204", counterparty: "Nordhaven Steel Supply (fictional)" },
  // Open: damage write-off ADJ-8821 posted twice by a scanner retry at the Dallas hub.
  { id: "TX-88213", at: "2026-11-30T14:04:51.000Z", type: "adjustment", sku: "SKU-20193", facilityId: "rtm", zoneId: "rtm-sto-b", qty: -86, actor: "Scanner RT-07", sourceRef: "ADJ-8821" },
  { id: "TX-88214", at: "2026-11-30T14:05:03.000Z", type: "adjustment", sku: "SKU-20193", facilityId: "rtm", zoneId: "rtm-sto-b", qty: -86, actor: "Scanner RT-07", sourceRef: "ADJ-8821" },
  // Legitimate sale after the duplicate. Recovery must leave it untouched.
  { id: "TX-88219", at: "2026-11-30T14:12:00.000Z", type: "sale", sku: "SKU-20193", facilityId: "rtm", zoneId: "rtm-sto-b", stationId: "rtm-dsp", qty: -40, actor: "ERP integration", sourceRef: "SO-90412" },
];

/** Ids of the hand-authored scenario postings, so provenance can say which postings were authored rather than generated. */
export const SCENARIO_TXN_IDS: readonly string[] = SCENARIO.map((t) => t.id);

export const incidents: readonly IncidentSpec[] = [
  { id: "INC-4402", title: "Purchase receipt PO-4410 posted twice", facilityId: "den", zoneId: "den-pck", sku: "SKU-55210", originalTxnId: "TX-61402", duplicateTxnId: "TX-61403", detectedAt: "2026-11-12T09:16:30.000Z", detectedBy: "Duplicate posting check" },
  { id: "INC-4436", title: "Sales order SO-77812 posted twice", facilityId: "aus", zoneId: "aus-sto-a", sku: "SKU-10432", originalTxnId: "TX-79120", duplicateTxnId: "TX-79121", detectedAt: "2026-11-24T16:04:05.000Z", detectedBy: "Duplicate posting check" },
  { id: SCENARIO_INCIDENT_ID, title: "Damage write-off ADJ-8821 posted twice", facilityId: "rtm", zoneId: "rtm-sto-b", sku: "SKU-20193", originalTxnId: "TX-88213", duplicateTxnId: "TX-88214", detectedAt: "2026-11-30T14:13:20.000Z", detectedBy: "Duplicate posting check" },
];

function buildCounts(base: OperationalState): CycleCount[] {
  const counts: CycleCount[] = [];
  const stockZones = base.zones.filter((z) => z.holdsStock);
  stockZones.forEach((zone, zi) => {
    for (let day = 0; day < 30; day++) {
      if ((day + zi) % 3 !== 0) continue;
      const at = iso(day, 6, 30);
      counts.push({ id: `CC-${zone.id}-${day + 1}`, facilityId: zone.facilityId, zoneId: zone.id, at, countedUnits: onHand(base, { zoneId: zone.id, at }) });
    }
  });
  // The afternoon recount that exposed INC-4471: the shelf holds 86 more beams than the ledger says.
  const recountAt = "2026-11-30T14:30:00.000Z";
  counts.push({
    id: "CC-rtm-sto-b-30b",
    facilityId: "rtm",
    zoneId: "rtm-sto-b",
    at: recountAt,
    countedUnits: onHand(base, { zoneId: "rtm-sto-b", at: recountAt }) + 86,
  });
  return counts;
}

export function createDemoState(seed = DEMO_SEED): OperationalState {
  const { opening, drafts } = generate(seed);
  const generated = drafts
    .sort((a, b) => a.at.localeCompare(b.at))
    .map((d, i) => ({ ...d, id: `TX-${200001 + i}` }));
  const transactions = [...generated, ...SCENARIO].sort((a, b) => a.at.localeCompare(b.at));
  const base: OperationalState = {
    now: DEMO_NOW,
    windowStart: WINDOW_START,
    facilities,
    zones,
    products,
    openingStock: opening,
    transactions,
    counts: [],
    incidents,
  };
  return { ...base, counts: buildCounts(base) };
}

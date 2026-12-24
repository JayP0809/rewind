// Shared operational model for Rewind.
// Every visual representation (3D scene, floor plan, modules, charts) reads
// from one OperationalState so values cannot drift between components.
// All data is synthetic. See ARCHITECTURE.md for the simulation boundary.

export type FacilityId = "den" | "col" | "aus" | "rtm";

export interface Facility {
  /** Stable internal code. Kept across location changes: "rtm" is the Dallas hub. */
  id: FacilityId;
  name: string;
  city: string;
  /** US state abbreviation. */
  state: string;
  country: string;
  /** What this site does in the network, in everyday words. */
  role: string;
  /** IANA zone of the city. Postings are stored and shown in UTC; this gives local time. */
  timeZone: string;
  /** Real coordinates of the city the fictional facility is placed in. */
  lat: number;
  lon: number;
  /** Floor size in meters (x by z), used by the spatial views. */
  size: { w: number; d: number };
}

/** A named place on the network map that holds no stock and has no transaction history. */
export interface NetworkSite {
  id: string;
  city: string;
  state: string;
  role: string;
  timeZone: string;
  lat: number;
  lon: number;
}

export type ZoneKind = "receiving" | "storage" | "picking" | "packing" | "dispatch";

export interface Zone {
  id: string;
  facilityId: FacilityId;
  kind: ZoneKind;
  code: string;
  name: string;
  /** Holds ledger stock (storage and picking) or is an activity area only. */
  holdsStock: boolean;
  /** Floor rectangle in meters, centered on the facility origin. */
  rect: { x: number; z: number; w: number; d: number };
}

export interface Product {
  sku: string;
  name: string;
  unitCost: number;
}

export type TransactionType =
  | "receipt"
  | "sale"
  | "adjustment"
  | "transfer_out"
  | "transfer_in"
  | "compensation";

export interface Transaction {
  id: string;
  /** ISO 8601, UTC. */
  at: string;
  type: TransactionType;
  sku: string;
  facilityId: FacilityId;
  /** Stock location the quantity is posted against. */
  zoneId: string;
  /** Activity area where the work happened (dock, pack bench), if different. */
  stationId?: string;
  /** Signed unit change. */
  qty: number;
  actor: string;
  /** Business document the posting came from (PO, SO, ADJ, TRF). */
  sourceRef: string;
  /** For compensations: the transaction this one neutralizes. */
  compensates?: string;
  /** Fictional supplier or customer named on the source document, when relevant. */
  counterparty?: string;
}

export interface CycleCount {
  id: string;
  facilityId: FacilityId;
  zoneId: string;
  at: string;
  /** Physically counted units across every SKU in the zone. */
  countedUnits: number;
}

export interface IncidentSpec {
  id: string;
  title: string;
  facilityId: FacilityId;
  zoneId: string;
  sku: string;
  originalTxnId: string;
  duplicateTxnId: string;
  detectedAt: string;
  detectedBy: string;
}

export interface OperationalState {
  /** Fixed demo clock so every render and test is deterministic. */
  now: string;
  windowStart: string;
  facilities: readonly Facility[];
  zones: readonly Zone[];
  products: readonly Product[];
  /** Units per sku per zone at windowStart. */
  openingStock: readonly { sku: string; zoneId: string; qty: number }[];
  /** Append-only. Corrections add compensations; nothing is edited or removed. */
  transactions: readonly Transaction[];
  counts: readonly CycleCount[];
  incidents: readonly IncidentSpec[];
}

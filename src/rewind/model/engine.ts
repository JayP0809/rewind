// Pure functions over OperationalState. No function here mutates its input:
// recovery returns a new state with an appended compensating transaction.

import type {
  CycleCount,
  FacilityId,
  IncidentSpec,
  OperationalState,
  Transaction,
  Zone,
} from "./types.ts";

export interface StockQuery {
  sku?: string;
  facilityId?: FacilityId;
  zoneId?: string;
  /** Inclusive upper bound, ISO. Defaults to state.now. */
  at?: string;
}

function zoneFacility(state: OperationalState, zoneId: string): FacilityId | undefined {
  return state.zones.find((z) => z.id === zoneId)?.facilityId;
}

/** Ledger on-hand: opening stock plus every posting up to `at`. */
export function onHand(state: OperationalState, query: StockQuery = {}): number {
  const at = query.at ?? state.now;
  let total = 0;
  for (const line of state.openingStock) {
    if (query.sku && line.sku !== query.sku) continue;
    if (query.zoneId && line.zoneId !== query.zoneId) continue;
    if (query.facilityId && zoneFacility(state, line.zoneId) !== query.facilityId) continue;
    total += line.qty;
  }
  for (const t of state.transactions) {
    if (t.at > at) continue;
    if (query.sku && t.sku !== query.sku) continue;
    if (query.zoneId && t.zoneId !== query.zoneId) continue;
    if (query.facilityId && t.facilityId !== query.facilityId) continue;
    total += t.qty;
  }
  return total;
}

/**
 * Corrected on-hand at `at`: the ledger as of `at`, plus every compensation
 * posted so far (up to now) that neutralizes a posting made on or before `at`.
 * This answers "what should the ledger have said at that moment?"
 */
export function correctedOnHand(state: OperationalState, query: StockQuery = {}): number {
  const at = query.at ?? state.now;
  let total = onHand(state, query);
  for (const comp of state.transactions) {
    if (comp.type !== "compensation" || !comp.compensates) continue;
    if (comp.at <= at) continue; // already inside the ledger total
    const target = state.transactions.find((t) => t.id === comp.compensates);
    if (!target || target.at > at) continue;
    if (query.sku && comp.sku !== query.sku) continue;
    if (query.zoneId && comp.zoneId !== query.zoneId) continue;
    if (query.facilityId && comp.facilityId !== query.facilityId) continue;
    total += comp.qty;
  }
  return total;
}

export function isCompensated(state: OperationalState, txnId: string): boolean {
  return state.transactions.some((t) => t.type === "compensation" && t.compensates === txnId);
}

export interface DuplicateCandidate {
  original: Transaction;
  duplicate: Transaction;
  compensated: boolean;
}

/** Same document posted twice: same sourceRef, sku, zone and quantity within five minutes. */
export function detectDuplicatePostings(state: OperationalState): DuplicateCandidate[] {
  const windowMs = 5 * 60 * 1000;
  const bySource = new Map<string, Transaction[]>();
  for (const t of state.transactions) {
    if (t.type === "compensation") continue;
    const key = `${t.sourceRef}|${t.sku}|${t.zoneId}|${t.qty}`;
    const list = bySource.get(key);
    if (list) list.push(t);
    else bySource.set(key, [t]);
  }
  const found: DuplicateCandidate[] = [];
  for (const list of bySource.values()) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => a.at.localeCompare(b.at));
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1]!;
      const cur = sorted[i]!;
      if (Date.parse(cur.at) - Date.parse(prev.at) <= windowMs) {
        found.push({ original: prev, duplicate: cur, compensated: isCompensated(state, cur.id) });
      }
    }
  }
  return found.sort((a, b) => a.duplicate.at.localeCompare(b.duplicate.at));
}

export type IncidentStatus = "open" | "recovered";

export function incidentStatus(state: OperationalState, incident: IncidentSpec): IncidentStatus {
  return isCompensated(state, incident.duplicateTxnId) ? "recovered" : "open";
}

export function getTxn(state: OperationalState, id: string): Transaction {
  const t = state.transactions.find((x) => x.id === id);
  if (!t) throw new Error(`Unknown transaction ${id}`);
  return t;
}

export function unitCost(state: OperationalState, sku: string): number {
  return state.products.find((p) => p.sku === sku)?.unitCost ?? 0;
}

export interface RecoveryCheck {
  label: string;
  pass: boolean;
}

export interface RecoveryPreview {
  incident: IncidentSpec;
  duplicate: Transaction;
  compensation: Transaction;
  /** SKU units in the affected zone, ledger now vs after compensation. */
  before: number;
  after: number;
  valueImpact: number;
  /** Legitimate postings after the duplicate that stay untouched. */
  preserved: Transaction[];
  checks: RecoveryCheck[];
  canApply: boolean;
  /**
   * Not a check: applying only appends `compensation`; no existing posting is edited or removed.
   * This is how applyRecovery is written, and Recovery Center verifies it after approval.
   */
  appendOnly: true;
}

export function previewRecovery(
  state: OperationalState,
  incidentId: string,
  approvedBy = "Demo operator",
): RecoveryPreview {
  const incident = state.incidents.find((i) => i.id === incidentId);
  if (!incident) throw new Error(`Unknown incident ${incidentId}`);
  const duplicate = getTxn(state, incident.duplicateTxnId);
  const original = getTxn(state, incident.originalTxnId);
  const compensation: Transaction = {
    id: `TX-C${duplicate.id.replace(/^TX-/, "")}`,
    at: state.now,
    type: "compensation",
    sku: duplicate.sku,
    facilityId: duplicate.facilityId,
    zoneId: duplicate.zoneId,
    qty: -duplicate.qty,
    actor: approvedBy,
    sourceRef: `RCV-${incident.id}`,
    compensates: duplicate.id,
  };
  const before = onHand(state, { sku: duplicate.sku, zoneId: duplicate.zoneId });
  const after = before + compensation.qty;
  const preserved = state.transactions.filter(
    (t) =>
      t.sku === duplicate.sku &&
      t.zoneId === duplicate.zoneId &&
      t.at > duplicate.at &&
      t.type !== "compensation",
  );
  const alreadyDone = isCompensated(state, duplicate.id);
  // The duplicate detector must independently pair the same two postings, the incident record
  // must describe the posting it flags, the compensation id must be unused, and the SKU must have an
  // opening balance in the zone so the before and after figures are reconstructable.
  const detected = detectDuplicatePostings(state).some((d) => d.original.id === original.id && d.duplicate.id === duplicate.id);
  const checks: RecoveryCheck[] = [
    {
      label: "Duplicate matches the original document, SKU, quantity and location",
      pass:
        original.sourceRef === duplicate.sourceRef &&
        original.sku === duplicate.sku &&
        original.qty === duplicate.qty &&
        original.zoneId === duplicate.zoneId &&
        original.at <= duplicate.at,
    },
    { label: "The duplicate check independently pairs these two postings", pass: detected || alreadyDone },
    {
      label: "The incident record names the flagged posting's SKU, zone and facility",
      pass: incident.sku === duplicate.sku && incident.zoneId === duplicate.zoneId && incident.facilityId === duplicate.facilityId,
    },
    { label: "Not already compensated", pass: !alreadyDone },
    { label: "Compensation id is not already in the ledger", pass: !state.transactions.some((t) => t.id === compensation.id) },
    {
      label: "An opening balance is recorded for the SKU in this zone",
      pass: state.openingStock.some((l) => l.sku === duplicate.sku && l.zoneId === duplicate.zoneId),
    },
    { label: "Resulting stock is not negative", pass: after >= 0 },
  ];
  return {
    incident,
    duplicate,
    compensation,
    before,
    after,
    valueImpact: compensation.qty * unitCost(state, duplicate.sku),
    preserved,
    checks,
    canApply: checks.every((c) => c.pass),
    appendOnly: true,
  };
}

/** Appends the compensating transaction. Refuses (fails closed) if any check fails. */
export function applyRecovery(
  state: OperationalState,
  incidentId: string,
  approvedBy?: string,
): OperationalState {
  const preview = previewRecovery(state, incidentId, approvedBy);
  if (!preview.canApply) {
    throw new Error(`Recovery for ${incidentId} failed validation`);
  }
  return { ...state, transactions: [...state.transactions, preview.compensation] };
}

export interface ZoneSummary {
  zone: Zone;
  units: number;
  /** Postings (stock zones) or handled postings (activity zones) since `since`. */
  activity: number;
  openIncidentIds: string[];
}

export function zoneSummaries(
  state: OperationalState,
  facilityId: FacilityId,
  since: string,
): ZoneSummary[] {
  return state.zones
    .filter((z) => z.facilityId === facilityId)
    .map((zone) => {
      const activity = state.transactions.filter(
        (t) =>
          t.at >= since &&
          t.at <= state.now &&
          (zone.holdsStock ? t.zoneId === zone.id : t.stationId === zone.id),
      ).length;
      return {
        zone,
        units: zone.holdsStock ? onHand(state, { zoneId: zone.id }) : 0,
        activity,
        openIncidentIds: state.incidents
          .filter((i) => i.zoneId === zone.id && incidentStatus(state, i) === "open")
          .map((i) => i.id),
      };
    });
}

export function latestCount(
  state: OperationalState,
  zoneId: string,
  before = state.now,
): CycleCount | undefined {
  let latest: CycleCount | undefined;
  for (const c of state.counts) {
    if (c.zoneId !== zoneId || c.at > before) continue;
    if (!latest || c.at > latest.at) latest = c;
  }
  return latest;
}

/** A zone is reconciled when its latest physical count equals the corrected ledger at count time. */
export function isZoneReconciled(state: OperationalState, zoneId: string): boolean | undefined {
  const count = latestCount(state, zoneId);
  if (!count) return undefined;
  return correctedOnHand(state, { zoneId, at: count.at }) === count.countedUnits;
}

export interface IntegrityRings {
  /** Stock zones physically counted within the range. */
  counted: { value: number; total: number };
  /** Of the counted zones, how many match the corrected ledger. */
  reconciled: { value: number; total: number };
  /** Units affected by duplicate incidents detected in range, and how many are restored. */
  recovered: { value: number; total: number };
}

export function integrityRings(state: OperationalState, since: string, facilityId?: FacilityId): IntegrityRings {
  const stockZones = state.zones.filter((z) => z.holdsStock && (!facilityId || z.facilityId === facilityId));
  const countedZones = stockZones.filter((z) =>
    state.counts.some((c) => c.zoneId === z.id && c.at >= since && c.at <= state.now),
  );
  const reconciled = countedZones.filter((z) => isZoneReconciled(state, z.id) === true);
  let affected = 0;
  let restored = 0;
  for (const incident of state.incidents) {
    if (incident.detectedAt < since || incident.detectedAt > state.now) continue;
    if (facilityId && incident.facilityId !== facilityId) continue;
    const units = Math.abs(getTxn(state, incident.duplicateTxnId).qty);
    affected += units;
    if (incidentStatus(state, incident) === "recovered") restored += units;
  }
  return {
    counted: { value: countedZones.length, total: stockZones.length },
    reconciled: { value: reconciled.length, total: countedZones.length },
    recovered: { value: restored, total: affected },
  };
}

export function transactionsBetween(
  state: OperationalState,
  since: string,
  filter: { facilityId?: FacilityId; sku?: string } = {},
): Transaction[] {
  return state.transactions
    .filter(
      (t) =>
        t.at >= since &&
        t.at <= state.now &&
        (!filter.facilityId || t.facilityId === filter.facilityId) &&
        (!filter.sku || t.sku === filter.sku),
    )
    .sort((a, b) => b.at.localeCompare(a.at));
}

export interface SeriesPoint {
  at: string;
  ledger: number;
  corrected: number;
}

/** Evenly spaced samples of ledger and corrected on-hand between since and now. */
export function stockSeries(
  state: OperationalState,
  query: Omit<StockQuery, "at">,
  since: string,
  points: number,
): SeriesPoint[] {
  const start = Date.parse(since);
  const end = Date.parse(state.now);
  const step = (end - start) / (points - 1);
  const out: SeriesPoint[] = [];
  for (let i = 0; i < points; i++) {
    const at = new Date(start + step * i).toISOString();
    out.push({
      at,
      ledger: onHand(state, { ...query, at }),
      corrected: correctedOnHand(state, { ...query, at }),
    });
  }
  return out;
}

export interface FlowTotals {
  receipts: number;
  sales: number;
  transfersIn: number;
  transfersOut: number;
  adjustments: number;
  compensations: number;
}

/** Unit volumes by posting type since `since`. Quantities are absolute. */
export function flowTotals(
  state: OperationalState,
  since: string,
  facilityId?: FacilityId,
): FlowTotals {
  const totals: FlowTotals = {
    receipts: 0,
    sales: 0,
    transfersIn: 0,
    transfersOut: 0,
    adjustments: 0,
    compensations: 0,
  };
  for (const t of transactionsBetween(state, since, { facilityId })) {
    const q = Math.abs(t.qty);
    if (t.type === "receipt") totals.receipts += q;
    else if (t.type === "sale") totals.sales += q;
    else if (t.type === "transfer_in") totals.transfersIn += q;
    else if (t.type === "transfer_out") totals.transfersOut += q;
    else if (t.type === "adjustment") totals.adjustments += q;
    else totals.compensations += q;
  }
  return totals;
}

export interface TransferLink {
  ref: string;
  from: FacilityId;
  to: FacilityId;
  sku: string;
  qty: number;
  at: string;
}

/** Inter-facility transfers, paired by document reference. */
export function transferLinks(state: OperationalState, since: string): TransferLink[] {
  const outs = state.transactions.filter((t) => t.type === "transfer_out" && t.at >= since && t.at <= state.now);
  return outs.flatMap((o) => {
    const inbound = state.transactions.find((t) => t.type === "transfer_in" && t.sourceRef === o.sourceRef);
    return inbound ? [{ ref: o.sourceRef, from: o.facilityId, to: inbound.facilityId, sku: o.sku, qty: -o.qty, at: o.at }] : [];
  });
}

/* ---------- Further selectors ---------- */

export type HeatMetric = "inventory" | "activity" | "incidents";

export interface ZoneHeat {
  zoneId: string;
  /** Null when the metric does not apply to the zone (for example stock density in a dock). */
  value: number | null;
  /** 0..1 relative to the highest zone in the same facility and metric. */
  intensity: number;
}

export const HEAT_METRICS: Record<HeatMetric, { label: string; unit: string; definition: string }> = {
  inventory: {
    label: "How full",
    unit: "units per m²",
    definition: "Units on record in the area divided by its floor area. Darker means more stock per square metre.",
  },
  activity: {
    label: "How busy",
    unit: "transactions",
    definition: "Transactions in the selected period that either use the area as their stock location or were handled there. Darker means more activity.",
  },
  incidents: {
    label: "Problem spots",
    unit: "units affected",
    definition: "Units affected by entries recorded twice, found in the selected period, whether still open or already fixed. Darker means more units affected.",
  },
};

export function zoneHeat(state: OperationalState, facilityId: FacilityId, metric: HeatMetric, since: string): ZoneHeat[] {
  const zones = state.zones.filter((z) => z.facilityId === facilityId);
  const values = zones.map((zone) => {
    if (metric === "inventory") {
      if (!zone.holdsStock) return null;
      return onHand(state, { zoneId: zone.id }) / (zone.rect.w * zone.rect.d);
    }
    if (metric === "activity") {
      return state.transactions.filter(
        (t) => t.at >= since && t.at <= state.now && (t.zoneId === zone.id || t.stationId === zone.id),
      ).length;
    }
    let units = 0;
    for (const i of state.incidents) {
      if (i.zoneId !== zone.id || i.detectedAt < since || i.detectedAt > state.now) continue;
      units += Math.abs(getTxn(state, i.duplicateTxnId).qty);
    }
    return units;
  });
  const max = Math.max(0, ...values.map((v) => v ?? 0));
  return zones.map((zone, i) => {
    const value = values[i] ?? null;
    return { zoneId: zone.id, value, intensity: value === null || max === 0 ? 0 : value / max };
  });
}

export interface ZoneEvent {
  txn: Transaction;
  /** Ledger units for the same sku and zone immediately after this posting. */
  balanceAfter: number;
}

/** Postings for one sku in one zone since `since`, oldest first, with the running ledger balance. */
export function zoneEvents(state: OperationalState, zoneId: string, sku: string, since: string): ZoneEvent[] {
  return state.transactions
    .filter((t) => t.zoneId === zoneId && t.sku === sku && t.at >= since && t.at <= state.now)
    .sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
    .map((txn) => ({ txn, balanceAfter: onHand(state, { zoneId, sku, at: txn.at }) }));
}

export interface FacilitySummary {
  facilityId: FacilityId;
  units: number;
  value: number;
  postings: number;
  openIncidents: number;
  recoveredIncidents: number;
  reconciledZones: number;
  countedZones: number;
}

export function facilitySummary(state: OperationalState, facilityId: FacilityId, since: string): FacilitySummary {
  let value = 0;
  for (const p of state.products) value += onHand(state, { facilityId, sku: p.sku }) * p.unitCost;
  const incidents = state.incidents.filter((i) => i.facilityId === facilityId);
  const stockZones = state.zones.filter((z) => z.facilityId === facilityId && z.holdsStock);
  const reconciled = stockZones.map((z) => isZoneReconciled(state, z.id));
  return {
    facilityId,
    units: onHand(state, { facilityId }),
    value,
    postings: transactionsBetween(state, since, { facilityId }).length,
    openIncidents: incidents.filter((i) => incidentStatus(state, i) === "open").length,
    recoveredIncidents: incidents.filter((i) => incidentStatus(state, i) === "recovered").length,
    reconciledZones: reconciled.filter((r) => r === true).length,
    countedZones: reconciled.filter((r) => r !== undefined).length,
  };
}

export type GraphNodeKind =
  | "facility"
  | "zone"
  | "product"
  | "original"
  | "duplicate"
  | "later"
  | "incident"
  | "count"
  | "compensation";

export interface GraphNode {
  id: string;
  kind: GraphNodeKind;
  label: string;
  detail: string;
  at?: string;
}

export type GraphEdgeKind = "structure" | "evidence" | "correction" | "sequence";

export interface GraphEdge {
  from: string;
  to: string;
  relation: string;
  /** "sequence" edges record order only and never imply causation. */
  kind: GraphEdgeKind;
}

/** Relationships around one incident, derived only from recorded facts. */
export function incidentGraph(state: OperationalState, incidentId: string): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const incident = state.incidents.find((i) => i.id === incidentId);
  if (!incident) throw new Error(`Unknown incident ${incidentId}`);
  const original = getTxn(state, incident.originalTxnId);
  const duplicate = getTxn(state, incident.duplicateTxnId);
  const zone = state.zones.find((z) => z.id === incident.zoneId)!;
  const facility = state.facilities.find((f) => f.id === incident.facilityId)!;
  const product = state.products.find((p) => p.sku === incident.sku)!;
  const later = state.transactions.filter(
    (t) => t.zoneId === zone.id && t.sku === product.sku && t.at > duplicate.at && t.type !== "compensation" && t.at <= state.now,
  );
  const compensation = state.transactions.find((t) => t.compensates === duplicate.id);
  const recount = state.counts.find((c) => c.zoneId === zone.id && c.at > duplicate.at && c.at <= state.now);

  const nodes: GraphNode[] = [
    { id: facility.id, kind: "facility", label: facility.name, detail: `${facility.city}, ${facility.country}` },
    { id: zone.id, kind: "zone", label: zone.name, detail: zone.code },
    { id: product.sku, kind: "product", label: product.sku, detail: product.name },
    { id: original.id, kind: "original", label: original.id, detail: `${original.sourceRef}, ${original.qty} units`, at: original.at },
    { id: duplicate.id, kind: "duplicate", label: duplicate.id, detail: `${duplicate.sourceRef} again, ${duplicate.qty} units`, at: duplicate.at },
    ...later.map((t) => ({ id: t.id, kind: "later" as const, label: t.id, detail: `${t.type}, ${t.qty} units`, at: t.at })),
    { id: incident.id, kind: "incident", label: incident.id, detail: incident.detectedBy, at: incident.detectedAt },
  ];
  const edges: GraphEdge[] = [
    { from: zone.id, to: facility.id, relation: "part of", kind: "structure" },
    { from: original.id, to: zone.id, relation: "posted to", kind: "structure" },
    { from: duplicate.id, to: zone.id, relation: "posted to", kind: "structure" },
    { from: original.id, to: product.sku, relation: "changes stock of", kind: "structure" },
    { from: duplicate.id, to: product.sku, relation: "changes stock of", kind: "structure" },
    { from: duplicate.id, to: original.id, relation: `same document ${duplicate.sourceRef}`, kind: "evidence" },
    { from: incident.id, to: duplicate.id, relation: "flags", kind: "evidence" },
    ...later.map((t) => ({ from: t.id, to: duplicate.id, relation: "posted later, independent", kind: "sequence" as const })),
    ...later.map((t) => ({ from: t.id, to: zone.id, relation: "posted to", kind: "structure" as const })),
  ];
  if (recount) {
    const gap = recount.countedUnits - onHand(state, { zoneId: zone.id, at: recount.at });
    nodes.push({ id: recount.id, kind: "count", label: "Physical recount", detail: `${gap >= 0 ? "+" : ""}${gap} units versus ledger`, at: recount.at });
    edges.push({ from: recount.id, to: zone.id, relation: "counted", kind: "structure" });
    if (gap === -duplicate.qty) edges.push({ from: recount.id, to: incident.id, relation: "gap equals duplicate", kind: "evidence" });
  }
  if (compensation) {
    nodes.push({ id: compensation.id, kind: "compensation", label: compensation.id, detail: `${compensation.qty > 0 ? "+" : ""}${compensation.qty} units`, at: compensation.at });
    edges.push({ from: compensation.id, to: duplicate.id, relation: "neutralizes", kind: "correction" });
  }
  return { nodes, edges };
}

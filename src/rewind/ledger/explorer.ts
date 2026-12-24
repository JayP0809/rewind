// Pure selectors over the shared OperationalState.
// Nothing here stores or edits a transaction. Browsing, filtering, sorting and
// inspection only read the append-only ledger; the one write path stays the
// existing recovery engine (previewRecovery / applyRecovery) driven by the
// session reducer. Every figure is derived from recorded data, and anything the
// data cannot support is returned as unavailable with the reason.

import type { FacilityId, IncidentSpec, OperationalState, Product, Transaction, TransactionType, Zone } from "../model/types.ts";
import { incidentStatus, previewRecovery, type IncidentStatus } from "../model/engine.ts";
import { STOCK_ZONE_CODES, correctedAt, ledgerIndex, recordedAt } from "./history.ts";
import { SCENARIO_TXN_IDS, HUB_NAME } from "../model/fixtures.ts";
import { eventClips } from "../activity/activity.ts";
import { areaName, plainDetector } from "../plain/labels.ts";
import { FACILITY, observations, slotSpans, transactionObjects, worldObjects, type Observation } from "../spatial/objects.ts";

/* ---------------------------------------------------------------- vocabulary */

export const TXN_TYPES: readonly TransactionType[] = ["receipt", "sale", "adjustment", "transfer_in", "transfer_out", "compensation"];

/** Everyday names for transaction types (the type ids themselves are unchanged). */
export const TYPE_LABEL: Record<TransactionType, string> = {
  receipt: "Delivery received",
  sale: "Sale",
  adjustment: "Stock adjustment",
  transfer_in: "Received from another facility",
  transfer_out: "Sent to another facility",
  compensation: "Corrective transaction",
};

/**
 * Integrity status of one posting, derived only from incident records and
 * compensation links. "none" means no incident references the posting; it is
 * not a verification claim.
 */
export type IntegrityStatus = "flagged" | "neutralized" | "original" | "compensation" | "none";
export const INTEGRITY_STATUSES: readonly IntegrityStatus[] = ["flagged", "neutralized", "original", "compensation", "none"];

export const INTEGRITY_LABEL: Record<IntegrityStatus, string> = {
  flagged: "Recorded twice (flagged)",
  neutralized: "Recorded twice (cancelled out)",
  original: "First of two entries",
  compensation: "Corrective transaction",
  none: "No incident recorded",
};

export const INTEGRITY_HELP: Record<IntegrityStatus, string> = {
  flagged: "An open incident says this transaction repeats an earlier one. It still counts in the transaction history until it is fixed.",
  neutralized: "This transaction repeated an earlier one and has been cancelled out by a corrective transaction. It stays in the history.",
  original: "The first entry for a document that was later recorded again. It is valid and stays.",
  compensation: "A new entry that cancels out a mistaken one. Nothing was edited or removed.",
  none: "No incident mentions this transaction. That is not a check that it is correct, only that no issue is recorded.",
};

export interface Integrity {
  status: IntegrityStatus;
  incidentId: string | null;
}

/** Integrity for every posting, in one pass. */
export function integrityIndex(state: OperationalState): Map<string, Integrity> {
  const map = new Map<string, Integrity>();
  for (const i of state.incidents) {
    const recovered = incidentStatus(state, i) === "recovered";
    map.set(i.originalTxnId, { status: "original", incidentId: i.id });
    map.set(i.duplicateTxnId, { status: recovered ? "neutralized" : "flagged", incidentId: i.id });
  }
  for (const t of state.transactions) {
    if (t.type !== "compensation") continue;
    const inc = state.incidents.find((i) => i.duplicateTxnId === t.compensates) ?? null;
    map.set(t.id, { status: "compensation", incidentId: inc?.id ?? null });
  }
  return map;
}

export const integrityOf = (index: Map<string, Integrity>, id: string): Integrity => index.get(id) ?? { status: "none", incidentId: null };

/* ---------------------------------------------------------------- query */

export type SortKey = "newest" | "oldest" | "effect" | "id";
export const SORT_KEYS: readonly SortKey[] = ["newest", "oldest", "effect", "id"];
export const SORT_LABEL: Record<SortKey, string> = {
  newest: "Newest first",
  oldest: "Oldest first",
  effect: "Largest effect",
  id: "Transaction ID",
};

export interface TxnQuery {
  /** Free text: transaction ID, SKU, product, facility, zone or document. */
  q: string;
  type: TransactionType | null;
  integrity: IntegrityStatus | null;
  facility: FacilityId | null;
  /** Zone code (for example STO-B), combined with the facility when one is chosen. */
  zone: string | null;
  /** UTC minute, `YYYY-MM-DDTHH:MM`, inclusive. */
  from: string | null;
  to: string | null;
  sort: SortKey;
  /** 1-based. */
  page: number;
}

export const DEFAULT_QUERY: TxnQuery = { q: "", type: null, integrity: null, facility: null, zone: null, from: null, to: null, sort: "newest", page: 1 };
export const PAGE_SIZE = 50;
const MINUTE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const SEARCH = /^[\w\s.,:()/+-]*$/;
export const TXN_ID = /^TX-[A-Z0-9]{1,12}$/;

export const isMinute = (v: string) => MINUTE.test(v) && !Number.isNaN(Date.parse(`${v}:00.000Z`));
export const minuteOf = (iso: string) => iso.slice(0, 16);

/** True when nothing narrows the list (sorting and paging do not count as filters). */
export const hasFilters = (q: TxnQuery) => !!(q.q.trim() || q.type || q.integrity || q.facility || q.zone || q.from || q.to);

/**
 * Validates untrusted URL parameters. Unknown or malformed values are dropped,
 * never echoed. `zoneCodes` and `facilities` come from the model.
 */
export function parseTxnQuery(
  p: Record<string, string | string[] | undefined>,
  known: { facilities: readonly FacilityId[]; zoneCodes: readonly string[] },
): TxnQuery {
  const one = (v: string | string[] | undefined, max = 40): string | null => (typeof v === "string" && v.length <= max ? v : null);
  const q = one(p.q, 60);
  const type = one(p.type);
  const integrity = one(p.integrity);
  const facility = one(p.facility);
  const zone = one(p.zone);
  const from = one(p.from);
  const to = one(p.to);
  const sort = one(p.sort);
  const page = one(p.page);
  const pageN = page && /^\d{1,4}$/.test(page) ? Number(page) : 1;
  return {
    q: q && SEARCH.test(q) ? q.trim() : "",
    type: TXN_TYPES.includes(type as TransactionType) ? (type as TransactionType) : null,
    integrity: INTEGRITY_STATUSES.includes(integrity as IntegrityStatus) ? (integrity as IntegrityStatus) : null,
    facility: known.facilities.includes(facility as FacilityId) ? (facility as FacilityId) : null,
    zone: zone && known.zoneCodes.includes(zone) ? zone : null,
    from: from && isMinute(from) ? from : null,
    to: to && isMinute(to) ? to : null,
    sort: SORT_KEYS.includes(sort as SortKey) ? (sort as SortKey) : "newest",
    page: pageN >= 1 ? pageN : 1,
  };
}

/** URL parameters for a query and selection, leaving defaults out so links stay short. */
export function queryParams(q: TxnQuery, txn: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (q.q.trim()) out.q = q.q.trim();
  if (q.type) out.type = q.type;
  if (q.integrity) out.integrity = q.integrity;
  if (q.facility) out.facility = q.facility;
  if (q.zone) out.zone = q.zone;
  if (q.from) out.from = q.from;
  if (q.to) out.to = q.to;
  if (q.sort !== "newest") out.sort = q.sort;
  if (q.page > 1) out.page = String(q.page);
  if (txn) out.txn = txn;
  return out;
}

export interface SearchResult {
  /** Every matching posting, sorted. */
  rows: Transaction[];
  /** The requested page of rows, clamped to the last page. */
  pageRows: Transaction[];
  page: number;
  pages: number;
  /** Postings in the ledger at all (the denominator for "x of y"). */
  ledgerTotal: number;
  summary: {
    net: number;
    byType: Partial<Record<TransactionType, number>>;
    byIntegrity: Partial<Record<IntegrityStatus, number>>;
    first: string | null;
    last: string | null;
  };
  /** The date range is reversed (from after to), so nothing can match. */
  invalidRange: boolean;
}

function haystack(state: OperationalState, t: Transaction): string {
  const product = state.products.find((p) => p.sku === t.sku);
  const facility = state.facilities.find((f) => f.id === t.facilityId);
  const zone = state.zones.find((z) => z.id === t.zoneId);
  const station = t.stationId ? state.zones.find((z) => z.id === t.stationId) : undefined;
  return [t.id, t.sku, product?.name, facility?.name, facility?.city, t.facilityId, zone?.code, zone?.name, zone && areaName(zone.code), station?.code, station?.name, station && areaName(station.code), t.sourceRef, t.counterparty]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

/** Postings visible at the demo clock: anything after `now` has not happened yet. */
const visible = (state: OperationalState) => state.transactions.filter((t) => t.at <= state.now);

export function searchTransactions(state: OperationalState, query: TxnQuery, index = integrityIndex(state)): SearchResult {
  const all = visible(state);
  const terms = query.q.toLowerCase().split(/\s+/).filter(Boolean);
  const zoneIds = query.zone ? new Set(state.zones.filter((z) => z.code === query.zone && (!query.facility || z.facilityId === query.facility)).map((z) => z.id)) : null;
  const from = query.from ? `${query.from}:00.000Z` : null;
  const to = query.to ? `${query.to}:59.999Z` : null;
  const invalidRange = !!(from && to && from > to);
  const rows = invalidRange
    ? []
    : all.filter((t) => {
        if (query.type && t.type !== query.type) return false;
        if (query.facility && t.facilityId !== query.facility) return false;
        if (zoneIds && !zoneIds.has(t.zoneId) && !(t.stationId && zoneIds.has(t.stationId))) return false;
        if (from && t.at < from) return false;
        if (to && t.at > to) return false;
        if (query.integrity && integrityOf(index, t.id).status !== query.integrity) return false;
        if (terms.length) {
          const h = haystack(state, t);
          if (!terms.every((term) => h.includes(term))) return false;
        }
        return true;
      });
  const seq = new Map(state.transactions.map((t, i) => [t.id, i]));
  const bySeq = (a: Transaction, b: Transaction) => seq.get(a.id)! - seq.get(b.id)!;
  const sorted = [...rows].sort((a, b) => {
    switch (query.sort) {
      case "oldest":
        return a.at.localeCompare(b.at) || bySeq(a, b);
      case "effect":
        return Math.abs(b.qty) - Math.abs(a.qty) || b.at.localeCompare(a.at) || bySeq(b, a);
      case "id":
        return a.id.localeCompare(b.id);
      default:
        return b.at.localeCompare(a.at) || bySeq(b, a);
    }
  });
  const pages = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const page = Math.min(Math.max(1, query.page), pages);
  const byType: SearchResult["summary"]["byType"] = {};
  const byIntegrity: SearchResult["summary"]["byIntegrity"] = {};
  let net = 0;
  let first: string | null = null;
  let last: string | null = null;
  for (const t of rows) {
    net += t.qty;
    byType[t.type] = (byType[t.type] ?? 0) + 1;
    const s = integrityOf(index, t.id).status;
    byIntegrity[s] = (byIntegrity[s] ?? 0) + 1;
    if (!first || t.at < first) first = t.at;
    if (!last || t.at > last) last = t.at;
  }
  return {
    rows: sorted,
    pageRows: sorted.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
    page,
    pages,
    ledgerTotal: all.length,
    summary: { net, byType, byIntegrity, first, last },
    invalidRange,
  };
}

/** The page a posting falls on under a query, or null if the query excludes it. */
export function pageOf(result: SearchResult, txnId: string): number | null {
  const i = result.rows.findIndex((t) => t.id === txnId);
  return i < 0 ? null : Math.floor(i / PAGE_SIZE) + 1;
}

/* ---------------------------------------------------------------- inventory effect */

export type Balance =
  | {
      reconstructable: true;
      /** Ledger units for the SKU in the stock zone immediately before and after this posting, in ledger order. */
      before: number;
      after: number;
      /** What the ledger should have said right after it, counting compensations posted since. Equal to `after` unless a later compensation neutralizes an earlier posting. */
      correctedAfter: number;
      /** Ledger units now (at the demo clock). */
      now: number;
    }
  | { reconstructable: false; reason: string };

/**
 * Before and after balances for the posting's SKU in its stock zone. They are
 * reconstructable when the ledger holds an opening balance for that SKU and
 * zone; otherwise the zone's history for the SKU does not start from a known
 * quantity and the figures would be guesses.
 */
export function balanceAround(state: OperationalState, txnId: string): Balance {
  const idx = state.transactions.findIndex((t) => t.id === txnId);
  const t = state.transactions[idx];
  if (!t) return { reconstructable: false, reason: "Unknown transaction." };
  const opening = state.openingStock.find((l) => l.sku === t.sku && l.zoneId === t.zoneId);
  if (!opening) {
    const home = state.openingStock.find((l) => l.sku === t.sku && state.zones.find((z) => z.id === l.zoneId)?.facilityId === t.facilityId);
    const homeZone = home ? state.zones.find((z) => z.id === home.zoneId) : undefined;
    return {
      reconstructable: false,
      reason: `No starting quantity (opening balance) is recorded for ${t.sku} in this area${homeZone ? ` (its recorded stock location here is ${areaName(homeZone.code)})` : ""}, so a before and after quantity cannot be worked out.`,
    };
  }
  // One reconstruction path: the ledger index (time, then append order) shared with the Time Machine.
  const k = ledgerIndex(state).pos.get(t.id);
  if (!k) return { reconstructable: false, reason: "This transaction is dated after the demo clock." };
  const before = recordedAt(state, k - 1, t.sku, t.zoneId)!;
  const after = recordedAt(state, k, t.sku, t.zoneId)!;
  return { reconstructable: true, before, after, correctedAfter: correctedAt(state, k, t.sku, t.zoneId)!.value, now: recordedAt(state, ledgerIndex(state).order.length, t.sku, t.zoneId)! };
}

/* ---------------------------------------------------------------- inspection */

export type IncidentRole = "duplicate" | "original" | "compensation" | "later";

export interface TxnIncident {
  incident: IncidentSpec;
  status: IncidentStatus;
  role: IncidentRole;
  /** Plain statement of the recorded relationship (never a causal claim). */
  relation: string;
}

export type Compensation =
  | { kind: "open"; proposed: Transaction; after: number | null }
  | { kind: "neutralized"; by: Transaction }
  | { kind: "is-compensation"; of: Transaction | null }
  | { kind: "preserved"; incidentId: string }
  | { kind: "none" };

export type Observations =
  | { available: true; items: Observation[]; before: Observation | null; after: Observation | null }
  | { available: false; reason: string };

export interface ChronoItem {
  kind: "posting" | "observation" | "detected";
  at: string;
  id: string;
  label: string;
  /** Ledger units for the SKU in the zone after this posting (postings only). */
  balanceAfter: number | null;
  qty: number | null;
  current: boolean;
  txnId: string | null;
}

export interface Provenance {
  origin: "generated" | "scenario" | "session" | "simulation";
  statement: string;
  actor: string;
  document: string;
  counterparty: string | null;
}

export interface TxnDetail {
  txn: Transaction;
  typeLabel: string;
  product: Product | null;
  facilityName: string;
  /** IANA zone of the facility, to show the local time beside the stored UTC time. */
  timeZone: string | null;
  zone: Zone | null;
  station: Zone | null;
  /** Signed value at unit cost; null when the product has no recorded cost. */
  value: number | null;
  balance: Balance;
  integrity: Integrity;
  incident: TxnIncident | null;
  compensation: Compensation;
  observations: Observations;
  /** Operations World object ids (the Dallas hub only), most specific last. */
  objects: string[];
  /** The rack row to locate this posting in the warehouse, when slotting supports it. */
  locate: string | null;
  chronology: ChronoItem[];
  provenance: Provenance;
}

const CONTEXT = 4;

function incidentFor(state: OperationalState, t: Transaction): TxnIncident | null {
  for (const i of state.incidents) {
    const status = incidentStatus(state, i);
    if (i.duplicateTxnId === t.id) return { incident: i, status, role: "duplicate", relation: `Flagged by ${plainDetector(i.detectedBy)} as a second posting of ${t.sourceRef}.` };
    if (i.originalTxnId === t.id) return { incident: i, status, role: "original", relation: `The first posting of ${t.sourceRef}. The same document was posted again as ${i.duplicateTxnId}.` };
    if (t.type === "compensation" && t.compensates === i.duplicateTxnId) return { incident: i, status, role: "compensation", relation: `Neutralizes ${i.duplicateTxnId}, the duplicate in ${i.id}.` };
  }
  for (const i of state.incidents) {
    const dup = state.transactions.find((x) => x.id === i.duplicateTxnId);
    if (dup && t.type !== "compensation" && t.sku === i.sku && t.zoneId === i.zoneId && t.at > dup.at)
      return { incident: i, status: incidentStatus(state, i), role: "later", relation: `Posted after the duplicate for the same SKU and zone. Recorded order only: it is independent of ${i.id} and recovery leaves it unchanged.` };
  }
  return null;
}

function compensationFor(state: OperationalState, t: Transaction, inc: TxnIncident | null): Compensation {
  if (t.type === "compensation") return { kind: "is-compensation", of: state.transactions.find((x) => x.id === t.compensates) ?? null };
  const by = state.transactions.find((x) => x.type === "compensation" && x.compensates === t.id);
  if (by) return { kind: "neutralized", by };
  if (inc?.role === "duplicate" && inc.status === "open") {
    const p = previewRecovery(state, inc.incident.id);
    return { kind: "open", proposed: p.compensation, after: p.canApply ? p.after : null };
  }
  if (inc?.role === "later") return { kind: "preserved", incidentId: inc.incident.id };
  return { kind: "none" };
}

function observationsFor(state: OperationalState, t: Transaction, all: readonly Observation[]): Observations {
  if (t.facilityId !== FACILITY)
    return { available: false, reason: `Counts by product exist only for ${HUB_NAME}, where each product has its own shelf rows. Other facilities count whole areas.` };
  const items = all.filter((o) => o.sku === t.sku && o.zoneId === t.zoneId).sort((a, b) => a.at.localeCompare(b.at));
  if (!items.length) return { available: false, reason: `No physical count of this area has been matched to ${t.sku}.` };
  const before = [...items].reverse().find((o) => o.at <= t.at) ?? null;
  const after = items.find((o) => o.at > t.at) ?? null;
  return { available: true, items, before, after };
}

function provenanceOf(t: Transaction): Provenance {
  if (/^TX-C?S\d/.test(t.id))
    return {
      origin: "simulation",
      statement: t.type === "compensation" ? "Compensation approved in the Simulation Lab sandbox. Fictional; never part of the primary demo." : "Simulated posting in the Simulation Lab sandbox. Fictional; never part of the primary demo.",
      actor: t.actor,
      document: t.sourceRef,
      counterparty: t.counterparty ?? null,
    };
  const scenario = SCENARIO_TXN_IDS.includes(t.id);
  const origin: Provenance["origin"] = scenario ? "scenario" : t.type === "compensation" ? "session" : "generated";
  const statement =
    origin === "scenario"
      ? "Hand-authored scenario posting in the synthetic demo history."
      : origin === "session"
        ? "Compensating posting appended in this browser session after an explicit approval. Replayed from the saved approval on every load."
        : "Generated synthetic history (deterministic seed). Not real business data.";
  return { origin, statement, actor: t.actor, document: t.sourceRef, counterparty: t.counterparty ?? null };
}

export function chronologyFor(state: OperationalState, t: Transaction, obs: readonly Observation[], incident: IncidentSpec | null, n = CONTEXT): ChronoItem[] {
  const stream = visible(state).filter((x) => x.sku === t.sku && x.zoneId === t.zoneId);
  const i = stream.findIndex((x) => x.id === t.id);
  if (i < 0) return [];
  const slice = stream.slice(Math.max(0, i - n), i + n + 1);
  const opening = state.openingStock.find((l) => l.sku === t.sku && l.zoneId === t.zoneId);
  const items: ChronoItem[] = slice.map((x) => {
    const b = opening ? balanceAround(state, x.id) : null;
    return {
      kind: "posting",
      at: x.at,
      id: x.id,
      label: `${TYPE_LABEL[x.type]} ${x.sourceRef}`,
      balanceAfter: b && b.reconstructable ? b.after : null,
      qty: x.qty,
      current: x.id === t.id,
      txnId: x.id,
    };
  });
  // The window runs to the clock (or from the window start) when no posting lies beyond it, so a later recount or detection still shows.
  const lo = i - n <= 0 ? state.windowStart : slice[0]!.at;
  const hi = i + n >= stream.length - 1 ? state.now : slice[slice.length - 1]!.at;
  for (const o of obs) if (o.sku === t.sku && o.zoneId === t.zoneId && o.at >= lo && o.at <= hi)
    items.push({ kind: "observation", at: o.at, id: o.id, label: `Physical count: ${o.quantity} units counted`, balanceAfter: null, qty: null, current: false, txnId: null });
  if (incident && incident.sku === t.sku && incident.zoneId === t.zoneId && incident.detectedAt >= lo && incident.detectedAt <= hi)
    items.push({ kind: "detected", at: incident.detectedAt, id: incident.id, label: `${incident.id} found by ${plainDetector(incident.detectedBy)}`, balanceAfter: null, qty: null, current: false, txnId: null });
  const order = new Map(slice.map((x, k) => [x.id, k]));
  return items.sort((a, b) => a.at.localeCompare(b.at) || (order.get(a.id) ?? 99) - (order.get(b.id) ?? 99));
}

/** Everything the inspector may truthfully say about one posting. Null for an unknown id. Never mutates `state`. */
export function inspectTransaction(state: OperationalState, txnId: string, index = integrityIndex(state)): TxnDetail | null {
  if (!TXN_ID.test(txnId)) return null;
  const t = state.transactions.find((x) => x.id === txnId);
  if (!t || t.at > state.now) return null;
  const product = state.products.find((p) => p.sku === t.sku) ?? null;
  const inc = incidentFor(state, t);
  const all = t.facilityId === FACILITY ? observations(state) : [];
  const rtmZones = state.zones.filter((z) => z.facilityId === FACILITY);
  const objects = t.facilityId === FACILITY ? transactionObjects(state, t.id, eventClips(state)) : [];
  const row = t.facilityId === FACILITY ? slotSpans(rtmZones).find((s) => s.zoneId === t.zoneId && s.sku === t.sku)?.rowId ?? null : null;
  return {
    txn: t,
    typeLabel: TYPE_LABEL[t.type],
    product,
    facilityName: state.facilities.find((f) => f.id === t.facilityId)?.name ?? t.facilityId,
    timeZone: state.facilities.find((f) => f.id === t.facilityId)?.timeZone ?? null,
    zone: state.zones.find((z) => z.id === t.zoneId) ?? null,
    station: t.stationId ? state.zones.find((z) => z.id === t.stationId) ?? null : null,
    value: product ? t.qty * product.unitCost : null,
    balance: balanceAround(state, t.id),
    integrity: integrityOf(index, t.id),
    incident: inc,
    compensation: compensationFor(state, t, inc),
    observations: observationsFor(state, t, all),
    objects,
    locate: row ?? (objects.includes(t.zoneId) ? t.zoneId : null),
    chronology: chronologyFor(state, t, all, inc?.incident ?? null),
    provenance: provenanceOf(t),
  };
}

/* ---------------------------------------------------------------- cross-workspace */

/** Labels for Operations World object ids, for links. */
export function objectLabels(state: OperationalState): Map<string, string> {
  const zones = state.zones.filter((z) => z.facilityId === FACILITY);
  return new Map(worldObjects(zones).map((o) => [o.id, `${o.name} (${o.code})`]));
}

/**
 * The transaction query that lists the postings relevant to an Operations
 * World object: a zone lists its postings, a rack row or bay its slotted SKUs,
 * a dock or equipment its zone. Null when nothing in the ledger refers to it.
 */
export function objectQuery(state: OperationalState, objectId: string): Partial<TxnQuery> | null {
  const zones = state.zones.filter((z) => z.facilityId === FACILITY);
  const vehicle = /^vehicle:(TX-[A-Z0-9]+)$/.exec(objectId);
  if (vehicle) return { q: vehicle[1]! };
  const zoneId = objectId.split(":")[0]!;
  const obj = worldObjects(zones).find((o) => o.id === objectId);
  const zone = zones.find((z) => z.id === (obj?.zoneId ?? zoneId));
  if (!zone) return null;
  const base: Partial<TxnQuery> = { facility: FACILITY as FacilityId, zone: zone.code };
  const rowMatch = /^(.+:R\d+)(?::B(\d+))?$/.exec(objectId);
  if (rowMatch) {
    const bay = rowMatch[2] ? Number(rowMatch[2]) : null;
    const skus = slotSpans(zones)
      .filter((s) => s.rowId === rowMatch[1] && (bay === null || (bay >= s.bayFrom && bay <= s.bayTo)))
      .map((s) => s.sku);
    if (!skus.length) return null;
    return skus.length === 1 ? { ...base, q: skus[0]! } : base;
  }
  return base;
}

/** Time Machine scope for an Operations World object that holds stock (a stock zone, rack row or bay), or null. */
export function objectHistory(state: OperationalState, objectId: string): { facility: string; zone: string; sku?: string } | null {
  const q = objectQuery(state, objectId);
  if (!q?.zone || !q.facility || !(STOCK_ZONE_CODES as readonly string[]).includes(q.zone)) return null;
  return { facility: q.facility, zone: q.zone, ...(q.q && q.q.startsWith("SKU-") ? { sku: q.q } : {}) };
}

/** The posting an incident flags, for "go to the flagged transaction" links. */
export const flaggedTxn = (state: OperationalState, incidentId: string): string | null => state.incidents.find((i) => i.id === incidentId)?.duplicateTxnId ?? null;

/** SKU observations an investigation shows for an incident: every one for the SKU and zone, newest first. */
export function incidentObservations(state: OperationalState, incidentId: string): Observations {
  const inc = state.incidents.find((i) => i.id === incidentId);
  if (!inc) return { available: false, reason: "Unknown incident." };
  if (inc.facilityId !== FACILITY)
    return { available: false, reason: `Counts by product exist only for ${HUB_NAME}, where each product has its own shelf rows.` };
  const items = observations(state).filter((o) => o.sku === inc.sku && o.zoneId === inc.zoneId).sort((a, b) => b.at.localeCompare(a.at));
  if (!items.length) return { available: false, reason: "No physical count of this area has been matched to this product." };
  const dup = state.transactions.find((t) => t.id === inc.duplicateTxnId)!;
  return { available: true, items, before: items.find((o) => o.at <= dup.at) ?? null, after: [...items].reverse().find((o) => o.at > dup.at) ?? null };
}

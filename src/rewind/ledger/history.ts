// Historical reconstruction. Pure and read-only: every function takes
// the authoritative OperationalState (the shared session ledger) and derives
// a past state from it. Nothing is stored, rolled back or overwritten.
//
// Ordering convention (the "ledger order"): postings at or before the demo
// clock, sorted by timestamp, and postings with the same timestamp kept in the
// order they were appended to the ledger. A state boundary is the instant
// immediately after the k-th posting in that order (k = 0 is the opening
// balance at the window start; k = n is the latest state). Two postings can
// share a second, so a boundary is named by a posting, not by a clock time.
//
// Recorded balance at a boundary = opening balance of the SKU in the stock
// zone + every posting for that pair among the first k. When the ledger holds
// no opening balance for a pair, its balance is unavailable (never zero).

import { productNameOf } from "../plain/labels.ts";
import type { CycleCount, FacilityId, IncidentSpec, OperationalState, Transaction } from "../model/types.ts";
import { applyRecovery, incidentStatus, previewRecovery } from "../model/engine.ts";
import { FACILITY, observations, type Observation } from "../spatial/objects.ts";

/* ---------------------------------------------------------------- ledger index */

export interface PairHistory {
  key: string;
  sku: string;
  zoneId: string;
  facilityId: FacilityId;
  /** Null when the ledger records no opening balance for the pair. */
  opening: number | null;
  /** Ledger positions (1-based) of the pair's postings, ascending. */
  ks: number[];
  /** Cumulative signed quantity after each of those postings. */
  cum: number[];
}

export interface LedgerIndex {
  /** Postings at or before the clock, in ledger order. */
  order: Transaction[];
  /** Ledger position (1-based) of each posting. */
  pos: Map<string, number>;
  pairs: Map<string, PairHistory>;
  compensations: { txn: Transaction; k: number; targetK: number }[];
}

export const pairKey = (sku: string, zoneId: string) => `${sku}|${zoneId}`;
const cache = new WeakMap<OperationalState, LedgerIndex>();

/** The ledger in ledger order, with per-pair running totals. Cached per state object; never mutates it. */
export function ledgerIndex(state: OperationalState): LedgerIndex {
  const hit = cache.get(state);
  if (hit) return hit;
  const order = state.transactions
    .map((t, i) => ({ t, i }))
    .filter(({ t }) => t.at <= state.now)
    .sort((a, b) => a.t.at.localeCompare(b.t.at) || a.i - b.i)
    .map(({ t }) => t);
  const pos = new Map(order.map((t, i) => [t.id, i + 1]));
  const facilityOf = (zoneId: string) => state.zones.find((z) => z.id === zoneId)?.facilityId ?? ("" as FacilityId);
  const pairs = new Map<string, PairHistory>();
  const pair = (sku: string, zoneId: string) => {
    const key = pairKey(sku, zoneId);
    let p = pairs.get(key);
    if (!p) {
      p = { key, sku, zoneId, facilityId: facilityOf(zoneId), opening: null, ks: [], cum: [] };
      pairs.set(key, p);
    }
    return p;
  };
  for (const l of state.openingStock) {
    const p = pair(l.sku, l.zoneId);
    p.opening = (p.opening ?? 0) + l.qty;
  }
  order.forEach((t, i) => {
    const p = pair(t.sku, t.zoneId);
    p.ks.push(i + 1);
    p.cum.push((p.cum[p.cum.length - 1] ?? 0) + t.qty);
  });
  const compensations = order
    .map((t, i) => ({ txn: t, k: i + 1, targetK: t.type === "compensation" && t.compensates ? pos.get(t.compensates) ?? 0 : 0 }))
    .filter((c) => c.txn.type === "compensation" && c.targetK > 0);
  const out = { order, pos, pairs, compensations };
  cache.set(state, out);
  return out;
}

/** Number of the pair's postings among the first k (binary search). */
function countUpTo(ks: number[], k: number): number {
  let lo = 0;
  let hi = ks.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ks[mid]! <= k) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Recorded balance of a pair at boundary k. Null when no opening balance is recorded. */
export function recordedAt(state: OperationalState, k: number, sku: string, zoneId: string): number | null {
  const p = ledgerIndex(state).pairs.get(pairKey(sku, zoneId));
  if (!p || p.opening === null) return null;
  const n = countUpTo(p.ks, k);
  return p.opening + (n ? p.cum[n - 1]! : 0);
}

/**
 * Retrospective interpretation of boundary k: the recorded balance plus every
 * compensation posted after k that neutralizes a posting at or before k. It is
 * a calculation made later, never what the ledger said at the time. Equal to
 * the recorded balance when no such compensation exists.
 */
export function correctedAt(state: OperationalState, k: number, sku: string, zoneId: string): { value: number; by: Transaction[] } | null {
  const recorded = recordedAt(state, k, sku, zoneId);
  if (recorded === null) return null;
  const by = ledgerIndex(state).compensations.filter((c) => c.k > k && c.targetK <= k && c.txn.sku === sku && c.txn.zoneId === zoneId).map((c) => c.txn);
  return { value: recorded + by.reduce((a, t) => a + t.qty, 0), by };
}

/* ---------------------------------------------------------------- boundaries */

export type BoundarySpec = "start" | "latest" | `before:${string}` | `after:${string}`;
const SPEC = /^(start|latest|(before|after):TX-[A-Z0-9]{1,12})$/;
export const isBoundarySpec = (v: string): v is BoundarySpec => SPEC.test(v);

/** Ledger position for a spec, or null when it names a posting that is not in this ledger. */
export function resolveBoundary(state: OperationalState, spec: BoundarySpec): number | null {
  const idx = ledgerIndex(state);
  if (spec === "start") return 0;
  if (spec === "latest") return idx.order.length;
  const [side, id] = spec.split(":") as ["before" | "after", string];
  const k = idx.pos.get(id);
  if (!k) return null;
  return side === "after" ? k : k - 1;
}

/** The canonical spec for a position: "start", "latest" or "after:<posting>". */
export function specOf(state: OperationalState, k: number): BoundarySpec {
  const idx = ledgerIndex(state);
  if (k <= 0) return "start";
  if (k >= idx.order.length) return "latest";
  return `after:${idx.order[k - 1]!.id}`;
}

export const clampK = (state: OperationalState, k: number) => Math.max(0, Math.min(ledgerIndex(state).order.length, Math.round(k)));

/** The instant a boundary represents: window start, the k-th posting's time, or the clock for the latest state. */
export function boundaryTime(state: OperationalState, k: number): string {
  const idx = ledgerIndex(state);
  if (k <= 0) return state.windowStart;
  if (k >= idx.order.length) return state.now;
  return idx.order[k - 1]!.at;
}

/**
 * Whether something recorded at `at` (a count, an incident detection) had
 * happened by boundary k. Counts were taken after every posting with the same
 * timestamp, so a record at the k-th posting's second only appears once no
 * later posting shares that second.
 */
export function happenedBy(state: OperationalState, k: number, at: string): boolean {
  const idx = ledgerIndex(state);
  if (k >= idx.order.length) return at <= state.now;
  return at <= boundaryTime(state, k) && at < idx.order[k]!.at;
}

/** The first boundary at which something recorded at `at` had happened (binary search over the ledger). */
export function firstBoundaryWith(state: OperationalState, at: string): number {
  const order = ledgerIndex(state).order;
  let lo = 0;
  let hi = order.length;
  // The first k whose next posting is strictly later than `at` (or the latest state).
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (order[mid]!.at > at) hi = mid;
    else lo = mid + 1;
  }
  return happenedBy(state, lo, at) ? lo : Math.min(order.length, lo + 1);
}

/**
 * The operational state as it stood at boundary k: the same ledger cut at k,
 * with only the counts and incidents that existed by then. A derived, read-only
 * view for existing selectors (the warehouse, the twin); never stored.
 */
const histCache = new WeakMap<OperationalState, Map<number, OperationalState>>();
export function historicalState(state: OperationalState, k: number): OperationalState {
  const kk = clampK(state, k);
  let per = histCache.get(state);
  if (!per) histCache.set(state, (per = new Map()));
  const hit = per.get(kk);
  if (hit) return hit;
  const idx = ledgerIndex(state);
  const prefix = idx.order.slice(0, kk);
  const inPrefix = new Set(prefix.map((t) => t.id));
  const out: OperationalState = {
    ...state,
    now: boundaryTime(state, kk),
    transactions: prefix,
    counts: state.counts.filter((c) => happenedBy(state, kk, c.at)),
    incidents: state.incidents.filter((i) => inPrefix.has(i.duplicateTxnId) && happenedBy(state, kk, i.detectedAt)),
  };
  per.set(kk, out);
  return out;
}

/* ---------------------------------------------------------------- scope */

export interface Scope {
  facility: FacilityId | null;
  /** Stock zone code (STO-A, STO-B, PCK). */
  zone: string | null;
  sku: string | null;
}

export const ALL: Scope = { facility: null, zone: null, sku: null };
export const STOCK_ZONE_CODES = ["STO-A", "STO-B", "PCK"] as const;

export function inScope(state: OperationalState, scope: Scope, sku: string, zoneId: string): boolean {
  if (scope.sku && sku !== scope.sku) return false;
  const zone = state.zones.find((z) => z.id === zoneId);
  if (scope.facility && zone?.facilityId !== scope.facility) return false;
  if (scope.zone && zone?.code !== scope.zone) return false;
  return true;
}

/** Stock pairs (SKU in a zone) the scope covers, including pairs without an opening balance. */
export function pairsInScope(state: OperationalState, scope: Scope): PairHistory[] {
  return [...ledgerIndex(state).pairs.values()]
    .filter((p) => inScope(state, scope, p.sku, p.zoneId))
    .sort((a, b) => a.facilityId.localeCompare(b.facilityId) || a.zoneId.localeCompare(b.zoneId) || a.sku.localeCompare(b.sku));
}

/* ---------------------------------------------------------------- snapshots and comparison */

export interface StateRow {
  facilityId: FacilityId;
  zoneId: string;
  sku: string;
  /** Recorded at the boundary; null when not reconstructable. */
  recorded: number | null;
  /** Recorded now (latest state). */
  current: number | null;
  /** Retrospective interpretation, only when it differs from the recorded value. */
  corrected: { value: number; by: Transaction[] } | null;
  /** The latest physical observation that existed by the boundary (Dallas hub only). */
  observation: Observation | null;
}

export interface Snapshot {
  k: number;
  at: string;
  rows: StateRow[];
  /** Sum over reconstructable rows only. */
  recordedTotal: number;
  currentTotal: number;
  /** Pairs left out of the totals because no opening balance is recorded. */
  excluded: { sku: string; zoneId: string; postings: number }[];
}

export function snapshot(state: OperationalState, k: number, scope: Scope): Snapshot {
  const kk = clampK(state, k);
  const n = ledgerIndex(state).order.length;
  const obs = observations(state).filter((o) => happenedBy(state, kk, o.at));
  const rows: StateRow[] = pairsInScope(state, scope).map((p) => {
    const recorded = recordedAt(state, kk, p.sku, p.zoneId);
    const corr = correctedAt(state, kk, p.sku, p.zoneId);
    const latestObs = obs.filter((o) => o.sku === p.sku && o.zoneId === p.zoneId).sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
    return {
      facilityId: p.facilityId,
      zoneId: p.zoneId,
      sku: p.sku,
      recorded,
      current: recordedAt(state, n, p.sku, p.zoneId),
      corrected: corr && corr.by.length ? corr : null,
      observation: latestObs,
    };
  });
  const ok = rows.filter((r) => r.recorded !== null);
  return {
    k: kk,
    at: boundaryTime(state, kk),
    rows,
    recordedTotal: ok.reduce((a, r) => a + r.recorded!, 0),
    currentTotal: ok.reduce((a, r) => a + r.current!, 0),
    excluded: pairsInScope(state, scope)
      .filter((p) => p.opening === null)
      .map((p) => ({ sku: p.sku, zoneId: p.zoneId, postings: p.ks.length })),
  };
}

export interface ComparisonRow {
  facilityId: FacilityId;
  zoneId: string;
  sku: string;
  a: number | null;
  b: number | null;
  /** b minus a; null when either side is not reconstructable. */
  diff: number | null;
  postings: number;
}

export interface Comparison {
  kA: number;
  kB: number;
  atA: string;
  atB: string;
  /** Pairs whose balance changed or that had postings in the interval. */
  rows: ComparisonRow[];
  /** Postings in scope between the two boundaries, in ledger order. */
  between: Transaction[];
  compensations: Transaction[];
  totalA: number;
  totalB: number;
}

/** Recorded state A against recorded state B for the scope. The interval is (earlier, later], whichever is first. */
export function compare(state: OperationalState, kA: number, kB: number, scope: Scope): Comparison {
  const a = clampK(state, kA);
  const b = clampK(state, kB);
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const idx = ledgerIndex(state);
  const between = idx.order.slice(lo, hi).filter((t) => inScope(state, scope, t.sku, t.zoneId));
  const rows: ComparisonRow[] = [];
  let totalA = 0;
  let totalB = 0;
  for (const p of pairsInScope(state, scope)) {
    const va = recordedAt(state, a, p.sku, p.zoneId);
    const vb = recordedAt(state, b, p.sku, p.zoneId);
    const postings = countUpTo(p.ks, hi) - countUpTo(p.ks, lo);
    if (va !== null && vb !== null) {
      totalA += va;
      totalB += vb;
    }
    if (postings === 0 && va === vb) continue;
    rows.push({ facilityId: p.facilityId, zoneId: p.zoneId, sku: p.sku, a: va, b: vb, diff: va !== null && vb !== null ? vb - va : null, postings });
  }
  rows.sort((x, y) => Math.abs(y.diff ?? 0) - Math.abs(x.diff ?? 0) || y.postings - x.postings);
  return { kA: a, kB: b, atA: boundaryTime(state, a), atB: boundaryTime(state, b), rows, between, compensations: between.filter((t) => t.type === "compensation"), totalA, totalB };
}

/* ---------------------------------------------------------------- timeline */

export interface TimelinePoint {
  txn: Transaction;
  k: number;
  /** Recorded total for the scope after this posting (reconstructable pairs only). */
  recorded: number;
  /** Retrospective total after this posting, counting compensations posted later. */
  corrected: number;
}

export interface Timeline {
  points: TimelinePoint[];
  /** Recorded total at the window start. */
  opening: number;
  markers: { kind: "observation" | "detected"; at: string; id: string; label: string; variance: number | null }[];
}

/** Postings in scope with the recorded and retrospective totals after each. Balances come from the whole ledger. */
export function timeline(state: OperationalState, scope: Scope): Timeline {
  const idx = ledgerIndex(state);
  const supported = new Set(pairsInScope(state, scope).filter((p) => p.opening !== null).map((p) => p.key));
  let total = 0;
  for (const key of supported) total += idx.pairs.get(key)!.opening!;
  const opening = total;
  const comps = idx.compensations.filter((c) => supported.has(pairKey(c.txn.sku, c.txn.zoneId)));
  const points: TimelinePoint[] = [];
  idx.order.forEach((t, i) => {
    const k = i + 1;
    const key = pairKey(t.sku, t.zoneId);
    if (supported.has(key)) total += t.qty;
    if (!inScope(state, scope, t.sku, t.zoneId)) return;
    const late = comps.filter((c) => c.k > k && c.targetK <= k).reduce((a, c) => a + c.txn.qty, 0);
    points.push({ txn: t, k, recorded: total, corrected: total + late });
  });
  const markers: Timeline["markers"] = [];
  for (const o of observations(state)) {
    if (!inScope(state, scope, o.sku, o.zoneId)) continue;
    if (o.variance === 0 && !scope.sku) continue;
    markers.push({ kind: "observation", at: o.at, id: o.id, label: `${productNameOf(o.sku)} counted: ${o.quantity} units`, variance: o.variance });
  }
  for (const i of state.incidents) {
    if (!inScope(state, scope, i.sku, i.zoneId) || i.detectedAt > state.now) continue;
    markers.push({ kind: "detected", at: i.detectedAt, id: i.id, label: `${i.id} detected`, variance: null });
  }
  return { points, opening, markers: markers.sort((a, b) => a.at.localeCompare(b.at)) };
}

/** Ledger positions of the scope's postings, ascending (the stops for previous, next and playback). */
export const stops = (t: Timeline) => t.points.map((p) => p.k);

/** The nearest stop before or after k (or the start and latest state at the ends). */
export function step(state: OperationalState, t: Timeline, k: number, dir: -1 | 1): number {
  const ks = stops(t);
  if (dir === 1) return ks.find((x) => x > k) ?? ledgerIndex(state).order.length;
  for (let i = ks.length - 1; i >= 0; i--) if (ks[i]! < k) return ks[i]!;
  return 0;
}

/* ---------------------------------------------------------------- incidents */

export interface IncidentHistory {
  incident: IncidentSpec;
  status: "open" | "recovered";
  duplicate: Transaction;
  original: Transaction;
  /** Boundaries immediately before and after the duplicate posting. */
  beforeK: number;
  afterK: number;
  /** First boundary at which the detection had happened. */
  detectedK: number;
  /** Recorded balance of the pair before and after the duplicate (null if not reconstructable). */
  before: number | null;
  after: number | null;
  current: number | null;
  /** Legitimate postings for the pair after the duplicate (kept by recovery). */
  later: Transaction[];
  /** Observations of the pair at or after the duplicate, with their variance against the ledger. */
  evidence: Observation[];
  /** The approved compensation and its boundary, when one exists. */
  compensation: { txn: Transaction; k: number } | null;
  /** The engine's proposed compensation, when the incident is open (not posted). */
  proposed: { txn: Transaction; after: number } | null;
}

export function incidentHistory(state: OperationalState, incidentId: string): IncidentHistory | null {
  const incident = state.incidents.find((i) => i.id === incidentId);
  if (!incident) return null;
  const idx = ledgerIndex(state);
  const dk = idx.pos.get(incident.duplicateTxnId);
  const ok = idx.pos.get(incident.originalTxnId);
  if (!dk || !ok) return null;
  const duplicate = idx.order[dk - 1]!;
  const n = idx.order.length;
  const detectedK = Math.max(dk, firstBoundaryWith(state, incident.detectedAt));
  const comp = idx.compensations.find((c) => c.txn.compensates === duplicate.id);
  const status = incidentStatus(state, incident);
  let proposed: IncidentHistory["proposed"] = null;
  if (status === "open") {
    const p = previewRecovery(state, incident.id);
    if (p.canApply) proposed = { txn: p.compensation, after: p.after };
  }
  return {
    incident,
    status,
    duplicate,
    original: idx.order[ok - 1]!,
    beforeK: dk - 1,
    afterK: dk,
    detectedK,
    before: recordedAt(state, dk - 1, duplicate.sku, duplicate.zoneId),
    after: recordedAt(state, dk, duplicate.sku, duplicate.zoneId),
    current: recordedAt(state, n, duplicate.sku, duplicate.zoneId),
    later: idx.order.slice(dk).filter((t) => t.sku === duplicate.sku && t.zoneId === duplicate.zoneId && t.type !== "compensation"),
    evidence: incident.facilityId === FACILITY ? observations(state).filter((o) => o.sku === duplicate.sku && o.zoneId === duplicate.zoneId && o.at >= duplicate.at) : [],
    compensation: comp ? { txn: comp.txn, k: comp.k } : null,
    proposed,
  };
}

/**
 * The retrospective balance at k if the open incident's proposed correction
 * were approved: the engine's own preview applied to a copy. Null when the
 * incident is not open, the duplicate is after k, or the balance is not
 * reconstructable. Shown only as a proposal.
 */
export function proposedAt(state: OperationalState, k: number, incidentId: string): number | null {
  const inc = state.incidents.find((i) => i.id === incidentId);
  if (!inc || incidentStatus(state, inc) !== "open") return null;
  const dk = ledgerIndex(state).pos.get(inc.duplicateTxnId);
  if (!dk || dk > k) return null;
  if (!previewRecovery(state, incidentId).canApply) return null;
  const hypothetical = applyRecovery(state, incidentId);
  return correctedAt(hypothetical, k, inc.sku, inc.zoneId)?.value ?? null;
}

export const countsBy = (state: OperationalState, k: number): CycleCount[] => state.counts.filter((c) => happenedBy(state, k, c.at));

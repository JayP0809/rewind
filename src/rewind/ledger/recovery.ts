// Pure read-only selectors over the shared session
// ledger. The recovery engine (previewRecovery / applyRecovery in
// model/engine.ts) stays the only place a correction is calculated or posted;
// this module assesses eligibility, describes the evidence, fingerprints a
// preview so an approval can be tied to what was reviewed, verifies the result
// after approval and lists applied corrections. It never writes anything.

import { HUB_NAME } from "../model/fixtures.ts";
import type { IncidentSpec, OperationalState, Transaction } from "../model/types.ts";
import { plainCheck } from "../plain/labels.ts";
import { incidentStatus, previewRecovery, type RecoveryPreview } from "../model/engine.ts";
import { FACILITY, observations, rowsHolding, type Observation } from "../spatial/objects.ts";
import { correctedAt, ledgerIndex, recordedAt } from "./history.ts";

/* ---------------------------------------------------------------- eligibility */

/**
 * applied: a compensation for the flagged posting is in the ledger.
 * eligible: open, every engine check passes and no physical observation contradicts the duplicate.
 * review: open and the engine checks pass, but a physical observation contradicts the duplicate, so
 *   the evidence is not sufficient to approve here.
 * blocked: open and at least one engine check fails (for example no opening balance).
 * invalid: the incident's postings are missing from the ledger.
 */
export type Eligibility = "applied" | "eligible" | "review" | "blocked" | "invalid";

export const ELIGIBILITY_LABEL: Record<Eligibility, string> = {
  applied: "Fixed",
  eligible: "Can be safely fixed",
  review: "Needs review: the evidence conflicts",
  blocked: "Cannot be fixed yet",
  invalid: "Cannot be fixed: records missing",
};

export type PhysicalEvidence =
  | { kind: "corroborates"; observation: Observation }
  | { kind: "conflicts"; observation: Observation }
  | { kind: "none"; reason: string };

/**
 * The physical evidence for a duplicate: the first SKU observation of the zone
 * taken after the duplicate. It corroborates when the count exceeds the ledger
 * by exactly the duplicated quantity, conflicts when it differs from the ledger
 * by any other amount, and is absent outside Dallas hub or before a recount.
 */
export function physicalEvidence(state: OperationalState, incident: IncidentSpec, duplicate: Transaction): PhysicalEvidence {
  if (incident.facilityId !== FACILITY) return { kind: "none", reason: `Counts by product exist only for ${HUB_NAME}; this facility counts whole areas.` };
  const after = observations(state)
    .filter((o) => o.sku === duplicate.sku && o.zoneId === duplicate.zoneId && o.at > duplicate.at)
    .sort((a, b) => a.at.localeCompare(b.at))[0];
  if (!after) return { kind: "none", reason: "No physical count of this product in this area has been recorded since the repeated entry." };
  // Variance is measured against the recorded ledger at the count. Before a correction it should equal the
  // duplicated quantity; if the correction was already posted before the count, the count should match (zero).
  const compensatedBeforeCount = state.transactions.some((t) => t.type === "compensation" && t.compensates === duplicate.id && t.at <= after.at);
  const expected = compensatedBeforeCount ? 0 : -duplicate.qty;
  return after.variance === expected ? { kind: "corroborates", observation: after } : { kind: "conflicts", observation: after };
}

export interface Assessment {
  incident: IncidentSpec;
  status: "open" | "recovered";
  eligibility: Eligibility;
  /** Why, in one sentence. */
  reason: string;
  original: Transaction | null;
  duplicate: Transaction | null;
  /** The engine's preview; computed for every incident whose postings exist (read-only). */
  preview: RecoveryPreview | null;
  evidence: PhysicalEvidence;
  /** The applied compensation, when there is one. */
  compensation: Transaction | null;
  /** True only when eligible: the single gate every approval path uses. */
  canApprove: boolean;
}

/** Eligibility of one incident against the current state. Null for an unknown incident. */
export function assessRecovery(state: OperationalState, incidentId: string): Assessment | null {
  const incident = state.incidents.find((i) => i.id === incidentId);
  if (!incident) return null;
  const original = state.transactions.find((t) => t.id === incident.originalTxnId) ?? null;
  const duplicate = state.transactions.find((t) => t.id === incident.duplicateTxnId) ?? null;
  const status = incidentStatus(state, incident);
  const base = { incident, status, original, duplicate, compensation: null, canApprove: false };
  if (!original || !duplicate)
    return { ...base, eligibility: "invalid", reason: "The original entry or the repeated entry is missing from the transaction history, so nothing can be calculated.", preview: null, evidence: { kind: "none", reason: "No flagged posting." } };
  const preview = previewRecovery(state, incident.id);
  const evidence = physicalEvidence(state, incident, duplicate);
  const compensation = state.transactions.find((t) => t.type === "compensation" && t.compensates === duplicate.id) ?? null;
  if (compensation)
    return { ...base, preview, evidence, compensation, eligibility: "applied", reason: `Corrective transaction ${compensation.id} cancelled out ${duplicate.id}. Both stay in the history.` };
  const failed = preview.checks.filter((c) => !c.pass);
  if (failed.length) return { ...base, preview, evidence, eligibility: "blocked", reason: `Not yet: ${failed.map((c) => plainCheck(c.label).toLowerCase()).join("; ")}.` };
  if (evidence.kind === "conflicts")
    return {
      ...base,
      preview,
      evidence,
      eligibility: "review",
      reason: `The ${evidence.observation.at.slice(11, 16)} UTC physical count differs from the records by ${evidence.observation.variance}, not by the ${-duplicate.qty} units recorded twice. Approval is held back until the evidence agrees.`,
    };
  return {
    ...base,
    preview,
    evidence,
    canApprove: true,
    eligibility: "eligible",
    reason:
      evidence.kind === "corroborates"
        ? "Every safety check passes and the physical recount differs from the records by exactly the amount recorded twice."
        : `Every safety check passes. ${evidence.reason}`,
  };
}

/* ---------------------------------------------------------------- queue */

export type QueueFilter = "all" | "open" | "eligible" | "applied" | "attention";
export type QueueSort = "detected-desc" | "detected-asc" | "units";

export interface QueueRow {
  assessment: Assessment;
  facilityName: string;
  zoneName: string;
  productName: string;
  /** Signed effect of the flagged posting on the ledger (the recorded discrepancy). */
  recordedEffect: number | null;
}

export function incidentQueue(state: OperationalState, o: { q?: string; filter?: QueueFilter; sort?: QueueSort } = {}): QueueRow[] {
  const q = (o.q ?? "").trim().toLowerCase();
  const rows = state.incidents
    .map((i) => assessRecovery(state, i.id)!)
    .map((a) => ({
      assessment: a,
      facilityName: state.facilities.find((f) => f.id === a.incident.facilityId)?.name ?? a.incident.facilityId,
      zoneName: state.zones.find((z) => z.id === a.incident.zoneId)?.name ?? a.incident.zoneId,
      productName: state.products.find((p) => p.sku === a.incident.sku)?.name ?? "Unknown product",
      recordedEffect: a.duplicate?.qty ?? null,
    }))
    .filter((r) => {
      const e = r.assessment.eligibility;
      if (o.filter === "open" && r.assessment.status !== "open") return false;
      if (o.filter === "eligible" && e !== "eligible") return false;
      if (o.filter === "applied" && e !== "applied") return false;
      if (o.filter === "attention" && !(e === "review" || e === "blocked" || e === "invalid")) return false;
      if (!q) return true;
      const i = r.assessment.incident;
      return [i.id, i.title, i.sku, i.duplicateTxnId, i.originalTxnId, r.facilityName, r.zoneName, r.productName].join(" ").toLowerCase().includes(q);
    });
  const sort = o.sort ?? "detected-desc";
  return rows.sort((a, b) =>
    sort === "units"
      ? Math.abs(b.recordedEffect ?? 0) - Math.abs(a.recordedEffect ?? 0) || b.assessment.incident.detectedAt.localeCompare(a.assessment.incident.detectedAt)
      : sort === "detected-asc"
        ? a.assessment.incident.detectedAt.localeCompare(b.assessment.incident.detectedAt)
        : b.assessment.incident.detectedAt.localeCompare(a.assessment.incident.detectedAt),
  );
}

/* ---------------------------------------------------------------- preview fingerprint */

/**
 * What the approver reviewed: incident, flagged posting, compensation id and
 * quantity, the balance before and after, and the ledger length the preview was
 * computed from. An approval carries it; if the ledger changed in between, the
 * fingerprint no longer matches and the approval is refused.
 */
export function previewFingerprint(state: OperationalState, p: RecoveryPreview): string {
  return [p.incident.id, p.duplicate.id, p.compensation.id, p.compensation.qty, p.before, p.after, state.transactions.length, state.transactions.at(-1)?.id ?? ""].join("|");
}

/* ---------------------------------------------------------------- plan context */

export interface RecoveryPlan {
  assessment: Assessment;
  /** Ledger positions, for historical links. */
  duplicateK: number;
  /** Recorded balance of the pair before and after the flagged posting. */
  beforeDuplicate: number | null;
  afterDuplicate: number | null;
  /** Recorded balance now. */
  current: number | null;
  /** Postings for the pair after the flagged posting, other than compensations: kept by recovery. */
  later: Transaction[];
  /** SKU observations of the pair from the flagged posting's day on (the Dallas hub only). */
  observations: Observation[];
  /** The rack row slotted for the SKU in the warehouse model, when there is one. */
  rackRow: string | null;
  /** What the preview does not cover. */
  limitations: string[];
}

export function recoveryPlan(state: OperationalState, incidentId: string): RecoveryPlan | null {
  const a = assessRecovery(state, incidentId);
  if (!a || !a.duplicate) return a ? { assessment: a, duplicateK: 0, beforeDuplicate: null, afterDuplicate: null, current: null, later: [], observations: [], rackRow: null, limitations: [] } : null;
  const idx = ledgerIndex(state);
  const d = a.duplicate;
  const k = idx.pos.get(d.id) ?? 0;
  const n = idx.order.length;
  const day = `${d.at.slice(0, 10)}T00:00:00.000Z`;
  const rtm = state.zones.filter((z) => z.facilityId === FACILITY);
  const limitations = [
    "The demo gives each transaction one timestamp. A corrective transaction approved here is stamped with the demo clock and placed after every earlier transaction.",
    "Rewind checks for one kind of mistake today: an entry recorded twice. Other kinds of error are not recognized or corrected.",
    "Approval in this demo is saved only in this browser and is not tied to a signed-in person or role.",
  ];
  if (a.evidence.kind === "none") limitations.unshift(a.evidence.reason);
  return {
    assessment: a,
    duplicateK: k,
    beforeDuplicate: k ? recordedAt(state, k - 1, d.sku, d.zoneId) : null,
    afterDuplicate: k ? recordedAt(state, k, d.sku, d.zoneId) : null,
    current: recordedAt(state, n, d.sku, d.zoneId),
    later: idx.order.slice(k).filter((t) => t.sku === d.sku && t.zoneId === d.zoneId && t.type !== "compensation"),
    observations: a.incident.facilityId === FACILITY ? observations(state).filter((o) => o.sku === d.sku && o.zoneId === d.zoneId && o.at >= day) : [],
    rackRow: a.incident.facilityId === FACILITY ? rowsHolding(rtm, d.sku).find((r) => r.startsWith(`${d.zoneId}:`)) ?? null : null,
    limitations,
  };
}

/* ---------------------------------------------------------------- verification */

export interface Verification {
  compensation: Transaction;
  /** Every compensation that neutralizes the flagged posting (exactly one is correct). */
  compensationCount: number;
  quantityMatches: boolean;
  /** Recorded balance immediately before and after the compensation, from the ledger. */
  before: number | null;
  after: number | null;
  /** The flagged and original postings are present and identical to the seeded record. */
  originalsPreserved: boolean;
  /** Every seeded posting is still in the ledger, unchanged. */
  historyPreserved: boolean;
  /** Postings after the duplicate for the pair, present and unchanged. */
  laterPreserved: Transaction[];
  incidentStatus: "open" | "recovered";
  /** The last observation of the pair at or before the compensation. */
  observation: Observation | null;
  /** Observed quantity minus the corrected interpretation of the ledger at that observation. */
  remainingAtObservation: number | null;
  /** Postings for the pair after the observation, other than this compensation. */
  sinceObservation: Transaction[];
}

/**
 * Checks the result of an applied recovery against the ledger and the seeded
 * history it started from. `base` is the seeded state (never modified).
 */
export function verifyRecovery(state: OperationalState, base: OperationalState, incidentId: string): Verification | null {
  const incident = state.incidents.find((i) => i.id === incidentId);
  if (!incident) return null;
  const comps = state.transactions.filter((t) => t.type === "compensation" && t.compensates === incident.duplicateTxnId);
  const comp = comps[0];
  const duplicate = state.transactions.find((t) => t.id === incident.duplicateTxnId);
  if (!comp || !duplicate) return null;
  const same = (a: Transaction | undefined, b: Transaction | undefined) => !!a && !!b && JSON.stringify(a) === JSON.stringify(b);
  const byId = new Map(state.transactions.map((t) => [t.id, t]));
  const idx = ledgerIndex(state);
  const ck = idx.pos.get(comp.id) ?? 0;
  const obs =
    incident.facilityId === FACILITY
      ? observations(state)
          .filter((o) => o.sku === comp.sku && o.zoneId === comp.zoneId && o.at <= comp.at)
          .sort((a, b) => b.at.localeCompare(a.at))[0] ?? null
      : null;
  let remaining: number | null = null;
  let since: Transaction[] = [];
  if (obs) {
    // The count covered every posting up to its time: compare it with the ledger at that boundary, read with later compensations.
    const kObs = idx.order.filter((t) => t.at <= obs.at).length;
    const corrected = correctedAt(state, kObs, comp.sku, comp.zoneId);
    remaining = corrected ? obs.quantity - corrected.value : null;
    since = idx.order.filter((t) => t.sku === comp.sku && t.zoneId === comp.zoneId && t.at > obs.at && t.id !== comp.id);
  }
  return {
    compensation: comp,
    compensationCount: comps.length,
    quantityMatches: comp.qty === -duplicate.qty,
    before: ck ? recordedAt(state, ck - 1, comp.sku, comp.zoneId) : null,
    after: ck ? recordedAt(state, ck, comp.sku, comp.zoneId) : null,
    originalsPreserved: same(byId.get(incident.duplicateTxnId), base.transactions.find((t) => t.id === incident.duplicateTxnId)) && same(byId.get(incident.originalTxnId), base.transactions.find((t) => t.id === incident.originalTxnId)),
    historyPreserved: base.transactions.every((t) => same(byId.get(t.id), t)),
    laterPreserved: base.transactions.filter((t) => t.sku === duplicate.sku && t.zoneId === duplicate.zoneId && t.at > duplicate.at && t.type !== "compensation" && same(byId.get(t.id), t)),
    incidentStatus: incidentStatus(state, incident),
    observation: obs,
    remainingAtObservation: remaining,
    sinceObservation: since,
  };
}

/* ---------------------------------------------------------------- audit history */

export interface CorrectionRecord {
  compensation: Transaction;
  /** The posting it neutralizes. */
  target: Transaction | null;
  incident: IncidentSpec | null;
  /** Ledger position of the compensation (1-based). */
  k: number;
  /** Where the record comes from: the seeded scenario history, or an approval saved in this browser session. */
  origin: "seeded" | "session";
  /** Approver name as stored (the demo session stores a fixed label, not an authenticated identity). */
  approvedBy: string;
  incidentStatus: "open" | "recovered" | null;
}

/**
 * Applied corrections, newest first, derived from the ledger itself (the only
 * stored record) and the session's list of approvals. There is no separate
 * audit log in the demo.
 */
export function correctionHistory(state: OperationalState, sessionRecoveries: readonly { incidentId: string; approvedBy: string }[]): CorrectionRecord[] {
  const idx = ledgerIndex(state);
  return idx.order
    .filter((t) => t.type === "compensation")
    .map((t) => {
      const incident = state.incidents.find((i) => i.duplicateTxnId === t.compensates) ?? null;
      const approval = incident ? sessionRecoveries.find((r) => r.incidentId === incident.id) : undefined;
      return {
        compensation: t,
        target: state.transactions.find((x) => x.id === t.compensates) ?? null,
        incident,
        k: idx.pos.get(t.id)!,
        origin: approval ? ("session" as const) : ("seeded" as const),
        approvedBy: approval?.approvedBy ?? t.actor,
        incidentStatus: incident ? incidentStatus(state, incident) : null,
      };
    })
    .sort((a, b) => b.k - a.k);
}

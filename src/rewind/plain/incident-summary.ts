// Plain-language incident summary. Every sentence is derived from the
// incident's own records (postings, counts, assessment); nothing is assumed
// beyond what the data shows, and no cause is claimed that the data cannot support.

import type { OperationalState } from "../model/types.ts";
import { assessRecovery, recoveryPlan } from "../ledger/recovery.ts";
import { fmtMoney, fmtTime, fmtUnits } from "../model/format.ts";
import { areaNameById, plainDetector, plainIncidentTitle, transactionTypeLabel } from "./labels.ts";

export interface IncidentSummary {
  incidentId: string;
  status: "open" | "recovered";
  /** What went wrong. */
  what: string;
  /** Where it happened. */
  where: string;
  /** What was affected. */
  affected: string;
  /** Why it matters. */
  why: string;
  /** Whether it can be fixed. */
  fixable: string;
  /** What to do next. */
  next: string;
  /** Technical identifiers, kept for details and links. */
  ids: { incident: string; original: string; duplicate: string; sourceRef: string; sku: string; compensation: string | null };
}

const WHY =
  "Stock records drive reordering, selling and audits, so a wrong number can lead to unnecessary orders or declined sales.";

export function incidentSummary(state: OperationalState, incidentId: string): IncidentSummary | null {
  const a = assessRecovery(state, incidentId);
  if (!a) return null;
  const { incident, original, duplicate } = a;
  const facility = state.facilities.find((f) => f.id === incident.facilityId)?.name ?? incident.facilityId;
  const area = areaNameById(state, incident.zoneId);
  const product = state.products.find((p) => p.sku === incident.sku);
  const productLabel = product ? `${product.name} (${incident.sku})` : incident.sku;
  const ids = {
    incident: incident.id,
    original: incident.originalTxnId,
    duplicate: incident.duplicateTxnId,
    sourceRef: duplicate?.sourceRef ?? original?.sourceRef ?? "",
    sku: incident.sku,
    compensation: a.compensation?.id ?? null,
  };
  const where = `${facility}, ${area}.`;

  if (!original || !duplicate) {
    return {
      incidentId,
      status: a.status,
      what: `${plainIncidentTitle(incident.title)}, but one of the two records is missing from the history.`,
      where,
      affected: productLabel + ".",
      why: WHY,
      fixable: "No. Rewind cannot calculate a safe fix without both records.",
      next: "Restore the missing records, then review this incident again.",
      ids,
    };
  }

  const qty = Math.abs(duplicate.qty);
  const gap = Math.round((Date.parse(duplicate.at) - Date.parse(original.at)) / 1000);
  const gapText = gap < 120 ? `${gap} seconds` : `${Math.round(gap / 60)} minutes`;
  const action = transactionTypeLabel(duplicate.type).toLowerCase();
  const direction = duplicate.qty < 0 ? "removed" : "added";
  const effect = duplicate.qty < 0 ? "too low" : "too high";
  const value = qty * (product?.unitCost ?? 0);
  const what = `The ${action} for source document ${duplicate.sourceRef} (${direction} ${fmtUnits(qty)} units) was recorded twice, ${gapText} apart, from the same source (${duplicate.actor}).`;
  const countNote =
    a.evidence.kind === "corroborates"
      ? ` A physical count at ${fmtTime(a.evidence.observation.at)} agrees: the shelf differs from the records by exactly ${fmtUnits(qty)} units.`
      : a.evidence.kind === "conflicts"
        ? ` A physical count at ${fmtTime(a.evidence.observation.at)} does not agree with that amount, so the evidence needs review.`
        : " No physical count of this product in this area has been recorded since, so the mistake is not independently confirmed.";
  const affected = `${productLabel}. The stock records are ${fmtUnits(qty)} units ${effect} (about ${fmtMoney(value)}).${countNote}`;

  if (a.status === "recovered" && a.compensation) {
    return {
      incidentId,
      status: "recovered",
      what,
      where,
      affected,
      why: WHY,
      fixable: `Already fixed. Corrective transaction ${a.compensation.id} cancelled the second entry. Both entries stay in the history.`,
      next: "Nothing more to do. To see the before and after, open the Time Machine.",
      ids,
    };
  }

  const preserved = a.preview?.preserved.length ?? 0;
  const keep = preserved > 0 ? ` ${preserved === 1 ? "The one later transaction stays" : `The ${preserved} later transactions stay`} untouched.` : "";
  if (a.eligibility === "eligible")
    return {
      incidentId,
      status: "open",
      what,
      where,
      affected,
      why: WHY,
      fixable: `Yes. Every safety check passes. Rewind can add one corrective transaction that restores ${fmtUnits(qty)} units. Nothing is edited or deleted.${keep}`,
      next: "Preview the correction, then approve it in the Recovery Center.",
      ids,
    };
  const blockedText =
    a.eligibility === "review"
      ? "Not yet. The evidence conflicts, so a person needs to review it before any fix."
      : a.eligibility === "invalid"
        ? "No. A record needed for the fix is missing."
        : "Not yet. At least one safety check fails.";
  return {
    incidentId,
    status: "open",
    what,
    where,
    affected,
    why: WHY,
    fixable: `${blockedText} ${a.reason}`,
    next: "Open the Recovery Center to see which check needs attention.",
    ids,
  };
}

/* ---------------------------------------------------------------- records against the shelf */

/**
 * What the records say now against what was last counted on the shelf. Null unless the two can
 * honestly be compared: the count supports the diagnosis and no stock has moved since it was taken
 * (a fix changes records, never stock).
 */
export function shelfComparison(state: OperationalState, incidentId: string): { recorded: number; counted: number } | null {
  const plan = recoveryPlan(state, incidentId);
  const a = plan?.assessment;
  if (!plan || !a?.duplicate || a.evidence.kind !== "corroborates" || plan.current === null) return null;
  const { observation } = a.evidence;
  const moved = state.transactions.some(
    (t) => t.sku === a.incident.sku && t.zoneId === a.incident.zoneId && t.at > observation.at && t.type !== "compensation",
  );
  return moved ? null : { recorded: plan.current, counted: observation.quantity };
}

/* ---------------------------------------------------------------- chronology */

export interface ChronologyEvent {
  at: string;
  /** Short plain heading. */
  label: string;
  /** One plain sentence with the figures, derived from the record. */
  detail: string;
  /** The record this event comes from (transaction, incident, count), kept for details and links. */
  recordId: string;
  kind: "normal" | "bad" | "good";
}

/** The incident as a short story in time order. Every line comes from a recorded transaction, count or incident. */
export function incidentChronology(state: OperationalState, incidentId: string): ChronologyEvent[] {
  const incident = state.incidents.find((i) => i.id === incidentId);
  const original = state.transactions.find((t) => t.id === incident?.originalTxnId);
  const duplicate = state.transactions.find((t) => t.id === incident?.duplicateTxnId);
  if (!incident || !original || !duplicate) return [];
  const area = areaNameById(state, incident.zoneId);
  const gap = Math.round((Date.parse(duplicate.at) - Date.parse(original.at)) / 1000);
  const signed = (n: number) => `${n > 0 ? "+" : "−"}${fmtUnits(Math.abs(n))}`;
  const events: ChronologyEvent[] = [
    {
      at: original.at,
      label: "Recorded once",
      detail: `${transactionTypeLabel(original.type)} ${original.sourceRef}: ${signed(original.qty)} units in ${area}.`,
      recordId: original.id,
      kind: "normal",
    },
    {
      at: duplicate.at,
      label: "Recorded again (the mistake)",
      detail: `The same source document, ${duplicate.sourceRef}, was entered a second time, ${gap < 120 ? `${gap} seconds` : `${Math.round(gap / 60)} minutes`} later: ${signed(duplicate.qty)} units.`,
      recordId: duplicate.id,
      kind: "bad",
    },
  ];
  const later = state.transactions
    .filter((t) => t.zoneId === duplicate.zoneId && t.sku === duplicate.sku && t.at > duplicate.at && t.at <= state.now && t.type !== "compensation")
    .slice(0, 1);
  for (const t of later)
    events.push({
      at: t.at,
      label: "A separate transaction followed",
      detail: `${transactionTypeLabel(t.type)} ${t.sourceRef}: ${signed(t.qty)} units. It is legitimate and stays untouched by the fix.`,
      recordId: t.id,
      kind: "normal",
    });
  events.push({
    at: incident.detectedAt,
    label: "Problem found",
    detail: `Found by the ${plainDetector(incident.detectedBy)}.`,
    recordId: incident.id,
    kind: "bad",
  });
  const recount = state.counts.find((c) => c.zoneId === duplicate.zoneId && c.at > duplicate.at && c.at <= state.now);
  if (recount)
    events.push({
      at: recount.at,
      label: "Physical recount",
      detail: `Staff counted ${fmtUnits(recount.countedUnits)} units across all products in ${area}.`,
      recordId: recount.id,
      kind: "normal",
    });
  const comp = state.transactions.find((t) => t.type === "compensation" && t.compensates === duplicate.id);
  if (comp)
    events.push({
      at: comp.at,
      label: "Fixed",
      detail: `Corrective transaction ${comp.id} added ${signed(comp.qty)} units. Nothing was deleted.`,
      recordId: comp.id,
      kind: "good",
    });
  return events.sort((a, b) => a.at.localeCompare(b.at));
}

/* ---------------------------------------------------------------- graph wording */

/** Plain wording for the relationship graph's edge labels. The graph's own data is unchanged. */
export function plainRelation(relation: string): string {
  if (relation.startsWith("same document ")) return `same source document ${relation.slice("same document ".length)}`;
  const map: Record<string, string> = {
    "part of": "is part of",
    "posted to": "recorded in",
    "changes stock of": "changes stock of",
    flags: "flags as repeated",
    "posted later, independent": "recorded later, unrelated",
    counted: "counted in",
    "gap equals duplicate": "gap equals the repeated amount",
    neutralizes: "cancels out",
  };
  return map[relation] ?? relation;
}

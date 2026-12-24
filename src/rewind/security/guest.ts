// The demo's security alerts. Everything here is fictional.
//
// The duplicate entry is found in the demo's own ledger by the same detector the rest of the demo
// uses, so it closes itself when the correction is approved. The others are labelled examples about
// access and changes, which a browser demo has no real records of. None of them adds a stock
// movement the ledger does not contain. Only the visitor's "close this alert" choices are saved, in
// this browser, apart from the rest of the demo.

import { detectDuplicatePostings } from "../model/engine.ts";
import { BASE_STATE, type PersistedRecovery } from "../session/session.ts";
import type { OperationalState, Transaction } from "../model/types.ts";
import { byUrgency, exportFile, type ChosenResolution, type ExportFile, type ExportFormat, type ExportKind, type SecurityAlert } from "./alerts.ts";
import { RULES, type RuleId } from "./rules.ts";

export const GUEST_SECURITY_KEY = "rewind-demo-security";
export const GUEST_SECURITY_VERSION = 1;
/** When the demo "closed" an alert: fixed, like every other time in the demo. */
const CLOSED_AT = "2026-11-30T15:00:00.000Z";

export type Resolutions = Readonly<Record<string, ChosenResolution>>;

interface Moment {
  at: string;
  count: number;
  [fact: string]: string | number;
}

function example(id: string, rule: RuleId, moments: Moment[], evidence: Record<string, unknown>): SecurityAlert {
  const first = moments[0]!.at;
  const last = moments[moments.length - 1]!.at;
  return {
    id,
    rule,
    severity: RULES[rule].severity,
    status: "open",
    resolution: null,
    firstActivityAt: first,
    lastActivityAt: last,
    detectedAt: last,
    resolvedAt: null,
    occurrences: moments.reduce((sum, m) => sum + m.count, 0),
    evidence: { ...evidence, moments, example: true },
  };
}

const at = (time: string) => `2026-11-30T${time}.000Z`;

export const EXAMPLES: readonly SecurityAlert[] = [
  example(
    "example-outsider",
    "OUTSIDER_ATTEMPTS",
    [
      { at: at("13:02:10"), count: 2 },
      { at: at("13:04:30"), count: 3 },
      { at: at("13:09:05"), count: 1 },
    ],
    { accountRef: "3f9c2a17" },
  ),
  example("example-admin", "ADMIN_ACCESS_GRANTED", [{ at: at("08:15:00"), count: 1 }], {
    role: "administrator",
    change: "ROLE_CHANGED",
  }),
  example(
    "example-conflicts",
    "CONFLICTING_CHANGES",
    [
      { at: at("11:40:02"), count: 2, record: "TX-90011" },
      { at: at("11:42:15"), count: 2, record: "TX-90012" },
      { at: at("11:44:48"), count: 2, record: "TX-90013" },
    ],
    { records: ["TX-90011", "TX-90012", "TX-90013"] },
  ),
  example(
    "example-flood",
    "REQUEST_FLOOD",
    [
      { at: at("10:20:00"), count: 9 },
      { at: at("10:21:00"), count: 14 },
    ],
    { accountRef: "b81d04c6" },
  ),
];

function duplicateAlert(original: Transaction, duplicate: Transaction, state: OperationalState): SecurityAlert {
  const incident = state.incidents.find((i) => i.duplicateTxnId === duplicate.id);
  const correction = state.transactions.find((t) => t.compensates === duplicate.id);
  return {
    id: `ledger-duplicate-${duplicate.id}`,
    rule: "DUPLICATE_ENTRY",
    severity: RULES.DUPLICATE_ENTRY.severity,
    status: correction ? "resolved" : "open",
    resolution: correction ? "corrected" : null,
    firstActivityAt: original.at,
    lastActivityAt: duplicate.at,
    detectedAt: incident?.detectedAt ?? duplicate.at,
    resolvedAt: correction?.at ?? null,
    occurrences: 2,
    evidence: {
      facility: duplicate.facilityId,
      zone: duplicate.zoneId,
      sku: duplicate.sku,
      quantity: duplicate.qty,
      documentRef: duplicate.sourceRef,
      reportedActor: duplicate.actor,
      transactions: [original.id, duplicate.id],
      secondsApart: Math.round((Date.parse(duplicate.at) - Date.parse(original.at)) / 1000),
      ...(incident ? { incidentRef: incident.id } : {}),
    },
  };
}

/** Duplicates already corrected before the visitor arrived are history, not alerts. */
const CORRECTED_BEFORE = new Set(detectDuplicatePostings(BASE_STATE).filter((d) => d.compensated).map((d) => d.duplicate.id));

export function guestAlerts(state: OperationalState, resolutions: Resolutions): SecurityAlert[] {
  const found = detectDuplicatePostings(state)
    .filter((d) => !CORRECTED_BEFORE.has(d.duplicate.id))
    .map((d) => duplicateAlert(d.original, d.duplicate, state));
  return [...found, ...EXAMPLES]
    .map((alert): SecurityAlert => {
      const chosen = resolutions[alert.id];
      return chosen && alert.status === "open" ? { ...alert, status: "resolved", resolution: chosen, resolvedAt: CLOSED_AT } : alert;
    })
    .sort(byUrgency);
}

const CHOICES: readonly ChosenResolution[] = ["expected", "handled", "false_alarm"];
const knownIds = () => new Set([...EXAMPLES.map((e) => e.id), ...detectDuplicatePostings(BASE_STATE).map((d) => `ledger-duplicate-${d.duplicate.id}`)]);

/** Browser storage can be edited by anyone with the device: anything unexpected is discarded. */
export function parseResolutions(stored: string | null): Resolutions {
  if (stored === null) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(stored);
  } catch {
    return {};
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const { version, resolutions, ...rest } = raw as Record<string, unknown>;
  if (version !== GUEST_SECURITY_VERSION || Object.keys(rest).length > 0) return {};
  if (typeof resolutions !== "object" || resolutions === null || Array.isArray(resolutions)) return {};
  const known = knownIds();
  const entries = Object.entries(resolutions);
  if (!entries.every(([id, choice]) => known.has(id) && CHOICES.includes(choice as ChosenResolution))) return {};
  return Object.fromEntries(entries) as Resolutions;
}

/** Copies of the demo's fictional records, made in the browser. */
export function guestExport(
  kind: ExportKind,
  format: ExportFormat,
  alerts: readonly SecurityAlert[],
  recoveries: readonly PersistedRecovery[],
  resolutions: Resolutions,
): ExportFile {
  const rows: Record<string, unknown>[] =
    kind === "alerts"
      ? alerts.map(({ evidence, ...alert }) => ({ data: "fictional demo", ...alert, evidence }))
      : kind === "audit"
        ? [
            ...recoveries.map((r) => ({ data: "fictional demo", action: "correction approved", about: r.incidentId, by: r.approvedBy })),
            ...Object.entries(resolutions).map(([id, choice]) => ({ data: "fictional demo", action: `alert closed (${choice})`, about: id, by: "Demo visitor" })),
          ]
        : EXAMPLES.flatMap((alert) =>
            (alert.evidence.moments as Moment[]).map((m) => ({
              data: "fictional demo",
              at: m.at,
              rule: alert.rule,
              accountRef: (alert.evidence.accountRef as string | undefined) ?? null,
              count: m.count,
            })),
          );
  return exportFile(`rewind-demo-${kind}`, format, rows);
}

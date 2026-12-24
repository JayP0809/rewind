// Validation for workspace query parameters. Unknown or malformed values are
// dropped (never echoed into the page), so a hand-edited URL can only select
// entities that exist in the model.

import { BASE_STATE } from "./session.ts";
import type { FacilityId } from "../model/types.ts";
import { eventClips } from "../activity/activity.ts";
import { isKnownObject } from "../spatial/objects.ts";
import { TXN_ID, parseTxnQuery, type TxnQuery } from "../ledger/explorer.ts";
import { STOCK_ZONE_CODES, isBoundarySpec, type BoundarySpec, type Scope } from "../ledger/history.ts";
import { SANDBOX_INCIDENT, SANDBOX_TXN, isScenarioId } from "../simulation/sandbox.ts";
import type { ScenarioId } from "../simulation/scenarios.ts";

/**
 * Simulation context (`?sim=<scenario>`). `present` with a null scenario means the link named an invalid
 * simulation: the page must show an error, never fall back to the primary, approval-capable view.
 */
export function parseSimContext(p: SearchParams): { present: boolean; scenario: ScenarioId | null } {
  if (p.sim === undefined) return { present: false, scenario: null };
  const v = one(p.sim);
  return { present: true, scenario: isScenarioId(v) ? v : null };
}

export type SearchParams = Record<string, string | string[] | undefined>;

const one = (v: string | string[] | undefined): string | null => (typeof v === "string" && v.length <= 40 ? v : null);

export type WorldView = "command" | "twin";
export type InvestigationMode = "explore" | "investigate" | "history" | "preview" | "recovered";
const MODES: InvestigationMode[] = ["explore", "investigate", "history", "preview", "recovered"];

export function parseWorldParams(p: SearchParams): { view: WorldView; zone: string | null } {
  const view = one(p.view) === "twin" ? "twin" : "command";
  const zone = one(p.zone);
  const valid = zone && BASE_STATE.zones.some((z) => z.id === zone && z.facilityId === "rtm") ? zone : null;
  return { view, zone: valid };
}

/** A selected operational object (zone, rack row, bay, dock, equipment or event trailer), only if it exists. */
export function parseWorldObject(p: SearchParams): string | null {
  const id = one(p.object);
  if (!id) return null;
  const zones = BASE_STATE.zones.filter((z) => z.facilityId === "rtm");
  return isKnownObject(zones, eventClips(BASE_STATE), id) ? id : null;
}

export function parseNetworkParams(p: SearchParams): { facility: FacilityId | null } {
  const f = one(p.facility);
  return { facility: BASE_STATE.facilities.some((x) => x.id === f) ? (f as FacilityId) : null };
}

export function parseInvestigationParams(p: SearchParams): {
  incident: string | null;
  mode: InvestigationMode;
  txn: string | null;
} {
  const incident = one(p.incident);
  const mode = one(p.mode);
  const txn = one(p.txn);
  return {
    incident: BASE_STATE.incidents.some((i) => i.id === incident) ? incident : null,
    // No explicit mode and no selected transaction: open on the plain Story.
    // An explicit but invalid mode still falls back to the browse list.
    mode: MODES.includes(mode as InvestigationMode) ? (mode as InvestigationMode) : p.mode === undefined && !txn ? "investigate" : "explore",
    txn: txn && /^TX-[A-Z0-9]{1,12}$/.test(txn) && BASE_STATE.transactions.some((t) => t.id === txn) ? txn : null,
  };
}

const ZONE_CODES = [...new Set(BASE_STATE.zones.map((z) => z.code))];
/** Compensation ids the recovery engine can append in a session (`TX-C` plus the duplicate's number). */
const COMPENSATION_IDS = new Set(BASE_STATE.incidents.map((i) => `TX-C${i.duplicateTxnId.replace(/^TX-/, "")}`));

/**
 * Transaction workspace parameters. The selected id must be a posting in the
 * seeded ledger or a compensation the recovery engine can produce; the
 * workspace then checks it against the live session ledger.
 */
export function parseTransactionParams(p: SearchParams, sandbox = false): { query: TxnQuery; txn: string | null } {
  const query = parseTxnQuery(p, { facilities: BASE_STATE.facilities.map((f) => f.id), zoneCodes: ZONE_CODES });
  const txn = one(p.txn);
  const valid = txn && (sandbox ? SANDBOX_TXN.test(txn) : TXN_ID.test(txn) && (BASE_STATE.transactions.some((t) => t.id === txn) || COMPENSATION_IDS.has(txn))) ? txn : null;
  return { query, txn: valid };
}

export interface TimeMachineParams {
  /** Selected state boundary. */
  at: BoundarySpec | null;
  /** Comparison state ("latest" for the current state). */
  vs: BoundarySpec | null;
  scope: Scope;
  incident: string | null;
}

/** A boundary spec is accepted only when it names start, latest, or a posting the seeded ledger or the recovery engine can contain. */
export function parseBoundary(v: string | string[] | undefined, sandbox = false): BoundarySpec | null {
  const s = one(v);
  if (!s || !isBoundarySpec(s)) return null;
  if (s === "start" || s === "latest") return s;
  const id = s.split(":")[1]!;
  if (sandbox) return SANDBOX_TXN.test(id) ? s : null;
  return BASE_STATE.transactions.some((t) => t.id === id) || COMPENSATION_IDS.has(id) ? s : null;
}

/**
 * Time Machine parameters. An incident link expands to the states immediately
 * before and after its flagged posting, scoped to the affected SKU and zone,
 * unless the link names its own boundaries or scope.
 */
export function parseTimeMachineParams(p: SearchParams, sandbox = false): TimeMachineParams {
  const incidentId = one(p.incident);
  const incident = sandbox ? null : BASE_STATE.incidents.find((i) => i.id === incidentId) ?? null;
  const facility = one(p.facility);
  const zone = one(p.zone);
  const sku = one(p.sku);
  const scope: Scope = {
    facility: BASE_STATE.facilities.some((f) => f.id === facility) ? (facility as FacilityId) : null,
    zone: zone && (STOCK_ZONE_CODES as readonly string[]).includes(zone) ? zone : null,
    sku: sku && BASE_STATE.products.some((x) => x.sku === sku) ? sku : null,
  };
  let at = parseBoundary(p.at, sandbox);
  let vs = parseBoundary(p.vs, sandbox);
  if (incident) {
    at ??= `after:${incident.duplicateTxnId}`;
    vs ??= `before:${incident.duplicateTxnId}`;
    if (!scope.facility && !scope.zone && !scope.sku) {
      scope.facility = incident.facilityId;
      scope.zone = BASE_STATE.zones.find((z) => z.id === incident.zoneId)!.code;
      scope.sku = incident.sku;
    }
  }
  // In a sandbox the incident is checked by format here and expanded by the workspace against the sandbox ledger.
  if (sandbox) return { at, vs, scope, incident: incidentId && SANDBOX_INCIDENT.test(incidentId) ? incidentId : null };
  return { at, vs, scope, incident: incident?.id ?? null };
}

/** A historical boundary for the Operations World (`?at=`). "latest" is the live view, so it is not historical. */
export function parseWorldHistory(p: SearchParams, sandbox = false): BoundarySpec | null {
  const at = parseBoundary(p.at, sandbox);
  return at === "latest" ? null : at;
}

/**
 * Recovery Center parameters. `incident` must be a known incident; `compensation` must be a compensation
 * in the seeded ledger or one the recovery engine can post, and selects its incident.
 */
export function parseRecoveryParams(p: SearchParams, sandbox = false): { incident: string | null; compensation: string | null } {
  const incidentId = one(p.incident);
  const compensation = one(p.compensation);
  if (sandbox)
    return { incident: incidentId && SANDBOX_INCIDENT.test(incidentId) ? incidentId : null, compensation: compensation && /^TX-CS\d{1,6}$/.test(compensation) ? compensation : null };
  const known = (id: string | null) => BASE_STATE.incidents.find((i) => i.id === id) ?? null;
  if (compensation && TXN_ID.test(compensation)) {
    const seeded = BASE_STATE.transactions.find((t) => t.id === compensation && t.type === "compensation");
    const target = seeded?.compensates ?? (COMPENSATION_IDS.has(compensation) ? `TX-${compensation.slice(4)}` : null);
    const inc = BASE_STATE.incidents.find((i) => i.duplicateTxnId === target);
    if (inc) return { incident: inc.id, compensation };
  }
  const inc = known(incidentId);
  return { incident: inc?.id ?? null, compensation: null };
}

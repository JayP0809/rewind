// Integrated demo session. Pure and framework-free so it can be unit
// tested and later replaced by a server API without touching the workspaces.
//
// Authoritative state = deterministic seeded history + the ordered list of
// recoveries the user approved. Only that list is persisted; every number on
// screen is re-derived by replaying it. Previews and selections are transient.

import { applyRecovery, incidentStatus, previewRecovery } from "../model/engine.ts";
import { assessRecovery, previewFingerprint } from "../ledger/recovery.ts";
import { createDemoState, DEMO_SEED } from "../model/fixtures.ts";
import type { OperationalState } from "../model/types.ts";

export const SESSION_VERSION = 1;
export const SESSION_STORAGE_KEY = "rewind-demo-session";

export interface PersistedRecovery {
  incidentId: string;
  approvedBy: string;
}

/** Exactly what is written to browser storage. No derived values. */
export interface SessionData {
  version: typeof SESSION_VERSION;
  seed: number;
  recoveries: PersistedRecovery[];
}

export interface SessionState {
  data: SessionData;
  /** Transient: never persisted, never changes operational state. */
  previewingId: string | null;
  notice: string | null;
}

export const INITIAL_DATA: SessionData = { version: SESSION_VERSION, seed: DEMO_SEED, recoveries: [] };
export const INITIAL_SESSION: SessionState = { data: INITIAL_DATA, previewingId: null, notice: null };
export const DEMO_APPROVER = "Demo operator";

const BASE = createDemoState(DEMO_SEED);
const cache = new WeakMap<SessionData, OperationalState>();

/** Rebuilds operational state by replaying approved recoveries on the seeded history. */
export function materialize(data: SessionData): OperationalState {
  const hit = cache.get(data);
  if (hit) return hit;
  let state = BASE;
  for (const r of data.recoveries) state = applyRecovery(state, r.incidentId, r.approvedBy);
  cache.set(data, state);
  return state;
}

export type ParseResult = { ok: true; data: SessionData } | { ok: false; reason: string };

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

function exactKeys(o: Record<string, unknown>, keys: string[]): boolean {
  const k = Object.keys(o);
  return k.length === keys.length && keys.every((key) => k.includes(key));
}

/**
 * Strict validation of untrusted persisted data (browser storage can be edited
 * by anyone with the device). Fails closed: anything unexpected is rejected.
 */
export function parseSession(raw: unknown): ParseResult {
  if (!isPlainObject(raw) || !exactKeys(raw, ["version", "seed", "recoveries"])) return { ok: false, reason: "shape" };
  if (raw.version !== SESSION_VERSION) return { ok: false, reason: "version" };
  if (raw.seed !== DEMO_SEED) return { ok: false, reason: "seed" };
  if (!Array.isArray(raw.recoveries) || raw.recoveries.length > BASE.incidents.length) return { ok: false, reason: "recoveries" };
  const seen = new Set<string>();
  const recoveries: PersistedRecovery[] = [];
  for (const r of raw.recoveries) {
    if (!isPlainObject(r) || !exactKeys(r, ["incidentId", "approvedBy"])) return { ok: false, reason: "recovery shape" };
    const { incidentId, approvedBy } = r;
    if (typeof incidentId !== "string" || !BASE.incidents.some((i) => i.id === incidentId)) return { ok: false, reason: "incident" };
    if (typeof approvedBy !== "string" || approvedBy.length === 0 || approvedBy.length > 60 || !/^[\w .()-]+$/.test(approvedBy)) {
      return { ok: false, reason: "approver" };
    }
    if (seen.has(incidentId)) return { ok: false, reason: "duplicate" };
    seen.add(incidentId);
    recoveries.push({ incidentId, approvedBy });
  }
  const data: SessionData = { version: SESSION_VERSION, seed: DEMO_SEED, recoveries };
  try {
    materialize(data);
  } catch {
    return { ok: false, reason: "replay" };
  }
  return { ok: true, data };
}

/** Parses a stored JSON string. Missing storage is a normal fresh start, not an error. */
export function loadSession(stored: string | null): { session: SessionState; discarded: string | null } {
  if (stored === null) return { session: INITIAL_SESSION, discarded: null };
  let raw: unknown;
  try {
    raw = JSON.parse(stored);
  } catch {
    return { session: withNotice("json"), discarded: "json" };
  }
  const parsed = parseSession(raw);
  if (!parsed.ok) return { session: withNotice(parsed.reason), discarded: parsed.reason };
  return { session: { data: parsed.data, previewingId: null, notice: null }, discarded: null };
}

function withNotice(reason: string): SessionState {
  return { ...INITIAL_SESSION, notice: `A saved demo session could not be used (${reason}), so the demo started fresh.` };
}

export type SessionAction =
  | { type: "preview"; incidentId: string }
  | { type: "cancel" }
  /**
   * `expected` is the fingerprint of the preview the approver reviewed (Recovery Center always sends it).
   * When given, the approval is refused unless the engine recomputes exactly the same correction.
   */
  | { type: "approve"; incidentId: string; approvedBy?: string; expected?: string }
  | { type: "reset" }
  | { type: "dismiss" }
  | { type: "replace"; session: SessionState };

export function sessionReducer(s: SessionState, a: SessionAction): SessionState {
  switch (a.type) {
    case "preview": {
      const state = materialize(s.data);
      const incident = state.incidents.find((i) => i.id === a.incidentId);
      if (!incident) return { ...s, notice: "Unknown incident." };
      if (incidentStatus(state, incident) !== "open") return { ...s, previewingId: null, notice: "This incident is already recovered." };
      return { ...s, previewingId: a.incidentId, notice: null };
    }
    case "cancel":
      return { ...s, previewingId: null };
    case "approve": {
      const state = materialize(s.data);
      const incident = state.incidents.find((i) => i.id === a.incidentId);
      // Idempotent: approving twice, from two workspaces or two tabs, never posts twice.
      if (!incident || s.data.recoveries.some((r) => r.incidentId === a.incidentId) || incidentStatus(state, incident) !== "open") {
        return { ...s, previewingId: null, notice: "Already recovered. Nothing new was posted." };
      }
      if (s.previewingId !== a.incidentId) return { ...s, notice: "Preview the correction before approving it." };
      // One gate for every approval path: the engine checks plus the physical evidence rule.
      const assessment = assessRecovery(state, a.incidentId);
      if (!assessment?.canApprove || !previewRecovery(state, a.incidentId).canApply) return { ...s, notice: "The correction did not pass validation, so nothing was posted." };
      if (a.expected !== undefined && a.expected !== previewFingerprint(state, previewRecovery(state, a.incidentId, a.approvedBy ?? DEMO_APPROVER)))
        return { ...s, previewingId: null, notice: "The ledger changed since this preview, so nothing was posted. Preview the correction again." };
      const data: SessionData = {
        ...s.data,
        recoveries: [...s.data.recoveries, { incidentId: a.incidentId, approvedBy: a.approvedBy ?? DEMO_APPROVER }],
      };
      return { data, previewingId: null, notice: null };
    }
    case "reset":
      return INITIAL_SESSION;
    case "dismiss":
      return { ...s, notice: null };
    case "replace":
      return a.session;
  }
}

export const BASE_STATE = BASE;

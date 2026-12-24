// Simulation sandbox: its own state, separate from the primary demo
// session. Like the session, only the inputs are stored (scenario, settings,
// the steps taken and the approved recoveries); every number is re-derived by
// replaying them through the scenario and the existing recovery engine. It is
// kept in sessionStorage under its own key, never the primary session's.

import type { OperationalState } from "../model/types.ts";
import { applyRecovery, previewRecovery, type RecoveryPreview } from "../model/engine.ts";
import { assessRecovery, previewFingerprint } from "../ledger/recovery.ts";
import { SCENARIOS, SCENARIO_IDS, defaultConfig, parseConfig, validSteps, type Analysis, type Config, type ScenarioDef, type ScenarioId } from "./scenarios.ts";

export const SANDBOX_VERSION = 1;
export const SANDBOX_STORAGE_KEY = "rewind-simulation-sandbox";
export const SANDBOX_APPROVER = "Sandbox operator";

export interface SandboxData {
  version: typeof SANDBOX_VERSION;
  scenario: ScenarioId;
  config: Config;
  /** Steps taken, in canonical order. */
  steps: string[];
  /** Incidents whose recovery was approved in the sandbox, in order. */
  approvals: string[];
}

export interface SandboxState {
  data: SandboxData | null;
  /** Transient: never stored. */
  previewingId: string | null;
  notice: string | null;
}

export const EMPTY_SANDBOX: SandboxState = { data: null, previewingId: null, notice: null };

export interface SimRun {
  def: ScenarioDef;
  config: Config;
  steps: ReadonlySet<string>;
  /** The sandbox ledger before any recovery (the failure, detection and counts included). */
  failed: OperationalState;
  /** The sandbox ledger now: failed plus approved compensations. */
  state: OperationalState;
  analysis: Analysis;
}

const cache = new WeakMap<SandboxData, SimRun>();

/** Replays a sandbox through its scenario and the existing recovery engine. Throws if a stored approval no longer applies. */
export function runSandbox(data: SandboxData): SimRun {
  const hit = cache.get(data);
  if (hit) return hit;
  const def = SCENARIOS[data.scenario];
  const steps = new Set(data.steps);
  const failed = def.build(data.config, steps);
  let state = failed;
  for (const id of data.approvals) {
    if (!assessRecovery(state, id)?.canApprove) throw new Error(`Approval for ${id} does not apply`);
    state = applyRecovery(state, id, SANDBOX_APPROVER);
  }
  const run: SimRun = { def, config: data.config, steps, failed, state, analysis: def.analyze(data.config, steps, state, failed) };
  cache.set(data, run);
  return run;
}

export function sandboxPreview(s: SandboxState): RecoveryPreview | null {
  if (!s.data || !s.previewingId) return null;
  const st = runSandbox(s.data).state;
  return st.incidents.some((i) => i.id === s.previewingId) ? previewRecovery(st, s.previewingId, SANDBOX_APPROVER) : null;
}

export type SandboxAction =
  | { type: "start"; scenario: ScenarioId; config?: unknown }
  | { type: "configure"; config: unknown }
  | { type: "step"; step: string }
  | { type: "preview"; incidentId: string }
  | { type: "cancel" }
  /** `expected` is required: a sandbox approval must name the exact preview it reviewed. */
  | { type: "approve"; incidentId: string; expected: string }
  | { type: "reset" }
  | { type: "exit" }
  | { type: "dismiss" }
  | { type: "replace"; state: SandboxState };

export function sandboxReducer(s: SandboxState, a: SandboxAction): SandboxState {
  switch (a.type) {
    case "start": {
      const def = SCENARIOS[a.scenario];
      if (!def) return { ...s, notice: "Unknown scenario." };
      const parsed = parseConfig(def, a.config ?? defaultConfig(def));
      if (!parsed.ok) return { ...s, notice: parsed.errors.join(" ") };
      return { data: { version: SANDBOX_VERSION, scenario: a.scenario, config: parsed.config, steps: [], approvals: [] }, previewingId: null, notice: null };
    }
    case "configure": {
      if (!s.data) return s;
      if (s.data.steps.length) return { ...s, notice: "Reset the simulation before changing its settings." };
      const parsed = parseConfig(SCENARIOS[s.data.scenario], a.config);
      if (!parsed.ok) return { ...s, notice: parsed.errors.join(" ") };
      return { data: { ...s.data, config: parsed.config }, previewingId: null, notice: null };
    }
    case "step": {
      if (!s.data) return { ...s, notice: "Choose a scenario first." };
      if (s.data.steps.includes(a.step)) return { ...s, notice: "That step has already been taken. Nothing changed." };
      const steps = validSteps(SCENARIOS[s.data.scenario], [...s.data.steps, a.step]);
      if (!steps) return { ...s, notice: "That step is not available yet." };
      if (s.data.approvals.length) return { ...s, notice: "Reset the simulation before taking more steps after a recovery." };
      return { ...s, data: { ...s.data, steps }, previewingId: null, notice: null };
    }
    case "preview": {
      if (!s.data) return s;
      const a2 = assessRecovery(runSandbox(s.data).state, a.incidentId);
      if (!a2) return { ...s, notice: "Unknown incident in this simulation." };
      if (!a2.canApprove) return { ...s, previewingId: null, notice: a2.status === "recovered" ? "This incident is already recovered." : "This incident is not eligible for recovery." };
      return { ...s, previewingId: a.incidentId, notice: null };
    }
    case "cancel":
      return { ...s, previewingId: null };
    case "approve": {
      if (!s.data) return s;
      if (s.data.approvals.includes(a.incidentId)) return { ...s, previewingId: null, notice: "Already recovered. Nothing new was posted." };
      if (s.previewingId !== a.incidentId) return { ...s, notice: "Preview the correction before approving it." };
      const state = runSandbox(s.data).state;
      const assessment = assessRecovery(state, a.incidentId);
      if (!assessment?.canApprove) return { ...s, previewingId: null, notice: "The correction did not pass validation, so nothing was posted." };
      if (typeof a.expected !== "string" || a.expected !== previewFingerprint(state, previewRecovery(state, a.incidentId, SANDBOX_APPROVER)))
        return { ...s, previewingId: null, notice: "The simulation changed since this preview, so nothing was posted. Preview the correction again." };
      return { data: { ...s.data, approvals: [...s.data.approvals, a.incidentId] }, previewingId: null, notice: null };
    }
    case "reset":
      return s.data ? { data: { ...s.data, steps: [], approvals: [] }, previewingId: null, notice: null } : s;
    case "exit":
      return EMPTY_SANDBOX;
    case "dismiss":
      return { ...s, notice: null };
    case "replace":
      return a.state;
  }
}

/** Strict validation of stored sandbox data (sessionStorage can be edited). Fails closed. */
export function parseSandbox(raw: unknown): SandboxData | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const keys = Object.keys(r).sort().join(",");
  if (keys !== "approvals,config,scenario,steps,version" || r.version !== SANDBOX_VERSION) return null;
  if (typeof r.scenario !== "string" || !SCENARIO_IDS.includes(r.scenario as ScenarioId)) return null;
  const def = SCENARIOS[r.scenario as ScenarioId];
  const parsed = parseConfig(def, r.config);
  if (!parsed.ok) return null;
  if (!Array.isArray(r.steps) || !r.steps.every((x) => typeof x === "string")) return null;
  const steps = validSteps(def, r.steps as string[]);
  if (!steps || steps.join() !== (r.steps as string[]).join()) return null;
  if (!Array.isArray(r.approvals) || r.approvals.length > 4 || !r.approvals.every((x) => typeof x === "string" && /^INC-S\d{2}$/.test(x))) return null;
  if (new Set(r.approvals).size !== r.approvals.length) return null;
  const data: SandboxData = { version: SANDBOX_VERSION, scenario: r.scenario as ScenarioId, config: parsed.config, steps, approvals: r.approvals as string[] };
  try {
    runSandbox(data);
  } catch {
    return null;
  }
  return data;
}

export function loadSandbox(stored: string | null): SandboxState {
  if (stored === null) return EMPTY_SANDBOX;
  try {
    const data = parseSandbox(JSON.parse(stored));
    return data ? { data, previewingId: null, notice: null } : { ...EMPTY_SANDBOX, notice: "A saved simulation could not be used, so it was cleared." };
  } catch {
    return { ...EMPTY_SANDBOX, notice: "A saved simulation could not be used, so it was cleared." };
  }
}

/** Identifier forms that only exist in the sandbox (validated by format; the client checks them against the sandbox ledger). */
export const SANDBOX_TXN = /^TX-C?S\d{1,6}$/;
export const SANDBOX_INCIDENT = /^INC-S\d{2}$/;
export const isScenarioId = (v: unknown): v is ScenarioId => typeof v === "string" && SCENARIO_IDS.includes(v as ScenarioId);

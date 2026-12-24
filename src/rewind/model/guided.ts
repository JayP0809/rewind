// Pure state machine for the six-stage guided investigation (Prototype E).
// Advancing never changes business state. Only an explicit approval, made
// while the preview is open, appends the compensating posting.

import { applyRecovery, incidentStatus, previewRecovery } from "./engine.ts";
import type { OperationalState } from "./types.ts";

export const GUIDED_STAGES = [
  { n: 1, title: "Enter the business" },
  { n: 2, title: "Follow a delivery" },
  { n: 3, title: "Discover a mistake" },
  { n: 4, title: "Investigate the history" },
  { n: 5, title: "Preview the fix" },
  { n: 6, title: "Restore the stock" },
] as const;

export type StageNumber = 1 | 2 | 3 | 4 | 5 | 6;

export interface GuidedState {
  base: OperationalState;
  session: OperationalState;
  incidentId: string;
  stage: StageNumber;
  /** Posting being inspected in stage 4. Read-only: never alters session. */
  inspectedTxnId: string | null;
  previewOpen: boolean;
  /** Last rejected action, shown to the user. */
  notice: string | null;
}

export type GuidedAction =
  | { type: "next" }
  | { type: "prev" }
  | { type: "goto"; stage: StageNumber }
  | { type: "inspect"; txnId: string | null }
  | { type: "openPreview" }
  | { type: "closePreview" }
  | { type: "approve" }
  | { type: "reset" };

export function initGuided(base: OperationalState, incidentId: string): GuidedState {
  return { base, session: base, incidentId, stage: 1, inspectedTxnId: null, previewOpen: false, notice: null };
}

export function isRecovered(s: GuidedState): boolean {
  const incident = s.session.incidents.find((i) => i.id === s.incidentId);
  return incident ? incidentStatus(s.session, incident) === "recovered" : false;
}

const clamp = (n: number): StageNumber => Math.min(6, Math.max(1, n)) as StageNumber;

export function guidedReducer(s: GuidedState, action: GuidedAction): GuidedState {
  switch (action.type) {
    case "next":
      return { ...s, stage: clamp(s.stage + 1), notice: null };
    case "prev":
      return { ...s, stage: clamp(s.stage - 1), notice: null };
    case "goto":
      return { ...s, stage: clamp(action.stage), notice: null };
    case "inspect":
      return { ...s, inspectedTxnId: action.txnId };
    case "openPreview":
      if (s.stage < 5) return { ...s, notice: "Look through the history before previewing a fix." };
      if (isRecovered(s)) return { ...s, notice: "This incident is already fixed." };
      return { ...s, previewOpen: true, notice: null };
    case "closePreview":
      return { ...s, previewOpen: false };
    case "approve": {
      if (!s.previewOpen) return { ...s, notice: "Open the preview and review it before approving." };
      if (!previewRecovery(s.session, s.incidentId).canApply) {
        return { ...s, notice: "The fix did not pass its safety checks, so nothing was recorded." };
      }
      return {
        ...s,
        session: applyRecovery(s.session, s.incidentId, "You (guided demo)"),
        previewOpen: false,
        stage: 6,
        notice: null,
      };
    }
    case "reset":
      return initGuided(s.base, s.incidentId);
  }
}

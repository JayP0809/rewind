"use client";

import { useMemo, useReducer } from "react";
import { createDemoState } from "./fixtures.ts";
import { applyRecovery, previewRecovery, type RecoveryPreview } from "./engine.ts";
import type { OperationalState } from "./types.ts";

// Client-only demo session. Each browser tab gets its own copy, so one
// visitor's simulated recovery never affects another (see ARCHITECTURE.md).
const BASE = createDemoState();

interface DemoSession {
  state: OperationalState;
  previewingId: string | null;
  error: string | null;
}

type Action =
  | { type: "preview"; incidentId: string }
  | { type: "cancel" }
  | { type: "apply"; incidentId: string }
  | { type: "reset" };

function reducer(session: DemoSession, action: Action): DemoSession {
  switch (action.type) {
    case "preview":
      return { ...session, previewingId: action.incidentId, error: null };
    case "cancel":
      return { ...session, previewingId: null };
    case "apply":
      try {
        return { state: applyRecovery(session.state, action.incidentId), previewingId: null, error: null };
      } catch (e) {
        return { ...session, error: e instanceof Error ? e.message : "Recovery failed" };
      }
    case "reset":
      return { state: BASE, previewingId: null, error: null };
  }
}

export function useDemoState() {
  const [session, dispatch] = useReducer(reducer, { state: BASE, previewingId: null, error: null });
  const preview: RecoveryPreview | null = useMemo(
    () => (session.previewingId ? previewRecovery(session.state, session.previewingId) : null),
    [session.state, session.previewingId],
  );
  return {
    state: session.state,
    preview,
    error: session.error,
    isModified: session.state !== BASE,
    startPreview: (incidentId: string) => dispatch({ type: "preview", incidentId }),
    cancelPreview: () => dispatch({ type: "cancel" }),
    apply: (incidentId: string) => dispatch({ type: "apply", incidentId }),
    reset: () => dispatch({ type: "reset" }),
  };
}

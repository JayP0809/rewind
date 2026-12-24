"use client";

// Browser-local store for the integrated demo session. One instance per tab;
// survives client-side navigation (module scope) and reloads (localStorage).
// Other tabs of the same browser profile receive changes through the
// `storage` event. Nothing here is authenticated or shared with a server.

import { useMemo, useSyncExternalStore } from "react";
import { previewRecovery } from "../model/engine.ts";
import { previewFingerprint } from "../ledger/recovery.ts";
import {
  INITIAL_SESSION,
  SESSION_STORAGE_KEY,
  loadSession,
  materialize,
  sessionReducer,
  type SessionAction,
  type SessionState,
} from "./session.ts";

let current: SessionState | null = null;
const listeners = new Set<() => void>();

function read(): SessionState {
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(SESSION_STORAGE_KEY);
  } catch {
    stored = null; // storage unavailable (private mode, policy): in-memory only
  }
  const { session, discarded } = loadSession(stored);
  if (discarded) {
    try {
      window.localStorage.removeItem(SESSION_STORAGE_KEY);
    } catch {}
  }
  return session;
}

function snapshot(): SessionState {
  if (!current) current = read();
  return current;
}

function emit() {
  listeners.forEach((l) => l());
}

export function dispatchSession(action: SessionAction) {
  const prev = snapshot();
  const next = sessionReducer(prev, action);
  if (next === prev) return;
  current = next;
  if (next.data !== prev.data) {
    try {
      if (next.data.recoveries.length === 0) window.localStorage.removeItem(SESSION_STORAGE_KEY);
      else window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(next.data));
    } catch {}
  }
  emit();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key !== SESSION_STORAGE_KEY && e.key !== null) return;
    const fresh = read();
    current = { ...fresh, previewingId: null };
    emit();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** Same shape as the per-view `useDemoState`, backed by the shared session. */
export function useAppSession() {
  const s = useSyncExternalStore(subscribe, snapshot, () => INITIAL_SESSION);
  const state = materialize(s.data);
  const preview = useMemo(() => (s.previewingId ? previewRecovery(state, s.previewingId) : null), [state, s.previewingId]);
  return {
    state,
    preview,
    error: s.notice,
    isModified: s.data.recoveries.length > 0,
    recoveries: s.data.recoveries,
    startPreview: (incidentId: string) => dispatchSession({ type: "preview", incidentId }),
    cancelPreview: () => dispatchSession({ type: "cancel" }),
    // Every primary approval carries the fingerprint of the preview this render showed.
    apply: (incidentId: string) =>
      dispatchSession({ type: "approve", incidentId, expected: preview && preview.incident.id === incidentId ? previewFingerprint(state, preview) : "no-preview" }),
    /** Recovery Center: approve exactly the reviewed preview (its fingerprint). */
    approve: (incidentId: string, expected: string) => dispatchSession({ type: "approve", incidentId, expected }),
    data: s.data,
    reset: () => dispatchSession({ type: "reset" }),
    dismissNotice: () => dispatchSession({ type: "dismiss" }),
  };
}

"use client";

// Browser store for the simulation sandbox. Separate from the primary demo
// session: its own module state and its own sessionStorage key, so it lasts for
// the tab and never touches the primary session's localStorage entry.

import { useSyncExternalStore } from "react";
import { EMPTY_SANDBOX, SANDBOX_STORAGE_KEY, loadSandbox, sandboxReducer, type SandboxAction, type SandboxState } from "./sandbox.ts";

let current: SandboxState | null = null;
const listeners = new Set<() => void>();

function read(): SandboxState {
  let stored: string | null = null;
  try {
    stored = window.sessionStorage.getItem(SANDBOX_STORAGE_KEY);
  } catch {
    stored = null;
  }
  const s = loadSandbox(stored);
  if (s.notice) {
    try {
      window.sessionStorage.removeItem(SANDBOX_STORAGE_KEY);
    } catch {}
  }
  return s;
}

function snapshot(): SandboxState {
  if (!current) current = read();
  return current;
}

export function dispatchSandbox(action: SandboxAction) {
  const prev = snapshot();
  const next = sandboxReducer(prev, action);
  if (next === prev) return;
  current = next;
  if (next.data !== prev.data) {
    try {
      if (!next.data) window.sessionStorage.removeItem(SANDBOX_STORAGE_KEY);
      else window.sessionStorage.setItem(SANDBOX_STORAGE_KEY, JSON.stringify(next.data));
    } catch {}
  }
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useSandbox(): SandboxState {
  return useSyncExternalStore(subscribe, snapshot, () => EMPTY_SANDBOX);
}

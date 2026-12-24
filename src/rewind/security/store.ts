"use client";

// The demo's closed alerts, saved in this browser only. Reset demo clears them.

import { useMemo, useSyncExternalStore } from "react";
import type { ChosenResolution } from "./alerts.ts";
import { GUEST_SECURITY_KEY, GUEST_SECURITY_VERSION, parseResolutions, type Resolutions } from "./guest.ts";

const NONE: Resolutions = {};
let current: Resolutions | null = null;
const listeners = new Set<() => void>();

function read(): Resolutions {
  try {
    return parseResolutions(window.localStorage.getItem(GUEST_SECURITY_KEY));
  } catch {
    return NONE; // storage unavailable: in memory only
  }
}

function snapshot(): Resolutions {
  current ??= read();
  return current;
}

function write(next: Resolutions) {
  current = next;
  try {
    if (Object.keys(next).length === 0) window.localStorage.removeItem(GUEST_SECURITY_KEY);
    else window.localStorage.setItem(GUEST_SECURITY_KEY, JSON.stringify({ version: GUEST_SECURITY_VERSION, resolutions: next }));
  } catch {}
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key !== GUEST_SECURITY_KEY && e.key !== null) return;
    current = read();
    listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useGuestResolutions() {
  const resolutions = useSyncExternalStore(subscribe, snapshot, () => NONE);
  return useMemo(
    () => ({
      resolutions,
      isModified: Object.keys(resolutions).length > 0,
      resolve: (id: string, choice: ChosenResolution) => write({ ...snapshot(), [id]: choice }),
      reset: () => write(NONE),
    }),
    [resolutions],
  );
}

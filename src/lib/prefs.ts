"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";

export type StudyTheme = "light" | "dark";

const THEME_KEY = "rewind-study-theme";
// Session-scoped on purpose: the shortlist is a browsing aid, not stored data.
const SHORTLIST_KEY = "rewind-study-shortlist";

const listeners = new Set<() => void>();
let memoryTheme: StudyTheme | null = null;
let memoryShortlist: string | null = null;

function emit() {
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === THEME_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function readTheme(): StudyTheme {
  if (memoryTheme) return memoryTheme;
  try {
    const stored = window.localStorage.getItem(THEME_KEY);
    if (stored === "light" || stored === "dark") return stored;
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  } catch {
    return "light";
  }
}

function readShortlist(): string {
  if (memoryShortlist !== null) return memoryShortlist;
  try {
    return window.sessionStorage.getItem(SHORTLIST_KEY) ?? "";
  } catch {
    return "";
  }
}

export function useStudyTheme() {
  const theme = useSyncExternalStore(subscribe, readTheme, () => "light" as StudyTheme);
  const setTheme = useCallback((next: StudyTheme) => {
    memoryTheme = next;
    try {
      window.localStorage.setItem(THEME_KEY, next);
    } catch {
      // Storage unavailable: the in-memory value still applies for this visit.
    }
    emit();
  }, []);
  return [theme, setTheme] as const;
}

export function useShortlist() {
  const raw = useSyncExternalStore(subscribe, readShortlist, () => "");
  const ids = useMemo(() => new Set(raw ? raw.split(",") : []), [raw]);
  const toggle = useCallback((id: string) => {
    const current = new Set(readShortlist().split(",").filter(Boolean));
    if (current.has(id)) current.delete(id);
    else current.add(id);
    memoryShortlist = [...current].join(",");
    try {
      window.sessionStorage.setItem(SHORTLIST_KEY, memoryShortlist);
    } catch {
      // Storage unavailable: the in-memory value still applies for this visit.
    }
    emit();
  }, []);
  return { ids, toggle };
}

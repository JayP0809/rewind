"use client";

import { createContext, useContext } from "react";
import type { FacilityId } from "@/rewind/model/types";

export interface WorkspaceLinks {
  /** True inside the integrated app shell, which supplies brand, theme and navigation. */
  embedded: boolean;
  overview: () => string;
  /** `at` opens a read-only historical state (a boundary spec such as "after:TX-88214"). */
  world: (o?: { zone?: string; object?: string; view?: "command" | "twin"; at?: string }) => string;
  network: (facility?: FacilityId) => string;
  investigate: (o?: { incident?: string; mode?: string; txn?: string }) => string;
  guide: () => string;
  /** Transaction workspace link, or null where it does not exist (standalone views). */
  transactions: (o?: { txn?: string; q?: string; facility?: string; zone?: string; integrity?: string; type?: string; from?: string; to?: string }) => string | null;
  /** Time Machine link, or null where it does not exist (standalone views). */
  timeMachine: (o?: { at?: string; vs?: string; facility?: string; zone?: string; sku?: string; incident?: string }) => string | null;
  /** Recovery Center link, or null where it does not exist (standalone views keep their own approval). */
  recovery: (o?: { incident?: string; compensation?: string }) => string | null;
}

const qs = (o: Record<string, string | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v) p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : "";
};

export const PROTOTYPE_LINKS: WorkspaceLinks = {
  embedded: false,
  overview: () => "/views/modular-overview",
  world: (o) => (o?.view === "twin" ? "/views/digital-twin" : "/views/command-center"),
  network: () => "/views/geographic-network",
  investigate: () => "/views/adaptive-canvas",
  guide: () => "/views/guided-investigation",
  transactions: () => null,
  timeMachine: () => null,
  recovery: () => null,
};

export const APP_LINKS: WorkspaceLinks = {
  embedded: true,
  overview: () => "/app",
  world: (o) => `/app/world${qs({ view: o?.view, zone: o?.zone, object: o?.object, at: o?.at })}`,
  network: (f) => `/app/network${qs({ facility: f })}`,
  investigate: (o) => `/app/investigation${qs({ incident: o?.incident, mode: o?.mode, txn: o?.txn })}`,
  guide: () => "/app/guide",
  transactions: (o) => `/app/transactions${qs({ q: o?.q, type: o?.type, integrity: o?.integrity, facility: o?.facility, zone: o?.zone, from: o?.from, to: o?.to, txn: o?.txn })}`,
  recovery: (o) => `/app/recovery${qs({ incident: o?.incident, compensation: o?.compensation })}`,
  timeMachine: (o) => `/app/time-machine${qs({ incident: o?.incident, at: o?.at, vs: o?.vs, facility: o?.facility, zone: o?.zone, sku: o?.sku })}`,
};

export const LinksContext = createContext<WorkspaceLinks>(PROTOTYPE_LINKS);
export const useLinks = () => useContext(LinksContext);

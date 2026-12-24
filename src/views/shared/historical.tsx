"use client";

import { createContext, useContext } from "react";

/**
 * Present when a workspace is showing a reconstructed past state instead of
 * the live session. Views use it to label the state, hide recovery
 * actions and leave out people and vehicles, which the ledger does not record.
 */
export interface HistoricalView {
  /** Boundary spec, for example "after:TX-88214". */
  spec: string;
  /** Plain description of the boundary. */
  label: string;
  /** The instant the state represents. */
  at: string;
  liveHref: string;
  timeMachineHref: string | null;
}

export const HistoricalViewContext = createContext<HistoricalView | null>(null);
export const useHistoricalView = () => useContext(HistoricalViewContext);

/** Activity input for historical scenes: no ambient people or vehicles and no event replays. */
export const NO_ACTIVITY = { ambient: [], clips: [] };

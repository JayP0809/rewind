"use client";

import { createContext, useContext, useState } from "react";

/**
 * The selected operational object (zone, rack row, bay, dock, equipment or event trailer),
 * shared between the Operations World views so switching between them keeps the context.
 * Outside the app shell (standalone views) each view keeps its own selection.
 */
export interface WorldSelection {
  selected: string | null;
  setSelected: (id: string | null) => void;
}

export const WorldSelectionContext = createContext<WorldSelection | null>(null);

export function useWorldSelection(initial: string | null): readonly [string | null, (id: string | null) => void] {
  const ctx = useContext(WorldSelectionContext);
  const [local, setLocal] = useState<string | null>(initial);
  return ctx ? ([ctx.selected, ctx.setSelected] as const) : ([local, setLocal] as const);
}

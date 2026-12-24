"use client";

import { createContext, useContext } from "react";
import { useDemoState } from "@/rewind/model/useDemoState";

export type DemoSession = ReturnType<typeof useDemoState>;

/** Provided by the integrated app shell; absent on standalone views. */
export const SessionContext = createContext<DemoSession | null>(null);

/** Shared session inside /app, an independent local session elsewhere. */
export function useSession(): DemoSession {
  const local = useDemoState();
  const shared = useContext(SessionContext);
  return shared ?? local;
}

"use client";

// What the rest of the app may know about the signed-in workspace. The account control is the
// only module that talks to the identity provider; it publishes here, and the workspace pages
// read here. The guest demo never reads this, and nothing here is written to browser storage.

import { useSyncExternalStore } from "react";
import type { AccountApiError } from "@/rewind/account/api";
import type { ClientDeps } from "@/rewind/remote/client";

export interface WorkspaceConnection {
  status: "ready";
  userId: string;
  organizationId: string;
  workspaceName: string;
  role: string;
  permissions: readonly string[];
  getToken: ClientDeps["getToken"];
  /** Asks the server again who this person is and what they may do. */
  recheck: () => void;
}

export type Connection =
  | { status: "loading" }
  | { status: "signed-out"; signIn: () => void }
  | { status: "checking" }
  | { status: "problem"; error: AccountApiError; retry: () => void }
  | { status: "no-workspace"; createWorkspace: () => void; busy: boolean }
  /** An account whose access to every workspace has been taken away. */
  | { status: "no-access" }
  | WorkspaceConnection;

const LOADING: Connection = { status: "loading" };
let current: Connection = LOADING;
const listeners = new Set<() => void>();

export function publishConnection(next: Connection) {
  current = next;
  for (const listener of listeners) listener();
}

/** Re-checks the signed-in person's access, when there is one. */
export function recheckAccess() {
  if (current.status === "ready") current.recheck();
}

export function useConnection(): Connection {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => LOADING,
  );
}

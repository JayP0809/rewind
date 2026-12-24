// What the account control knows, as a small pure state machine. The signed-in person is
// identified by the identity provider's user id; every server answer carries the id it was
// requested for, and an answer for anyone else (a previous person, or after signing out) is
// discarded. That is what keeps one person's data from appearing in another's session.

import type { AccountApiError, ApiResult, Me } from "./api.ts";
import { GUEST_SCOPE, type WorkspaceScope } from "./scope.ts";

export type AccountState =
  /** Not signed in (or sign-in is not offered). The guest demo is the whole experience. */
  | { status: "guest" }
  | { status: "checking"; person: string }
  | { status: "failed"; person: string; error: AccountApiError }
  /** Signed in, with the server's answer. */
  | { status: "ready"; person: string; me: Me; selectedOrganizationId: string | null };

export type AccountAction =
  | { type: "signed-out" }
  | { type: "signed-in"; person: string }
  | { type: "loaded"; person: string; me: Me }
  | { type: "failed"; person: string; error: AccountApiError }
  | { type: "select-organization"; organizationId: string };

export const INITIAL_ACCOUNT: AccountState = { status: "guest" };

export function accountReducer(state: AccountState, action: AccountAction): AccountState {
  switch (action.type) {
    case "signed-out":
      return INITIAL_ACCOUNT;
    case "signed-in":
      // The same person signing in again (token refresh, tab focus) keeps what is known.
      if (state.status !== "guest" && state.person === action.person) return state;
      return { status: "checking", person: action.person };
    case "loaded": {
      if (state.status === "guest" || state.person !== action.person) return state; // stale answer
      const first = action.me.memberships[0]?.organizationId ?? null;
      const keep = state.status === "ready" && action.me.memberships.some((m) => m.organizationId === state.selectedOrganizationId) ? state.selectedOrganizationId : first;
      return { status: "ready", person: action.person, me: action.me, selectedOrganizationId: keep };
    }
    case "failed":
      if (state.status === "guest" || state.person !== action.person) return state; // stale answer
      return { status: "failed", person: action.person, error: action.error };
    case "select-organization":
      // Only an organization the server listed for this person can be selected.
      if (state.status !== "ready" || !state.me.memberships.some((m) => m.organizationId === action.organizationId)) return state;
      return { ...state, selectedOrganizationId: action.organizationId };
  }
}

/**
 * What a later re-check of the same person changes. A definite answer is applied (new access, or a
 * refusal, which clears what was loaded); a server that cannot be reached changes nothing, so a
 * network blip never discards a screen or an unanswered request.
 */
export function recheckAction(person: string, result: ApiResult<Me>): AccountAction | null {
  if (result.ok) return { type: "loaded", person, me: result.value };
  return result.error.kind === "rejected" || result.error.kind === "signed-out" ? { type: "failed", person, error: result.error } : null;
}

/** The data scope this state allows. Guests, people still being checked and failures only ever see the guest demo's own scope. */
export function scopeOf(state: AccountState): WorkspaceScope {
  if (state.status !== "ready" || !state.me.userId) return GUEST_SCOPE;
  return { kind: "account", userId: state.me.userId, organizationId: state.selectedOrganizationId };
}

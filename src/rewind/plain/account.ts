// Plain wording for the account control: what it says to someone who has never heard of
// tokens, roles or servers. Derived from the account state, never invented. Technical terms
// (issuer, token, membership) stay out of this file and out of the account panel altogether.

import type { AccountConfig } from "../account/config.ts";
import type { AccountState } from "../account/state.ts";

export interface AccountMessage {
  headline: string;
  detail: string;
  tone: "neutral" | "good" | "warning";
}

export const ROLE_PLAIN: Record<string, { name: string; can: string }> = {
  viewer: { name: "Viewer", can: "Can look at inventory and history, and cannot change anything." },
  operator: { name: "Operator", can: "Can record inventory movements and ask for a recovery preview." },
  recovery_approver: { name: "Recovery approver", can: "Can review and approve a correction, and read the audit trail." },
  administrator: { name: "Administrator", can: "Can do everything here, including managing who has access." },
};

export function roleName(role: string): string {
  return ROLE_PLAIN[role]?.name ?? "Member";
}

/** Shown when the provider sends someone back without signing them in. */
export const SIGN_IN_FAILED: AccountMessage = { headline: "Sign-in did not finish", detail: "Nothing was saved or changed. You can try again, or keep exploring the demo.", tone: "warning" };

export function accountMessage(state: AccountState, config: Pick<AccountConfig, "signInAvailable">): AccountMessage {
  switch (state.status) {
    case "guest":
      return config.signInAvailable
        ? { headline: "You are exploring the demo", detail: "Everything here is fictional and stays in your browser. Signing in with Google is optional. It lets you keep your own private workspace on the server.", tone: "neutral" }
        : { headline: "You are exploring the demo", detail: "Everything here is fictional and stays in your browser. Sign-in is not set up in this copy of Rewind, and the demo does not need it.", tone: "neutral" };
    case "checking":
      return { headline: "Checking your account", detail: "Contacting the Rewind server. The first request can take a couple of minutes if the server was asleep.", tone: "neutral" };
    case "failed":
      switch (state.error.kind) {
        case "unreachable":
          return { headline: "Could not reach the server", detail: "You are still signed in. Nothing was saved or changed. The fictional demo is not affected.", tone: "warning" };
        case "rejected":
          if (state.error.status === 403) {
            return { headline: "This account has no access", detail: "Nothing from a workspace is shown. Ask whoever manages Rewind if this is unexpected.", tone: "warning" };
          }
          return { headline: "The server did not accept your sign-in", detail: "Sign out and sign in again. Nothing was saved or changed.", tone: "warning" };
        case "signed-out":
          return { headline: "Your sign-in ended", detail: "Sign in again to continue. Nothing was saved or changed.", tone: "warning" };
        default:
          return { headline: "The server had a problem", detail: "Nothing was changed. Try again in a moment. The fictional demo is not affected.", tone: "warning" };
      }
    case "ready":
      return state.me.accountExists
        ? { headline: "Signed in", detail: "Your workspace has its own pages, kept separate from the fictional demo.", tone: "good" }
        : { headline: "Signed in, no workspace yet", detail: "Create your private workspace to continue. It starts empty and only you can see it.", tone: "neutral" };
  }
}

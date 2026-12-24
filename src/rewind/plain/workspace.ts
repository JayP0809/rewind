// Plain wording for the signed-in workspace: what went wrong with a request, what the server
// decided about an incident, and what the activity log says happened.

import type { ApiFailure } from "../remote/client.ts";

export interface FailureMessage {
  headline: string;
  detail: string;
  /** Whether offering "Try again" makes sense. */
  retry: boolean;
}

const BY_CODE: Record<string, [string, string, boolean?]> = {
  ACCESS_DENIED: ["You do not have access to this", "Your role in this workspace does not allow it. Nothing was changed."],
  NOT_FOUND: ["That was not found", "It is not in this workspace. It may have been typed differently."],
  VERSION_CONFLICT: ["The stock changed while you were working", "Nothing was recorded. Check the new figure, then send it again if it is still right.", true],
  STALE_PREVIEW: ["The preview is out of date", "Something changed after you reviewed it. Nothing was changed. Make a new preview and review it.", true],
  ALREADY_RECOVERED: ["This has already been fixed", "Nothing more was added. Reload to see the correction that was made."],
  IDEMPOTENCY_CONFLICT: ["That request was already used for something else", "Nothing was changed. Start again."],
  EVIDENCE_NOT_ACKNOWLEDGED: ["Please confirm that no shelf count exists", "Nothing was changed. Tick the box to say you understand, then approve."],
  RECOVERY_NOT_ELIGIBLE: ["This cannot be fixed here", "Nothing was changed. The safety checks show why."],
  INVALID_PREVIEW: ["That preview cannot be used", "Nothing was changed. Make a new preview.", true],
  WORKSPACE_FULL: ["Your workspace is full", "No new entry can be recorded, and nothing was changed. Mistakes can still be fixed."],
  WORKSPACE_NOT_EMPTY: ["Your workspace already has records", "Starter data can only be added to an empty workspace. Nothing was changed."],
  STARTER_CAPACITY_REACHED: ["Starter data is not available right now", "This copy of Rewind has reached its limit for new starter workspaces. Nothing was changed."],
  PRECONDITION_FAILED: ["The records do not allow this", "Nothing was changed. The stock would become negative, or its starting amount is unknown."],
  UNSUPPORTED: ["That is not supported", "Nothing was changed."],
  VALIDATION_FAILED: ["Some values are not valid", "Nothing was changed. Check what you entered."],
  INVALID_REQUEST: ["Some values are not valid", "Nothing was changed. Check what you entered."],
  MALFORMED_REQUEST: ["The server could not read the request", "Nothing was changed."],
  INVALID_BOUNDARY: ["That point in history does not exist", "Choose another time or transaction."],
  REQUEST_TOO_LARGE: ["That is too much to send at once", "Nothing was changed."],
  TEMPORARILY_UNAVAILABLE: ["The server is busy", "Nothing was changed. Try again in a moment.", true],
};

/**
 * What to tell a person about a failed request. `write` is true when the request would have
 * changed something: then an unanswered request is reported as unknown, never as not done.
 */
export function failureMessage(error: ApiFailure, write = false): FailureMessage {
  switch (error.kind) {
    case "signed-out":
      return { headline: "Your sign-in ended", detail: "Sign in again to continue. Nothing was changed by this request.", retry: false };
    case "unreachable":
    case "aborted":
      return write
        ? { headline: "We do not know whether that was saved", detail: "The server did not answer in time. Send the same request again: it will not be applied twice.", retry: true }
        : { headline: "Could not reach the server", detail: "It may be offline or waking up. Your workspace is unchanged. Try again in a moment.", retry: true };
    case "invalid-response":
      return write
        ? { headline: "We do not know whether that was saved", detail: "The server's answer could not be read. Send the same request again: it will not be applied twice.", retry: true }
        : { headline: "The server's answer could not be read", detail: "Nothing is shown rather than showing something that might be wrong.", retry: true };
    case "refused": {
      if (error.status === 401) return { headline: "The server did not accept your sign-in", detail: "Sign out and sign in again. Nothing was changed.", retry: false };
      if (error.code === "RATE_LIMITED") {
        const wait = error.retryAfterSeconds ? `Wait ${error.retryAfterSeconds} seconds, then try again.` : "Wait a minute, then try again.";
        return { headline: "Too many requests", detail: `${wait} Nothing was changed.`, retry: true };
      }
      const known = BY_CODE[error.code];
      if (known) return { headline: known[0], detail: known[1], retry: known[2] ?? false };
      if (error.status >= 500) {
        return write
          ? { headline: "The server had a problem", detail: "We do not know whether that was saved. Send the same request again: it will not be applied twice.", retry: true }
          : { headline: "The server had a problem", detail: "Nothing was changed. Try again in a moment.", retry: true };
      }
      return { headline: "The server refused the request", detail: "Nothing was changed.", retry: false };
    }
  }
}

export const CHECK_PLAIN: Record<string, string> = {
  SAME_POSITION: "Both entries are about the same product in the same area",
  DUPLICATE_SHAPE: "Both entries have the same kind, document and amount",
  DETECTOR_CONFIRMS: "The duplicate check finds the same pair on its own",
  OPENING_KNOWN: "The starting amount is known",
  NOT_COMPENSATED: "The repeated entry has not been corrected already",
  COMPENSATION_ID_AVAILABLE: "The corrective entry can be given its own number",
  RESULT_NOT_NEGATIVE: "Stock would not drop below zero",
  PHYSICAL_EVIDENCE: "A shelf count of this product agrees",
  exactlyOneCompensation: "Exactly one corrective entry was added",
  quantityNegatesFlagged: "It cancels the repeated amount exactly",
  historyPreserved: "Earlier entries are all still there, unchanged",
  recordedStatesPreserved: "What was recorded at earlier times reads the same as before",
  projectionMatchesReplay: "The current figure matches the history added up again",
  observationsPreserved: "Shelf counts were not changed",
  recordReferencesCompensation: "The saved approval points to that corrective entry",
  auditRecorded: "The approval is in the activity log",
};

export const checkLabel = (code: string) => CHECK_PLAIN[code] ?? code;

export const ELIGIBILITY_PLAIN: Record<string, { label: string; tone: "eligible" | "applied" | "review" | "blocked" }> = {
  ELIGIBLE: { label: "Can be fixed", tone: "eligible" },
  ALREADY_RECOVERED: { label: "Already fixed", tone: "applied" },
  NEEDS_REVIEW: { label: "Needs a person to review", tone: "review" },
  NOT_ELIGIBLE: { label: "Cannot be fixed here", tone: "blocked" },
  RECORDS_MISSING: { label: "Records missing", tone: "blocked" },
};

const ACTION_PLAIN: Record<string, string> = {
  // What was done (activity log).
  "inventory.fact_recorded": "Recorded an entry reported by a source system",
  "inventory.movement_executed": "Recorded a stock movement",
  "recovery.approved": "Approved a fix",
  "recovery.compensation_created": "Added a corrective entry",
  "workspace.starter_dataset_loaded": "Added the fictional starter data",
  // What was attempted (refused attempts).
  "inventory.execute_movement": "Record a stock movement",
  "inventory.record_fact": "Record a reported entry",
  "recovery.approve": "Approve a fix",
  "workspace.load_starter_dataset": "Add the fictional starter data",
};

/** A readable form of an action name. Unknown names are shown with their punctuation removed. */
export const actionLabel = (action: string) => ACTION_PLAIN[action] ?? action.replace(/[._]+/g, " ");

export const reasonLabel = (reason: string) => BY_CODE[reason]?.[0] ?? reason.toLowerCase().replace(/_/g, " ");

// The detection rules the server applies (backend `monitoring/Rule.java`), stated once more for the
// browser: the wording explains each rule with its own numbers, and the fictional examples must meet
// them. `security.test.ts` fails if the two ever differ.

export type Severity = "high" | "medium" | "low";

export interface Rule {
  severity: Severity;
  /** How many records it takes. */
  threshold: number;
  /** The time they must fall within, or null for a rule about a single record. */
  windowMinutes: number | null;
}

export const RULES = {
  DUPLICATE_ENTRY: { severity: "high", threshold: 2, windowMinutes: null },
  LARGE_ADJUSTMENT: { severity: "medium", threshold: 1, windowMinutes: null },
  REPEATED_WRITE_DOWNS: { severity: "medium", threshold: 4, windowMinutes: 24 * 60 },
  OUTSIDER_ATTEMPTS: { severity: "high", threshold: 3, windowMinutes: 15 },
  FORMER_MEMBER_ATTEMPTS: { severity: "medium", threshold: 10, windowMinutes: 15 },
  PERMISSION_ATTEMPTS: { severity: "medium", threshold: 5, windowMinutes: 15 },
  REQUEST_FLOOD: { severity: "low", threshold: 20, windowMinutes: 15 },
  CONFLICTING_CHANGES: { severity: "medium", threshold: 5, windowMinutes: 10 },
  REUSED_REQUEST_KEY: { severity: "medium", threshold: 2, windowMinutes: 60 },
  ADMIN_ACCESS_GRANTED: { severity: "medium", threshold: 1, windowMinutes: null },
  UNSUPPORTED_CORRECTION: { severity: "low", threshold: 1, windowMinutes: null },
  SELF_APPROVED_CORRECTION: { severity: "medium", threshold: 1, windowMinutes: null },
  SIGN_IN_FAILURES: { severity: "medium", threshold: 20, windowMinutes: 15 },
  SIGNING_KEYS_DOWN: { severity: "high", threshold: 1, windowMinutes: 15 },
} as const satisfies Record<string, Rule>;

export type RuleId = keyof typeof RULES;

export const LARGE_UNITS = 100;
export const LARGE_SHARE_UNITS = 20;
export const LARGE_SHARE_PERCENT = 25;
export const URGENT_SHARE_PERCENT = 50;

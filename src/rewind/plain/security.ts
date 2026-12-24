// Plain wording for security alerts (everyday language). Every sentence comes
// from the alert's own evidence and its rule's numbers: what happened, why it matters and what to
// do. It states what the records show and never guesses at a cause or an intention.

import type { Resolution, SecurityAlert } from "../security/alerts.ts";
import { RULES, LARGE_SHARE_PERCENT, LARGE_SHARE_UNITS, LARGE_UNITS, type RuleId, type Severity } from "../security/rules.ts";

export const SEVERITY_LABEL: Record<Severity, string> = { high: "Urgent", medium: "Check soon", low: "Worth knowing" };

export const RESOLUTION_LABEL: Record<Resolution, string> = {
  expected: "This was expected",
  handled: "Dealt with",
  false_alarm: "False alarm",
  corrected: "Corrected in the records",
};

/** How names are looked up: the demo and the server each know their own. */
export interface Names {
  product: (sku: string) => string;
  place: (facility: string, zone: string) => string;
  /** "You", "A member of this workspace" or a demo name. */
  person: (userId: string | null) => string;
}

export interface Described {
  title: string;
  what: string;
  why: string;
  todo: string;
  /** How the rule decided to report it. */
  rule: string;
}

const PERMISSION_WORDS: Record<string, string> = {
  INVENTORY_VIEW: "see stock",
  INVENTORY_OPERATE: "record stock changes",
  RECOVERY_PREVIEW: "preview a correction",
  RECOVERY_APPROVE: "approve a correction",
  AUDIT_VIEW: "read the activity and security records",
  WORKSPACE_SETUP: "set up the workspace",
  SECURITY_MANAGE: "close security alerts",
};

const ROLE_WORDS: Record<string, string> = { administrator: "administrator", recovery_approver: "correction approver" };

const text = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const number = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const units = (n: number) => `${n.toLocaleString("en-US")} unit${Math.abs(n) === 1 ? "" : "s"}`;
const signed = (n: number) => (n > 0 ? `+${units(n)}` : units(n));

function within(minutes: number | null): string {
  if (minutes === null) return "";
  if (minutes >= 24 * 60) return ` within ${minutes / 60} hours`;
  if (minutes === 60) return " within an hour";
  return ` within ${minutes} minutes`;
}

function repeated(rule: RuleId, subject: string, deed: string): string {
  return `Reported when ${subject} ${deed} ${RULES[rule].threshold} times${within(RULES[rule].windowMinutes)}.`;
}

export function describe(alert: SecurityAlert, names: Names): Described {
  const e = alert.evidence;
  const times = `${alert.occurrences} times`;
  const who = names.person(text(e.userId));
  const account = text(e.accountRef);
  const sku = text(e.sku);
  const product = sku ? names.product(sku) : "A product";
  const facility = text(e.facility);
  const zone = text(e.zone);
  const place = facility && zone ? ` at ${names.place(facility, zone)}` : "";
  const quantity = number(e.quantity);
  const incident = text(e.incidentRef);

  switch (alert.rule as RuleId) {
    case "DUPLICATE_ENTRY": {
      const apart = number(e.secondsApart);
      return {
        title: "The same stock change was entered twice",
        what: `${product}${place}: ${quantity === null ? "one change" : `a change of ${signed(quantity)}`} was recorded twice${apart === null ? "" : `, ${apart} seconds apart`}.`,
        why: quantity !== null && quantity > 0 ? "The records may show more stock than is really there." : "The records may show less stock than is really there.",
        todo: incident ? "Open the fix, compare it with the shelf, and approve the correction." : "Compare the two entries with the paperwork.",
        rule: "Reported when two entries share the same paperwork, product, place and amount within 5 minutes.",
      };
    }
    case "LARGE_ADJUSTMENT": {
      const before = number(e.stockBefore);
      return {
        title: "A large stock correction",
        what: `${product}${place}: stock was corrected by ${quantity === null ? "a large amount" : signed(quantity)}${before === null ? "" : ` when ${units(before)} were recorded`}.`,
        why: "A mistake in a correction this size changes the stock figure a lot.",
        todo: "Check the entry against the shelf or the paperwork.",
        rule: `Reported for a correction of ${LARGE_UNITS} units or more, or of at least ${LARGE_SHARE_UNITS} units that is ${LARGE_SHARE_PERCENT}% of the recorded stock.`,
      };
    }
    case "REPEATED_WRITE_DOWNS": {
      const total = number(e.totalUnits);
      return {
        title: "Stock was removed again and again",
        what: `${text(e.reportedActor) ?? "One source"} removed stock ${times}${total === null ? "" : `, ${units(Math.abs(total))} in total`}.`,
        why: "Each removal may be right. Together they are worth a second look.",
        todo: "Check these entries against their paperwork.",
        rule: repeated("REPEATED_WRITE_DOWNS", "one source", "removes stock"),
      };
    }
    case "OUTSIDER_ATTEMPTS":
      return {
        title: "Someone outside this workspace tried to get in",
        what: `An account that is not a member was refused ${times}.`,
        why: "Nothing was shown to it and nothing was changed.",
        todo: "If you know who this is, add them properly. If not, watch for it happening again.",
        rule: repeated("OUTSIDER_ATTEMPTS", "an account that is not a member", "is refused"),
      };
    case "FORMER_MEMBER_ATTEMPTS":
      return {
        title: "An account with access switched off kept trying",
        what: `It was refused ${times}.`,
        why: "Nothing was shown and nothing was changed.",
        todo: "Ask the person to close Rewind on their devices, and check that the access was meant to end.",
        rule: repeated("FORMER_MEMBER_ATTEMPTS", "an account without access", "is refused"),
      };
    case "PERMISSION_ATTEMPTS": {
      const tried = list(e.permissions).map((p) => PERMISSION_WORDS[p] ?? p.toLowerCase());
      return {
        title: "A member tried things their role does not allow",
        what: `${who} was refused ${times}${tried.length ? ` when trying to ${tried.join(" and ")}` : ""}.`,
        why: "Nothing was changed. The role may be wrong for the job, or the attempts may be unwanted.",
        todo: "Ask what they were trying to do.",
        rule: repeated("PERMISSION_ATTEMPTS", "one member", "is refused for their role"),
      };
    }
    case "REQUEST_FLOOD":
      return {
        title: "Unusually many requests from one account",
        what: `${account ? `Account ${account}` : "One account"} was slowed down ${times}.`,
        why: "The extra requests were refused.",
        todo: "If it is an automated tool of yours, make it send less often.",
        rule: repeated("REQUEST_FLOOD", "one account", "is slowed down"),
      };
    case "CONFLICTING_CHANGES":
      return {
        title: "Many changes collided",
        what: `${who} sent ${alert.occurrences} changes that no longer matched the current records.`,
        why: "Nothing was overwritten. Each one was refused.",
        todo: "Check whether two people or screens are working on the same stock.",
        rule: repeated("CONFLICTING_CHANGES", "one person", "sends an out-of-date change"),
      };
    case "REUSED_REQUEST_KEY":
      return {
        title: "One request number was reused for different changes",
        what: `${who} did this ${times}.`,
        why: "Nothing was applied twice. The later, different change was refused.",
        todo: "If a connected tool sends these changes, ask whoever runs it to check it.",
        rule: repeated("REUSED_REQUEST_KEY", "one person", "reuses a request number"),
      };
    case "ADMIN_ACCESS_GRANTED": {
      const role = ROLE_WORDS[text(e.role) ?? ""] ?? "a powerful";
      return {
        title: "Someone was given more control",
        what: `${who} now has the ${role} role.`,
        why: role === "administrator" ? "An administrator can change the workspace and close security alerts." : "An approver can change stock records by approving corrections.",
        todo: "Confirm that this was intended.",
        rule: "Reported whenever someone becomes an administrator or a correction approver.",
      };
    }
    case "UNSUPPORTED_CORRECTION":
      return {
        title: "A correction was approved without a shelf count",
        what: `${incident ?? "A correction"} was approved when no count of the shelf had been recorded.`,
        why: "The correction rests on the records alone.",
        todo: "Count the shelf to confirm the figure.",
        rule: "Reported for every correction approved without a shelf count.",
      };
    case "SELF_APPROVED_CORRECTION":
      return {
        title: "A person approved a fix to their own entry",
        what: `${who} recorded the entry and also approved its correction${incident ? ` (${incident})` : ""}.`,
        why: "Normally a second person checks a correction.",
        todo: "Ask someone else to look at it.",
        rule: "Reported when the approver recorded the corrected entry and another member could have approved it.",
      };
    default:
      return {
        title: "Something needs a look",
        what: "A security rule reported this. The evidence below shows what it saw.",
        why: "This version of the app has no description for this rule.",
        todo: "Review the evidence.",
        rule: `Rule ${alert.rule}.`,
      };
  }
}

/** The recorded facts, labelled. Shown only on request. */
export function evidenceRows(alert: SecurityAlert, names: Names): [string, string][] {
  const e = alert.evidence;
  const rows: [string, string][] = [];
  const add = (label: string, value: string | null) => {
    if (value) rows.push([label, value]);
  };
  const sku = text(e.sku);
  const facility = text(e.facility);
  const zone = text(e.zone);
  const quantity = number(e.quantity);
  const before = number(e.stockBefore);
  add("Product", sku ? `${names.product(sku)} (${sku})` : null);
  add("Place", facility && zone ? names.place(facility, zone) : null);
  add("Amount", quantity === null ? null : signed(quantity));
  add("Recorded stock before", before === null ? null : units(before));
  add("Entries", list(e.transactions).join(", ") || null);
  add("Paperwork", text(e.documentRef));
  add("Reported by", text(e.reportedActor));
  add("Problem report", text(e.incidentRef));
  add("Records", list(e.records).join(", ") || null);
  add("Account reference", text(e.accountRef));
  add("Member", text(e.userId) ? names.person(text(e.userId)) : null);
  add("Tried to", list(e.permissions).map((p) => PERMISSION_WORDS[p] ?? p.toLowerCase()).join(", ") || null);
  return rows;
}

/** When each thing happened and how many at once, for the small timeline. */
export function moments(alert: SecurityAlert): { at: string; count: number }[] {
  const raw = alert.evidence.moments;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((m: unknown) => {
    if (typeof m !== "object" || m === null) return [];
    const { at, count } = m as Record<string, unknown>;
    return typeof at === "string" && typeof count === "number" && count > 0 ? [{ at, count }] : [];
  });
}

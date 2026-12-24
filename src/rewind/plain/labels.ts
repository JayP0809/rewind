// Plain-language layer (everyday language by default).
// Display labels and short explanations only. Internal identifiers (zone ids
// and codes, SKU ids, transaction types, URL parameters, contracts) never
// change; this module maps them to wording a first-time visitor understands.
// Nothing here calculates a business value.

import { products } from "../model/fixtures.ts";
import type { OperationalState, Zone } from "../model/types.ts";

/* ---------------------------------------------------------------- areas */

/** Everyday names for the six areas of a facility, keyed by the unchanged zone code. */
const AREA_NAME: Record<string, string> = {
  RCV: "Receiving docks",
  "STO-A": "Storage Area A",
  "STO-B": "Storage Area B",
  PCK: "Picking area",
  PAK: "Packing benches",
  DSP: "Dispatch docks",
};

/** What each area is for, in one phrase. */
const AREA_PURPOSE: Record<string, string> = {
  RCV: "where deliveries arrive",
  "STO-A": "shelving for stock held in bulk",
  "STO-B": "shelving for stock held in bulk",
  PCK: "where workers pick items for orders",
  PAK: "where orders are packed",
  DSP: "where packed orders leave",
};

const PRODUCT_NAME = new Map(products.map((p) => [p.sku, p.name]));

/** Plain wording for the name of the check that found an incident ("Duplicate posting check" becomes "duplicate transaction check"). */
export function plainDetector(name: string): string {
  return name.toLowerCase().replace("posting", "transaction");
}

/** Plain wording for an incident title ("... posted twice" becomes "... recorded twice"). The stored title is unchanged. */
export function plainIncidentTitle(title: string): string {
  // Reference codes (ADJ-8821, PO-4410) are dropped from headlines; details and records still show them.
  return title.replace(/\bposted twice\b/g, "recorded twice").replace(/\s+[A-Z]{2,4}-\d+\b/g, "");
}

/** Everyday product name for a product id (SKU). Unknown ids pass through unchanged. */
export function productNameOf(sku: string): string {
  return PRODUCT_NAME.get(sku) ?? sku;
}

/** Everyday name for a zone code ("STO-B" becomes "Storage Area B"). Unknown codes pass through. */
export function areaName(code: string): string {
  return AREA_NAME[code] ?? code;
}

export function areaPurpose(code: string): string | undefined {
  return AREA_PURPOSE[code];
}

export function zoneArea(zone: Pick<Zone, "code">): string {
  return areaName(zone.code);
}

/** Everyday area name for a zone id, falling back to the id. */
export function areaNameById(state: Pick<OperationalState, "zones">, zoneId: string): string {
  const z = state.zones.find((x) => x.id === zoneId);
  return z ? areaName(z.code) : zoneId;
}

/** Label with the technical code kept in view: "Storage Area B (STO-B)". For technical details. */
export function areaWithCode(zone: Pick<Zone, "code">): string {
  const n = areaName(zone.code);
  return n === zone.code ? n : `${n} (${zone.code})`;
}

/* ---------------------------------------------------------------- terms */

export interface Term {
  /** Everyday wording shown by default. */
  label: string;
  /** The technical name, kept for technical details and search. */
  technical: string;
  /** One or two plain sentences. */
  plain: string;
}

/** Glossary of the product's vocabulary. Wording shown by default is `label`; `technical` stays available. */
export const TERMS = {
  ledger: {
    label: "Transaction history",
    technical: "Ledger",
    plain: "The permanent record of every stock change. Entries are added, never edited or deleted.",
  },
  posting: {
    label: "Transaction",
    technical: "Posting",
    plain: "One recorded change to stock, such as a delivery received, an item sold or a count adjusted.",
  },
  sku: {
    label: "Product ID",
    technical: "SKU",
    plain: "The code that identifies one product (a stock keeping unit).",
  },
  compensation: {
    label: "Corrective transaction",
    technical: "Compensating transaction",
    plain: "A new entry that cancels out a mistaken one. The mistaken entry stays in the history so nothing is hidden.",
  },
  observation: {
    label: "Physical inventory count",
    technical: "Physical observation",
    plain: "What people actually counted on the shelf. Rewind keeps it apart from the transaction history so the two can be compared.",
  },
  eligibility: {
    label: "Whether the issue can be safely fixed",
    technical: "Recovery eligibility",
    plain: "Rewind only offers a fix when every safety check passes and the evidence agrees.",
  },
  fingerprint: {
    label: "Review code",
    technical: "Preview fingerprint",
    plain: "A short code that ties your approval to the exact preview you reviewed. If anything changes, the code changes and the approval is refused.",
  },
  reconciled: {
    label: "Matches the physical count",
    technical: "Reconciled",
    plain: "The records and the latest physical count give the same number.",
  },
  duplicate: {
    label: "Entry recorded twice",
    technical: "Duplicate posting",
    plain: "The same real-world event was recorded two times, so stock is counted twice.",
  },
  zone: {
    label: "Area",
    technical: "Zone",
    plain: "A section of a facility, such as Receiving docks or Storage Area B.",
  },
  incident: {
    label: "Incident",
    technical: "Incident",
    plain: "A detected problem in the records, such as an entry recorded twice.",
  },
  appendOnly: {
    label: "Nothing is edited or deleted",
    technical: "Append-only",
    plain: "A fix only adds a new entry. The original records stay exactly as they were.",
  },
  provenance: {
    label: "Where this record came from",
    technical: "Provenance",
    plain: "Which document and which person or system created the record, and whether it was generated for the demo.",
  },
  cycleCount: {
    label: "Physical count",
    technical: "Cycle count",
    plain: "Staff count the stock in one area and compare it with the records.",
  },
} as const satisfies Record<string, Term>;

export type TermKey = keyof typeof TERMS;

/* ---------------------------------------------------------------- transactions */

/** Everyday names for transaction types. Type ids are unchanged. */
export const TRANSACTION_TYPE_LABEL: Record<string, string> = {
  receipt: "Delivery received",
  sale: "Sale",
  adjustment: "Stock adjustment",
  transfer_out: "Sent to another facility",
  transfer_in: "Received from another facility",
  compensation: "Corrective transaction",
};

export function transactionTypeLabel(type: string): string {
  return TRANSACTION_TYPE_LABEL[type] ?? type.replace(/_/g, " ");
}

/* ---------------------------------------------------------------- workspaces */

export interface WorkspacePurpose {
  /** Name shown in navigation and headings. */
  name: string;
  /** One sentence. */
  purpose: string;
  /** The obvious first move for a first-time visitor. */
  start: string;
}

/** One sentence per workspace, shown at the top of each one and in navigation tooltips. */
export const WORKSPACE_PURPOSE = {
  overview: { name: "Overview", purpose: "Identify problems across your operations.", start: "Open the incident below to see what went wrong, or start the Quick tour." },
  world: { name: "Operations World", purpose: "Explore your warehouse and locate affected inventory.", start: "Click the orange Storage Area B, or the incident label, to see where the problem is." },
  transactions: { name: "Transactions", purpose: "See what has happened across your operations.", start: "Select the transaction marked as recorded twice to see its before and after." },
  timeMachine: { name: "Time Machine", purpose: "Explore what your inventory looked like in the past.", start: "Open the incident to compare stock before and after it happened." },
  investigation: { name: "Investigation", purpose: "Understand what went wrong and why.", start: "Read the story, then choose Preview the fix." },
  recovery: { name: "Recovery Center", purpose: "Review and safely correct operational mistakes.", start: "Select the open incident and review the plan." },
  simulation: { name: "Simulation Lab", purpose: "Experiment with operational failures and see how they can be handled.", start: "Choose a scenario, then take its first step." },
  network: { name: "Network", purpose: "Understand how your facilities are connected.", start: "Select a facility on the map to see its activity." },
  guide: { name: "Guided walk", purpose: "Follow one delivery through the warehouse in 3D.", start: "Follow the steps from the top." },
  security: { name: "Security", purpose: "See anything unusual and what to do about it.", start: "Open the first alert to see what happened." },
} as const satisfies Record<string, WorkspacePurpose>;

export type WorkspaceKey = keyof typeof WORKSPACE_PURPOSE;

/* ---------------------------------------------------------------- recovery checks */

/** Plain wording for the recovery engine's safety checks. The engine's own labels are unchanged. */
const CHECK_LABEL: Record<string, string> = {
  "Duplicate matches the original document, SKU, quantity and location": "The second entry matches the first: same document, product, quantity and place",
  "The duplicate check independently pairs these two postings": "The automatic duplicate check also pairs these two entries",
  "The incident record names the flagged posting's SKU, zone and facility": "The incident record names the same product, area and facility",
  "Not already compensated": "Not already corrected",
  "Compensation id is not already in the ledger": "The corrective transaction's ID is not already in use",
  "An opening balance is recorded for the SKU in this zone": "A starting quantity (opening balance) is recorded for this product in this area",
  "Resulting stock is not negative": "The fixed stock level would not be negative",
};

export function plainCheck(label: string): string {
  return CHECK_LABEL[label] ?? label;
}

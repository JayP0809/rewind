// Rules the screens apply before asking the server. The server checks everything again; these
// only keep a person from sending something that cannot succeed.

import type { MovementBody } from "./client.ts";
import type { Preview, Stock } from "./schemas.ts";

/** The server's rule for entry numbers and document references: letters and numbers joined by single hyphens. */
export const ID_PATTERN = /^(?=.{1,64}$)[A-Za-z0-9]+(-[A-Za-z0-9]+)*$/;

export type MovementKind = "receipt" | "sale" | "adjust-up" | "adjust-down";

export const MOVEMENT_KINDS: Record<MovementKind, { label: string; type: MovementBody["type"]; sign: 1 | -1 }> = {
  receipt: { label: "Delivery received", type: "receipt", sign: 1 },
  sale: { label: "Sold or shipped out", type: "sale", sign: -1 },
  "adjust-up": { label: "Correction: add stock", type: "adjustment", sign: 1 },
  "adjust-down": { label: "Correction: remove stock", type: "adjustment", sign: -1 },
};

export interface MovementDraft {
  kind: MovementKind;
  units: string;
  documentRef: string;
}

export type MovementCheck = { ok: true; quantity: number; after: number; documentRef: string } | { ok: false; problem: string };

export function checkMovement(draft: MovementDraft, position: Pick<Stock, "quantity"> | null): MovementCheck {
  if (!position) return { ok: false, problem: "Choose a product and an area." };
  if (position.quantity === null) return { ok: false, problem: "The stock here is unknown, so a movement cannot be recorded against it." };
  if (!/^\d{1,7}$/.test(draft.units.trim())) return { ok: false, problem: "Enter a whole number of units." };
  const units = Number(draft.units.trim());
  if (units < 1 || units > 1_000_000) return { ok: false, problem: "Enter between 1 and 1,000,000 units." };
  const documentRef = draft.documentRef.trim();
  if (!ID_PATTERN.test(documentRef)) return { ok: false, problem: "Enter a document reference using letters, numbers and hyphens, such as PO-5012." };
  const quantity = units * MOVEMENT_KINDS[draft.kind].sign;
  const after = position.quantity + quantity;
  if (after < 0) return { ok: false, problem: "That would take more than is recorded there." };
  return { ok: true, quantity, after, documentRef };
}

export type Approvable =
  | { ok: true; needsAcknowledgement: boolean }
  | { ok: false; why: "not-approvable" | "expired" };

/** Whether the reviewed preview can still be sent for approval. */
export function canApprove(preview: Preview, now: number): Approvable {
  if (preview.assessment.eligibility !== "ELIGIBLE" || !preview.previewId || !preview.planDigest || !preview.expiresAt) {
    return { ok: false, why: "not-approvable" };
  }
  if (Date.parse(preview.expiresAt) <= now) return { ok: false, why: "expired" };
  return { ok: true, needsAcknowledgement: preview.assessment.evidence?.state === "MISSING" };
}

export const PERMISSION = {
  view: "inventory_view",
  operate: "inventory_operate",
  preview: "recovery_preview",
  approve: "recovery_approve",
  audit: "audit_view",
  setup: "workspace_setup",
  manageSecurity: "security_manage",
} as const;

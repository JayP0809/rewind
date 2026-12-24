// The shapes of the Rewind server's answers, checked on arrival. Objects are strict: a missing,
// mistyped or unexpected field makes the whole answer invalid, so nothing is partially trusted.

import { z } from "zod";

// The content security policy forbids eval, which Zod would otherwise try for speed.
z.config({ jitless: true });

const time = z.iso.datetime({ offset: true });
const uuid = z.uuid();
const whole = z.number().int();
const count = whole.nonnegative();

export const pageOf = <T extends z.ZodType>(item: T) =>
  z.strictObject({ items: z.array(item), page: count, size: count, totalItems: count, totalPages: count });

export const apiErrorSchema = z.strictObject({
  status: whole,
  code: z.string(),
  message: z.string(),
  path: z.string(),
  timestamp: time,
  fieldErrors: z.array(z.strictObject({ field: z.string(), message: z.string() })),
  details: z.record(z.string(), z.unknown()),
});

export const zoneSchema = z.strictObject({ code: z.string(), name: z.string(), kind: z.string(), holdsStock: z.boolean() });
export const facilitySchema = z.strictObject({ code: z.string(), name: z.string(), countryCode: z.string(), zones: z.array(zoneSchema) });
export const productSchema = z.strictObject({ sku: z.string(), name: z.string(), unitCost: z.number() });

/** `quantity` and `openingQuantity` are null when unknown. Unknown is never zero. */
export const stockSchema = z.strictObject({
  facility: z.string(),
  zone: z.string(),
  sku: z.string(),
  productName: z.string(),
  openingQuantity: whole.nullable(),
  netChange: whole,
  quantity: whole.nullable(),
  version: count,
  eventCount: count,
});

export const TRANSACTION_TYPES = ["opening_balance", "receipt", "sale", "adjustment", "transfer_out", "transfer_in", "compensation"] as const;

export const transactionSchema = z.strictObject({
  transactionId: z.string(),
  sequence: count,
  type: z.enum(TRANSACTION_TYPES),
  facility: z.string(),
  zone: z.string(),
  sku: z.string(),
  quantity: whole,
  documentRef: z.string().nullable(),
  occurredAt: time,
  recordedAt: time,
  reportedActor: z.string().nullable(),
  counterparty: z.string().nullable(),
  compensates: z.string().nullable(),
});

export const transactionPageSchema = pageOf(transactionSchema).extend({ throughSequence: count });
export const transactionDetailSchema = z.strictObject({
  transaction: transactionSchema,
  balanceBefore: whole.nullable(),
  balanceAfter: whole.nullable(),
});

export const historyLineSchema = z.strictObject({
  facility: z.string(),
  zone: z.string(),
  sku: z.string(),
  openingQuantity: whole.nullable(),
  netChange: whole,
  quantity: whole.nullable(),
  version: count,
});
export const historySchema = z.strictObject({
  sequence: count.nullable(),
  currentSequence: count,
  total: whole.nullable(),
  unknownPositions: count,
  fullReplay: z.boolean(),
  eventsReplayed: count,
  positions: pageOf(historyLineSchema),
});
export const retrospectiveSchema = z.strictObject({
  sequence: count,
  recorded: whole.nullable(),
  corrected: whole.nullable(),
  laterCompensations: z.array(z.string()),
});

export const physicalCountSchema = z.strictObject({
  countRef: z.string(),
  facility: z.string(),
  zone: z.string(),
  sku: z.string().nullable(),
  scope: z.enum(["zone", "position"]),
  countedQuantity: count,
  observedAt: time,
  recordedAt: time,
  source: z.string(),
});

const positionSchema = z.strictObject({ facility: z.string(), zone: z.string(), sku: z.string() });

export const incidentSchema = z.strictObject({
  incidentRef: z.string(),
  kind: z.string(),
  title: z.string(),
  position: positionSchema,
  originalTransactionId: z.string(),
  flaggedTransactionId: z.string(),
  detectedAt: time,
  detectedBy: z.string(),
  recordedAt: time,
  evidenceCountRefs: z.array(z.string()),
  status: z.enum(["OPEN", "COMPENSATED"]),
  compensatedBy: z.string().nullable(),
});

export const duplicateSchema = z.strictObject({
  originalTransactionId: z.string(),
  duplicateTransactionId: z.string(),
  facility: z.string(),
  zone: z.string(),
  sku: z.string(),
  corrected: z.boolean(),
});

export const ELIGIBILITY = ["ELIGIBLE", "NEEDS_REVIEW", "NOT_ELIGIBLE", "RECORDS_MISSING", "ALREADY_RECOVERED"] as const;

export const checkSchema = z.strictObject({ code: z.string(), outcome: z.enum(["PASSED", "FAILED", "NOT_EVALUATED"]), detail: z.string().nullable() });

export const evidenceSchema = z.strictObject({
  state: z.enum(["CORROBORATES", "CONTRADICTS", "MISSING"]),
  detail: z.string(),
  skuCountRef: z.string().nullable(),
  skuCountObservedAt: time.nullable(),
  variance: whole.nullable(),
  expectedVariance: whole.nullable(),
  zoneCountsAfterFlagged: z.array(
    z.strictObject({ countRef: z.string(), observedAt: time, counted: whole, zoneLedgerTotal: whole.nullable(), variance: whole.nullable() }),
  ),
});

export const assessmentSchema = z.strictObject({
  incidentRef: z.string(),
  eligibility: z.enum(ELIGIBILITY),
  reason: z.string(),
  checks: z.array(checkSchema),
  position: positionSchema.nullable(),
  originalTransactionId: z.string().nullable(),
  flaggedTransactionId: z.string().nullable(),
  flaggedQuantity: whole.nullable(),
  positionVersion: count,
  streamSequence: count,
  proposedTransactionId: z.string().nullable(),
  compensationQuantity: whole.nullable(),
  beforeQuantity: whole.nullable(),
  afterQuantity: whole.nullable(),
  preservedTransactionIds: z.array(z.string()),
  evidence: evidenceSchema.nullable(),
  compensationTransactionId: z.string().nullable(),
  planDigest: z.string().nullable(),
  limitations: z.array(z.string()),
});

export const previewSchema = z.strictObject({
  previewId: uuid.nullable(),
  planDigest: z.string().nullable(),
  createdAt: time.nullable(),
  expiresAt: time.nullable(),
  assessment: assessmentSchema,
});

export const approvalSchema = z.strictObject({
  recoveryId: uuid,
  incidentRef: z.string(),
  previewId: uuid,
  compensationTransactionId: z.string(),
  compensationSequence: count,
  beforeQuantity: whole,
  afterQuantity: whole,
  evidenceState: z.string(),
  evidenceAcknowledged: z.boolean(),
  verification: z.record(z.string(), z.boolean()),
  approvedAt: time,
  replayed: z.boolean(),
});

export const verificationSchema = z.strictObject({
  recoveryId: uuid,
  incidentRef: z.string(),
  checks: z.array(z.strictObject({ code: z.string(), passed: z.boolean(), detail: z.string().nullable() })),
  physical: z.strictObject({
    reconciliation: z.enum(["NOT_AVAILABLE", "AT_COUNT_TIME"]),
    countRef: z.string().nullable(),
    observedAt: time.nullable(),
    counted: whole.nullable(),
    correctedLedgerAtCount: whole.nullable(),
    remainingAtCount: whole.nullable(),
    eventsSinceCount: count,
    statement: z.string(),
  }),
});

export const recoverySchema = z.strictObject({
  recoveryId: uuid,
  incidentRef: z.string(),
  compensationTransactionId: z.string(),
  beforeQuantity: whole,
  afterQuantity: whole,
  evidenceState: z.string(),
  approvedAt: time,
});

export const movementSchema = z.strictObject({
  transactionId: z.string(),
  sequence: count,
  previousVersion: count,
  positionVersion: count,
  balanceBefore: whole,
  balanceAfter: whole,
  recordedAt: time,
  replayed: z.boolean(),
});

export const auditSchema = z.strictObject({
  id: count,
  recordedAt: time,
  action: z.string(),
  outcome: z.string(),
  actorKind: z.string(),
  actorId: z.string(),
  correlationId: uuid,
  idempotencyKey: z.string().nullable(),
  transactionId: z.string().nullable(),
  recoveryId: uuid.nullable(),
  incidentRef: z.string().nullable(),
  details: z.record(z.string(), z.unknown()),
});

export const rejectionSchema = z.strictObject({
  id: count,
  recordedAt: time,
  operation: z.string(),
  reason: z.string(),
  retryable: z.boolean(),
  actorKind: z.string(),
  actorId: z.string(),
  correlationId: uuid,
  subject: z.string().nullable(),
  details: z.record(z.string(), z.unknown()),
});

export const starterSchema = z.strictObject({ loaded: z.boolean(), dataset: z.string().nullable(), events: count.nullable(), loadedAt: time.nullable() });

export const securityAlertSchema = z.strictObject({
  id: uuid,
  rule: z.string(),
  severity: z.enum(["high", "medium", "low"]),
  status: z.enum(["open", "resolved"]),
  resolution: z.enum(["expected", "handled", "false_alarm", "corrected"]).nullable(),
  firstActivityAt: time,
  lastActivityAt: time,
  detectedAt: time,
  resolvedAt: time.nullable(),
  occurrences: count,
  /** Facts recorded by the rule. Read defensively: each is shown only if it is what it claims to be. */
  evidence: z.record(z.string(), z.unknown()),
});
export const securitySummarySchema = z.strictObject({ high: count, medium: count, low: count, lastCheckedAt: time.nullable() });
export const securityExportSchema = z.strictObject({ filename: z.string(), contentType: z.string(), rows: count, truncated: z.boolean(), content: z.string() });

export type Page<T> = { items: T[]; page: number; size: number; totalItems: number; totalPages: number };
export type Facility = z.infer<typeof facilitySchema>;
export type Product = z.infer<typeof productSchema>;
export type Stock = z.infer<typeof stockSchema>;
export type Transaction = z.infer<typeof transactionSchema>;
export type TransactionType = Transaction["type"];
export type TransactionPage = z.infer<typeof transactionPageSchema>;
export type TransactionDetail = z.infer<typeof transactionDetailSchema>;
export type HistoryLine = z.infer<typeof historyLineSchema>;
export type HistoryView = z.infer<typeof historySchema>;
export type Retrospective = z.infer<typeof retrospectiveSchema>;
export type PhysicalCount = z.infer<typeof physicalCountSchema>;
export type Incident = z.infer<typeof incidentSchema>;
export type Duplicate = z.infer<typeof duplicateSchema>;
export type Assessment = z.infer<typeof assessmentSchema>;
export type Preview = z.infer<typeof previewSchema>;
export type Approval = z.infer<typeof approvalSchema>;
export type Verification = z.infer<typeof verificationSchema>;
export type Recovery = z.infer<typeof recoverySchema>;
export type Movement = z.infer<typeof movementSchema>;
export type AuditEvent = z.infer<typeof auditSchema>;
export type Rejection = z.infer<typeof rejectionSchema>;
export type Starter = z.infer<typeof starterSchema>;

// A typed scenario framework over the same domain
// model. Each scenario builds a fictional, deterministic sandbox
// OperationalState from the shared facilities, zones and products, injects a
// failure only when asked, and analyses the result with the existing engine
// (onHand, detectDuplicatePostings, the recovery engine via assessRecovery).
// Nothing here reads or writes the primary demo session.

import type { CycleCount, FacilityId, IncidentSpec, OperationalState, Transaction, TransactionType } from "../model/types.ts";
import { facilities, products, stockZoneFor, zones, HUB_NAME, HUB_CITY } from "../model/fixtures.ts";
import { detectDuplicatePostings, onHand } from "../model/engine.ts";
import { FACILITY, SLOTTING, observations, rowsHolding } from "../spatial/objects.ts";
import { assessRecovery } from "../ledger/recovery.ts";
import { areaName } from "../plain/labels.ts";

/* ---------------------------------------------------------------- framework */

export type ScenarioId = "duplicate" | "transfer" | "concurrent" | "late-event" | "batch" | "interrupted";
export const SCENARIO_IDS: readonly ScenarioId[] = ["duplicate", "transfer", "concurrent", "late-event", "batch", "interrupted"];

/** Honest support levels, as reported to the user. */
export type SupportLevel = "complete" | "review" | "educational" | "deferred";
export const SUPPORT_LABEL: Record<SupportLevel, string> = {
  complete: "Full detection and a safe fix",
  review: "Problem detected; a person must review the fix",
  educational: "Learning example, limited features",
  deferred: "Planned for later",
};

export type Config = Record<string, number | string>;

export interface InputSpec {
  key: string;
  label: string;
  help: string;
  kind: "number" | "choice";
  min?: number;
  max?: number;
  options?: { value: string; label: string }[];
  default: number | string;
}

export interface StepSpec {
  id: string;
  label: string;
  help: string;
  /** Scripted simulation time the step happens at (the sandbox has its own fixed clock). */
  at: string;
  requires: string[];
}

export type EvidenceKind = "confirmed" | "chronological" | "assumption" | "missing";
export const EVIDENCE_LABEL: Record<EvidenceKind, string> = {
  confirmed: "Recorded fact",
  chronological: "Order only, not cause",
  assumption: "Simulation assumption",
  missing: "Missing evidence",
};

export interface LocationRow {
  label: string;
  facilityId: FacilityId | null;
  zoneId: string | null;
  sku: string | null;
  /** Before the failure, after the failure (before any recovery), expected if nothing had failed, and now. */
  before: number | null;
  afterFailure: number | null;
  expected: number | null;
  current: number | null;
  /** Physically counted, when a count exists (an observation, not a ledger balance). */
  physical: number | null;
  note?: string;
}

export interface RecoveryOption {
  label: string;
  status: "available" | "done" | "review" | "unsupported";
  reason: string;
}

export interface Analysis {
  intended: string;
  occurred: string[];
  detection: { detected: boolean; text: string };
  locations: LocationRow[];
  evidence: { kind: EvidenceKind; text: string }[];
  options: RecoveryOption[];
  invariants: { label: string; pass: boolean }[];
  /** Transactions involved, for links. */
  txnIds: string[];
  /** Incidents recorded in the sandbox ledger state (recoverable through Recovery Center). */
  incidentIds: string[];
  /** Operations World objects affected (the Dallas hub only). */
  objects: string[];
  /** Scenario-specific tables (for example a write timeline). */
  tables: { title: string; columns: string[]; rows: (string | number)[][]; note?: string }[];
}

export interface ScenarioDef {
  id: ScenarioId;
  name: string;
  summary: string;
  context: string;
  support: SupportLevel;
  supportNote: string;
  principle: { name: string; text: string };
  inputs: InputSpec[];
  steps: StepSpec[];
  limitations: string[];
  /** Extra validation that depends on the sandbox data (static bounds are checked by parseConfig). */
  validate: (c: Config) => string[];
  /** The sandbox ledger after the given steps (no recoveries). */
  build: (c: Config, steps: ReadonlySet<string>) => OperationalState;
  /** What the ledger should show if nothing had failed. */
  expected: (c: Config) => OperationalState;
  analyze: (c: Config, steps: ReadonlySet<string>, current: OperationalState, failed: OperationalState) => Analysis;
}

/* ---------------------------------------------------------------- sandbox seed */

export const SIM_DAY = "2026-12-01";
export const SIM_START = `${SIM_DAY}T00:00:00.000Z`;
export const SIM_NOW = `${SIM_DAY}T12:00:00.000Z`;
const t = (hhmmss: string) => `${SIM_DAY}T${hhmmss}.000Z`;

/** Fictional opening balances for the sandbox (the Dallas hub's slotted SKUs, plus SKU-20193 at Los Angeles for transfers). */
const OPENING: Record<string, number> = {
  "SKU-20193": 400,
  "SKU-33310": 900,
  "SKU-47215": 300,
  "SKU-55210": 1200,
  "SKU-61007": 500,
  "SKU-10432": 600,
  "SKU-88021": 350,
  "SKU-72904": 800,
};
export const SIM_SKUS = Object.keys(OPENING);
/** The stock zone the shared slotting gives each SKU at the Dallas hub. */
export const zoneFor = (sku: string) => SLOTTING.find((s) => s.sku === sku)!.zoneId;
const REMOTE_BEAM_ZONE = stockZoneFor(0, 0, "den");
/** The other warehouse in the transfer scenario. */
const REMOTE = facilities.find((f) => f.id === "den")!;

const post = (id: string, at: string, type: TransactionType, sku: string, zoneId: string, qty: number, sourceRef: string, extra: Partial<Transaction> = {}): Transaction => ({
  id,
  at,
  type,
  sku,
  facilityId: zones.find((z) => z.id === zoneId)!.facilityId,
  zoneId,
  qty,
  actor: "Sandbox terminal",
  sourceRef,
  ...extra,
});

const BASELINE: Transaction[] = [
  post("TX-S1001", t("08:10:00"), "receipt", "SKU-20193", "rtm-sto-b", 60, "PO-S1001", { stationId: "rtm-rcv" }),
  post("TX-S1002", t("09:30:00"), "sale", "SKU-20193", "rtm-sto-b", -25, "SO-S1002", { stationId: "rtm-dsp" }),
  post("TX-S1003", t("09:45:00"), "sale", "SKU-33310", "rtm-sto-b", -40, "SO-S1003", { stationId: "rtm-dsp" }),
  post("TX-S1004", t("10:05:00"), "sale", "SKU-10432", "rtm-pck", -30, "SO-S1004", { stationId: "rtm-dsp" }),
  post("TX-S1005", t("10:20:00"), "receipt", "SKU-55210", "rtm-sto-a", 200, "PO-S1005", { stationId: "rtm-rcv" }),
];

/** The sandbox before any failure: same facilities, zones and products, its own fictional stock, postings and counts. */
export function sandboxBase(): OperationalState {
  const base: OperationalState = {
    now: SIM_NOW,
    windowStart: SIM_START,
    facilities,
    zones,
    products,
    openingStock: [...SIM_SKUS.map((sku) => ({ sku, zoneId: zoneFor(sku), qty: OPENING[sku]! })), { sku: "SKU-20193", zoneId: REMOTE_BEAM_ZONE, qty: 150 }],
    transactions: BASELINE,
    counts: [],
    incidents: [],
  };
  // Opening counts at 06:30 that match the ledger, so later counts have a baseline.
  const counts: CycleCount[] = ["rtm-sto-a", "rtm-sto-b", "rtm-pck"].map((zoneId) => ({
    id: `CC-SIM-${zoneId}-0630`,
    facilityId: "rtm",
    zoneId,
    at: t("06:30:00"),
    countedUnits: onHand(base, { zoneId, at: t("06:30:00") }),
  }));
  return { ...base, counts };
}

const withTxns = (s: OperationalState, txns: Transaction[]): OperationalState => ({ ...s, transactions: [...s.transactions, ...txns].sort((a, b) => a.at.localeCompare(b.at)) });
const withCount = (s: OperationalState, id: string, zoneId: string, at: string, countedUnits: number): OperationalState => ({
  ...s,
  counts: [...s.counts, { id, facilityId: zones.find((z) => z.id === zoneId)!.facilityId, zoneId, at, countedUnits }],
});
const name = (sku: string) => products.find((p) => p.sku === sku)?.name ?? sku;
const zoneCode = (id: string) => zones.find((z) => z.id === id)?.code ?? id;
/** Everyday area name for display (the code stays internal). */
const zoneName = (id: string) => areaName(zoneCode(id));
const num = (c: Config, k: string) => Number(c[k]);
const cap = (x: string) => x[0]!.toUpperCase() + x.slice(1);
const str = (c: Config, k: string) => String(c[k]);

/* ---------------------------------------------------------------- A: duplicate */

const DUP_KINDS: Record<string, { type: TransactionType; sign: 1 | -1; ref: string; label: string; station?: string }> = {
  adjustment: { type: "adjustment", sign: -1, ref: "SIM-ADJ-2001", label: "damage write-off" },
  receipt: { type: "receipt", sign: 1, ref: "SIM-PO-2001", label: "purchase receipt", station: "rtm-rcv" },
  sale: { type: "sale", sign: -1, ref: "SIM-SO-2001", label: "sales order", station: "rtm-dsp" },
};
const LATER_SALE = 10;

function dupPostings(c: Config, withDuplicate: boolean): Transaction[] {
  const k = DUP_KINDS[str(c, "kind")]!;
  const sku = str(c, "sku");
  const zone = zoneFor(sku);
  const qty = k.sign * num(c, "qty");
  const delay = num(c, "delaySeconds");
  const extra = k.station ? { stationId: k.station } : {};
  const at2 = new Date(Date.parse(t("11:00:00")) + delay * 1000).toISOString();
  const out = [post("TX-S2001", t("11:00:00"), k.type, sku, zone, qty, k.ref, { ...extra, actor: "Sandbox scanner SC-2" })];
  if (withDuplicate) out.push(post("TX-S2002", at2, k.type, sku, zone, qty, k.ref, { ...extra, actor: "Sandbox scanner SC-2" }));
  out.push(post("TX-S2003", t("11:20:00"), "sale", sku, zone, -LATER_SALE, "SO-S2003", { stationId: "rtm-dsp" }));
  return out;
}

/** The duplicate check, run as an explicit sandbox step. It records an incident for each pair it finds. */
export function detectDuplicates(s: OperationalState, at: string): OperationalState {
  const found = detectDuplicatePostings(s).filter((d) => !d.compensated && d.duplicate.id.startsWith("TX-S") && d.duplicate.at <= at);
  const incidents: IncidentSpec[] = found.map((d, i) => ({
    id: `INC-S${String(i + 1).padStart(2, "0")}`,
    title: `${cap(Object.values(DUP_KINDS).find((k) => k.ref === d.duplicate.sourceRef)?.label ?? "posting")} ${d.duplicate.sourceRef} recorded twice (sandbox)`,
    facilityId: d.duplicate.facilityId,
    zoneId: d.duplicate.zoneId,
    sku: d.duplicate.sku,
    originalTxnId: d.original.id,
    duplicateTxnId: d.duplicate.id,
    detectedAt: at,
    detectedBy: "Duplicate transaction check",
  }));
  return { ...s, incidents: [...s.incidents, ...incidents] };
}

const duplicate: ScenarioDef = {
  id: "duplicate",
  name: "Duplicate transaction",
  summary: "One inventory movement is recorded twice by a retrying scanner.",
  context:
    "A handheld scanner loses its connection after recording a movement and retries, so the same document reaches the records twice. The goods moved once; the records now say they moved twice.",
  support: "complete",
  supportNote: "Uses the existing duplicate check, recovery engine, Recovery Center approval and verification.",
  principle: {
    name: "Idempotency and corrective transactions",
    text: "A retried request must not take effect twice. When it does, Rewind does not delete the extra transaction: it adds an opposite one, so history stays complete and the balance becomes right.",
  },
  inputs: [
    { key: "sku", label: `Product at ${HUB_NAME}`, help: "Each product stays in its usual storage area.", kind: "choice", options: SIM_SKUS.map((s) => ({ value: s, label: `${name(s)} (${s})` })), default: "SKU-20193" },
    {
      key: "kind",
      label: "Movement",
      help: "The legitimate movement that will be recorded twice.",
      kind: "choice",
      options: Object.entries(DUP_KINDS).map(([value, k]) => ({ value, label: k.label[0]!.toUpperCase() + k.label.slice(1) })),
      default: "adjustment",
    },
    { key: "qty", label: "Quantity", help: "Units in the movement; outbound movements are limited so the duplicate cannot drive stock below zero.", kind: "number", min: 1, max: 500, default: 40 },
    { key: "delaySeconds", label: "Retry delay (seconds)", help: "The duplicate check pairs transactions within 300 seconds. Longer delays escape it.", kind: "number", min: 1, max: 600, default: 12 },
  ],
  steps: [
    { id: "inject", label: "Record the movement and its duplicate", help: "Records the movement, the retry's duplicate, and a later legitimate sale.", at: t("11:00:00"), requires: [] },
    { id: "detect", label: "Run the duplicate check", help: "The existing detector looks for the same document recorded twice within five minutes.", at: t("11:25:00"), requires: ["inject"] },
    { id: "count", label: "Record a physical count", help: "Counts the area. Physically the goods moved once (a simulation assumption).", at: t("11:40:00"), requires: ["inject"] },
  ],
  limitations: [
    "The physical truth (the goods moved once) is a simulation assumption; in reality it would come from the count.",
    "Retries longer than the detector's 300-second window are not detected, by design of the existing check.",
  ],
  validate: (c) => {
    const k = DUP_KINDS[str(c, "kind")];
    if (!k) return ["Unknown movement."];
    if (k.sign > 0) return [];
    const s = sandboxBase();
    const available = onHand(s, { sku: str(c, "sku"), zoneId: zoneFor(str(c, "sku")), at: t("11:00:00") });
    const max = Math.floor((available - LATER_SALE) / 2);
    return num(c, "qty") > max ? [`At most ${max} units can be moved out twice from ${available} on hand without going below zero.`] : [];
  },
  build: (c, steps) => {
    let s = sandboxBase();
    if (!steps.has("inject")) return s;
    s = withTxns(s, dupPostings(c, true));
    if (steps.has("detect")) s = detectDuplicates(s, t("11:25:00"));
    if (steps.has("count")) {
      const zone = zoneFor(str(c, "sku"));
      // Physically the goods moved once: the count equals the ledger without the duplicate.
      const dup = s.transactions.find((x) => x.id === "TX-S2002")!;
      s = withCount(s, `CC-SIM-${zone}-1140`, zone, t("11:40:00"), onHand(s, { zoneId: zone, at: t("11:40:00") }) - dup.qty);
    }
    return s;
  },
  expected: (c) => withTxns(sandboxBase(), dupPostings(c, false)),
  analyze: (c, steps, current, failed) => {
    const sku = str(c, "sku");
    const zone = zoneFor(sku);
    const exp = duplicate.expected(c);
    const injected = steps.has("inject");
    const incident = current.incidents.find((i) => i.duplicateTxnId === "TX-S2002") ?? null;
    const a = incident ? assessRecovery(current, incident.id) : null;
    const comp = current.transactions.find((x) => x.compensates === "TX-S2002") ?? null;
    const count = current.counts.find((x) => x.id === `CC-SIM-${zone}-1140`) ?? null;
    const obs = observations(current).find((o) => o.countId === count?.id && o.sku === sku) ?? null;
    const zoneVariance = count ? count.countedUnits - onHand(current, { zoneId: zone, at: count.at }) : null;
    const k = DUP_KINDS[str(c, "kind")]!;
    const delay = num(c, "delaySeconds");
    const q = (st: OperationalState) => onHand(st, { sku, zoneId: zone });
    const dupTx = failed.transactions.find((x) => x.id === "TX-S2002");
    return {
      intended: `Record one ${k.label} of ${num(c, "qty")} units of ${name(sku)} in ${zoneName(zone)}, then a later sale of ${LATER_SALE}.`,
      occurred: injected
        ? [
            `TX-S2001 recorded the ${k.label} at 11:00:00.`,
            `TX-S2002 recorded the same document ${k.ref} again ${delay} seconds later.`,
            "TX-S2003, a legitimate sale, followed at 11:20:00.",
            ...(comp ? [`${comp.id} was approved and recorded at ${comp.at.slice(11, 19)}, reversing TX-S2002.`] : []),
          ]
        : ["Nothing yet. The failure is injected only when you choose to."],
      detection: !steps.has("detect")
        ? { detected: false, text: "The duplicate check has not been run." }
        : incident
          ? { detected: true, text: `${incident.id} recorded at 11:25:00: TX-S2001 and TX-S2002 carry the same document, product, quantity and area ${delay} seconds apart.` }
          : { detected: false, text: `The check found nothing: the transactions are ${delay} seconds apart, outside its 300-second window.` },
      locations: [
        {
          label: `${name(sku)} in ${zoneName(zone)}`,
          facilityId: "rtm",
          zoneId: zone,
          sku,
          before: onHand(sandboxBase(), { sku, zoneId: zone }),
          afterFailure: injected ? q(failed) : null,
          expected: q(exp),
          current: q(current),
          physical: obs ? obs.quantity : null,
          note: obs ? "Physical figure is the product's share of the area count." : count ? "The area count cannot be split to the product without a recorded incident." : undefined,
        },
      ],
      evidence: [
        ...(injected ? [{ kind: "confirmed" as const, text: `TX-S2002 repeats TX-S2001's document ${k.ref}, product, quantity and area. Its ${dupTx ? (dupTx.qty > 0 ? "+" : "") + dupTx.qty : ""} units are in the recorded balance.` }] : []),
        ...(injected ? [{ kind: "chronological" as const, text: "TX-S2003 was recorded after the duplicate. It is a separate sale, not caused by it." }] : []),
        { kind: "assumption" as const, text: "The goods physically moved once; the second transaction was a retry of the same scan." },
        ...(count
          ? [{ kind: "confirmed" as const, text: `The 11:40 count of ${zoneName(zone)} differs from the recorded transaction history by ${zoneVariance! > 0 ? "+" : ""}${zoneVariance}.` }]
          : [{ kind: "missing" as const, text: "No physical count since the duplicate." }]),
        ...(steps.has("detect") && !incident ? [{ kind: "missing" as const, text: "No incident record links the two transactions, so the count's difference has no recorded explanation yet." }] : []),
      ],
      options: [
        !injected
          ? { label: "Correct the duplicate in Recovery Center", status: "unsupported", reason: "No failure has been injected." }
          : comp
            ? { label: "Correct the duplicate in Recovery Center", status: "done", reason: `${comp.id} recorded; TX-S2001 and TX-S2002 stay in history.` }
            : !incident
              ? { label: "Correct the duplicate in Recovery Center", status: "review", reason: "No incident is recorded. Recovery needs the duplicate check's evidence; an unexplained count difference is not enough." }
              : a?.canApprove
                ? { label: "Correct the duplicate in Recovery Center", status: "available", reason: a.reason }
                : { label: "Correct the duplicate in Recovery Center", status: "review", reason: a?.reason ?? "Not eligible." },
        { label: "Delete the duplicate transaction", status: "unsupported", reason: "The transaction history is append-only. Deleting would erase what was recorded." },
      ],
      invariants: [
        { label: "Every transaction in the sandbox is still present", pass: failed.transactions.every((x) => current.transactions.some((y) => JSON.stringify(y) === JSON.stringify(x))) },
        { label: "At most one corrective transaction for the duplicate", pass: current.transactions.filter((x) => x.compensates === "TX-S2002").length <= 1 },
        { label: "The legitimate later sale TX-S2003 is unchanged", pass: !injected || JSON.stringify(current.transactions.find((x) => x.id === "TX-S2003")) === JSON.stringify(exp.transactions.find((x) => x.id === "TX-S2003")) },
        ...(comp ? [{ label: "After recovery, the recorded balance equals the expected balance", pass: q(current) === q(exp) }] : []),
        ...(comp && obs ? [{ label: "The physical count is unchanged by the correction", pass: observations(failed).some((o) => o.id === obs.id && o.quantity === obs.quantity) || !observations(failed).some((o) => o.id === obs.id) }] : []),
      ],
      txnIds: injected ? ["TX-S2001", "TX-S2002", "TX-S2003", ...(comp ? [comp.id] : [])] : [],
      incidentIds: incident ? [incident.id] : [],
      objects: [zone, ...rowsHolding(zones.filter((z) => z.facilityId === FACILITY), sku).filter((r) => r.startsWith(`${zone}:`))],
      tables: [],
    };
  },
};

/* ---------------------------------------------------------------- B: incomplete transfer */

const TRF_REF = "TRF-S3001";
const TRANSIT_HOURS = 2;

export interface TransferGap {
  out: Transaction;
  /** Hours since the deduction without a matching receipt. */
  hoursOpen: number;
}

/** Transfer deductions with no receipt for the same document after the expected transit time. */
export function detectIncompleteTransfers(s: OperationalState, at: string, transitHours = TRANSIT_HOURS): TransferGap[] {
  return s.transactions
    .filter((x) => x.type === "transfer_out" && x.at <= at)
    .filter((o) => !s.transactions.some((i) => i.type === "transfer_in" && i.sourceRef === o.sourceRef && i.at <= at))
    .map((out) => ({ out, hoursOpen: (Date.parse(at) - Date.parse(out.at)) / 3_600_000 }))
    .filter((g) => g.hoursOpen >= transitHours);
}

/** Units deducted by transfers with no matching receipt yet (in transit, as far as the ledger can tell). */
export const inTransit = (s: OperationalState, at = s.now) =>
  s.transactions
    .filter((x) => x.type === "transfer_out" && x.at <= at && !s.transactions.some((i) => i.type === "transfer_in" && i.sourceRef === x.sourceRef && i.at <= at))
    .reduce((a, x) => a - x.qty, 0);

const transfer: ScenarioDef = {
  id: "transfer",
  name: "Incomplete inventory transfer",
  summary: `A transfer leaves ${HUB_NAME}, but ${REMOTE.city}'s receipt is never recorded.`,
  context:
    `${HUB_NAME} ships beams to ${REMOTE.name}. The deduction at the source is recorded; the receipt at the destination never is. The records alone cannot say whether the goods arrived, are still on the road, or never left.`,
  support: "review",
  supportNote: "Detection is complete. The correct response depends on physical evidence, and recording a linked transfer correction is not supported by the engine yet, so recovery stays a reviewed recommendation.",
  principle: {
    name: "Transaction atomicity",
    text: "A transfer is one business event with two halves. If only one half is recorded, stock is neither here nor there in the books. Systems keep the halves together, or track what is in transit until both are confirmed.",
  },
  inputs: [
    { key: "qty", label: "Units transferred", help: `Steel Pallet Rack Beam from ${HUB_NAME} Storage Area B to ${REMOTE.name}.`, kind: "number", min: 1, max: 120, default: 40 },
    {
      key: "truth",
      label: "What physically happened (hidden until counted)",
      help: "A simulation assumption the counts will reveal.",
      kind: "choice",
      options: [
        { value: "arrived", label: `The goods arrived in ${REMOTE.city}` },
        { value: "in-transit", label: "The goods are still in transit" },
        { value: "not-shipped", label: `The goods never left ${HUB_CITY}` },
      ],
      default: "arrived",
    },
  ],
  steps: [
    { id: "inject", label: "Ship the transfer (receipt fails)", help: `Records the ${HUB_CITY} deduction; the ${REMOTE.city} receipt is never recorded.`, at: t("09:00:00"), requires: [] },
    { id: "detect", label: "Run the transfer check", help: "Flags deductions with no receipt after two hours of transit.", at: t("11:30:00"), requires: ["inject"] },
    { id: "count-source", label: `Count ${HUB_CITY} Storage Area B`, help: "Physical count at the source.", at: t("11:40:00"), requires: ["inject"] },
    { id: "count-destination", label: `Count ${REMOTE.city}`, help: "Physical count at the destination.", at: t("11:45:00"), requires: ["inject"] },
  ],
  limitations: [
    "The engine has no linked transfer correction, so no response is recorded here; the recommended response would need review and a supported correction type.",
    "Counts are area level. In this sandbox only the transferred product moves in those areas, so an area's difference against the transaction history is the product's difference; an area total is shown as a product figure only where the area holds nothing else.",
  ],
  validate: () => [],
  build: (c, steps) => {
    let s = sandboxBase();
    if (!steps.has("inject")) return s;
    const qty = num(c, "qty");
    s = withTxns(s, [post("TX-S3001", t("09:00:00"), "transfer_out", "SKU-20193", "rtm-sto-b", -qty, TRF_REF, { stationId: "rtm-dsp", actor: "Sandbox dispatch" })]);
    const truth = str(c, "truth");
    if (steps.has("count-source")) s = withCount(s, "CC-SIM-rtm-sto-b-1140", "rtm-sto-b", t("11:40:00"), onHand(s, { zoneId: "rtm-sto-b", at: t("11:40:00") }) + (truth === "not-shipped" ? qty : 0));
    if (steps.has("count-destination")) s = withCount(s, `CC-SIM-${REMOTE_BEAM_ZONE}-1145`, REMOTE_BEAM_ZONE, t("11:45:00"), onHand(s, { zoneId: REMOTE_BEAM_ZONE, at: t("11:45:00") }) + (truth === "arrived" ? qty : 0));
    return s;
  },
  expected: (c) =>
    withTxns(sandboxBase(), [
      post("TX-S3001", t("09:00:00"), "transfer_out", "SKU-20193", "rtm-sto-b", -num(c, "qty"), TRF_REF, { stationId: "rtm-dsp" }),
      post("TX-S3002", t("10:30:00"), "transfer_in", "SKU-20193", REMOTE_BEAM_ZONE, num(c, "qty"), TRF_REF, { stationId: "den-rcv" }),
    ]),
  analyze: (c, steps, current) => {
    const qty = num(c, "qty");
    const injected = steps.has("inject");
    const exp = transfer.expected(c);
    const gaps = steps.has("detect") ? detectIncompleteTransfers(current, t("11:30:00")) : [];
    const variance = (zoneId: string, id: string) => {
      const cc = current.counts.find((x) => x.id === id);
      return cc ? { counted: cc.countedUnits, diff: cc.countedUnits - onHand(current, { zoneId, at: cc.at }) } : null;
    };
    // A zone count is a SKU figure only when the zone holds nothing else; otherwise it stays a zone figure in the note.
    const onlyBeams = (zoneId: string) => current.openingStock.every((l) => l.zoneId !== zoneId || l.sku === "SKU-20193") && current.transactions.every((x) => x.zoneId !== zoneId || x.sku === "SKU-20193");
    const zoneNote = (v: { counted: number; diff: number } | null, zoneId: string) =>
      v ? `${onlyBeams(zoneId) ? "Count of the area, which holds only this product" : `Area count of ${v.counted} across every product, not a figure for this product`}; ${v.diff === 0 ? "matches" : `${v.diff > 0 ? "+" : ""}${v.diff} against`} the transaction history.` : undefined;
    const src = variance("rtm-sto-b", "CC-SIM-rtm-sto-b-1140");
    const dst = variance(REMOTE_BEAM_ZONE, `CC-SIM-${REMOTE_BEAM_ZONE}-1145`);
    let recommendation: RecoveryOption[];
    const rec = (label: string, status: RecoveryOption["status"], reason: string): RecoveryOption => ({ label, status, reason });
    const deferred = "Recording it needs a linked transfer correction, which Rewind does not support yet.";
    if (!injected || !gaps.length) {
      recommendation = [rec("Respond to an incomplete transfer", "unsupported", injected ? "Run the transfer check first." : "No failure has been injected.")];
    } else if (dst && dst.diff === qty && (!src || src.diff === 0)) {
      recommendation = [
        rec(`Record the verified missing receipt in ${REMOTE.city}`, "review", `Supported by the ${REMOTE.city} count (+${qty} against the transaction history). ${deferred}`),
        rec(`Reverse the ${HUB_CITY} deduction`, "unsupported", `Contradicted by the evidence: the goods are in ${REMOTE.city}.`),
        rec("Leave pending review", "available", "Always possible; nothing changes."),
      ];
    } else if (src && src.diff === qty && (!dst || dst.diff === 0)) {
      recommendation = [
        rec(`Reverse the invalid ${HUB_CITY} deduction`, "review", `Supported by the ${HUB_CITY} count (+${qty} against the transaction history). ${deferred}`),
        rec(`Record a receipt in ${REMOTE.city}`, "unsupported", `Contradicted by the evidence: the goods are still in ${HUB_CITY}.`),
        rec("Leave pending review", "available", "Always possible; nothing changes."),
      ];
    } else if (src && dst && src.diff === 0 && dst.diff === 0) {
      recommendation = [rec("Leave pending review: the goods are not in either location", "available", "Both counts match the transaction history, which is what in-transit goods look like. Wait for delivery or a carrier confirmation."), rec("Record a receipt or reverse the deduction", "unsupported", "No evidence supports either.")];
    } else {
      recommendation = [rec("Leave pending review", "available", "Count both locations before choosing a response."), rec("Record a receipt or reverse the deduction", "unsupported", "Insufficient evidence.")];
    }
    const row = (label: string, facilityId: FacilityId | null, zoneId: string | null, get: (s: OperationalState) => number, physical: number | null, note?: string): LocationRow => ({
      label,
      facilityId,
      zoneId,
      sku: "SKU-20193",
      before: get(sandboxBase()),
      afterFailure: injected ? get(current) : null,
      expected: get(exp),
      current: get(current),
      physical,
      note,
    });
    const srcQ = (s: OperationalState) => onHand(s, { sku: "SKU-20193", zoneId: "rtm-sto-b" });
    const dstQ = (s: OperationalState) => onHand(s, { sku: "SKU-20193", zoneId: REMOTE_BEAM_ZONE });
    return {
      intended: `Move ${qty} units of Steel Pallet Rack Beam from ${HUB_NAME} Storage Area B to ${REMOTE.name} ${zoneName(REMOTE_BEAM_ZONE)} under ${TRF_REF}: a deduction at the source and a receipt at the destination.`,
      occurred: injected ? [`TX-S3001 deducted ${qty} units at ${HUB_CITY} at 09:00.`, `No receipt for TRF-S3001 was recorded in ${REMOTE.city}.`] : ["Nothing yet. The failure is injected only when you choose to."],
      detection: !steps.has("detect")
        ? { detected: false, text: "The transfer check has not been run." }
        : gaps.length
          ? { detected: true, text: `${TRF_REF} has been open ${gaps[0]!.hoursOpen.toFixed(1)} hours, past the ${TRANSIT_HOURS}-hour transit window, with no receipt.` }
          : { detected: false, text: "No open transfers past the transit window." },
      locations: [
        row(`${HUB_NAME} Storage Area B (source)`, "rtm", "rtm-sto-b", srcQ, src && onlyBeams("rtm-sto-b") ? src.counted : null, zoneNote(src, "rtm-sto-b")),
        row(`${REMOTE.city} ${zoneName(REMOTE_BEAM_ZONE)} (destination)`, "den", REMOTE_BEAM_ZONE, dstQ, dst && onlyBeams(REMOTE_BEAM_ZONE) ? dst.counted : null, zoneNote(dst, REMOTE_BEAM_ZONE)),
        row("In transit (deducted, not yet received)", null, null, (s) => inTransit(s), null, "Derived from transactions, not a stock location."),
        row("Total in this transfer's scope", null, null, (s) => srcQ(s) + dstQ(s) + inTransit(s), null, "Source plus destination plus in transit: unchanged by a transfer."),
      ],
      evidence: [
        ...(injected ? [{ kind: "confirmed" as const, text: `TX-S3001 is a transfer deduction for ${TRF_REF}; no transfer receipt carries that document.` }] : []),
        { kind: "assumption" as const, text: `What physically happened is set by the scenario (${str(c, "truth").replace("-", " ")}) and only becomes evidence through counts.` },
        ...(src ? [] : [{ kind: "missing" as const, text: `No count at ${HUB_CITY} since the shipment.` }]),
        ...(dst ? [] : [{ kind: "missing" as const, text: `No count at ${REMOTE.city} since the shipment.` }]),
        { kind: "chronological" as const, text: "A missing receipt does not mean the goods are missing; they are unaccounted for in the books." },
      ],
      options: recommendation,
      invariants: [
        { label: "Total units across source, destination and in transit are unchanged by the transfer", pass: srcQ(current) + dstQ(current) + inTransit(current) === srcQ(sandboxBase()) + dstQ(sandboxBase()) },
        { label: "The deduction TX-S3001 is still recorded", pass: !injected || current.transactions.some((x) => x.id === "TX-S3001") },
        { label: "Nothing was recorded to resolve the transfer without evidence", pass: !current.transactions.some((x) => x.type === "transfer_in" && x.sourceRef === TRF_REF) },
      ],
      txnIds: injected ? ["TX-S3001"] : [],
      incidentIds: [],
      objects: ["rtm-sto-b", ...rowsHolding(zones.filter((z) => z.facilityId === FACILITY), "SKU-20193")],
      tables: [],
    };
  },
};

/* ---------------------------------------------------------------- C: concurrent updates */

const concurrent: ScenarioDef = {
  id: "concurrent",
  name: "Concurrent inventory updates",
  summary: "Two workers update the same stock record from the same starting value; one update is lost.",
  context:
    "A picker records a sale and a receiver records a delivery at the same second. Both read the stock record, change it and write it back. Without a check, the second write silently replaces the first.",
  support: "educational",
  supportNote:
    "The transaction history is append-only, so it cannot be overwritten; both transactions are recorded correctly. The lost update happens in a modelled stock record (a cached balance), which is reconciled against the transaction history. Real database concurrency control is a production requirement.",
  principle: {
    name: "Concurrency control",
    text: "When two writers read the same version, the second must not overwrite the first blindly. A version check makes the stale write fail so it can re-read and try again.",
  },
  inputs: [
    { key: "sale", label: "Sale quantity (writer A)", help: "Units sold from Pallet Jack Wheel in Storage Area B.", kind: "number", min: 1, max: 100, default: 15 },
    { key: "receipt", label: "Receipt quantity (writer B)", help: "Units received at the same second.", kind: "number", min: 1, max: 200, default: 40 },
    {
      key: "control",
      label: "Write protection",
      help: "How the stock record handles two writers.",
      kind: "choice",
      options: [
        { value: "none", label: "None (last write wins)" },
        { value: "version", label: "Version check (optimistic locking)" },
      ],
      default: "none",
    },
  ],
  steps: [
    { id: "inject", label: "Run both updates at the same second", help: "Both writers read the record, then write.", at: t("10:40:00"), requires: [] },
    { id: "detect", label: "Reconcile the record with the transaction history", help: "Compares the stock record with the balance rebuilt from transactions.", at: t("10:50:00"), requires: ["inject"] },
    { id: "rebuild", label: "Rebuild the record from the transaction history", help: "Replaces the record with the recorded balance. No transaction is needed.", at: t("10:55:00"), requires: ["detect"] },
  ],
  limitations: ["The stock record is a deterministic model of a cached balance, not a database. Real concurrency control (locks, versions, transactions) is a production requirement.", "Nothing here is recorded to correct the transaction history: the transaction history was right."],
  validate: () => [],
  build: (c, steps) => {
    let s = sandboxBase();
    if (!steps.has("inject")) return s;
    s = withTxns(s, [
      post("TX-S4001", t("10:40:00"), "sale", "SKU-47215", "rtm-sto-b", -num(c, "sale"), "SO-S4001", { stationId: "rtm-dsp", actor: "Sandbox picker A" }),
      post("TX-S4002", t("10:40:00"), "receipt", "SKU-47215", "rtm-sto-b", num(c, "receipt"), "PO-S4002", { stationId: "rtm-rcv", actor: "Sandbox receiver B" }),
    ]);
    return s;
  },
  expected: (c) => concurrent.build(c, new Set(["inject"])),
  analyze: (c, steps, current) => {
    const a = num(c, "sale");
    const b = num(c, "receipt");
    const v1 = onHand(sandboxBase(), { sku: "SKU-47215", zoneId: "rtm-sto-b" });
    const injected = steps.has("inject");
    const guarded = str(c, "control") === "version";
    const ledger = onHand(current, { sku: "SKU-47215", zoneId: "rtm-sto-b" });
    const writes: (string | number)[][] = !injected
      ? []
      : guarded
        ? [
            ["A", "reads", "version 1", v1],
            ["B", "reads", "version 1", v1],
            ["A", "writes", "version 1 to 2", v1 - a],
            ["B", "write rejected", "expected version 1, found 2", "not written"],
            ["B", "re-reads and writes", "version 2 to 3", v1 - a + b],
          ]
        : [
            ["A", "reads", "version 1", v1],
            ["B", "reads", "version 1", v1],
            ["A", "writes", "version 2", v1 - a],
            ["B", "writes over it", "version 3", v1 + b],
          ];
    const record = !injected ? v1 : steps.has("rebuild") ? ledger : guarded ? v1 - a + b : v1 + b;
    return {
      intended: `Writer A sells ${a} and writer B receives ${b} units of Pallet Jack Wheel in Storage Area B, both starting from ${v1}.`,
      occurred: injected
        ? [
            "Both transactions reached the transaction history: TX-S4001 and TX-S4002, in the order they were recorded.",
            guarded ? "With the version check, B's stale write was rejected and retried on the new version." : `Without a check, B's write replaced A's: the stock record says ${v1 + b}.`,
            ...(steps.has("rebuild") ? ["The record was rebuilt from the transaction history."] : []),
          ]
        : ["Nothing yet. The failure is injected only when you choose to."],
      detection: !steps.has("detect")
        ? { detected: false, text: "The record has not been reconciled with the transaction history." }
        : guarded
          ? { detected: false, text: "The record matched the transaction history: no update was lost." }
          : { detected: true, text: `The record differed from the transaction history by +${a}: A's sale of ${a} was lost from the record.` },
      locations: [
        { label: "Pallet Jack Wheel in Storage Area B, recorded balance", facilityId: "rtm", zoneId: "rtm-sto-b", sku: "SKU-47215", before: v1, afterFailure: injected ? ledger : null, expected: v1 - a + b, current: ledger, physical: null, note: "Rebuilt from transactions: both updates are present." },
        { label: "Pallet Jack Wheel stock record (modelled cache)", facilityId: null, zoneId: null, sku: "SKU-47215", before: v1, afterFailure: injected ? (guarded ? v1 - a + b : v1 + b) : null, expected: v1 - a + b, current: record, physical: null, note: "A modelled mutable record, not part of the transaction history." },
      ],
      evidence: [
        ...(injected ? [{ kind: "confirmed" as const, text: "TX-S4001 and TX-S4002 are both in the transaction history with the same timestamp." }] : []),
        ...(injected && !guarded ? [{ kind: "confirmed" as const, text: `Both writers read version 1 (${v1}); B's write was based on a value A had already changed.` }] : []),
        { kind: "assumption" as const, text: "The stock record and its versions are a deterministic model of a cache; the demo has no database." },
        { kind: "chronological" as const, text: "The transaction history orders the two transactions by append order; it does not show which write reached the record last." },
      ],
      options: [
        guarded
          ? { label: "No recovery needed", status: "done", reason: "The version check prevented the lost update." }
          : steps.has("rebuild")
            ? { label: "Rebuild the record from the transaction history", status: "done", reason: "The transaction history is the authority; the record now matches it." }
            : { label: "Rebuild the record from the transaction history", status: injected ? "available" : "unsupported", reason: injected ? "Safe: the transaction history holds both updates, so the record can be recomputed. No corrective transaction is needed." : "No failure has been injected." },
        { label: "Record a corrective transaction", status: "unsupported", reason: "Wrong tool: the transaction history is correct, only the cached record is wrong." },
      ],
      invariants: [
        { label: "Both transactions are in the transaction history", pass: !injected || (current.transactions.some((x) => x.id === "TX-S4001") && current.transactions.some((x) => x.id === "TX-S4002")) },
        { label: "The recorded balance equals the expected result of both updates", pass: !injected || ledger === v1 - a + b },
        { label: "The stock record matches the transaction history", pass: record === ledger },
      ],
      txnIds: injected ? ["TX-S4001", "TX-S4002"] : [],
      incidentIds: [],
      objects: ["rtm-sto-b"],
      tables: injected ? [{ title: "Reads and writes on the stock record", columns: ["Writer", "Action", "Version", "Value"], rows: writes, note: "A deterministic model of two writers, not a measurement of a database." }] : [],
    };
  },
};

/* ---------------------------------------------------------------- D: out-of-order events */

const lateEvent: ScenarioDef = {
  id: "late-event",
  name: "Out-of-order events",
  summary: "A sale happens at 09:40 but reaches the system later, after a 10:30 count.",
  context:
    "A delivery driver's handheld is offline, so a sale made at 09:40 is uploaded late. A count at 10:30 then appears to show a gap that is really an event the system had not received yet.",
  support: "educational",
  supportNote:
    "The demo transaction history has one timestamp per transaction, and its ordering is unchanged. This scenario models occurrence time and arrival time separately, outside the transaction history, to show the difference.",
  principle: {
    name: "Event ordering",
    text: "When something happened and when the system learned about it are different times. Rebuilding what happened uses occurrence time; explaining what the system knew at a moment uses arrival time.",
  },
  inputs: [{ key: "lateness", label: "Arrival delay (minutes)", help: "How long after 09:40 the sale reaches the system.", kind: "number", min: 0, max: 300, default: 150 }],
  steps: [
    { id: "inject", label: "Delay the 09:40 sale", help: "The sale happens on time but arrives late.", at: t("09:40:00"), requires: [] },
    { id: "detect", label: "Compare the 10:30 count", help: "Compares the count with what the system had received by 10:30.", at: t("10:30:00"), requires: ["inject"] },
  ],
  limitations: ["Educational model outside the transaction history: the sandbox transaction history and the primary demo keep one timestamp per transaction.", "A production event model would store occurrence and arrival times and reprocess late events."],
  validate: () => [],
  build: () => sandboxBase(),
  expected: () => sandboxBase(),
  analyze: (c, steps) => {
    const late = num(c, "lateness");
    const injected = steps.has("inject");
    const arrival = new Date(Date.parse(t("09:40:00")) + (injected ? late : 0) * 60_000).toISOString();
    const opening = 300;
    const events = [
      { id: "E1", what: "Receipt +50", qty: 50, occurred: t("08:00:00"), arrived: t("08:00:00") },
      { id: "E2", what: "Sale -30", qty: -30, occurred: t("09:40:00"), arrived: arrival },
      { id: "E3", what: "Sale -20", qty: -20, occurred: t("10:10:00"), arrived: t("10:10:00") },
    ];
    const countAt = t("10:30:00");
    const physical = opening + events.filter((e) => e.occurred <= countAt).reduce((a, e) => a + e.qty, 0);
    const knownAtCount = opening + events.filter((e) => e.arrived <= countAt).reduce((a, e) => a + e.qty, 0);
    const knownNow = opening + events.filter((e) => e.arrived <= SIM_NOW).reduce((a, e) => a + e.qty, 0);
    const lateArrived = arrival <= SIM_NOW;
    const hhmm = (iso: string) => iso.slice(11, 16);
    return {
      intended: "Record three movements of a fictional product in the order they happen.",
      occurred: injected
        ? [`The 09:40 sale arrived at ${hhmm(arrival)}${arrival > countAt ? ", after the 10:30 count" : ""}.`, lateArrived ? "Once it arrived, the reconstruction by occurrence time includes it at 09:40." : "It has not arrived by the simulation clock (12:00)."]
        : ["Every event arrives when it happens."],
      detection: !steps.has("detect")
        ? { detected: false, text: "The count has not been compared." }
        : physical === knownAtCount
          ? { detected: false, text: "At 10:30 the system had every event; the count matches." }
          : { detected: true, text: `At 10:30 the system had received events totalling ${knownAtCount}; the count found ${physical}. The difference is the sale not yet received, not a loss.` },
      locations: [
        { label: "Balance at 10:30 by occurrence time (what happened)", facilityId: null, zoneId: null, sku: null, before: opening, afterFailure: physical, expected: physical, current: physical, physical, note: "The count agrees with this." },
        { label: "Balance at 10:30 as known at 10:30 (arrival time)", facilityId: null, zoneId: null, sku: null, before: opening, afterFailure: knownAtCount, expected: physical, current: knownAtCount, physical: null, note: "What a report run at 10:30 would show." },
        { label: "Balance now (12:00), as known now", facilityId: null, zoneId: null, sku: null, before: opening, afterFailure: knownNow, expected: physical, current: knownNow, physical: null },
      ],
      evidence: [
        { kind: "assumption", text: "The three events and their times are a fictional model, not real sandbox transactions." },
        { kind: "confirmed", text: "The count at 10:30 equals the balance by occurrence time." },
        { kind: "chronological", text: "Arrival order differs from occurrence order for the late sale; that alone does not make it wrong." },
        ...(injected && !lateArrived ? [{ kind: "missing" as const, text: "The late sale has not arrived yet, so the current view is incomplete." }] : []),
      ],
      options: [
        { label: "Treat the late event as valid and reprocess from its occurrence time", status: injected ? "available" : "unsupported", reason: "Late is not wrong. The gap closes when the event arrives; no corrective transaction is needed." },
        { label: "Correct the count difference", status: "unsupported", reason: "Would double-count the sale once it arrives." },
      ],
      invariants: [
        { label: "Once every event has arrived, both orderings give the same final balance", pass: !lateArrived || knownNow === opening + events.reduce((a, e) => a + e.qty, 0) },
        { label: "The count agrees with the occurrence-time reconstruction", pass: physical === opening + events.filter((e) => e.occurred <= countAt).reduce((a, e) => a + e.qty, 0) },
      ],
      txnIds: [],
      incidentIds: [],
      objects: [],
      tables: [{ title: "Events by occurrence and arrival", columns: ["Event", "Movement", "Occurred", "Arrived"], rows: events.map((e) => [e.id, e.what, hhmm(e.occurred), hhmm(e.arrived)]), note: "Educational model, outside the sandbox transaction history." }],
    };
  },
};

/* ---------------------------------------------------------------- E: faulty batch */

const BATCH: { sku: string; qty: number }[] = [
  { sku: "SKU-20193", qty: -4 },
  { sku: "SKU-33310", qty: 6 },
  { sku: "SKU-47215", qty: -2 },
  { sku: "SKU-55210", qty: 8 },
  { sku: "SKU-61007", qty: -3 },
  { sku: "SKU-72904", qty: 5 },
];
/** The simulated defect: SKUs whose number is even were posted in cases instead of units. */
const faultyRecord = (sku: string) => Number(sku.slice(4)) % 2 === 0;

const batch: ScenarioDef = {
  id: "batch",
  name: "Faulty batch processing",
  summary: "A nightly adjustment batch records some entries in cases instead of units.",
  context: "A batch job applies six cycle-count adjustments. A unit-conversion defect multiplies the quantity for some records. The rest are correct and must stay untouched.",
  support: "review",
  supportNote: "Detection against the batch manifest is complete. Correcting a wrong quantity needs a reversal and a corrected transaction together, which the engine (it corrects duplicates only) does not support, so atomic batch recovery is deferred.",
  principle: {
    name: "Transaction atomicity",
    text: "A batch should succeed or fail as a whole, and a correction that touches several records should too. Fixing some records and not others leaves the books half-right.",
  },
  inputs: [{ key: "multiplier", label: "Units per case (the defect's multiplier)", help: "Faulty records are recorded at this multiple of the intended quantity.", kind: "number", min: 2, max: 24, default: 12 }],
  steps: [
    { id: "inject", label: "Run the batch", help: "Records six adjustments under BATCH-S5.", at: t("10:50:00"), requires: [] },
    { id: "detect", label: "Check the batch against its manifest", help: "Compares each transaction with the intended quantity.", at: t("11:05:00"), requires: ["inject"] },
  ],
  limitations: ["The batch manifest is simulated evidence.", "No correction is recorded: atomic multi-record recovery is deferred."],
  validate: () => [],
  build: (c, steps) => {
    if (!steps.has("inject")) return sandboxBase();
    const m = num(c, "multiplier");
    return withTxns(
      sandboxBase(),
      BATCH.map((r, i) => post(`TX-S500${i + 1}`, t("10:50:00"), "adjustment", r.sku, zoneFor(r.sku), faultyRecord(r.sku) ? r.qty * m : r.qty, "BATCH-S5", { actor: "Sandbox batch job" })),
    );
  },
  expected: () => withTxns(sandboxBase(), BATCH.map((r, i) => post(`TX-S500${i + 1}`, t("10:50:00"), "adjustment", r.sku, zoneFor(r.sku), r.qty, "BATCH-S5", { actor: "Sandbox batch job" }))),
  analyze: (c, steps, current) => {
    const injected = steps.has("inject");
    const exp = batch.expected(c);
    const detected = steps.has("detect");
    const rows = BATCH.map((r, i) => {
      const posted = current.transactions.find((x) => x.id === `TX-S500${i + 1}`);
      return { ...r, id: `TX-S500${i + 1}`, posted: posted?.qty ?? null, faulty: !!posted && posted.qty !== r.qty };
    });
    const faulty = rows.filter((r) => r.faulty);
    const impact = faulty.reduce((a, r) => a + (r.posted! - r.qty), 0);
    return {
      intended: `Apply six small cycle-count adjustments to ${HUB_NAME} products under one batch, BATCH-S5.`,
      occurred: injected ? [`Six transactions TX-S5001 to TX-S5006 were made at 10:50.`, detected ? `${faulty.length} were recorded at ${num(c, "multiplier")} times the intended quantity.` : "Not yet checked against the manifest."] : ["Nothing yet. The failure is injected only when you choose to."],
      detection: !detected ? { detected: false, text: "The batch has not been checked." } : { detected: faulty.length > 0, text: `${faulty.length} of ${rows.length} transactions differ from the manifest; total impact ${impact > 0 ? "+" : ""}${impact} units.` },
      locations: rows.map((r) => ({
        label: `${r.sku} in ${zoneName(zoneFor(r.sku))}${detected ? (r.faulty ? ", faulty" : ", correct") : ""}`,
        facilityId: "rtm" as FacilityId,
        zoneId: zoneFor(r.sku),
        sku: r.sku,
        before: onHand(sandboxBase(), { sku: r.sku, zoneId: zoneFor(r.sku) }),
        afterFailure: injected ? onHand(current, { sku: r.sku, zoneId: zoneFor(r.sku) }) : null,
        expected: onHand(exp, { sku: r.sku, zoneId: zoneFor(r.sku) }),
        current: onHand(current, { sku: r.sku, zoneId: zoneFor(r.sku) }),
        physical: null,
      })),
      evidence: [
        { kind: "assumption", text: "The batch manifest (intended quantities) and the case-conversion defect are simulated." },
        ...(detected ? [{ kind: "confirmed" as const, text: `${faulty.map((r) => r.id).join(", ") || "No transaction"} differ from the manifest; ${rows.filter((r) => !r.faulty).map((r) => r.id).join(", ")} match it.` }] : [{ kind: "missing" as const, text: "No comparison with the manifest yet." }]),
        { kind: "chronological", text: "All six share a timestamp and a document; that links them as one batch, not as causes of each other." },
      ],
      options: [
        ...faulty.map((r) => ({ label: `Correct ${r.id}`, status: "unsupported" as const, reason: `Needs a reversal of ${r.posted} and a transaction of ${r.qty} together. The engine corrects duplicates only.` })),
        { label: "Correct the whole batch at once", status: "unsupported", reason: "Atomic multi-record recovery is deferred. A partial fix would leave the books half-right." },
        ...(detected && faulty.length < rows.length ? [{ label: "Leave the correct records untouched", status: "done" as const, reason: `${rows.length - faulty.length} records match the manifest and need nothing.` }] : []),
      ],
      invariants: [
        { label: "Correct records equal the manifest", pass: rows.filter((r) => !r.faulty).every((r) => r.posted === null || r.posted === r.qty) },
        { label: "No partial correction was recorded", pass: !current.transactions.some((x) => x.type === "compensation" && x.sourceRef.includes("BATCH")) },
      ],
      txnIds: rows.map((r) => r.id).filter(() => injected),
      incidentIds: [],
      objects: [...new Set(rows.map((r) => zoneFor(r.sku)))],
      tables: detected ? [{ title: "Batch BATCH-S5 against its manifest", columns: ["Transaction", "Product", "Intended", "Recorded", "Status"], rows: rows.map((r) => [r.id, r.sku, r.qty, r.posted ?? "", r.faulty ? "Faulty" : "Correct"]) }] : [],
    };
  },
};

/* ---------------------------------------------------------------- F: interrupted operation */

const ORDER: { sku: string; qty: number }[] = [
  { sku: "SKU-10432", qty: 12 },
  { sku: "SKU-88021", qty: 6 },
  { sku: "SKU-72904", qty: 20 },
  { sku: "SKU-20193", qty: 4 },
];
const lineId = (i: number) => `TX-S600${i + 1}`;

const interrupted: ScenarioDef = {
  id: "interrupted",
  name: "Interrupted business operation",
  summary: "An order's picking stops part way, leaving some lines deducted and others not.",
  context: "Order SO-S6 has four lines. Each pick deducts stock, then the order is dispatched. The picking terminal crashes after some lines, so the order is half done.",
  support: "educational",
  supportNote: "Steps are deterministic sandbox transactions, not a workflow engine. Retrying the remaining steps is implemented idempotently; reversing completed lines (cancelling the order) is not supported by the engine.",
  principle: {
    name: "Retry versus corrective transaction",
    text: "If a correct operation stopped part way, finish it, and make each step safe to repeat so a second retry does nothing. If a completed step was wrong, reverse it with a compensating step instead.",
  },
  inputs: [{ key: "completed", label: "Lines picked before the crash", help: "Out of four.", kind: "number", min: 0, max: 3, default: 2 }],
  steps: [
    { id: "inject", label: "Start picking; the terminal crashes", help: "Records the completed line deductions only.", at: t("10:30:00"), requires: [] },
    { id: "detect", label: "Check for stalled orders", help: "Flags orders open more than 30 minutes with lines missing.", at: t("11:10:00"), requires: ["inject"] },
    { id: "retry", label: "Retry the remaining steps", help: "Records only the missing lines, with stable step ids.", at: t("11:15:00"), requires: ["detect"] },
  ],
  limitations: ["No workflow engine: steps are deterministic sandbox transactions.", "Cancelling the order (reversing completed lines) is not supported by the engine."],
  validate: () => [],
  build: (c, steps) => {
    if (!steps.has("inject")) return sandboxBase();
    const k = num(c, "completed");
    const lines = ORDER.map((l, i) => ({ l, i })).filter(({ i }) => i < k || steps.has("retry"));
    return withTxns(
      sandboxBase(),
      lines.map(({ l, i }) => post(lineId(i), i < k ? t(`10:3${i}:00`) : t(`11:1${5 + i - k}:00`), "sale", l.sku, zoneFor(l.sku), -l.qty, "SO-S6", { stationId: "rtm-pak", actor: i < k ? "Sandbox picker" : "Sandbox retry" })),
    );
  },
  expected: () => withTxns(sandboxBase(), ORDER.map((l, i) => post(lineId(i), t(`10:3${i}:00`), "sale", l.sku, zoneFor(l.sku), -l.qty, "SO-S6", { stationId: "rtm-pak" }))),
  analyze: (c, steps, current) => {
    const k = num(c, "completed");
    const injected = steps.has("inject");
    const posted = ORDER.map((_, i) => current.transactions.some((x) => x.id === lineId(i)));
    const missing = ORDER.filter((_, i) => !posted[i]);
    const exp = interrupted.expected(c);
    return {
      intended: "Pick and deduct four order lines for SO-S6, then dispatch the order.",
      occurred: injected
        ? [`${k} of 4 lines were deducted before the terminal crashed.`, ...(steps.has("retry") ? [`The retry recorded the ${4 - k} missing line${4 - k === 1 ? "" : "s"}; completed lines were not recorded again.`] : [])]
        : ["Nothing yet. The failure is injected only when you choose to."],
      detection: !steps.has("detect")
        ? { detected: false, text: "Stalled orders have not been checked." }
        : { detected: true, text: `SO-S6 was open 40 minutes with ${4 - k} of 4 lines missing at 11:10.` },
      locations: ORDER.map((l, i) => ({
        label: `Line ${i + 1}: ${l.sku}, ${posted[i] ? "deducted" : "not deducted"}`,
        facilityId: "rtm" as FacilityId,
        zoneId: zoneFor(l.sku),
        sku: l.sku,
        before: onHand(sandboxBase(), { sku: l.sku, zoneId: zoneFor(l.sku) }),
        afterFailure: injected ? onHand(interrupted.build(c, new Set(["inject"])), { sku: l.sku, zoneId: zoneFor(l.sku) }) : null,
        expected: onHand(exp, { sku: l.sku, zoneId: zoneFor(l.sku) }),
        current: onHand(current, { sku: l.sku, zoneId: zoneFor(l.sku) }),
        physical: null,
      })),
      evidence: [
        { kind: "assumption", text: "The order, its lines and the crash point are simulated." },
        ...(injected ? [{ kind: "confirmed" as const, text: `Transactions exist for lines ${ORDER.map((_, i) => i + 1).filter((_, i) => posted[i]).join(", ") || "none"}.` }] : []),
        ...(missing.length && injected ? [{ kind: "missing" as const, text: `No transactions for ${missing.length} line${missing.length === 1 ? "" : "s"}; whether those goods were picked physically is unknown without a count.` }] : []),
      ],
      options: [
        steps.has("retry")
          ? { label: "Retry the remaining steps", status: "done", reason: "Only the missing lines were recorded. Retrying again would record nothing: each step has a stable id." }
          : { label: "Retry the remaining steps", status: steps.has("detect") ? "available" : "unsupported", reason: steps.has("detect") ? "Correct when the order is still wanted: finish the missing lines." : "Detect the stalled order first." },
        { label: "Cancel the order and reverse completed lines", status: "unsupported", reason: "That would reverse steps that already completed, and Rewind can only correct duplicates." },
      ],
      invariants: [
        { label: "No line was deducted twice", pass: ORDER.every((_, i) => current.transactions.filter((x) => x.id === lineId(i)).length <= 1) },
        ...(steps.has("retry") ? [{ label: "After the retry, every line is deducted exactly once", pass: posted.every(Boolean) }] : []),
      ],
      txnIds: ORDER.map((_, i) => lineId(i)).filter((_, i) => posted[i]),
      incidentIds: [],
      objects: [...new Set(ORDER.map((l) => zoneFor(l.sku)))],
      tables: [],
    };
  },
};

/* ---------------------------------------------------------------- catalog */

export const SCENARIOS: Record<ScenarioId, ScenarioDef> = { duplicate, transfer, concurrent, "late-event": lateEvent, batch, interrupted };

export const defaultConfig = (def: ScenarioDef): Config => Object.fromEntries(def.inputs.map((i) => [i.key, i.default]));

/** Validates untrusted configuration: known keys, numbers in range, known choices, then scenario rules. */
export function parseConfig(def: ScenarioDef, raw: unknown): { ok: true; config: Config } | { ok: false; errors: string[] } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, errors: ["Configuration must be an object."] };
  const r = raw as Record<string, unknown>;
  const errors: string[] = [];
  const config: Config = {};
  for (const k of Object.keys(r)) if (!def.inputs.some((i) => i.key === k)) errors.push(`Unknown setting ${k.slice(0, 20)}.`);
  for (const i of def.inputs) {
    const v = r[i.key] ?? i.default;
    if (i.kind === "number") {
      const n = typeof v === "number" ? v : typeof v === "string" && /^-?\d{1,6}$/.test(v) ? Number(v) : NaN;
      if (!Number.isInteger(n) || n < i.min! || n > i.max!) errors.push(`${i.label} must be a whole number from ${i.min} to ${i.max}.`);
      else config[i.key] = n;
    } else {
      if (typeof v !== "string" || !i.options!.some((o) => o.value === v)) errors.push(`${i.label} must be one of the listed options.`);
      else config[i.key] = v;
    }
  }
  if (errors.length) return { ok: false, errors };
  const extra = def.validate(config);
  return extra.length ? { ok: false, errors: extra } : { ok: true, config };
}

/** Steps in their canonical order, keeping only known steps whose requirements are met. */
export function validSteps(def: ScenarioDef, steps: readonly string[]): string[] | null {
  const set = new Set(steps);
  if (set.size !== steps.length) return null;
  for (const s of steps) if (!def.steps.some((d) => d.id === s)) return null;
  for (const s of def.steps) if (set.has(s.id) && !s.requires.every((r) => set.has(r))) return null;
  return def.steps.map((s) => s.id).filter((id) => set.has(id));
}

// The one incident every landing concept tells, derived from the seeded model. Nothing here is typed
// in by hand: figures, times and ids come from the same engine the application uses.

import { createDemoState, SCENARIO_INCIDENT_ID } from "../rewind/model/fixtures.ts";
import { applyRecovery, getTxn, onHand, previewRecovery } from "../rewind/model/engine.ts";
import { shelfComparison } from "../rewind/plain/incident-summary.ts";
import { areaNameById, productNameOf, transactionTypeLabel } from "../rewind/plain/labels.ts";
import type { Transaction } from "../rewind/model/types.ts";

export interface StoryEntry {
  id: string;
  /** Recorded time of day, UTC. */
  time: string;
  label: string;
  qty: number;
  /** "repeat" is the entry recorded twice by mistake. */
  kind: "normal" | "first" | "repeat";
  /** Units the records show once this entry is in. */
  records: number;
  /** Units on the shelf at that moment: the same, leaving the repeated entry out. */
  shelf: number;
}

function build() {
  const state = createDemoState();
  const preview = previewRecovery(state, SCENARIO_INCIDENT_ID);
  const compared = shelfComparison(state, SCENARIO_INCIDENT_ID);
  if (!compared) throw new Error("The landing story needs a count that supports the diagnosis");
  const { duplicate, incident, before, after } = preview;
  const original = getTxn(state, incident.originalTxnId);
  const { sku, zoneId } = duplicate;
  const day = duplicate.at.slice(0, 10);
  const records = (t: Transaction) => onHand(state, { sku, zoneId, at: t.at });
  const entries: StoryEntry[] = state.transactions
    .filter((t) => t.sku === sku && t.zoneId === zoneId && t.at.startsWith(day))
    .map((t) => ({
      id: t.id,
      time: t.at.slice(11, 19),
      label: transactionTypeLabel(t.type),
      qty: t.qty,
      kind: t.id === duplicate.id ? "repeat" : t.id === original.id ? "first" : "normal",
      records: records(t),
      shelf: records(t) - (t.at >= duplicate.at ? duplicate.qty : 0),
    }));
  const first = entries[0]!;
  return {
    state,
    fixedState: applyRecovery(state, SCENARIO_INCIDENT_ID),
    preview,
    incidentId: SCENARIO_INCIDENT_ID,
    zoneId,
    sku,
    product: productNameOf(sku),
    area: areaNameById(state, zoneId),
    facility: state.facilities.find((f) => f.id === duplicate.facilityId)!.name,
    /** Units before the day's first entry. */
    opening: first.records - first.qty,
    entries,
    repeated: Math.abs(duplicate.qty),
    secondsApart: Math.round((Date.parse(duplicate.at) - Date.parse(original.at)) / 1000),
    recordedWrong: before,
    recordedRight: after,
    shelf: compared.counted,
    countTime: state.counts.filter((c) => c.zoneId === zoneId).at(-1)!.at.slice(11, 16),
  };
}

let cached: ReturnType<typeof build> | null = null;
export function landingStory() {
  return (cached ??= build());
}

/** One sentence for each of the film's three shots: what happened, what is wrong, how it is fixed. */
export function filmSentences(): readonly [string, string, string] {
  const s = landingStory();
  return [
    `One removal of ${s.repeated} ${s.product.toLowerCase()}s was recorded twice, ${s.secondsApart} seconds apart.`,
    `The records say ${s.recordedWrong} beams, but the shelf in ${s.area} holds ${s.shelf}.`,
    `Rewind adds one correction, so they match again and nothing is deleted.`,
  ];
}

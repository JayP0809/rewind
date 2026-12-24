// Where the Time Machine starts. Pure, so the rule can be tested without a browser.
// With nothing chosen in the link (no boundary, comparison, filter or incident) an open incident is the starting
// point; any explicit choice is kept as given, and with no open incident the latest state shows.

import { incidentStatus } from "../../rewind/model/engine.ts";
import type { OperationalState } from "../../rewind/model/types.ts";
import type { TimeMachineParams } from "../../rewind/session/params.ts";

export function startingParams(given: TimeMachineParams, state: OperationalState): TimeMachineParams {
  let initial = given;
  const nothingChosen = !initial.incident && !initial.at && !initial.vs && !initial.scope.facility && !initial.scope.zone && !initial.scope.sku;
  const open = nothingChosen ? state.incidents.find((i) => incidentStatus(state, i) === "open") : undefined;
  if (open) initial = { ...initial, incident: open.id };
  // A sandbox incident link is checked by format on the server and expanded here against the sandbox ledger.
  const linked = initial.incident && !initial.at ? state.incidents.find((x) => x.id === initial.incident) : undefined;
  if (linked) {
    return {
      ...initial,
      at: `after:${linked.duplicateTxnId}`,
      vs: `before:${linked.duplicateTxnId}`,
      scope: { facility: linked.facilityId, zone: state.zones.find((z) => z.id === linked.zoneId)?.code ?? null, sku: linked.sku },
    };
  }
  if (initial.incident && !state.incidents.some((x) => x.id === initial.incident)) return { ...initial, incident: null };
  return initial;
}

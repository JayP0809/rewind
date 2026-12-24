// Shared activity inputs for every view that mounts the warehouse scene.
// Ambient plans never reference business events; event clips are derived
// from recorded ledger transactions and only illustrate them.

import { ambientPlans, eventClips, type ActorPlan, type EventClip } from "@/rewind/activity/activity";
import type { OperationalState } from "@/rewind/model/types";

export const DELIVERY_CLIP = "delivery:TX-88190";
export const DISPATCH_CLIP = "dispatch:TX-88219";

const AMBIENT = ambientPlans();
const cache = new WeakMap<OperationalState, { ambient: ActorPlan[]; clips: EventClip[] }>();

/** Ambient plans plus the clips the given ledger can support (missing transactions yield no clip). */
export function activityFor(state: OperationalState): { ambient: ActorPlan[]; clips: EventClip[] } {
  const hit = cache.get(state);
  if (hit) return hit;
  const out = { ambient: AMBIENT, clips: eventClips(state) };
  cache.set(state, out);
  return out;
}

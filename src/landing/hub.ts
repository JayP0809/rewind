// The warehouse the concepts show, before and after the fix, derived once from the shared model.

import { BASE_STATE } from "@/rewind/session/session";
import { zoneSummaries } from "@/rewind/model/engine";
import { allObjects, locationFill, slotSpans } from "@/rewind/spatial/objects";
import { activityFor } from "@/views/shared/activity";
import type { OperationalState } from "@/rewind/model/types";
import { landingStory } from "./story";

function build() {
  const story = landingStory();
  const facilityId = story.preview.duplicate.facilityId;
  const facility = story.state.facilities.find((f) => f.id === facilityId)!;
  const zones = story.state.zones.filter((z) => z.facilityId === facilityId);
  const slotting = slotSpans(zones);
  const activity = activityFor(story.state);
  const view = (state: OperationalState) => {
    const summaries = zoneSummaries(state, facilityId, state.now.slice(0, 10));
    const stock = summaries.filter((s) => s.zone.holdsStock);
    const capacity = Math.max(...stock.map((s) => s.units)) * 1.35;
    return {
      summaries,
      fill: Object.fromEntries(stock.map((s) => [s.zone.id, s.units / capacity])),
      locationFill: locationFill(state, undefined, BASE_STATE),
    };
  };
  return {
    facility,
    zones,
    slotting,
    activity,
    objects: allObjects(zones, activity.clips),
    /** The same objects without the event trailers, for views with no activity. */
    stillObjects: allObjects(zones, []),
    incidentSpanId: slotting.find((s) => s.zoneId === story.zoneId && s.sku === story.sku)?.id ?? null,
    before: view(story.state),
    after: view(story.fixedState),
  };
}

let cached: ReturnType<typeof build> | null = null;
export function landingHub() {
  return (cached ??= build());
}

import type { ZoneKind } from "@/rewind/model/types";

// Plain-language descriptions of what each area does. Descriptive copy, not data.
export const ZONE_PURPOSE: Record<string, string> = {
  "rtm-rcv": "Where deliveries arrive. Trucks are unloaded here and each delivery is recorded against its purchase order.",
  "rtm-sto-a": "Shelving for slower-moving stock held in bulk. New deliveries are put away here.",
  "rtm-sto-b": "Shelving that holds the Steel Pallet Rack Beams (SKU-20193). This is where the example incident happened.",
  "rtm-pck": "Where workers pick items for orders. Refilled from bulk storage for same-day orders.",
  "rtm-pak": "Where orders are packed, labelled and weighed before they leave.",
  "rtm-dsp": "Where packed orders are loaded onto trucks and sales are confirmed.",
};

export const TOUR_ORDER = ["rtm-rcv", "rtm-sto-a", "rtm-sto-b", "rtm-pck", "rtm-pak", "rtm-dsp"];

export const KIND_LABEL: Record<ZoneKind, string> = {
  receiving: "Work area",
  storage: "Storage area",
  picking: "Storage area",
  packing: "Work area",
  dispatch: "Work area",
};

import { test } from "node:test";
import assert from "node:assert/strict";
import { createDemoState, SCENARIO_INCIDENT_ID } from "../model/fixtures.ts";
import { onHand } from "../model/engine.ts";
import { INITIAL_SESSION, materialize, sessionReducer } from "../session/session.ts";
import {
  FOOTPRINT,
  INTERIOR,
  SITE,
  ROAD,
  dockPositions,
  inside,
  interiorObstacles,
  segmentClear,
} from "../spatial/layout.ts";
import {
  INITIAL_ACTIVITY,
  activityReducer,
  ambientPlans,
  ambientTime,
  clipTime,
  deliveryClip,
  dispatchClip,
  eventClips,
  planDuration,
  sampleActor,
  type ActorPlan,
} from "./activity.ts";

const state = createDemoState();
const zones = state.zones.filter((z) => z.facilityId === "rtm");
const docks = dockPositions(zones);

function routeClear(plan: ActorPlan, clearance: number): string[] {
  const rects = interiorObstacles(zones, docks, clearance).map((o) => o.rect);
  const pts = plan.loop ? [...plan.route, plan.route[0]!] : plan.route;
  const errors: string[] = [];
  for (const p of pts) if (!inside(p, INTERIOR)) errors.push(`${plan.id} waypoint ${p.x},${p.z} outside the walls`);
  for (let i = 1; i < pts.length; i++) {
    if (!segmentClear(pts[i - 1]!, pts[i]!, rects)) errors.push(`${plan.id} segment ${i} hits an obstacle`);
  }
  return errors;
}

test("every interior route avoids racks, guards, conveyor, benches, stacks and walls", () => {
  const interior = [...ambientPlans(), ...eventClips(state).flatMap((c) => c.actors)].filter((p) => p.kind !== "truck");
  assert.ok(interior.length >= 10);
  const errors = interior.flatMap((p) => routeClear(p, p.kind === "worker" ? 0.35 : 0.7));
  assert.deepEqual(errors, []);
});

test("truck routes stay outside the building until they reach their dock", () => {
  for (const clip of eventClips(state)) {
    for (const truck of clip.actors.filter((a) => a.kind === "truck")) {
      for (let t = 0; t <= planDuration(truck); t += 0.25) {
        const s = sampleActor(truck, t);
        assert.ok(!inside(s, FOOTPRINT), `${truck.id} inside the building at ${t}s`);
        assert.ok(inside(s, SITE) || inside(s, ROAD) || s.z <= SITE.z0, `${truck.id} off site at ${t}s`);
      }
    }
  }
});

test("sampling is deterministic, time based and faces the direction of travel", () => {
  const plan = ambientPlans().find((p) => p.id === "w-storage-a")!;
  assert.deepEqual(sampleActor(plan, 12.5), sampleActor(plan, 12.5));
  const a = sampleActor(plan, 3);
  assert.equal(a.moving, true);
  assert.ok(Math.abs(Math.sin(a.heading) - 1) < 0.05, "walking east faces east");
  const d = planDuration(plan);
  assert.deepEqual(sampleActor(plan, 3), sampleActor(plan, 3 + d), "loops repeat exactly");
});

test("turns are eased, never instant", () => {
  const plan = ambientPlans().find((p) => p.id === "w-dispatch")!;
  let prev = sampleActor(plan, 0).heading;
  for (let t = 0.05; t < planDuration(plan); t += 0.05) {
    const h = sampleActor(plan, t).heading;
    const delta = Math.abs(Math.atan2(Math.sin(h - prev), Math.cos(h - prev)));
    assert.ok(delta < 0.35, `heading jumped ${delta.toFixed(2)} rad at ${t.toFixed(2)}s`);
    prev = h;
  }
});

test("vehicles turn smoothly and reverse where real ones would", () => {
  const vehicles = [...eventClips(state).flatMap((c) => c.actors), ...ambientPlans()].filter((p) => p.kind !== "worker");
  for (const plan of vehicles) {
    let prev = sampleActor(plan, 0).heading;
    for (let t = 0.05; t < planDuration(plan); t += 0.05) {
      const h = sampleActor(plan, t).heading;
      const delta = Math.abs(Math.atan2(Math.sin(h - prev), Math.cos(h - prev)));
      assert.ok(delta < 0.35, `${plan.id} heading jumped ${delta.toFixed(2)} rad at ${t.toFixed(2)}s`);
      prev = h;
    }
  }
  const truck = deliveryClip(state, "TX-88190")!.actors[0]!;
  const samples = Array.from({ length: Math.ceil(planDuration(truck) * 4) }, (_, i) => sampleActor(truck, i / 4));
  assert.ok(samples.some((s) => s.reversing), "the delivery trailer reverses onto the dock");
  const forklift = ambientPlans().find((p) => p.kind === "forklift")!;
  assert.ok(Array.from({ length: 400 }, (_, i) => sampleActor(forklift, i / 4)).some((s) => s.reversing), "forklifts back out of dead-end aisles");
});

test("the received pallet waits on the dock until the forklift lifts it", () => {
  const clip = deliveryClip(state, "TX-88190")!;
  const [pallet] = clip.props;
  assert.ok(pallet);
  assert.ok(pallet.from < clip.keyTime && clip.keyTime < pallet.to, "key moment shows the staged pallet");
  const fl = clip.actors.find((a) => a.kind === "forklift")!;
  const at = (t: number) => sampleActor(fl, t - (fl.delay ?? 0));
  assert.equal(at(pallet.to - 0.05).carry, false, "never two pallets at once");
  assert.equal(at(pallet.to + 0.05).carry, true, "the forklift takes it the moment the dock pallet goes");
  assert.equal(at(pallet.from).carry, false);
  // The trailer is docked when the pallet appears.
  const truck = sampleActor(clip.actors[0]!, pallet.from);
  assert.equal(truck.moving, false);
});

test("a fresh activity state is in motion and advances with each rendered frame", () => {
  // Regression: a hidden preview pane that suspends animation
  // frames looked like a stuck clock. Initialization itself must start playing.
  assert.equal(INITIAL_ACTIVITY.playing, true);
  assert.equal(INITIAL_ACTIVITY.ambient, true);
  assert.equal(INITIAL_ACTIVITY.reducedMotion, false);
  let s = activityReducer(INITIAL_ACTIVITY, { type: "setReducedMotion", on: false });
  s = activityReducer(s, { type: "tick", dt: 0 }); // first frame has no elapsed time
  assert.equal(s.clock, 0);
  for (let i = 0; i < 60; i++) s = activityReducer(s, { type: "tick", dt: 1 / 60 });
  assert.ok(Math.abs(s.clock - 1) < 1e-9, "sixty frames at 60 Hz advance one second");
  assert.equal(ambientTime(s), s.clock);
  // Without frames (suspended page) the clock waits instead of jumping ahead.
  assert.equal(activityReducer(s, { type: "tick", dt: 6 }).clock - s.clock, 0.25);
});

test("pause freezes the clock; resume continues from the same time", () => {
  let s = activityReducer(INITIAL_ACTIVITY, { type: "tick", dt: 0.1 });
  s = activityReducer(s, { type: "pause" });
  const frozen = s.clock;
  for (let i = 0; i < 20; i++) s = activityReducer(s, { type: "tick", dt: 0.1 });
  assert.equal(s.clock, frozen);
  s = activityReducer(s, { type: "play" });
  s = activityReducer(s, { type: "tick", dt: 0.1 });
  assert.ok(Math.abs(s.clock - (frozen + 0.1)) < 1e-9);
  // Tab-switch spikes are clamped.
  assert.ok(activityReducer(s, { type: "tick", dt: 30 }).clock - s.clock <= 0.25);
});

test("replaying a clip restarts it and never duplicates it", () => {
  const clip = deliveryClip(state, "TX-88190")!;
  let s = activityReducer(INITIAL_ACTIVITY, { type: "replay", clipId: clip.id });
  s = activityReducer(s, { type: "tick", dt: 0.2 });
  s = activityReducer(s, { type: "replay", clipId: clip.id });
  s = activityReducer(s, { type: "replay", clipId: clip.id });
  assert.deepEqual(Object.keys(s.clips), [clip.id]);
  assert.equal(clipTime(s, clip), 0);
  s = activityReducer(s, { type: "stop" });
  assert.equal(clipTime(s, clip), null);
});

test("event clips reference real ledger transactions of the right type", () => {
  const clips = eventClips(state);
  assert.deepEqual(clips.map((c) => c.id), ["delivery:TX-88190", "dispatch:TX-88219"]);
  for (const c of clips) {
    const txn = state.transactions.find((t) => t.id === c.eventId)!;
    assert.ok(txn);
    assert.ok(c.actors.every((a) => a.category === "event" && a.eventId === c.eventId));
  }
  assert.equal(deliveryClip(state, "TX-88219"), null, "a sale cannot drive a delivery clip");
  assert.equal(dispatchClip(state, "TX-88190"), null, "a receipt cannot drive a dispatch clip");
  assert.equal(deliveryClip(state, "TX-NOPE"), null);
  assert.ok(ambientPlans().every((p) => p.category === "ambient" && p.eventId === undefined));
});

test("activity never changes the ledger or the session", () => {
  const snapshot = JSON.stringify(state.transactions);
  const before = onHand(state, { zoneId: "rtm-sto-b" });
  let s = INITIAL_ACTIVITY;
  for (const clip of eventClips(state)) {
    s = activityReducer(s, { type: "replay", clipId: clip.id });
    for (let i = 0; i < 400; i++) s = activityReducer(s, { type: "tick", dt: 0.1 });
    for (const a of clip.actors) sampleActor(a, clipTime(s, clip)!);
  }
  for (const p of ambientPlans()) sampleActor(p, 123);
  assert.equal(JSON.stringify(state.transactions), snapshot);
  assert.equal(onHand(state, { zoneId: "rtm-sto-b" }), before);
  // Recovery still appends exactly one compensation, independent of animation.
  let session = sessionReducer(INITIAL_SESSION, { type: "preview", incidentId: SCENARIO_INCIDENT_ID });
  session = sessionReducer(session, { type: "approve", incidentId: SCENARIO_INCIDENT_ID });
  assert.equal(materialize(session.data).transactions.length, state.transactions.length + 1);
});

test("reduced motion shows a still key moment and freezes ambient actors", () => {
  const clip = deliveryClip(state, "TX-88190")!;
  let s = activityReducer(INITIAL_ACTIVITY, { type: "setReducedMotion", on: true });
  s = activityReducer(s, { type: "replay", clipId: clip.id });
  for (let i = 0; i < 50; i++) s = activityReducer(s, { type: "tick", dt: 0.1 });
  assert.equal(s.clock, 0, "clock does not run");
  assert.equal(clipTime(s, clip), clip.keyTime);
  assert.equal(ambientTime(s), 0);
  const truck = sampleActor(clip.actors[0]!, clip.keyTime);
  assert.ok(Math.abs(truck.x - (docks.find((d) => d.id === "D3")!.x - 0.6)) < 0.01, "key moment shows the trailer at its dock");
});

test("ambient can be switched off and reset restores the initial activity state", () => {
  let s = activityReducer(INITIAL_ACTIVITY, { type: "setAmbient", on: false });
  assert.equal(ambientTime(s), null);
  s = activityReducer(s, { type: "replay", clipId: "delivery:TX-88190" });
  s = activityReducer(s, { type: "reset" });
  assert.deepEqual(s, INITIAL_ACTIVITY);
});

test("the forklift carries the delivered pallet from the dock to aisle B and releases it at the rack", () => {
  const fl = deliveryClip(state, "TX-88190")!.actors.find((a) => a.kind === "forklift")!;
  const samples = Array.from({ length: Math.ceil(planDuration(fl) * 4) }, (_, i) => sampleActor(fl, i / 4));
  assert.equal(samples[0]!.carry, false);
  assert.ok(samples.some((s) => s.carry && s.moving), "carries while moving");
  const lift = samples.find((s) => s.forks > 1.5)!;
  assert.ok(lift && lift.carry, "pallet is on the forks while they rise");
  assert.equal(samples[samples.length - 1]!.carry, false);
});

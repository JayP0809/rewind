// Operational activity model. Pure and framework-free.
//
// Two categories, never mixed:
// - ambient: visual realism only (workers walking, conveyor flow, an empty
//   forklift repositioning). It never reads or writes inventory, never creates
//   transactions or incidents, and can be paused or switched off.
// - event: a visual clip derived from one recorded ledger transaction (by id).
//   Playing or replaying a clip never posts anything; the ledger stays the
//   source of truth and the clip is only its illustration.
//
// Everything is a function of elapsed activity time in seconds, so motion is
// independent of frame rate and replays are deterministic.

import { dockPositions, truckRoute, type Point } from "../spatial/layout.ts";
import type { OperationalState, Transaction, Zone } from "../model/types.ts";

export type ActorKind = "worker" | "forklift" | "truck" | "palletMover";
export type ActivityCategory = "ambient" | "event";
export type Pose = "walk" | "work" | "inspect" | "drive" | "lift" | "idle";

export interface Waypoint extends Point {
  /** Seconds spent at this waypoint before leaving it. */
  dwell?: number;
  /** Pose while dwelling here. */
  pose?: Pose;
  /** Heading (radians, Y rotation of local +z) to face while dwelling. */
  face?: number;
  /** The segment leaving this waypoint is driven in reverse. */
  reverse?: boolean;
  /** Fork height (m) while dwelling here (forklifts). */
  forks?: number;
  /** Carrying a pallet from this waypoint onward. */
  carry?: boolean;
}

export interface ActorPlan {
  id: string;
  kind: ActorKind;
  role: string;
  category: ActivityCategory;
  /** Ledger transaction this actor illustrates (event actors only). */
  eventId?: string;
  route: Waypoint[];
  /** Meters per second while moving. */
  speed: number;
  loop: boolean;
  /** Seconds after clip start before this actor appears (event actors). */
  delay?: number;
  /** Event actors: visible while their clip is idle (parked context). */
  idleVisible?: boolean;
}

export interface ActorSample {
  x: number;
  z: number;
  heading: number;
  pose: Pose;
  moving: boolean;
  forks: number;
  carry: boolean;
  /** Walk cycle phase in radians (workers). */
  phase: number;
  /** Moving backward along the route (trucks docking, forklifts leaving an aisle). */
  reversing: boolean;
  done: boolean;
}

interface Leg {
  from: Waypoint;
  to: Waypoint;
  dwellStart: number;
  moveStart: number;
  end: number;
}

// Plans are immutable once built, so their timing tables are cached.
const legCache = new WeakMap<ActorPlan, { list: Leg[]; total: number }>();

function legs(plan: ActorPlan): { list: Leg[]; total: number } {
  const hit = legCache.get(plan);
  if (hit) return hit;
  const out = buildLegs(plan);
  legCache.set(plan, out);
  return out;
}

function buildLegs(plan: ActorPlan): { list: Leg[]; total: number } {
  const pts = plan.loop ? [...plan.route, plan.route[0]!] : plan.route;
  const list: Leg[] = [];
  let t = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const from = pts[i]!;
    const to = pts[i + 1]!;
    const dwellStart = t;
    const moveStart = t + (from.dwell ?? 0);
    const end = moveStart + Math.hypot(to.x - from.x, to.z - from.z) / plan.speed;
    list.push({ from, to, dwellStart, moveStart, end });
    t = end;
  }
  if (!plan.loop) {
    const last = pts[pts.length - 1]!;
    list.push({ from: last, to: last, dwellStart: t, moveStart: t + (last.dwell ?? 0), end: t + (last.dwell ?? 0) });
    t += last.dwell ?? 0;
  }
  return { list, total: t };
}

/** Seconds after the plan starts at which the actor reaches waypoint `index` (before any dwell there). */
export function arrivalTime(plan: ActorPlan, index: number): number {
  return legs(plan).list[index]?.dwellStart ?? planDuration(plan);
}

export function planDuration(plan: ActorPlan): number {
  return legs(plan).total;
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const lerpAngle = (a: number, b: number, k: number) => a + wrap(b - a) * k;
const TURN = 0.6;

function travelHeading(leg: Leg): number {
  const h = Math.atan2(leg.to.x - leg.from.x, leg.to.z - leg.from.z);
  return leg.from.reverse ? wrap(h + Math.PI) : h;
}

/** Position, heading and pose of an actor at time t (seconds since it started). */
export function sampleActor(plan: ActorPlan, t: number): ActorSample {
  const { list, total } = legs(plan);
  const first = list[0]!;
  let time = plan.loop ? ((t % total) + total) % total : Math.min(Math.max(t, 0), total);
  const done = !plan.loop && t >= total;
  if (done) time = total;
  let i = list.findIndex((l) => time <= l.end);
  if (i < 0) i = list.length - 1;
  const leg = list[i]!;
  const prev = list[(i - 1 + list.length) % list.length]!;
  const arriveHeading = i === 0 && !plan.loop ? travelHeading(first) : travelHeading(prev);
  const restHeading = leg.from.face ?? arriveHeading;
  // Carry state on arrival is whatever the previous waypoints left; a waypoint
  // with carry: true picks up while dwelling, carry: false drops after dwelling.
  const arriving = list.slice(0, i).reduce((c, l) => l.from.carry ?? c, false);
  const leaving = leg.from.carry ?? arriving;
  // A pickup or drop happens halfway through the dwell at that waypoint.
  const half = leg.dwellStart + (leg.moveStart - leg.dwellStart) / 2;
  const dwellCarry = leaving !== arriving && time >= half ? leaving : arriving;
  const base = { forks: leg.from.forks ?? (dwellCarry ? 0.15 : 0.05), carry: dwellCarry };
  if (time < leg.moveStart || leg.moveStart === leg.end) {
    // Dwelling: ease from the arrival heading toward the requested facing.
    // Turn time never exceeds the dwell, so the heading is continuous when moving off.
    const dwell = leg.moveStart - leg.dwellStart;
    const k = dwell <= 0 ? 1 : Math.min(1, (time - leg.dwellStart) / Math.min(TURN, dwell));
    return {
      x: leg.from.x,
      z: leg.from.z,
      heading: lerpAngle(arriveHeading, restHeading, k),
      pose: leg.from.pose ?? "idle",
      moving: false,
      phase: 0,
      reversing: false,
      done,
      ...base,
    };
  }
  const span = leg.end - leg.moveStart;
  const k = span <= 0 ? 1 : (time - leg.moveStart) / span;
  // Short legs (curves) finish their turn within the leg, so headings stay continuous.
  const heading = lerpAngle(restHeading, travelHeading(leg), Math.min(1, (time - leg.moveStart) / Math.min(TURN, span)));
  const dist = Math.hypot(leg.to.x - leg.from.x, leg.to.z - leg.from.z) * k;
  return {
    x: leg.from.x + (leg.to.x - leg.from.x) * k,
    z: leg.from.z + (leg.to.z - leg.from.z) * k,
    heading,
    pose: plan.kind === "worker" ? "walk" : "drive",
    moving: true,
    // 1.4 m per stride cycle keeps the legs in step with the ground speed.
    phase: (dist / 1.4) * Math.PI * 2,
    reversing: !!leg.from.reverse,
    done,
    forks: leaving ? 0.15 : 0.05,
    carry: leaving,
  };
}

/* ---------- plans built from the shared layout ---------- */

/**
 * Replaces the corner `c` between `a` and `b` with a smooth curve of the given
 * radius (quadratic Bezier through the corner), so vehicles turn on an arc
 * instead of pivoting on the spot. Every point inherits the corner's flags.
 */
export function rounded(a: Point, c: Waypoint, b: Point, radius: number, steps = 6): Waypoint[] {
  const l1 = Math.hypot(c.x - a.x, c.z - a.z);
  const l2 = Math.hypot(b.x - c.x, b.z - c.z);
  const r = Math.min(radius, l1, l2);
  const p0 = { x: c.x - ((c.x - a.x) / l1) * r, z: c.z - ((c.z - a.z) / l1) * r };
  const p1 = { x: c.x + ((b.x - c.x) / l2) * r, z: c.z + ((b.z - c.z) / l2) * r };
  const out: Waypoint[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const pt = { x: u * u * p0.x + 2 * u * t * c.x + t * t * p1.x, z: u * u * p0.z + 2 * u * t * c.z + t * t * p1.z };
    // Skip a zero-length first point when the curve starts exactly at `a`.
    if (i === 0 && Math.hypot(pt.x - a.x, pt.z - a.z) < 1e-6) continue;
    out.push({ ...c, ...pt, dwell: undefined, face: undefined, pose: undefined });
  }
  return out;
}

const N = Math.PI; // facing -z (north)
const S = 0;
const E = Math.PI / 2;
const W = -Math.PI / 2;

/** Ambient actors: realism only, never business events. */
export function ambientPlans(): ActorPlan[] {
  const worker = (id: string, role: string, route: Waypoint[]): ActorPlan => ({ id, kind: "worker", role, category: "ambient", route, speed: 1.2, loop: true });
  return [
    // South half of receiving, clear of the delivery clip's dock and forklift lane.
    worker("w-receiving", "Receiving", [
      { x: -22.6, z: 6.6, dwell: 6, pose: "work", face: W },
      { x: -18.6, z: 6.6, dwell: 2, pose: "inspect", face: E },
      { x: -18.6, z: 10.4, dwell: 4, pose: "inspect", face: W },
      { x: -22.6, z: 10.4, dwell: 3, pose: "work", face: W },
    ]),
    worker("w-storage-a", "Storage", [
      { x: -15.6, z: -7.5, dwell: 2 },
      { x: -4, z: -7.5, dwell: 5, pose: "inspect", face: N },
      { x: 0.8, z: -7.5, dwell: 4, pose: "inspect", face: S },
    ]),
    worker("w-storage-b", "Storage", [
      { x: -12, z: 10.8, dwell: 4, pose: "inspect", face: S },
      { x: 0.4, z: 10.8, dwell: 5, pose: "inspect", face: N },
    ]),
    worker("w-picker", "Picking", [
      { x: 5.8, z: 0, dwell: 4, pose: "work", face: S },
      { x: 8.6, z: 0, dwell: 4, pose: "work", face: N },
      { x: 10.9, z: 0, dwell: 4, pose: "work", face: S },
    ]),
    worker("w-packer-1", "Packing", [
      { x: 16.9, z: -10.4, dwell: 9, pose: "work", face: N },
      { x: 15.7, z: -10.4, dwell: 2, pose: "work", face: W },
    ]),
    worker("w-packer-2", "Packing", [
      { x: 21.5, z: -6.3, dwell: 8, pose: "work", face: N },
      { x: 15.7, z: -6.3, dwell: 2, pose: "work", face: W },
    ]),
    worker("w-dispatch", "Dispatch", [
      { x: 16.2, z: 12.2, dwell: 4, pose: "work", face: W },
      { x: 22.4, z: 11.6, dwell: 4, pose: "inspect", face: E },
    ]),
    worker("w-walkway", "Supervisor", [
      { x: -14.5, z: -13.9, dwell: 3, pose: "inspect", face: S },
      { x: 22.4, z: -13.9, dwell: 3, pose: "inspect", face: S },
    ]),
    {
      id: "f-ambient",
      kind: "forklift",
      role: "Forklift repositioning (empty)",
      category: "ambient",
      speed: 2.2,
      loop: true,
      // Cross aisle at x 3.7, into storage aisle A (z -10.8) and B (z 7.5),
      // reversing out of each dead-end aisle. Lanes no worker uses.
      route: [
        { x: 3.7, z: -10.8 },
        { x: -12.5, z: -10.8, dwell: 2.5, reverse: true },
        { x: 3.7, z: -10.8 },
        { x: 3.7, z: 7.5 },
        { x: -12.5, z: 7.5, dwell: 2.5, reverse: true },
        { x: 3.7, z: 7.5 },
      ],
    },
  ];
}

/** Static context equipment (does not move). */
export const PARKED = {
  palletMover: { x: 19.2, z: 2.2, heading: E },
};

/* ---------- event clips derived from ledger transactions ---------- */

export interface EventClip {
  id: string;
  eventId: string;
  kind: "delivery" | "dispatch";
  title: string;
  actors: ActorPlan[];
  /** Total clip length in seconds. */
  duration: number;
  /** Representative moment shown when motion is reduced. */
  keyTime: number;
  /** Loads that sit still for part of the clip (clip seconds from..to). */
  props: StagedLoad[];
}

export interface StagedLoad {
  id: string;
  x: number;
  z: number;
  from: number;
  to: number;
}

function isRtm(t: Transaction | undefined, type: Transaction["type"], station: string): t is Transaction {
  return !!t && t.type === type && t.facilityId === "rtm" && t.stationId === station;
}

export function deliveryClip(state: OperationalState, txnId: string): EventClip | null {
  const txn = state.transactions.find((t) => t.id === txnId);
  if (!isRtm(txn, "receipt", "rtm-rcv")) return null;
  const zones = state.zones.filter((z) => z.facilityId === "rtm");
  const rcv = zones.find((z) => z.kind === "receiving")!;
  const dock = dockPositions(zones).filter((d) => d.zoneId === rcv.id).reduce((a, b) => (Math.abs(b.z - rcv.rect.z) < Math.abs(a.z - rcv.rect.z) ? b : a));
  const [road, laneTurn] = truckRoute(dock);
  const docked = { x: dock.x + dock.outward.x * 0.6, z: dock.z };
  // Pull past the dock line in the yard, then reverse on an arc onto the dock.
  const pullPast: Waypoint = { x: laneTurn!.x, z: dock.z + 8, dwell: 1.2, reverse: true };
  const swing: Waypoint = { x: laneTurn!.x, z: dock.z, reverse: true };
  const exitTurn: Waypoint = { x: laneTurn!.x, z: dock.z };
  // Enter from the public road just short of the gate, so the clip reaches the dock quickly.
  const entry = { x: road!.x + (laneTurn!.x - road!.x) * 0.55, z: road!.z };
  const truckRouteIn: Waypoint[] = [entry, ...rounded(entry, laneTurn!, pullPast, 7), pullPast, ...rounded(pullPast, swing, docked, 8)];
  const dockedIndex = truckRouteIn.length;
  const truck: ActorPlan = {
    id: `${txn.id}:truck`,
    kind: "truck",
    role: `Supplier trailer for ${txn.sourceRef}`,
    category: "event",
    eventId: txn.id,
    speed: 6,
    loop: false,
    route: [
      ...truckRouteIn,
      { ...docked, dwell: 9, pose: "work" },
      ...rounded(docked, exitTurn, laneTurn!, 8),
      ...rounded(exitTurn, laneTurn!, road!, 7),
      road!,
    ],
  };
  const truckDocked = arrivalTime(truck, dockedIndex);
  const pallet = { x: dock.x - dock.outward.x * 2.4, z: dock.z - 0.9 };
  const forklift: ActorPlan = {
    id: `${txn.id}:forklift`,
    kind: "forklift",
    role: `Putaway of ${txn.sourceRef} into ${txn.zoneId}`,
    category: "event",
    eventId: txn.id,
    speed: 2.2,
    loop: false,
    delay: Math.round(truckDocked + 1.5),
    idleVisible: true,
    route: [
      // Parked at the charging bay until the delivery needs it.
      { x: -20.3, z: -11.8, dwell: 1, face: S },
      { x: -19, z: -11.8 },
      { x: -19, z: pallet.z },
      { x: pallet.x + 1.6, z: pallet.z, dwell: 2, face: W, forks: 0.15, carry: true },
      { x: -15.5, z: pallet.z, carry: true },
      { x: -15.5, z: 4.2, carry: true },
      { x: -7, z: 4.2, dwell: 4, face: S, forks: 2.0, carry: false, pose: "lift", reverse: true },
      { x: -15.5, z: 4.2 },
      { x: -15.5, z: 0 },
      { x: -19, z: 0 },
      { x: -19, z: -11.8 },
      { x: -20.3, z: -11.8, dwell: 1, face: S },
    ],
  };
  // Halfway through the 2 s pickup dwell the pallet moves onto the forks.
  const pickedUp = (forklift.delay ?? 0) + arrivalTime(forklift, 3) + 1;
  const worker: ActorPlan = {
    id: `${txn.id}:receiver`,
    kind: "worker",
    role: `Receiving clerk scanning ${txn.sourceRef}`,
    category: "event",
    eventId: txn.id,
    speed: 1.2,
    loop: false,
    delay: Math.max(0, truckDocked - 4.5),
    route: [
      { x: -17.6, z: 3.6 },
      { x: pallet.x + 0.35, z: pallet.z - 1.1, dwell: 4, pose: "inspect", face: S },
      { x: -17.6, z: 3.6 },
    ],
  };
  const actors = [truck, forklift, worker];
  return {
    id: `delivery:${txn.id}`,
    eventId: txn.id,
    kind: "delivery",
    title: `Supplier delivery ${txn.sourceRef} (${txn.id})`,
    actors,
    duration: Math.max(...actors.map((a) => (a.delay ?? 0) + planDuration(a))),
    // Still frame for reduced motion: trailer docked, pallet staged, clerk scanning.
    keyTime: truckDocked + 4,
    // The received pallet waits on the dock from unloading until the forklift lifts it.
    props: [{ id: `${txn.id}:pallet`, x: pallet.x, z: pallet.z, from: truckDocked + 1.5, to: pickedUp }],
  };
}

export function dispatchClip(state: OperationalState, txnId: string): EventClip | null {
  const txn = state.transactions.find((t) => t.id === txnId);
  if (!isRtm(txn, "sale", "rtm-dsp")) return null;
  const zones = state.zones.filter((z) => z.facilityId === "rtm");
  const dsp = zones.find((z) => z.kind === "dispatch")!;
  const dock = dockPositions(zones).filter((d) => d.zoneId === dsp.id).reduce((a, b) => (Math.abs(b.z - dsp.rect.z) < Math.abs(a.z - dsp.rect.z) ? b : a));
  const [road, laneTurn] = truckRoute(dock);
  const docked: Waypoint = { x: dock.x + dock.outward.x * 0.6, z: dock.z, dwell: 7, pose: "work" };
  const exitTurn: Waypoint = { x: laneTurn!.x, z: dock.z };
  // Docked and loading while idle; on replay it pulls away and leaves by the lane.
  const truck: ActorPlan = {
    id: `${txn.id}:truck`,
    kind: "truck",
    role: `Outbound trailer for ${txn.sourceRef}`,
    category: "event",
    eventId: txn.id,
    speed: 6,
    loop: false,
    idleVisible: true,
    route: [docked, ...rounded(docked, exitTurn, laneTurn!, 8), ...rounded(exitTurn, laneTurn!, road!, 7), road!],
  };
  const worker: ActorPlan = {
    id: `${txn.id}:loader`,
    kind: "worker",
    role: `Dispatch clerk confirming ${txn.sourceRef}`,
    category: "event",
    eventId: txn.id,
    speed: 1.2,
    loop: false,
    route: [
      { x: 18.4, z: dock.z - 0.6 },
      { x: dock.x - dock.outward.x * 2.2, z: dock.z - 0.6, dwell: 6, pose: "inspect", face: E },
      { x: 18.4, z: dock.z - 0.6 },
    ],
  };
  const actors = [truck, worker];
  return {
    id: `dispatch:${txn.id}`,
    eventId: txn.id,
    kind: "dispatch",
    title: `Outbound dispatch ${txn.sourceRef} (${txn.id})`,
    actors,
    duration: Math.max(...actors.map((a) => (a.delay ?? 0) + planDuration(a))),
    keyTime: 3,
    props: [],
  };
}

/** The clips that can be illustrated, each tied to a real ledger transaction. */
export function eventClips(state: OperationalState): EventClip[] {
  return [deliveryClip(state, "TX-88190"), dispatchClip(state, "TX-88219")].filter((c): c is EventClip => c !== null);
}

/* ---------- playback controller (visual state only) ---------- */

export interface ActivityState {
  playing: boolean;
  ambient: boolean;
  reducedMotion: boolean;
  /** Activity clock in seconds; advances only while playing. */
  clock: number;
  /** Clip id to the clock value when it was (re)started. At most one entry per clip. */
  clips: Record<string, number>;
}

export type ActivityAction =
  | { type: "tick"; dt: number }
  | { type: "play" }
  | { type: "pause" }
  | { type: "setAmbient"; on: boolean }
  | { type: "setReducedMotion"; on: boolean }
  | { type: "replay"; clipId: string }
  | { type: "stop"; clipId?: string }
  | { type: "reset" };

export const INITIAL_ACTIVITY: ActivityState = { playing: true, ambient: true, reducedMotion: false, clock: 0, clips: {} };

export function activityReducer(s: ActivityState, a: ActivityAction): ActivityState {
  switch (a.type) {
    case "tick":
      // Guard against tab-switch spikes: never jump more than a quarter second.
      return s.playing && !s.reducedMotion ? { ...s, clock: s.clock + Math.min(Math.max(a.dt, 0), 0.25) } : s;
    case "play":
      return { ...s, playing: true };
    case "pause":
      return { ...s, playing: false };
    case "setAmbient":
      return { ...s, ambient: a.on };
    case "setReducedMotion":
      return { ...s, reducedMotion: a.on };
    case "replay":
      // Restart, never duplicate: replaying replaces the clip's start time.
      return { ...s, clips: { ...s.clips, [a.clipId]: s.clock } };
    case "stop": {
      if (!a.clipId) return { ...s, clips: {} };
      const rest = { ...s.clips };
      delete rest[a.clipId];
      return { ...s, clips: rest };
    }
    case "reset":
      return { ...INITIAL_ACTIVITY, reducedMotion: s.reducedMotion };
  }
}

/** Seconds into a clip, or null if the clip is not playing. Reduced motion shows the key moment. */
export function clipTime(s: ActivityState, clip: EventClip): number | null {
  const start = s.clips[clip.id];
  if (start === undefined) return null;
  if (s.reducedMotion) return clip.keyTime;
  return s.clock - start;
}

/** Ambient actor time: frozen at a still working pose when motion is reduced. */
export function ambientTime(s: ActivityState): number | null {
  if (!s.ambient) return null;
  return s.reducedMotion ? 0 : s.clock;
}

export type { Zone };

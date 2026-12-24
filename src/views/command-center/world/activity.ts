// Activity layer: procedural personnel, forklifts, trucks, a
// parked pallet mover, conveyor cartons and staged loads, all posed every
// frame from the pure activity model in src/rewind/activity. Only the trailers
// of ledger-linked event clips are selectable (selectable()); every other
// actor is decorative. Nothing reads or writes the ledger, and nothing is loaded from
// outside the repository: every mesh is built from primitives at runtime.

import * as THREE from "three";
import {
  PARKED,
  ambientTime,
  clipTime,
  planDuration,
  sampleActor,
  type ActivityState,
  type ActorPlan,
  type ActorSample,
  type EventClip,
} from "@/rewind/activity/activity";
import type { Zone } from "@/rewind/model/types";
import { conveyorLine } from "@/rewind/spatial/layout";
import { vehicleId } from "@/rewind/spatial/objects";
import type { Materials } from "./materials";
import { instanced, mesh, UNIT, type Place } from "./kit";

const SKIN = [0xc99a77, 0x8d5f43, 0xe0b892, 0x6b4630, 0xb98563].map((c) => new THREE.Color(c));
const CARTONS = [0xc9a574, 0xbd9864, 0xd3b483, 0xb48f5f, 0xdccbaa].map((c) => new THREE.Color(c));
const HIDDEN = new THREE.Matrix4().makeScale(0, 0, 0);
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/* ---------- workers: one instanced mesh per body part ---------- */

type PartName = "leg" | "arm" | "shirt" | "vest" | "band" | "head" | "hat";

/** Body proportions in meters for an adult of about 1.78 m. */
const BODY = {
  hipY: 0.9,
  hipX: 0.1,
  leg: { w: 0.15, h: 0.86, d: 0.17 },
  shoulderY: 1.42,
  shoulderX: 0.265,
  arm: { w: 0.1, h: 0.6, d: 0.11 },
};

interface WorkerRig {
  parts: Record<PartName, THREE.InstancedMesh>;
  capacity: number;
}

function buildWorkers(M: Materials, capacity: number): WorkerRig {
  const head = new THREE.SphereGeometry(1, 14, 10);
  const hat = new THREE.SphereGeometry(1, 14, 7, 0, Math.PI * 2, 0, Math.PI / 2);
  const make = (geometry: THREE.BufferGeometry, material: THREE.Material, perWorker: number) => {
    const out = new THREE.InstancedMesh(geometry, material, Math.max(1, capacity * perWorker));
    out.castShadow = true;
    out.receiveShadow = true;
    // Actors move across the whole site, so per-mesh bounds would cull them wrongly.
    out.frustumCulled = false;
    return out;
  };
  const parts: WorkerRig["parts"] = {
    leg: make(UNIT.box, M.trousers, 2),
    arm: make(UNIT.box, M.workShirt, 2),
    shirt: make(UNIT.box, M.workShirt, 1),
    vest: make(UNIT.box, M.hiVis, 1),
    band: make(UNIT.box, M.reflective, 1),
    head: make(head, M.skin, 1),
    hat: make(hat, M.hardHat, 1),
  };
  for (let i = 0; i < capacity; i++) parts.head.setColorAt(i, SKIN[i % SKIN.length]!);
  return { parts, capacity };
}

const tmp = {
  root: new THREE.Matrix4(),
  local: new THREE.Matrix4(),
  hang: new THREE.Matrix4(),
  scale: new THREE.Matrix4(),
  out: new THREE.Matrix4(),
  q: new THREE.Quaternion(),
  e: new THREE.Euler(),
  p: new THREE.Vector3(),
  s: new THREE.Vector3(),
};

function compose(x: number, y: number, z: number, rx: number, sx: number, sy: number, sz: number, pivotDrop = 0): THREE.Matrix4 {
  // Rotate around a pivot (shoulder or hip) then hang the limb below it.
  tmp.e.set(rx, 0, 0);
  tmp.q.setFromEuler(tmp.e);
  tmp.p.set(x, y, z);
  tmp.s.set(1, 1, 1);
  tmp.local.compose(tmp.p, tmp.q, tmp.s);
  return tmp.local.multiply(tmp.hang.makeTranslation(0, -pivotDrop, 0)).multiply(tmp.scale.makeScale(sx, sy, sz));
}

/** Limb angles for a pose. Negative X rotation swings a limb forward. */
function limbs(s: ActorSample, clock: number, seed: number) {
  if (s.pose === "walk") {
    const swing = Math.sin(s.phase) * 0.45;
    return { legL: swing, legR: -swing, armL: -swing * 0.8, armR: swing * 0.8 };
  }
  const idle = Math.sin(clock * 2.4 + seed) * 0.12;
  if (s.pose === "work") return { legL: 0, legR: 0, armL: -0.95 + idle, armR: -0.95 - idle };
  if (s.pose === "inspect") return { legL: 0, legR: 0, armL: -0.15, armR: -1.25 + idle * 0.4 };
  return { legL: 0, legR: 0, armL: 0.04, armR: -0.04 };
}

function poseWorker(rig: WorkerRig, i: number, s: ActorSample | null, scale: number, clock: number) {
  const P = rig.parts;
  if (!s || scale <= 0) {
    for (const k of ["shirt", "vest", "band", "head", "hat"] as const) P[k].setMatrixAt(i, HIDDEN);
    for (const k of ["leg", "arm"] as const) {
      P[k].setMatrixAt(i * 2, HIDDEN);
      P[k].setMatrixAt(i * 2 + 1, HIDDEN);
    }
    return;
  }
  tmp.e.set(0, s.heading, 0);
  tmp.q.setFromEuler(tmp.e);
  tmp.p.set(s.x, 0, s.z);
  tmp.s.setScalar(scale);
  tmp.root.compose(tmp.p, tmp.q, tmp.s);
  const set = (mesh: THREE.InstancedMesh, idx: number, local: THREE.Matrix4) => {
    tmp.out.multiplyMatrices(tmp.root, local);
    mesh.setMatrixAt(idx, tmp.out);
  };
  const a = limbs(s, clock, i * 1.7);
  const { leg, arm } = BODY;
  set(P.leg, i * 2, compose(-BODY.hipX, BODY.hipY, 0, a.legL, leg.w, leg.h, leg.d, leg.h / 2));
  set(P.leg, i * 2 + 1, compose(BODY.hipX, BODY.hipY, 0, a.legR, leg.w, leg.h, leg.d, leg.h / 2));
  set(P.arm, i * 2, compose(-BODY.shoulderX, BODY.shoulderY, 0, a.armL, arm.w, arm.h, arm.d, arm.h / 2));
  set(P.arm, i * 2 + 1, compose(BODY.shoulderX, BODY.shoulderY, 0, a.armR, arm.w, arm.h, arm.d, arm.h / 2));
  set(P.shirt, i, compose(0, 1.17, 0, 0, 0.4, 0.56, 0.22));
  set(P.vest, i, compose(0, 1.24, 0, 0, 0.43, 0.4, 0.25));
  set(P.band, i, compose(0, 1.13, 0, 0, 0.44, 0.05, 0.26));
  set(P.head, i, compose(0, 1.6, 0.01, 0, 0.105, 0.12, 0.11));
  set(P.hat, i, compose(0, 1.64, 0.01, 0, 0.135, 0.11, 0.15));
}

/* ---------- vehicles ---------- */

interface Forklift {
  group: THREE.Group;
  carriage: THREE.Group;
  load: THREE.Group;
  innerMast: THREE.Mesh;
}

/** Counterbalance forklift. Forks at local -z; the carriage and inner mast rise with fork height. */
function buildForklift(M: Materials): Forklift {
  const f = new THREE.Group();
  f.add(mesh(new THREE.BoxGeometry(1.2, 0.8, 1.9), M.forklift, 0, 0.65, 0.1));
  f.add(mesh(new THREE.BoxGeometry(1.2, 0.7, 0.5), M.forkliftDark, 0, 0.9, 1.05));
  f.add(mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), M.forkliftDark, 0, 1.3, 0.35));
  const guard: Place[] = [];
  for (const x of [-0.52, 0.52]) for (const z of [-0.45, 0.75]) guard.push({ x, y: 1.6, z, sx: 0.06, sy: 1.6, sz: 0.06 });
  guard.push({ x: 0, y: 2.42, z: 0.15, sx: 1.12, sy: 0.06, sz: 1.3 });
  f.add(instanced(UNIT.box, M.forkliftDark, guard));
  f.add(mesh(new THREE.BoxGeometry(0.9, 2.3, 0.1), M.steelDark, 0, 1.25, -0.88));
  const innerMast = mesh(new THREE.BoxGeometry(0.7, 2.2, 0.08), M.steel, 0, 1.2, -0.95);
  f.add(innerMast);
  const carriage = new THREE.Group();
  carriage.add(mesh(new THREE.BoxGeometry(0.95, 0.5, 0.06), M.steelDark, 0, 0.3, -1.02));
  carriage.add(mesh(new THREE.BoxGeometry(0.12, 0.06, 1.1), M.steel, -0.25, 0.05, -1.6));
  carriage.add(mesh(new THREE.BoxGeometry(0.12, 0.06, 1.1), M.steel, 0.25, 0.05, -1.6));
  const load = new THREE.Group();
  load.add(mesh(new THREE.BoxGeometry(1.0, 0.14, 1.15), M.pallet, 0, 0.15, -1.6));
  load.add(mesh(new THREE.BoxGeometry(0.92, 0.9, 1.05), M.cartonBrown, 0, 0.67, -1.6));
  load.visible = false;
  carriage.add(load);
  f.add(carriage);
  const wheels: Place[] = [];
  for (const x of [-0.6, 0.6]) for (const z of [-0.5, 0.75]) wheels.push({ x, y: 0.28, z, rz: Math.PI / 2, sx: 0.56, sy: 0.25, sz: 0.56 });
  f.add(instanced(UNIT.cylinder, M.tire, wheels));
  return { group: f, carriage, load, innerMast };
}

function poseForklift(f: Forklift, s: ActorSample) {
  f.group.position.set(s.x, 0, s.z);
  f.group.rotation.y = s.heading + Math.PI;
  const lift = Math.max(0, s.forks - 0.13);
  f.carriage.position.y = lift;
  f.innerMast.position.y = 1.2 + Math.max(0, lift - 0.9);
  f.load.visible = s.carry;
}

interface Truck {
  group: THREE.Group;
  tractor: THREE.Group;
}

/** Tractor and trailer, articulated at the kingpin. Origin at the trailer rear, cab toward local -x. */
function buildTruck(M: Materials): Truck {
  const t = new THREE.Group();
  t.add(mesh(new THREE.BoxGeometry(13.4, 2.9, 2.5), M.truck, -6.9, 2.75, 0));
  t.add(mesh(new THREE.BoxGeometry(13.2, 0.25, 1.1), M.steelDark, -6.9, 1.2, 0));
  const trailerWheels: Place[] = [];
  for (const x of [-1.3, -2.6, -3.9]) for (const z of [-1.05, 1.05]) trailerWheels.push({ x, y: 0.52, z, rx: Math.PI / 2, sx: 1.0, sy: 0.4, sz: 1.0 });
  t.add(instanced(UNIT.cylinder, M.tire, trailerWheels));
  // Tractor pivots at the kingpin (x = -13.2 on the trailer).
  const tractor = new THREE.Group();
  tractor.position.x = -13.2;
  tractor.add(mesh(new THREE.BoxGeometry(2.4, 2.7, 2.45), M.cab, -1.8, 2.25, 0));
  tractor.add(mesh(new THREE.BoxGeometry(0.06, 1.0, 2.1), M.windshield, -3.03, 2.85, 0, false));
  tractor.add(mesh(new THREE.BoxGeometry(3.4, 0.5, 2.3), M.steelDark, -2.2, 0.95, 0));
  const cabWheels: Place[] = [];
  for (const x of [0, -2.6]) for (const z of [-1.05, 1.05]) cabWheels.push({ x, y: 0.52, z, rx: Math.PI / 2, sx: 1.0, sy: 0.4, sz: 1.0 });
  tractor.add(instanced(UNIT.cylinder, M.tire, cabWheels));
  t.add(tractor);
  return { group: t, tractor };
}

function poseTruck(truck: Truck, plan: ActorPlan, t: number, s: ActorSample) {
  truck.group.position.set(s.x, 0, s.z);
  truck.group.rotation.y = s.heading + Math.PI / 2;
  // Articulation: the tractor leads the trailer into a turn (and opposes it when reversing).
  const ahead = sampleActor(plan, t + 0.5);
  const turn = wrap(ahead.heading - s.heading);
  const k = Math.max(-0.55, Math.min(0.55, turn * 1.4)) * (s.reversing ? -1 : 1);
  truck.tractor.rotation.y = s.moving ? k : 0;
}

function buildPalletMover(M: Materials): THREE.Group {
  const g = new THREE.Group();
  g.add(mesh(new THREE.BoxGeometry(0.8, 1.0, 0.7), M.forklift, 0, 0.6, 0.35));
  g.add(mesh(new THREE.BoxGeometry(0.7, 0.08, 0.5), M.forkliftDark, 0, 0.12, 0.95));
  g.add(mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.9, 8), M.forkliftDark, 0, 1.3, 0.3));
  g.add(mesh(new THREE.BoxGeometry(0.4, 0.06, 0.06), M.forkliftDark, 0, 1.75, 0.3));
  for (const x of [-0.27, 0.27]) g.add(mesh(new THREE.BoxGeometry(0.17, 0.07, 1.15), M.steel, x, 0.08, -0.55));
  g.position.set(PARKED.palletMover.x, 0, PARKED.palletMover.z);
  g.rotation.y = PARKED.palletMover.heading + Math.PI;
  return g;
}

/** A received pallet staged on the dock floor (illustrates a recorded receipt). */
function buildStagedLoad(M: Materials): THREE.Group {
  const g = new THREE.Group();
  g.add(mesh(new THREE.BoxGeometry(1.2, 0.14, 1.0), M.pallet, 0, 0.07, 0));
  g.add(mesh(new THREE.BoxGeometry(1.1, 0.95, 0.92), M.cartonBrown, 0, 0.62, 0));
  return g;
}

/* ---------- the layer ---------- */

interface ActorSlot {
  plan: ActorPlan;
  clip: EventClip | null;
  worker?: number;
  forklift?: Forklift;
  truck?: Truck;
}

export interface ActivityCounts {
  workers: number;
  forklifts: number;
  trucks: number;
  palletMovers: number;
  conveyorCartons: number;
  stagedLoads: number;
  ambientActors: number;
  eventActors: number;
  controllers: number;
}

export class ActivityLayer {
  readonly group = new THREE.Group();
  private rig: WorkerRig;
  private slots: ActorSlot[] = [];
  private cartons: THREE.InstancedMesh | null = null;
  private conveyor: { x: number; z0: number; z1: number } | null;
  private props: { clip: EventClip; id: string; from: number; to: number; group: THREE.Group }[] = [];
  private lastKey = "";
  private vehicles: { id: string; group: THREE.Group; meshes: THREE.Mesh[] }[] = [];

  constructor(M: Materials, zones: readonly Zone[], private ambient: ActorPlan[], private clips: EventClip[]) {
    this.group.name = "activity";
    const plans: { plan: ActorPlan; clip: EventClip | null }[] = [
      ...ambient.map((plan) => ({ plan, clip: null })),
      ...clips.flatMap((clip) => clip.actors.map((plan) => ({ plan, clip }))),
    ];
    const workerCount = plans.filter((p) => p.plan.kind === "worker").length;
    this.rig = buildWorkers(M, workerCount);
    Object.values(this.rig.parts).forEach((m) => this.group.add(m));
    let w = 0;
    for (const { plan, clip } of plans) {
      const slot: ActorSlot = { plan, clip };
      if (plan.kind === "worker") slot.worker = w++;
      if (plan.kind === "forklift") {
        slot.forklift = buildForklift(M);
        this.group.add(slot.forklift.group);
      }
      if (plan.kind === "truck") {
        slot.truck = buildTruck(M);
        this.group.add(slot.truck.group);
      }
      this.slots.push(slot);
    }
    this.group.add(buildPalletMover(M));
    for (const clip of clips) {
      for (const prop of clip.props) {
        const g = buildStagedLoad(M);
        g.position.set(prop.x, 0, prop.z);
        g.visible = false;
        this.group.add(g);
        this.props.push({ clip, ...prop, group: g });
      }
    }

    // Conveyor flow from the packing benches to dispatch (ambient).
    this.conveyor = conveyorLine(zones);
    if (this.conveyor) {
      const count = Math.floor((this.conveyor.z1 - this.conveyor.z0) / 1.7);
      this.cartons = new THREE.InstancedMesh(UNIT.box, M.carton, count);
      this.cartons.castShadow = true;
      this.cartons.frustumCulled = false;
      for (let i = 0; i < count; i++) this.cartons.setColorAt(i, CARTONS[(i * 3) % CARTONS.length]!);
      this.group.add(this.cartons);
    }

    // Decorative: never pickable, never a raycast target.
    this.group.traverse((o) => {
      o.userData.decorative = true;
      o.raycast = () => {};
    });
    // Exception: the trailer of each recorded-transaction clip can be selected, so a user can
    // go from the truck to the posting it illustrates. Ambient trucks stay decorative.
    for (const slot of this.slots) {
      if (!slot.truck || !slot.clip) continue;
      const meshes: THREE.Mesh[] = [];
      slot.truck.group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        m.raycast = THREE.Mesh.prototype.raycast;
        m.userData.decorative = false;
        meshes.push(m);
      });
      this.vehicles.push({ id: vehicleId(slot.clip.eventId), group: slot.truck.group, meshes });
    }
  }

  /** Event-clip trailers a user may select. */
  selectable(): { id: string; group: THREE.Group; meshes: THREE.Mesh[] }[] {
    return this.vehicles;
  }

  /** Poses every actor for the given activity state. Cheap no-op when nothing changed. */
  update(state: ActivityState) {
    const key = `${state.clock}|${state.ambient}|${state.reducedMotion}|${JSON.stringify(state.clips)}`;
    if (key === this.lastKey) return;
    this.lastKey = key;
    const ambientT = ambientTime(state);
    const clock = state.reducedMotion ? 0 : state.clock;
    let anyWorker = false;

    for (const slot of this.slots) {
      const { plan, clip } = slot;
      let sample: ActorSample | null = null;
      let t = 0;
      let scale = 1;
      if (!clip) {
        if (ambientT !== null) {
          t = ambientT;
          sample = sampleActor(plan, t);
        }
      } else {
        const ct = clipTime(state, clip);
        const total = planDuration(plan);
        if (ct === null) {
          if (plan.idleVisible) sample = sampleActor(plan, 0);
        } else {
          t = ct - (plan.delay ?? 0);
          const visible = plan.idleVisible ? (plan.kind === "truck" ? t <= total : true) : t >= 0 && t <= total;
          if (visible) {
            sample = sampleActor(plan, t);
            // Event personnel step in and out of view instead of popping.
            if (plan.kind === "worker" && !state.reducedMotion) scale = Math.max(0, Math.min(1, t / 0.4, (total - t) / 0.4));
          }
        }
      }
      if (slot.worker !== undefined) {
        poseWorker(this.rig, slot.worker, sample, scale, clock);
        if (sample && scale > 0) anyWorker = true;
      }
      if (slot.forklift) {
        slot.forklift.group.visible = sample !== null;
        if (sample) poseForklift(slot.forklift, sample);
      }
      if (slot.truck) {
        slot.truck.group.visible = sample !== null;
        if (sample) poseTruck(slot.truck, plan, t, sample);
      }
    }
    // Skip the draw calls entirely when nobody is on the floor (ambient off, no clip running).
    for (const m of Object.values(this.rig.parts)) {
      m.instanceMatrix.needsUpdate = true;
      m.visible = anyWorker;
    }

    for (const prop of this.props) {
      const ct = clipTime(state, prop.clip);
      prop.group.visible = ct !== null && ct >= prop.from && ct < prop.to;
    }

    if (this.cartons) this.cartons.visible = ambientT !== null;
    if (this.cartons && this.conveyor) {
      const { x, z0, z1 } = this.conveyor;
      const len = z1 - z0;
      const n = this.cartons.count;
      for (let i = 0; i < n; i++) {
        if (ambientT === null) {
          this.cartons.setMatrixAt(i, HIDDEN);
          continue;
        }
        const z = z0 + ((((i * len) / n + ambientT * 0.45) % len) + len) % len;
        const sx = 0.44 + (i % 3) * 0.05;
        const sy = 0.3 + (i % 2) * 0.08;
        tmp.p.set(x, 0.84 + sy / 2, z);
        tmp.q.identity();
        tmp.s.set(sx, sy, 0.4);
        tmp.out.compose(tmp.p, tmp.q, tmp.s);
        this.cartons.setMatrixAt(i, tmp.out);
      }
      this.cartons.instanceMatrix.needsUpdate = true;
    }
  }

  counts(): ActivityCounts {
    const kinds = (k: ActorPlan["kind"]) => this.slots.filter((s) => s.plan.kind === k).length;
    return {
      workers: kinds("worker"),
      forklifts: kinds("forklift"),
      trucks: kinds("truck"),
      palletMovers: 1,
      conveyorCartons: this.cartons?.count ?? 0,
      stagedLoads: this.props.length,
      ambientActors: this.ambient.length,
      eventActors: this.clips.reduce((n, c) => n + c.actors.length, 0),
      controllers: 1,
    };
  }
}

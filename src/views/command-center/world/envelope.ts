// Building envelope: concrete plinth, ribbed steel cladding with a dark top
// band, structural columns, parapet, dock doors with shelters and bumpers,
// numbered dock plates, a roof assembly with skylights, and the glazed
// administration annex. Every wall has a "low" and a "full" variant so the
// scene can cut away whichever walls face the camera. Decorative only.

import { HUB_NAME } from "../../../rewind/model/fixtures.ts";
import * as THREE from "three";
import { ANNEX, BUILDING, type Dock } from "@/rewind/spatial/layout";
import { numberTexture, signTexture, tiled, type Materials, type TextureSet } from "./materials";
import { instanced, mesh, UNIT, type Place } from "./kit";

export type WallSide = "north" | "south" | "east" | "west";

export interface Envelope {
  walls: Record<WallSide, { low: THREE.Group; full: THREE.Group; normal: THREE.Vector3 }>;
  roof: THREE.Group;
  /** Always visible: annex, dock aprons, bumpers, exterior bollards. */
  fixed: THREE.Group;
}

const { w: W, d: D, wallHeight: H, plinthHeight: P, wallThickness: T, parapet } = BUILDING;
const BAND = 1.8;

/** Intervals along a wall that are not door openings. */
function solidRuns(length: number, openings: { c: number; w: number }[]): [number, number][] {
  const runs: [number, number][] = [];
  let a = -length / 2;
  for (const o of [...openings].sort((x, y) => x.c - y.c)) {
    if (o.c - o.w / 2 > a) runs.push([a, o.c - o.w / 2]);
    a = o.c + o.w / 2;
  }
  if (a < length / 2) runs.push([a, length / 2]);
  return runs;
}

export function buildEnvelope(M: Materials, tex: TextureSet, docks: Dock[]): Envelope {
  const fixed = new THREE.Group();
  const roof = new THREE.Group();
  roof.visible = false;

  const sides: { side: WallSide; length: number; normal: THREE.Vector3; at: (u: number, off: number) => [number, number]; ry: number }[] = [
    { side: "north", length: W, normal: new THREE.Vector3(0, 0, -1), at: (u, o) => [u, -D / 2 - o], ry: 0 },
    { side: "south", length: W, normal: new THREE.Vector3(0, 0, 1), at: (u, o) => [u, D / 2 + o], ry: 0 },
    { side: "west", length: D, normal: new THREE.Vector3(-1, 0, 0), at: (u, o) => [-W / 2 - o, u], ry: Math.PI / 2 },
    { side: "east", length: D, normal: new THREE.Vector3(1, 0, 0), at: (u, o) => [W / 2 + o, u], ry: Math.PI / 2 },
  ];

  const walls = {} as Envelope["walls"];
  const claddingMat = new Map<number, THREE.Material>();
  const cladFor = (len: number, h: number) => {
    const key = Math.round(len * 10) * 1000 + Math.round(h * 10);
    let mat = claddingMat.get(key);
    if (!mat) {
      mat = M.cladding.clone();
      (mat as THREE.MeshStandardMaterial).map = tiled(tex.ribs, len / 0.9, 1);
      claddingMat.set(key, mat);
    }
    return mat;
  };

  for (const s of sides) {
    const low = new THREE.Group();
    const full = new THREE.Group();
    const openings = docks
      .filter((d) => (s.side === "west" && d.side === "west") || (s.side === "east" && d.side === "east"))
      .map((d) => ({ c: d.z, w: d.doorWidth }));
    const runs = solidRuns(s.length + T, openings);

    // Plinth: shared by both variants (it is the cut line of the low variant).
    for (const [a, b] of runs) {
      const [x, z] = s.at((a + b) / 2, 0);
      const len = b - a;
      const geo = new THREE.BoxGeometry(s.ry ? T : len, P, s.ry ? len : T);
      low.add(mesh(geo, M.plinth, x, P / 2, z));
      full.add(mesh(geo, M.plinth, x, P / 2, z));
    }
    // Low variant: a steel cap on the cut edge.
    for (const [a, b] of runs) {
      const [x, z] = s.at((a + b) / 2, 0);
      const len = b - a;
      low.add(mesh(new THREE.BoxGeometry(s.ry ? T + 0.06 : len, 0.08, s.ry ? len : T + 0.06), M.steelDark, x, P + 0.04, z, false));
    }

    // Full variant: cladding, door headers, dark top band, parapet cap.
    const claddingTop = H - BAND;
    for (const [a, b] of runs) {
      const [x, z] = s.at((a + b) / 2, 0);
      const len = b - a;
      const h = claddingTop - P;
      full.add(mesh(new THREE.BoxGeometry(s.ry ? T : len, h, s.ry ? len : T), cladFor(len, h), x, P + h / 2, z));
    }
    for (const o of openings) {
      const [x, z] = s.at(o.c, 0);
      const h = claddingTop - (P + 2.2);
      full.add(mesh(new THREE.BoxGeometry(s.ry ? T : o.w, h, s.ry ? o.w : T), cladFor(o.w, h), x, claddingTop - h / 2, z));
    }
    {
      const [x, z] = s.at(0, 0);
      const len = s.length + T;
      full.add(mesh(new THREE.BoxGeometry(s.ry ? T : len, BAND, s.ry ? len : T), M.claddingBand, x, claddingTop + BAND / 2, z));
      full.add(mesh(new THREE.BoxGeometry(s.ry ? T + 0.12 : len + 0.12, parapet, s.ry ? len + 0.12 : T + 0.12), M.parapet, x, H + parapet / 2, z));
    }

    // Structural columns on the inside face at every bay (portal frame legs),
    // pilasters outside; stubs in the low variant.
    const bay = s.ry ? BUILDING.bayZ : BUILDING.bayX;
    const inner: Place[] = [];
    const outer: Place[] = [];
    const stubs: Place[] = [];
    for (let u = -s.length / 2; u <= s.length / 2 + 0.01; u += bay) {
      if (openings.some((o) => Math.abs(o.c - u) < o.w / 2 + 0.3)) continue;
      const [ix, iz] = s.at(u, -(T / 2 + 0.2));
      const [ox, oz] = s.at(u, T / 2 + 0.12);
      inner.push({ x: ix, y: H / 2, z: iz, sx: 0.36, sy: H, sz: 0.36 });
      outer.push({ x: ox, y: (P + H) / 2, z: oz, sx: s.ry ? 0.24 : 0.5, sy: H - P, sz: s.ry ? 0.5 : 0.24 });
      stubs.push({ x: ix, y: P / 2 + 0.1, z: iz, sx: 0.36, sy: P + 0.2, sz: 0.36 });
    }
    full.add(instanced(UNIT.box, M.steel, inner));
    full.add(instanced(UNIT.box, M.claddingBand, outer));
    low.add(instanced(UNIT.box, M.steel, stubs));

    // Strip windows high on the long facades.
    if (!s.ry) {
      const win: Place[] = [];
      for (let u = -s.length / 2 + 3; u < s.length / 2 - 2; u += 6) {
        const [x, z] = s.at(u, T / 2 + 0.01);
        win.push({ x, y: claddingTop - 1.1, z, sx: 4.2, sy: 0.9, sz: 0.05 });
      }
      full.add(instanced(UNIT.box, M.glass, win, { castShadow: false }));
    }

    walls[s.side] = { low, full, normal: s.normal };
  }

  // Dock doors (sectional, slightly open on the receiving side for depth),
  // shelters, bumpers, levelers, aprons and numbered plates.
  const doorMat = M.cladding.clone();
  (doorMat as THREE.MeshStandardMaterial).map = tiled(tex.door, 1, 1);
  (doorMat as THREE.MeshStandardMaterial).color.set(0xc9ced4);
  for (const dk of docks) {
    const side = walls[dk.side];
    const ox = dk.outward.x;
    const door = mesh(new THREE.BoxGeometry(0.08, dk.doorHeight - 0.2, dk.doorWidth), doorMat, dk.x - ox * 0.05, P + (dk.doorHeight - 0.2) / 2 - P + 0.1, dk.z);
    side.full.add(door);
    // Shelter: rubber frame around the opening.
    const shelter: Place[] = [
      { x: dk.x + ox * 0.35, y: dk.doorHeight / 2, z: dk.z - dk.doorWidth / 2 - 0.2, sx: 0.7, sy: dk.doorHeight + 0.2, sz: 0.4 },
      { x: dk.x + ox * 0.35, y: dk.doorHeight / 2, z: dk.z + dk.doorWidth / 2 + 0.2, sx: 0.7, sy: dk.doorHeight + 0.2, sz: 0.4 },
      { x: dk.x + ox * 0.35, y: dk.doorHeight + 0.25, z: dk.z, sx: 0.7, sy: 0.5, sz: dk.doorWidth + 0.8 },
    ];
    side.full.add(instanced(UNIT.box, M.rubber, shelter));
    const plate = new THREE.MeshStandardMaterial({ map: numberTexture(dk.id), roughness: 0.6 });
    const num = mesh(new THREE.PlaneGeometry(0.7, 0.7), plate, dk.x + ox * 0.17, dk.doorHeight + 1.1, dk.z, false);
    num.rotation.y = ox > 0 ? Math.PI / 2 : -Math.PI / 2;
    side.full.add(num);
  }
  // Bumpers, levelers and concrete aprons stay visible in both variants.
  const bumpers: Place[] = [];
  const levelers: Place[] = [];
  const aprons: Place[] = [];
  const bollards: Place[] = [];
  for (const dk of docks) {
    const ox = dk.outward.x;
    for (const dz of [-1.1, 1.1]) bumpers.push({ x: dk.x + ox * 0.3, y: 0.05, z: dk.z + dz, sx: 0.3, sy: 0.45, sz: 0.25 });
    levelers.push({ x: dk.x - ox * 1.2, y: 0.02, z: dk.z, sx: 2.2, sy: 0.04, sz: dk.doorWidth - 0.4 });
    aprons.push({ x: dk.x + ox * 2.2, y: -0.4, z: dk.z, sx: 4, sy: 0.04, sz: dk.doorWidth + 1 });
    for (const dz of [-dk.doorWidth / 2 - 0.55, dk.doorWidth / 2 + 0.55]) bollards.push({ x: dk.x - ox * 0.6, y: 0.55, z: dk.z + dz, sx: 0.22, sy: 1.1, sz: 0.22 });
  }
  fixed.add(instanced(UNIT.box, M.rubber, bumpers));
  fixed.add(instanced(UNIT.box, M.leveler, levelers, { castShadow: false }));
  fixed.add(instanced(UNIT.box, M.plinth, aprons, { castShadow: false }));
  fixed.add(instanced(UNIT.cylinder, M.bollard, bollards));

  // Roof assembly: standing-seam deck, three rows of skylights, plant units.
  const roofMat = M.roof.clone();
  (roofMat as THREE.MeshStandardMaterial).map = tiled(tex.roof, W / 0.8, 1);
  roof.add(mesh(new THREE.BoxGeometry(W + T, 0.3, D + T), roofMat, 0, H - 0.15, 0));
  const skylights: Place[] = [];
  for (const z of [-D / 4, 0, D / 4]) for (let x = -W / 2 + 4; x < W / 2 - 3; x += BUILDING.bayX) skylights.push({ x, y: H + 0.18, z, sx: 3.4, sy: 0.22, sz: 1.4 });
  roof.add(instanced(UNIT.box, M.skylight, skylights, { castShadow: false }));
  const plant: Place[] = [
    { x: 12, y: H + 0.7, z: -9, sx: 3.2, sy: 1.1, sz: 2 },
    { x: 17, y: H + 0.7, z: -9, sx: 3.2, sy: 1.1, sz: 2 },
    { x: -14, y: H + 0.6, z: 10, sx: 2.4, sy: 0.9, sz: 1.6 },
  ];
  roof.add(instanced(UNIT.box, M.hvac, plant));

  // Administration annex: glass curtain wall, mullions, slab edge, canopy, sign.
  const A = ANNEX.rect;
  const aw = A.x1 - A.x0;
  const ad = A.z1 - A.z0;
  const ax = (A.x0 + A.x1) / 2;
  const az = (A.z0 + A.z1) / 2;
  const ah = ANNEX.height;
  fixed.add(mesh(new THREE.BoxGeometry(aw - 0.2, ah, ad - 0.2), M.glass, ax, ah / 2, az));
  fixed.add(mesh(new THREE.BoxGeometry(aw + 0.3, 0.4, ad + 0.3), M.parapet, ax, ah + 0.2, az));
  fixed.add(mesh(new THREE.BoxGeometry(aw + 0.1, 0.25, ad + 0.1), M.mullion, ax, ah / 2, az, false));
  const mullions: Place[] = [];
  for (let x = A.x0; x <= A.x1 + 0.01; x += 1.5) mullions.push({ x, y: ah / 2, z: A.z0 - 0.02, sx: 0.08, sy: ah, sz: 0.08 });
  for (let z = A.z0; z <= A.z1 - 1; z += 1.5) {
    mullions.push({ x: A.x0 - 0.02, y: ah / 2, z, sx: 0.08, sy: ah, sz: 0.08 });
    mullions.push({ x: A.x1 + 0.02, y: ah / 2, z, sx: 0.08, sy: ah, sz: 0.08 });
  }
  fixed.add(instanced(UNIT.box, M.mullion, mullions, { castShadow: false }));
  fixed.add(mesh(new THREE.BoxGeometry(5, 0.2, 2.2), M.parapet, ax, 3.2, A.z0 - 1.1));
  const sign = mesh(new THREE.PlaneGeometry(6.4, 1.6), new THREE.MeshStandardMaterial({ map: signTexture("ACME LOGISTICS CO.", `${HUB_NAME} · Demo facility`), roughness: 0.5 }), ax, ah - 1.2, A.z0 - 0.13, false);
  sign.rotation.y = Math.PI;
  fixed.add(sign);

  for (const g of [fixed, roof, ...Object.values(walls).flatMap((x) => [x.low, x.full])]) {
    g.traverse((o) => {
      o.userData.decorative = true;
    });
  }
  return { walls, roof, fixed };
}

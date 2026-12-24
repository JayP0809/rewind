// Industrial site around the Dallas hub: ground, yards, road, parking,
// fence, landscaping and street furniture. Decorative only: nothing here is a
// selection target or carries business data.

import * as THREE from "three";
import {
  LANE_EAST,
  LANE_WEST,
  PARKING,
  ROAD,
  SIDEWALK,
  SITE,
  YARD_EAST,
  YARD_WEST,
  FOOTPATH,
  gates,
  parkingStalls,
  streetlightPositions,
  treePositions,
  type Dock,
  type Rect,
} from "@/rewind/spatial/layout";
import type { Materials } from "./materials";
import { flat, instanced, mesh, UNIT, type Place } from "./kit";

const cx = (r: Rect) => (r.x0 + r.x1) / 2;
const cz = (r: Rect) => (r.z0 + r.z1) / 2;
const w = (r: Rect) => r.x1 - r.x0;
const d = (r: Rect) => r.z1 - r.z0;

export function buildSite(M: Materials, docks: Dock[]): THREE.Group {
  const g = new THREE.Group();
  g.name = "site";

  // Ground beyond the fence, then landscaped grass inside it.
  g.add(flat(520, 520, M.ground, 0, -0.44, 0));
  g.add(flat(w(SITE), d(SITE), M.grass, cx(SITE), -0.43, cz(SITE)));

  // Hard-standing: yards, lanes, parking, road, sidewalk, footpath.
  for (const r of [YARD_WEST, YARD_EAST, LANE_WEST, LANE_EAST, PARKING]) g.add(flat(w(r), d(r), M.asphalt, cx(r), -0.41, cz(r)));
  g.add(flat(w(ROAD), d(ROAD), M.road, cx(ROAD), -0.41, cz(ROAD)));
  g.add(flat(w(SIDEWALK), d(SIDEWALK), M.sidewalk, cx(SIDEWALK), -0.4, cz(SIDEWALK)));
  g.add(flat(w(FOOTPATH), d(FOOTPATH), M.sidewalk, cx(FOOTPATH), -0.4, cz(FOOTPATH)));

  // Road: dashed center line and edge lines; curbs along both edges.
  const dashes: Place[] = [];
  for (let x = ROAD.x0 + 2; x < ROAD.x1; x += 6) dashes.push({ x, y: -0.4, z: cz(ROAD), sx: 3, sz: 0.15 });
  for (const z of [ROAD.z0 + 0.3, ROAD.z1 - 0.3]) dashes.push({ x: cx(ROAD), y: -0.4, z, sx: w(ROAD), sz: 0.12 });
  g.add(instanced(UNIT.plane, M.paintWhite, dashes, { castShadow: false }));
  g.add(
    instanced(
      UNIT.box,
      M.curb,
      [
        { x: cx(ROAD), y: -0.33, z: ROAD.z0 - 0.1, sx: w(ROAD), sy: 0.18, sz: 0.2 },
        { x: cx(ROAD), y: -0.33, z: ROAD.z1 + 0.1, sx: w(ROAD), sy: 0.18, sz: 0.2 },
      ],
      { castShadow: false },
    ),
  );

  // Yard markings: truck lanes and parking stall lines.
  const yardLines: Place[] = [];
  // Truck bay lines between neighboring dock doors, 18 m deep from the facade.
  for (const side of ["west", "east"] as const) {
    const zs = docks.filter((dk) => dk.side === side).map((dk) => dk.z).sort((a, b) => a - b);
    const pitch = zs.length > 1 ? zs[1]! - zs[0]! : 5;
    const marks = [zs[0]! - pitch / 2, ...zs.slice(1).map((z, i) => (z + zs[i]!) / 2), zs[zs.length - 1]! + pitch / 2];
    const x = side === "west" ? YARD_WEST.x1 - 10 : YARD_EAST.x0 + 10;
    for (const z of marks) yardLines.push({ x, y: -0.4, z, sx: 18, sz: 0.12 });
  }
  for (const s of parkingStalls()) yardLines.push({ x: s.x0, y: -0.4, z: (s.z0 + s.z1) / 2, sx: 0.12, sz: s.z1 - s.z0 });
  g.add(instanced(UNIT.plane, M.paintWhite, yardLines, { castShadow: false }));

  // Parked cars in a deterministic subset of stalls (no data meaning).
  const palette = [0xe9ebee, 0x9aa1a9, 0x2e3a4e, 0x5b6370, 0xc9ccd0, 0x3c4a5c].map((c) => new THREE.Color(c));
  const cars: Place[] = [];
  const carTops: Place[] = [];
  const colors: THREE.Color[] = [];
  parkingStalls().forEach((s, i) => {
    if ((i * 7) % 5 === 0) return;
    const x = (s.x0 + s.x1) / 2;
    const z = (s.z0 + s.z1) / 2;
    cars.push({ x, y: 0.15, z, sx: 1.8, sy: 0.75, sz: 4.3 });
    carTops.push({ x, y: 0.75, z: z + 0.25, sx: 1.6, sy: 0.55, sz: 2.2 });
    colors.push(palette[i % palette.length]!);
  });
  g.add(instanced(UNIT.box, M.car, cars, { colors }));
  g.add(instanced(UNIT.box, M.windshield, carTops));

  // Perimeter fence: posts every 3 m, top and bottom rails, mesh panels; gates left open.
  const posts: Place[] = [];
  const rails: Place[] = [];
  const panels: Place[] = [];
  const gateList = gates();
  const edge = (x0: number, z0: number, x1: number, z1: number) => {
    const len = Math.hypot(x1 - x0, z1 - z0);
    const n = Math.max(1, Math.round(len / 3));
    for (let i = 0; i < n; i++) {
      const ax = x0 + ((x1 - x0) * i) / n;
      const az = z0 + ((z1 - z0) * i) / n;
      const bx = x0 + ((x1 - x0) * (i + 1)) / n;
      const bz = z0 + ((z1 - z0) * (i + 1)) / n;
      const mx = (ax + bx) / 2;
      const mz = (az + bz) / 2;
      if (z0 === z1 && z0 === SITE.z0 && gateList.some((gt) => mx > gt.x0 && mx < gt.x1)) continue;
      const ry = Math.atan2(bx - ax, bz - az) + Math.PI / 2;
      const seg = len / n;
      posts.push({ x: ax, y: 0.6, z: az, sx: 0.08, sy: 2, sz: 0.08 });
      for (const y of [-0.3, 1.5]) rails.push({ x: mx, y, z: mz, ry, sx: seg, sy: 0.05, sz: 0.05 });
      panels.push({ x: mx, y: 0.6, z: mz, ry, sx: seg, sy: 1.8, sz: 0.02 });
    }
  };
  edge(SITE.x0, SITE.z0, SITE.x1, SITE.z0);
  edge(SITE.x1, SITE.z0, SITE.x1, SITE.z1);
  edge(SITE.x1, SITE.z1, SITE.x0, SITE.z1);
  edge(SITE.x0, SITE.z1, SITE.x0, SITE.z0);
  g.add(instanced(UNIT.box, M.fence, posts));
  g.add(instanced(UNIT.box, M.fence, rails, { castShadow: false }));
  g.add(instanced(UNIT.box, M.fenceMesh, panels, { castShadow: false }));

  // Trees: trunk plus two canopy masses, varied deterministically.
  const trunks: Place[] = [];
  const canopy: Place[] = [];
  const canopyLight: Place[] = [];
  treePositions().forEach((t, i) => {
    // Young street trees: 4.5 to 6 m tall, slim crowns, varied deterministically.
    const h = 2.2 + ((i * 37) % 10) / 10;
    trunks.push({ x: t.x, y: -0.4 + h / 2, z: t.z, sx: 0.22, sy: h, sz: 0.22 });
    const r = 1.05 + ((i * 13) % 7) / 14;
    canopy.push({ x: t.x, y: h + r * 0.9, z: t.z, sx: r * 1.8, sy: r * 2.3, sz: r * 1.8 });
    canopyLight.push({ x: t.x + 0.3, y: h + r * 1.6, z: t.z - 0.2, sx: r * 1.15, sy: r * 1.4, sz: r * 1.15 });
  });
  const sphere = new THREE.IcosahedronGeometry(0.5, 1);
  g.add(instanced(UNIT.cylinder, M.trunk, trunks));
  g.add(instanced(sphere, M.foliage, canopy));
  g.add(instanced(sphere, M.foliageLight, canopyLight));

  // Streetlights: pole, arm and luminaire.
  const poles: Place[] = [];
  const arms: Place[] = [];
  const heads: Place[] = [];
  for (const p of streetlightPositions()) {
    poles.push({ x: p.x, y: 3.6, z: p.z, sx: 0.14, sy: 8, sz: 0.14 });
    arms.push({ x: p.x, y: 7.5, z: p.z + 0.7, sx: 0.08, sy: 0.08, sz: 1.4 });
    heads.push({ x: p.x, y: 7.42, z: p.z + 1.4, sx: 0.36, sy: 0.12, sz: 0.7 });
  }
  g.add(instanced(UNIT.cylinder, M.pole, poles));
  g.add(instanced(UNIT.box, M.pole, arms));
  g.add(instanced(UNIT.box, M.lamp, heads, { castShadow: false }));

  // A neighboring low warehouse across the road: context only, no interaction.
  g.add(mesh(new THREE.BoxGeometry(70, 8, 26), M.neighbor, -10, 3.6, -64));
  g.add(mesh(new THREE.BoxGeometry(70.6, 0.4, 26.6), M.neighborRoof, -10, 7.8, -64));
  g.add(mesh(new THREE.BoxGeometry(44, 6.5, 22), M.neighbor, 62, 2.85, -62));

  g.traverse((o) => {
    o.userData.decorative = true;
  });
  return g;
}

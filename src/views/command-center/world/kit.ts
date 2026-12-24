// Small helpers so repeated objects are always instanced and shared.

import * as THREE from "three";

export interface Place {
  x: number;
  y: number;
  z: number;
  /** Rotation around Y in radians. */
  ry?: number;
  /** Optional rotation around X and Z. */
  rx?: number;
  rz?: number;
  sx?: number;
  sy?: number;
  sz?: number;
}

const m = new THREE.Matrix4();
const q = new THREE.Quaternion();
const e = new THREE.Euler();
const p = new THREE.Vector3();
const s = new THREE.Vector3();

export function matrixFor(pl: Place): THREE.Matrix4 {
  e.set(pl.rx ?? 0, pl.ry ?? 0, pl.rz ?? 0);
  q.setFromEuler(e);
  p.set(pl.x, pl.y, pl.z);
  s.set(pl.sx ?? 1, pl.sy ?? 1, pl.sz ?? 1);
  return m.compose(p, q, s);
}

/** One draw call for every copy of a part. */
export function instanced(
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  places: Place[],
  opts: { castShadow?: boolean; receiveShadow?: boolean; colors?: THREE.Color[] } = {},
): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, places.length));
  places.forEach((pl, i) => mesh.setMatrixAt(i, matrixFor(pl)));
  if (places.length === 0) mesh.count = 0;
  if (opts.colors) opts.colors.forEach((c, i) => mesh.setColorAt(i, c));
  mesh.castShadow = opts.castShadow ?? true;
  mesh.receiveShadow = opts.receiveShadow ?? true;
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  return mesh;
}

export function mesh(geometry: THREE.BufferGeometry, material: THREE.Material, x: number, y: number, z: number, shadow = true): THREE.Mesh {
  const out = new THREE.Mesh(geometry, material);
  out.position.set(x, y, z);
  out.castShadow = shadow;
  out.receiveShadow = true;
  return out;
}

/** Flat ground-level plane (rotated to lie on XZ). */
export function flat(w: number, d: number, material: THREE.Material, x: number, y: number, z: number): THREE.Mesh {
  const out = new THREE.Mesh(new THREE.PlaneGeometry(w, d), material);
  out.rotation.x = -Math.PI / 2;
  out.position.set(x, y, z);
  out.receiveShadow = true;
  return out;
}

/** Unit geometries shared across builders (scaled per instance). */
export const UNIT = {
  box: new THREE.BoxGeometry(1, 1, 1),
  cylinder: new THREE.CylinderGeometry(0.5, 0.5, 1, 10),
  plane: new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
};

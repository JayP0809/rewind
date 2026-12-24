// Shared physical materials for the Dallas hub miniature.
// Colors describe the simulated objects (concrete is concrete in either UI
// theme); the UI theme only changes presentation (background, exposure,
// selection colors). Textures are small procedural canvases: no image assets.
// Orange is deliberately absent: it is reserved for incident highlighting.

import * as THREE from "three";

function canvasTexture(w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  draw(c.getContext("2d")!);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

/** Deterministic noise so every load renders identically. */
function speckle(ctx: CanvasRenderingContext2D, w: number, h: number, base: string, dots: string[], count: number, seed = 7) {
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, w, h);
  let s = seed;
  for (let i = 0; i < count; i++) {
    s = (s * 16807) % 2147483647;
    const x = s % w;
    s = (s * 16807) % 2147483647;
    const y = s % h;
    ctx.fillStyle = dots[i % dots.length]!;
    ctx.fillRect(x, y, 1, 1);
  }
}

export interface TextureSet {
  ribs: THREE.CanvasTexture;
  roof: THREE.CanvasTexture;
  door: THREE.CanvasTexture;
  asphalt: THREE.CanvasTexture;
  concrete: THREE.CanvasTexture;
  grass: THREE.CanvasTexture;
}

export function createTextures(): TextureSet {
  return {
    // Trapezoidal steel cladding: vertical ribs.
    ribs: canvasTexture(64, 8, (ctx) => {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, 64, 8);
      ctx.fillStyle = "#c9ced4";
      ctx.fillRect(0, 0, 10, 8);
      ctx.fillStyle = "#e4e7eb";
      ctx.fillRect(10, 0, 4, 8);
      ctx.fillStyle = "#b9bfc6";
      ctx.fillRect(30, 0, 3, 8);
    }),
    // Standing-seam roof sheets.
    roof: canvasTexture(64, 8, (ctx) => {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, 64, 8);
      ctx.fillStyle = "#cfd4d9";
      ctx.fillRect(0, 0, 3, 8);
    }),
    // Sectional dock door: horizontal panels.
    door: canvasTexture(8, 64, (ctx) => {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, 8, 64);
      ctx.fillStyle = "#c3c8ce";
      for (let y = 0; y < 64; y += 16) ctx.fillRect(0, y, 8, 2);
    }),
    asphalt: canvasTexture(128, 128, (ctx) => speckle(ctx, 128, 128, "#ffffff", ["#d9dadc", "#c8c9cc", "#eef0f1"], 2600, 11)),
    concrete: canvasTexture(128, 128, (ctx) => speckle(ctx, 128, 128, "#ffffff", ["#eceae6", "#e2e0dc", "#f6f5f2"], 1400, 23)),
    grass: canvasTexture(128, 128, (ctx) => speckle(ctx, 128, 128, "#ffffff", ["#dfe8d4", "#cfdcc0", "#eaf0e2"], 3000, 31)),
  };
}

/** A texture clone that shares the image but has its own repeat. */
export function tiled(t: THREE.Texture, rx: number, ry: number): THREE.Texture {
  const c = t.clone();
  c.repeat.set(rx, ry);
  c.needsUpdate = true;
  return c;
}

const std = (color: number, roughness: number, metalness = 0, extra: THREE.MeshStandardMaterialParameters = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });

export function createMaterials(tex: TextureSet) {
  return {
    concrete: std(0xc8cacd, 0.92, 0, { map: tiled(tex.concrete, 6, 4) }),
    plinth: std(0xb7b3ac, 0.95),
    cladding: std(0xdde1e5, 0.5, 0.35),
    claddingBand: std(0x39424f, 0.45, 0.4),
    parapet: std(0x2c333c, 0.5, 0.4),
    steel: std(0x9aa3ad, 0.42, 0.6),
    steelDark: std(0x4d5560, 0.45, 0.55),
    roof: std(0xa9afb6, 0.6, 0.35),
    skylight: std(0xd4e6f2, 0.08, 0.05, { transparent: true, opacity: 0.6 }),
    glass: std(0x7fa3ba, 0.06, 0.1, { transparent: true, opacity: 0.72 }),
    mullion: std(0x2d3239, 0.4, 0.6),
    rubber: std(0x1d2024, 0.95),
    leveler: std(0x6d727a, 0.5, 0.6),
    asphalt: std(0x50555b, 0.95, 0, { map: tiled(tex.asphalt, 20, 20) }),
    road: std(0x44484e, 0.95, 0, { map: tiled(tex.asphalt, 40, 2) }),
    paintWhite: std(0xf1f1ec, 0.7),
    paintYellow: std(0xe3bf3a, 0.6),
    paintGreen: std(0x5e9c6d, 0.7),
    grass: std(0x8ea46b, 1, 0, { map: tiled(tex.grass, 30, 30) }),
    ground: std(0x9aa98a, 1),
    foliage: std(0x5f7f4c, 0.95),
    foliageLight: std(0x75935a, 0.95),
    trunk: std(0x6b5644, 0.9),
    curb: std(0xb9b5ad, 0.9),
    sidewalk: std(0xcac6be, 0.9),
    rackUpright: std(0x2f5c9c, 0.45, 0.4),
    rackBeam: std(0xb6bdc5, 0.4, 0.6),
    pallet: std(0xae8b5d, 0.9),
    carton: std(0xffffff, 0.85),
    /** Single-mesh cartons (staged or carried loads); racked loads tint per instance instead. */
    cartonBrown: std(0xc4a06e, 0.85),
    conveyor: std(0x8b939d, 0.45, 0.5),
    roller: std(0xc3c9cf, 0.3, 0.75),
    benchTop: std(0xd9d3c5, 0.7),
    bollard: std(0xe3bf3a, 0.55, 0.2),
    fence: std(0x6e7680, 0.5, 0.55),
    fenceMesh: std(0x6e7680, 0.6, 0.4, { transparent: true, opacity: 0.35 }),
    pole: std(0x5b626b, 0.5, 0.5),
    lamp: std(0xf4f1e6, 0.3, 0, { emissive: new THREE.Color(0x6d6a5e) }),
    truck: std(0xeef0f2, 0.5, 0.2),
    cab: std(0x2f3a4a, 0.45, 0.45),
    windshield: std(0x1f2a36, 0.1, 0.2),
    tire: std(0x18191b, 0.9),
    car: std(0xffffff, 0.35, 0.5),
    sign: std(0x232931, 0.5, 0.3),
    forklift: std(0xe1b23a, 0.55, 0.2),
    // Personnel: hi-vis safety yellow, never the incident orange.
    hiVis: std(0xd8dc3c, 0.6),
    reflective: std(0xe9ecef, 0.3, 0.35),
    workShirt: std(0x3b4656, 0.85),
    trousers: std(0x272c33, 0.9),
    hardHat: std(0xf4f4f0, 0.4),
    skin: std(0xffffff, 0.75),
    forkliftDark: std(0x2b2f35, 0.6, 0.3),
    hvac: std(0xc5cad0, 0.5, 0.5),
    neighbor: std(0xc2c6cb, 0.7, 0.2),
    neighborRoof: std(0x9ea4ab, 0.7, 0.2),
  };
}

export type Materials = ReturnType<typeof createMaterials>;

/** Canvas sign texture with the fictional facility name. */
export function signTexture(title: string, subtitle: string): THREE.CanvasTexture {
  return canvasTexture(512, 128, (ctx) => {
    ctx.fillStyle = "#232931";
    ctx.fillRect(0, 0, 512, 128);
    ctx.fillStyle = "#f2f3f5";
    ctx.font = "600 46px system-ui, sans-serif";
    ctx.textBaseline = "middle";
    ctx.fillText(title, 28, 52);
    ctx.fillStyle = "#aeb6c0";
    ctx.font = "500 26px system-ui, sans-serif";
    ctx.fillText(subtitle, 30, 98);
  });
}

/** Small painted dock number plate. */
export function numberTexture(label: string): THREE.CanvasTexture {
  return canvasTexture(64, 64, (ctx) => {
    ctx.fillStyle = "#f3f4f5";
    ctx.fillRect(0, 0, 64, 64);
    ctx.fillStyle = "#232931";
    ctx.font = "700 34px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, 32, 34);
  });
}

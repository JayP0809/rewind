// Procedural Dallas hub scene. Written for Rewind; techniques (orbit
// controls, click-versus-drag raycasting, eased camera presets, see-through
// enclosure) were studied in mulyo-exhibit, whose code is unlicensed and was
// not copied. Geometry is generated from the shared zone fixtures.

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { Facility, Zone } from "@/rewind/model/types";
import { BUILDING, RACK, dockPositions, type Dock } from "@/rewind/spatial/layout";
import { constrainCamera, exteriorView, interiorView, type CameraMode, type View } from "@/rewind/spatial/camera";
import { bayAtX, bayId, bayObject, cyclePick, parseBayId, type SlotSpan, type WorldObject } from "@/rewind/spatial/objects";
import { summarizeFrames, type FrameSummary } from "@/lib/frame-stats";
import { INITIAL_ACTIVITY, activityReducer, clipTime, type ActivityAction, type ActivityState, type ActorPlan, type EventClip } from "@/rewind/activity/activity";
import { ActivityLayer } from "./world/activity";
import { createMaterials, createTextures } from "./world/materials";
import { buildEnvelope, type Envelope, type WallSide } from "./world/envelope";
import { buildInterior } from "./world/interior";
import { buildSite } from "./world/site";
import { instanced, mesh as meshAt, UNIT, type Place } from "./world/kit";

export type SceneTheme = "light" | "dark";
export type CameraPreset = "orbit" | "plan" | "aerial";

export interface Anchor {
  id: string;
  x: number;
  y: number;
  visible: boolean;
}

export interface SceneOptions {
  facility: Facility;
  zones: readonly Zone[];
  theme: SceneTheme;
  reducedMotion: boolean;
  /** Fill ratio 0..1 per stock zone, derived from ledger units. */
  fill: Record<string, number>;
  incidentZoneId: string | null;
  /** Called with the id of the clicked operational object: a zone id, a rack row, dock, equipment or vehicle id, or null. */
  onSelect: (objectId: string | null) => void;
  /** Called when the pointer moves over a different operational object. */
  onHover?: (objectId: string | null) => void;
  /** Selectable operational objects. Without them only zone floors are selectable. */
  objects?: readonly WorldObject[];
  /** Seeded rack slotting: which SKU occupies which bays of which row. */
  slotting?: readonly SlotSpan[];
  /** Fill 0..1 per slotting span, from ledger units; replaces the zone-level fill when given. */
  locationFill?: Record<string, number>;
  /** The scenario incident's span, used to place the beacon even before the incident is open. */
  incidentSpanId?: string | null;
  onAnchors: (anchors: Anchor[]) => void;
  /** Called if the browser drops the WebGL context, so the page can switch to its 2D fallback. */
  onContextLost?: () => void;
  /** Ambient plans and ledger-linked event clips to animate. */
  activity?: { ambient: ActorPlan[]; clips: EventClip[] };
  /** Called when the activity status changes (not every frame). */
  onActivity?: (status: ActivityStatus) => void;
  /** "transparent" leaves out the surrounding site so the page shows behind the building (landing concepts). */
  backdrop?: "site" | "transparent";
  /** The camera can be turned and zoomed, but nothing in the scene reacts to the pointer and it cannot be panned away. */
  viewOnly?: boolean;
}

/** Activity status for page controls. Visual state only; never business state. */
export interface ActivityStatus {
  playing: boolean;
  ambient: boolean;
  reducedMotion: boolean;
  /** Most recently started clip, if any. */
  clipId: string | null;
  clipState: "idle" | "running" | "finished";
}

/**
 * UI-theme presentation only. Physical materials (concrete, steel, glass,
 * cardboard) are constant and live in world/materials.ts. The simulated time
 * of day is fixed daylight ; the dark theme lowers exposure
 * and darkens the surroundings, it does not turn the scene into night.
 */
const PALETTE = {
  light: {
    background: 0xdde4ec,
    tile: 0xd2d5d9,
    tileHover: 0xd5dcff,
    tileSelected: 0xb3bfff,
    tileIncident: 0xf6c0ae,
    beam: 0x2440f0,
    incident: 0xf2542d,
    recovered: 0xa9cbb7,
    line: 0x101318,
    hemiSky: 0xf2f5fa,
    hemiGround: 0x8f9a86,
    hemi: 1.05,
    sun: 2.6,
    fill: 0.45,
    exposure: 1.0,
  },
  dark: {
    background: 0x0b0e12,
    tile: 0xd2d5d9,
    tileHover: 0xa9b5ff,
    tileSelected: 0x7088ff,
    tileIncident: 0xff9c7e,
    beam: 0x7088ff,
    incident: 0xff6a3d,
    recovered: 0xa9cbb7,
    line: 0xeceef1,
    hemiSky: 0xb8c4e0,
    hemiGround: 0x30363d,
    hemi: 0.85,
    sun: 2.2,
    fill: 0.3,
    exposure: 0.62,
  },
} as const;

type Palette = (typeof PALETTE)[SceneTheme];
type PaletteKey = { [K in keyof Palette]: Palette[K] extends number ? K : never }[keyof Palette];

const CARTON_TONES = [0xc9a574, 0xbd9864, 0xd3b483, 0xb48f5f, 0xdccbaa].map((c) => new THREE.Color(c));

/** Deterministic shuffle so slot fill looks organic but never changes between renders. */
function seededOrder(n: number, seed: number): number[] {
  const order = Array.from({ length: n }, (_, i) => i);
  let s = seed;
  for (let i = n - 1; i > 0; i--) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const j = s % (i + 1);
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return order;
}

interface SpanSlots {
  span: SlotSpan;
  slots: number[];
  /** Deterministic fill order within the span. */
  order: number[];
}

interface RackSet {
  zoneId: string;
  rows: number;
  bays: number;
  levels: number;
  spans: SpanSlots[];
  loads: THREE.InstancedMesh;
  pallets: THREE.InstancedMesh;
  slotCount: number;
  incidentSlots: Set<number>;
  order: number[];
  /** Each slot's placed matrix, captured at build time. */
  base: THREE.Matrix4[];
  palletBase: THREE.Matrix4[];
  /** Per-slot carton tone (physical variation, not data). */
  tones: THREE.Color[];
  /** Span id each slot belongs to (null for unassigned rows). */
  slotSpan: (string | null)[];
}

/** Result of the frame-time diagnostic: the summary plus the conditions it ran under. */
export interface MeasureResult extends FrameSummary {
  canvas: [number, number];
  pixelRatio: number;
  calls: number;
  triangles: number;
  cameraMode: CameraMode;
  reducedMotion: boolean;
  at: string;
}

export class WarehouseScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private hemi: THREE.HemisphereLight;
  private sun: THREE.DirectionalLight;
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private frame = 0;
  private clock = new THREE.Clock();
  private themed: { material: THREE.Material & { color: THREE.Color }; key: PaletteKey }[] = [];
  private tiles = new Map<string, THREE.Mesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>>();
  private outlines = new Map<string, THREE.LineSegments<THREE.EdgesGeometry, THREE.LineBasicMaterial>>();
  private pickables: THREE.Object3D[] = [];
  private racks: RackSet[] = [];
  private tex = createTextures();
  private M = createMaterials(this.tex);
  private docks: Dock[] = [];
  private envelope!: Envelope;
  private enclosure = false;
  private cutawayKey = "";
  private fillLight = new THREE.DirectionalLight(0xffffff, 0.4);
  private dimensions = new THREE.Group();
  private beacon = new THREE.Group();
  /** People and vehicles (decorative); posed from the pure activity model. */
  private activityLayer: ActivityLayer | null = null;
  private activity: ActivityState = INITIAL_ACTIVITY;
  private activityKey = "";
  private lastFrameAt = 0;
  /** Rendered frames since mount (dev stats: proves the loop is alive). */
  private frames = 0;
  /** performance.now() when this scene was constructed (dev stats). */
  private mountedAt = performance.now();
  private heat: Record<string, string | null> | null = null;
  private tween: { fromPos: THREE.Vector3; toPos: THREE.Vector3; fromTarget: THREE.Vector3; toTarget: THREE.Vector3; start: number; duration: number; via?: THREE.Vector3; mode: CameraMode } | null = null;
  private down: { x: number; y: number } | null = null;
  private hovered: string | null = null;
  private selected: string | null = null;
  private affected = new Set<string>();
  private related = new Set<string>();
  private objectsById = new Map<string, WorldObject>();
  private selectables = new Map<string, { outline: THREE.LineSegments<THREE.EdgesGeometry, THREE.LineBasicMaterial> | THREE.BoxHelper; vehicle?: THREE.Object3D }>();
  private locationFill: Record<string, number> | null = null;
  private cameraMode: CameraMode = "exterior";
  private bayOutline: THREE.LineSegments<THREE.EdgesGeometry, THREE.LineBasicMaterial> | null = null;
  private lastClick: { x: number; y: number; t: number } | null = null;
  private createdAt = performance.now();
  private firstFrameMs: number | null = null;
  private measuring: { until: number; deltas: number[]; cpu: number[]; hidden: boolean; unfocused: boolean; orbit: boolean; resolve: (r: MeasureResult) => void } | null = null;
  private incidentZoneId: string | null;
  private recoveredFlashUntil = 0;
  private theme: SceneTheme;
  private reducedMotion: boolean;
  private fill: Record<string, number>;
  private anchorPoints: { id: string; point: THREE.Vector3 }[] = [];
  private resizeObserver: ResizeObserver;
  private disposed = false;

  /** Live instances, for leak checks during development (window.__rewindLiveScenes). */
  static live = 0;

  constructor(private container: HTMLElement, private opts: SceneOptions) {
    WarehouseScene.live += 1;
    if (process.env.NODE_ENV !== "production") {
      const w = window as unknown as { __rewindLiveScenes?: () => number; __rewindSceneStats?: () => unknown; __rewindScreenOf?: (id: string) => { x: number; y: number } | null };
      w.__rewindLiveScenes = () => WarehouseScene.live;
      w.__rewindSceneStats = () => this.getStats();
      // Development aid: where an object's center is on screen (client pixels), to drive real pointer tests.
      w.__rewindScreenOf = (id) => {
        const o = this.objectsById.get(id);
        if (!o) return null;
        const v = new THREE.Vector3((o.rect.x0 + o.rect.x1) / 2, Math.max(o.height / 2, 0.1), (o.rect.z0 + o.rect.z1) / 2).project(this.camera);
        const r = this.renderer.domElement.getBoundingClientRect();
        return { x: r.left + (v.x * 0.5 + 0.5) * r.width, y: r.top + (-v.y * 0.5 + 0.5) * r.height };
      };
    }
    this.theme = opts.theme;
    this.reducedMotion = opts.reducedMotion;
    this.activity = activityReducer(INITIAL_ACTIVITY, { type: "setReducedMotion", on: opts.reducedMotion });
    this.fill = opts.fill;
    this.locationFill = opts.locationFill ?? null;
    this.incidentZoneId = opts.incidentZoneId;
    for (const o of opts.objects ?? []) this.objectsById.set(o.id, o);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: opts.backdrop === "transparent", powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.domElement.style.display = "block";
    this.renderer.domElement.setAttribute("aria-hidden", "true");
    container.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(32, 1, 0.5, 600);
    this.camera.position.set(-66, 58, 66);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.enablePan = !opts.viewOnly;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 22;
    this.controls.maxDistance = 190;
    this.controls.maxPolarAngle = Math.PI * 0.46;
    this.controls.target.set(-7, 0, 3);
    this.controls.addEventListener("start", () => {
      // A user drag takes over: settle in the mode the move was heading for.
      if (this.tween && this.cameraMode !== this.tween.mode) this.setCameraMode(this.tween.mode);
      this.tween = null;
    });

    this.hemi = new THREE.HemisphereLight(0xffffff, 0xcccccc, 1);
    this.sun = new THREE.DirectionalLight(0xffffff, 2);
    // Fixed daylight from the south-west; one 2048 shadow map covers the
    // building, both yards and the annex.
    this.sun.position.set(-44, 70, 34);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.camera.left = -64;
    this.sun.shadow.camera.right = 64;
    this.sun.shadow.camera.top = 46;
    this.sun.shadow.camera.bottom = -46;
    this.sun.shadow.camera.far = 220;
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.03;
    this.fillLight.position.set(50, 40, -40);
    this.scene.add(this.hemi, this.sun, this.fillLight);

    this.build();
    this.applyTheme();
    this.applyFill();

    const el = this.renderer.domElement;
    el.addEventListener("pointerdown", this.onPointerDown);
    el.addEventListener("pointerup", this.onPointerUp);
    el.addEventListener("pointermove", this.onPointerMove);
    el.addEventListener("pointerleave", this.onPointerLeave);
    el.addEventListener("webglcontextlost", this.onContextLost);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
    const start = this.pose("orbit");
    this.camera.position.copy(start.pos);
    this.controls.target.copy(start.target);
    this.loop();
  }

  // ---------- construction ----------

  private mat(key: PaletteKey, extra: THREE.MeshStandardMaterialParameters = {}) {
    const material = new THREE.MeshStandardMaterial({ roughness: 0.82, metalness: 0.02, ...extra });
    this.themed.push({ material, key });
    return material;
  }

  private box(w: number, h: number, d: number, material: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D, zoneId?: string) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    if (zoneId) {
      mesh.userData.zoneId = zoneId;
      this.pickables.push(mesh);
    }
    parent.add(mesh);
    return mesh;
  }

  private build() {
    const M = this.M;
    const { w: W, d: D } = this.opts.facility.size;
    this.docks = dockPositions(this.opts.zones);

    if (this.opts.backdrop !== "transparent") this.scene.add(buildSite(M, this.docks));

    // Concrete slab (physical material in both themes).
    const slab = new THREE.Mesh(new THREE.BoxGeometry(W + 0.6, 0.4, D + 0.6), M.concrete);
    slab.position.set(0, -0.2, 0);
    slab.receiveShadow = true;
    slab.userData.decorative = true;
    this.scene.add(slab);

    // Zone floor tiles: the primary selection targets (semantic, not decorative).
    for (const zone of this.opts.zones) {
      const tileMat = new THREE.MeshStandardMaterial({ roughness: 0.9 });
      const tile = new THREE.Mesh(new THREE.PlaneGeometry(zone.rect.w, zone.rect.d), tileMat);
      tile.rotation.x = -Math.PI / 2;
      tile.position.set(zone.rect.x, 0.015, zone.rect.z);
      tile.receiveShadow = true;
      tile.userData.zoneId = zone.id;
      this.tiles.set(zone.id, tile);
      this.pickables.push(tile);
      this.scene.add(tile);

      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(zone.rect.w, 0.04, zone.rect.d)),
        new THREE.LineBasicMaterial({ transparent: true, opacity: 0 }),
      );
      edges.position.set(zone.rect.x, 0.05, zone.rect.z);
      this.outlines.set(zone.id, edges);
      this.scene.add(edges);

      this.anchorPoints.push({ id: zone.id, point: new THREE.Vector3(zone.rect.x, 0.2, zone.rect.z) });

      if (zone.kind === "storage") this.buildRacks(zone, RACK.storage);
      if (zone.kind === "picking") this.buildRacks(zone, RACK.picking);
    }

    this.envelope = buildEnvelope(M, this.tex, this.docks);
    for (const wall of Object.values(this.envelope.walls)) this.scene.add(wall.low, wall.full);
    this.scene.add(this.envelope.roof, this.envelope.fixed);
    this.scene.add(buildInterior(M, this.opts.zones, this.docks));

    // Parked trailers (static context, not shipments). D7's trailer is the
    // dispatch clip's own truck when activity is on, so it can drive away.
    const clipTrucks = this.opts.activity ? ["D7"] : [];
    const parked = this.opts.backdrop === "transparent" ? [] : ["D1", "D4", "D7"];
    for (const id of parked.filter((d) => !clipTrucks.includes(d))) {
      const dk = this.docks.find((d) => d.id === id);
      if (!dk) continue;
      const truck = this.buildTruck();
      truck.position.set(dk.x + dk.outward.x * 0.6, 0, dk.z);
      truck.rotation.y = dk.outward.x > 0 ? Math.PI : 0;
      this.scene.add(truck);
    }

    this.buildDimensions(W, D);
    this.buildBeacon();
    if (this.opts.activity) {
      this.activityLayer = new ActivityLayer(M, this.opts.zones, this.opts.activity.ambient, this.opts.activity.clips);
      this.scene.add(this.activityLayer.group);
      this.activityLayer.update(this.activity);
    }
    this.buildSelectables();
  }

  /**
   * Operational objects: an invisible pick box per rack row, dock and piece of
   * equipment, each with an outline that shows hover, selection and affected
   * states, and the event trailers from the activity layer. Decorative objects
   * (people, ambient forklifts, trees, markings) stay unselectable.
   */
  private buildSelectables() {
    const hiddenMat = new THREE.MeshBasicMaterial({ visible: false });
    for (const o of this.objectsById.values()) {
      if (o.kind === "zone" || o.kind === "vehicle") continue;
      const w = o.rect.x1 - o.rect.x0;
      const d = o.rect.z1 - o.rect.z0;
      const geo = new THREE.BoxGeometry(w, o.height, d);
      const pick = new THREE.Mesh(geo, hiddenMat);
      pick.position.set((o.rect.x0 + o.rect.x1) / 2, o.height / 2, (o.rect.z0 + o.rect.z1) / 2);
      pick.userData.objectId = o.id;
      this.pickables.push(pick);
      this.scene.add(pick);
      const outline = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ transparent: true, opacity: 0, depthTest: false }));
      outline.position.copy(pick.position);
      outline.renderOrder = 6;
      this.scene.add(outline);
      this.selectables.set(o.id, { outline });
    }
    if (this.opts.objects) {
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), new THREE.LineBasicMaterial({ transparent: true, opacity: 1, depthTest: false }));
      edges.renderOrder = 7;
      edges.visible = false;
      edges.userData.decorative = true;
      edges.raycast = () => {};
      this.scene.add(edges);
      this.bayOutline = edges;
    }
    // Event trailers are selectable only where the page handles object ids (the command center).
    if (this.activityLayer && this.opts.objects) {
      for (const v of this.activityLayer.selectable()) {
        for (const m of v.meshes) {
          m.userData.objectId = v.id;
          this.pickables.push(m);
        }
        const helper = new THREE.BoxHelper(v.group, 0x000000);
        (helper.material as THREE.LineBasicMaterial).transparent = true;
        (helper.material as THREE.LineBasicMaterial).opacity = 0;
        (helper.material as THREE.LineBasicMaterial).depthTest = false;
        helper.renderOrder = 6;
        helper.userData.decorative = true;
        helper.raycast = () => {};
        this.scene.add(helper);
        this.selectables.set(v.id, { outline: helper, vehicle: v.group });
      }
    }
  }

  /** Rack geometry follows the shared RACK layout, which also validates actor paths. */
  private buildRacks(zone: Zone, cfg: { rows: number; bays: number; levels: number; rowSpacing: number }) {
    const M = this.M;
    const { rows, bays, levels, rowSpacing } = cfg;
    const group = new THREE.Group();
    const bayW = (zone.rect.w - 2) / bays;
    const { depth, levelH } = RACK;
    const firstRowZ = zone.rect.z - ((rows - 1) * rowSpacing) / 2;
    const x0 = zone.rect.x - zone.rect.w / 2 + 1;
    const height = levels * levelH + 0.35;

    const uprights: Place[] = [];
    const bracing: Place[] = [];
    const beams: Place[] = [];
    const palletPlaces: Place[] = [];
    const loadPlaces: Place[] = [];
    const panel = 1.3;
    const diag = Math.hypot(depth, panel);
    const angle = Math.atan2(depth, panel);
    for (let r = 0; r < rows; r++) {
      const z = firstRowZ + r * rowSpacing;
      for (let i = 0; i <= bays; i++) {
        const x = x0 + i * bayW;
        for (const side of [-1, 1]) uprights.push({ x, y: height / 2, z: z + (side * depth) / 2, sx: 0.09, sy: height, sz: 0.09 });
        // Zig-zag frame bracing between the front and back uprights.
        for (let k = 0; k * panel + panel <= height; k++) {
          bracing.push({ x, y: k * panel + panel / 2 + 0.1, z, rx: k % 2 ? angle : -angle, sx: 0.035, sy: diag, sz: 0.035 });
        }
      }
      for (let i = 0; i < bays; i++) {
        for (let l = 0; l < levels; l++) {
          const y = 0.25 + l * levelH;
          for (const side of [-1, 1]) beams.push({ x: x0 + (i + 0.5) * bayW, y, z: z + (side * depth) / 2, sx: bayW, sy: 0.11, sz: 0.06 });
          palletPlaces.push({ x: x0 + (i + 0.5) * bayW, y: y + 0.13, z, sx: bayW * 0.82, sy: 0.14, sz: depth * 0.92 });
          loadPlaces.push({ x: x0 + (i + 0.5) * bayW, y: y + 0.2 + (levelH * 0.56) / 2, z, sx: bayW * 0.78, sy: levelH * 0.56, sz: depth * 0.84 });
        }
      }
    }

    const uprightMesh = instanced(UNIT.box, M.rackUpright, uprights);
    const braceMesh = instanced(UNIT.box, M.rackUpright, bracing, { castShadow: false });
    const beamMesh = instanced(UNIT.box, M.rackBeam, beams);
    const slotCount = rows * bays * levels;
    const pallets = instanced(UNIT.box, M.pallet, palletPlaces);
    const loads = instanced(UNIT.box, M.carton, loadPlaces);
    loads.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(slotCount * 3), 3);

    // Racks are selected through invisible row pickers (see buildSelectables). Without
    // objects supplied, the parts keep selecting their zone, by default.
    if (!this.opts.objects) {
      for (const m of [uprightMesh, beamMesh, pallets, loads]) {
        m.userData.zoneId = zone.id;
        this.pickables.push(m);
      }
    }
    group.add(uprightMesh, braceMesh, beamMesh, pallets, loads);

    // Slotting: which slots belong to which SKU span (rows run along x, then bays, then levels).
    const spans: SpanSlots[] = (this.opts.slotting ?? [])
      .filter((sp) => sp.zoneId === zone.id)
      .map((span) => {
        const slots: number[] = [];
        for (let b = span.bayFrom - 1; b < span.bayTo; b++) for (let l = 0; l < levels; l++) slots.push(((span.row - 1) * bays + b) * levels + l);
        return { span, slots, order: seededOrder(slots.length, zone.id.length * 131 + span.row * 17 + span.bayFrom).map((i) => i) };
      });
    const incidentSlots = new Set<number>();
    const incidentSpan = spans.find((sp) => sp.span.id === this.opts.incidentSpanId);
    if (incidentSpan) {
      for (const slot of incidentSpan.slots) incidentSlots.add(slot);
      // Beacon above the middle of the incident SKU's bays.
      const row = incidentSpan.span.row - 1;
      const bx = x0 + ((incidentSpan.span.bayFrom - 1 + incidentSpan.span.bayTo) / 2) * bayW;
      const bz = firstRowZ + row * rowSpacing;
      this.beacon.position.set(bx, height + 0.4, bz);
      this.anchorPoints.push({ id: "incident", point: new THREE.Vector3(bx, height + 2.6, bz) });
    } else if (!this.opts.slotting && zone.id === this.opts.incidentZoneId) {
      // Legacy placement when no slotting is supplied.
      for (const bay of [2, 3]) for (let l = 0; l < levels; l++) incidentSlots.add((1 * bays + bay) * levels + l);
      const bx = x0 + 3 * bayW;
      this.beacon.position.set(bx, height + 0.4, firstRowZ + rowSpacing);
      this.anchorPoints.push({ id: "incident", point: new THREE.Vector3(bx, height + 2.6, firstRowZ + rowSpacing) });
    }
    const capture = (mesh: THREE.InstancedMesh) =>
      Array.from({ length: slotCount }, (_, i) => {
        const placed = new THREE.Matrix4();
        mesh.getMatrixAt(i, placed);
        return placed;
      });
    const order = seededOrder(slotCount, zone.id.length * 7919 + rows);
    this.racks.push({
      zoneId: zone.id,
      rows,
      bays,
      levels,
      spans,
      loads,
      pallets,
      slotCount,
      incidentSlots,
      order,
      base: capture(loads),
      palletBase: capture(pallets),
      tones: order.map((o) => CARTON_TONES[o % CARTON_TONES.length]!),
      slotSpan: (() => {
        const map: (string | null)[] = Array.from({ length: slotCount }, () => null);
        for (const sp of spans) for (const slot of sp.slots) map[slot] = sp.span.id;
        return map;
      })(),
    });
    this.scene.add(group);
  }

  /** Articulated tractor and trailer. Origin at the trailer's rear, cab toward local -x. */
  private buildTruck(): THREE.Group {
    const M = this.M;
    const t = new THREE.Group();
    t.add(meshAt(new THREE.BoxGeometry(13.4, 2.9, 2.5), M.truck, -6.9, 2.75, 0));
    t.add(meshAt(new THREE.BoxGeometry(13.2, 0.25, 1.1), M.steelDark, -6.9, 1.2, 0));
    t.add(meshAt(new THREE.BoxGeometry(2.4, 2.7, 2.45), M.cab, -15.0, 2.25, 0));
    t.add(meshAt(new THREE.BoxGeometry(0.06, 1.0, 2.1), M.windshield, -16.23, 2.85, 0, false));
    t.add(meshAt(new THREE.BoxGeometry(3.4, 0.5, 2.3), M.steelDark, -15.4, 0.95, 0));
    const wheels: Place[] = [];
    for (const x of [-1.3, -2.6, -3.9, -13.2, -15.8]) for (const z of [-1.05, 1.05]) wheels.push({ x, y: 0.52, z, rx: Math.PI / 2, sx: 1.0, sy: 0.4, sz: 1.0 });
    t.add(instanced(UNIT.cylinder, M.tire, wheels));
    t.traverse((o) => {
      o.userData.decorative = true;
    });
    return t;
  }

  private buildDimensions(W: number, D: number) {
    const lineMat = new THREE.LineBasicMaterial({ transparent: true, opacity: 0.6 });
    this.themed.push({ material: lineMat, key: "line" });
    const pts: THREE.Vector3[] = [];
    const y = 0.06;
    const off = 2.4;
    const tick = 0.7;
    pts.push(new THREE.Vector3(-W / 2, y, -D / 2 - off), new THREE.Vector3(W / 2, y, -D / 2 - off));
    pts.push(new THREE.Vector3(-W / 2, y, -D / 2 - off - tick), new THREE.Vector3(-W / 2, y, -D / 2 - off + tick));
    pts.push(new THREE.Vector3(W / 2, y, -D / 2 - off - tick), new THREE.Vector3(W / 2, y, -D / 2 - off + tick));
    const ex = W / 2 + off + 14;
    pts.push(new THREE.Vector3(ex, y, -D / 2), new THREE.Vector3(ex, y, D / 2));
    pts.push(new THREE.Vector3(ex - tick, y, -D / 2), new THREE.Vector3(ex + tick, y, -D / 2));
    pts.push(new THREE.Vector3(ex - tick, y, D / 2), new THREE.Vector3(ex + tick, y, D / 2));
    // Wall height reference on the north-west corner.
    pts.push(new THREE.Vector3(-W / 2 - off, 0, -D / 2 - off), new THREE.Vector3(-W / 2 - off, BUILDING.wallHeight, -D / 2 - off));
    this.dimensions.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), lineMat));
    this.dimensions.visible = false;
    this.scene.add(this.dimensions);
    this.anchorPoints.push({ id: "dim-w", point: new THREE.Vector3(0, y, -D / 2 - off) });
    this.anchorPoints.push({ id: "dim-d", point: new THREE.Vector3(ex, y, 0) });
    this.anchorPoints.push({ id: "dim-h", point: new THREE.Vector3(-W / 2 - off, BUILDING.wallHeight / 2, -D / 2 - off) });
  }

  private buildBeacon() {
    const mat = this.mat("incident", { emissive: new THREE.Color(0x000000) });
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2, 8), mat);
    stem.position.y = 1;
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.9, 0.09, 8, 40), mat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 2.1;
    ring.name = "ring";
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.28, 16, 12), mat);
    cap.position.y = 2.1;
    this.beacon.add(stem, ring, cap);
    this.beacon.visible = this.incidentZoneId !== null;
    this.scene.add(this.beacon);
  }

  // ---------- activity (visual only; never touches the ledger) ----------

  /** Applies an activity action (play, pause, ambient, replay, stop, reset). */
  dispatchActivity(action: ActivityAction) {
    this.activity = activityReducer(this.activity, action);
    this.activityLayer?.update(this.activity);
    this.emitActivity();
  }

  /** Restarts an event clip from the beginning. Replaying never posts anything. */
  replayClip(clipId: string) {
    this.dispatchActivity({ type: "replay", clipId });
  }

  stopClips() {
    this.dispatchActivity({ type: "stop" });
  }

  getActivity(): ActivityStatus {
    const clips = this.opts.activity?.clips ?? [];
    const started = Object.entries(this.activity.clips).sort((a, b) => b[1] - a[1])[0];
    const clip = started ? clips.find((c) => c.id === started[0]) ?? null : null;
    const t = clip ? clipTime(this.activity, clip) : null;
    return {
      playing: this.activity.playing,
      ambient: this.activity.ambient,
      reducedMotion: this.activity.reducedMotion,
      clipId: clip?.id ?? null,
      clipState: !clip || t === null ? "idle" : this.activity.reducedMotion || t < clip.duration ? "running" : "finished",
    };
  }

  private emitActivity() {
    if (!this.opts.onActivity) return;
    const status = this.getActivity();
    const key = JSON.stringify(status);
    if (key === this.activityKey) return;
    this.activityKey = key;
    this.opts.onActivity(status);
  }

  /**
   * Dynamic cutaway: walls between the camera and the interior drop to the
   * plinth; the others stay full height. With "Walls and roof" on, every wall
   * and the roof are shown. From straight above, all walls stay full.
   */
  private updateCutaway(force = false) {
    if (force) this.cutawayKey = "";
    const c = this.camera.position.clone().sub(this.controls.target);
    const horiz = Math.hypot(c.x, c.z);
    const topDown = horiz < Math.abs(c.y) * 0.35;
    const sides = Object.entries(this.envelope.walls) as [WallSide, Envelope["walls"][WallSide]][];
    const inside = this.cameraMode === "interior";
    const front = sides.map(([, w]) => !inside && !this.enclosure && !topDown && (c.x * w.normal.x + c.z * w.normal.z) / Math.max(horiz, 1e-6) > 0.2);
    const key = `${this.enclosure}|${inside}|${front.join(",")}`;
    if (key === this.cutawayKey) return;
    this.cutawayKey = key;
    sides.forEach(([, w], i) => {
      w.low.visible = front[i]!;
      w.full.visible = !front[i]!;
    });
    this.envelope.roof.visible = this.enclosure;
  }

  // ---------- state application ----------

  private applyTheme() {
    const p = PALETTE[this.theme];
    const open = this.opts.backdrop === "transparent";
    this.scene.background = open ? null : new THREE.Color(p.background);
    this.scene.fog = open ? null : new THREE.Fog(p.background, 170, 420);
    this.renderer.toneMappingExposure = p.exposure;
    this.hemi.color.set(p.hemiSky);
    this.hemi.groundColor.set(p.hemiGround);
    this.hemi.intensity = p.hemi;
    this.sun.intensity = p.sun;
    this.fillLight.intensity = p.fill;
    for (const { material, key } of this.themed) material.color.set(p[key]);
    for (const line of this.outlines.values()) line.material.color.set(p.beam);
    this.applyTiles();
    this.applyFill();
  }

  private zoneOfId(id: string | null): string | null {
    if (!id) return null;
    const bay = parseBayId(id);
    if (bay) return bay.zoneId;
    return this.tiles.has(id) ? id : this.objectsById.get(id)?.zoneId ?? null;
  }

  private applyTiles() {
    const p = PALETTE[this.theme];
    const selZone = this.zoneOfId(this.selected);
    const selIsZone = this.selected !== null && this.tiles.has(this.selected);
    const hovZone = this.zoneOfId(this.hovered);
    const hovIsZone = this.hovered !== null && this.tiles.has(this.hovered);
    for (const [id, tile] of this.tiles) {
      if (this.heat) {
        // Heatmap mode: tile color comes from the metric; selection shows as an outline only.
        tile.material.color.set(this.heat[id] ?? p.tile);
      } else {
        let color: number = p.tile;
        if (id === this.incidentZoneId) color = p.tileIncident;
        if (id === hovZone && hovIsZone) color = p.tileHover;
        // A selected rack, dock or piece of equipment tints its zone as context only.
        if (id === selZone) color = selIsZone ? p.tileSelected : p.tileHover;
        tile.material.color.set(color);
      }
      const outline = this.outlines.get(id);
      if (outline) outline.material.opacity = selIsZone && id === selZone ? 1 : id === hovZone && hovIsZone ? 0.5 : id === selZone ? 0.35 : 0;
    }
    this.applyOutlines();
  }

  /** Selected, hovered and affected outlines for racks, docks, equipment and event trailers. */
  private applyOutlines() {
    const p = PALETTE[this.theme];
    const bay = this.selected && this.bayOutline ? bayObject(this.opts.zones, this.selected) : null;
    if (this.bayOutline) {
      this.bayOutline.visible = bay !== null;
      if (bay) {
        this.bayOutline.position.set((bay.rect.x0 + bay.rect.x1) / 2, bay.height / 2, (bay.rect.z0 + bay.rect.z1) / 2);
        this.bayOutline.scale.set(bay.rect.x1 - bay.rect.x0, bay.height, bay.rect.z1 - bay.rect.z0);
        this.bayOutline.material.color.set(p.beam);
      }
    }
    for (const [id, entry] of this.selectables) {
      const material = entry.outline.material as THREE.LineBasicMaterial;
      const parentOfSelected = this.selected ? parseBayId(this.selected)?.rowId : undefined;
      if (id === this.selected) {
        material.color.set(p.beam);
        material.opacity = 1;
      } else if (id === parentOfSelected) {
        material.color.set(p.beam);
        material.opacity = 0.4;
      } else if (this.affected.has(id)) {
        material.color.set(p.incident);
        material.opacity = 0.95;
      } else if (this.related.has(id)) {
        material.color.set(p.recovered);
        material.opacity = 0.95;
      } else if (id === this.hovered) {
        material.color.set(p.beam);
        material.opacity = 0.6;
      } else material.opacity = 0;
      if (entry.outline instanceof THREE.BoxHelper) entry.outline.visible = material.opacity > 0;
      else entry.outline.visible = material.opacity > 0;
    }
  }

  private applyFill() {
    const p = PALETTE[this.theme];
    const now = performance.now();
    const hidden = new THREE.Matrix4().makeScale(0, 0, 0);
    const color = new THREE.Color();
    const useSpans = this.locationFill !== null && !!this.opts.slotting;
    for (const rack of this.racks) {
      let visible: Set<number>;
      if (useSpans) {
        visible = new Set();
        for (const sp of rack.spans) {
          const ratio = Math.max(0, Math.min(1, this.locationFill![sp.span.id] ?? 0));
          for (const k of sp.order.slice(0, Math.round(ratio * sp.slots.length))) visible.add(sp.slots[k]!);
        }
      } else {
        const ratio = Math.max(0, Math.min(1, this.fill[rack.zoneId] ?? 0));
        visible = new Set(rack.order.slice(0, Math.round(ratio * rack.slotCount)));
        for (const s of rack.incidentSlots) visible.add(s);
      }
      const perRow = rack.bays * rack.levels;
      for (let i = 0; i < rack.slotCount; i++) {
        // Loads and their pallets appear together; fill follows ledger units.
        rack.loads.setMatrixAt(i, visible.has(i) ? rack.base[i]! : hidden);
        rack.pallets.setMatrixAt(i, visible.has(i) ? rack.palletBase[i]! : hidden);
        color.copy(rack.tones[i]!);
        const span = rack.slotSpan[i] ?? null;
        const rowId = `${rack.zoneId}:R${Math.floor(i / perRow) + 1}`;
        const selBay = this.selected ? parseBayId(this.selected) : null;
        const bayNo = Math.floor((i % perRow) / rack.levels) + 1;
        if (rowId === this.selected || (span !== null && span === this.selected)) color.lerp(new THREE.Color(p.beam), 0.45);
        else if (selBay && selBay.rowId === rowId) color.lerp(new THREE.Color(p.beam), selBay.bay === bayNo ? 0.75 : 0.18);
        const open = rack.incidentSlots.has(i) && rack.zoneId === this.incidentZoneId;
        if (open || (span !== null && this.affected.has(span))) color.set(p.incident);
        else if (rack.incidentSlots.has(i) && now < this.recoveredFlashUntil) color.set(p.recovered);
        rack.loads.setColorAt(i, color);
      }
      rack.loads.instanceMatrix.needsUpdate = true;
      rack.pallets.instanceMatrix.needsUpdate = true;
      if (rack.loads.instanceColor) rack.loads.instanceColor.needsUpdate = true;
    }
  }

  setTheme(theme: SceneTheme) {
    this.theme = theme;
    this.applyTheme();
  }

  setReducedMotion(reduced: boolean) {
    this.reducedMotion = reduced;
    this.dispatchActivity({ type: "setReducedMotion", on: reduced });
  }

  /** Selects a zone, rack row, dock, equipment or vehicle by object id. */
  setSelected(id: string | null) {
    this.selected = id;
    this.applyTiles();
    this.applyFill();
  }

  /** Objects physically affected by an incident or a transaction: outlined and, for rack spans, colored. */
  setAffected(ids: readonly string[]) {
    const next = new Set(ids);
    if (next.size === this.affected.size && [...next].every((x) => this.affected.has(x))) return;
    this.affected = next;
    this.applyOutlines();
    this.applyFill();
  }

  /** Objects tied to the transaction being followed: outlined in a distinct color from affected ones. */
  setRelated(ids: readonly string[]) {
    const next = new Set(ids);
    if (next.size === this.related.size && [...next].every((x) => this.related.has(x))) return;
    this.related = next;
    this.applyOutlines();
  }

  setLocationFill(fill: Record<string, number>) {
    this.locationFill = fill;
    this.applyFill();
  }

  setFill(fill: Record<string, number>) {
    this.fill = fill;
    this.applyFill();
  }

  setIncident(zoneId: string | null) {
    const resolved = this.incidentZoneId !== null && zoneId === null;
    this.incidentZoneId = zoneId;
    this.beacon.visible = zoneId !== null;
    if (resolved && !this.reducedMotion) this.recoveredFlashUntil = performance.now() + 2400;
    this.applyTiles();
    this.applyFill();
  }

  /** Zone id to CSS hex color, or null to leave heatmap mode. */
  setHeat(heat: Record<string, string | null> | null) {
    this.heat = heat;
    this.applyTiles();
  }

  /** Turns, tilts and zooms from the keyboard, within the same limits as the pointer. */
  orbitBy(azimuth: number, polar: number, zoom = 1) {
    this.tween = null;
    const s = new THREE.Spherical().setFromVector3(this.camera.position.clone().sub(this.controls.target));
    s.theta += azimuth;
    s.phi = Math.min(this.controls.maxPolarAngle, Math.max(0.05, s.phi + polar));
    s.radius = Math.min(this.controls.maxDistance, Math.max(this.controls.minDistance, s.radius * zoom));
    this.camera.position.setFromSpherical(s).add(this.controls.target);
  }

  /** A slow turn around the current target for presentation views. Off under reduced motion. */
  setDrift(speed: number) {
    this.controls.autoRotate = speed !== 0 && !this.reducedMotion;
    this.controls.autoRotateSpeed = speed;
  }

  setEnclosure(on: boolean) {
    this.enclosure = on;
    this.updateCutaway();
  }

  setDimensions(on: boolean) {
    this.dimensions.visible = on;
  }

  /** `clearOf` says which side of the screen is covered by UI, so the zone is framed on the other side. */
  flyTo(preset: CameraPreset | { zone: Zone }, clearOf: "right" | "left" = "right") {
    let pos: THREE.Vector3;
    let target: THREE.Vector3;
    if (preset === "orbit" || preset === "plan" || preset === "aerial") {
      ({ pos, target } = this.pose(preset));
    } else {
      const { x, z, w, d } = preset.zone.rect;
      const reach = Math.max(w, d) * 1.6 + 14;
      // Offset along the camera's screen-right axis so the zone sits left of the inspector.
      const shift = window.innerWidth > 760 ? reach * 0.2 * (clearOf === "right" ? 1 : -1.3) : 0;
      target = new THREE.Vector3(x + shift * 0.77, 1, z + shift * 0.64);
      pos = new THREE.Vector3(x - reach * 0.75, reach * 0.95, z + reach * 0.9);
    }
    this.moveCamera(pos, target, false);
  }

  /**
   * Frames an operational object (zone, rack row, dock, equipment or event
   * trailer). `inside` stands at eye height in the aisle when the object can
   * be seen from inside; otherwise the camera goes above the walls. Returns
   * false for an unknown id.
   */
  focusObject(id: string, inside: boolean): boolean {
    const obj = this.objectsById.get(id) ?? bayObject(this.opts.zones, id);
    if (!obj) return false;
    const view = inside ? interiorView(this.opts.zones, obj) : null;
    const framed: View = view ?? exteriorView(this.opts.zones, obj, this.enclosure);
    this.moveCamera(new THREE.Vector3(framed.pos.x, framed.pos.y, framed.pos.z), new THREE.Vector3(framed.target.x, framed.target.y, framed.target.z), view !== null);
    return true;
  }

  /** Orbit limits per mode: the exterior frames the whole site, the interior lets the camera stand in the aisles. */
  private setCameraMode(mode: CameraMode) {
    this.cameraMode = mode;
    if (mode === "interior") {
      this.controls.minDistance = 1.2;
      this.controls.maxDistance = 34;
      this.controls.maxPolarAngle = Math.PI * 0.6;
      this.controls.enablePan = false;
    } else {
      this.controls.minDistance = 22;
      this.controls.maxDistance = 190;
      this.controls.maxPolarAngle = Math.PI * 0.46;
      this.controls.enablePan = !this.opts.viewOnly;
    }
    this.applyFov();
    this.updateCutaway(true);
  }

  /** Eased camera move. Going into or out of the building passes over the walls so the path never crosses one. */
  private moveCamera(rawPos: THREE.Vector3, target: THREE.Vector3, interior: boolean) {
    const c = constrainCamera({ x: rawPos.x, y: rawPos.y, z: rawPos.z }, { mode: interior ? "interior" : "exterior", enclosure: this.enclosure, zones: this.opts.zones });
    const pos = new THREE.Vector3(c.x, c.y, c.z);
    const crossing = (this.cameraMode === "interior") !== interior;
    const over = BUILDING.wallHeight + (this.enclosure ? 3.2 : 2.5);
    const via = crossing ? new THREE.Vector3(interior ? pos.x : this.camera.position.x, over + 4, interior ? pos.z : this.camera.position.z) : undefined;
    if (interior) this.setCameraMode("interior");
    if (this.reducedMotion) {
      this.camera.position.copy(pos);
      this.controls.target.copy(target);
      this.tween = null;
      if (!interior) this.setCameraMode("exterior");
      return;
    }
    this.tween = {
      fromPos: this.camera.position.clone(),
      toPos: pos,
      fromTarget: this.controls.target.clone(),
      toTarget: target,
      start: performance.now(),
      duration: via ? 1600 : 1100,
      via,
      mode: interior ? "interior" : "exterior",
    };
  }

  /** Camera presets. On portrait screens the facility's long axis runs vertically. */
  private pose(preset: CameraPreset): { pos: THREE.Vector3; target: THREE.Vector3 } {
    const { clientWidth: w, clientHeight: h } = this.container;
    const portrait = h > 0 && w / h < 0.9;
    if (preset === "aerial") {
      return portrait
        ? { pos: new THREE.Vector3(-110, 120, 40), target: new THREE.Vector3(2, 0, 0) }
        : { pos: new THREE.Vector3(-96, 92, 104), target: new THREE.Vector3(-4, 0, 2) };
    }
    if (preset === "plan") {
      return portrait
        ? { pos: new THREE.Vector3(-0.01, 118, 0), target: new THREE.Vector3(0, 0, 0) }
        : { pos: new THREE.Vector3(-6, 92, 0.01), target: new THREE.Vector3(-6, 0, 0) };
    }
    return portrait
      ? { pos: new THREE.Vector3(-74, 78, 14), target: new THREE.Vector3(4, 0, 0) }
      : { pos: new THREE.Vector3(-66, 58, 66), target: new THREE.Vector3(-7, 0, 3) };
  }

  getStats() {
    const info = this.renderer.info;
    let meshes = 0;
    let instanced = 0;
    let instances = 0;
    this.scene.traverse((o) => {
      if ((o as THREE.InstancedMesh).isInstancedMesh) {
        instanced += 1;
        instances += (o as THREE.InstancedMesh).count;
      } else if ((o as THREE.Mesh).isMesh) meshes += 1;
    });
    return {
      calls: info.render.calls,
      triangles: info.render.triangles,
      geometries: info.memory.geometries,
      textures: info.memory.textures,
      meshes,
      instancedMeshes: instanced,
      instances,
      pickables: this.pickables.length,
      initMs: this.firstFrameMs,
      selectables: this.selectables.size,
      cameraMode: this.cameraMode,
      camera: { x: +this.camera.position.x.toFixed(2), y: +this.camera.position.y.toFixed(2), z: +this.camera.position.z.toFixed(2) },
      cameraTarget: { x: +this.controls.target.x.toFixed(2), y: +this.controls.target.y.toFixed(2), z: +this.controls.target.z.toFixed(2) },
      selected: this.selected,
      affected: [...this.affected],
      frames: this.frames,
      mountedAt: Math.round(this.mountedAt),
      disposed: this.disposed,
      activity: this.activityLayer
        ? {
            ...this.activityLayer.counts(),
            clock: Number(this.activity.clock.toFixed(2)),
            playing: this.activity.playing,
            ambient: this.activity.ambient,
            reducedMotion: this.activity.reducedMotion,
          }
        : null,
    };
  }

  // ---------- interaction ----------

  /** Every selectable object under the pointer, nearest first, with the ray's hit point. */
  private pickAll(event: PointerEvent): { id: string; point: THREE.Vector3 }[] {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const out: { id: string; point: THREE.Vector3 }[] = [];
    for (const hit of this.raycaster.intersectObjects(this.pickables, false)) {
      // A hidden trailer (its group is invisible) is not a target.
      let shown = true;
      for (let o: THREE.Object3D | null = hit.object; o; o = o.parent) if (!o.visible) shown = false;
      if (!shown) continue;
      const id = (hit.object.userData.objectId ?? hit.object.userData.zoneId) as string | undefined;
      if (id && !out.some((h) => h.id === id)) out.push({ id, point: hit.point.clone() });
    }
    return out;
  }

  private pick(event: PointerEvent): string | null {
    return this.pickAll(event)[0]?.id ?? null;
  }

  private onContextLost = (e: Event) => {
    e.preventDefault();
    cancelAnimationFrame(this.frame);
    this.disposed = true;
    this.opts.onContextLost?.();
  };

  private onPointerDown = (e: PointerEvent) => {
    this.down = { x: e.clientX, y: e.clientY };
  };

  private onPointerUp = (e: PointerEvent) => {
    if (!this.down) return;
    const moved = Math.hypot(e.clientX - this.down.x, e.clientY - this.down.y);
    this.down = null;
    if (moved > 5 || this.opts.viewOnly) return; // a drag orbits; only a click selects
    const hits = this.pickAll(e);
    // Clicking the same spot again moves to the next overlapping object behind the first.
    const now = performance.now();
    const repeat = !!this.lastClick && Math.hypot(e.clientX - this.lastClick.x, e.clientY - this.lastClick.y) < 8 && now - this.lastClick.t < 4000;
    this.lastClick = { x: e.clientX, y: e.clientY, t: now };
    let id = cyclePick(hits.map((h) => h.id), this.selected, repeat);
    // A rack row that is already selected selects the bay under the pointer.
    if (id && this.objectsById.get(id)?.kind === "rack") {
      const selectedRow = this.selected ? parseBayId(this.selected)?.rowId ?? this.selected : null;
      const hit = hits.find((h) => h.id === id);
      const bay = selectedRow === id && hit ? bayAtX(this.opts.zones, id, hit.point.x) : null;
      if (bay) id = bayId(id, bay);
    }
    this.opts.onSelect(id);
  };

  private onPointerMove = (e: PointerEvent) => {
    if (e.buttons || this.opts.viewOnly) return;
    const id = this.pick(e);
    if (id !== this.hovered) {
      this.hovered = id;
      this.renderer.domElement.style.cursor = id ? "pointer" : "grab";
      this.applyTiles();
      this.opts.onHover?.(id);
    }
  };

  private onPointerLeave = () => {
    if (this.hovered) {
      this.hovered = null;
      this.applyTiles();
      this.opts.onHover?.(null);
    }
  };

  // ---------- loop ----------

  private resize() {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = `${w}px`;
    this.renderer.domElement.style.height = `${h}px`;
    this.camera.aspect = w / h;
    this.applyFov();
  }

  /** Keeps the whole facility in frame on narrow screens; a wider lens inside so aisles are not cramped. */
  private applyFov() {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (!w || !h) return;
    const base = w / h < 0.9 ? 52 : w / h < 1.3 ? 40 : 32;
    this.camera.fov = base + (this.cameraMode === "interior" ? 20 : 0);
    this.camera.updateProjectionMatrix();
  }

  private loop = () => {
    if (this.disposed) return;
    this.frame = requestAnimationFrame(this.loop);
    this.frames += 1;
    const elapsed = this.clock.getElapsedTime();
    const now = performance.now();
    const gap = this.lastFrameAt ? now - this.lastFrameAt : 0;
    const dt = gap / 1000;
    this.lastFrameAt = now;
    const m = this.measuring;
    if (m) {
      if (gap > 0) m.deltas.push(gap);
      if (document.visibilityState !== "visible") m.hidden = true;
      if (!document.hasFocus()) m.unfocused = true;
      if (m.orbit && !this.reducedMotion && !this.tween && this.cameraMode === "exterior") {
        // A slow orbit so the measured frames cover changing views, not one still image.
        const off = this.camera.position.clone().sub(this.controls.target).applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.15 * dt);
        this.camera.position.copy(this.controls.target).add(off);
      }
    }

    if (this.tween) {
      const t = this.tween;
      const k = Math.min(1, (performance.now() - t.start) / t.duration);
      if (t.via) {
        // Smoothstep so the path eases through the waypoint above the walls.
        const e = k * k * (3 - 2 * k);
        if (e < 0.5) this.camera.position.lerpVectors(t.fromPos, t.via, e * 2);
        else this.camera.position.lerpVectors(t.via, t.toPos, (e - 0.5) * 2);
        this.controls.target.lerpVectors(t.fromTarget, t.toTarget, e);
      } else {
        const e = k >= 1 ? 1 : 1 - Math.pow(2, -10 * k);
        this.camera.position.lerpVectors(t.fromPos, t.toPos, e);
        this.controls.target.lerpVectors(t.fromTarget, t.toTarget, e);
      }
      if (k >= 1) {
        this.tween = null;
        if (this.cameraMode !== t.mode) this.setCameraMode(t.mode);
      }
    }
    this.controls.update();
    if (!this.tween) {
      // Keep the camera out of walls, roofs and racks, whatever the user does.
      const p = this.camera.position;
      const c = constrainCamera({ x: p.x, y: p.y, z: p.z }, { mode: this.cameraMode, enclosure: this.enclosure, zones: this.opts.zones });
      if (c.x !== p.x || c.y !== p.y || c.z !== p.z) p.set(c.x, c.y, c.z);
    }
    for (const entry of this.selectables.values()) if (entry.outline instanceof THREE.BoxHelper && entry.outline.visible) entry.outline.update();

    if (!this.reducedMotion) {
      const ring = this.beacon.getObjectByName("ring");
      if (ring) ring.scale.setScalar(1 + 0.25 * Math.sin(elapsed * 3));
    }
    // Activity runs on its own clock, advanced by real elapsed time (capped in the reducer).
    if (this.activityLayer) {
      this.activity = activityReducer(this.activity, { type: "tick", dt });
      this.activityLayer.update(this.activity);
      this.emitActivity();
    }
    this.updateCutaway();
    if (this.recoveredFlashUntil && performance.now() > this.recoveredFlashUntil) {
      this.recoveredFlashUntil = 0;
      this.applyFill();
    }

    const renderStart = performance.now();
    this.renderer.render(this.scene, this.camera);
    if (this.firstFrameMs === null) this.firstFrameMs = Math.round(performance.now() - this.createdAt);
    if (m) {
      m.cpu.push(performance.now() - renderStart);
      if (performance.now() >= m.until) this.finishMeasure();
    }
    this.emitAnchors();
  };

  /**
   * Frame-time diagnostic: keeps rendering for `seconds` with a slow orbit and summarizes frame
   * intervals and CPU render time. A run is valid only if the page stayed visible and focused;
   * hidden or unfocused windows are throttled by the browser, so their numbers are not frame rates.
   */
  measureFrames(seconds = 10, orbit = true): Promise<MeasureResult> {
    return new Promise((resolve) => {
      this.measuring = { until: performance.now() + seconds * 1000, deltas: [], cpu: [], hidden: document.visibilityState !== "visible", unfocused: !document.hasFocus(), orbit, resolve };
    });
  }

  private finishMeasure() {
    const m = this.measuring!;
    this.measuring = null;
    const summary = summarizeFrames({ deltas: m.deltas, cpu: m.cpu, hidden: m.hidden, unfocused: m.unfocused });
    const info = this.renderer.info;
    m.resolve({
      ...summary,
      canvas: [this.renderer.domElement.width, this.renderer.domElement.height],
      pixelRatio: this.renderer.getPixelRatio(),
      calls: info.render.calls,
      triangles: info.render.triangles,
      cameraMode: this.cameraMode,
      reducedMotion: this.reducedMotion,
      at: new Date().toISOString(),
    });
  }

  private emitAnchors() {
    const w = this.renderer.domElement.clientWidth;
    const h = this.renderer.domElement.clientHeight;
    const v = new THREE.Vector3();
    const anchors: Anchor[] = this.anchorPoints.map(({ id, point }) => {
      v.copy(point).project(this.camera);
      return { id, x: (v.x * 0.5 + 0.5) * w, y: (-v.y * 0.5 + 0.5) * h, visible: v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1 };
    });
    this.opts.onAnchors(anchors);
  }

  dispose() {
    WarehouseScene.live -= 1;
    if (this.measuring) this.finishMeasure();
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.resizeObserver.disconnect();
    const el = this.renderer.domElement;
    el.removeEventListener("pointerdown", this.onPointerDown);
    el.removeEventListener("pointerup", this.onPointerUp);
    el.removeEventListener("pointermove", this.onPointerMove);
    el.removeEventListener("pointerleave", this.onPointerLeave);
    el.removeEventListener("webglcontextlost", this.onContextLost);
    this.controls.dispose();
    const textures = new Set<THREE.Texture>(Object.values(this.tex));
    this.scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
      for (const m of Array.isArray(material) ? material : material ? [material] : []) {
        const map = (m as THREE.MeshStandardMaterial).map;
        if (map) textures.add(map);
        m.dispose();
      }
    });
    textures.forEach((t) => t.dispose());
    this.renderer.dispose();
    el.remove();
  }
}

export { webglAvailable } from "../shared/webgl";

"use client";

import { useEffect, useRef, type RefObject } from "react";
import type { Facility, Zone } from "@/rewind/model/types";
import type { ActorPlan, EventClip } from "@/rewind/activity/activity";
import { WarehouseScene, type ActivityStatus, type Anchor } from "@/views/command-center/scene";
import type { SlotSpan, WorldObject } from "@/rewind/spatial/objects";

/**
 * Mounts the shared WarehouseScene for the other views.
 * Scene-anchored HTML uses `data-anchor="<id>"` inside `stageRef`; `onFrame`
 * receives every anchor each frame for custom overlays such as leader lines.
 */
export function useWarehouseScene(opts: {
  enabled: boolean;
  containerRef: RefObject<HTMLDivElement | null>;
  stageRef: RefObject<HTMLElement | null>;
  facility: Facility;
  zones: readonly Zone[];
  theme: "light" | "dark";
  reducedMotion: boolean;
  fill: Record<string, number>;
  incidentZoneId: string | null;
  selected: string | null;
  heat?: Record<string, string | null> | null;
  /** Receives the id of the clicked object: a zone id, or (when `objects` is given) a rack row, dock, equipment or vehicle id. */
  onSelect: (objectId: string | null) => void;
  onHover?: (objectId: string | null) => void;
  /** Selectable operational objects, the seeded slotting and per-span ledger fill. */
  objects?: readonly WorldObject[];
  slotting?: readonly SlotSpan[];
  locationFill?: Record<string, number>;
  incidentSpanId?: string | null;
  /** Objects outlined as affected (by an open incident or the selected transaction). */
  affected?: readonly string[];
  /** Objects tied to the transaction being followed. */
  related?: readonly string[];
  onFrame?: (anchors: Anchor[]) => void;
  onContextLost?: () => void;
  /** People and vehicles; read once when the scene mounts. */
  activity?: { ambient: ActorPlan[]; clips: EventClip[] };
  onActivity?: (status: ActivityStatus) => void;
  /** "transparent" shows the building alone against the page; read once when the scene mounts. */
  backdrop?: "site" | "transparent";
  /** Camera only: no hover or selection in the scene; read once when it mounts. */
  viewOnly?: boolean;
}) {
  const sceneRef = useRef<WarehouseScene | null>(null);
  const latest = useRef(opts);
  useEffect(() => {
    latest.current = opts;
  });

  useEffect(() => {
    const container = opts.containerRef.current;
    if (!opts.enabled || !container) return;
    const o = latest.current;
    const scene = new WarehouseScene(container, {
      facility: o.facility,
      zones: o.zones,
      theme: o.theme,
      reducedMotion: o.reducedMotion,
      fill: o.fill,
      incidentZoneId: o.incidentZoneId,
      onSelect: (id) => latest.current.onSelect(id),
      onHover: (id) => latest.current.onHover?.(id),
      objects: o.objects,
      slotting: o.slotting,
      locationFill: o.locationFill,
      incidentSpanId: o.incidentSpanId,
      onContextLost: () => latest.current.onContextLost?.(),
      activity: o.activity,
      backdrop: o.backdrop,
      viewOnly: o.viewOnly,
      onActivity: (status) => latest.current.onActivity?.(status),
      onAnchors: (anchors) => {
        const stage = latest.current.stageRef.current;
        if (stage) {
          for (const a of anchors) {
            const el = stage.querySelector<HTMLElement>(`[data-anchor="${a.id}"]`);
            if (!el) continue;
            el.style.transform = `translate(${a.x.toFixed(1)}px, ${a.y.toFixed(1)}px)`;
            el.dataset.visible = String(a.visible);
          }
        }
        latest.current.onFrame?.(anchors);
      },
    });
    sceneRef.current = scene;
    return () => {
      scene.dispose();
      sceneRef.current = null;
    };
    // Mount once per enable; the effects below push later changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opts.enabled]);

  useEffect(() => sceneRef.current?.setTheme(opts.theme), [opts.theme]);
  useEffect(() => sceneRef.current?.setReducedMotion(opts.reducedMotion), [opts.reducedMotion]);
  useEffect(() => sceneRef.current?.setSelected(opts.selected), [opts.selected]);
  useEffect(() => {
    if (opts.locationFill) sceneRef.current?.setLocationFill(opts.locationFill);
  }, [opts.locationFill]);
  useEffect(() => sceneRef.current?.setAffected(opts.affected ?? []), [opts.affected]);
  useEffect(() => sceneRef.current?.setRelated(opts.related ?? []), [opts.related]);
  useEffect(() => sceneRef.current?.setFill(opts.fill), [opts.fill]);
  useEffect(() => sceneRef.current?.setIncident(opts.incidentZoneId), [opts.incidentZoneId]);
  useEffect(() => sceneRef.current?.setHeat(opts.heat ?? null), [opts.heat]);

  return sceneRef;
}

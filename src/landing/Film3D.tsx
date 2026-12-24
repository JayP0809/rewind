"use client";

import { useEffect, useImperativeHandle, type Ref, type RefObject } from "react";
import { useWarehouseScene } from "@/views/shared/useWarehouseScene";
import type { StudyTheme } from "@/lib/prefs";
import { landingHub } from "./hub";
import { landingStory } from "./story";

/** What the page may ask of the camera. */
export interface FilmCamera {
  /** Turns and zooms from the keyboard. */
  orbitBy(azimuth: number, polar: number, zoom: number): void;
}

/**
 * The live 3D warehouse of the landing page. It is the only part that needs the 3D engine, so the
 * page loads it separately and the words and buttons never wait for it.
 */
export default function Film3D({
  theme,
  shot,
  held,
  paused,
  reduced,
  containerRef,
  stageRef,
  cameraRef,
  className,
  onLost,
}: {
  theme: StudyTheme;
  shot: number;
  /** The visitor has the camera: the film no longer moves it. */
  held: boolean;
  paused: boolean;
  reduced: boolean;
  containerRef: RefObject<HTMLDivElement | null>;
  stageRef: RefObject<HTMLElement | null>;
  cameraRef: Ref<FilmCamera>;
  className?: string;
  onLost: () => void;
}) {
  const story = landingStory();
  const hub = landingHub();
  const view = shot === 2 ? hub.after : hub.before;

  const scene = useWarehouseScene({
    enabled: true,
    containerRef,
    stageRef,
    facility: hub.facility,
    zones: hub.zones,
    theme,
    reducedMotion: reduced,
    fill: view.fill,
    incidentZoneId: shot === 2 ? null : story.zoneId,
    selected: null,
    onSelect: () => {},
    objects: hub.stillObjects,
    slotting: hub.slotting,
    locationFill: view.locationFill,
    incidentSpanId: hub.incidentSpanId,
    onContextLost: onLost,
    backdrop: "transparent",
    viewOnly: true,
  });

  useImperativeHandle(
    cameraRef,
    () => ({
      orbitBy(azimuth, polar, zoom) {
        scene.current?.setDrift(0);
        scene.current?.orbitBy(azimuth, polar, zoom);
      },
    }),
    [scene],
  );

  // The camera for each shot: the whole building, the faulty aisle, then the building again. While
  // the visitor holds the camera the film goes on and the view stays where they left it.
  useEffect(() => {
    const s = scene.current;
    if (!s || held) return;
    if (shot === 1) s.focusObject(story.zoneId, false);
    else s.flyTo("orbit");
  }, [shot, held, scene, story.zoneId]);

  useEffect(() => {
    scene.current?.setDrift(paused || held ? 0 : shot === 1 ? 0.25 : 0.45);
  }, [paused, held, shot, scene]);

  return <div ref={containerRef} className={className} />;
}

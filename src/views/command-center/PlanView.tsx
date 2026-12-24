"use client";

import type { ZoneSummary } from "@/rewind/model/engine";
import type { Facility } from "@/rewind/model/types";
import { fmtUnits } from "@/rewind/model/format";
import { textOn } from "@/views/shared/heat";
import { bayObject, type WorldObject } from "@/rewind/spatial/objects";
import styles from "./PlanView.module.css";

/** 2D floor plan drawn from the same zone fixtures. The no-WebGL fallback. */
export function PlanView({
  facility,
  summaries,
  selected,
  onSelect,
  colors,
  describe,
  objects,
  affected,
  selectedObject,
  onSelectObject,
}: {
  facility: Facility;
  summaries: ZoneSummary[];
  selected: string | null;
  onSelect: (id: string) => void;
  /** Optional heatmap fill per zone (same colors as the 3D tiles and legend). */
  colors?: Record<string, string | null>;
  /** Optional replacement for the metric line, for example the heatmap value. */
  describe?: (zoneId: string) => string;
  /** Racks, docks and equipment drawn on the plan as buttons, so the 2D view inspects the same objects. */
  objects?: readonly WorldObject[];
  affected?: readonly string[];
  selectedObject?: string | null;
  onSelectObject?: (id: string) => void;
}) {
  const { w: W, d: D } = facility.size;
  return (
    <div className={styles.plan} style={{ aspectRatio: `${W} / ${D}` }} role="group" aria-label={`${facility.name} floor plan, ${W} by ${D} meters`}>
      {summaries.map(({ zone, units, activity, openIncidentIds }) => {
        const left = ((zone.rect.x - zone.rect.w / 2 + W / 2) / W) * 100;
        const top = ((zone.rect.z - zone.rect.d / 2 + D / 2) / D) * 100;
        return (
          <button
            key={zone.id}
            type="button"
            className={styles.zone}
            style={{
              left: `${left}%`,
              top: `${top}%`,
              width: `${(zone.rect.w / W) * 100}%`,
              height: `${(zone.rect.d / D) * 100}%`,
              ...(colors?.[zone.id] ? { background: colors[zone.id]!, color: textOn(colors[zone.id]!) } : {}),
            }}
            aria-pressed={selected === zone.id}
            data-incident={openIncidentIds.length > 0}
            onClick={() => onSelect(zone.id)}
          >
            <b>{zone.code}</b>
            <span>{zone.name}</span>
            <span className={styles.metric}>
              {describe ? describe(zone.id) : zone.holdsStock ? `${fmtUnits(units)} units` : `${activity} transactions today`}
            </span>
          </button>
        );
      })}
      {objects && onSelectObject
        ? [...objects.filter((o) => o.kind === "rack" || o.kind === "dock" || o.kind === "equipment"), ...(selectedObject && bayObject(zonesOf(summaries), selectedObject) ? [bayObject(zonesOf(summaries), selectedObject)!] : [])].map((o) => (
            <button
              key={o.id}
              type="button"
              className={styles.obj}
              style={{ left: `${((o.rect.x0 + W / 2) / W) * 100}%`, top: `${((o.rect.z0 + D / 2) / D) * 100}%`, width: `${((o.rect.x1 - o.rect.x0) / W) * 100}%`, height: `${((o.rect.z1 - o.rect.z0) / D) * 100}%` }}
              aria-pressed={selectedObject === o.id}
              aria-label={`${o.name}${affected?.includes(o.id) ? ", affected by an open incident" : ""}`}
              data-kind={o.kind}
              data-affected={!!affected?.includes(o.id)}
              onClick={() => onSelectObject(o.id)}
            />
          ))
        : null}
      <span className={styles.dimW}>{W} m</span>
      <span className={styles.dimD}>{D} m</span>
    </div>
  );
}

const zonesOf = (summaries: ZoneSummary[]) => summaries.map((s) => s.zone);

"use client";

import { HUB_NAME } from "@/rewind/model/fixtures";
import { productNameOf as pn, plainIncidentTitle as pit } from "@/rewind/plain/labels";
import { areaName } from "@/rewind/plain/labels";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStudyTheme } from "@/lib/prefs";
import {
  HEAT_METRICS,
  facilitySummary,
  incidentStatus,
  isZoneReconciled,
  latestCount,
  onHand,
  transactionsBetween,
  zoneHeat,
  zoneSummaries,
  type HeatMetric,
} from "@/rewind/model/engine";
import { fmtMoney, fmtTime, fmtUnits } from "@/rewind/model/format";
import type { ActivityStatus, Anchor } from "@/views/command-center/scene";
import { activityFor } from "@/views/shared/activity";
import { PlanView } from "@/views/command-center/PlanView";
import { ZONE_PURPOSE } from "@/views/command-center/zoneCopy";
import { Icon } from "@/views/shared/Icon";
import { Popover } from "@/views/shared/Popover";
import { usePrefersReducedMotion, useWebglChoice } from "@/views/shared/hooks";
import { heatClass, heatColors, NOT_APPLICABLE, rampFor } from "@/views/shared/heat";
import { useWarehouseScene } from "@/views/shared/useWarehouseScene";
import { useSession } from "@/views/shared/session";
import { BASE_STATE } from "@/rewind/session/session";
import { allObjects, bayObject, incidentObjects, inspect, locationFill, siblings, slotSpans, zoneOf } from "@/rewind/spatial/objects";
import { FactList, LocationChips, ObjectSections, ObjectTrail } from "@/views/shared/ObjectDetails";
import { useLinks } from "@/views/shared/links";
import { objectHistory, objectQuery } from "@/rewind/ledger/explorer";
import { useWorldSelection } from "@/views/shared/selection";
import { NO_ACTIVITY, useHistoricalView } from "@/views/shared/historical";
import tokens from "@/views/shared/tokens.module.css";
import styles from "./DigitalTwin.module.css";

const FACILITY = "rtm" as const;
/** Today and the last seven days, relative to the state's own clock (the demo clock, or a historical boundary). */
const rangesFor = (now: string) => {
  const day = Date.parse(`${now.slice(0, 10)}T00:00:00.000Z`);
  return {
    today: { label: "Today", since: new Date(day).toISOString() },
    week: { label: "7 days", since: new Date(day - 6 * 86_400_000).toISOString() },
  };
};
type RangeKey = "today" | "week";
type Overlay = HeatMetric | "off";
const TYPE_LABEL: Record<string, string> = {
  receipt: "Deliveries received",
  sale: "Sales",
  adjustment: "Stock adjustments",
  transfer_in: "Received from other facilities",
  transfer_out: "Sent to other facilities",
  compensation: "Corrective transactions",
};

const DENSITY = ["Sparse", "Light", "Medium", "Dense", "Densest"];

function formatHeat(metric: HeatMetric, value: number | null, max: number): string {
  if (value === null) return "Holds no stock";
  // Density is relative to the busiest area, so it reads as words; the exact figure is in the area's panel.
  if (metric === "inventory") return DENSITY[Math.min(4, Math.floor((value / Math.max(max, 0.001)) * 5))]!;
  if (metric === "activity") return `${fmtUnits(value)} transactions`;
  return value === 0 ? "None" : `${fmtUnits(value)} units`;
}

export function DigitalTwin({ initialZone = null }: { initialZone?: string | null } = {}) {
  // Read-only monitoring view of whichever session is active (shared in /app).
  const { state: STATE } = useSession();
  const links = useLinks();
  const [theme, setTheme] = useStudyTheme();
  const reducedMotion = usePrefersReducedMotion();
  const webgl = useWebglChoice();
  const [lost, setLost] = useState(false);
  const historical = useHistoricalView();
  const activity = historical ? NO_ACTIVITY : activityFor(STATE);
  const RANGES = useMemo(() => rangesFor(STATE.now), [STATE.now]);
  const [activityStatus, setActivityStatus] = useState<ActivityStatus>({
    playing: true,
    ambient: true,
    reducedMotion: false,
    clipId: null,
    clipState: "idle",
  });
  const renderer = webgl === "webgl" && !lost ? "webgl" : "fallback";

  const [overlay, setOverlay] = useState<Overlay>("inventory");
  const [range, setRange] = useState<RangeKey>("today");
  const [layout, setLayout] = useState<"scene" | "info">("scene");
  const [selected, setSelected] = useWorldSelection(initialZone);
  // Figures wait until asked for; on a phone the colour key does too, so the building stays visible.
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => ({
    facility: true,
    overlay: typeof window !== "undefined" && window.matchMedia("(max-width: 760px)").matches,
  }));
  const toggle = (k: string) => setCollapsed((c) => ({ ...c, [k]: !c[k] }));

  const since = RANGES[range].since;
  const facility = STATE.facilities.find((f) => f.id === FACILITY)!;
  const zones = useMemo(() => STATE.zones.filter((z) => z.facilityId === FACILITY), [STATE]);
  const summaries = useMemo(() => zoneSummaries(STATE, FACILITY, since), [STATE, since]);
  const fsum = useMemo(() => facilitySummary(STATE, FACILITY, since), [STATE, since]);
  const openIncident = STATE.incidents.find((i) => i.facilityId === FACILITY && incidentStatus(STATE, i) === "open") ?? null;

  const heat = useMemo(() => (overlay === "off" ? null : zoneHeat(STATE, FACILITY, overlay, since)), [STATE, overlay, since]);
  const heatMap = useMemo(() => (heat && overlay !== "off" ? heatColors(heat, overlay, theme) : null), [heat, overlay, theme]);
  const maxHeat = heat ? Math.max(0, ...heat.map((h) => h.value ?? 0)) : 0;
  const fill = useMemo(() => {
    const stock = summaries.filter((s) => s.zone.holdsStock);
    const cap = Math.max(...stock.map((s) => s.units)) * 1.35;
    return Object.fromEntries(stock.map((s) => [s.zone.id, s.units / cap]));
  }, [summaries]);

  // Racks show ledger stock per seeded slotting span, the same as the command center.
  const slotting = useMemo(() => slotSpans(zones), [zones]);
  const locFill = useMemo(() => locationFill(STATE, undefined, BASE_STATE), [STATE]);
  const scenario = STATE.incidents.find((i) => i.facilityId === FACILITY && i.detectedAt >= RANGES.today.since) ?? null;
  const incidentSpanId = scenario ? slotting.find((s) => s.zoneId === scenario.zoneId && s.sku === scenario.sku)?.id ?? null : null;

  const stageRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const [railIndex, setRailIndex] = useState<number | null>(null);
  const leaderRef = useRef<SVGLineElement>(null);
  const lensRef = useRef<HTMLElement>(null);
  const selectedRef = useRef<string | null>(null);
  // Objects are shared with the command center: the same ids, inspection and incident highlighting.
  const objects = useMemo(() => allObjects(zones, activity.clips), [zones, activity]);
  const activeZoneId = zoneOf(objects, selected);
  useEffect(() => {
    // The leader line and annotations follow the zone that contains the selection.
    selectedRef.current = activeZoneId;
  }, [activeZoneId]);
  const affected = useMemo(() => (openIncident ? incidentObjects(STATE, openIncident.id) : []), [STATE, openIncident]);

  const onFrame = useCallback((anchors: Anchor[]) => {
    const line = leaderRef.current;
    const lens = lensRef.current;
    const stage = stageRef.current;
    if (!line || !stage) return;
    const a = anchors.find((x) => x.id === selectedRef.current);
    if (!a || !lens || !a.visible) {
      line.style.opacity = "0";
      return;
    }
    const sr = stage.getBoundingClientRect();
    const cr = containerRef.current!.getBoundingClientRect();
    const lr = lens.getBoundingClientRect();
    line.setAttribute("x1", String(cr.left - sr.left + a.x));
    line.setAttribute("y1", String(cr.top - sr.top + a.y));
    line.setAttribute("x2", String(lr.left - sr.left + 24));
    line.setAttribute("y2", String(lr.top - sr.top));
    line.style.opacity = "1";
  }, []);

  const sceneRef = useWarehouseScene({
    enabled: renderer === "webgl",
    containerRef,
    stageRef: overlayRef,
    facility,
    zones,
    theme,
    reducedMotion,
    fill,
    slotting,
    locationFill: locFill,
    incidentSpanId,
    incidentZoneId: overlay === "off" ? (openIncident?.zoneId ?? null) : null,
    selected,
    objects,
    affected,
    heat: heatMap,
    onSelect: (id) => select(id),
    onFrame,
    onContextLost: () => setLost(true),
    activity,
    onActivity: setActivityStatus,
  });

  function select(id: string | null) {
    setSelected(id);
    const zone = zones.find((z) => z.id === id);
    if (zone) sceneRef.current?.flyTo({ zone });
    else if (id) sceneRef.current?.focusObject(id, false);
  }

  const activeObject = selected ? objects.find((o) => o.id === selected) ?? bayObject(zones, selected) : null;
  const inspection = useMemo(() => (selected && activeObject && activeObject.kind !== "zone" ? inspect(STATE, selected, activity.clips, RANGES.today.since) : null), [STATE, selected, activeObject, activity, RANGES]);
  const postingsQuery = selected ? objectQuery(STATE, selected) : null;
  const postingsHref = postingsQuery ? links.transactions(postingsQuery as Parameters<typeof links.transactions>[0]) : null;
  const historyScope = selected ? objectHistory(STATE, selected) : null;
  const historyHref = historyScope ? links.timeMachine({ ...historyScope, at: historical?.spec }) : null;
  const active = summaries.find((s) => s.zone.id === activeZoneId) ?? null;
  const activeHeat = heat?.find((h) => h.zoneId === activeZoneId) ?? null;
  const isObject = !!activeObject && activeObject.kind !== "zone";
  const scenarioForLinks = scenario ? { id: scenario.id, zoneId: scenario.zoneId, sku: scenario.sku } : null;

  // Keyboard: arrow keys step to the neighbouring bay, rack row, dock or piece of equipment.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!selected || (e.key !== "ArrowRight" && e.key !== "ArrowLeft")) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement || (e.target as HTMLElement)?.getAttribute?.("role") === "group") return;
      const sib = siblings(zones, activity.clips, selected);
      const next = e.key === "ArrowRight" ? sib.next : sib.prev;
      if (next) {
        e.preventDefault();
        select(next);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  const activePostings = useMemo(
    () =>
      active
        ? transactionsBetween(STATE, since).filter((t) => t.zoneId === active.zone.id || t.stationId === active.zone.id)
        : [],
    [STATE, active, since],
  );
  const byType = activePostings.reduce<Record<string, number>>((acc, t) => ({ ...acc, [t.type]: (acc[t.type] ?? 0) + 1 }), {});
  const count = active?.zone.holdsStock ? latestCount(STATE, active.zone.id) : undefined;
  const reconciled = active?.zone.holdsStock ? isZoneReconciled(STATE, active.zone.id) : undefined;
  const countGap = count && active ? count.countedUnits - onHand(STATE, { zoneId: active.zone.id, at: count.at }) : null;
  const zoneIncidents = active ? STATE.incidents.filter((i) => i.zoneId === active.zone.id && i.detectedAt >= since) : [];

  // Activity rail: every posting at this facility today, positioned by time of day.
  const railPostings = useMemo(() => transactionsBetween(STATE, RANGES.today.since, { facilityId: FACILITY }), [STATE, RANGES]);
  const dayStart = Date.parse(RANGES.today.since);
  const railOrder = useMemo(() => [...railPostings].sort((a, b) => a.at.localeCompare(b.at)), [railPostings]);

  const ramp = overlay === "off" ? [] : rampFor(overlay, theme);

  return (
    <div className={`${tokens.root} ${styles.root}`} data-theme={theme} data-layout={layout} ref={stageRef}>
      <h1 className={styles.srOnly}>{HUB_NAME}, detailed 3D view</h1>

      <div className={styles.sceneWrap}>
        {renderer === "webgl" ? (
          <>
          <div
            ref={containerRef}
            className={styles.canvas}
            role="img"
            aria-label="3D model of the Dallas hub with the selected overlay on the floor. Every zone is also available as an annotation button."
          />
          <div ref={overlayRef} className={styles.annotations}>
            {zones.map((z) => {
              const h = heat?.find((x) => x.zoneId === z.id);
              return (
                <button
                  key={z.id}
                  type="button"
                  data-anchor={z.id}
                  className={styles.annotation}
                  aria-pressed={selected === z.id}
                  onClick={() => select(selected === z.id ? null : z.id)}
                >
                  {heatMap ? <i style={{ background: heatMap[z.id] ?? "transparent" }} data-empty={!heatMap[z.id]} /> : null}
                  <span>{overlay === "off" || !h ? areaName(z.code) : formatHeat(overlay, h.value, maxHeat)}</span>
                </button>
              );
            })}
          </div>
          </>
        ) : (
          <div className={styles.fallback}>
            <p role="status" className={styles.fallbackNote}>
              {lost ? "The 3D view stopped (WebGL context lost). Showing the 2D plan." : "Showing the 2D plan (no WebGL or ?renderer=svg)."}
            </p>
            <PlanView
              facility={facility}
              summaries={summaries}
              selected={activeZoneId}
              onSelect={(id) => setSelected(id)}
              objects={objects}
              affected={affected}
              selectedObject={selected}
              onSelectObject={setSelected}
              colors={heatMap ?? undefined}
              describe={overlay === "off" ? undefined : (id) => formatHeat(overlay, heat?.find((h) => h.zoneId === id)?.value ?? null, maxHeat)}
            />
          </div>
        )}
      </div>

      <svg className={styles.leaders} aria-hidden="true">
        <line ref={leaderRef} x1="0" y1="0" x2="0" y2="0" />
      </svg>

      <nav className={styles.nav} aria-label="Detailed 3D view controls">
        {!links.embedded ? <span className={styles.wordmark}>Rewind</span> : null}
        {!links.embedded ? <span className={styles.navFacility}>{facility.name}</span> : null}
        {!links.embedded ? <span className={styles.demo}>Demo workspace</span> : null}
        {renderer === "webgl" && !historical ? (
          <button
            type="button"
            className={styles.navIcon}
            onClick={() => sceneRef.current?.dispatchActivity({ type: activityStatus.playing ? "pause" : "play" })}
            disabled={activityStatus.reducedMotion}
            aria-label={activityStatus.reducedMotion ? "Activity shown still (reduced motion)" : activityStatus.playing ? "Pause activity" : "Resume activity"}
            title={activityStatus.reducedMotion ? "Motion is reduced by your system setting" : activityStatus.playing ? "Pause people and vehicles" : "Resume people and vehicles"}
          >
            <Icon name={activityStatus.playing && !activityStatus.reducedMotion ? "pause" : "play"} size={16} />
          </button>
        ) : null}
        <Popover label="Layout" icon="grid" align="start" iconOnly className={styles.navIcon}>
          <button type="button" className={styles.layoutChoice} aria-pressed={layout === "scene"} onClick={() => setLayout("scene")}>Bigger 3D view</button>
          <button type="button" className={styles.layoutChoice} aria-pressed={layout === "info"} onClick={() => setLayout("info")}>More detail</button>
        </Popover>
        {!links.embedded ? (
          <>
            <button type="button" className={styles.navIcon} onClick={() => setTheme(theme === "light" ? "dark" : "light")} aria-label={`Switch to ${theme === "light" ? "dark" : "light"} theme`}>
              <Icon name={theme === "light" ? "moon" : "sun"} size={16} />
            </button>
          </>
        ) : null}
      </nav>

      <section className={`${styles.panel} ${styles.facilityPanel}`} aria-labelledby="twin-facility" data-collapsed={!!collapsed.facility}>
        <button type="button" className={styles.panelHead} aria-expanded={!collapsed.facility} onClick={() => toggle("facility")}>
          <h2 id="twin-facility">Facility figures</h2>
          <Icon name={collapsed.facility ? "chevronDown" : "chevronUp"} size={14} />
        </button>
        {!collapsed.facility ? (
          <dl className={styles.facilityGrid}>
            <div>
              <dt>Units on record</dt>
              <dd>{fmtUnits(fsum.units)}</dd>
            </div>
            <div>
              <dt>Stock value</dt>
              <dd>{fmtMoney(fsum.value)}</dd>
            </div>
            <div>
              <dt>Transactions, {RANGES[range].label.toLowerCase()}</dt>
              <dd>{fmtUnits(fsum.postings)}</dd>
            </div>
            <div>
              <dt>Counts that match</dt>
              <dd className={styles.dots} aria-label={`${fsum.reconciledZones} of ${fsum.countedZones}`}>
                {summaries.filter((s) => s.zone.holdsStock).map((s) => (
                  <i key={s.zone.id} data-ok={isZoneReconciled(STATE, s.zone.id) === true} title={areaName(s.zone.code)} />
                ))}
                <span>{fsum.reconciledZones}/{fsum.countedZones}</span>
              </dd>
            </div>
          </dl>
        ) : null}
      </section>

      <section className={`${styles.panel} ${styles.overlayPanel}`} aria-labelledby="twin-overlay" data-collapsed={!!collapsed.overlay}>
        <button type="button" className={styles.panelHead} aria-expanded={!collapsed.overlay} onClick={() => toggle("overlay")}>
          <h2 id="twin-overlay">Colour the floor by</h2>
          <Icon name={collapsed.overlay ? "chevronUp" : "chevronDown"} size={14} />
        </button>
        {!collapsed.overlay ? (
          <>
            <div className={styles.metricSwitch} role="group" aria-label="Overlay metric">
              {(["off", "inventory", "activity", "incidents"] as const).map((m) => (
                <button key={m} type="button" aria-pressed={overlay === m} onClick={() => setOverlay(m)}>
                  {m === "off" ? "Off" : m === "inventory" ? "How full" : m === "activity" ? "How busy" : "Problem spots"}
                </button>
              ))}
            </div>
            {overlay !== "off" ? (
              <div className={styles.legend}>
                <p className={styles.legendTitle}>
                  {HEAT_METRICS[overlay].label} {overlay === "inventory" ? null : <span>({HEAT_METRICS[overlay].unit})</span>}
                </p>
                <ol className={styles.ramp} aria-label="Legend classes">
                  {ramp.map((c, i) => (
                    <li key={c}>
                      <i style={{ background: c }} />
                      <span>
                        {maxHeat === 0 ? "n/a" : overlay === "inventory" ? (i === 0 ? "Sparse" : i === 4 ? "Dense" : "") : formatHeat(overlay, (maxHeat * i) / 5, maxHeat).replace(/ .*/, "")}
                      </span>
                    </li>
                  ))}
                </ol>
                <details className={styles.legendMore}>
                  <summary>What the colours mean</summary>
                  <p className={styles.legendNote}>
                    {overlay === "inventory" ? (
                      <>
                        <i style={{ background: NOT_APPLICABLE[theme] }} /> Work area, holds no stock.
                      </>
                    ) : (
                      "Uncoloured floor means zero."
                    )}{" "}
                    {HEAT_METRICS[overlay].definition}
                  </p>
                  <div className={styles.rangeSwitch} role="group" aria-label="Range">
                    {(Object.keys(RANGES) as RangeKey[]).map((k) => (
                      <button key={k} type="button" aria-pressed={range === k} onClick={() => setRange(k)}>
                        {RANGES[k].label}
                      </button>
                    ))}
                  </div>
                </details>
              </div>
            ) : (
              <p className={styles.legendNote}>Overlay off. Open incidents show in signal color on the floor.</p>
            )}
          </>
        ) : null}
      </section>

      <section className={`${styles.panel} ${styles.rail}`} aria-labelledby="twin-rail">
        <h2 id="twin-rail">Transactions today</h2>
        <div
          className={styles.railTrack}
          tabIndex={0}
          role="group"
          aria-label="Transactions timeline. Left and right arrows step through transactions, Enter selects the area."
          onKeyDown={(e) => {
            const n = railOrder.length;
            if (e.key === "ArrowRight") setRailIndex((i) => (i === null ? 0 : Math.min(n - 1, i + 1)));
            else if (e.key === "ArrowLeft") setRailIndex((i) => (i === null ? n - 1 : Math.max(0, i - 1)));
            else if (e.key === "Enter" && railIndex !== null) select(railOrder[railIndex]!.zoneId);
            else return;
            e.preventDefault();
          }}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const at = dayStart + ((e.clientX - r.left) / r.width) * 86_400_000;
            let best = 0;
            railOrder.forEach((t, i) => {
              if (Math.abs(Date.parse(t.at) - at) < Math.abs(Date.parse(railOrder[best]!.at) - at)) best = i;
            });
            setRailIndex(best);
            select(railOrder[best]!.zoneId);
          }}
        >
          {railOrder.map((t, i) => {
            const left = ((Date.parse(t.at) - dayStart) / 86_400_000) * 100;
            const flagged = STATE.incidents.some((x) => x.duplicateTxnId === t.id);
            return (
              <i
                key={t.id}
                aria-hidden="true"
                style={{ left: `${left}%`, height: `${Math.min(100, 18 + Math.sqrt(Math.abs(t.qty)) * 6)}%` }}
                data-type={t.type}
                data-flagged={flagged}
                data-current={railIndex === i}
              />
            );
          })}
        </div>
        <p className={styles.railNow} aria-live="polite">
          {railIndex !== null && railOrder[railIndex]
            ? `${fmtTime(railOrder[railIndex]!.at)} · ${railOrder[railIndex]!.type.replace("_", " ")} ${railOrder[railIndex]!.qty} ${pn(railOrder[railIndex]!.sku)} · ${zones.find((z) => z.id === railOrder[railIndex]!.zoneId)?.code}${STATE.incidents.some((x) => x.duplicateTxnId === railOrder[railIndex]!.id) ? " · flagged duplicate" : ""}`
            : ""}
        </p>
        <div className={styles.railAxis} aria-hidden="true">
          <span>00:00</span>
          <span>06:00</span>
          <span>12:00</span>
          <span>18:00</span>
          <span>24:00</span>
        </div>
      </section>

      {active ? (
        <aside ref={lensRef} className={`${styles.panel} ${styles.lens}`} aria-label={`${activeObject?.name ?? active.zone.name} inspection`} data-incident={active.openIncidentIds.length > 0}>
          <div className={styles.lensHead}>
            <div>
              <span className={styles.lensCode}>{activeObject && activeObject.kind !== "zone" ? `${activeObject.code} · ${activeObject.kind === "rack" ? "Rack row" : activeObject.kind === "bay" ? "Storage bay" : activeObject.kind === "dock" ? "Dock door" : activeObject.kind === "vehicle" ? "Recorded posting" : "Equipment"}` : active.zone.code}</span>
              <h2>{activeObject?.name ?? active.zone.name}</h2>
            </div>
            <button type="button" className={styles.navIcon} onClick={() => setSelected(null)} aria-label="Close inspection">
              <Icon name="close" size={16} />
            </button>
          </div>
          {activeObject && activeObject.kind !== "zone" ? <ObjectTrail zones={zones} clips={activity.clips} objects={objects} activeId={activeObject.id} onSelect={select} /> : null}
          {inspection && activeObject && activeObject.kind !== "zone" ? (
            <>
              <FactList facts={inspection.facts} />
              <LocationChips zones={zones} objects={objects} active={activeObject} affected={affected} onSelect={select} />
              <ObjectSections inspection={inspection} links={links} followed={null} canReplay={false} scenarioIncident={scenarioForLinks} allPostings={postingsHref} history={historyHref} />
            </>
          ) : null}
          {activeObject && activeObject.kind !== "zone" ? null : <LocationChips zones={zones} objects={objects} active={activeObject ?? { id: active.zone.id, kind: "zone", name: active.zone.name, code: active.zone.code, zoneId: active.zone.id, rect: { x0: 0, x1: 0, z0: 0, z1: 0 }, height: 0 }} affected={affected} onSelect={select} />}
          <div className={styles.lensGrid} hidden={!!activeObject && activeObject.kind !== "zone"}>
            <dl>
              {active.zone.holdsStock ? (
                <>
                  <div><dt>Units on record</dt><dd>{fmtUnits(active.units)}</dd></div>
                  <div><dt>Last physical count</dt><dd>{count ? `${fmtUnits(count.countedUnits)}, ${fmtTime(count.at)}` : "None"}</dd></div>
                  <div><dt>Matches the count?</dt><dd data-bad={reconciled === false}>{reconciled ? "Yes" : "No"}</dd></div>
                </>
              ) : (
                <div><dt>Holds stock</dt><dd>No, work area</dd></div>
              )}
              {activeHeat && overlay !== "off" ? (
                <div><dt>{HEAT_METRICS[overlay].label}</dt><dd>{formatHeat(overlay, activeHeat.value, maxHeat)} (class {heatClass(activeHeat.intensity) + 1} of 5)</dd></div>
              ) : null}
            </dl>
          </div>
          {(isObject ? [] : zoneIncidents).map((i) => (
            <div key={i.id} className={styles.lensIncident} data-open={incidentStatus(STATE, i) === "open"}>
              <Icon name="alert" size={16} />
              <p>
                <b>Incident:</b> {pit(i.title)}.{" "}
                {incidentStatus(STATE, i) === "open"
                  ? countGap
                    ? `The latest count is ${fmtUnits(Math.abs(countGap))} units ${countGap > 0 ? "above" : "below"} the records. `
                    : ""
                  : `Fixed by ${STATE.transactions.find((t) => t.compensates === i.duplicateTxnId)?.id ?? "a corrective transaction"}; the area ${reconciled ? "now matches" : "does not yet match"} its count. `}
                <Link href={links.investigate({ incident: i.id, mode: "investigate" })}>Find out why</Link>
                {links.recovery({ incident: i.id }) && !historical ? (
                  <>
                    {" "}
                    <Link href={links.recovery({ incident: i.id })!}>Recovery Center</Link>
                  </>
                ) : null}
              </p>
            </div>
          ))}
          {isObject ? null : (
            <details className={styles.more}>
              <summary>About this area and recent activity</summary>
              <p className={styles.lensPurpose}>{ZONE_PURPOSE[active.zone.id]}</p>
            <div className={styles.typeBars} aria-label={`Transactions ${RANGES[range].label.toLowerCase()} by type`}>
              {Object.entries(byType).length === 0 ? <p>No transactions in range.</p> : null}
              {Object.entries(byType).map(([type, n]) => (
                <div key={type}>
                  <span>{TYPE_LABEL[type] ?? type}</span>
                  <i style={{ width: `${(n / Math.max(...Object.values(byType))) * 100}%` }} data-type={type} />
                  <b>{n}</b>
                </div>
              ))}
            </div>
          {!isObject && activePostings.length > 0 ? (
            <div className={styles.lensPostings}>
                            <ul>
                {activePostings.slice(0, 4).map((t) => (
                  <li key={t.id}>
                    <span>{fmtTime(t.at).replace(" UTC", "")}</span>
                    <Link href={links.investigate({ mode: "explore", txn: t.id })}>{t.id}</Link>
                    <span>{TYPE_LABEL[t.type] ?? t.type}</span>
                    <b>{t.qty > 0 ? `+${t.qty}` : t.qty}</b>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
            </details>
          )}
        </aside>
      ) : null}
    </div>
  );
}

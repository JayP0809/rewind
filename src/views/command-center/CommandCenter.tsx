"use client";

import { HUB_NAME } from "@/rewind/model/fixtures";
import { productNameOf as pn, plainIncidentTitle as pit } from "@/rewind/plain/labels";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStudyTheme } from "@/lib/prefs";
import {
  getTxn,
  incidentStatus,
  isZoneReconciled,
  latestCount,
  onHand,
  transactionsBetween,
  zoneSummaries,
} from "@/rewind/model/engine";
import { fmtSigned, fmtTime, fmtUnits } from "@/rewind/model/format";
import { Icon } from "@/views/shared/Icon";
import { usePrefersReducedMotion, useWebglChoice } from "@/views/shared/hooks";
import { useSession } from "@/views/shared/session";
import { useLinks } from "@/views/shared/links";
import { useWorldSelection } from "@/views/shared/selection";
import { useWarehouseScene } from "@/views/shared/useWarehouseScene";
import { BUILDING } from "@/rewind/spatial/layout";
import { BASE_STATE } from "@/rewind/session/session";
import { FactList, isHollow, LocationChips, ObjectSections, ObjectTrail } from "@/views/shared/ObjectDetails";
import { FrameMeasure } from "@/views/shared/FrameMeasure";
import { objectHistory, objectQuery } from "@/rewind/ledger/explorer";
import { NO_ACTIVITY, useHistoricalView } from "@/views/shared/historical";
import {
  allObjects,
  bayObject,
  incidentObjects,
  inspect,
  locationFill,
  slotSpans,
  siblings,
  transactionObjects,
  txnTypeName,
  vehicleId,
  zoneOf,
} from "@/rewind/spatial/objects";
import { RecoveryPreviewPanel } from "@/views/shared/RecoveryPreviewPanel";
import { ActivityBar } from "@/views/shared/ActivityBar";
import { Popover } from "@/views/shared/Popover";
import { activityFor } from "@/views/shared/activity";
import type { ActivityStatus } from "./scene";
import tokens from "@/views/shared/tokens.module.css";
import { KIND_LABEL, TOUR_ORDER, ZONE_PURPOSE } from "./zoneCopy";
import { areaName } from "@/rewind/plain/labels";
import { PlanView } from "./PlanView";
import styles from "./CommandCenter.module.css";

const FACILITY = "rtm";
type Mode = "orbit" | "plan" | "inside" | "tour";

export function CommandCenter({ initialZone = null }: { initialZone?: string | null } = {}) {
  const [theme, setTheme] = useStudyTheme();
  const demo = useSession();
  const links = useLinks();
  const { state } = demo;
  // "Today" follows the state's clock: the demo clock live, the boundary's day in a historical view.
  const TODAY = `${state.now.slice(0, 10)}T00:00:00.000Z`;
  const historical = useHistoricalView();
  const reducedMotion = usePrefersReducedMotion();

  const webgl = useWebglChoice();
  const [lost, setLost] = useState(false);
  const renderer = webgl === "webgl" && !lost ? "webgl" : "fallback";
  const forcedFallback = useMemo(() => new URLSearchParams(window.location.search).get("renderer") === "svg", []);
  const [mode, setMode] = useState<Mode>("orbit");
  const [selected, setSelected] = useWorldSelection(initialZone);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [txnFocus, setTxnFocus] = useState<string | null>(null);
  const [sheetCollapsed, setSheetCollapsed] = useState(false);
  const [measureOpen, setMeasureOpen] = useState(false);
  const [areasOpen, setAreasOpen] = useState(false);
  const [enclosure, setEnclosure] = useState(false);
  const [labels, setLabels] = useState(true);
  const [dimensions, setDimensions] = useState(false);
  const [tourIndex, setTourIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const activity = historical ? NO_ACTIVITY : activityFor(state);
  const [activityStatus, setActivityStatus] = useState<ActivityStatus>({
    playing: true,
    ambient: true,
    reducedMotion,
    clipId: null,
    clipState: "idle",
  });

  const facility = state.facilities.find((f) => f.id === FACILITY)!;
  const zones = useMemo(() => state.zones.filter((z) => z.facilityId === FACILITY), [state.zones]);
  const summaries = useMemo(() => zoneSummaries(state, FACILITY, TODAY), [state, TODAY]);
  const openIncident = useMemo(
    () => state.incidents.find((i) => i.facilityId === FACILITY && incidentStatus(state, i) === "open") ?? null,
    [state],
  );
  const scenarioIncident = state.incidents.find((i) => i.facilityId === FACILITY && i.detectedAt >= TODAY) ?? null;
  const fill = useMemo(() => {
    const stock = summaries.filter((s) => s.zone.holdsStock);
    const capacity = Math.max(...stock.map((s) => s.units)) * 1.35;
    return Object.fromEntries(stock.map((s) => [s.zone.id, s.units / capacity]));
  }, [summaries]);
  const totalUnits = useMemo(() => onHand(state, { facilityId: FACILITY }), [state]);
  const postingsToday = useMemo(() => transactionsBetween(state, TODAY, { facilityId: FACILITY }).length, [state, TODAY]);

  // Selectable operational objects, seeded rack slotting, per-location ledger fill.
  const objects = useMemo(() => allObjects(zones, activity.clips), [zones, activity]);
  const objectById = useMemo(() => new Map(objects.map((o) => [o.id, o])), [objects]);
  const slotting = useMemo(() => slotSpans(zones), [zones]);
  const locFill = useMemo(() => locationFill(state, undefined, BASE_STATE), [state]);
  const incidentSpanId = scenarioIncident ? slotting.find((s) => s.zoneId === scenarioIncident.zoneId && s.sku === scenarioIncident.sku)?.id ?? null : null;
  const affected = useMemo(() => (openIncident ? incidentObjects(state, openIncident.id) : []), [state, openIncident]);
  const related = useMemo(() => (txnFocus ? transactionObjects(state, txnFocus, activity.clips) : []), [state, txnFocus, activity]);

  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const selectRef = useRef<(id: string | null) => void>(() => {});

  // Shared scene mounting (same hook as B and E): creation, disposal, theme,
  // fill, incident and selection sync, plus WebGL context-loss fallback.
  const sceneRef = useWarehouseScene({
    enabled: renderer === "webgl",
    containerRef,
    stageRef,
    facility,
    zones,
    theme,
    reducedMotion,
    fill,
    incidentZoneId: openIncident?.zoneId ?? null,
    selected,
    onSelect: (id) => selectRef.current(id),
    onHover: setHoverId,
    objects,
    slotting,
    locationFill: locFill,
    incidentSpanId,
    affected,
    related,
    onContextLost: () => setLost(true),
    activity,
    onActivity: setActivityStatus,
  });

  /** Moves the camera to an object: zones keep the existing framing in orbit; everything else uses the object framing. */
  const frame = useCallback(
    (id: string) => {
      const scene = sceneRef.current;
      if (!scene || mode === "plan" || mode === "tour") return;
      const obj = objectById.get(id) ?? bayObject(zones, id);
      if (!obj) return;
      const zone = obj.kind === "zone" ? zones.find((z) => z.id === id) : undefined;
      if (zone && mode === "orbit") scene.flyTo({ zone });
      else scene.focusObject(id, mode === "inside");
    },
    [mode, objectById, zones, sceneRef],
  );

  const selectObject = useCallback(
    (id: string | null, fly = true, keepTxn = false) => {
      setSelected(id);
      if (!keepTxn) setTxnFocus(null);
      if (id && fly) frame(id);
    },
    [frame, setSelected],
  );
  useEffect(() => {
    selectRef.current = (id) => {
      if (mode === "tour") return;
      selectObject(id, mode !== "plan");
    };
  }, [mode, selectObject]);

  useEffect(() => sceneRef.current?.setEnclosure(enclosure), [enclosure, sceneRef]);
  useEffect(() => sceneRef.current?.setDimensions(dimensions), [dimensions, sceneRef]);

  // Guided tour: camera follows the station; autoplay advances every six seconds.
  useEffect(() => {
    if (mode !== "tour") return;
    const zone = zones.find((z) => z.id === TOUR_ORDER[tourIndex]);
    if (zone) sceneRef.current?.flyTo({ zone });
  }, [mode, tourIndex, zones, sceneRef]);
  useEffect(() => {
    if (mode !== "tour" || !playing) return;
    const id = window.setInterval(() => setTourIndex((i) => (i + 1) % TOUR_ORDER.length), 6000);
    return () => window.clearInterval(id);
  }, [mode, playing]);

  const changeMode = (next: Mode) => {
    setMode(next);
    setPlaying(false);
    if (next === "tour") {
      setTourIndex(0);
      setEnclosure(false);
    } else if (next === "inside") {
      // Walking inside: the roof comes off and the camera drops to eye level in the aisle.
      setEnclosure(false);
      sceneRef.current?.setEnclosure(false);
      sceneRef.current?.focusObject(selected && objectById.has(selected) ? selected : "rtm-sto-b", true);
    } else {
      sceneRef.current?.flyTo(next);
    }
  };

  const stepTour = (delta: number) => {
    setTourIndex((i) => (i + delta + TOUR_ORDER.length) % TOUR_ORDER.length);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === "Escape") {
        if (mode === "tour") {
          setMode("orbit");
          setPlaying(false);
          sceneRef.current?.flyTo("orbit");
        } else {
          setSelected(null);
          setTxnFocus(null);
        }
      }
      if (mode === "tour" && e.key === "ArrowRight") stepTour(1);
      if (mode === "tour" && e.key === "ArrowLeft") stepTour(-1);
      // Keyboard navigation between neighbouring objects: bays in a row, rows in a zone, docks, equipment.
      if (mode !== "tour" && selected && (e.key === "ArrowRight" || e.key === "ArrowLeft") && !(e.target instanceof HTMLSelectElement) && !e.altKey && !e.ctrlKey && !e.metaKey) {
        const sib = siblings(zones, activity.clips, selected);
        const next = e.key === "ArrowRight" ? sib.next : sib.prev;
        if (next) {
          e.preventDefault();
          selectObject(next);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const activeId = mode === "tour" ? TOUR_ORDER[tourIndex]! : selected;
  const activeObject = activeId ? objectById.get(activeId) ?? bayObject(zones, activeId) : null;
  const activeZoneId = zoneOf(objects, activeId);
  const active = summaries.find((s) => s.zone.id === activeZoneId) ?? null;
  const inspection = useMemo(() => (activeId ? inspect(state, activeId, activity.clips, TODAY) : null), [state, activeId, activity, TODAY]);
  const postingsQuery = activeId ? objectQuery(state, activeId) : null;
  const postingsHref = postingsQuery ? links.transactions(postingsQuery as Parameters<typeof links.transactions>[0]) : null;
  const historyScope = activeId ? objectHistory(state, activeId) : null;
  const historyHref = historyScope ? links.timeMachine({ ...historyScope, at: historical?.spec }) : null;
  const activeCount = active?.zone.holdsStock ? latestCount(state, active.zone.id) : undefined;
  const reconciled = active?.zone.holdsStock ? isZoneReconciled(state, active.zone.id) : undefined;
  const isZoneSelected = activeObject?.kind === "zone";
  const incidentHere =
    scenarioIncident && activeObject && (isZoneSelected ? active?.zone.id === scenarioIncident.zoneId : inspection?.incidents.some((i) => i.id === scenarioIncident.id))
      ? scenarioIncident
      : null;
  const incidentOpen = incidentHere ? incidentStatus(state, incidentHere) === "open" : false;
  const compensation = incidentHere && !incidentOpen
    ? state.transactions.find((t) => t.compensates === incidentHere.duplicateTxnId)
    : undefined;
  const followed = txnFocus ? state.transactions.find((t) => t.id === txnFocus) ?? null : null;
  const hovered = hoverId ? objectById.get(hoverId) ?? null : null;
  const sibling = activeId && mode !== "tour" ? siblings(zones, activity.clips, activeId) : { prev: null, next: null };
  const incidentRow = incidentSpanId ? slotting.find((s) => s.id === incidentSpanId)?.rowId ?? null : null;

  const showWhere = (txnId: string) => {
    const ids = transactionObjects(state, txnId, activity.clips);
    const target = ids.find((i) => i.includes(":R")) ?? ids.find((i) => zones.some((z) => z.id === i)) ?? null;
    setTxnFocus(txnId);
    if (target) selectObject(target, true, true);
  };
  const replay = (txnId: string) => {
    const clip = activity.clips.find((c) => c.eventId === txnId);
    if (!clip) return;
    setTxnFocus(txnId);
    sceneRef.current?.dispatchActivity({ type: "replay", clipId: clip.id });
    selectObject(vehicleId(txnId), true, true);
  };
  const kindLabel = activeObject
    ? { zone: KIND_LABEL[active?.zone.kind ?? "storage"], rack: "Shelf row", bay: "Shelf bay", dock: "Dock door", equipment: "Equipment", vehicle: "Recorded transaction" }[activeObject.kind]
    : "";

  return (
    <div className={`${tokens.root} ${styles.root}`} data-theme={theme}>
      <h1 className={styles.srOnly}>{HUB_NAME} warehouse view</h1>

      <div className={styles.stage} ref={stageRef}>
        {renderer === "webgl" ? (
          <>
            <div
              ref={containerRef}
              className={styles.canvas}
              role="img"
              aria-label="Interactive 3D model of the Dallas hub. Drag to orbit, scroll to zoom, click an area, shelf row, dock, piece of equipment or event trailer to inspect it. Everything selectable is also listed under All areas."
            />
            <div className={styles.anchors} aria-hidden="true" data-labels={labels && !enclosure && mode !== "inside"} data-dims={dimensions}>
              {zones.map((z) => (
                <span key={z.id} data-anchor={z.id} className={styles.zoneLabel} data-selected={z.id === activeZoneId}>
                  {areaName(z.code)}
                </span>
              ))}
              <span data-anchor="dim-w" className={styles.dimLabel}>{facility.size.w} m</span>
              <span data-anchor="dim-d" className={styles.dimLabel}>{facility.size.d} m</span>
              <span data-anchor="dim-h" className={styles.dimLabel}>{BUILDING.wallHeight} m high</span>
            </div>
            {openIncident ? (
              <button
                type="button"
                data-anchor="incident"
                className={styles.callout}
                onClick={() => selectObject(openIncident.zoneId)}
              >
                <Icon name="alert" size={14} />
                <span>
                  <b>Incident:</b> {Math.abs(getTxn(state, openIncident.duplicateTxnId).qty)} units missing from the records
                </span>
              </button>
            ) : null}
          </>
        ) : (
          <div className={styles.fallback}>
            <p className={styles.fallbackNote} role="status">
              {lost
                ? "The 3D view stopped (WebGL context lost). Showing the 2D floor plan instead."
                : forcedFallback
                ? "Showing the 2D floor plan because the page was opened with ?renderer=svg."
                : "3D view unavailable because this browser has no WebGL support. Showing the 2D floor plan instead."}
            </p>
            <PlanView facility={facility} summaries={summaries} selected={activeZoneId} onSelect={(id) => selectObject(id, false)} objects={objects} affected={affected} selectedObject={activeId} onSelectObject={(id) => selectObject(id, false)} />
          </div>
        )}
      </div>

      {renderer === "webgl" && hovered && hovered.id !== activeId ? (
        <div className={styles.hover} aria-hidden="true">
          {hovered.name}
        </div>
      ) : null}
      {renderer === "webgl" && mode === "inside" ? (
        <p className={styles.insideHint} role="status">
          Drag to look around. Scroll to move.
        </p>
      ) : null}

      <header className={styles.commandBar}>
        {/* Inside the app there is one 3D warehouse, so a name chip here would only look like a selector. */}
        {!links.embedded ? (
          <div className={styles.brand}>
            <span className={styles.wordmark}>Rewind</span>
            <span className={styles.facility}>{facility.name}</span>
            <span className={styles.demo}>Demo workspace</span>
          </div>
        ) : (
          <span />
        )}

        {renderer === "webgl" ? (
          <div className={styles.segment} role="group" aria-label="View">
            {([
              ["orbit", "orbit", "Orbit"],
              ["plan", "plan", "Floor plan"],
              ["inside", "eye", "Inside"],
              ["tour", "tour", "Area by area"],
            ] as const).map(([id, icon, label]) => (
              <button key={id} type="button" aria-pressed={mode === id} onClick={() => changeMode(id)}>
                <Icon name={icon} size={16} />
                {label}
              </button>
            ))}
          </div>
        ) : null}

        <div className={styles.tools}>
          {renderer === "webgl" ? (
            <Popover label="View options" icon="ruler" count={[enclosure, !labels, dimensions, measureOpen].filter(Boolean).length}>
              <button type="button" className={styles.tool} aria-pressed={enclosure} onClick={() => setEnclosure((v) => !v)}>
                <Icon name="walls" size={16} />
                <span>Walls and roof</span>
              </button>
              <button
                type="button"
                className={styles.tool}
                aria-pressed={labels}
                onClick={() => setLabels((v) => !v)}
                title={enclosure ? "Area labels are hidden while the roof is shown" : undefined}
              >
                <Icon name="tag" size={16} />
                <span>Area labels</span>
              </button>
              <button type="button" className={styles.tool} aria-pressed={dimensions} onClick={() => setDimensions((v) => !v)}>
                <Icon name="ruler" size={16} />
                <span>Dimensions</span>
              </button>
              <button type="button" className={styles.tool} aria-pressed={measureOpen} onClick={() => setMeasureOpen((v) => !v)} title="Measure frame time in this window">
                <Icon name="play" size={16} />
                <span>Frame time</span>
              </button>
            </Popover>
          ) : null}
          {!links.embedded ? (
            <>
              {demo.isModified ? (
                <button type="button" className={styles.tool} onClick={demo.reset}>
                  <Icon name="reset" size={16} />
                  <span>Reset demo</span>
                </button>
              ) : null}
              <button
                type="button"
                className={styles.tool}
                onClick={() => setTheme(theme === "light" ? "dark" : "light")}
                aria-label={`Switch to ${theme === "light" ? "dark" : "light"} theme`}
              >
                <Icon name={theme === "light" ? "moon" : "sun"} size={16} />
              </button>
            </>
          ) : null}
        </div>
      </header>

      {renderer === "webgl" && measureOpen ? (
        <div className={styles.measure}>
          <FrameMeasure run={(seconds) => sceneRef.current!.measureFrames(seconds, true)} ready={() => sceneRef.current !== null} onClose={() => setMeasureOpen(false)} />
        </div>
      ) : null}

      <section className={styles.zonesPanel} aria-labelledby="zones-heading" data-inspector={active !== null} data-open={areasOpen}>
        <h2 id="zones-heading" className={styles.srOnly}>Areas</h2>
        <button type="button" className={styles.areasToggle} aria-expanded={areasOpen} aria-controls="zones-all" onClick={() => setAreasOpen((v) => !v)}>
          <span>
            {areasOpen ? "Hide areas" : `All ${zones.length} areas`}
            {openIncident && !areasOpen ? <em className={styles.problemCount}>1 with a problem</em> : null}
          </span>
          <Icon name={areasOpen ? "chevronDown" : "chevronUp"} size={16} />
        </button>
        {areasOpen ? (
          <div id="zones-all" className={styles.areasBody}>
            <ul className={styles.zoneList}>
              {summaries.map((s) => (
                <li key={s.zone.id}>
                  <button
                    type="button"
                    aria-pressed={s.zone.id === activeZoneId}
                    onClick={() => (mode === "tour" ? stepTour(TOUR_ORDER.indexOf(s.zone.id) - tourIndex) : selectObject(s.zone.id))}
                    data-incident={s.openIncidentIds.length > 0}
                  >
                    <span className={styles.zoneName} title={s.zone.code}>{areaName(s.zone.code)}</span>
                    <span className={styles.zoneMetric}>
                      {s.openIncidentIds.length > 0 ? "Issue · " : ""}{s.zone.holdsStock ? `${fmtUnits(s.units)} units` : `${s.activity} today`}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <p className={styles.totalsLine}>
              {fmtUnits(totalUnits)} units in stock · {fmtUnits(postingsToday)} transactions today
            </p>
            <details className={styles.objects}>
              <summary>Shelves, docks, equipment</summary>
              {([
                ["Shelf rows", objects.filter((o) => o.kind === "rack")],
                ["Docks", objects.filter((o) => o.kind === "dock")],
                ["Equipment", objects.filter((o) => o.kind === "equipment")],
                ["Trucks from recorded events", objects.filter((o) => o.kind === "vehicle")],
              ] as const).map(([label, list]) =>
                list.length ? (
                  <div key={label} className={styles.objectGroup}>
                    <h3>{label}</h3>
                    <ul>
                      {list.map((o) => (
                        <li key={o.id}>
                          <button type="button" aria-pressed={o.id === activeId} data-affected={affected.includes(o.id)} onClick={() => selectObject(o.id)} title={o.name}>
                            {o.code}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null,
              )}
            </details>
          </div>
        ) : null}
      </section>

      {active && activeObject ? (
        <aside className={styles.inspector} aria-label={`${activeObject.name} details`} data-incident={incidentOpen} data-collapsed={sheetCollapsed}>
          <div className={styles.inspectorHead}>
            <div>
              <span className={styles.inspectorCode}>
                {activeObject.code} · {kindLabel}
              </span>
              <h2>{activeObject.name}</h2>
            </div>
            <div className={styles.headTools}>
              {sibling.prev || sibling.next ? (
                <>
                  <button type="button" className={styles.close} disabled={!sibling.prev} onClick={() => sibling.prev && selectObject(sibling.prev)} aria-label={`Previous ${activeObject.kind === "bay" ? "bay" : activeObject.kind === "rack" ? "rack row" : activeObject.kind}`} title="Previous (Left arrow)">
                    <Icon name="prev" size={16} />
                  </button>
                  <button type="button" className={styles.close} disabled={!sibling.next} onClick={() => sibling.next && selectObject(sibling.next)} aria-label={`Next ${activeObject.kind === "bay" ? "bay" : activeObject.kind === "rack" ? "rack row" : activeObject.kind}`} title="Next (Right arrow)">
                    <Icon name="next" size={16} />
                  </button>
                </>
              ) : null}
              <button type="button" className={`${styles.close} ${styles.collapse}`} aria-expanded={!sheetCollapsed} onClick={() => setSheetCollapsed((v) => !v)} aria-label={sheetCollapsed ? "Show details" : "Collapse details"}>
                <Icon name={sheetCollapsed ? "chevronUp" : "chevronDown"} size={16} />
              </button>
              {mode !== "tour" ? (
                <button type="button" className={styles.close} onClick={() => { setSelected(null); setTxnFocus(null); }} aria-label="Close details">
                  <Icon name="close" size={16} />
                </button>
              ) : null}
            </div>
          </div>
          <ObjectTrail zones={zones} clips={activity.clips} objects={objects} activeId={activeObject.id} onSelect={selectObject} />

          {followed ? (
            <div className={styles.follow} role="status">
              <h3>
                <Icon name="truck" size={14} /> Following {followed.id}
              </h3>
              <p>
                Recorded in the transaction history: {txnTypeName(followed.type)} of {fmtUnits(Math.abs(followed.qty))} units of {pn(followed.sku)} against {followed.sourceRef}, recorded by {followed.actor} at {fmtTime(followed.at)}. Green outlines mark the
                places this transaction touches.
              </p>
              <p>
                {activity.clips.some((c) => c.eventId === followed.id)
                  ? "The truck and worker movement illustrates that record. Replaying it records nothing and changes no inventory."
                  : "No movement replay exists for this transaction. The outlines show where it is recorded."}
              </p>
              <button type="button" className={styles.textButton} onClick={() => setTxnFocus(null)}>
                Stop following
              </button>
            </div>
          ) : null}

          {isZoneSelected ? (
            <dl className={styles.metrics}>
              {active.zone.holdsStock ? (
                <>
                  <div>
                    <dt>Units on record</dt>
                    <dd>{fmtUnits(active.units)}</dd>
                  </div>
                  <div>
                    <dt>Last physical count</dt>
                    <dd>{activeCount ? `${fmtUnits(activeCount.countedUnits)} at ${fmtTime(activeCount.at)}` : "None"}</dd>
                  </div>
                  <div>
                    <dt>Matches the count?</dt>
                    <dd data-state={reconciled === false ? "bad" : "good"}>
                      {reconciled === undefined ? "No count yet" : reconciled ? "Yes" : "No, the count differs"}
                    </dd>
                  </div>
                </>
              ) : (
                <div>
                  <dt>Transactions handled today</dt>
                  <dd>{active.activity}</dd>
                </div>
              )}
            </dl>
          ) : inspection ? (
            <FactList facts={inspection.facts} />
          ) : null}

          {incidentHere && incidentOpen ? (
            <div className={styles.incident}>
              <h3>
                <Icon name="alert" size={16} /> {pit(incidentHere.title)}
              </h3>
              <details className={styles.more}>
                <summary>What happened</summary>
              <p>
                {getTxn(state, incidentHere.originalTxnId).actor} recorded the same {pn(incidentHere.sku)} write-off twice,{" "}
                {(Date.parse(getTxn(state, incidentHere.duplicateTxnId).at) - Date.parse(getTxn(state, incidentHere.originalTxnId).at)) / 1000}{" "}
                seconds apart ({incidentHere.originalTxnId} and {incidentHere.duplicateTxnId}). Found at{" "}
                {fmtTime(incidentHere.detectedAt)}.
              </p>
              <p className={styles.physical}>
                Physically affected, outlined in orange: {areaName(active.zone.code)}
                {incidentRow ? `, shelf row ${incidentRow.split(":R")[1]} (${pn(incidentHere.sku)})` : ""}. The stock records are too low by{" "}
                {Math.abs(getTxn(state, incidentHere.duplicateTxnId).qty)} units
                {activeCount ? `; the area's last physical count is ${fmtUnits(activeCount.countedUnits)} units (all products) against ${fmtUnits(active.units)} on record.` : "."}
              </p>
              </details>
              {incidentRow && activeId !== incidentRow ? (
                <button type="button" className={styles.textButton} onClick={() => selectObject(incidentRow)}>
                  Show the affected shelf row
                </button>
              ) : null}
              {historical ? (
                <p className={styles.physical}>
                  A past moment: fixes are not available here. <Link className={styles.textLink} href={historical.liveHref}>Return to the live view</Link> to preview a fix.
                </p>
              ) : demo.preview ? (
                <>
                  <p className={styles.physical}>
                    The proposed fix changes the records only, for {pn(incidentHere.sku)} in {areaName(active.zone.code)}
                    {incidentRow ? `, row ${incidentRow.split(":R")[1]}` : ""}. It adds one corrective transaction; the original entries stay.
                  </p>
                  <RecoveryPreviewPanel preview={demo.preview} onApply={() => demo.apply(incidentHere.id)} onCancel={demo.cancelPreview} continueHref={links.recovery({ incident: incidentHere.id })} />
                </>
              ) : (
                <div className={styles.incidentActions}>
                  <button type="button" className={styles.primary} onClick={() => demo.startPreview(incidentHere.id)}>
                    Preview the fix
                  </button>
                  <Link className={styles.textLink} href={links.investigate({ incident: incidentHere.id, mode: "investigate" })}>
                    Investigate
                  </Link>
                </div>
              )}
            </div>
          ) : null}
          {compensation ? (
            <div className={styles.recovered} role="status">
              <Icon name="check" size={16} />
              <p>
                Fixed with corrective transaction <b>{compensation.id}</b> ({fmtSigned(compensation.qty)} units). The original
                transactions stay in history and the zone now matches its count.
              </p>
            </div>
          ) : null}
          {demo.error ? <p className={styles.error} role="alert">{demo.error}</p> : null}

          <LocationChips zones={zones} objects={objects} active={activeObject} affected={affected} onSelect={selectObject} />

          {/* An object with nothing recorded already says what it is in its one sentence below. */}
          {inspection && !isZoneSelected && isHollow(inspection) ? null : (
            <details className={styles.more}>
              <summary>About this {isZoneSelected ? "area" : "object"}</summary>
              <p className={styles.purpose}>{isZoneSelected ? ZONE_PURPOSE[active.zone.id] : inspection?.significance}</p>
            </details>
          )}

          {inspection ? (
            <ObjectSections
              inspection={inspection}
              links={links}
              followed={txnFocus}
              canReplay={renderer === "webgl"}
              onShowWhere={showWhere}
              onReplay={replay}
              scenarioIncident={scenarioIncident}
              hideIncidents={incidentOpen}
              allPostings={postingsHref}
              history={historyHref}
            />
          ) : null}
        </aside>
      ) : null}

      {renderer === "webgl" && mode !== "tour" && !historical ? (
        <div className={styles.activityDock} data-inspector={active !== null}>
          <ActivityBar status={activityStatus} clips={activity.clips} onAction={(a) => sceneRef.current?.dispatchActivity(a)} />
        </div>
      ) : null}

      {mode === "tour" ? (
        <nav className={styles.tourBar} aria-label="Guided tour">
          <button type="button" onClick={() => stepTour(-1)} aria-label="Previous stop">
            <Icon name="prev" size={18} />
          </button>
          <button type="button" onClick={() => setPlaying((p) => !p)} aria-label={playing ? "Pause tour" : "Play tour"}>
            <Icon name={playing ? "pause" : "play"} size={18} />
          </button>
          <button type="button" onClick={() => stepTour(1)} aria-label="Next stop">
            <Icon name="next" size={18} />
          </button>
          <span className={styles.tourStep} aria-live="polite">
            Stop {tourIndex + 1} of {TOUR_ORDER.length}
          </span>
          <button type="button" className={styles.tourExit} onClick={() => changeMode("orbit")}>
            Exit tour
          </button>
        </nav>
      ) : null}
    </div>
  );
}

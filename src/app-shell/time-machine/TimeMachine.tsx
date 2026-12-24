"use client";

import { ProductLabel } from "@/views/shared/Plain";
import { productNameOf as pn, plainDetector, plainIncidentTitle as pit } from "@/rewind/plain/labels";
import { replaceQuery } from "@/lib/url";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { useSession } from "@/views/shared/session";
import { useLinks } from "@/views/shared/links";
import { Icon } from "@/views/shared/Icon";
import { Popover } from "@/views/shared/Popover";
import { usePrefersReducedMotion } from "@/views/shared/hooks";
import {
  ALL,
  STOCK_ZONE_CODES,
  boundaryTime,
  compare,
  firstBoundaryWith,
  incidentHistory,
  ledgerIndex,
  proposedAt,
  recordedAt,
  resolveBoundary,
  snapshot,
  specOf,
  step,
  stops,
  timeline,
  type BoundarySpec,
  type Scope,
} from "@/rewind/ledger/history";
import { TYPE_LABEL, minuteOf } from "@/rewind/ledger/explorer";
import { areaName, areaNameById } from "@/rewind/plain/labels";
import { rowsHolding } from "@/rewind/spatial/objects";
import { incidentStatus } from "@/rewind/model/engine";
import { fmtClock, fmtDate, fmtSigned, fmtStamp, fmtUnits } from "@/rewind/model/format";
import type { TimeMachineParams } from "@/rewind/session/params";
import { TimelineChart } from "./TimelineChart";
import { startingParams } from "./start";
import styles from "./TimeMachine.module.css";

type CompareMode = "current" | "incident" | "pinned";
const WINDOW = 12;

/**
 * Time Machine: reconstructs any past state of the shared session ledger at a
 * posting boundary, compares states and walks through incidents. Everything
 * here is read-only: selections live in this component and the URL; the
 * session store is only read. Recovery is reached through links to the
 * existing workflow, never performed from history.
 */
export function TimeMachine(props: { initial: TimeMachineParams }) {
  // The first render, on the server and while hydrating, sees the starting demo state; the saved session arrives right after.
  // The starting point depends on which incidents are open, so it is chosen again once the real session is in.
  const hydrated = useSyncExternalStore(subscribeNever, () => true, () => false);
  return <TimeMachineView key={hydrated ? "session" : "start"} {...props} />;
}

const subscribeNever = () => () => {};

function TimeMachineView({ initial: given }: { initial: TimeMachineParams }) {
  let initial = given;
  const links = useLinks();
  const { state } = useSession();
  const reducedMotion = usePrefersReducedMotion();
  const idx = ledgerIndex(state);
  const n = idx.order.length;

  initial = startingParams(initial, state);
  const hasOpenIncident = state.incidents.some((i) => incidentStatus(state, i) === "open");
  const [scope, setScope] = useState<Scope>(initial.scope);
  const [atSpec, setAtSpec] = useState<BoundarySpec>(initial.at ?? "latest");
  const [pinned, setPinned] = useState<BoundarySpec | null>(initial.vs && initial.vs !== "latest" && !initial.incident ? initial.vs : null);
  const defaultIncident = initial.incident ?? state.incidents.find((i) => incidentStatus(state, i) === "open")?.id ?? state.incidents.at(-1)?.id ?? null;
  const [incidentId, setIncidentId] = useState<string | null>(defaultIncident);
  const [mode, setMode] = useState<CompareMode>(initial.incident ? "incident" : pinned ? "pinned" : "current");
  const [playing, setPlaying] = useState(false);
  const [zoomDay, setZoomDay] = useState(!!initial.incident);
  const [span, setSpan] = useState({ before: WINDOW, after: WINDOW });
  const listRef = useRef<HTMLOListElement>(null);

  const resolved = resolveBoundary(state, atSpec);
  const k = resolved ?? n;
  const missing = resolved === null;
  const at = boundaryTime(state, k);
  const event = k > 0 ? idx.order[k - 1]! : null;

  const tl = useMemo(() => timeline(state, scope), [state, scope]);
  const stopList = useMemo(() => stops(tl), [tl]);
  const marks = useMemo(() => [0, ...stopList.filter((x) => x > 0 && x < n), n], [stopList, n]);
  const markIndex = Math.max(0, marks.findLastIndex((m) => m <= k));
  const snap = snapshot(state, k, scope);
  const incident = useMemo(() => (incidentId ? incidentHistory(state, incidentId) : null), [state, incidentId]);
  const go = (kk: number) => setAtSpec(specOf(state, kk));

  const cmp =
    mode === "incident" && incident
      ? compare(state, incident.beforeK, incident.afterK, scope)
      : mode === "pinned" && pinned
        ? compare(state, resolveBoundary(state, pinned) ?? 0, k, scope)
        : compare(state, k, n, scope);

  // The URL mirrors the selection so a state can be shared; replacing it adds no history entries.
  useEffect(() => {
    const p = new URLSearchParams();
    // While an incident is open, a bare link opens on it, so choosing the latest state is written into the link.
    if (atSpec !== "latest") p.set("at", atSpec);
    else if (hasOpenIncident) p.set("at", "latest");
    if (mode === "pinned" && pinned) p.set("vs", pinned);
    if (mode === "incident" && incident) p.set("vs", `before:${incident.duplicate.id}`);
    if (scope.facility) p.set("facility", scope.facility);
    if (scope.zone) p.set("zone", scope.zone);
    if (scope.sku) p.set("sku", scope.sku);
    const s = p.toString();
    replaceQuery(new URLSearchParams(s));
  }, [atSpec, pinned, mode, incident, scope, hasOpenIncident]);

  // Playback walks the listed postings one by one. It only changes this selection.
  // It stops by itself at the latest state; any manual move pauses it.
  const playingNow = playing && k < n;
  useEffect(() => {
    if (!playingNow) return;
    const t = window.setTimeout(() => setAtSpec(specOf(state, step(state, tl, k, 1))), reducedMotion ? 1600 : 700);
    return () => window.clearTimeout(t);
  }, [playingNow, k, state, tl, reducedMotion]);

  // Keep the selected posting in view inside the list, without scrolling the page.
  const centreCurrent = useCallback(() => {
    const scroller = listRef.current;
    const cur = scroller?.querySelector<HTMLElement>('li[data-current="true"]');
    if (!scroller || !cur) return;
    const top = cur.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    scroller.scrollTop = Math.max(0, top - scroller.clientHeight / 2);
  }, []);
  useEffect(centreCurrent, [centreCurrent, k, scope]);

  const move = (kk: number) => {
    setPlaying(false);
    setSpan({ before: WINDOW, after: WINDOW });
    go(kk);
  };
  const updateScope = (patch: Partial<Scope>) => {
    setPlaying(false);
    setScope((s) => ({ ...s, ...patch }));
  };

  const facilityName = (id: string) => state.facilities.find((f) => f.id === id)?.name ?? id;
  const city = (id: string) => state.facilities.find((f) => f.id === id)?.city ?? id;
  const zoneCode = (id: string) => state.zones.find((z) => z.id === id)?.code ?? id;
  const scopeLabel = [scope.sku, scope.zone && `${areaName(scope.zone)}`, scope.facility ? facilityName(scope.facility) : "all facilities"].filter(Boolean).join(", ");
  // Moments are named by what happened; the entry's code stays on hover.
  const entryName = (id: string) => {
    if (state.incidents.some((i) => i.duplicateTxnId === id)) return "the mistake";
    const type = state.transactions.find((t) => t.id === id)?.type;
    return type === "sale" ? "a sale" : type === "receipt" ? "a delivery" : type === "adjustment" ? "a stock adjustment" : type === "compensation" ? "a fix" : "a transfer";
  };
  const boundaryName = (kk: number) =>
    kk <= 0 ? "Starting quantities (before any transaction)" : kk >= n ? "Latest state (the present)" : `Just after ${entryName(idx.order[kk - 1]!.id)}`;

  // Zoomed: six hours centred on the selected state, kept inside the 30-day window.
  const HOURS = 3 * 3_600_000;
  const lo0 = Math.max(Date.parse(state.windowStart), Math.min(Date.parse(at) - HOURS, Date.parse(state.now) - 2 * HOURS));
  const chartFrom = zoomDay ? new Date(lo0).toISOString() : state.windowStart;
  const chartTo = zoomDay ? new Date(Math.min(Date.parse(state.now), lo0 + 2 * HOURS)).toISOString() : state.now;

  // Event list: the listed postings around the selection, with observations and detections between them.
  const pos = tl.points.findLastIndex((p) => p.k <= k);
  const lo = Math.max(0, pos - span.before);
  const hi = Math.min(tl.points.length, pos + 1 + span.after);
  const shown = tl.points.slice(lo, hi);
  const markersIn = tl.markers.filter((m) => shown.length && m.at >= shown[0]!.txn.at && m.at <= (hi >= tl.points.length ? state.now : shown[shown.length - 1]!.txn.at));
  const rows = [...shown.map((p) => ({ kind: "posting" as const, at: p.txn.at, p })), ...markersIn.map((m) => ({ kind: m.kind, at: m.at, m }))].sort(
    (a, b) => a.at.localeCompare(b.at) || (a.kind === "posting" ? 0 : 1) - (b.kind === "posting" ? 0 : 1),
  );

  const onListKey = (e: KeyboardEvent<HTMLOListElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const next = step(state, tl, k, e.key === "ArrowDown" ? 1 : -1);
    move(next);
    window.requestAnimationFrame(() => listRef.current?.querySelector<HTMLButtonElement>(`button[data-k="${next}"]`)?.focus());
  };

  const eventPair = event ? { before: recordedAt(state, k - 1, event.sku, event.zoneId), after: recordedAt(state, k, event.sku, event.zoneId) } : null;
  const eventInScope = !!event && tl.points.some((p) => p.k === k);
  const proposed = incident && incident.status === "open" ? proposedAt(state, k, incident.incident.id) : null;
  const recountK = incident?.evidence[0] ? firstBoundaryWith(state, incident.evidence[0].at) : null;
  const hasCorrected = snap.rows.some((r) => r.corrected);
  // With one SKU in one Dallas stock zone in scope, the warehouse opens on the rack row slotted for it.
  const rowFor =
    scope.facility === "rtm" && scope.sku && scope.zone
      ? (rowsHolding(state.zones.filter((z) => z.facilityId === "rtm"), scope.sku).find((r) => r.startsWith(state.zones.find((z) => z.facilityId === "rtm" && z.code === scope.zone)?.id ?? "-")) ?? null)
      : null;
  const historical = k < n;

  return (
    <div className={styles.root}>
      <header className={styles.head}>
        <div className={styles.titleRow}>
          <h1 id="tm-h">Time Machine</h1>
          <div className={styles.headTools}>
            <p className={styles.readOnly} data-hint="Looking at the past never changes the present or any fix you approved.">
              <Icon name="eye" size={15} /> Read-only
            </p>
            <Popover label="Choose what to see" count={[scope.facility, scope.zone, scope.sku].filter(Boolean).length}>
              <form className={styles.filters} aria-label="What to look at" onSubmit={(e) => e.preventDefault()}>
                <label className={styles.field}>
                  <span>Facility</span>
                  <select value={scope.facility ?? ""} onChange={(e) => updateScope({ facility: (e.target.value || null) as Scope["facility"] })}>
                    <option value="">All facilities</option>
                    {state.facilities.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className={styles.field}>
                  <span>Storage area</span>
                  <select value={scope.zone ?? ""} onChange={(e) => updateScope({ zone: e.target.value || null })}>
                    <option value="">All storage areas</option>
                    {STOCK_ZONE_CODES.map((c) => (
                      <option key={c} value={c}>
                        {areaName(c)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className={styles.field}>
                  <span>Product</span>
                  <select value={scope.sku ?? ""} onChange={(e) => updateScope({ sku: e.target.value || null })}>
                    <option value="">All products</option>
                    {state.products.map((p) => (
                      <option key={p.sku} value={p.sku}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                <button type="button" className={styles.ghost} onClick={() => updateScope(ALL)} disabled={!scope.facility && !scope.zone && !scope.sku}>
                  Show everything
                </button>
              </form>
            </Popover>
          </div>
        </div>
      </header>

      <section className={styles.timeline} aria-labelledby="tm-boundary">
        {missing ? (
          <p className={styles.notice} role="status">
            The link points to a transaction that is not in this session&apos;s history (for example a fix that has not been approved, or the demo was reset). Showing the latest state instead. Nothing was created.
          </p>
        ) : null}
        <div className={styles.boundary}>
          <h2 id="tm-boundary" aria-live="polite">
            {atSpec.startsWith("before:") && !missing ? `Just before ${entryName(atSpec.slice(7))}` : boundaryName(k)}
            {historical ? <span className={styles.histTag}>In the past</span> : <span className={styles.liveTag}>Now</span>}
          </h2>
          <p>
            {k > 0 && k < n ? (
              <span data-hint={`Transaction ${fmtUnits(k)} of ${fmtUnits(n)}: ${idx.order[k - 1]!.id}`} tabIndex={0}>
                {fmtStamp(at)}
              </span>
            ) : k === 0 ? (
              <>The start of the 30 days, {fmtStamp(at)}.</>
            ) : (
              <>All {fmtUnits(n)} transactions, {fmtStamp(at)}</>
            )}
          </p>
        </div>

        <div className={styles.controls} role="group" aria-label="Move through time">
          <button type="button" onClick={() => move(step(state, tl, k, -1))} disabled={k === 0} aria-label="Previous transaction">
            <Icon name="prev" size={16} />
          </button>
          <button type="button" className={styles.play} onClick={() => setPlaying(!playingNow)} disabled={k >= n} aria-pressed={playingNow}>
            <Icon name={playingNow ? "pause" : "play"} size={15} />
            {playingNow ? "Pause" : "Play"}
          </button>
          <button type="button" onClick={() => move(step(state, tl, k, 1))} disabled={k >= n} aria-label="Next transaction">
            <Icon name="next" size={16} />
          </button>
          <button
            type="button"
            className={styles.jump}
            disabled={!incident}
            onClick={() => {
              if (!incident) return;
              setPlaying(false);
              setScope({ facility: incident.incident.facilityId, zone: zoneCode(incident.incident.zoneId), sku: incident.incident.sku });
              setMode("incident");
              setZoomDay(true);
              go(incident.afterK);
            }}
          >
            Go to the mistake
          </button>
          <Popover label="Timeline options" icon="more" iconOnly>
            <label className={styles.field}>
              <span>Which problem</span>
              <select value={incidentId ?? ""} onChange={(e) => setIncidentId(e.target.value || null)}>
                {state.incidents.map((i) => (
                  <option key={i.id} value={i.id}>
                    {pit(i.title)} {incidentStatus(state, i) === "open" ? "(open)" : "(fixed)"}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className={styles.ghost} onClick={() => move(0)} disabled={k === 0}>
              <Icon name="first" size={16} /> Jump to the beginning
            </button>
            <button type="button" className={styles.ghost} onClick={() => move(n)} disabled={k >= n}>
              <Icon name="last" size={16} /> Jump to the latest state
            </button>
            <button type="button" className={styles.ghost} aria-pressed={zoomDay} onClick={() => setZoomDay((z) => !z)}>
              {zoomDay ? "Show all 30 days" : "Zoom to six hours"}
            </button>
          </Popover>
        </div>

        <TimelineChart
          tl={tl}
          from={chartFrom}
          to={chartTo}
          cursorAt={at}
          onPick={move}
          label={`Recorded units for ${scopeLabel}, ${zoomDay ? "over the six hours around this state" : "over 30 days"}. Selected: ${boundaryName(k)}.`}
        />
        <label className={styles.scrub}>
          <span className={styles.srOnly}>Historical state, by transaction in scope</span>
          <input
            type="range"
            min={0}
            max={marks.length - 1}
            value={markIndex}
            aria-valuetext={`${boundaryName(k)}, ${fmtStamp(at)}`}
            onChange={(e) => move(marks[Number(e.target.value)]!)}
          />
        </label>
        <ul className={styles.legend} aria-label="Legend">
          <li data-kind="recorded">What was recorded then</li>
          <li data-kind="corrected">With later fixes included</li>
          <li data-kind="observation">Physical count</li>
          <li data-kind="detected">Problem found</li>
        </ul>
      </section>

      <div className={styles.body}>
        <div className={styles.detail}>
          {event ? (
            <section className={styles.block} aria-labelledby="tm-event">
              <h2 id="tm-event">Selected transaction</h2>
              <div className={styles.eventHead}>
                <span data-hint={`${event.id}, source document ${event.sourceRef}, ${city(event.facilityId)} ${zoneCode(event.zoneId)}`} tabIndex={0}>
                  {TYPE_LABEL[event.type]}: {fmtSigned(event.qty)} {pn(event.sku)}
                </span>
              </div>
              <p className={styles.muted}>
                {fmtStamp(event.at)}
                {idx.order[k]?.at === event.at ? `; ${idx.order[k]!.id} happened in the same second and comes next` : ""}.
                {!eventInScope ? " This transaction is outside what you chose to look at." : ""}
              </p>
              <div className={styles.flow}>
                <span>
                  <small>Before</small>
                  <b>{eventPair?.before ?? "Not available"}</b>
                </span>
                <Icon name="arrowRight" size={16} />
                <span>
                  <small>After</small>
                  <b>{eventPair?.after ?? "Not available"}</b>
                </span>
                <span className={styles.muted}>
                  {eventPair?.before === null
                    ? `No starting quantity (opening balance) is recorded for ${pn(event.sku)} in this area, so it cannot be worked out.`
                    : `${pn(event.sku)} recorded in ${areaNameById(state, event.zoneId)}`}
                </span>
              </div>
              <div className={styles.actions}>
                <button type="button" className={styles.ghost} onClick={() => move(k - 1)}>
                  Stock just before
                </button>
                {links.transactions({ txn: event.id }) ? (
                  <Link className={styles.ghost} href={links.transactions({ txn: event.id })!}>
                    Open in Transactions
                  </Link>
                ) : null}
              </div>
            </section>
          ) : null}

          {incident && scope.sku === incident.incident.sku ? (
            <section className={styles.block} data-tone={incident.status === "open" ? "alert" : undefined} aria-labelledby="tm-inc">
              <h2 id="tm-inc">
                {incident.status === "open" ? "Open problem" : "Fixed problem"}
              </h2>
              <p className={styles.lead}>{pit(incident.incident.title)}</p>
              <details className={styles.walk}>
                <summary>Walk through it, step by step</summary>
              <ol className={styles.steps}>
                <li data-active={k === incident.beforeK}>
                  <button type="button" onClick={() => move(incident.beforeK)}>
                    Before the repeated entry
                  </button>
                  <span>{incident.before !== null ? `${fmtUnits(incident.before)} units recorded` : "Not available"}</span>
                </li>
                <li data-active={k === incident.afterK}>
                  <button type="button" onClick={() => move(incident.afterK)}>
                    Repeated entry {incident.duplicate.id}
                  </button>
                  <span>
                    {incident.after !== null ? `${fmtUnits(incident.after)} units recorded` : "Not available"}, {fmtSigned(incident.duplicate.qty)}, same source document {incident.duplicate.sourceRef} as{" "}
                    {incident.original.id}
                  </span>
                </li>
                {incident.later.map((t) => (
                  <li key={t.id} data-active={k === idx.pos.get(t.id)}>
                    <button type="button" onClick={() => move(idx.pos.get(t.id)!)}>
                      Later transaction {t.id}
                    </button>
                    <span>
                      {TYPE_LABEL[t.type]} {fmtSigned(t.qty)}, unrelated, kept by the fix
                    </span>
                  </li>
                ))}
                <li data-active={k === incident.detectedK}>
                  <button type="button" onClick={() => move(incident.detectedK)}>
                    Detected
                  </button>
                  <span>
                    {fmtStamp(incident.incident.detectedAt)} by {plainDetector(incident.incident.detectedBy)}
                  </span>
                </li>
                {incident.evidence.map((o) => (
                  <li key={o.id} data-active={recountK !== null && k === recountK}>
                    <button type="button" onClick={() => recountK !== null && move(recountK)}>
                      Physical recount
                    </button>
                    <span>
                      {fmtUnits(o.quantity)} counted against {fmtUnits(o.ledgerAtCount)} recorded, {fmtSigned(o.variance)}. A count is kept apart from the transaction history.
                    </span>
                  </li>
                ))}
                {incident.compensation ? (
                  <li data-active={k === incident.compensation.k}>
                    <button type="button" onClick={() => move(incident.compensation!.k)}>
                      Compensation {incident.compensation.txn.id}
                    </button>
                    <span>
                      {fmtSigned(incident.compensation.txn.qty)} by {incident.compensation.txn.actor}, {fmtStamp(incident.compensation.txn.at)}. The repeated entry stays in the history.
                      {links.recovery({ compensation: incident.compensation.txn.id }) ? (
                        <>
                          {" "}
                          <Link href={links.recovery({ compensation: incident.compensation.txn.id })!}>Result check</Link>
                        </>
                      ) : null}
                    </span>
                  </li>
                ) : null}
              </ol>
              </details>
              {incident.status === "open" ? (
                <>
                  <div className={styles.actions}>
                    <Link className={styles.primary} href={links.recovery({ incident: incident.incident.id }) ?? links.investigate({ incident: incident.incident.id, mode: "investigate" })}>
                      Review the fix in the Recovery Center
                    </Link>
                    {links.transactions({ txn: incident.duplicate.id }) ? (
                      <Link className={styles.ghost} href={links.transactions({ txn: incident.duplicate.id })!}>
                        See the repeated entry in Transactions
                      </Link>
                    ) : null}
                  </div>
                  <details className={styles.walk}>
                    <summary>What the count found</summary>
                  <p className={styles.muted}>
                    The records now show {incident.current !== null ? fmtUnits(incident.current) : "an unavailable quantity"}; {incident.evidence[0] ? ` the physical recount at ${fmtClock(incident.evidence[0].at)} UTC found ${fmtUnits(Math.abs(incident.evidence[0].variance))} units ${incident.evidence[0].variance > 0 ? "more" : "fewer"} than recorded.` : " no physical recount of this product has been recorded since."}
                    {incident.proposed ? ` The proposed fix ${incident.proposed.txn.id} (${fmtSigned(incident.proposed.txn.qty)}) would bring it to ${fmtUnits(incident.proposed.after)}. It has not been recorded.` : ""}
                    {proposed !== null ? ` With that fix, this moment in the past would read ${fmtUnits(proposed)} (a what-if, not recorded).` : ""}
                  </p>
                  <p className={styles.muted}>A fix is approved only in the Recovery Center, after a preview. Nothing here changes any record.</p>
                  </details>
                </>
              ) : null}
            </section>
          ) : null}

          <details className={styles.block} data-fold>
            <summary><h2 id="tm-state">Stock at this moment</h2></summary>
            <p className={styles.muted}>
              Recorded quantities for {scopeLabel}.
              {hasCorrected ? " A figure marked as including later fixes appears where a corrective transaction added afterwards cancels out an entry already included; it is a later calculation, not what the history said at the time." : ""}
            </p>
            <div className={styles.tableWrap} role="region" aria-label="Stock at this moment, scrollable table" tabIndex={0}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th scope="col">Location</th>
                    <th scope="col">Product</th>
                    <th scope="col" className={styles.num}>
                      Recorded at that time
                    </th>
                    <th scope="col" className={styles.num}>
                      Now
                    </th>
                    <th scope="col" className={styles.num}>
                      Change since
                    </th>
                    {hasCorrected ? (
                      <th scope="col" className={styles.num}>
                        Including later fixes
                      </th>
                    ) : null}
                    <th scope="col">Last physical count by then</th>
                  </tr>
                </thead>
                <tbody>
                  {snap.rows.map((r) => (
                    <tr key={`${r.sku}${r.zoneId}`} data-changed={r.recorded !== null && r.current !== r.recorded}>
                      <td>
                        {city(r.facilityId)} <span className={styles.mono}>{zoneCode(r.zoneId)}</span>
                      </td>
                      <td><ProductLabel sku={r.sku} /></td>
                      {r.recorded === null ? (
                        <td colSpan={3} className={styles.unavailable}>
                          Not available: no opening balance recorded
                        </td>
                      ) : (
                        <>
                          <td className={styles.num}>{fmtUnits(r.recorded)}</td>
                          <td className={styles.num}>{fmtUnits(r.current!)}</td>
                          <td className={styles.num}>{r.current === r.recorded ? "0" : fmtSigned(r.current! - r.recorded)}</td>
                        </>
                      )}
                      {hasCorrected ? (
                        <td className={styles.num}>
                          {r.corrected ? (
                            <span title={`Includes ${r.corrected.by.map((t) => t.id).join(", ")}, added later`}>
                              {fmtUnits(r.corrected.value)} <small>via {r.corrected.by.map((t) => t.id).join(", ")}</small>
                            </span>
                          ) : (
                            ""
                          )}
                        </td>
                      ) : null}
                      <td>
                        {r.observation ? (
                          <span data-variance={r.observation.variance !== 0}>
                            {fmtUnits(r.observation.quantity)} <small>{fmtDate(r.observation.at)} {fmtClock(r.observation.at)}</small>
                          </span>
                        ) : (
                          <small className={styles.muted}>{r.facilityId === "rtm" ? "None yet" : "Counted by area only here"}</small>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <th scope="row" colSpan={2}>
                      Total, reconstructable rows
                    </th>
                    <td className={styles.num}>{fmtUnits(snap.recordedTotal)}</td>
                    <td className={styles.num}>{fmtUnits(snap.currentTotal)}</td>
                    <td className={styles.num}>{snap.currentTotal === snap.recordedTotal ? "0" : fmtSigned(snap.currentTotal - snap.recordedTotal)}</td>
                    {hasCorrected ? <td /> : null}
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
            {snap.excluded.length ? (
              <p className={styles.muted}>
                Left out of the totals: {snap.excluded.map((e) => `${pn(e.sku)} in ${city(state.zones.find((z) => z.id === e.zoneId)!.facilityId)} ${zoneCode(e.zoneId)} (${e.postings} transactions)`).join("; ")}. Their postings exist, but no opening balance does.
              </p>
            ) : null}
            {snap.rows.some((r) => r.facilityId === "rtm") ? (
              <div className={styles.actions}>
                <Link className={styles.ghost} href={links.world({ view: "command", at: atSpec === "latest" ? undefined : specOf(state, k), object: rowFor ?? undefined })}>
                  <Icon name="orbit" size={15} /> {historical ? "See this state in the warehouse" : "Open the live warehouse"}
                </Link>
                <Link className={styles.ghost} href={links.world({ view: "twin", at: atSpec === "latest" ? undefined : specOf(state, k), object: rowFor ?? undefined })}>
                  Detailed 3D view
                </Link>
              </div>
            ) : null}
          </details>

          <details className={styles.block} data-fold>
            <summary><h2 id="tm-cmp">Compare two moments</h2></summary>
            <div className={styles.segment} role="group" aria-label="Comparison">
              <button type="button" aria-pressed={mode === "current"} onClick={() => setMode("current")}>
                This state and now
              </button>
              <button type="button" aria-pressed={mode === "incident"} onClick={() => setMode("incident")} disabled={!incident}>
                Before and after {incident?.incident.id ?? "an incident"}
              </button>
              <button type="button" aria-pressed={mode === "pinned"} onClick={() => setMode("pinned")} disabled={!pinned}>
                Pinned state and this state
              </button>
            </div>
            <div className={styles.actions}>
              <button
                type="button"
                className={styles.ghost}
                onClick={() => {
                  setPinned(specOf(state, k));
                  setMode("pinned");
                }}
              >
                Pin this state as A
              </button>
              {pinned ? <span className={styles.muted}>Pinned A: {boundaryName(resolveBoundary(state, pinned) ?? 0)}</span> : null}
            </div>
            <p className={styles.muted}>
              A: {mode === "incident" && incident ? `Just before ${incident.duplicate.id}` : boundaryName(cmp.kA)} ({fmtStamp(cmp.atA)}). B: {boundaryName(cmp.kB)} ({fmtStamp(cmp.atB)}). Recorded balances for {scopeLabel}; the difference is B minus A
              {cmp.kA > cmp.kB ? ", so going back in time reverses the sign" : ""}. Rows without an opening balance read as not available.
            </p>
            <dl className={styles.totals}>
              <div>
                <dt>A</dt>
                <dd>{fmtUnits(cmp.totalA)}</dd>
              </div>
              <div>
                <dt>B</dt>
                <dd>{fmtUnits(cmp.totalB)}</dd>
              </div>
              <div>
                <dt>Difference</dt>
                <dd>{cmp.totalB === cmp.totalA ? "0" : fmtSigned(cmp.totalB - cmp.totalA)}</dd>
              </div>
              <div>
                <dt>Transactions between</dt>
                <dd>{fmtUnits(cmp.between.length)}</dd>
              </div>
              <div>
                <dt>Fixes between</dt>
                <dd>{fmtUnits(cmp.compensations.length)}</dd>
              </div>
            </dl>
            {cmp.rows.length ? (
              <ul className={styles.diffs} aria-label="Products and areas that differ">
                {cmp.rows.slice(0, 12).map((r) => (
                  <li key={`${r.sku}${r.zoneId}`}>
                    <span>
                      <b><ProductLabel sku={r.sku} /></b> {city(r.facilityId)} {zoneCode(r.zoneId)}
                      <small>
                        {r.postings} transaction{r.postings === 1 ? "" : "s"}
                      </small>
                    </span>
                    <span className={styles.num}>{r.a !== null ? fmtUnits(r.a) : "n/a"}</span>
                    <Icon name="arrowRight" size={12} />
                    <span className={styles.num}>{r.b !== null ? fmtUnits(r.b) : "n/a"}</span>
                    <b className={styles.num} data-sign={r.diff === null ? "na" : r.diff < 0 ? "neg" : "pos"}>
                      {r.diff === null ? "Not available" : r.diff === 0 ? "0" : fmtSigned(r.diff)}
                    </b>
                  </li>
                ))}
                {cmp.rows.length > 12 ? <li className={styles.muted}>and {cmp.rows.length - 12} more</li> : null}
              </ul>
            ) : (
              <p className={styles.empty}>Nothing differs between the two moments.</p>
            )}
            {cmp.between.length ? (
              <>
                <h3>Transactions between A and B</h3>
                <ol className={styles.between}>
                  {cmp.between.slice(0, 10).map((t) => (
                    <li key={t.id} data-comp={t.type === "compensation"}>
                      <button type="button" onClick={() => move(idx.pos.get(t.id)!)}>
                        <span className={styles.mono}>
                          {fmtDate(t.at)} {fmtClock(t.at)}
                        </span>{" "}
                        <b className={styles.mono}>{t.id}</b> {TYPE_LABEL[t.type]}
                      </button>
                      <span className={styles.num}>{fmtSigned(t.qty)}</span>
                    </li>
                  ))}
                </ol>
                {cmp.between.length > 10 && links.transactions() ? (
                  <Link
                    className={styles.textLink}
                    href={links.transactions({ facility: scope.facility ?? undefined, zone: scope.zone ?? undefined, q: scope.sku ?? undefined, from: minuteOf(cmp.atA < cmp.atB ? cmp.atA : cmp.atB), to: minuteOf(cmp.atA < cmp.atB ? cmp.atB : cmp.atA) })!}
                  >
                    All {fmtUnits(cmp.between.length)} in Transactions (filtered by minute, so the ends may include same-minute transactions)
                  </Link>
                ) : null}
              </>
            ) : null}
          </details>

          <details className={`${styles.block} ${styles.events}`} data-fold onToggle={centreCurrent}>
            <summary><h2 id="tm-events">Every change, oldest first</h2></summary>
            <p className={styles.muted}>
              {fmtUnits(tl.points.length)} of {fmtUnits(n)} transactions. Use the arrow keys to step.
            </p>
            {lo > 0 ? (
              <button type="button" className={styles.more} onClick={() => setSpan((s) => ({ ...s, before: s.before + 40 }))}>
                Show earlier
              </button>
            ) : null}
            {tl.points.length ? (
              <ol className={styles.list} ref={listRef} onKeyDown={onListKey}>
                {k === 0 || pos < 0 ? (
                  <li data-current="true" data-kind="opening">
                    <span className={styles.mono}>{fmtDate(state.windowStart)}</span>
                    <span>Starting quantities</span>
                    <span />
                    <span className={styles.num}>{fmtUnits(tl.opening)}</span>
                  </li>
                ) : null}
                {rows.map((r) =>
                  r.kind === "posting" ? (
                    <li key={r.p.txn.id} data-current={r.p.k === k} data-between={r.p.k < k && tl.points[pos]?.k === r.p.k && !eventInScope}>
                      <span className={styles.mono}>
                        {fmtDate(r.p.txn.at)} {fmtClock(r.p.txn.at)}
                      </span>
                      <button type="button" data-k={r.p.k} aria-current={r.p.k === k ? "true" : undefined} onClick={() => move(r.p.k)}>
                        <b className={styles.mono}>{r.p.txn.id}</b> {TYPE_LABEL[r.p.txn.type]}
                        {scope.facility && scope.sku ? null : (
                          <small>
                            {pn(r.p.txn.sku)} {city(r.p.txn.facilityId)} {zoneCode(r.p.txn.zoneId)}
                          </small>
                        )}
                      </button>
                      <span className={styles.num}>{fmtSigned(r.p.txn.qty)}</span>
                      <span className={styles.num} title="Recorded total after this transaction">
                        {fmtUnits(r.p.recorded)}
                      </span>
                    </li>
                  ) : (
                    <li key={r.m.id} data-kind={r.kind} data-variance={r.m.variance !== null && r.m.variance !== 0}>
                      <span className={styles.mono}>
                        {fmtDate(r.m.at)} {fmtClock(r.m.at)}
                      </span>
                      <span className={styles.markerLabel}>
                        {r.m.label}
                        {r.m.variance ? `, ${fmtSigned(r.m.variance)} against the records` : ""}
                      </span>
                    </li>
                  ),
                )}
              </ol>
            ) : (
              <p className={styles.empty}>No transactions in this scope.</p>
            )}
            {hi < tl.points.length ? (
              <button type="button" className={styles.more} onClick={() => setSpan((s) => ({ ...s, after: s.after + 40 }))}>
                Show later
              </button>
            ) : null}
          </details>
        </div>
      </div>
    </div>
  );
}

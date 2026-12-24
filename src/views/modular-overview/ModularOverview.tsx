"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { useStudyTheme } from "@/lib/prefs";
import { useSession } from "@/views/shared/session";
import { useLinks } from "@/views/shared/links";
import {
  applyRecovery,
  flowTotals,
  getTxn,
  incidentStatus,
  integrityRings,
  stockSeries,
  transactionsBetween,
  transferLinks,
} from "@/rewind/model/engine";
import { fmtDate, fmtMoney, fmtSigned, fmtTime, fmtUnits } from "@/rewind/model/format";
import type { FacilityId, Transaction } from "@/rewind/model/types";
import { setTour } from "@/app-shell/tour";
import { Icon } from "@/views/shared/Icon";
import { RecoveryPreviewPanel } from "@/views/shared/RecoveryPreviewPanel";
import { TechDetails, Term } from "@/views/shared/Plain";
import { areaNameById, transactionTypeLabel, plainDetector, plainIncidentTitle as pit } from "@/rewind/plain/labels";
import { incidentSummary, shelfComparison } from "@/rewind/plain/incident-summary";
import tokens from "@/views/shared/tokens.module.css";
import { FlowRibbons, HistoryChart, Rings } from "./charts";
import styles from "./ModularOverview.module.css";

const RANGES = {
  today: { label: "Today", since: "2026-11-30T00:00:00.000Z", points: 61, dayScale: false },
  week: { label: "7 days", since: "2026-11-24T00:00:00.000Z", points: 85, dayScale: true },
  month: { label: "30 days", since: "2026-11-01T00:00:00.000Z", points: 120, dayScale: true },
} as const;
type RangeKey = keyof typeof RANGES;

// Label placement on the mini network map so nearby cities never collide.
const LABEL_SIDE: Record<FacilityId, "left" | "right" | "below"> = { den: "below", col: "left", aus: "below", rtm: "below" };

const TYPE_LABEL: Record<Transaction["type"], string> = {
  receipt: transactionTypeLabel("receipt"),
  sale: transactionTypeLabel("sale"),
  adjustment: transactionTypeLabel("adjustment"),
  transfer_out: transactionTypeLabel("transfer_out"),
  transfer_in: transactionTypeLabel("transfer_in"),
  compensation: "Correction",
};

export function ModularOverview() {
  const nav = useLinks();
  const [theme, setTheme] = useStudyTheme();
  const demo = useSession();
  const { state } = demo;
  const [range, setRange] = useState<RangeKey>("today");
  const [facilityId, setFacilityId] = useState<FacilityId | null>(null);
  const [sku, setSku] = useState("SKU-20193");
  // Until a choice is made, an open incident leads (read from the live session, which arrives after hydration).
  const [chosenFilter, setStreamFilter] = useState<"all" | "corrections" | null>(null);
  const streamFilter = chosenFilter ?? (state.incidents.some((i) => incidentStatus(state, i) === "open") ? "corrections" : "all");
  const [expanded, setExpanded] = useState<string | null>(null);

  const { since, points, dayScale } = RANGES[range];
  const facility = state.facilities.find((f) => f.id === facilityId) ?? null;
  const scopeName = facility?.name ?? "All facilities";

  const rings = useMemo(() => integrityRings(state, since, facilityId ?? undefined), [state, since, facilityId]);
  const flows = useMemo(() => flowTotals(state, since, facilityId ?? undefined), [state, since, facilityId]);
  const links = useMemo(() => transferLinks(state, state.windowStart), [state]);

  const scopedIncidents = state.incidents.filter(
    (i) => i.detectedAt >= since && (!facilityId || i.facilityId === facilityId),
  );
  const focus =
    scopedIncidents.find((i) => incidentStatus(state, i) === "open") ?? scopedIncidents[scopedIncidents.length - 1] ?? null;
  const focusOpen = focus ? incidentStatus(state, focus) === "open" : false;
  const summary = useMemo(() => (focus ? incidentSummary(state, focus.id) : null), [focus, state]);
  const focusComp = focus ? state.transactions.find((t) => t.compensates === focus.duplicateTxnId) : undefined;
  // The headline comparison, only while a shelf count can honestly be set against the records.
  const shelf = useMemo(() => (focus ? shelfComparison(state, focus.id) : null), [focus, state]);
  const shelfMax = shelf ? Math.max(shelf.recorded, shelf.counted, 1) : 1;
  // In the integrated app the next step is the explanation; approval lives in the Recovery Center.
  const fixHref = focus ? nav.recovery({ incident: focus.id }) : null;

  const seriesQuery = useMemo(() => ({ sku, facilityId: facilityId ?? undefined }), [sku, facilityId]);
  const series = useMemo(() => stockSeries(state, seriesQuery, since, points), [state, seriesQuery, since, points]);
  const previewSeries = useMemo(() => {
    if (!demo.preview || demo.preview.duplicate.sku !== sku) return null;
    if (facilityId && demo.preview.duplicate.facilityId !== facilityId) return null;
    return stockSeries(applyRecovery(state, demo.preview.incident.id), seriesQuery, since, points);
  }, [demo.preview, state, seriesQuery, since, points, sku, facilityId]);
  const marker = useMemo(() => {
    const inc = state.incidents.find(
      (i) => i.sku === sku && (!facilityId || i.facilityId === facilityId) && getTxn(state, i.duplicateTxnId).at >= since,
    );
    return inc ? { at: getTxn(state, inc.duplicateTxnId).at, label: "Recorded twice" } : null;
  }, [state, sku, facilityId, since]);

  const stream = useMemo(() => {
    const all = transactionsBetween(state, since, { facilityId: facilityId ?? undefined });
    const flagged = new Set(state.incidents.filter((i) => incidentStatus(state, i) === "open").map((i) => i.duplicateTxnId));
    const rows = streamFilter === "corrections"
      ? all.filter((t) => t.type === "compensation" || state.incidents.some((i) => i.duplicateTxnId === t.id))
      : all;
    return { rows: rows.slice(0, 6), total: all.length, flagged };
  }, [state, since, facilityId, streamFilter]);

  const timeline = useMemo(() => {
    if (!focus) return [];
    const original = getTxn(state, focus.originalTxnId);
    const duplicate = getTxn(state, focus.duplicateTxnId);
    const later = state.transactions
      .filter((t) => t.zoneId === duplicate.zoneId && t.sku === duplicate.sku && t.at > duplicate.at && t.type !== "compensation")
      .slice(0, 1);
    const recount = state.counts.find((c) => c.zoneId === duplicate.zoneId && c.at > duplicate.at);
    const events = [
      { at: original.at, label: "Recorded", id: original.id, kind: "normal" },
      { at: duplicate.at, label: "Recorded again (mistake)", id: duplicate.id, kind: "bad" },
      ...later.map((t) => ({ at: t.at, label: TYPE_LABEL[t.type], id: t.id, kind: "normal" })),
      { at: focus.detectedAt, label: "Detected", id: focus.id, kind: "bad" },
      ...(recount ? [{ at: recount.at, label: "Physical recount", id: `${fmtUnits(recount.countedUnits)} units`, kind: "normal" }] : []),
      ...(focusComp ? [{ at: focusComp.at, label: "Corrected", id: focusComp.id, kind: "good" }] : []),
    ];
    return events.sort((a, b) => a.at.localeCompare(b.at));
  }, [focus, focusComp, state]);

  const ringData = [
    {
      key: "counted",
      label: "Areas counted",
      value: rings.counted.value,
      total: rings.counted.total,
      detail: "areas checked by hand",
    },
    {
      key: "reconciled",
      label: "Counts that match",
      value: rings.reconciled.value,
      total: rings.reconciled.total,
      detail: "shelves agree with records",
    },
    {
      key: "recovered",
      label: "Units recovered",
      value: rings.recovered.value,
      total: rings.recovered.total,
      detail: "lost to double entries, now fixed",
    },
  ];

  // Frames the contiguous United States.
  const project = (lon: number, lat: number) => ({ x: ((lon + 124) / 46) * 100, y: ((46 - lat) / 16) * 100 });

  return (
    <div className={`${tokens.root} ${styles.root}`} data-theme={theme}>
      <header className={styles.bar}>
        <div className={styles.brand}>
          {!nav.embedded ? <span className={styles.wordmark}>Rewind</span> : null}
          <span className={styles.org} data-embedded={nav.embedded} data-hint={`A fictional company. Demo clock ${fmtDate(state.now)}, ${fmtTime(state.now)}.`} tabIndex={0}>Acme Logistics Co.</span>
          {!nav.embedded ? <span className={styles.demo}>Demo workspace</span> : null}
        </div>
        <div className={styles.segment} role="group" aria-label="Time range">
          {(Object.keys(RANGES) as RangeKey[]).map((k) => (
            <button key={k} type="button" aria-pressed={range === k} onClick={() => setRange(k)}>
              {RANGES[k].label}
            </button>
          ))}
        </div>
        <div className={styles.barTools}>
          {!nav.embedded ? <span className={styles.clock}>Demo clock {fmtDate(state.now)}, {fmtTime(state.now)}</span> : null}
          {!nav.embedded ? (
            <>
              {demo.isModified ? (
                <button type="button" className={styles.tool} onClick={demo.reset}>
                  <Icon name="reset" size={16} /> Reset demo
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

      <main className={styles.grid}>
        <div className={styles.titleBlock}>
        <h1 className={styles.pageTitle}>{scopeName}</h1>
        <p className={styles.intro}>
          Find mistakes in stock records and undo them safely.{" "}
          {nav.embedded ? (
            <Link href="/app" className={styles.tourLink} data-hint="The whole story in four stages." onClick={() => setTour(true)}>
              <Icon name="play" size={13} /> Quick tour
            </Link>
          ) : (
            <Link href={nav.guide()}>Take the tour</Link>
          )}
        </p>
        </div>

        {/* Integrity rings */}
        <section className={`${styles.module} ${styles.ringsModule}`} aria-labelledby="rings-h">
          <div className={styles.moduleHead}>
            <h2 id="rings-h">Are the records right?</h2>
            <span className={styles.scope}>{RANGES[range].label}</span>
          </div>
          <Rings rings={ringData} />
        </section>

        {/* Incident block */}
        <section
          className={`${styles.module} ${styles.incidentModule}`}
          data-state={!focus ? "calm" : focusOpen ? "open" : "recovered"}
          aria-labelledby="incident-h"
        >
          {!focus ? (
            <>
              <h2 id="incident-h" className={styles.incidentTitle}>No entries recorded twice</h2>
              <p className={styles.incidentMeta}>
                Nothing detected at {scopeName.toLowerCase() === "all facilities" ? "any facility" : scopeName} in the selected range.
              </p>
            </>
          ) : (
            <>
              <div className={styles.incidentTop}>
                <span className={styles.incidentStatus} data-hint={`Detected ${fmtDate(focus.detectedAt)}, ${fmtTime(focus.detectedAt)}.`}>
                  <Icon name={focusOpen ? "alert" : "check"} size={16} />
                  {focusOpen ? "Open incident" : "Fixed incident"}
                </span>
              </div>
              <h2 id="incident-h" className={styles.incidentTitle}>{pit(focus.title)}</h2>
              <p className={styles.incidentMeta}>
                {state.products.find((p) => p.sku === focus.sku)?.name}, {state.facilities.find((f) => f.id === focus.facilityId)?.name}
              </p>
              {shelf ? (
                <dl className={styles.shelf} aria-label="The records compared with the shelf">
                  {[
                    { label: "Records say", value: shelf.recorded },
                    { label: "Shelf count", value: shelf.counted },
                  ].map((row) => (
                    <div key={row.label}>
                      <dt>{row.label}</dt>
                      <dd>
                        <span className={styles.shelfTrack} aria-hidden="true">
                          <i style={{ width: `${(row.value / shelfMax) * 100}%` }} />
                          {row.value < shelfMax ? <em>{fmtUnits(shelfMax - row.value)} missing</em> : null}
                        </span>
                        <b>{fmtUnits(row.value)}</b>
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : (
              <dl className={styles.incidentFigures}>
                <div>
                  <dt>{focusOpen ? "Units missing from the records" : "Units restored"}</dt>
                  <dd>{fmtUnits(Math.abs(getTxn(state, focus.duplicateTxnId).qty))}</dd>
                </div>
                <div>
                  <dt>Value</dt>
                  <dd>
                    {fmtMoney(Math.abs(getTxn(state, focus.duplicateTxnId).qty) * (state.products.find((p) => p.sku === focus.sku)?.unitCost ?? 0))}
                  </dd>
                </div>
              </dl>
              )}
              {focusOpen ? (
                !fixHref && demo.preview && demo.preview.incident.id === focus.id ? (
                  <RecoveryPreviewPanel
                    preview={demo.preview}
                    tone="onSignal"
                    onApply={() => demo.apply(focus.id)}
                    continueHref={nav.recovery({ incident: focus.id })}
                    onCancel={demo.cancelPreview}
                  />
                ) : (
                  <div className={styles.incidentLinks}>
                    {fixHref ? (
                      <>
                        <Link className={styles.incidentAction} href={nav.investigate({ incident: focus.id, mode: "investigate" })}>
                          See what happened <Icon name="arrowRight" size={16} />
                        </Link>
                        <Link href={fixHref} onClick={() => demo.startPreview(focus.id)}>
                          Preview the fix
                        </Link>
                      </>
                    ) : (
                      <>
                        <button type="button" className={styles.incidentAction} onClick={() => demo.startPreview(focus.id)}>
                          Preview the fix <Icon name="arrowRight" size={16} />
                        </button>
                        <Link href={nav.investigate({ incident: focus.id, mode: "investigate" })}>Find out why</Link>
                      </>
                    )}
                  </div>
                )
              ) : focusComp ? (
                <>
                  <p className={styles.incidentFoot}>One correcting entry added. Both original entries are kept.</p>
                  {fixHref ? (
                    <div className={styles.incidentLinks}>
                      <Link className={styles.incidentAction} href="/app/simulation">
                        Break a safe copy yourself <Icon name="arrowRight" size={16} />
                      </Link>
                      {nav.timeMachine({ incident: focus.id }) ? <Link href={nav.timeMachine({ incident: focus.id })!}>See before and after</Link> : null}
                    </div>
                  ) : null}
                </>
              ) : null}
              <ol className={styles.timeline} aria-label="Incident timeline, oldest first">
                {timeline.map((e) => (
                  <li key={`${e.label}-${e.at}`} data-kind={e.kind} data-hint={`${fmtDate(e.at)}, ${fmtTime(e.at)}`} tabIndex={0}>
                    <span className={styles.tlLabel}>{e.label}</span>
                    <span className={styles.srOnly}>{fmtTime(e.at)}</span>
                  </li>
                ))}
              </ol>
              {demo.error ? <p role="alert">{demo.error}</p> : null}
              {summary ? (
                <details className={styles.more}>
                  <summary>Full explanation</summary>
                  <dl className={styles.plain} aria-label="What happened, in plain language">
                    <div><dt>What happened</dt><dd>{summary.what}</dd></div>
                    <div><dt>Where</dt><dd>{summary.where}</dd></div>
                    <div><dt>What it affects</dt><dd>{summary.affected}</dd></div>
                    <div><dt>Why it matters</dt><dd>{summary.why}</dd></div>
                    <div><dt><Term term="eligibility">Can it be fixed?</Term></dt><dd>{summary.fixable}</dd></div>
                    <div><dt>What to do next</dt><dd>{summary.next}</dd></div>
                  </dl>
                  <div className={styles.incidentLinks}>
                    {nav.transactions({ txn: focus.duplicateTxnId }) ? <Link href={nav.transactions({ txn: focus.duplicateTxnId })!}>See the second entry</Link> : null}
                    {nav.timeMachine({ incident: focus.id }) ? <Link href={nav.timeMachine({ incident: focus.id })!}>Before and after the mistake</Link> : null}
                    {nav.recovery({ incident: focus.id }) ? <Link href={nav.recovery({ incident: focus.id })!}>Recovery Center</Link> : null}
                    {focus.facilityId === "rtm" ? <Link href={nav.world({ zone: focus.zoneId })}>See it in the warehouse</Link> : null}
                  </div>
                  <TechDetails inherit>
                    <span>Incident {summary.ids.incident}, found by {plainDetector(focus.detectedBy)} on {fmtDate(focus.detectedAt)}, {fmtTime(focus.detectedAt)}</span>
                    <span>First entry {summary.ids.original}, second entry {summary.ids.duplicate}</span>
                    <span>Source document {summary.ids.sourceRef}, Product ID {summary.ids.sku}</span>
                    {summary.ids.compensation ? <span>Corrective transaction {summary.ids.compensation}</span> : null}
                  </TechDetails>
                </details>
              ) : null}
            </>
          )}
        </section>

        {/* Facility network */}
        <section className={`${styles.module} ${styles.networkModule}`} aria-labelledby="net-h">
          <div className={styles.moduleHead}>
            <h2 id="net-h">Facilities</h2>
            {facilityId ? (
              <button type="button" className={styles.clear} onClick={() => setFacilityId(null)}>
                Show all
              </button>
            ) : null}
          </div>
          <div className={styles.netMap} aria-hidden="true">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none">
              {links.map((l) => {
                const a = state.facilities.find((f) => f.id === l.from)!;
                const b = state.facilities.find((f) => f.id === l.to)!;
                const pa = project(a.lon, a.lat);
                const pb = project(b.lon, b.lat);
                const mx = (pa.x + pb.x) / 2;
                const my = Math.min(pa.y, pb.y) - Math.abs(pa.x - pb.x) * 0.35;
                return (
                  <path
                    key={l.ref}
                    d={`M${pa.x},${pa.y} Q${mx},${my} ${pb.x},${pb.y}`}
                    className={styles.netLink}
                    data-active={!facilityId || l.from === facilityId || l.to === facilityId}
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })}
            </svg>
            {state.facilities.map((f) => {
              const p = project(f.lon, f.lat);
              const hasOpen = state.incidents.some((i) => i.facilityId === f.id && incidentStatus(state, i) === "open");
              return (
                <span
                  key={f.id}
                  className={styles.netDot}
                  style={{ left: `${p.x}%`, top: `${p.y}%` }}
                  data-selected={facilityId === f.id}
                  data-alert={hasOpen}
                  data-label={LABEL_SIDE[f.id]}
                >
                  <span>{f.city}</span>
                </span>
              );
            })}
          </div>
          <ul className={styles.netList}>
            {state.facilities.map((f) => {
              const hasOpen = state.incidents.some((i) => i.facilityId === f.id && incidentStatus(state, i) === "open");
              return (
                <li key={f.id}>
                  <button type="button" aria-pressed={facilityId === f.id} onClick={() => setFacilityId(facilityId === f.id ? null : f.id)}>
                    <span>{f.name}</span>
                    <span className={styles.netState} data-alert={hasOpen}>{hasOpen ? "1 open" : ""}<span className={styles.srOnly}>{hasOpen ? "" : "Clear"}</span></span>
                  </button>
                </li>
              );
            })}
          </ul>
          <p className={styles.netNote}>
            <Link href={nav.network(facilityId ?? undefined)}>Open the map</Link>
          </p>
        </section>

        {/* Stock history */}
        <section className={`${styles.module} ${styles.historyModule}`} aria-labelledby="hist-h">
          <div className={styles.moduleHead}>
            <h2 id="hist-h">Stock over time</h2>
            <label className={styles.select}>
              <span className={styles.srOnly}>Product</span>
              <select value={sku} onChange={(e) => setSku(e.target.value)}>
                {state.products.map((p) => (
                  <option key={p.sku} value={p.sku}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p className={styles.historyNow}>
            <span className={styles.bigNumber}>{fmtUnits(series[series.length - 1]!.ledger)}</span>
            <span>
              units on hand {facility ? `at ${facility.name}` : "across all facilities"}
              {series[0] ? `, ${fmtSigned(series[series.length - 1]!.ledger - series[0].ledger)} in range` : ""}
            </span>
          </p>
          <HistoryChart series={series} previewSeries={previewSeries} marker={marker} dayScale={dayScale} />
        </section>

        {/* Flow */}
        <section className={`${styles.module} ${styles.flowModule}`} aria-labelledby="flow-h">
          <div className={styles.moduleHead}>
            <h2 id="flow-h">Stock coming in and going out</h2>
            <span className={styles.scope}>{RANGES[range].label}, {facility ? facility.name : "all facilities"}</span>
          </div>
          <FlowRibbons totals={flows} />
          <dl className={styles.flowAside}>
            <div>
              <dt>Adjustments</dt>
              <dd>{fmtUnits(flows.adjustments)} units</dd>
            </div>
            <div>
              <dt>Fixes</dt>
              <dd>{fmtUnits(flows.compensations)} units</dd>
            </div>
          </dl>
        </section>

        {/* Posting stream */}
        <section className={`${styles.module} ${styles.streamModule}`} aria-labelledby="stream-h">
          <div className={styles.moduleHead}>
            <h2 id="stream-h">Recent transactions</h2>
            <div className={styles.miniSegment} role="group" aria-label="Transaction filter">
              <button type="button" aria-pressed={streamFilter === "all"} onClick={() => setStreamFilter("all")}>All</button>
              <button type="button" aria-pressed={streamFilter === "corrections"} onClick={() => setStreamFilter("corrections")}>
                Mistakes and fixes
              </button>
            </div>
          </div>
          {stream.rows.length === 0 ? (
            <p className={styles.empty}>No transactions match this filter in the selected period.</p>
          ) : (
            <ul className={styles.stream}>
              {stream.rows.map((t) => {
                const isFlagged = stream.flagged.has(t.id);
                const open = expanded === t.id;
                return (
                  <li key={t.id} data-flagged={isFlagged} data-type={t.type}>
                    <button type="button" aria-expanded={open} onClick={() => setExpanded(open ? null : t.id)}>
                      <span className={styles.sTime}>{range === "today" ? fmtTime(t.at).replace(" UTC", "") : fmtDate(t.at)}</span>
                      <span className={styles.sType}>{TYPE_LABEL[t.type]}</span>
                      <span className={styles.sSku}>{state.products.find((p) => p.sku === t.sku)?.name ?? t.sku}</span>
                      <span className={styles.sQty}>{fmtSigned(t.qty)}</span>
                    </button>
                    {open ? (
                      <dl className={styles.sDetail}>
                        <div><dt>Transaction ID</dt><dd>{t.id}</dd></div>
                        <div><dt>Source document</dt><dd>{t.sourceRef}</dd></div>
                        <div><dt>Location</dt><dd>{areaNameById(state, t.zoneId)}, {state.facilities.find((f) => f.id === t.facilityId)?.city}</dd></div>
                        <div><dt>By</dt><dd>{t.actor}</dd></div>
                        {t.compensates ? <div><dt>Cancels out</dt><dd>{t.compensates}</dd></div> : null}
                        {isFlagged ? <div><dt>Status</dt><dd>Flagged: recorded twice</dd></div> : null}
                      </dl>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
          <p className={styles.streamFoot}>
            {nav.transactions() ? <Link href={nav.transactions()!}>See all {fmtUnits(stream.total)} transactions</Link> : `Showing ${Math.min(6, stream.total)} of ${fmtUnits(stream.total)}`}
          </p>
        </section>
      </main>
    </div>
  );
}

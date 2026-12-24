"use client";

import { productNameOf as pn, plainIncidentTitle as pit } from "@/rewind/plain/labels";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useStudyTheme } from "@/lib/prefs";
import { useSession } from "@/views/shared/session";
import { useLinks } from "@/views/shared/links";
import {
  applyRecovery,
  incidentGraph,
  incidentStatus,
  stockSeries,
  transactionsBetween,
  zoneEvents,
  type GraphNode,
} from "@/rewind/model/engine";
import { SCENARIO_INCIDENT_ID } from "@/rewind/model/fixtures";
import { fmtDate, fmtSigned, fmtTime, fmtUnits } from "@/rewind/model/format";
import type { FacilityId, Transaction } from "@/rewind/model/types";
import { HistoryChart } from "@/views/modular-overview/charts";
import { areaName } from "@/rewind/plain/labels";
import { incidentObjects } from "@/rewind/spatial/objects";
import { incidentObservations } from "@/rewind/ledger/explorer";
import { Icon } from "@/views/shared/Icon";
import { areaNameById, plainCheck, transactionTypeLabel } from "@/rewind/plain/labels";
import { incidentChronology, incidentSummary, plainRelation } from "@/rewind/plain/incident-summary";
import tokens from "@/views/shared/tokens.module.css";
import styles from "./AdaptiveCanvas.module.css";

type Mode = "explore" | "investigate" | "history" | "preview" | "recovered";
const MODES: { id: Mode; label: string }[] = [
  { id: "explore", label: "Browse" },
  { id: "investigate", label: "Investigate" },
  { id: "history", label: "Timeline" },
  { id: "preview", label: "Preview fix" },
  { id: "recovered", label: "Fixed" },
];
const TODAY = "2026-11-30T00:00:00.000Z";
const TYPE: Record<Transaction["type"], string> = {
  receipt: transactionTypeLabel("receipt"),
  sale: transactionTypeLabel("sale"),
  adjustment: transactionTypeLabel("adjustment"),
  transfer_in: transactionTypeLabel("transfer_in"),
  transfer_out: transactionTypeLabel("transfer_out"),
  compensation: "Corrective transaction",
};

const KIND_LABEL: Record<string, string> = {
  facility: "Facility",
  zone: "Area",
  product: "Product",
  original: "First entry",
  duplicate: "Repeated entry",
  later: "Later transaction",
  incident: "Incident",
  count: "Physical count",
  compensation: "Corrective transaction",
};

// Graph lanes: structure | postings in time order | evidence | correction.
const LANE_X = { structure: 120, postings: 400, evidence: 660, correction: 880 };

export function AdaptiveCanvas({
  initialIncident = null,
  initialMode = "explore",
  initialTxn = null,
}: { initialIncident?: string | null; initialMode?: Mode; initialTxn?: string | null } = {}) {
  const nav = useLinks();
  const [theme, setTheme] = useStudyTheme();
  const demo = useSession();
  const { state } = demo;
  const incidentId = initialIncident ?? SCENARIO_INCIDENT_ID;
  // Preview and recovered are reached by actions, never directly from a URL.
  const [mode, setMode] = useState<Mode>(initialMode === "preview" || initialMode === "recovered" ? "investigate" : initialMode);
  const [facility, setFacility] = useState<FacilityId | "all">("rtm");
  const [typeFilter, setTypeFilter] = useState<"all" | Transaction["type"]>("all");
  const [selectedTxn, setSelectedTxn] = useState<string | null>(initialTxn);
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [historyAt, setHistoryAt] = useState<string | null>(null);
  // The story is the default; the relationship graph is shown on request.
  const [view, setView] = useState<"story" | "graph">(initialTxn ? "graph" : "story");
  const headingRef = useRef<HTMLHeadingElement>(null);

  const incident = state.incidents.find((i) => i.id === incidentId)!;
  const open = incidentStatus(state, incident) === "open";
  if (mode === "recovered" && open) setMode("investigate");
  const graph = useMemo(() => incidentGraph(state, incident.id), [state, incident.id]);
  const events = useMemo(() => zoneEvents(state, incident.zoneId, incident.sku, TODAY), [state, incident]);

  const stream = useMemo(
    () =>
      transactionsBetween(state, TODAY, { facilityId: facility === "all" ? undefined : facility }).filter(
        (t) => typeFilter === "all" || t.type === typeFilter,
      ),
    [state, facility, typeFilter],
  );
  const txn = selectedTxn ? state.transactions.find((t) => t.id === selectedTxn) ?? null : null;
  const txnIncident = txn ? state.incidents.find((i) => i.originalTxnId === txn.id || i.duplicateTxnId === txn.id) : undefined;

  const go = (next: Mode) => {
    setMode(next);
    if (next === "preview" && open) demo.startPreview(incident.id);
    if (next !== "preview") demo.cancelPreview();
  };

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, [mode]);

  // Node placement is deterministic and derived from node kind and time.
  const layout = useMemo(() => {
    const pos = new Map<string, { x: number; y: number }>();
    const postings = graph.nodes.filter((n) => ["original", "duplicate", "later"].includes(n.kind)).sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));
    graph.nodes.forEach((n) => {
      if (n.kind === "facility") pos.set(n.id, { x: LANE_X.structure, y: 70 });
      if (n.kind === "zone") pos.set(n.id, { x: LANE_X.structure, y: 190 });
      if (n.kind === "product") pos.set(n.id, { x: LANE_X.structure, y: 310 });
      if (n.kind === "incident") pos.set(n.id, { x: LANE_X.evidence, y: 120 });
      if (n.kind === "count") pos.set(n.id, { x: LANE_X.evidence, y: 270 });
    });
    postings.forEach((n, i) => pos.set(n.id, { x: LANE_X.postings, y: 60 + i * (300 / Math.max(1, postings.length - 1)) }));
    const comp = graph.nodes.find((n) => n.kind === "compensation");
    if (comp) pos.set(comp.id, { x: LANE_X.correction, y: pos.get(incident.duplicateTxnId)!.y });
    return pos;
  }, [graph, incident.duplicateTxnId]);
  const node = selectedNode ? graph.nodes.find((n) => n.id === selectedNode) ?? null : null;

  const series = useMemo(() => stockSeries(state, { zoneId: incident.zoneId, sku: incident.sku }, TODAY, 61), [state, incident]);
  const previewSeries = useMemo(
    () => (demo.preview ? stockSeries(applyRecovery(state, incident.id), { zoneId: incident.zoneId, sku: incident.sku }, TODAY, 61) : null),
    [demo.preview, state, incident],
  );
  const historyEvent = historyAt ? events.find((e) => e.txn.id === historyAt) ?? null : null;
  const comp = state.transactions.find((t) => t.compensates === incident.duplicateTxnId);
  const observed = useMemo(() => incidentObservations(state, incident.id), [state, incident.id]);
  const txnHref = (id: string) => nav.transactions({ txn: id });
  const summaryText = incidentSummary(state, incident.id);
  const chronology = incidentChronology(state, incident.id);
  const original = state.transactions.find((t) => t.id === incident.originalTxnId);
  const duplicate = state.transactions.find((t) => t.id === incident.duplicateTxnId);
  const gapSeconds = original && duplicate ? Math.round((Date.parse(duplicate.at) - Date.parse(original.at)) / 1000) : null;
  const fixHref = nav.recovery({ incident: incident.id });

  // Display wording for graph nodes; the graph's ids and structure are unchanged.
  const nodeText = (n: GraphNode) => {
    if (n.kind === "zone") return { label: areaName(n.detail), detail: n.detail };
    if (n.kind === "product") return { label: n.detail, detail: n.label };
    if (n.kind === "original") return { label: "First entry", detail: `${n.label}, ${n.detail}` };
    if (n.kind === "duplicate") return { label: "Repeated entry", detail: `${n.label}, ${n.detail}` };
    if (n.kind === "later") return { label: "Later transaction", detail: `${n.label}, ${n.detail}` };
    if (n.kind === "incident") return { label: "Incident", detail: `${n.label}, ${n.detail}` };
    if (n.kind === "compensation") return { label: "Corrective transaction", detail: `${n.label}, ${n.detail}` };
    return { label: n.label, detail: n.detail };
  };

  const renderGraph = (compact = false) => (
    <svg viewBox="0 0 1000 380" className={styles.graph} data-compact={compact} role="group" aria-label="How the records for this incident connect">
      {graph.edges.map((e) => {
        const a = layout.get(e.from)!;
        const b = layout.get(e.to)!;
        const mx = (a.x + b.x) / 2;
        return (
          <g key={`${e.from}-${e.to}-${e.relation}`} className={styles.edge} data-kind={e.kind}>
            <path d={`M${a.x},${a.y} C${mx},${a.y} ${mx},${b.y} ${b.x},${b.y}`} vectorEffect="non-scaling-stroke" />
            {!compact ? (
              <text x={mx} y={(a.y + b.y) / 2 - 6} textAnchor="middle">
                {plainRelation(e.relation)}
              </text>
            ) : null}
          </g>
        );
      })}
      {graph.nodes.map((n) => {
        const p = layout.get(n.id)!;
        return (
          <g
            key={n.id}
            className={styles.node}
            data-kind={n.kind}
            data-selected={selectedNode === n.id}
            transform={`translate(${p.x} ${p.y})`}
            tabIndex={compact ? -1 : 0}
            role={compact ? undefined : "button"}
            aria-label={compact ? undefined : `${nodeText(n).label}: ${nodeText(n).detail}`}
            onClick={() => !compact && setSelectedNode(n.id)}
            onKeyDown={(ev) => {
              if (!compact && (ev.key === "Enter" || ev.key === " ")) {
                ev.preventDefault();
                setSelectedNode(n.id);
              }
            }}
          >
            <rect x={-78} y={-22} width={156} height={44} rx={n.kind === "incident" ? 22 : 10} />
            <text y={-3} textAnchor="middle" className={styles.nodeLabel}>
              {nodeText(n).label}
            </text>
            <text y={13} textAnchor="middle" className={styles.nodeDetail}>
              {nodeText(n).detail.length > 26 ? `${nodeText(n).detail.slice(0, 25)}…` : nodeText(n).detail}
            </text>
          </g>
        );
      })}
    </svg>
  );

  // The physical observations behind the incident, kept apart from ledger balances.
  const renderObservations = (compact = false) => (
    <section className={styles.observations} aria-label="Physical counts">
      <h2>Physical counts of {pn(incident.sku)}</h2>
      {observed.available ? (
        <>
          <p className={styles.muted}>A fix changes records, never counts.</p>
          <table className={styles.obsTable}>
            <thead>
              <tr><th>Counted (UTC)</th><th className={styles.num}>Counted</th><th className={styles.num}>Records showed</th><th className={styles.num}>Difference</th></tr>
            </thead>
            <tbody>
              {observed.items.slice(0, compact ? 3 : 6).map((o) => (
                <tr key={o.id} data-variance={o.variance !== 0}>
                  <td className={styles.mono}>{fmtDate(o.at)} {fmtTime(o.at).replace(" UTC", "")}</td>
                  <td className={styles.num}>{fmtUnits(o.quantity)}</td>
                  <td className={styles.num}>{fmtUnits(o.ledgerAtCount)}</td>
                  <td className={styles.num}>{fmtSigned(o.variance)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!compact ? <p className={styles.muted}>Source: the area&apos;s physical counts, divided by product with the seeded rule documented in ARCHITECTURE.md.</p> : null}
        </>
      ) : (
        <p className={styles.muted}>Not available. {observed.reason}</p>
      )}
    </section>
  );

  const renderNode = (n: GraphNode) => {
    const t = state.transactions.find((x) => x.id === n.id);
    return (
      <div className={styles.nodeCard} role="region" aria-label={`${n.label} details`}>
        <div className={styles.nodeHead}>
          <span className={styles.kind} data-kind={n.kind}>{KIND_LABEL[n.kind] ?? n.kind}</span>
          <button type="button" className={styles.iconBtn} onClick={() => setSelectedNode(null)} aria-label="Close node details">
            <Icon name="close" size={14} />
          </button>
        </div>
        <h3>{nodeText(n).label}</h3>
        <p>{nodeText(n).detail}</p>
        {n.at ? <p className={styles.muted}>{fmtDate(n.at)} {fmtTime(n.at)}</p> : null}
        {t ? (
          <dl>
            <div><dt>Source document</dt><dd>{t.sourceRef}</dd></div>
            <div><dt>By</dt><dd>{t.actor}</dd></div>
            <div><dt>Change</dt><dd>{fmtSigned(t.qty)} units</dd></div>
          </dl>
        ) : null}
        {t && txnHref(t.id) ? <Link className={styles.txnLink} href={txnHref(t.id)!}>Open {t.id} in Transactions</Link> : null}
        {n.kind === "count" ? renderObservations(true) : null}
        <ul className={styles.relations}>
          {graph.edges.filter((e) => e.from === n.id || e.to === n.id).map((e) => (
            <li key={`${e.from}${e.to}${e.relation}`} data-kind={e.kind}>
              {e.from === n.id ? "→" : "←"} {plainRelation(e.relation)}{" "}
              <b>{(() => { const o = graph.nodes.find((x) => x.id === (e.from === n.id ? e.to : e.from)); return o ? nodeText(o).label : ""; })()}</b>
            </li>
          ))}
        </ul>
      </div>
    );
  };

  return (
    <div className={`${tokens.root} ${styles.root}`} data-theme={theme} data-mode={mode}>
      {nav.embedded ? null : (
      <header className={styles.bar}>
        {!nav.embedded ? (
          <>
            <span className={styles.wordmark}>Rewind</span>
            <span className={styles.demo}>Demo workspace</span>
          </>
        ) : null}
        <nav className={styles.path} aria-label="Steps of an investigation">
          {MODES.map((m, i) => {
            const reachable = m.id === "explore" || m.id === "investigate" || m.id === "history" || (m.id === "preview" && open) || (m.id === "recovered" && !open);
            return (
              <button key={m.id} type="button" aria-current={mode === m.id ? "page" : undefined} disabled={!reachable} onClick={() => go(m.id)}>
                <span>{i + 1}</span>
                {m.label}
              </button>
            );
          })}
        </nav>
        <div className={styles.tools}>
          {!nav.embedded ? (
            <>
              {demo.isModified ? (
                <button type="button" className={styles.tool} onClick={() => { demo.reset(); go("explore"); }}>
                  <Icon name="reset" size={15} /> Reset demo
                </button>
              ) : null}
              <button type="button" className={styles.iconBtn} onClick={() => setTheme(theme === "light" ? "dark" : "light")} aria-label={`Switch to ${theme === "light" ? "dark" : "light"} theme`}>
                <Icon name={theme === "light" ? "moon" : "sun"} size={16} />
              </button>
            </>
          ) : null}
        </div>
      </header>
      )}

      <main className={styles.canvas}>
        {mode === "explore" ? (
          <>
            <section className={styles.main} aria-labelledby="mode-h">
              <div className={styles.mainHead}>
                <h1 id="mode-h" ref={headingRef} tabIndex={-1}>Today&apos;s transactions</h1>
                {nav.embedded ? <button type="button" className={styles.secondary} onClick={() => go("investigate")}>Back to the story</button> : null}
                <div className={styles.filters}>
                  <label>
                    <span className={styles.srOnly}>Facility</span>
                    <select value={facility} onChange={(e) => setFacility(e.target.value as FacilityId | "all")}>
                      <option value="all">All facilities</option>
                      {state.facilities.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                    </select>
                  </label>
                  <label>
                    <span className={styles.srOnly}>Transaction type</span>
                    <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value as typeof typeFilter)}>
                      <option value="all">All types</option>
                      {Object.entries(TYPE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                  </label>
                </div>
              </div>
              {open ? (
                <button type="button" className={styles.alertStrip} onClick={() => go("investigate")}>
                  <Icon name="alert" size={16} />
                  <span><b>Open incident:</b> {pit(incident.title)}</span>
                  <span className={styles.alertGo}>Find out why <Icon name="arrowRight" size={14} /></span>
                </button>
              ) : null}
              <table className={styles.table}>
                <thead>
                  <tr><th>Time</th><th>Product</th><th>What happened</th><th>Where</th><th className={styles.num}>Change</th></tr>
                </thead>
                <tbody>
                  {stream.slice(0, 40).map((t) => {
                    const flagged = state.incidents.some((i) => i.duplicateTxnId === t.id && incidentStatus(state, i) === "open");
                    return (
                      <tr key={t.id} aria-selected={selectedTxn === t.id} data-flagged={flagged} data-type={t.type} onClick={() => setSelectedTxn(t.id)}>
                        <td>{fmtTime(t.at).replace(" UTC", "")}</td>
                        <td>
                          <button type="button" className={styles.rowBtn} data-hint={`Transaction ${t.id}. Product ID ${t.sku}.`} aria-label={`${pn(t.sku)}, transaction ${t.id}`} onClick={() => setSelectedTxn(t.id)}>
                            {pn(t.sku)}
                          </button>
                        </td>
                        <td>{TYPE[t.type]}{flagged ? " · recorded twice" : ""}</td>
                        <td>{areaNameById(state, t.zoneId)} · {state.facilities.find((f) => f.id === t.facilityId)?.city}</td>
                        <td className={styles.num}>{fmtSigned(t.qty)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {stream.length === 0 ? <p className={styles.muted}>No transactions match these filters today.</p> : null}
              {stream.length > 40 ? <p className={styles.muted}>Showing 40 of {stream.length}.</p> : null}
            </section>
            {txn ? (
              <aside className={styles.context} aria-label="Selected transaction">
                <span className={styles.kind} data-kind={txnIncident ? (txnIncident.duplicateTxnId === txn.id ? "duplicate" : "original") : txn.type === "compensation" ? "compensation" : "later"}>
                  {TYPE[txn.type]}
                </span>
                <h2>{txn.id}</h2>
                <dl>
                  <div><dt>When</dt><dd>{fmtDate(txn.at)} {fmtTime(txn.at)}</dd></div>
                  <div><dt>Change</dt><dd>{fmtSigned(txn.qty)} units of {pn(txn.sku)}</dd></div>
                  <div><dt>Source document</dt><dd>{txn.sourceRef}</dd></div>
                  <div><dt>By</dt><dd>{txn.actor}</dd></div>
                  <div><dt>Location</dt><dd>{areaNameById(state, txn.zoneId)}</dd></div>
                </dl>
                {txnHref(txn.id) ? <Link className={styles.txnLink} href={txnHref(txn.id)!}>Open in Transactions</Link> : null}
                {txnIncident ? (
                  <button type="button" className={styles.primary} onClick={() => { setSelectedNode(txn.id); setView("graph"); go("investigate"); }}>
                    Find out why ({txnIncident.id})
                  </button>
                ) : (
                  <p className={styles.muted}>No incident mentions this transaction.</p>
                )}
              </aside>
            ) : null}
          </>
        ) : null}

        {mode === "investigate" || mode === "recovered" ? (
          <>
            <section className={styles.main} aria-labelledby="mode-h">
              <div className={styles.mainHead}>
                <h1 id="mode-h" ref={headingRef} tabIndex={-1}>
                  {pit(incident.title)}
                </h1>
                <div className={styles.viewSwitch} role="group" aria-label="How to show this incident">
                  <button type="button" aria-pressed={view === "story"} onClick={() => setView("story")}>Story</button>
                  <button type="button" aria-pressed={view === "graph"} onClick={() => setView("graph")}>Relationship graph</button>
                </div>
              </div>
              {view === "story" ? (
                <div className={styles.story}>
                  {original && duplicate && gapSeconds !== null ? (
                    <div className={styles.twice} role="group" aria-label="The same entry, made twice">
                      <div data-hint={`${original.id}, ${fmtTime(original.at)}`} tabIndex={0}>
                        <span>Entered</span>
                        <b>{fmtSigned(original.qty)}</b>
                      </div>
                      <p>
                        {gapSeconds < 120 ? `${gapSeconds} seconds` : `${Math.round(gapSeconds / 60)} minutes`} later
                        <Icon name="arrowRight" size={18} />
                      </p>
                      <div data-bad data-hint={`${duplicate.id}, ${fmtTime(duplicate.at)}`} tabIndex={0}>
                        <span>Entered again: the mistake</span>
                        <b>{fmtSigned(duplicate.qty)}</b>
                      </div>
                      {comp ? (
                        <div data-fix data-hint={`${comp.id}, ${fmtTime(comp.at)}`} tabIndex={0}>
                          <span>Correcting entry</span>
                          <b>{fmtSigned(comp.qty)}</b>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                  <p className={styles.twiceNote}>
                    {pn(incident.sku)}, {areaNameById(state, incident.zoneId)}. {duplicate ? <span data-hint={`Source document ${duplicate.sourceRef}`} tabIndex={0}>Same paperwork, entered twice.</span> : null}
                  </p>
                </div>
              ) : (
                <>
                  <div className={styles.legend}>
                    <span data-kind="structure">Where it happened</span>
                    <span data-kind="evidence">Evidence</span>
                    <span data-kind="sequence">Order in time (not cause)</span>
                    <span data-kind="correction">The fix</span>
                  </div>
                  <div className={styles.graphScroll} role="region" aria-label="Relationship graph, scrollable on small screens" tabIndex={0}>
                    {renderGraph()}
                  </div>
                </>
              )}
              <div className={styles.actions}>
                {mode === "investigate" && open ? (
                  fixHref ? (
                    <Link className={styles.primary} href={fixHref} onClick={() => demo.startPreview(incident.id)}>
                      Preview the fix
                    </Link>
                  ) : (
                    <button type="button" className={styles.primary} onClick={() => go("preview")}>Preview the fix</button>
                  )
                ) : (
                  <>
                    <p className={styles.recoveredNote}>
                      <Icon name="check" size={16} /> Fixed. One correcting entry added, nothing deleted.
                    </p>
                    {fixHref ? <Link className={styles.primary} href={fixHref}>See the result</Link> : null}
                  </>
                )}
                {nav.embedded && incident.facilityId === "rtm" ? (
                  <Link href={nav.world({ zone: incident.zoneId, object: incidentObjects(state, incident.id)[1] })} className={styles.quietLink}>See it in the warehouse</Link>
                ) : nav.embedded && nav.timeMachine({ incident: incident.id }) ? (
                  <Link href={nav.timeMachine({ incident: incident.id })!} className={styles.quietLink}>See the history</Link>
                ) : null}
              </div>
              {view === "story" ? (
                <details className={styles.explain}>
                  <summary>Full story, {chronology.length} events</summary>
                  <ol className={styles.chronology} aria-label="What happened, oldest first">
                    {chronology.map((e) => (
                      <li key={`${e.recordId}-${e.at}`} data-kind={e.kind}>
                        <span className={styles.mono}>{fmtTime(e.at).replace(" UTC", "")}</span>
                        <details open={e.kind === "bad" && e.recordId === incident.duplicateTxnId}>
                          <summary>{e.label}</summary>
                          <p>{e.detail}</p>
                          <small className={styles.mono}>{e.recordId}</small>
                          {e.recordId === incident.duplicateTxnId && txnHref(e.recordId) ? (
                            <Link className={styles.txnLink} href={txnHref(e.recordId)!}>See the repeated entry</Link>
                          ) : null}
                        </details>
                      </li>
                    ))}
                  </ol>
                  {summaryText ? (
                    <dl className={styles.storySummary} aria-label="In plain terms">
                      <div><dt>What went wrong</dt><dd>{summaryText.what}</dd></div>
                      <div><dt>What it affects</dt><dd>{summaryText.where} {summaryText.affected}</dd></div>
                      <div><dt>Can it be fixed?</dt><dd>{summaryText.fixable}</dd></div>
                    </dl>
                  ) : null}
                  <div className={styles.actions}>
                    <button type="button" className={styles.secondary} onClick={() => go("history")}>See the stock timeline</button>
                    {nav.embedded && open ? <button type="button" className={styles.secondary} onClick={() => go("preview")}>Compare on a chart</button> : null}
                    {nav.embedded ? <button type="button" className={styles.secondary} onClick={() => go("explore")}>All of today&apos;s entries</button> : null}
                  </div>
                </details>
              ) : null}
            </section>
            {node ? <aside className={styles.context}>{renderNode(node)}</aside> : null}
          </>
        ) : null}

        {mode === "history" ? (
          <>
            <section className={styles.main} aria-labelledby="mode-h">
              <div className={styles.mainHead}>
                <h1 id="mode-h" ref={headingRef} tabIndex={-1}>{pn(incident.sku)} in {areaNameById(state, incident.zoneId)}, today</h1>
                <span className={styles.muted}>Read-only. Selecting a moment never changes the present.</span>
              </div>
              <HistoryChart series={series} previewSeries={null} marker={{ at: state.transactions.find((t) => t.id === incident.duplicateTxnId)!.at, label: `Recorded twice (${incident.duplicateTxnId})` }} dayScale={false} />
              <ol className={styles.timeline}>
                {events.map((e) => (
                  <li key={e.txn.id} data-dup={e.txn.id === incident.duplicateTxnId}>
                    <button type="button" aria-pressed={historyAt === e.txn.id} onClick={() => setHistoryAt(historyAt === e.txn.id ? null : e.txn.id)}>
                      <span className={styles.mono}>{fmtTime(e.txn.at).replace(" UTC", "")}</span>
                      <b>{TYPE[e.txn.type]}</b>
                      <span>{fmtSigned(e.txn.qty)}</span>
                    </button>
                  </li>
                ))}
              </ol>
              {historyEvent ? (
                <p className={styles.historyNote} role="status">
                  After {historyEvent.txn.id} at {fmtTime(historyEvent.txn.at)}: {fmtUnits(historyEvent.balanceAfter)} units of {pn(incident.sku)} on record.
                </p>
              ) : null}
              <div className={styles.actions}>
                {open ? <button type="button" className={styles.primary} onClick={() => go("preview")}>Preview the fix</button> : null}
                <button type="button" className={styles.secondary} onClick={() => go("investigate")}>Back to the story</button>
              </div>
              <details className={styles.explain}>
                <summary>Physical counts</summary>
                {renderObservations()}
              </details>
            </section>
          </>
        ) : null}

        {mode === "preview" && demo.preview ? (
          <section className={`${styles.main} ${styles.compare}`} aria-labelledby="mode-h">
            <div className={styles.mainHead}>
              <h1 id="mode-h" ref={headingRef} tabIndex={-1}>Before and after the fix</h1>
            </div>
            <div className={styles.sides}>
              {[
                { key: "current", title: "Now", value: demo.preview.before, rows: events.map((e) => e.txn) },
                { key: "corrected", title: "After the fix", value: demo.preview.after, rows: [...events.map((e) => e.txn), demo.preview.compensation] },
              ].map((side) => (
                <div key={side.key} className={styles.side} data-side={side.key}>
                  <h2>{side.title}</h2>
                  <p className={styles.sideValue}>{fmtUnits(side.value)} <span>units of {pn(incident.sku)}</span></p>
                  <details className={styles.explain}>
                    <summary>{side.rows.length} entries</summary>
                    <ol>
                      {side.rows.map((t) => (
                        <li key={t.id} data-new={t.id === demo.preview!.compensation.id} data-dup={t.id === incident.duplicateTxnId}>
                          <span className={styles.mono}>{fmtTime(t.at).replace(" UTC", "")}</span>
                          <span className={styles.mono}>{t.id}</span>
                          <span>{TYPE[t.type]}</span>
                          <b>{fmtSigned(t.qty)}</b>
                        </li>
                      ))}
                    </ol>
                  </details>
                </div>
              ))}
            </div>
            <div className={styles.actions}>
              {nav.recovery({ incident: incident.id }) ? (
                <Link className={styles.primary} href={nav.recovery({ incident: incident.id })!} aria-disabled={!demo.preview.canApply}>
                  Review and approve in the Recovery Center
                </Link>
              ) : (
                <button type="button" className={styles.primary} disabled={!demo.preview.canApply} onClick={() => { demo.apply(incident.id); setSelectedNode(null); setMode("recovered"); }}>
                  Approve the fix ({demo.preview.compensation.id})
                </button>
              )}
              <button type="button" className={styles.secondary} onClick={() => go("investigate")}>Cancel</button>
              <span className={styles.muted}>{nav.recovery() ? "This preview has not changed anything. You approve the fix in the Recovery Center, after a confirmation." : "Simulated in this tab only. The original entries stay in the history."}</span>
            </div>
            <HistoryChart series={series} previewSeries={previewSeries} marker={null} dayScale={false} />
            <details className={styles.explain} open={demo.preview.checks.some((c) => !c.pass)}>
              <summary>
                Safety checks: {demo.preview.checks.filter((c) => c.pass).length} of {demo.preview.checks.length} pass
              </summary>
              <ul className={styles.checks}>
                {demo.preview.checks.map((c) => (
                  <li key={c.label} data-pass={c.pass}><Icon name={c.pass ? "check" : "close"} size={14} /> {plainCheck(c.label)}</li>
                ))}
              </ul>
            </details>
          </section>
        ) : null}
      </main>
    </div>
  );
}

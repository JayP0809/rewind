"use client";

import { productNameOf as pn } from "@/rewind/plain/labels";
import { transactionTypeLabel } from "@/rewind/plain/labels";
import Link from "next/link";
import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useStudyTheme } from "@/lib/prefs";
import { createDemoState, SCENARIO_INCIDENT_ID, HUB_NAME, HUB_CITY } from "@/rewind/model/fixtures";
import {
  facilitySummary,
  getTxn,
  latestCount,
  onHand,
  previewRecovery,
  zoneEvents,
  zoneSummaries,
} from "@/rewind/model/engine";
import { GUIDED_STAGES, guidedReducer, initGuided, isRecovered, type StageNumber } from "@/rewind/model/guided";
import { fmtMoney, fmtSigned, fmtTime, fmtUnits } from "@/rewind/model/format";
import { PlanView } from "@/views/command-center/PlanView";
import { Icon } from "@/views/shared/Icon";
import { Popover } from "@/views/shared/Popover";
import { usePrefersReducedMotion, useWebglChoice } from "@/views/shared/hooks";
import { RecoveryPreviewPanel } from "@/views/shared/RecoveryPreviewPanel";
import { useWarehouseScene } from "@/views/shared/useWarehouseScene";
import { activityFor, DELIVERY_CLIP } from "@/views/shared/activity";
import { activityLine } from "@/views/shared/ActivityBar";
import type { ActivityStatus } from "@/views/command-center/scene";
import { useLinks } from "@/views/shared/links";
import tokens from "@/views/shared/tokens.module.css";
import { locationFill, slotSpans } from "@/rewind/spatial/objects";
import styles from "./Guided.module.css";

const BASE = createDemoState();
const FACILITY = "rtm" as const;
const TODAY = "2026-11-30T00:00:00.000Z";
const DELIVERY_TXN = "TX-88190";

export function Guided() {
  const nav = useLinks();
  const [theme, setTheme] = useStudyTheme();
  const reducedMotion = usePrefersReducedMotion();
  const webgl = useWebglChoice();
  const [lost, setLost] = useState(false);
  const renderer = webgl === "webgl" && !lost ? "webgl" : "fallback";
  const [g, dispatch] = useReducer(guidedReducer, undefined, () => initGuided(BASE, SCENARIO_INCIDENT_ID));
  const [exploring, setExploring] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  // The guide animates its own copy of the scenario; it never touches the workspace session.
  const activity = activityFor(BASE);
  const [activityStatus, setActivityStatus] = useState<ActivityStatus | null>(null);

  const state = g.session;
  const incident = state.incidents.find((i) => i.id === g.incidentId)!;
  const recovered = isRecovered(g);
  const facility = state.facilities.find((f) => f.id === FACILITY)!;
  const zones = useMemo(() => state.zones.filter((z) => z.facilityId === FACILITY), [state.zones]);
  const delivery = getTxn(state, DELIVERY_TXN);
  const events = useMemo(() => zoneEvents(state, incident.zoneId, incident.sku, TODAY), [state, incident]);
  const inspected = g.inspectedTxnId ? events.find((e) => e.txn.id === g.inspectedTxnId) ?? null : null;

  // Scene shows the present, or the moment being inspected in stage 4 (read-only).
  const sceneAt = g.stage === 4 && inspected ? inspected.txn.at : state.now;
  // Recomputed each render; cheap at this data size.
  const stockZones = state.zones.filter((z) => z.facilityId === FACILITY && z.holdsStock);
  const cap = Math.max(...stockZones.map((z) => onHand(BASE, { zoneId: z.id }))) * 1.35;
  const fill = Object.fromEntries(stockZones.map((z) => [z.id, onHand(state, { zoneId: z.id, at: sceneAt }) / cap]));

  const slotting = useMemo(() => slotSpans(zones), [zones]);
  const locFill = locationFill(state, sceneAt, BASE);
  const incidentSpanId = slotting.find((s) => s.zoneId === incident.zoneId && s.sku === incident.sku)?.id ?? null;
  const focusZone = { 1: null, 2: `${FACILITY}-rcv`, 3: incident.zoneId, 4: incident.zoneId, 5: incident.zoneId, 6: incident.zoneId }[g.stage];

  const stageRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const sceneRef = useWarehouseScene({
    enabled: renderer === "webgl",
    containerRef,
    stageRef,
    facility,
    zones,
    theme,
    reducedMotion,
    fill,
    slotting,
    locationFill: locFill,
    incidentSpanId,
    incidentZoneId: recovered ? null : incident.zoneId,
    selected: exploring ? selected : focusZone,
    onSelect: (id) => exploring && setSelected(id),
    onContextLost: () => setLost(true),
    activity,
    onActivity: setActivityStatus,
  });

  // Camera and event-driven motion follow the stage. Nothing here writes business state.
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene || exploring) return;
    const zone = zones.find((z) => z.id === focusZone);
    if (g.stage === 1) {
      scene.stopClips();
      scene.flyTo("aerial");
    } else if (zone) {
      scene.flyTo({ zone }, "left");
    }
    // Illustrates receipt TX-88190. The receipt is already in the ledger;
    // playing or replaying the clip posts nothing.
    if (g.stage === 2) scene.replayClip(DELIVERY_CLIP);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [g.stage, exploring]);

  useEffect(() => {
    if (!exploring) headingRef.current?.focus({ preventScroll: true });
  }, [g.stage, exploring]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLSelectElement || e.target instanceof HTMLInputElement) return;
      if (exploring) {
        if (e.key === "Escape") setExploring(false);
        return;
      }
      if (e.key === "ArrowRight") dispatch({ type: "next" });
      if (e.key === "ArrowLeft") dispatch({ type: "prev" });
      if (e.key === "Escape") setExploring(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [exploring]);

  const fsum = facilitySummary(state, FACILITY, TODAY);
  const zoneName = (id: string) => zones.find((z) => z.id === id)?.name ?? id;
  const deliveryEvent = events.find((e) => e.txn.id === DELIVERY_TXN);
  const original = getTxn(state, incident.originalTxnId);
  const duplicate = getTxn(state, incident.duplicateTxnId);
  const recount = latestCount(state, incident.zoneId);
  const ledgerAtCount = recount ? onHand(state, { zoneId: incident.zoneId, at: recount.at }) : 0;
  const preview = g.previewOpen ? previewRecovery(state, g.incidentId) : null;
  const compensation = state.transactions.find((t) => t.compensates === duplicate.id);
  const unitCost = state.products.find((p) => p.sku === incident.sku)?.unitCost ?? 0;

  const content: Record<StageNumber, { title: string; line: string; body: React.ReactNode; evidence: React.ReactNode }> = {
    1: {
      title: `This is ${HUB_NAME}`,
      line: "One warehouse of a made-up company. All figures are simulated.",
      body: (
        <p>
          Acme Logistics Co. runs four distribution facilities. You are above its main hub in {HUB_CITY}: trailers unload on the
          left, stock is racked in the middle, and orders leave from the docks on the right. Everything here is
          simulated, and every number comes from one demo ledger.
        </p>
      ),
      evidence: (
        <dl className={styles.facts}>
          <div><dt>Units on record</dt><dd>{fmtUnits(fsum.units)}</dd></div>
          <div><dt>Transactions today</dt><dd>{fsum.postings}</dd></div>
          <div><dt>Areas</dt><dd>{zones.length}</dd></div>
        </dl>
      ),
    },
    2: {
      title: "A delivery arrives",
      line: `A trailer brings ${delivery.qty} rack beams. They are recorded once.`,
      body: (
        <p>
          At {fmtTime(delivery.at)} a trailer from {delivery.counterparty} unloads {delivery.qty} steel rack beams. The
          dock terminal posts a receipt against purchase order {delivery.sourceRef}, and the ledger for aisle B goes up
          by exactly that amount.
        </p>
      ),
      evidence: (
        <div className={styles.posting} data-kind="good">
          <span className={styles.postingId}>{delivery.id}</span>
          <b>Delivery received: {fmtSigned(delivery.qty)} units of {pn(delivery.sku)}</b>
          <span>
            {delivery.sourceRef} · {zoneName(delivery.zoneId)} · {fmtTime(delivery.at)}
          </span>
          {deliveryEvent ? (
            <span>
              {pn(delivery.sku)} in aisle B: {fmtUnits(deliveryEvent.balanceAfter - delivery.qty)} → {fmtUnits(deliveryEvent.balanceAfter)}
            </span>
          ) : null}
          {renderer === "webgl" ? (
            <div className={styles.replayRow}>
              <button type="button" className={styles.replayButton} onClick={() => sceneRef.current?.replayClip(DELIVERY_CLIP)}>
                <Icon name="reset" size={14} /> Replay delivery
              </button>
              <span aria-live="polite">
                {activityStatus?.clipId === DELIVERY_CLIP && activityStatus.clipState === "running"
                  ? activityLine(activityStatus, activity.clips)
                  : `The delivery is recorded once. Replaying shows ${delivery.id} again and records nothing new.`}
              </span>
            </div>
          ) : null}
        </div>
      ),
    },
    3: {
      title: "The shelf and the records disagree",
      line: `${Math.abs(duplicate.qty)} units are missing from the records but still on the shelf.`,
      body: (
        <p>
          At {fmtTime(recount?.at ?? state.now)} a recount of aisle B found {fmtUnits(recount?.countedUnits ?? 0)} units. The
          ledger says {fmtUnits(ledgerAtCount)}. Rewind had already flagged a possible duplicate at {fmtTime(incident.detectedAt)}.
          Something removed {Math.abs(duplicate.qty)} units that are physically still here.
        </p>
      ),
      evidence: (
        <div className={styles.gap}>
          <div><span>Counted</span><b>{fmtUnits(recount?.countedUnits ?? 0)}</b></div>
          <div><span>Records</span><b>{fmtUnits(ledgerAtCount)}</b></div>
          <div data-bad><span>Gap</span><b>{fmtSigned((recount?.countedUnits ?? 0) - ledgerAtCount)}</b></div>
        </div>
      ),
    },
    4: {
      title: "Read the history",
      line: `Find two identical write-offs, ${(Date.parse(duplicate.at) - Date.parse(original.at)) / 1000} seconds apart.`,
      body: (
        <p>
          These are today&apos;s postings for {pn(incident.sku)} in aisle B. Select one to see the stock right after it; the
          racks show that moment. Look for two identical write-offs from document {original.sourceRef},{" "}
          {(Date.parse(duplicate.at) - Date.parse(original.at)) / 1000} seconds apart. Inspecting history changes nothing.
        </p>
      ),
      evidence: (
        <ol className={styles.history} aria-label="Postings in order">
          {events.map((e) => (
            <li key={e.txn.id} data-dup={e.txn.id === duplicate.id} data-comp={e.txn.type === "compensation"}>
              <button type="button" aria-pressed={g.inspectedTxnId === e.txn.id} onClick={() => dispatch({ type: "inspect", txnId: g.inspectedTxnId === e.txn.id ? null : e.txn.id })}>
                <span className={styles.hTime}>{fmtTime(e.txn.at).replace(" UTC", "")}</span>
                <span>{e.txn.type === "compensation" ? "Corrective transaction" : transactionTypeLabel(e.txn.type)}</span>
                <span className={styles.hRef}>{e.txn.sourceRef}</span>
                <b>{fmtSigned(e.txn.qty)}</b>
                <span className={styles.hBal}>{fmtUnits(e.balanceAfter)}</span>
              </button>
            </li>
          ))}
        </ol>
      ),
    },
    5: {
      title: "Preview the fix before it happens",
      line: "One new entry cancels the repeat. Nothing is deleted.",
      body: (
        <p>
          Rewind never edits or deletes the mistake. It proposes one new posting that cancels the duplicate, and it shows
          that the legitimate sale made afterwards stays exactly as it was. Nothing is posted until you approve it.
        </p>
      ),
      evidence: preview ? (
        <RecoveryPreviewPanel
          preview={preview}
          onApply={() => dispatch({ type: "approve" })}
          onCancel={() => dispatch({ type: "closePreview" })}
        />
      ) : recovered ? (
        <p className={styles.done}>Already corrected. Continue to see the result.</p>
      ) : (
        <button type="button" className={styles.primary} onClick={() => dispatch({ type: "openPreview" })}>
          Preview the correction
        </button>
      ),
    },
    6: {
      title: recovered ? "Stock restored, history intact" : "Not corrected yet",
      line: recovered ? "The count matches again, and the full history is kept." : "Nothing has changed yet. Approve the fix to see it.",
      body: recovered ? (
        <p>
          The correction {compensation?.id} added back {compensation?.qty} units ({fmtMoney((compensation?.qty ?? 0) * unitCost)}).
          Aisle B now matches its count. The original write-off, the duplicate and the later sale all remain in the audit
          history, so anyone can see what happened and what was done about it.
        </p>
      ) : (
        <p>
          Moving through the guide never changes the ledger. Go back to the preview and approve the correction to see
          the warehouse recover.
        </p>
      ),
      evidence: recovered ? (
        <ol className={styles.audit} aria-label="Audit history">
          {[original, duplicate, ...events.filter((e) => e.txn.at > duplicate.at && e.txn.type !== "compensation").map((e) => e.txn), compensation!].map((t) => (
            <li key={t.id} data-kind={t.id === duplicate.id ? "dup" : t.type === "compensation" ? "comp" : "ok"}>
              <span className={styles.hTime}>{fmtTime(t.at).replace(" UTC", "")}</span>
              <span className={styles.postingId}>{t.id}</span>
              <span>{t.id === duplicate.id ? "Repeated entry, kept, cancelled out" : t.type === "compensation" ? "Corrective transaction" : t.type === "sale" ? "Later sale, untouched" : "First write-off entry"}</span>
              <b>{fmtSigned(t.qty)}</b>
            </li>
          ))}
        </ol>
      ) : (
        <button type="button" className={styles.primary} onClick={() => dispatch({ type: "goto", stage: 5 })}>
          Back to the preview
        </button>
      ),
    },
  };
  const c = content[g.stage];

  return (
    <div className={`${tokens.root} ${styles.root}`} data-theme={theme} data-exploring={exploring} ref={stageRef}>
      <div className={styles.scene}>
        {renderer === "webgl" ? (
          <div ref={containerRef} className={styles.canvas} role="img" aria-label="3D model of the Dallas hub following the guided investigation." />
        ) : (
          <div className={styles.fallback}>
            <p role="status">{lost ? "3D stopped (WebGL context lost). Showing the 2D plan." : "Showing the 2D plan (no WebGL or ?renderer=svg)."}</p>
            <PlanView facility={facility} summaries={zoneSummaries(state, FACILITY, TODAY)} selected={focusZone ?? null} onSelect={() => {}} />
          </div>
        )}
      </div>

      <header className={styles.top}>
        {!nav.embedded ? <span className={styles.wordmark}>Rewind</span> : null}
        {!nav.embedded ? <span className={styles.demo}>Guided demo · simulated data</span> : null}
        {!exploring ? (
          <ol className={styles.rail} aria-label="Investigation stages">
            {GUIDED_STAGES.map((s) => (
              <li key={s.n}>
                <button
                  type="button"
                  aria-current={g.stage === s.n ? "step" : undefined}
                  data-done={g.stage > s.n}
                  data-hint={s.title}
                  onClick={() => dispatch({ type: "goto", stage: s.n })}
                >
                  <span className={styles.railNum}>{s.n}</span>
                  <span className={styles.railTitle}>{s.title}</span>
                </button>
              </li>
            ))}
          </ol>
        ) : null}
        {!nav.embedded ? (
          <div className={styles.topTools}>
            <button type="button" className={styles.tool} onClick={() => setTheme(theme === "light" ? "dark" : "light")} aria-label={`Switch to ${theme === "light" ? "dark" : "light"} theme`}>
              <Icon name={theme === "light" ? "moon" : "sun"} size={16} />
            </button>
          </div>
        ) : (
          <div className={styles.topTools}>
            <Link href={nav.embedded ? nav.world() : nav.overview()} className={styles.exitLink}>
              {nav.embedded ? "Back to the warehouse" : "Exit guide"}
            </Link>
          </div>
        )}
      </header>

      {exploring ? (
        <div className={styles.explore}>
          <p>Free exploration: drag to orbit, scroll to zoom, click an area.{selected ? ` Selected: ${zoneName(selected)}.` : ""}</p>
          <button type="button" className={styles.primary} onClick={() => setExploring(false)}>
            Resume the guide at step {g.stage}
          </button>
        </div>
      ) : (
        <section className={styles.card} aria-labelledby="guided-title" data-stage={g.stage} data-recovered={recovered}>
          <span className={styles.step} aria-live="polite">
            Step {g.stage} of 6
          </span>
          <h1 id="guided-title" ref={headingRef} tabIndex={-1}>
            {c.title}
          </h1>
          <p className={styles.line}>{c.line}</p>
          <div className={styles.evidence}>{c.evidence}</div>
          <details className={styles.more} key={g.stage}>
            <summary>More about this step</summary>
            <div className={styles.body}>{c.body}</div>
          </details>
          {g.stage === 4 && inspected ? (
            <p className={styles.historyNote} role="status">
              Viewing {fmtTime(inspected.txn.at)}: {fmtUnits(inspected.balanceAfter)} units of {pn(incident.sku)}. The present is unchanged.
            </p>
          ) : null}
          {g.notice ? <p className={styles.notice} role="alert">{g.notice}</p> : null}
          {nav.embedded && g.stage >= 5 ? (
            <p className={styles.scopeNote}>
              Practice only. Your demo is not changed. <Link href={nav.overview()}>Open the demo</Link>
            </p>
          ) : null}
          <nav className={styles.controls} aria-label="Guide controls">
            <button type="button" onClick={() => dispatch({ type: "prev" })} disabled={g.stage === 1} aria-label="Previous step">
              <Icon name="prev" size={18} />
            </button>
            <button type="button" className={styles.next} onClick={() => dispatch({ type: "next" })} disabled={g.stage === 6}>
              {g.stage === 6 ? "End of guide" : `Next: ${GUIDED_STAGES[g.stage]!.title}`} <Icon name="next" size={16} />
            </button>
            <span className={styles.spacer} />
            <Popover label="Step options" icon="more" side="top" iconOnly>
              <button type="button" onClick={() => dispatch({ type: "goto", stage: 6 })} disabled={g.stage === 6}>Skip to end</button>
              <button type="button" onClick={() => setExploring(true)}>Explore freely</button>
              <button type="button" onClick={() => { setSelected(null); setExploring(false); dispatch({ type: "reset" }); }}>
                <Icon name="reset" size={16} /> Restart
              </button>
            </Popover>
          </nav>
        </section>
      )}
    </div>
  );
}

"use client";

import { plainDetector, productNameOf as pn, plainIncidentTitle as pit } from "@/rewind/plain/labels";
import { replaceQuery } from "@/lib/url";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useAppSession } from "@/rewind/session/store";
import { useSandboxView } from "@/app-shell/simulation/SandboxBoundary";
import { SANDBOX_APPROVER } from "@/rewind/simulation/sandbox";
import { BASE_STATE } from "@/rewind/session/session";
import { useLinks } from "@/views/shared/links";
import { Icon } from "@/views/shared/Icon";
import {
  ELIGIBILITY_LABEL,
  correctionHistory,
  incidentQueue,
  previewFingerprint,
  recoveryPlan,
  verifyRecovery,
  type QueueFilter,
  type QueueSort,
} from "@/rewind/ledger/recovery";
import { ledgerIndex, specOf } from "@/rewind/ledger/history";
import { TYPE_LABEL } from "@/rewind/ledger/explorer";
import { areaNameById, plainCheck } from "@/rewind/plain/labels";
import { incidentSummary, shelfComparison } from "@/rewind/plain/incident-summary";
import { TechDetails } from "@/views/shared/Plain";
import type { RecoveryPreview } from "@/rewind/model/engine";
import { fmtMoney, fmtSigned, fmtStamp, fmtUnits } from "@/rewind/model/format";
import styles from "./RecoveryCenter.module.css";

const FILTERS: { id: QueueFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "open", label: "Open" },
  { id: "eligible", label: "Can be fixed" },
  { id: "attention", label: "Needs attention" },
  { id: "applied", label: "Fixed" },
];

/**
 * Recovery Center: one place to evaluate, preview, approve, verify and audit
 * corrections. Calculations come from the recovery engine and the pure
 * selectors in src/rewind/ledger/recovery.ts; this component only renders and
 * dispatches the existing session actions (preview, cancel, approve).
 */
/**
 * The safety result in one plain sentence. A failed check is always listed in full, where it is seen;
 * checks that passed stay behind a disclosure.
 */
function SafetySummary({ checks }: { checks: { label: string; pass: boolean }[] }) {
  const failed = checks.filter((c) => !c.pass);
  const passed = checks.filter((c) => c.pass);
  return (
    <div className={styles.safety} data-pass={failed.length === 0} role={failed.length ? "alert" : "status"}>
      <p>
        <Icon name={failed.length ? "close" : "check"} size={16} />
        <b>{failed.length ? `Not safe to apply yet: ${failed.length} safety check${failed.length === 1 ? "" : "s"} failed.` : "Safe to apply. Every safety check passed."}</b>
      </p>
      {failed.length ? (
        <ul className={styles.checks}>
          {failed.map((c) => (
            <li key={c.label} data-pass={false}>
              <Icon name="close" size={14} /> {c.label}
            </li>
          ))}
        </ul>
      ) : null}
      {passed.length ? (
        <details className={styles.limits}>
          <summary>{failed.length ? `${passed.length} passed` : `The ${passed.length} checks`}</summary>
          <ul className={styles.checks}>
            {passed.map((c) => (
              <li key={c.label} data-pass>
                <Icon name="check" size={14} /> {c.label}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

export function RecoveryCenter({ initialIncident, initialCompensation }: { initialIncident: string | null; initialCompensation: string | null }) {
  const links = useLinks();
  const app = useAppSession();
  // Inside a simulation sandbox, the sandbox's own session, baseline and approvals; never the primary demo's.
  const sandbox = useSandboxView();
  const session = sandbox
    ? {
        state: sandbox.run.state,
        preview: sandbox.preview,
        error: sandbox.error,
        startPreview: sandbox.startPreview,
        cancelPreview: sandbox.cancelPreview,
        approve: sandbox.approve,
        recoveries: sandbox.run.state.transactions
          .filter((t) => t.type === "compensation")
          .flatMap((t) => sandbox.run.state.incidents.filter((i) => i.duplicateTxnId === t.compensates).map((i) => ({ incidentId: i.id, approvedBy: SANDBOX_APPROVER }))),
        base: sandbox.run.failed,
      }
    : { state: app.state, preview: app.preview, error: app.error, startPreview: app.startPreview, cancelPreview: app.cancelPreview, approve: app.approve, recoveries: app.recoveries, base: BASE_STATE };
  const { state } = session;
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<QueueFilter>("all");
  const [sort, setSort] = useState<QueueSort>("detected-desc");
  const openFirst = state.incidents.find((i) => state.transactions.every((t) => t.compensates !== i.duplicateTxnId))?.id ?? state.incidents.at(-1)?.id ?? null;
  const fromCompensation = initialCompensation ? state.incidents.find((i) => state.transactions.some((t) => t.id === initialCompensation && t.compensates === i.duplicateTxnId))?.id ?? null : null;
  const [selected, setSelected] = useState<string | null>(initialIncident ?? fromCompensation ?? openFirst);
  const [confirming, setConfirming] = useState(false);
  // Guards against a double click landing before the first approval re-renders the page.
  const busy = useRef(false);
  // What the approver saw when they confirmed: kept to compare expected with verified results.
  const [reviewed, setReviewed] = useState<{ incidentId: string; preview: RecoveryPreview } | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const detailRef = useRef<HTMLHeadingElement>(null);
  const focusDetail = useRef(false);

  const queue = incidentQueue(state, { q, filter, sort });
  const queueTotal = state.incidents.length;
  const plan = selected ? recoveryPlan(state, selected) : null;
  const a = plan?.assessment ?? null;
  const summary = selected ? incidentSummary(state, selected) : null;
  const preview = session.preview && a && session.preview.incident.id === a.incident.id ? session.preview : null;
  const fingerprint = preview ? previewFingerprint(state, preview) : null;
  const verification = a?.eligibility === "applied" ? verifyRecovery(state, session.base, a.incident.id) : null;
  const history = correctionHistory(state, session.recoveries);
  const idx = ledgerIndex(state);
  const shelf = selected ? shelfComparison(state, selected) : null;
  const checkPasses = verification
    ? [verification.compensationCount === 1, verification.quantityMatches, verification.originalsPreserved, verification.historyPreserved, verification.incidentStatus === "recovered"]
    : [];
  const verified = checkPasses.length > 0 && checkPasses.every(Boolean);

  useEffect(() => {
    const p = new URLSearchParams();
    if (selected) p.set("incident", selected);
    if (initialCompensation && verification?.compensation.id === initialCompensation) p.set("compensation", initialCompensation);
    const s = p.toString();
    replaceQuery(new URLSearchParams(s));
  }, [selected, initialCompensation, verification?.compensation.id]);

  useEffect(() => {
    if (!focusDetail.current) return;
    focusDetail.current = false;
    detailRef.current?.focus({ preventScroll: false });
  }, [selected]);

  // On a phone the incident list comes first, so arriving with a preview open would hide it below the fold.
  const previewRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (window.matchMedia("(max-width: 760px)").matches) previewRef.current?.scrollIntoView({ block: "start" });
  }, []);

  // The confirmation is a modal dialog: focus stays inside until it is closed.
  useEffect(() => {
    const d = dialogRef.current;
    if (!d) return;
    if (confirming && !d.open) d.showModal();
    if (!confirming && d.open) d.close();
  }, [confirming]);

  // A preview or confirmation for one incident never carries over to another.
  const choose = (id: string) => {
    if (session.preview) session.cancelPreview();
    setConfirming(false);
    focusDetail.current = true;
    setSelected(id);
  };

  const approve = () => {
    if (!a || !preview || !fingerprint || busy.current) return;
    busy.current = true;
    setReviewed({ incidentId: a.incident.id, preview });
    session.approve(a.incident.id, fingerprint);
    setConfirming(false);
    window.setTimeout(() => (busy.current = false), 400);
  };

  const zoneCode = (id: string) => state.zones.find((z) => z.id === id)?.code ?? id;
  const zoneLabel = (id: string) => areaNameById(state, id);
  const facilityName = (id: string) => state.facilities.find((f) => f.id === id)?.name ?? id;
  const tmAt = (k: number) => specOf(state, k);

  return (
    <div className={styles.root}>
      <aside className={styles.side} aria-label="Incidents and fixes already made">
        <div className={styles.sideHead}>
          <h1>Recovery Center</h1>
          <p className={styles.demo}>
            <Icon name="alert" size={14} />{" "}
            {sandbox
              ? "Sandbox. Approvals stay in this tab."
              : "Demo. Approvals are saved only in this browser."}
          </p>
        </div>
        {queueTotal > 5 || q || filter !== "all" ? (
        <form className={styles.queueTools} role="search" aria-label="Filter incidents" onSubmit={(e) => e.preventDefault()}>
          <label className={styles.search}>
            <span className={styles.srOnly}>Search incidents</span>
            <Icon name="search" size={15} />
            <input type="search" value={q} maxLength={40} placeholder="Search incidents" onChange={(e) => setQ(e.target.value.replace(/[^\w\s.-]/g, ""))} />
          </label>
          <div className={styles.segment} role="group" aria-label="Status">
            {FILTERS.map((f) => (
              <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
                {f.label}
              </button>
            ))}
          </div>
          <label className={styles.sort}>
            <span>Sort</span>
            <select value={sort} onChange={(e) => setSort(e.target.value as QueueSort)}>
              <option value="detected-desc">Newest first</option>
              <option value="detected-asc">Oldest first</option>
              <option value="units">Largest effect</option>
            </select>
          </label>
        </form>
        ) : null}

        <h2 className={styles.sideTitle}>
          Incidents <span>{queue.length}</span>
        </h2>
        {queue.length ? (
          <ul className={styles.queue}>
            {queue.map((r) => {
              const i = r.assessment.incident;
              return (
                <li key={i.id}>
                  <button type="button" aria-current={selected === i.id ? "true" : undefined} onClick={() => choose(i.id)} data-hint={`${i.id}, ${zoneLabel(i.zoneId)}`}>
                    <span className={styles.qTop}>
                      <span className={styles.chip} data-e={r.assessment.eligibility}>
                        {ELIGIBILITY_LABEL[r.assessment.eligibility]}
                      </span>
                    </span>
                    <span className={styles.qTitle}>{pit(i.title)}</span>
                    <span className={styles.qMeta}>
                      {r.facilityName}
                      <span className={styles.srOnly}>, {zoneLabel(i.zoneId)}, {i.id}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className={styles.empty}>No incident matches.</p>
        )}

        <details className={styles.limits}>
          <summary>Fixes already made ({history.length})</summary>
        <ol className={styles.audit} aria-label="Fixes already made, newest first">
          {history.map((h) => (
            <li key={h.compensation.id} data-current={verification?.compensation.id === h.compensation.id}>
              <button type="button" onClick={() => h.incident && choose(h.incident.id)}>
                <span className={styles.qTop}>
                  <b className={styles.mono}>{h.compensation.id}</b>
                  <span className={styles.num}>{fmtSigned(h.compensation.qty)}</span>
                </span>
                <span className={styles.qMeta}>
                  {h.incident ? `${h.incident.id} · ` : ""}
                  {pn(h.compensation.sku)} · {h.origin === "session" ? "approved here" : "demo history"}
                </span>
              </button>
            </li>
          ))}
        </ol>
          <p className={styles.note}>
            The transaction history is the only stored record of a fix. This browser remembers which incidents were approved and a fixed approver label. A full audit log (who, when, from where, with what preview) comes later.
          </p>
        </details>
      </aside>

      <main className={styles.main} aria-labelledby="rc-h">
        {!a || !plan ? (
          <div className={styles.placeholder}>
            <h2 id="rc-h" ref={detailRef} tabIndex={-1}>
              Select an incident
            </h2>
            <p>A fix adds one correction. Nothing is edited or deleted.</p>
          </div>
        ) : (
          <>
            <header className={styles.head}>
              <div className={styles.headTop}>
                <span className={styles.chip} data-e={a.eligibility}>
                  {ELIGIBILITY_LABEL[a.eligibility]}
                </span>
              </div>
              <h2 id="rc-h" ref={detailRef} tabIndex={-1}>
                {pit(a.incident.title)}
              </h2>
              {!a.canApprove && a.eligibility !== "applied" ? <p className={styles.reason}>{a.reason}</p> : null}
              {session.error ? (
                <p className={styles.notice} role="alert">
                  {session.error}
                </p>
              ) : null}
            </header>

            {preview && a.eligibility !== "applied" ? (
              <section ref={previewRef} className={styles.block} data-tone="preview" aria-labelledby="rc-prev">
                <h3 id="rc-prev">Preview: nothing is saved yet</h3>
                <div className={styles.compare} role="group" aria-label="Current and predicted state">
                  <div>
                    <span className={styles.label}>Recorded now</span>
                    <b>{fmtUnits(preview.before)}</b>
                    <span className={styles.muted}>{pn(a.incident.sku)}</span>
                  </div>
                  <Icon name="arrowRight" size={18} />
                  <div data-after>
                    <span className={styles.label}>After the fix</span>
                    <b>{fmtUnits(preview.after)}</b>
                    <span data-hint={`Adds ${preview.compensation.id}; ${preview.duplicate.id} stays in the history.`}>{shelf && preview.after === shelf.counted ? "matches the shelf count" : `${fmtSigned(preview.compensation.qty)} units`}</span>
                  </div>
                </div>
                <details className={styles.limits}>
                  <summary>What this changes, and how it compares with the last count</summary>
                <p>
                  Scope: one product in one area. No other product, area or facility changes.
                  {a.evidence.kind === "corroborates" && plan.observations.length
                    ? (() => {
                        const last = plan.observations.at(-1)!;
                        const since = state.transactions.filter((t) => t.sku === a.incident.sku && t.zoneId === a.incident.zoneId && t.at > last.at);
                        return since.length
                          ? ` The last physical count (${fmtStamp(last.at)}) found ${fmtUnits(last.quantity)}; ${since.length} transaction${since.length === 1 ? "" : "s"} since then mean the expected quantity cannot be checked against it directly.`
                          : ` Difference from the last physical count (${fmtStamp(last.at)}, ${fmtUnits(last.quantity)} found): ${last.quantity - preview.after === 0 ? "none" : fmtSigned(last.quantity - preview.after)}, with no transaction for this product in this area since the count.`;
                      })()
                    : " No physical count of this product is available to compare with."}
                </p>
                </details>
                <div className={styles.actions}>
                  <button type="button" className={styles.primary} disabled={!a.canApprove} onClick={() => setConfirming(true)}>
                    Approve the fix
                  </button>
                  <button type="button" className={styles.ghost} onClick={session.cancelPreview}>
                    Cancel preview
                  </button>
                </div>
              </section>
            ) : null}

            {a.eligibility !== "applied" ? (
              <section className={styles.block} aria-labelledby="rc-plan">
                <h3 id="rc-plan">{preview ? "Details of this fix" : "The proposed fix"}</h3>
                {a.preview ? (
                  <>
                    {!preview ? (
                      <>
                        <div className={styles.compare} role="group" aria-label="Recorded now and after the fix">
                          <div>
                            <span className={styles.label}>Recorded now</span>
                            <b>{plan.current !== null ? fmtUnits(plan.current) : "Not available"}</b>
                            <span className={styles.muted}>{pn(a.incident.sku)}</span>
                          </div>
                          <Icon name="arrowRight" size={18} />
                          <div data-after>
                            <span className={styles.label}>After the fix</span>
                            <b>{a.canApprove ? fmtUnits(a.preview.after) : "Not available"}</b>
                            <span>{!a.canApprove ? "until every check passes" : shelf && a.preview.after === shelf.counted ? "matches the shelf count" : `${fmtSigned(a.preview.compensation.qty)} units`}</span>
                          </div>
                        </div>
                        <div className={styles.actions}>
                          <button type="button" className={styles.primary} disabled={!a.canApprove} onClick={() => session.startPreview(a.incident.id)}>
                            Preview the fix
                          </button>
                          <span className={styles.muted}>Adds one entry. Nothing is edited or removed.</span>
                        </div>
                      </>
                    ) : null}
                    <details className={styles.limits}>
                      <summary>Exactly what changes</summary>
                      <dl className={styles.facts}>
                      <div>
                        <dt>Value of the difference</dt>
                        <dd>{fmtMoney(a.preview.valueImpact)}</dd>
                      </div>
                      <div>
                        <dt>Corrective transaction to add</dt>
                        <dd>
                          <span className={styles.mono}>{a.preview.compensation.id}</span> {fmtSigned(a.preview.compensation.qty)} units, cancels out{" "}
                          <span className={styles.mono}>{a.preview.duplicate.id}</span>
                        </dd>
                      </div>
                      <div>
                        <dt>Stays exactly as it is</dt>
                        <dd>
                          {plan.later.length
                            ? plan.later.map((t) => `${t.id} (${TYPE_LABEL[t.type].toLowerCase()} ${fmtSigned(t.qty)})`).join(", ")
                            : "No later transaction for this product in this area"}
                          ; {a.original?.id} and {a.preview.duplicate.id} themselves and every other transaction also stay
                        </dd>
                      </div>
                      </dl>
                    </details>
                    <SafetySummary
                      checks={[
                        ...a.preview.checks.map((c) => ({ label: plainCheck(c.label), pass: c.pass })),
                        { label: "No physical count contradicts the diagnosis", pass: a.evidence.kind !== "conflicts" },
                      ]}
                    />
                    <details className={styles.limits}>
                      <summary>Known limitations</summary>
                      <ul>
                        {plan.limitations.map((l) => (
                          <li key={l}>{l}</li>
                        ))}
                      </ul>
                    </details>
                  </>
                ) : (
                  <p className={styles.unavailable}>Not available. {a.reason}</p>
                )}
              </section>
            ) : null}

            {verification ? (
              <section className={styles.block} data-tone="verified" aria-labelledby="rc-ver">
                <h3 id="rc-ver">{verified ? "Fixed and checked" : "The result check failed"}</h3>
                {verification.before !== null && verification.after !== null ? (
                  <div className={styles.compare} role="group" aria-label="Records before and after the fix">
                    <div>
                      <span className={styles.label}>Before</span>
                      <b>{fmtUnits(verification.before)}</b>
                      <span className={styles.muted}>{pn(a.incident.sku)}</span>
                    </div>
                    <Icon name="arrowRight" size={18} />
                    <div data-after={verified || undefined}>
                      <span className={styles.label}>Recorded now</span>
                      <b>{fmtUnits(verification.after)}</b>
                      <span>{shelf && shelf.recorded === shelf.counted ? "matches the shelf count" : verified ? "both entries kept" : "see the checks"}</span>
                    </div>
                  </div>
                ) : null}
                <div className={styles.actions}>
                  <Link className={styles.primary} href={sandbox ? "/app/simulation" : "/app"}>
                    {sandbox ? "Back to the Simulation Lab" : "See the result on the Overview"}
                  </Link>
                  {!sandbox ? <Link className={styles.ghost} href="/app/simulation">Break a safe copy yourself</Link> : null}
                </div>
                <details className={styles.limits} key={`chk-${a.incident.id}`} open={!verified}>
                  <summary>
                    {verified ? `All ${checkPasses.length} result checks passed` : `${checkPasses.filter((c) => !c).length} of ${checkPasses.length} result checks failed`}
                  </summary>
                <p className={styles.muted}>{sandbox ? "Checked now against the simulation transaction history and its state before any fix." : "Checked now against this session's transaction history and the demo history it started from."}</p>
                <ul className={styles.checks}>
                  <li data-pass={verification.compensationCount === 1}>
                    <Icon name={verification.compensationCount === 1 ? "check" : "close"} size={14} /> Exactly one corrective transaction, <span className={styles.mono}>{verification.compensation.id}</span>, cancels out{" "}
                    <span className={styles.mono}>{a.incident.duplicateTxnId}</span> ({fmtSigned(verification.compensation.qty)}, recorded {fmtStamp(verification.compensation.at)})
                  </li>
                  <li data-pass={verification.quantityMatches}>
                    <Icon name={verification.quantityMatches ? "check" : "close"} size={14} /> Its quantity cancels the repeated entry exactly
                  </li>
                  <li data-pass={verification.originalsPreserved}>
                    <Icon name={verification.originalsPreserved ? "check" : "close"} size={14} /> {a.incident.originalTxnId} and {a.incident.duplicateTxnId} are still in the transaction history, unchanged
                  </li>
                  <li data-pass={verification.historyPreserved}>
                    <Icon name={verification.historyPreserved ? "check" : "close"} size={14} /> Every demo transaction is present and unchanged
                    {verification.laterPreserved.length ? `, including later ${verification.laterPreserved.map((t) => t.id).join(", ")}` : ""}
                  </li>
                  <li data-pass={verification.incidentStatus === "recovered"}>
                    <Icon name={verification.incidentStatus === "recovered" ? "check" : "close"} size={14} /> Incident status: {verification.incidentStatus === "recovered" ? "fixed" : verification.incidentStatus}
                  </li>
                </ul>
                </details>
                <details className={styles.limits} open={verification.after === null || !verification.quantityMatches}>
                <summary>Figures behind this check</summary>
                <dl className={styles.facts}>
                  <div>
                    <dt>Recorded before the corrective transaction</dt>
                    <dd>{verification.before !== null ? fmtUnits(verification.before) : "Not available (no starting quantity recorded)"}</dd>
                  </div>
                  <div>
                    <dt>Recorded after the corrective transaction</dt>
                    <dd>
                      {verification.after !== null ? fmtUnits(verification.after) : "Not available (no starting quantity recorded)"}
                      {reviewed && reviewed.incidentId === a.incident.id ? (
                        <small>
                          {" "}
                          expected {fmtUnits(reviewed.preview.after)} in the preview you approved{reviewed.preview.after === verification.after ? ", verified" : ", which differs"}
                        </small>
                      ) : null}
                    </dd>
                  </div>
                  <div>
                    <dt>Physical inventory count</dt>
                    <dd>
                      {verification.observation
                        ? `${fmtUnits(verification.observation.quantity)} counted at ${fmtStamp(verification.observation.at)}`
                        : "Not available for this facility"}
                    </dd>
                  </div>
                  <div>
                    <dt>Difference still unexplained</dt>
                    <dd>
                      {verification.remainingAtObservation === null
                        ? "Not available"
                        : `${verification.remainingAtObservation === 0 ? "None" : fmtSigned(verification.remainingAtObservation)} at the count, reading the history as corrected for that moment`}
                      <small>
                        {verification.observation
                          ? verification.sinceObservation.length
                            ? ` ${verification.sinceObservation.length} transaction(s) since the count have not been physically checked.`
                            : " No other transaction for this product in this area since the count. A new count would confirm the shelf today."
                          : ""}
                      </small>
                    </dd>
                  </div>
                </dl>
                </details>
                <div className={styles.links}>
                  {links.transactions({ txn: verification.compensation.id }) ? <Link href={links.transactions({ txn: verification.compensation.id })!}>The new entry</Link> : null}
                  {links.timeMachine() ? (
                    <Link
                      href={
                        links.timeMachine({
                          at: tmAt(idx.pos.get(verification.compensation.id) ?? 0),
                          vs: tmAt((idx.pos.get(verification.compensation.id) ?? 1) - 1),
                          facility: verification.compensation.facilityId,
                          zone: zoneCode(verification.compensation.zoneId),
                          sku: verification.compensation.sku,
                        })!
                      }
                    >
                      <Icon name="history" size={14} /> Before and after the fix
                    </Link>
                  ) : null}
                  {plan.rackRow ? (
                    <Link href={links.world({ view: "command", object: plan.rackRow })}>
                      <Icon name="orbit" size={14} /> Shelf row in the warehouse
                    </Link>
                  ) : null}
                </div>
              </section>
            ) : null}

            {summary ? (
              <details className={`${styles.block} ${styles.explain}`}>
                <summary>What happened, in plain terms</summary>
                <p>{a.reason}</p>
                <dl className={styles.plainSummary}>
                  <div><dt>What went wrong</dt><dd>{summary.what}</dd></div>
                  <div><dt>Where</dt><dd>{summary.where}</dd></div>
                  <div><dt>What it affects</dt><dd>{summary.affected}</dd></div>
                  <div><dt>Why it matters</dt><dd>{summary.why}</dd></div>
                  <div><dt>Can it be fixed?</dt><dd>{summary.fixable}</dd></div>
                  <div><dt>What to do next</dt><dd>{summary.next}</dd></div>
                </dl>
                <TechDetails>
                  <span>Incident {summary.ids.incident}; first entry {summary.ids.original}; repeated entry {summary.ids.duplicate}</span>
                  <span>Source document {summary.ids.sourceRef}; Product ID {summary.ids.sku}</span>
                  {summary.ids.compensation ? <span>Corrective transaction {summary.ids.compensation}</span> : null}
                </TechDetails>
              </details>
            ) : null}

            <details className={`${styles.block} ${styles.explain}`} key={`ev-${a.incident.id}`} open={a.evidence.kind === "conflicts"}>
              <summary>Evidence: the two entries and the shelf counts</summary>
              <div className={styles.pair}>
                {[
                  { role: "First entry", t: a.original },
                  { role: "Repeated entry (the mistake)", t: a.duplicate },
                ].map(({ role, t }) => (
                  <div key={role} className={styles.posting} data-role={role.startsWith("Repeated") ? "dup" : "orig"}>
                    <span className={styles.label}>{role}</span>
                    {t ? (
                      <>
                        <b className={styles.mono}>{t.id}</b>
                        <span>
                          {TYPE_LABEL[t.type]} {t.sourceRef}: {fmtSigned(t.qty)} units of {pn(t.sku)}
                        </span>
                        <span className={styles.muted}>
                          {fmtStamp(t.at)} by {t.actor}
                        </span>
                        {links.transactions({ txn: t.id }) ? <Link href={links.transactions({ txn: t.id })!}>Open in Transactions</Link> : null}
                      </>
                    ) : (
                      <span className={styles.unavailable}>Not in the transaction history</span>
                    )}
                  </div>
                ))}
              </div>
              <p>
                Found {fmtStamp(a.incident.detectedAt)} by the {plainDetector(a.incident.detectedBy)}. {facilityName(a.incident.facilityId)}, {zoneLabel(a.incident.zoneId)}, {pn(a.incident.sku)}.
              </p>
              <h4>What was counted on the shelf</h4>
              {a.evidence.kind === "none" ? (
                <p className={styles.muted}>Not available. {a.evidence.reason}</p>
              ) : (
                <p data-tone={a.evidence.kind}>
                  {a.evidence.kind === "corroborates" ? "Supports the diagnosis: " : "Does not support the diagnosis: "}
                  the physical count at {fmtStamp(a.evidence.observation.at)} found {fmtUnits(a.evidence.observation.quantity)} units while the records showed {fmtUnits(a.evidence.observation.ledgerAtCount)} ({fmtSigned(a.evidence.observation.variance)}). A count is kept apart from the transaction history.
                </p>
              )}
              {plan.observations.length ? (
                <table className={styles.table}>
                  <caption className={styles.srOnly}>Physical counts of {pn(a.incident.sku)} in {zoneLabel(a.incident.zoneId)}</caption>
                  <thead>
                    <tr>
                      <th scope="col">When counted</th>
                      <th scope="col" className={styles.num}>
                        Counted
                      </th>
                      <th scope="col" className={styles.num}>
                        Records showed
                      </th>
                      <th scope="col" className={styles.num}>
                        Difference
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {plan.observations.map((o) => (
                      <tr key={o.id} data-variance={o.variance !== 0}>
                        <td>{fmtStamp(o.at)}</td>
                        <td className={styles.num}>{fmtUnits(o.quantity)}</td>
                        <td className={styles.num}>{fmtUnits(o.ledgerAtCount)}</td>
                        <td className={styles.num}>{o.variance === 0 ? "0" : fmtSigned(o.variance)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : null}
              <div className={styles.links}>
                {plan.rackRow ? (
                  <>
                    <Link href={links.world({ view: "command", object: plan.rackRow })}>
                      <Icon name="orbit" size={14} /> Shelf row in the warehouse
                    </Link>
                    <Link href={links.world({ view: "twin", object: plan.rackRow })}>Detailed 3D view</Link>
                  </>
                ) : null}
                {plan.duplicateK && links.timeMachine() ? (
                  <Link href={links.timeMachine({ incident: a.incident.id })!}>
                    <Icon name="history" size={14} /> Before and after the repeated entry
                  </Link>
                ) : null}
                <Link href={links.investigate({ incident: a.incident.id, mode: "investigate" })}>How the records connect</Link>
              </div>
            </details>

          </>
        )}
      </main>

      <dialog ref={dialogRef} className={styles.dialog} aria-labelledby="rc-confirm-h" onClose={() => setConfirming(false)} onCancel={() => setConfirming(false)}>
        {a && preview ? (
          <form method="dialog" onSubmit={(e) => e.preventDefault()}>
            <h2 id="rc-confirm-h">Approve this fix?</h2>
            <p className={styles.confirmLead}>
              One correcting entry, {fmtSigned(preview.compensation.qty)} {pn(a.incident.sku)}: records go from <b>{fmtUnits(preview.before)}</b> to <b>{fmtUnits(preview.after)}</b>. Nothing is edited or deleted.
            </p>
            <details className={styles.limits}>
              <summary>Entry details</summary>
              <dl className={styles.facts}>
                <div>
                  <dt>The mistaken entry</dt>
                  <dd>
                    <span className={styles.mono}>{preview.duplicate.id}</span> (the second entry for {preview.duplicate.sourceRef}) stays in the history, as does the first entry {a.original?.id}
                  </dd>
                </div>
                <div>
                  <dt>Corrective transaction to add</dt>
                  <dd>
                    <span className={styles.mono}>{preview.compensation.id}</span>, {fmtSigned(preview.compensation.qty)} units, {fmtMoney(preview.valueImpact)}
                  </dd>
                </div>
                <div>
                  <dt>Stock affected</dt>
                  <dd>
                    {pn(a.incident.sku)} in {facilityName(a.incident.facilityId)}, {zoneLabel(a.incident.zoneId)}
                  </dd>
                </div>
              </dl>
            </details>
            <p className={styles.muted}>
              {sandbox
                ? "Sandbox approval for this simulation only, as \"Sandbox operator\". It is refused if the simulation has changed since this preview. Reset the simulation in the Simulation Lab to undo it."
                : "Demo approval, saved in this browser as \"Demo operator\". It is refused if the records have changed since this preview. It can be undone only with Reset demo, which clears every approval."}
            </p>
            <div className={styles.actions}>
              <button type="button" className={styles.primary} onClick={approve} autoFocus>
                Add the correcting entry
              </button>
              <button type="button" className={styles.ghost} onClick={() => setConfirming(false)}>
                Cancel
              </button>
            </div>
          </form>
        ) : null}
      </dialog>
    </div>
  );
}
